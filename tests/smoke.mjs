#!/usr/bin/env node
/**
 * Drawsome API smoke test.
 * Runs a full 3-player game (one standard round + Last Chance) plus a 2-player
 * host-skip/placeholder scenario against the real in-process server.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { startServer } = require('../server.js');
const EXTERNAL_BASE = process.env.BASE_URL ? process.env.BASE_URL.replace(/\/+$/, '') : null;
let server = null;
let base = EXTERNAL_BASE;
if (!EXTERNAL_BASE) {
  const started = await startServer(0, '127.0.0.1');
  server = started.server;
  base = `http://127.0.0.1:${started.port}`;
}

let passed = 0;
function ok(condition, message) {
  assert.ok(condition, message);
  passed += 1;
}

async function http(path, body) {
  const res = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch (_) {
    data = { raw: text };
  }
  if (!res.ok) {
    const err = new Error(`${res.status} ${data.error || text}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function makeImage(tag) {
  const buf = Buffer.concat([Buffer.from(String(tag)), Buffer.alloc(340, 0x5a)]);
  return `data:image/jpeg;base64,${buf.toString('base64')}`;
}

function game(room, active) {
  const code = room.code;
  const hostKey = room.hostKey;
  const host = () => http(`/api/rooms/${code}/state?hostKey=${encodeURIComponent(hostKey)}`);
  const hostPost = (action, payload = {}) => http(`/api/rooms/${code}/${action}`, { ...payload, hostKey });
  const player = (p) => http(`/api/rooms/${code}/state?playerId=${encodeURIComponent(p.id)}&token=${encodeURIComponent(p.token)}`);
  const join = async (name, token) => {
    const r = await http(`/api/rooms/${code}/join`, { name, token });
    return { id: r.playerId, ...r };
  };
  const submitDraw = (p, tag) => http(`/api/rooms/${code}/draw`, { playerId: p.id, token: p.token, image: makeImage(tag) });
  const lie = (p, text) => http(`/api/rooms/${code}/lie`, { playerId: p.id, token: p.token, text });
  const vote = (p, answerId) => http(`/api/rooms/${code}/vote`, { playerId: p.id, token: p.token, answerId });
  return { code, hostKey, host, hostPost, player, join, submitDraw, lie, vote };
}

async function expectStatus(fn, status, note) {
  try {
    await fn();
    assert.fail(`${note}: expected ${status}, call succeeded`);
  } catch (err) {
    assert.equal(err.status, status, `${note}: expected ${status}, got ${err.status || err.message}`);
    passed += 1;
  }
}

const expectedScores = new Map();
const addScore = (id, points) => expectedScores.set(id, (expectedScores.get(id) || 0) + points);

async function fullRound(ctx, active, prompts, isLastChance, voteMode) {
  const mult = isLastChance ? 2 : 1;
  let drawingCount = 0;

  for (;;) {
    let hs = await ctx.host();
    if (hs.phase === 'scores' || hs.phase === 'final') break;
    assert.equal(hs.phase, 'describe', `expected describe, got ${hs.phase}`);
    const artist = active.find((p) => p.id === hs.drawing.artist.id);
    const prompt = prompts[artist.id];
    ok(!!prompt, 'artist has a secret prompt from the draw phase');
    ok(hs.multiplier === mult, 'round multiplier is reflected in host state');
    ok(!JSON.stringify(hs).includes(prompt), 'host state does not leak the prompt while describing');
    ok(hs.drawing.imageUrl, 'drawing has an image URL');

    const img = await fetch(base + hs.drawing.imageUrl);
    ok(img.ok && img.headers.get('content-type') === 'image/jpeg', 'drawing image endpoint serves JPEG bytes');
    const imgBytes = Buffer.from(await img.arrayBuffer());
    ok(imgBytes.toString().startsWith(artist.name), 'drawing image belongs to the right artist');

    const writers = active.filter((p) => p.id !== artist.id);
    const artistState = await ctx.player(artist);
    ok(artistState.you.isArtist === true && artistState.you.canLie === false, 'artist cannot lie on their own drawing');
    ok(!!artistState.drawing.imageUrl, 'artist sees the drawing during describe');

    for (const w of writers) {
      const ws = await ctx.player(w);
      ok(ws.you.canLie === true && ws.you.hasLied === false, 'non-artist can submit a lie');
      ok(!JSON.stringify(ws).includes(prompt), 'writer state does not leak the real prompt');
    }

    const lieTexts = {};
    for (let j = 0; j < writers.length; j++) {
      const w = writers[j];
      lieTexts[w.id] = `Wild guess ${isLastChance ? 'LC' : 'R'}-${drawingCount + 1}-${j + 1}`;
    }

    if (writers.length >= 2) {
      const first = writers[0];
      const second = writers[1];
      await ctx.lie(first, lieTexts[first.id]);
      let mid = await ctx.host();
      ok(mid.phase === 'describe' && mid.lieCount === 1, 'partial lie submissions keep the phase open');
      await expectStatus(() => ctx.lie(second, lieTexts[first.id].toUpperCase()), 409, 'duplicate lie rejected');
      await expectStatus(() => ctx.lie(artist, 'artist tries to lie'), 403, 'artist lie rejected');
      await ctx.lie(second, lieTexts[second.id]);
      for (let j = 2; j < writers.length; j++) await ctx.lie(writers[j], lieTexts[writers[j].id]);
    } else {
      await ctx.lie(writers[0], lieTexts[writers[0].id]);
    }

    hs = await ctx.host();
    assert.equal(hs.phase, 'choose', `expected choose after all lies, got ${hs.phase}`);
    ok(hs.answers.length === writers.length + 1, 'answer list is real prompt plus every lie');
    ok(!JSON.stringify(hs).includes('"isReal"'), 'host state hides truth flags while choosing');
    const realAnswer = hs.answers.find((a) => a.text === prompt);
    ok(!!realAnswer, 'real answer is mixed into the shuffled list');

    for (const w of writers) {
      const ws = await ctx.player(w);
      ok(ws.answers.length === hs.answers.length, 'writer sees all answer choices');
      ok(!JSON.stringify(ws).includes('"isReal"'), 'writer state hides truth flags while choosing');
      ok(ws.you.canVote === true && ws.you.hasVoted === false, 'writer can vote');
    }
    await expectStatus(() => ctx.vote(artist, realAnswer.id), 403, 'artist vote rejected');
    await expectStatus(() => ctx.lie(artist, 'too late'), 409, 'lie after describe closed rejected');

    const ownLieByAuthor = {};
    for (const w of writers) {
      const ws = await ctx.player(w);
      const own = ws.answers.find((a) => a.isOwn);
      if (own) {
        ownLieByAuthor[w.id] = own.id;
        await expectStatus(() => ctx.vote(w, own.id), 400, 'voting for your own lie rejected');
      }
    }

    const before = new Map(active.map((p) => [p.id, (expectedScores.get(p.id) || 0)]));
    for (let k = writers.length - 1; k >= 0; k--) {
      const w = writers[k];
      let target = realAnswer.id;
      if (voteMode === 'mixed' && drawingCount === 0 && k === 1 && writers.length >= 2) {
        target = ownLieByAuthor[writers[0].id] || realAnswer.id;
      }
      // Vote in reverse so the last request (writers[0]) triggers the auto-reveal.
      const isReal = target === realAnswer.id;
      const authorId = isReal ? null : writers[0].id;
      if (k > 0) {
        await ctx.vote(w, target);
        let still = await ctx.host();
        ok(still.phase === 'choose', 'voting keeps the phase open until everyone has picked');
      } else {
        await ctx.vote(w, target);
      }
      if (isReal) {
        addScore(w.id, 1000 * mult);
        addScore(artist.id, 1000 * mult);
      } else {
        addScore(authorId, 500 * mult);
      }
    }

    hs = await ctx.host();
    assert.equal(hs.phase, 'reveal', `expected reveal, got ${hs.phase}`);
    const reals = hs.answers.filter((a) => a.isReal);
    ok(reals.length === 1 && reals[0].text === prompt, 'exactly one answer is revealed as real');
    ok(reals[0].author.id === artist.id, 'real answer is attributed to the artist');
    ok(hs.answers.every((a) => Array.isArray(a.voters)), 'every revealed answer lists its voters');
    ok(hs.voterCount === writers.length, 'all non-artist players voted');
    ok(hs.correctCount >= 0 && hs.correctCount <= writers.length, 'correct-voter count is in range');

    for (const p of active) {
      const hsPlayer = hs.players.find((x) => x.id === p.id);
      ok(hsPlayer.score === (expectedScores.get(p.id) || 0), `score for ${p.name} matches expected after reveal`);
    }
    const ws = await ctx.player(writers[0]);
    ok(ws.you.award && ws.you.award.points === (expectedScores.get(writers[0].id) || 0) - before.get(writers[0].id), 'reveal award matches the scoring rules');
    ok(ws.answers.some((a) => a.isReal), 'player state reveals truth flags after voting');

    await ctx.hostPost('advance', { expectedPhase: 'reveal' });
    drawingCount += 1;
  }
  return drawingCount;
}

try {
  // -------------------------------------------------------------------------
  // Main game: 3 players, 1 standard round + Last Chance, clean prompts, quick pace
  // -------------------------------------------------------------------------
  const created = await http('/api/rooms', { settings: { rounds: 1, lastChance: true, clean: true, pace: 'quick' } });
  const room = { code: created.code, hostKey: created.hostKey };
  const ctx = game(room, []);
  ok(/^[A-HJ-NP-Z]{4}$/.test(created.code), 'room code uses unambiguous letters');
  ok(created.joinUrl.includes(`/play?room=${created.code}`), 'join URL points at the player screen');

  const active = [];
  for (const name of ['Alice', 'Bob', 'Cara']) {
    const r = await ctx.join(name);
    active.push({ name, ...r });
  }
  ctx.active = active;
  ok(active.every((p) => !p.spectator), 'lobby joins are active players');
  await expectStatus(() => ctx.join('alice'), 409, 'duplicate player name rejected');
  for (const p of active) expectedScores.set(p.id, 0);

  let hs = await ctx.host();
  ok(hs.phase === 'lobby' && hs.players.length === 3 && hs.canStart === true, 'lobby shows three players and can start');
  ok(hs.players.every((p) => !('token' in p) && !('hostKey' in p)), 'public players do not expose secrets');

  // Settings are validated and clamped server-side.
  await ctx.hostPost('settings', { settings: { rounds: 9, clean: false, lastChance: true, pace: 'quick' } });
  hs = await ctx.host();
  ok(hs.settings.rounds === 3 && hs.settings.clean === false, 'settings are normalized');
  await expectStatus(() => http(`/api/rooms/${room.code}/settings`, { hostKey: 'wrong', settings: { rounds: 1 } }), 403, 'bad host key rejected');
  await ctx.hostPost('settings', { settings: { rounds: 1, clean: true, lastChance: true, pace: 'quick' } });

  await ctx.hostPost('start');
  hs = await ctx.host();
  assert.equal(hs.phase, 'draw');
  const pause = {paused:true, expectedDeadline:hs.deadline};
  await expectStatus(() => http(`/api/rooms/${room.code}/pause`, {...pause,hostKey:'wrong'}),403,'host only');
  await ctx.hostPost('pause',pause);
  const frozen = (await ctx.host()).pausedMs;
  await expectStatus(() => ctx.hostPost('advance'),409,'no skipping while paused');
  await expectStatus(() => ctx.submitDraw(active[0],'paused'),409,'no drawing submission while paused');
  await new Promise(resolve => setTimeout(resolve,300));
  ok(frozen>0 && (await ctx.player(active[0])).pausedMs===frozen,'same frozen time');
  await ctx.hostPost('pause',{...pause,paused:false});
  ok((await ctx.host()).deadline >= hs.deadline+250,'pause time restored');
  await expectStatus(() => ctx.hostPost('pause',pause),409,'stale pause rejected');
  ok(hs.players.length === 3 && hs.total === 3, 'draw phase has one prompt per active player');
  ok(!('prompt' in hs) && !JSON.stringify(hs).includes('"prompt"'), 'host draw state has no prompt field');

  const prompts = {};
  for (const p of active) {
    const ps = await ctx.player(p);
    ok(typeof ps.you.prompt === 'string' && ps.you.prompt.length > 5, 'player receives a secret prompt');
    ok(ps.you.hasSubmitted === false, 'player starts with nothing submitted');
    prompts[p.id] = ps.you.prompt;
  }
  ok(new Set(Object.values(prompts)).size === 3, 'each player gets a unique prompt');
  for (const prompt of Object.values(prompts)) ok(!JSON.stringify(hs).includes(prompt), 'host draw state does not leak any prompt');

  // Late joiner becomes audience.
  const dave = await ctx.join('Dave');
  ok(dave.spectator === true, 'late joiner becomes audience');
  const daveState = await ctx.player(dave);
  ok(daveState.you.spectator === true && !('prompt' in daveState.you), 'audience receives no prompt');
  await expectStatus(() => ctx.submitDraw(dave, 'dave'), 403, 'audience cannot submit a drawing');

  await ctx.submitDraw(active[0], active[0].name);
  await ctx.submitDraw(active[1], active[1].name);
  hs = await ctx.host();
  ok(hs.phase === 'draw' && hs.submittedCount === 2, 'draw phase waits for the last connected artist');
  await expectStatus(() => ctx.hostPost('advance', { expectedPhase: 'choose' }), 409, 'stale host advance rejected');
  await ctx.submitDraw(active[2], active[2].name);
  hs = await ctx.host();
  assert.equal(hs.phase, 'describe', 'all drawings in advances to describe');

  await fullRound(ctx, active, prompts, false, 'mixed');
  hs = await ctx.host();
  assert.equal(hs.phase, 'scores');
  ok(hs.nextStep === 'last-chance', 'after the standard round, Last Chance is next');
  ok(hs.leaderboard.every((p) => p.roundPoints === (expectedScores.get(p.id) || 0)), 'round deltas match expected round points');

  await ctx.hostPost('advance', { expectedPhase: 'scores' });
  hs = await ctx.host();
  assert.equal(hs.phase, 'draw');
  ok(hs.isLastChance === true && hs.multiplier === 2, 'Last Chance sets the double multiplier');
  ok(hs.roundLabel === 'Last Chance', 'round label switches to Last Chance');
  const lcPrompts = {};
  for (const p of active) {
    const ps = await ctx.player(p);
    ok(typeof ps.you.prompt === 'string' && !Object.values(prompts).includes(ps.you.prompt), 'Last Chance uses fresh prompts');
    lcPrompts[p.id] = ps.you.prompt;
    await ctx.submitDraw(p, p.name);
  }
  hs = await ctx.host();
  assert.equal(hs.phase, 'describe');

  await fullRound(ctx, active, lcPrompts, true, 'all-real');
  hs = await ctx.host();
  assert.equal(hs.phase, 'scores');
  ok(hs.nextStep === 'final', 'after Last Chance the final scores are next');

  await ctx.hostPost('advance', { expectedPhase: 'scores' });
  hs = await ctx.host();
  assert.equal(hs.phase, 'final');
  ok(Array.isArray(hs.winners) && hs.winners.length >= 1, 'final state announces winner(s)');
  ok(hs.gallery?.length === 6 && hs.gallery.every(d => d.answers.length === 3 && d.answers.flatMap(a=>a.voters).length===2), 'gallery keeps six drawings and every vote');
  ok((await fetch(base + hs.gallery[0].imageUrl)).ok,'round one art is still available');
  assert.ok(hs.gallery.every(d=>d.prompt && d.answers.some(a=>a.real) && d.answers.some(a=>!a.real && a.by && a.text)));
  assert.equal(new Set(hs.gallery.map(d=>d.round)).size,2);
  console.log('Gallery: six drawings across two rounds, each with a prompt, authored bluffs and two votes');
  ok(hs.trophies.some(t=>t.label==='Best Artist') && hs.trophies.some(t=>t.label==='Master Manipulator'), 'awards based on actual votes');
  assert.deepEqual((await ctx.player(active[0])).gallery,hs.gallery);
  const scored=Object.fromEntries(hs.trophies.map(t=>[t.label,t.count]));
  assert.deepEqual(scored,{'Best Artist':4,'Master Manipulator':1,'Most Gullible':1,'Funniest Bluff':0,'Most Confusing Drawing':1});
  console.log('Award counts',scored);
  const topScore = hs.leaderboard[0].score;
  ok(hs.leaderboard.every((p) => p.score === (expectedScores.get(p.id) || 0)), 'final scores match expected totals');
  ok(hs.winners.every((id) => hs.leaderboard.find((p) => p.id === id).score === topScore), 'winners are the top scorers');

  // Spectator sees final state but no award.
  const daveFinal = await ctx.player(dave);
  ok(daveFinal.you.spectator === true && !daveFinal.you.award, 'audience gets no award block in reveal/final');

  // Play again: lobby returns, spectators are promoted, scores reset.
  await ctx.hostPost('again');
  hs = await ctx.host();
  assert.equal(hs.phase, 'lobby');
  ok(hs.players.length === 4 && hs.players.every((p) => p.score === 0), 'play again resets scores and promotes audience');
  ok(hs.spectators.length === 0, 'promoted audience leaves no spectators');

  if (EXTERNAL_BASE) {
    // Cloudflare Worker transport: the same endpoint upgrades to a WebSocket.
    ok(typeof WebSocket === 'function', 'Node runtime provides WebSocket for the hosted transport check');
    const wsUrl = `${base.replace(/^http/, 'ws')}/api/rooms/${room.code}/events?hostKey=${encodeURIComponent(room.hostKey)}`;
    const firstState = await new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        try { ws.close(); } catch (_) { /* ignore */ }
        reject(new Error('WebSocket initial state timed out'));
      }, 6000);
      ws.onmessage = (event) => {
        clearTimeout(timer);
        try {
          const data = JSON.parse(event.data);
          ws.close();
          resolve(data);
        } catch (err) {
          reject(err);
        }
      };
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error('WebSocket connection failed'));
      };
    });
    ok(firstState.phase === 'lobby' && firstState.role === 'host', 'WebSocket sends an initial lobby state');
    ok(firstState.players.length === 4, 'WebSocket state shows the four lobby players');
  } else {
    // Local Node transport: Server-Sent Events.
    const ac = new AbortController();
    const sseRes = await fetch(`${base}/api/rooms/${room.code}/events?hostKey=${encodeURIComponent(room.hostKey)}`, { signal: ac.signal });
    ok(sseRes.ok && /text\/event-stream/.test(sseRes.headers.get('content-type') || ''), 'SSE endpoint responds with event-stream');
    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    let sseText = '';
    for (let i = 0; i < 4 && !sseText.includes('event: state'); i++) {
      const chunk = await reader.read();
      if (chunk.done) break;
      sseText += decoder.decode(chunk.value, { stream: true });
    }
    ok(sseText.includes('event: state') && sseText.includes('"phase":"lobby"'), 'SSE sends an initial lobby state');
    ac.abort();
  }

  // -------------------------------------------------------------------------
  // Host-skip scenario: 2 players, missing drawing placeholder, no lies
  // -------------------------------------------------------------------------
  const created2 = await http('/api/rooms', { settings: { rounds: 1, lastChance: false, clean: true, pace: 'quick' } });
  const room2 = { code: created2.code, hostKey: created2.hostKey };
  const ctx2 = game(room2, []);
  const two = [];
  for (const name of ['Maya', 'Nico']) {
    const r = await ctx2.join(name);
    two.push({ name, ...r });
  }
  two[0].name = 'Maya';
  two[1].name = 'Nico';
  await ctx2.hostPost('start');
  hs = await ctx2.host();
  assert.equal(hs.phase, 'draw');
  const duoTruth = new Map(await Promise.all(two.map(async p => [p.id,(await ctx2.player(p)).you.prompt])));
  await ctx2.submitDraw(two[0], 'Maya');
  // Nico never draws; host skips drawing time.
  await ctx2.hostPost('advance', { expectedPhase: 'draw' });
  hs = await ctx2.host();
  assert.equal(hs.phase, 'describe');
  let sawPlaceholder = false;
  let guard = 0;
  while (hs.phase !== 'scores' && guard < 12) {
    guard += 1;
    assert.equal(hs.phase, 'describe');
    const artistId = hs.drawing.artist.id;
    if (hs.drawing.imageUrl === null) sawPlaceholder = true;
    await ctx2.hostPost('advance', { expectedPhase: 'describe' });
    hs = await ctx2.host();
    assert.equal(hs.phase, 'choose');
    ok(new Set(hs.answers.map(a=>a.text)).size >= 2, 'missing lies never give away the answer');
    const voter = two.find((p) => p.id !== artistId);
    const voterState = await ctx2.player(voter);
    ok(voterState.you.canVote === true, 'the non-artist can vote');
    await ctx2.vote(voter, hs.answers.find(a=>a.text===duoTruth.get(artistId)).id);
    hs = await ctx2.host();
    assert.equal(hs.phase, 'reveal');
    ok(hs.correctCount === 1, 'single real answer gets the vote');
    await ctx2.hostPost('advance', { expectedPhase: 'reveal' });
    hs = await ctx2.host();
  }
  ok(sawPlaceholder, 'artist who ran out of time gets a placeholder drawing');
  assert.equal(hs.phase, 'scores');
  ok(hs.nextStep === 'final', 'no Last Chance when it is disabled');
  assert.deepEqual(hs.leaderboard.map(p=>[p.name,p.score]), [['Maya',1500],['Nico',1000]], 'duo rewards submitted art, not blanks');
  await ctx2.hostPost('advance', { expectedPhase: 'scores' });
  hs = await ctx2.host();
  assert.equal(hs.phase, 'final');
  ok(hs.winners.length === 1, 'duo can produce one winner');
  await ctx2.hostPost('again');
  await ctx2.hostPost('library',{enabled:true});
  await ctx2.hostPost('library',{replace:['Old memory','Secret peach','Pink cloud'],revision:0});
  await ctx2.hostPost('start',{recent:['Old memory']});
  assert.deepEqual((await Promise.all(two.map(async p=>(await ctx2.player(p)).you.prompt))).sort(),['Pink cloud','Secret peach']);

  // Misc HTTP checks.
  await expectStatus(() => http(`/api/rooms/ZZZZ/state?hostKey=nope`), 404, 'unknown room returns 404');
  await expectStatus(() => http(`/api/rooms/${room2.code}/state?hostKey=nope`), 403, 'host state requires the right key');
  const health = await http('/api/health');
  ok(health.ok === true && (EXTERNAL_BASE ? health.transport === 'ws' : health.rooms >= 2), 'health endpoint reports the active transport and rooms');

  console.log(`\nDrawsome smoke test (${EXTERNAL_BASE ? 'Worker/WebSocket' : 'local Node/SSE'}): ${passed} checks passed across a 3-player full game and a 2-player host-skip game.\n`);
} catch (err) {
  console.error('\nSMOKE TEST FAILED:', err.message);
  console.error(err.stack);
  process.exitCode = 1;
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
}
