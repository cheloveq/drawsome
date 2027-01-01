#!/usr/bin/env node
'use strict';
const party = require('./party.cjs');

/**
 * Drawsome server
 * Zero-dependency HTTP server + Server-Sent Events.
 * Rooms live in memory. One process is enough for a party on the same network.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const PROMPTS = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'prompts.json'), 'utf8'));

const MIN_PLAYERS = 2;
const MAX_PLAYERS = 8;
const MAX_AUDIENCE = 8;
const MAX_NAME = 14;
const MAX_LIE = 64;
const ROOM_TTL_MS = 3 * 60 * 60 * 1000; // empty or abandoned rooms are swept after 3h
const MAX_BODY_BYTES = 3_500_000;

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O
const DEFAULT_SETTINGS = { rounds: 3, lastChance: true, clean: true, pace: 'normal' };


const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

const rooms = new Map();
let listeningPort = Number(process.env.PORT) || 3000;

// ---------------------------------------------------------------------------
// Small utilities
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

function token(bytes = 18) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function shuffle(list) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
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

function lanAddress() {
  if (process.env.PUBLIC_HOST) return process.env.PUBLIC_HOST;
  const candidates = [];
  const ifaces = os.networkInterfaces();
  for (const [name, addrs] of Object.entries(ifaces)) {
    for (const addr of addrs || []) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      const ip = addr.address;
      if (ip.startsWith('169.254.')) continue;
      let score = 0;
      if (ip.startsWith('192.168.')) score += 30;
      else if (ip.startsWith('10.')) score += 20;
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) score += 20;
      else score -= 10;
      if (/^(en|eth|wi-?fi|wlan)/i.test(name)) score += 15;
      if (/docker|vbox|vmnet|utun|bridge|awdl|llw|tailscale|zt|ham/i.test(name)) score -= 40;
      candidates.push({ ip, score, name });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates.length && candidates[0].score > 0 ? candidates[0].ip : null;
}

let cachedLan = null;
function originFor(room) {
  if (room.origin) return room.origin;
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, '');
  const host = cachedLan || 'localhost';
  return `http://${host}:${listeningPort}`;
}

function joinUrlFor(room) {
  return `${originFor(room)}/play?room=${room.code}`;
}

// ---------------------------------------------------------------------------
// Room lifecycle
// ---------------------------------------------------------------------------

function newRoomCode() {
  for (let attempt = 0; attempt < 200; attempt++) {
    let code = '';
    for (let i = 0; i < 4; i++) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
    if (!rooms.has(code)) return code;
  }
  throw new Error('Could not allocate a room code');
}

function createRoom(settingsInput, origin) {
  const code = newRoomCode();
  const room = {
    code,
    hostKey: token(20),
    origin: origin || null,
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
    subs: new Set(),
    hostConnected: false,
  };
  rooms.set(code, room);
  return room;
}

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

// ---------------------------------------------------------------------------
// Timers and mutation plumbing
// ---------------------------------------------------------------------------

function clearTimer(room) {
  if (room.timer) {
    clearTimeout(room.timer);
    room.timer = null;
  }
  room.deadline = 0;
  room.duration = 0;
}

function armTimer(room, seconds, fn) {
  clearTimer(room);
  room.deadline = Date.now() + seconds * 1000;
  room.duration = seconds;
  room.timer = setTimeout(() => {
    room.timer = null;
    room.deadline = 0;
    room.duration = 0;
    try {
      fn();
    } catch (err) {
      console.error(`[drawsome] timer failed in room ${room.code}:`, err);
    }
  }, seconds * 1000);
}

function broadcast(room) {
  room.lastActivity = Date.now();
  room.version += 1;
  if (!room.subs.size) return;

  let hostState = null;
  for (const sub of room.subs) {
    try {
      if (sub.role === 'host') {
        if (!hostState) hostState = hostView(room);
        writeEvent(sub.res, hostState);
      } else {
        const player = room.players.get(sub.playerId);
        if (!player) continue;
        writeEvent(sub.res, playerView(room, player));
      }
    } catch (err) {
      // A dead socket should never break a game action.
      try {
        sub.res.destroy();
      } catch (_) {
        /* ignore */
      }
    }
  }
}

