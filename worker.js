/**
 * Drawsome on Cloudflare Workers.
 *
 * - Static files in ./public are served by Workers Static Assets.
 * - Each room is one SQLite-backed Durable Object (class Room), addressed by
 *   its four-letter room code.
 * - Room state is broadcast to phones and the host over WebSockets (the DO
 *   speaks the same /api/rooms/:code/... API as the local Node server).
 * - Game state is snapshotted to DO storage after every broadcast so a room can
 *   be restored if the object is restarted.
 */

import { DurableObject } from 'cloudflare:workers';
import setPaused from './pause.cjs';
import party from './party.cjs';
import PROMPTS from './data/prompts.json';

const MIN_PLAYERS = 2;
const MAX_PLAYERS = 8;
const MAX_AUDIENCE = 8;
const MAX_NAME = 14;
const MAX_LIE = 64;
const MAX_BODY_BYTES = 3_500_000;
const STORAGE_KEY = 'room';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const DEFAULT_SETTINGS = { rounds: 3, lastChance: true, clean: true, pace: 'normal' };

// ---------------------------------------------------------------------------
// Errors and small utilities
// ---------------------------------------------------------------------------

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function fail(status, message) {
  throw new HttpError(status, message);
}

function jsonResponse(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function errorResponse(err) {
  const status = err instanceof HttpError ? err.status : 500;
  const message = err instanceof HttpError ? err.message : 'Something went wrong on the server.';
  if (!(err instanceof HttpError)) console.error('[drawsome] request failed:', err);
  return jsonResponse(status, { error: message });
}

function randomInt(max) {
  const buf = new Uint32Array(1);
  const limit = Math.floor(0x100000000 / max) * max;
  let value;
  do {
    crypto.getRandomValues(buf);
    value = buf[0];
  } while (value >= limit);
  return value % max;
}

function token(bytes = 18) {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  let out = '';
  for (const b of buf) out += b.toString(16).padStart(2, '0');
  return out;
}

function shuffle(list) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  let diff = a.length ^ b.length;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

function collapse(value) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function charLength(value) {
  return Array.from(value).length;
}

function normAnswer(value) {
  return collapse(value)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function normalizeSettings(input) {
  const s = input && typeof input === 'object' ? input : {};
  const rounds = Number(s.rounds);
  return {
    rounds: [1, 2, 3].includes(rounds) ? rounds : 3,
    lastChance: typeof s.lastChance === 'boolean' ? s.lastChance : true,
    clean: typeof s.clean === 'boolean' ? s.clean : true,
    pace: s.pace === 'quick' ? 'quick' : 'normal',
    mode: party.mode(s.mode),
    timers: party.timers(s.timers),
  };
}

function phaseSeconds(room, phase) {
  return party.timing(room.settings)[phase];
}

function pickAvatar(room) {
  const used = new Set([...room.players.values()].map((p) => p.avatar));
  return party.emojis.find(a => !used.has(a));
}

function pickColor(room) {
  return party.color(room);
}

function newRoomCode() {
  let code = '';
  for (let i = 0; i < 4; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

function originFor(room) {
  return room.origin || 'https://drawsome.chlvq.com';
}

function joinUrlFor(room) {
  return `${originFor(room)}/play?room=${room.code}`;
}

function createRoom(code, settingsInput, origin) {
  return {
    code,
    hostKey: token(20),
    origin: origin || 'https://drawsome.chlvq.com',
    createdAt: Date.now(),
    lastActivity: Date.now(),
    version: 0,
    settings: normalizeSettings(settingsInput),
    phase: 'lobby',
    started: false,
    roundIndex: -1,
    isLastChance: false,
    players: new Map(),
    joinSeq: 0,
    decks: null,
    prompts: new Map(),
    drawSubs: new Map(),
    drawings: [],
    drawingIndex: -1,
    nextStep: null,
    roundStartScores: new Map(),
    deadline: 0,
    duration: 0,
    timer: null,
  };
}

// ---------------------------------------------------------------------------
// Read-only game helpers (shared by views)
// ---------------------------------------------------------------------------

function activePlayers(room) {
  return [...room.players.values()].filter((p) => !p.spectator);
}

function publicPlayer(room, p) {
  return {
    id: p.id,
    name: p.name,
    avatar: p.avatar,
    color: p.color,
    score: p.score,
    connected: !!p.connected,
    spectator: !!p.spectator,
  };
}

function activePublic(room) {
  return activePlayers(room).map((p) => publicPlayer(room, p));
}

function leaderboard(room, includeDelta) {
  const sorted = activePlayers(room)
    .slice()
    .sort((a, b) => b.score - a.score || a.joinedSeq - b.joinedSeq);
  const tiedScores = new Map();
  for (const p of sorted) tiedScores.set(p.score, (tiedScores.get(p.score) || 0) + 1);
  let previousScore = null;
  let previousRank = 0;
  return sorted.map((p, idx) => {
    const rank = p.score === previousScore ? previousRank : idx + 1;
    previousScore = p.score;
    previousRank = rank;
    const entry = publicPlayer(room, p);
    entry.rank = rank;
    entry.tied = (tiedScores.get(p.score) || 0) > 1;
    if (includeDelta) entry.roundPoints = p.score - (room.roundStartScores.get(p.id) ?? p.score);
    return entry;
  });
}

function winnersOf(room) {
  const board = leaderboard(room, false);
  if (!board.length) return [];
  const top = board[0].score;
  return board.filter((p) => p.score === top).map((p) => p.id);
}

function currentDrawing(room) {
  return room.drawings[room.drawingIndex] || null;
}

function currentOrdinal(room) {
  if (room.phase === 'lobby') return 0;
  if (room.phase === 'final') return room.settings.rounds + (room.settings.lastChance ? 1 : 0);
  if (room.isLastChance) return room.settings.rounds + 1;
  return room.roundIndex + 1;
}

function totalOrdinals(room) {
  return room.settings.rounds + (room.settings.lastChance ? 1 : 0);
}

function roundLabel(room) {
  if (room.phase === 'lobby') return 'Lobby';
  if (room.phase === 'final') return 'Final scores';
  if (room.isLastChance) return 'Last Chance';
  return `Round ${room.roundIndex + 1}`;
}

function buildDeck(room, kind, needed) {
  const allowSpicy = !room.settings.clean;
  const pool = PROMPTS.filter((p) => p.kind === kind && (allowSpicy || p.tone === 'clean')).map((p) => p.text);
  if (pool.length < needed) {
    fail(500, `The prompt deck only has ${pool.length} prompts for this setup. Add more in data/prompts.json.`);
  }
  return shuffle(pool);
}

// ---------------------------------------------------------------------------
// State views
// ---------------------------------------------------------------------------

function drawingImageUrl(room, d) {
  if (!d || !d.image) return null;
  return `/api/rooms/${room.code}/drawings/${d.id}/image`;
}

function drawingPublic(room, d) {
  return {
    id: d.id,
    imageUrl: drawingImageUrl(room, d),
    artist: publicPlayer(room, room.players.get(d.artistId) || { id: d.artistId, name: 'Unknown' }),
    number: room.drawingIndex + 1,
    total: room.drawings.length,
  };
}

function revealAnswers(room, d) {
  return d.answers.map((a) => {
    const author = room.players.get(a.authorId);
    return {
      id: a.id,
      text: a.text,
      isReal: !!a.isReal,
      author: author ? publicPlayer(room, author) : null,
      voters: (a.voters || [])
        .map((id) => {
          const p = room.players.get(id);
          return p ? publicPlayer(room, p) : null;
        })
        .filter(Boolean),
    };
  });
}

function commonHost(room) {
  return {
    role: 'host',
    code: room.code,
    phase: room.phase,
    version: room.version,
    settings: room.settings,
    roundLabel: roundLabel(room),
    roundOrdinal: currentOrdinal(room),
    totalRounds: totalOrdinals(room),
    isLastChance: room.isLastChance,
    multiplier: room.isLastChance ? 2 : 1,
    pausedMs: room.pausedMs || 0,
    deadline: room.deadline || null,
    duration: room.duration || 0,
    serverNow: Date.now(),
    minPlayers: MIN_PLAYERS,
    maxPlayers: MAX_PLAYERS,
    players: activePublic(room),
    spectators: [...room.players.values()].filter((p) => p.spectator).map((p) => publicPlayer(room, p)),
  };
}

function hostView(room) {
  const s = commonHost(room);
  party.view(room, s);
  if (room.phase === 'lobby') {
    s.joinUrl = joinUrlFor(room);
    s.canStart = s.players.length >= MIN_PLAYERS;
    s.rounds = room.settings.rounds;
    return s;
  }
  if (room.phase === 'draw') {
    s.drawProgress = s.players.map((p) => ({ ...p, submitted: room.drawSubs.has(p.id) }));
    s.submittedCount = room.drawSubs.size;
    s.total = s.players.length;
    return s;
  }
  if (room.phase === 'describe' || room.phase === 'choose' || room.phase === 'reveal') {
    const d = currentDrawing(room);
    s.drawing = drawingPublic(room, d);
    s.artist = s.drawing.artist;
  }
  if (room.phase === 'describe') {
    const d = currentDrawing(room);
    const writers = activePlayers(room).filter((p) => p.id !== d.artistId);
    s.lieCount = d.lies.size;
    s.lieTotal = writers.length;
    s.writerProgress = writers.map((p) => ({ ...publicPlayer(room, p), submitted: d.lies.has(p.id) }));
    s.isLastDrawing = false;
    return s;
  }
  if (room.phase === 'choose') {
    const d = currentDrawing(room);
    const voters = activePlayers(room).filter((p) => p.id !== d.artistId);
    s.answers = d.answers.map((a) => ({ id: a.id, text: a.text }));
    s.voteCount = d.votes.size;
    s.voteTotal = voters.length;
    s.voterProgress = voters.map((p) => ({ ...publicPlayer(room, p), voted: d.votes.has(p.id) }));
    return s;
  }
  if (room.phase === 'reveal') {
    const d = currentDrawing(room);
    s.answers = revealAnswers(room, d);
    s.correctCount = d.result.correctCount;
    s.voterCount = d.result.voterCount;
    s.isLastDrawing = room.drawingIndex >= room.drawings.length - 1;
    return s;
  }
  if (room.phase === 'scores') {
    s.leaderboard = leaderboard(room, true);
    s.nextStep = room.nextStep;
    return s;
  }
  if (room.phase === 'final') {
    s.leaderboard = leaderboard(room, false);
    s.winners = winnersOf(room);
    return s;
  }
  return s;
}

function commonPlayer(room, p) {
  return {
    role: 'player',
    code: room.code,
    phase: room.phase,
    version: room.version,
    settings: room.settings,
    roundLabel: roundLabel(room),
    roundOrdinal: currentOrdinal(room),
    totalRounds: totalOrdinals(room),
    isLastChance: room.isLastChance,
    multiplier: room.isLastChance ? 2 : 1,
    pausedMs: room.pausedMs || 0,
    deadline: room.deadline || null,
    duration: room.duration || 0,
    serverNow: Date.now(),
    players: activePublic(room),
    you: {
      ...publicPlayer(room, p),
      isArtist: false,
    },
  };
}

function playerView(room, p) {
  const s = commonPlayer(room, p);
  party.view(room, s, p);
  const isSpectator = !!p.spectator;

  if (room.phase === 'lobby') {
    s.you.spectator = isSpectator;
    return s;
  }

  if (room.phase === 'draw') {
    if (!isSpectator) {
      s.you.prompt = room.prompts.get(p.id) || null;
      s.you.hasSubmitted = room.drawSubs.has(p.id);
    }
    s.submittedCount = room.drawSubs.size;
    s.total = activePlayers(room).length;
    s.drawProgress = activePublic(room).map((x) => ({ ...x, submitted: room.drawSubs.has(x.id) }));
    return s;
  }

  const d = currentDrawing(room);
  if (d) s.drawing = drawingPublic(room, d);
  const isArtist = !!d && d.artistId === p.id;
  s.you.isArtist = isArtist;

  if (room.phase === 'describe') {
    const writers = activePlayers(room).filter((x) => x.id !== d.artistId);
    s.you.canLie = !isSpectator && !isArtist;
    s.you.hasLied = !!(s.you.canLie && d.lies.has(p.id));
    s.you.myLie = s.you.canLie ? d.lies.get(p.id) || null : null;
    s.lieCount = d.lies.size;
    s.lieTotal = writers.length;
    return s;
  }

  if (room.phase === 'choose') {
    const voters = activePlayers(room).filter((x) => x.id !== d.artistId);
    s.answers = d.answers.map((a) => ({
      id: a.id,
      text: a.text,
      isOwn: !a.isReal && a.authorId === p.id,
    }));
    s.you.canVote = !isSpectator && !isArtist;
    s.you.hasVoted = !!(s.you.canVote && d.votes.has(p.id));
    s.you.myVoteId = s.you.canVote ? d.votes.get(p.id) || null : null;
    s.voteCount = d.votes.size;
    s.voteTotal = voters.length;
    return s;
  }

  if (room.phase === 'reveal') {
    s.answers = revealAnswers(room, d);
    const award = d.result.awards.find((a) => a.playerId === p.id);
    s.you.award = isSpectator ? null : award || { points: 0, lines: [] };
    s.isLastDrawing = room.drawingIndex >= room.drawings.length - 1;
    s.correctCount = d.result.correctCount;
    s.voterCount = d.result.voterCount;
    return s;
  }

  if (room.phase === 'scores') {
    s.leaderboard = leaderboard(room, true);
    s.nextStep = room.nextStep;
    s.you.roundPoints = isSpectator ? 0 : p.score - (room.roundStartScores.get(p.id) ?? p.score);
    return s;
  }

  if (room.phase === 'final') {
    s.leaderboard = leaderboard(room, false);
    s.winners = winnersOf(room);
    return s;
  }
  return s;
}

// ---------------------------------------------------------------------------
// Request parsing helpers
// ---------------------------------------------------------------------------

async function readJson(request) {
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) fail(413, 'The request is too large.');
  if (!text) return {};
  let data;
  try {
    data = JSON.parse(text);
  } catch (_) {
    fail(400, 'That request was not valid JSON.');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail(400, 'That request was not valid JSON.');
  return data;
}

function parseImage(dataUrl) {
  if (typeof dataUrl !== 'string') fail(400, 'That drawing could not be read. Try submitting again.');
  const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
  if (!m) fail(400, 'That drawing format is not supported. Try submitting again.');
  const raw = m[2].replace(/\s+/g, '');
  if (raw.length > 3_000_000) fail(413, 'That drawing is too large to submit. Clear a little and try again.');
  let bin;
  try {
    bin = atob(raw);
  } catch (_) {
    fail(400, 'That drawing could not be decoded. Try submitting again.');
  }
  if (bin.length < 200 || bin.length > 2_200_000) {
    fail(413, 'That drawing is too large to submit. Clear a little and try again.');
  }
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { mime: `image/${m[1]}`, bytes };
}

function requireHost(room, hostKey) {
  if (!safeEqual(room.hostKey, String(hostKey || ''))) fail(403, 'Only the host screen can do that.');
}

function getPlayer(room, playerId, playerToken) {
  const p = room.players.get(String(playerId || ''));
  if (!p || !safeEqual(p.token, String(playerToken || ''))) {
    fail(403, 'Your player session is no longer valid. Rejoin the room.');
  }
  return p;
}

// ---------------------------------------------------------------------------
// Durable Object: one room per object
// ---------------------------------------------------------------------------

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    this.room = null;
    this.subs = new Set();
    this.persistChain = Promise.resolve();

    this.ctx.blockConcurrencyWhile(async () => {
      try {
        const stored = await this.ctx.storage.get(STORAGE_KEY);
        if (stored && stored.code) this.installRestored(stored);
      } catch (err) {
        console.error('[drawsome] failed to restore room', err);
      }
    });
  }

  installRestored(stored) {
    stored.timer = null;
    for (const p of stored.players.values()) p.connected = false;
    this.room = stored;
    if (stored.deadline && !stored.pausedMs) {
      const remaining = stored.deadline - Date.now();
      if (remaining <= 0) this.handleDeadline();
      else this.armTimerAt(stored, remaining);
    }
  }

  // ----- WebSocket subscriptions and state broadcast -----

  sendSocket(ws, state) {
    if (ws.readyState !== 1) return;
    try {
      ws.send(JSON.stringify(state));
    } catch (_) {
      try {
        ws.close(1011, 'send failed');
      } catch (__) {
        /* ignore */
      }
    }
  }

  broadcast(room) {
    room.lastActivity = Date.now();
    room.version += 1;
    let hostState = null;
    for (const sub of [...this.subs]) {
      try {
        if (sub.role === 'host') {
          if (!hostState) hostState = hostView(room);
          this.sendSocket(sub.ws, hostState);
        } else {
          const p = room.players.get(sub.playerId);
          if (p) this.sendSocket(sub.ws, playerView(room, p));
        }
      } catch (err) {
        console.error('[drawsome] broadcast failed', err);
      }
    }
    this.persistNow();
  }

  persistNow() {
    if (!this.room) return;
    let snapshot;
    try {
      snapshot = structuredClone({ ...this.room, timer: null });
    } catch (err) {
      console.error('[drawsome] snapshot failed', err);
      return;
    }
    this.persistChain = this.persistChain
      .then(() => this.ctx.storage.put(STORAGE_KEY, snapshot))
      .catch((err) => {
        console.error('[drawsome] persist failed', err);
      });
  }

  attachWebSocket(url, role, playerId) {
    const room = this.room;
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();
    const sub = { ws: server, role, playerId };
    this.subs.add(sub);

    if (role === 'host') {
      room.hostConnected = true;
    } else {
      const p = room.players.get(playerId);
      if (p) p.connected = true;
    }

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      this.subs.delete(sub);
      if (!this.room) return;
      this.room.lastActivity = Date.now();
      if (role === 'host') {
        this.room.hostConnected = [...this.subs].some((s) => s.role === 'host');
      } else {
        const p = this.room.players.get(playerId);
        const stillHere = [...this.subs].some((s) => s.role === 'player' && s.playerId === playerId);
        if (p && !stillHere) p.connected = false;
      }
      this.broadcast(this.room);
    };
    server.addEventListener('close', cleanup);
    server.addEventListener('error', cleanup);
    server.addEventListener('message', () => {
      /* clients do not send game messages over the socket */
    });

    this.broadcast(room);
    return new Response(null, { status: 101, webSocket: client });
  }

  // ----- Timers -----

  clearTimer(room) {
    if (room.timer) clearTimeout(room.timer);
    room.timer = null;
    room.deadline = 0;
    room.duration = 0;
  }

  armTimer(room, seconds) {
    if (room.timer) clearTimeout(room.timer);
    room.deadline = Date.now() + seconds * 1000;
    room.duration = seconds;
    room.timer = setTimeout(() => this.handleDeadline(), seconds * 1000);
  }

  armTimerAt(room, remainingMs) {
    if (room.timer) clearTimeout(room.timer);
    room.timer = setTimeout(() => this.handleDeadline(), Math.max(0, remainingMs));
  }

  handleDeadline() {
    const room = this.room;
    if (!room || !room.deadline) return;
    room.timer = null;
    party.lockDrafts(room,normAnswer);
    if (room.phase === 'draw') this.endDraw(room);
    else if (room.phase === 'describe') this.endDescribe(room);
    else if (room.phase === 'choose') this.endChoose(room);
    else if (room.phase === 'reveal') this.advanceReveal(room);
    else if (room.phase === 'scores') this.advanceScores(room);
  }

  // ----- HTTP / WebSocket entry -----

  async fetch(request) {
    try {
      return await this.route(request);
    } catch (err) {
      return errorResponse(err);
    }
  }

  async route(request) {
    const url = new URL(request.url);

    // Room creation, called only by the Worker entry.
    if (url.pathname === '/init' && request.method === 'POST') {
      const body = await readJson(request);
      const code = String(body.code || '').toUpperCase();
      if (!/^[A-HJ-NP-Z]{4}$/.test(code)) return jsonResponse(400, { error: 'Invalid room code.' });
      if (this.room) return jsonResponse(409, { error: 'Room code collision.' });
      const room = createRoom(code, body.settings, body.origin || url.origin);
      this.room = room;
      this.persistNow();
      return jsonResponse(201, { code: room.code, hostKey: room.hostKey, joinUrl: joinUrlFor(room) });
    }

    const parts = url.pathname.split('/').filter(Boolean);
    if (parts[0] !== 'api' || parts[1] !== 'rooms' || parts.length < 3) {
      return jsonResponse(404, { error: 'Unknown API route.' });
    }
    const code = parts[2].toUpperCase();
    const room = this.room;
    if (!room || room.code !== code) {
      return jsonResponse(404, { error: 'Room not found. Check the code or ask the host to reopen their screen.' });
    }
    if (url.origin.startsWith('http')) room.origin = url.origin;

    const action = parts[3] || '';
    const method = request.method || 'GET';
    const body = method === 'POST' ? await readJson(request) : {};

    if (method === 'POST' && action === 'control') {
      requireHost(room, body.hostKey);
      party.control(room, body, fail, () => this.resetToLobby(room, true), () => this.advanceScores(room));
      await this.persistChain;
      return jsonResponse(200, {ok:true});
    }
    if (method === 'POST' && action === 'pause') {
      requireHost(room, body.hostKey);
      setPaused(room, body, fail, ms => this.armTimerAt(room, ms));
      this.broadcast(room);
      await this.persistChain;
      return jsonResponse(200, {ok:true});
    }
    if (room.pausedMs && method === 'POST' && action !== 'join') fail(409, 'Game paused. Wait for the host.');

    // Drawing image
    if (method === 'GET' && action === 'drawings' && parts[5] === 'image') {
      const drawing = room.drawings.find(d=>d.id===parts[4]) || room.album?.find(d=>d.id===parts[4]);
      if (!drawing || !drawing.image) return jsonResponse(404, { error: 'That drawing is not available.' });
      return new Response(drawing.image.bytes, {
        status: 200,
        headers: {
          'Content-Type': drawing.image.mime,
          'Cache-Control': 'private, max-age=3600',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }

    // WebSocket stream
    if (method === 'GET' && action === 'events') {
      const upgrade = (request.headers.get('Upgrade') || '').toLowerCase();
      if (upgrade !== 'websocket') {
        return jsonResponse(426, { error: 'This endpoint expects a WebSocket connection. Refresh the page.' });
      }
      const hostKey = url.searchParams.get('hostKey');
      if (hostKey) {
        requireHost(room, hostKey);
        return this.attachWebSocket(url, 'host', null);
      }
      const p = getPlayer(room, url.searchParams.get('playerId'), url.searchParams.get('token'));
      return this.attachWebSocket(url, 'player', p.id);
    }

    // Snapshots
    if (method === 'GET' && action === 'state') {
      const hostKey = url.searchParams.get('hostKey');
      if (hostKey) {
        requireHost(room, hostKey);
        return jsonResponse(200, hostView(room));
      }
      const p = getPlayer(room, url.searchParams.get('playerId'), url.searchParams.get('token'));
      return jsonResponse(200, playerView(room, p));
    }

    if (method === 'POST' && action === 'join') {
      const p = this.joinRoom(room, body.name, body.token);
      return jsonResponse(200, {
        playerId: p.id,
        token: p.token,
        name: p.name,
        avatar: p.avatar,
        color: p.color,
        spectator: p.spectator,
      });
    }

    if (method === 'POST' && action === 'draft') {
      party.draft(room,getPlayer(room,body.playerId,body.token),body,fail,parseImage,collapse);
      this.persistNow();
      await this.persistChain;
      return jsonResponse(200,{ok:true});
    }
    if (method === 'POST' && action === 'profile') {
      const p = getPlayer(room, body.playerId, body.token);
      party.profile(room, p, body, fail, collapse, MAX_NAME);
      if (body.leave === true) {
        for (const sub of this.subs) if (sub.playerId === p.id && sub.ws.readyState === 1) sub.ws.close(1000, 'Left lobby');
      }
      this.broadcast(room);
      await this.persistChain;
      return jsonResponse(200, {ok:true});
    }
    if (method === 'POST' && action === 'draw') {
      const p = getPlayer(room, body.playerId, body.token);
      party.checkTurn(room,p,body,fail);
      this.submitDrawing(room, p, body.image);
      return jsonResponse(200, { ok: true });
    }

    if (method === 'POST' && action === 'lie') {
      const p = getPlayer(room, body.playerId, body.token);
      party.checkTurn(room,p,body,fail);
      this.submitLie(room, p, body.text);
      return jsonResponse(200, { ok: true });
    }

    if (method === 'POST' && ['library','suggest','heart','react','face','swap'].includes(action)) {
      const data = action === 'library' ? party.lobbyAuth(room, action, body, requireHost, getPlayer, fail) : body;
      const player = action === 'library' ? null : getPlayer(room, body.playerId, body.token);
      party.change(room, action, data, player, fail, normAnswer);
      this.broadcast(room);
      return jsonResponse(200, { ok: true });
    }
    if (method === 'POST' && action === 'vote') {
      const p = getPlayer(room, body.playerId, body.token);
      party.checkTurn(room,p,body,fail);
      this.submitVote(room, p, body.answerId);
      return jsonResponse(200, { ok: true });
    }

    if (method === 'POST' && action === 'start') {
      const data = party.lobbyAuth(room, action, body, requireHost, getPlayer, fail);
      this.startGame(room,data.recent);
      return jsonResponse(200, { ok: true });
    }

    if (method === 'POST' && action === 'settings') {
      party.lobbyAuth(room, action, body, requireHost, getPlayer, fail);
      if (room.phase !== 'lobby') fail(409, 'Settings can only be changed in the lobby.');
      room.settings = normalizeSettings({ ...room.settings, ...(body.settings || {}) });
      this.broadcast(room);
      return jsonResponse(200, { ok: true, settings: room.settings });
    }

    if (method === 'POST' && action === 'advance') {
      requireHost(room, body.hostKey);
      party.finish(room,body,fail);
      this.hostAdvance(room, body.expectedPhase || null);
      return jsonResponse(200, { ok: true });
    }

    if (method === 'POST' && action === 'again') {
      requireHost(room, body.hostKey);
      this.resetToLobby(room);
      return jsonResponse(200, { ok: true });
    }

    fail(404, 'Unknown API route.');
  }

  // ----- Game flow -----

  joinRoom(room, rawName, existingToken) {
    if (existingToken) {
      for (const p of room.players.values()) {
        if (safeEqual(p.token, existingToken)) {
          p.connected = true;
          this.broadcast(room);
          return p;
        }
      }
    }
    const name = collapse(rawName);
    if (charLength(name) < 1 || charLength(name) > MAX_NAME) {
      fail(400, `Pick a name between 1 and ${MAX_NAME} characters.`);
    }
    const lower = name.toLocaleLowerCase();
    for (const p of room.players.values()) {
      if (p.name.toLocaleLowerCase() === lower) {
        fail(409, 'That name is already taken in this room. Add an initial or a nickname.');
      }
    }
    const spectator = room.phase !== 'lobby';
    const activeCount = activePlayers(room).length;
    const audienceCount = room.players.size - activeCount;
    if (!spectator && activeCount >= MAX_PLAYERS) fail(409, 'This room is full (8 players max).');
    if (spectator && audienceCount >= MAX_AUDIENCE) fail(409, 'The audience is full. Enjoy the show from the chat.');

    const p = {
      id: `p_${token(8)}`,
      token: token(24),
      name,
      avatar: pickAvatar(room),
      color: pickColor(room),
      score: 0,
      spectator,
      connected: true,
      joinedSeq: room.joinSeq++,
      joinedAt: Date.now(),
    };
    room.players.set(p.id, p);
    this.broadcast(room);
    return p;
  }

  startGame(room,recent) {
    if (room.phase !== 'lobby') fail(409, 'The game has already started.');
    const active = activePlayers(room);
    if (active.length < MIN_PLAYERS) fail(400, `You need at least ${MIN_PLAYERS} players to start.`);
    const settings = room.settings;
    const standardNeeded = active.length * settings.rounds;
    const lastChanceNeeded = settings.lastChance ? active.length : 0;
    room.decks = {
      standard: buildDeck(room, 'standard', standardNeeded),
      lastChance: buildDeck(room, 'lastChance', lastChanceNeeded),
    };
    party.prepare(room, standardNeeded, lastChanceNeeded, shuffle, normAnswer, recent, fail);
    for (const p of room.players.values()) p.score = 0;
    room.started = true;
    room.roundIndex = 0;
    room.isLastChance = false;
    room.nextStep = null;
    room.prompts.clear();
    room.drawSubs.clear();
    room.drawings = [];
    room.drawingIndex = -1;
    this.startRound(room);
  }

  startRound(room) {
    this.clearTimer(room);
    const active = activePlayers(room);
    room.roundStartScores = new Map(active.map((p) => [p.id, p.score]));
    room.prompts = new Map();
    room.drawSubs = new Map();
    room.drawings = [];
    room.drawingIndex = -1;
    room.nextStep = null;
    const deck = room.isLastChance ? room.decks.lastChance : room.decks.standard;
    for (const p of active) {
      const prompt = room.settings.mode==='double' ? `${deck.pop()} + ${deck.pop()}` : deck.pop();
      if (!prompt) throw new Error('Prompt deck ran dry');
      room.prompts.set(p.id,party.lower(room.relay?.get(p.id)||prompt));
    }
    room.phase = 'draw';
    room.drafts = new Map();
    this.armTimer(room, phaseSeconds(room, 'draw'));
    this.broadcast(room);
  }

  endDraw(room) {
    if (room.phase !== 'draw') return;
    room.drafts?.clear();
    this.clearTimer(room);
    const active = activePlayers(room);
    room.drawings = active.map((p) => ({
      id: `d_${token(7)}`,
      artistId: p.id,
      prompt: room.prompts.get(p.id),
      image: room.drawSubs.get(p.id) || null,
      lies: new Map(),
      answers: [],
      votes: new Map(),
      result: null,
    }));
    shuffle(room.drawings);
    room.drawingIndex = 0;
    this.beginDescribe(room);
  }

  beginDescribe(room) {
    this.clearTimer(room);
    const d = currentDrawing(room);
    if (!d) throw new Error('No drawing to describe');
    d.lies = new Map();
    d.answers = [];
    d.votes = new Map();
    d.result = null;
    room.phase = 'describe';
    this.armTimer(room, phaseSeconds(room, 'describe'));
    this.broadcast(room);
  }

  endDescribe(room) {
    if (room.phase !== 'describe') return;
    room.drafts?.clear();
    this.clearTimer(room);
    const d = currentDrawing(room);
    const answers = [{ id: `a_${token(5)}`, text: d.prompt, isReal: true, authorId: d.artistId }];
    if(room.settings.mode==='telephone') {
      if(party.relay(room,d,activePlayers(room)))return this.beginDescribe(room);
      this.armTimer(room,12);return this.broadcast(room);
    }
    for (const [authorId, text] of d.lies) {
      answers.push({ id: `a_${token(5)}`, text, isReal: false, authorId });
    }
    // A writer cannot vote for their own bluff. Keep at least two playable choices.
    if (answers.length < 3) {
      const deck = room.isLastChance ? room.decks.lastChance : room.decks.standard;
      const i = deck.findIndex(text => answers.every(a => normAnswer(a.text) !== normAnswer(text)));
      if (i >= 0) answers.push({ id: `a_${token(5)}`, text: deck.splice(i, 1)[0], isReal: false, authorId: null });
    }
    d.answers = shuffle(answers);
    d.votes = new Map();
    room.phase = 'choose';
    this.armTimer(room, phaseSeconds(room, 'choose'));
    this.broadcast(room);
  }

  endChoose(room) {
    if (room.phase !== 'choose') return;
    this.clearTimer(room);
    const d = currentDrawing(room);
    const active = activePlayers(room);
    const mult = room.isLastChance ? 2 : 1;
    const awards = new Map(active.map((p) => [p.id, { playerId: p.id, points: 0, lines: [] }]));
    for (const a of d.answers) a.voters = [];

    const add = (playerId, points, text) => {
      const award = awards.get(playerId);
      if (!award) return;
      award.points += points;
      award.lines.push({ points, text });
    };

    for (const [voterId, answerId] of d.votes) {
      const voter = room.players.get(voterId);
      const answer = d.answers.find((a) => a.id === answerId);
      if (!voter || !answer) continue;
      answer.voters.push(voterId);
      if (answer.isReal) {
        add(voterId, 1000 * mult, 'You spotted the real answer');
        if (d.image) add(d.artistId, (active.length === 2 ? 500 : 1000) * mult, `${voter.name} guessed your drawing`);
      } else {
        add(answer.authorId, 500 * mult, `${voter.name} fell for your lie`);
      }
    }

    for (const [playerId, award] of awards) {
      const p = room.players.get(playerId);
      if (p) p.score += award.points;
    }

    const real = d.answers.find((a) => a.isReal);
    d.result = {
      multiplier: mult,
      awards: [...awards.values()],
      correctVoters: real ? real.voters.slice() : [],
      correctCount: real ? real.voters.length : 0,
      voterCount: d.votes.size,
    };
    room.phase = 'reveal';
    party.settle(room,d);
    this.armTimer(room, party.revealTime(room,d));
    this.broadcast(room);
  }

  advanceReveal(room) {
    if (room.phase !== 'reveal') return;
    party.archive(room);
    if (room.drawingIndex < room.drawings.length - 1) {
      room.drawingIndex += 1;
      this.beginDescribe(room);
      return;
    }
    this.clearTimer(room);
    let next;
    if (!room.isLastChance) {
      if (room.roundIndex + 1 < room.settings.rounds) next = 'next-round';
      else if (room.settings.lastChance) next = 'last-chance';
      else next = 'final';
    } else {
      next = 'final';
    }
    room.nextStep = room.settings.mode==='endless'?'next-round':next;
    room.phase = 'scores';
    this.armTimer(room,12);
    this.broadcast(room);
  }

  advanceScores(room) {
    if (room.phase !== 'scores') return;
    if (room.nextStep === 'next-round') {
      if(room.settings.mode==='endless' && room.decks.standard.length<activePlayers(room).length*2) room.decks.standard=buildDeck(room,'standard',16);
      room.roundIndex += 1;
      room.isLastChance = false;
      this.startRound(room);
    } else if (room.nextStep === 'last-chance') {
      room.roundIndex = room.settings.rounds;
      room.isLastChance = true;
      this.startRound(room);
    } else {
      this.clearTimer(room);
      room.phase = 'final';
      this.broadcast(room);
    }
  }

  hostAdvance(room, expectedPhase) {
    if (expectedPhase && room.phase !== expectedPhase) fail(409, 'The game already moved on.');
    switch (room.phase) {
      case 'draw':
        this.endDraw(room);
        break;
      case 'describe':
        this.endDescribe(room);
        break;
      case 'choose':
        this.endChoose(room);
        break;
      case 'reveal':
        this.advanceReveal(room);
        break;
      case 'scores':
        this.advanceScores(room);
        break;
      default:
        fail(409, 'Nothing to advance right now.');
    }
  }

  resetToLobby(room, restart = false) {
    if (!restart && room.phase !== 'final') fail(409, 'Finish the current game before starting over.');
    room.pausedMs = 0;
    room.gameEpoch = (room.gameEpoch || 0) + 1;
    room.drafts?.clear();
    room.fans = new Map();
    room.relay = new Map();
    this.clearTimer(room);
    room.phase = 'lobby';
    room.started = false;
    room.roundIndex = -1;
    room.isLastChance = false;
    room.prompts.clear();
    room.drawSubs.clear();
    room.drawings = [];
    room.drawingIndex = -1;
    room.nextStep = null;
    room.decks = null;
    room.album = [];
    room.roundStartScores = new Map();
    let activeCount = 0;
    const ordered = [...room.players.values()].sort((a, b) => a.joinedSeq - b.joinedSeq);
    for (const p of ordered) if (!p.spectator) activeCount += 1;
    for (const p of ordered) {
      p.score = 0;
      if (p.spectator && activeCount < MAX_PLAYERS) {
        p.spectator = false;
        activeCount += 1;
      }
    }
    this.broadcast(room);
  }

  // ----- Player actions -----

  submitDrawing(room, p, dataUrl) {
    if (p.spectator) fail(403, 'Audience members do not draw.');
    if (room.phase !== 'draw') fail(409, 'Drawing time is over. Hang tight for the next round.');
    const image = parseImage(dataUrl);
    room.drawSubs.set(p.id, image);
    party.receipt(room,'ink');
    const pending = activePlayers(room).filter((x) => x.connected && !room.drawSubs.has(x.id));
    if (pending.length === 0) this.endDraw(room);
    else this.broadcast(room);
  }

  submitLie(room, p, rawText) {
    if (p.spectator) fail(403, 'Audience members do not write lies.');
    if (room.phase !== 'describe') fail(409, 'That drawing is no longer taking fake answers.');
    const d = currentDrawing(room);
    if (!d || d.artistId === p.id) fail(403, 'Artists sit out the lying for their own drawing.');
    const text = party.lower(collapse(rawText));
    if (!text || charLength(text) > MAX_LIE) fail(400, `Keep your lie between 1 and ${MAX_LIE} characters.`);
    const normalized = normAnswer(text);
    if (!normalized) fail(400, 'Try a lie with at least one letter or number.');
    if (normalized === normAnswer(d.prompt)) fail(409, 'That answer is already on the board. Try another.');
    for (const [authorId, lie] of d.lies) {
      if (authorId !== p.id && normAnswer(lie) === normalized) {
        fail(409, 'Someone already told that lie. Try a different angle.');
      }
    }
    d.lies.set(p.id, text);
    party.receipt(room,'fake');
    const pending = activePlayers(room).filter((x) => x.id !== d.artistId && x.connected && !d.lies.has(x.id));
    if (pending.length === 0) this.endDescribe(room);
    else this.broadcast(room);
  }

  submitVote(room, p, answerId) {
    if (p.spectator) fail(403, 'Audience members cannot vote in this round.');
    if (room.phase !== 'choose') fail(409, 'Voting for this drawing is closed.');
    const d = currentDrawing(room);
    if (!d || d.artistId === p.id) fail(403, 'The artist does not get a vote on their own drawing.');
    const answer = d.answers.find((a) => a.id === String(answerId || ''));
    if (!answer) fail(400, 'That answer is no longer on the board.');
    if (!answer.isReal && answer.authorId === p.id) fail(400, "You can't vote for your own lie.");
    d.votes.set(p.id, answer.id);
    party.receipt(room,'vote');
    const pending = activePlayers(room).filter((x) => x.id !== d.artistId && x.connected && !d.votes.has(x.id));
    if (pending.length === 0) this.endChoose(room);
    else this.broadcast(room);
  }
}

// ---------------------------------------------------------------------------
// Worker entry: routes API requests to the room DO, static assets to ASSETS
// ---------------------------------------------------------------------------

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);

      // Canonical HTTPS for the public hostnames. Wrangler's local dev hosts stay on http.
      const localHost = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
      if (url.protocol === 'http:' && !localHost) {
        const secure = new URL(url);
        secure.protocol = 'https:';
        return Response.redirect(secure.toString(), 301);
      }

      if (url.pathname === '/api/health' && request.method === 'GET') {
        return jsonResponse(200, { ok: true, transport: 'ws', service: 'drawsome', now: Date.now() });
      }

      if (url.pathname === '/api/rooms' && request.method === 'POST') {
        let body = {};
        try {
          body = await readJson(request);
        } catch (err) {
          return errorResponse(err);
        }
        for (let attempt = 0; attempt < 6; attempt++) {
          const code = newRoomCode();
          const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
          const initReq = new Request('https://room.internal/init', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code, settings: body.settings || {}, origin: url.origin }),
          });
          const res = await stub.fetch(initReq);
          if (res.status === 201) return res;
          if (res.status === 409) continue;
          return res;
        }
        return jsonResponse(503, { error: 'Could not allocate a room code. Try again.' });
      }

      const match = /^\/api\/rooms\/([A-Za-z0-9]{4})(?:\/|$)/.exec(url.pathname);
      if (match) {
        const code = match[1].toUpperCase();
        const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
        // Forward the original request unchanged so WebSocket upgrades survive.
        return await stub.fetch(request);
      }

      if (url.pathname.startsWith('/api/')) return jsonResponse(404, { error: 'Unknown API route.' });
      return env.ASSETS.fetch(request);
    } catch (err) {
      return errorResponse(err);
    }
  },
};