function writeEvent(res, state) {
  res.write(`event: state\ndata: ${JSON.stringify(state)}\n\n`);
}

// ---------------------------------------------------------------------------
// Prompt decks
// ---------------------------------------------------------------------------

function buildDeck(room, kind, needed) {
  const allowSpicy = !room.settings.clean;
  const pool = PROMPTS
    .filter((p) => p.kind === kind && (allowSpicy || p.tone === 'clean'))
    .map((p) => p.text);
  if (pool.length < needed) {
    fail(500, `The prompt deck only has ${pool.length} prompts for this setup. Add more in data/prompts.json.`);
  }
  return shuffle(pool);
}

// ---------------------------------------------------------------------------
// Game flow
// ---------------------------------------------------------------------------

function startGame(room,recent) {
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
  room.winners = null;
  room.prompts.clear();
  room.drawSubs.clear();
  room.drawings = [];
  room.drawingIndex = -1;
  startRound(room);
}

function startRound(room) {
  clearTimer(room);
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
  armTimer(room, phaseSeconds(room, 'draw'), () => endDraw(room, 'timer'));
  broadcast(room);
}

function endDraw(room, reason) {
  if (room.phase !== 'draw') return;
  if(reason==='timer')party.lockDrafts(room,normAnswer);
  room.drafts?.clear();
  clearTimer(room);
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
  beginDescribe(room);
}

function beginDescribe(room) {
  clearTimer(room);
  const d = currentDrawing(room);
  if (!d) throw new Error('No drawing to describe');
  d.lies = new Map();
  d.answers = [];
  d.votes = new Map();
  d.result = null;
  room.phase = 'describe';
  armTimer(room, phaseSeconds(room, 'describe'), () => endDescribe(room,'timer'));
  broadcast(room);
}

function writersFor(room, d) {
  return activePlayers(room).filter((p) => p.id !== d.artistId);
}

function endDescribe(room,reason) {
  if (room.phase !== 'describe') return;
  if(reason==='timer')party.lockDrafts(room,normAnswer);
  room.drafts?.clear();
  clearTimer(room);
  const d = currentDrawing(room);
  const answers = [{ id: `a_${token(5)}`, text: d.prompt, isReal: true, authorId: d.artistId }];
  if(room.settings.mode==='telephone') {
    if(party.relay(room,d,activePlayers(room)))return beginDescribe(room);
    armTimer(room,12,()=>advanceScores(room));return broadcast(room);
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
  armTimer(room, phaseSeconds(room, 'choose'), () => endChoose(room));
  broadcast(room);
}

function votersFor(room, d) {
  return activePlayers(room).filter((p) => p.id !== d.artistId);
}

function endChoose(room) {
  if (room.phase !== 'choose') return;
  clearTimer(room);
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
  armTimer(room, party.revealTime(room,d), () => advanceReveal(room));
  broadcast(room);
}

function advanceReveal(room) {
  if (room.phase !== 'reveal') return;
  party.archive(room);
  if (room.drawingIndex < room.drawings.length - 1) {
    room.drawingIndex += 1;
    beginDescribe(room);
    return;
  }
  clearTimer(room);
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
  armTimer(room,12,()=>advanceScores(room));
  broadcast(room);
}

function advanceScores(room) {
  if (room.phase !== 'scores') return;
  if (room.nextStep === 'next-round') {
    if(room.settings.mode==='endless' && room.decks.standard.length<activePlayers(room).length*2) room.decks.standard=buildDeck(room,'standard',16);
    room.roundIndex += 1;
    room.isLastChance = false;
    startRound(room);
  } else if (room.nextStep === 'last-chance') {
    room.roundIndex = room.settings.rounds;
    room.isLastChance = true;
    startRound(room);
  } else {
    clearTimer(room);
    room.phase = 'final';
    room.winners = winnersOf(room);
    broadcast(room);
  }
}

function hostAdvance(room, expectedPhase) {
  if (expectedPhase && room.phase !== expectedPhase) {
    fail(409, 'The game already moved on.');
  }
  switch (room.phase) {
    case 'draw':
      endDraw(room);
      break;
    case 'describe':
      endDescribe(room);
      break;
    case 'choose':
      endChoose(room);
      break;
    case 'reveal':
      advanceReveal(room);
      break;
    case 'scores':
      advanceScores(room);
      break;
    default:
      fail(409, 'Nothing to advance right now.');
  }
}

function resetToLobby(room, restart = false) {
  if (!restart && room.phase !== 'final') fail(409, 'Finish the current game before starting over.');
  room.pausedMs = 0;
  room.gameEpoch = (room.gameEpoch || 0) + 1;
  room.drafts?.clear();
  room.fans = new Map();
  room.relay = new Map();
  clearTimer(room);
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
  room.winners = null;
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
  broadcast(room);
}

// ---------------------------------------------------------------------------
// Views (carefully redacted)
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
      voters: (a.voters || []).map((id) => {
        const p = room.players.get(id);
        return p ? publicPlayer(room, p) : null;
      }).filter(Boolean),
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
    const writers = writersFor(room, d);
    s.lieCount = d.lies.size;
    s.lieTotal = writers.length;
    s.writerProgress = writers.map((p) => ({ ...publicPlayer(room, p), submitted: d.lies.has(p.id) }));
    s.isLastDrawing = false;
    return s;
  }
  if (room.phase === 'choose') {
    const d = currentDrawing(room);
    const voters = votersFor(room, d);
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
    s.winners = room.winners || [];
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
    const writers = writersFor(room, d);
    s.you.canLie = !isSpectator && !isArtist;
    s.you.hasLied = !!(s.you.canLie && d.lies.has(p.id));
    s.you.myLie = s.you.canLie ? d.lies.get(p.id) || null : null;
    s.lieCount = d.lies.size;
    s.lieTotal = writers.length;
    return s;
  }

  if (room.phase === 'choose') {
    const voters = votersFor(room, d);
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
    s.winners = room.winners || [];
    return s;
  }
  return s;
}

// ---------------------------------------------------------------------------
// Player actions
// ---------------------------------------------------------------------------

function getPlayer(room, playerId, playerToken) {
  const p = room.players.get(String(playerId || ''));
  if (!p || !safeEqual(p.token, String(playerToken || ''))) {
    fail(403, 'Your player session is no longer valid. Rejoin the room.');
  }
  return p;
}

function joinRoom(room, rawName, existingToken) {
  if (existingToken) {
    for (const p of room.players.values()) {
      if (safeEqual(p.token, existingToken)) {
        p.connected = true;
        broadcast(room);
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
  broadcast(room);
  return p;
}

function submitDrawing(room, p, dataUrl) {
  if (p.spectator) fail(403, 'Audience members do not draw.');
  if (room.phase !== 'draw') fail(409, 'Drawing time is over. Hang tight for the next round.');
  const image = parseImage(dataUrl);
  room.drawSubs.set(p.id, image);
  party.receipt(room,'ink');
  const pending = activePlayers(room).filter((x) => x.connected && !room.drawSubs.has(x.id));
  if (pending.length === 0) {
    endDraw(room);
  } else {
    broadcast(room);
  }
}

function submitLie(room, p, rawText) {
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
  const pending = writersFor(room, d).filter((x) => x.connected && !d.lies.has(x.id));
  if (pending.length === 0) {
    endDescribe(room);
  } else {
    broadcast(room);
  }
}

function submitVote(room, p, answerId) {
  if (p.spectator) fail(403, 'Audience members cannot vote in this round.');
  if (room.phase !== 'choose') fail(409, 'Voting for this drawing is closed.');
  const d = currentDrawing(room);
  if (!d || d.artistId === p.id) fail(403, 'The artist does not get a vote on their own drawing.');
  const answer = d.answers.find((a) => a.id === String(answerId || ''));
  if (!answer) fail(400, 'That answer is no longer on the board.');
  if (!answer.isReal && answer.authorId === p.id) fail(400, "You can't vote for your own lie.");
  d.votes.set(p.id, answer.id);
  party.receipt(room,'vote');
  const pending = votersFor(room, d).filter((x) => x.connected && !d.votes.has(x.id));
  if (pending.length === 0) {
    endChoose(room);
  } else {
    broadcast(room);
  }
}

function parseImage(dataUrl) {
  if (typeof dataUrl !== 'string') fail(400, 'That drawing could not be read. Try submitting again.');
  const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
  if (!m) fail(400, 'That drawing format is not supported. Try submitting again.');
  const mime = `image/${m[1] === 'jpg' ? 'jpeg' : m[1]}`;
  let buf;
  try {
    buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
  } catch (_) {
    fail(400, 'That drawing could not be decoded. Try submitting again.');
  }
  if (!buf || buf.length < 200 || buf.length > 2_200_000) {
    fail(413, 'That drawing is too large to submit. Clear a little and try again.');
  }
  return { mime, buf };
}

// ---------------------------------------------------------------------------
// SSE subscriptions
// ---------------------------------------------------------------------------

function attachSse(room, req, res, role, playerId) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': drawsome connected\n\n');
  const sub = { res, role, playerId };
  room.subs.add(sub);
  if (role === 'host') {
    room.hostConnected = true;
  } else {
    const p = room.players.get(playerId);
    if (p) p.connected = true;
  }
  if (req.socket) {
    req.socket.setTimeout(0);
    req.socket.setNoDelay(true);
    req.socket.setKeepAlive(true, 15000);
  }
  broadcast(room);

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    room.subs.delete(sub);
    room.lastActivity = Date.now();
    if (role === 'host') {
      room.hostConnected = [...room.subs].some((s) => s.role === 'host');
    } else {
      const p = room.players.get(playerId);
      const stillHere = [...room.subs].some((s) => s.role === 'player' && s.playerId === playerId);
      if (p && !stillHere) {
        p.connected = false;
        broadcast(room);
      }
    }
  };
  req.on('close', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new HttpError(413, 'The request is too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (_) {
        reject(new HttpError(400, 'That request was not valid JSON.'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function sendError(res, err) {
  const status = err instanceof HttpError ? err.status : 500;
  const message = err instanceof HttpError ? err.message : 'Something went wrong on the server.';
  if (!(err instanceof HttpError)) console.error('[drawsome] request failed:', err);
  sendJson(res, status, { error: message });
}

function requireHost(room, hostKey) {
  if (!safeEqual(room.hostKey, String(hostKey || ''))) fail(403, 'Only the host screen can do that.');
}

function getRoom(code) {
  const room = rooms.get(String(code || '').toUpperCase());
  if (!room) fail(404, 'Room not found. Check the code or ask the host to reopen their screen.');
  return room;
}

function serveStatic(req, res, pathname) {
  let rel;
  if (pathname === '/' || pathname === '/index.html') rel = 'index.html';
  else if (pathname === '/host' || pathname === '/host/') rel = 'host.html';
  else if (pathname === '/play' || pathname === '/play/') rel = 'play.html';
  else rel = pathname.replace(/^\/+/, '');

  let decoded;
  try {
    decoded = decodeURIComponent(rel);
  } catch (_) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Bad request');
  }
  const filePath = path.resolve(PUBLIC_DIR, decoded);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== PUBLIC_DIR) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Forbidden');
  }
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not found');
    }
    const ext = path.extname(filePath).toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';
    const isFont = ext === '.woff2';
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': stat.size,
      'Cache-Control': isFont ? 'public, max-age=86400' : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(filePath).pipe(res);
  });
}

// ---------------------------------------------------------------------------
// Request router
// ---------------------------------------------------------------------------

async function handleRequest(req, res) {
  const url = new URL(req.url, 'http://drawsome.local');
  const pathname = url.pathname;
  const method = req.method || 'GET';

  if (!pathname.startsWith('/api/')) {
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' });
      return res.end();
    }
    return serveStatic(req, res, pathname);
  }

  if (pathname === '/api/health' && method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      transport: 'sse',
      rooms: rooms.size,
      players: [...rooms.values()].reduce((n, r) => n + r.players.size, 0),
      uptime: Math.round(process.uptime()),
      now: Date.now(),
    });
  }

  const parts = pathname.split('/').filter(Boolean); // ['api','rooms',code,...]
  if (parts[1] !== 'rooms') fail(404, 'Unknown API route.');

  // POST /api/rooms
  if (parts.length === 2 && method === 'POST') {
    const body = await readJson(req);
    const room = createRoom(body.settings);
    return sendJson(res, 201, { code: room.code, hostKey: room.hostKey, joinUrl: joinUrlFor(room) });
  }

  if (parts.length < 3) fail(404, 'Unknown API route.');
  const room = getRoom(parts[2]);
  const action = parts[3] || '';
  const body = method === 'POST' ? await readJson(req) : {};

  if (method === 'POST' && action === 'control') {
    requireHost(room, body.hostKey);
    party.control(room, body, fail, () => resetToLobby(room, true), () => advanceScores(room));
    return sendJson(res, 200, {ok:true});
  }
  if (method === 'POST' && action === 'pause') {
    requireHost(room, body.hostKey);
    require('./pause.cjs')(room, body, fail, ms => {
      const finish = { draw:endDraw, describe:endDescribe, choose:endChoose, reveal:advanceReveal, scores:advanceScores }[room.phase];
      room.timer = setTimeout(() => finish(room,'timer'), ms);
    });
    broadcast(room);
    return sendJson(res, 200, {ok:true});
  }
  if (room.pausedMs && method === 'POST' && action !== 'join') fail(409, 'Game paused. Wait for the host.');

  // GET drawing image (anyone with the room code; drawings are public once shown)
  if (method === 'GET' && action === 'drawings' && parts[5] === 'image') {
    const drawing = room.drawings.find(d=>d.id===parts[4]) || room.album?.find(d=>d.id===parts[4]);
    if (!drawing || !drawing.image) fail(404, 'That drawing is not available.');
    res.writeHead(200, {
      'Content-Type': drawing.image.mime,
      'Content-Length': drawing.image.buf.length,
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    });
    return res.end(drawing.image.buf);
  }

  // Event streams
  if (method === 'GET' && action === 'events') {
    if (url.searchParams.get('hostKey')) {
      requireHost(room, url.searchParams.get('hostKey'));
      return attachSse(room, req, res, 'host', null);
    }
    const playerId = url.searchParams.get('playerId');
    const p = getPlayer(room, playerId, url.searchParams.get('token'));
    return attachSse(room, req, res, 'player', p.id);
  }

  // Snapshots (used by reconnects and tests)
  if (method === 'GET' && action === 'state') {
    if (url.searchParams.get('hostKey')) {
      requireHost(room, url.searchParams.get('hostKey'));
      return sendJson(res, 200, hostView(room));
    }
    const p = getPlayer(room, url.searchParams.get('playerId'), url.searchParams.get('token'));
    return sendJson(res, 200, playerView(room, p));
  }

  if (method === 'POST' && action === 'join') {
    const p = joinRoom(room, body.name, body.token);
    return sendJson(res, 200, {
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
    return sendJson(res,200,{ok:true});
  }
  if (method === 'POST' && action === 'profile') {
    const p = getPlayer(room, body.playerId, body.token);
    party.profile(room, p, body, fail, collapse, MAX_NAME);
    if (body.leave === true) {
      for (const sub of room.subs) if (sub.playerId === p.id) sub.res.end();
    }
    broadcast(room);
    return sendJson(res, 200, {ok:true});
  }
  if (method === 'POST' && action === 'draw') {
    const p = getPlayer(room, body.playerId, body.token);
    party.checkTurn(room,p,body,fail);
    submitDrawing(room, p, body.image);
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'POST' && action === 'lie') {
    const p = getPlayer(room, body.playerId, body.token);
    party.checkTurn(room,p,body,fail);
    submitLie(room, p, body.text);
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'POST' && ['library','suggest','heart','react','face','swap'].includes(action)) {
    const data = action === 'library' ? party.lobbyAuth(room, action, body, requireHost, getPlayer, fail) : body;
    const player = action === 'library' ? null : getPlayer(room, body.playerId, body.token);
    party.change(room, action, data, player, fail, normAnswer);
    broadcast(room);
    return sendJson(res, 200, { ok: true });
  }
  if (method === 'POST' && action === 'vote') {
    const p = getPlayer(room, body.playerId, body.token);
    party.checkTurn(room,p,body,fail);
    submitVote(room, p, body.answerId);
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'POST' && action === 'start') {
    const data = party.lobbyAuth(room, action, body, requireHost, getPlayer, fail);
    startGame(room,data.recent);
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'POST' && action === 'settings') {
    party.lobbyAuth(room, action, body, requireHost, getPlayer, fail);
    if (room.phase !== 'lobby') fail(409, 'Settings can only be changed in the lobby.');
    room.settings = normalizeSettings({ ...room.settings, ...(body.settings || {}) });
    broadcast(room);
    return sendJson(res, 200, { ok: true, settings: room.settings });
  }

  if (method === 'POST' && action === 'advance') {
    requireHost(room, body.hostKey);
    party.finish(room,body,fail);
    hostAdvance(room, body.expectedPhase || null);
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'POST' && action === 'again') {
    requireHost(room, body.hostKey);
    resetToLobby(room);
    return sendJson(res, 200, { ok: true });
  }

  fail(404, 'Unknown API route.');
}

// ---------------------------------------------------------------------------
// Server wiring
// ---------------------------------------------------------------------------

function sweepRooms() {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (room.subs.size) continue;
    const idle = now - room.lastActivity;
    const empty = room.players.size === 0;
    if (idle > ROOM_TTL_MS || (empty && idle > 15 * 60 * 1000)) {
      clearTimer(room);
      rooms.delete(code);
    }
  }
}

function createServer() {
  return http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      if (res.headersSent) {
        try {
          res.end();
        } catch (_) {
          /* ignore */
        }
        return;
      }
      sendError(res, err);
    });
  });
}

function startServer(port = 0, host = '0.0.0.0') {
  const server = createServer();
  cachedLan = lanAddress();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      listeningPort = server.address().port;
      const heartbeat = setInterval(() => {
        for (const room of rooms.values()) {
          for (const sub of room.subs) {
            try {
              sub.res.write(': ping\n\n');
            } catch (_) {
              /* closed sockets are cleaned by their close handler */
            }
          }
        }
      }, 15000);
      heartbeat.unref();
      const sweeper = setInterval(sweepRooms, 10 * 60 * 1000);
      sweeper.unref();
      server.on('close', () => {
        clearInterval(heartbeat);
        clearInterval(sweeper);
        for (const room of rooms.values()) clearTimer(room);
        rooms.clear();
      });
      resolve({ server, port: listeningPort });
    });
  });
}

if (require.main === module) {
  const wanted = Number(process.env.PORT || 3000);
  startServer(wanted).then(({ port }) => {
    const local = `http://localhost:${port}`;
    const lan = cachedLan ? `http://${cachedLan}:${port}` : null;
    console.log('');
    console.log('  drawsome.  a party drawing game');
    console.log('  ------------------------------------------------');
    console.log(`  Host screen : ${local}/host`);
    console.log(`  Players     : ${lan || local}/play`);
    console.log(`  Health      : ${local}/api/health`);
    if (lan) console.log(`  On your Wi-Fi, phones can join at ${lan}`);
    console.log('  Press Ctrl+C to stop.');
    console.log('');
  }).catch((err) => {
    if (err && err.code === 'EADDRINUSE') {
      console.error(`Port ${wanted} is already in use. Try PORT=3001 npm start`);
    } else {
      console.error(err);
    }
    process.exit(1);
  });
}

module.exports = {
  startServer,
  createServer,
  rooms,
  __test: {
    createRoom,
    joinRoom,
    startGame,
    hostAdvance,
    resetToLobby,
    startRound,
    endDraw,
    endDescribe,
    endChoose,
    advanceReveal,
    advanceScores,
    submitDrawing,
    submitLie,
    submitVote,
    hostView,
    playerView,
    joinUrlFor,
    normalizeSettings,
  },
};
