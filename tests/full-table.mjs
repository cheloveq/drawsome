#!/usr/bin/env node
/**
 * Full-table host check: 8 players, one seating, dense leaderboard and podium.
 * Players are driven through the API; the host screen is a real browser page.
 * Usage: npm run test:full    (SHOT_DIR to choose where screenshots go)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';

const require = createRequire(import.meta.url);
const { startServer } = require('../server.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOT_DIR = process.env.SHOT_DIR || path.join(ROOT, 'screenshots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

const NAMES = ['Alice', 'Bob', 'Cara', 'Dax', 'Eve', 'Finn', 'Gia', 'Hugo'];
const EXTERNAL_BASE = process.env.BASE_URL ? process.env.BASE_URL.replace(/\/+$/, '') : null;
let server = null;
let BASE = EXTERNAL_BASE;
if (!EXTERNAL_BASE) {
  const started = await startServer(0, '127.0.0.1');
  server = started.server;
  BASE = `http://127.0.0.1:${started.port}`;
}
let passed = 0;
function ok(condition, message) {
  assert.ok(condition, message);
  passed += 1;
}

async function http(url, body) {
  const res = await fetch(BASE + url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${res.status} ${data.error || ''}`);
  return data;
}

// Build a small, genuinely valid PNG so the host's drawing <img> renders in screenshots.
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const name = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])), 0);
  return Buffer.concat([len, name, data, crc]);
}
function makeImage(seed) {
  const W = 420;
  const H = 315;
  const stride = W * 3 + 1;
  const raw = Buffer.alloc(stride * H);
  for (let y = 0; y < H; y++) {
    raw[y * stride] = 0;
    for (let x = 0; x < W; x++) {
      const i = y * stride + 1 + x * 3;
      raw[i] = 255;
      raw[i + 1] = 253;
      raw[i + 2] = 247;
    }
  }
  const set = (x, y, c) => {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const i = y * stride + 1 + x * 3;
    raw[i] = c[0];
    raw[i + 1] = c[1];
    raw[i + 2] = c[2];
  };
  const line = (x0, y0, x1, y1, c, thickness = 9) => {
    const steps = Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) * 1.6);
    const r = thickness / 2;
    for (let s = 0; s <= steps; s++) {
      const x = x0 + ((x1 - x0) * s) / steps;
      const y = y0 + ((y1 - y0) * s) / steps;
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (dx * dx + dy * dy <= r * r) set(x + dx, y + dy, c);
    }
  };
  const ink = [27, 22, 17];
  const palette = [
    [255, 90, 74],
    [47, 107, 255],
    [47, 174, 91],
    [138, 79, 255],
    [255, 105, 180],
    [14, 159, 152],
    [244, 160, 0],
    [255, 98, 82],
  ];
  const accent = palette[seed % palette.length];
  // A wobbly little house, a sun, and some grass: enough to read as a drawing.
  line(120, 170, 210, 95, ink, 10);
  line(210, 95, 300, 172, ink, 10);
  line(122, 170, 122, 258, ink, 10);
  line(298, 170, 298, 258, ink, 10);
  line(122, 258, 298, 258, ink, 10);
  line(180, 258, 180, 208, accent, 11);
  line(180, 208, 236, 208, accent, 11);
  line(236, 208, 236, 258, accent, 11);
  line(158, 196, 158, 222, ink, 10);
  line(262, 196, 262, 222, ink, 10);
  for (let a = 0; a < 360; a += 5) {
    const rad = (a * Math.PI) / 180;
    set(336 + Math.cos(rad) * 26, 74 + Math.sin(20 * Math.PI / 180) * 0 + Math.sin(rad) * 26, [244, 180, 0]);
    set(336 + Math.cos(rad) * 24, 74 + Math.sin(rad) * 24, [244, 180, 0]);
    set(337 + Math.cos(rad) * 25, 75 + Math.sin(rad) * 25, [244, 180, 0]);
  }
  for (let a = 0; a < 360; a += 6) {
    const rad = (a * Math.PI) / 180;
    for (let rr = 15; rr <= 25; rr += 2) set(336 + Math.cos(rad) * rr, 74 + Math.sin(rad) * rr, [244, 180, 0]);
  }
  line(58, 280, 366, 276, [14, 159, 152], 7);
  line(74, 286, 64, 270, [14, 159, 152], 5);
  line(84, 285, 92, 268, [14, 159, 152], 5);
  line(318, 284, 310, 268, [14, 159, 152], 5);
  line(330, 284, 340, 268, [14, 159, 152], 5);
  if (seed % 3 === 0) line(150, 150, 178, 160, accent, 8);
  if (seed % 3 === 1) line(246, 150, 274, 160, accent, 8);
  if (seed % 3 === 2) line(190, 150, 212, 136, accent, 8);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

const channel = process.env.PW_CHANNEL === 'chromium' ? undefined : (process.env.PW_CHANNEL || 'chrome');
const browser = await chromium.launch({ ...(channel ? { channel } : {}), headless: !process.env.HEADED });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
page.on('console', (msg) => msg.type() === 'error' && errors.push(`console: ${msg.text()}`));

async function hostWait(phase) {
  await page.waitForFunction((p) => document.getElementById('hostApp').dataset.phase === p, phase, { timeout: 15000 });
  await page.waitForTimeout(220);
}

async function shot(name) {
  await page.waitForTimeout(280);
  const metrics = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    sh: document.documentElement.scrollHeight,
    iw: innerWidth,
    ih: innerHeight,
  }));
  const phase = await page.evaluate(() => document.getElementById('hostApp').dataset.phase);
  await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`) });
  console.log(`  ${name} (${phase}): page ${metrics.sw}x${metrics.sh} in viewport ${metrics.iw}x${metrics.ih}`);
  ok(metrics.sw <= metrics.iw, `${name} has no horizontal overflow`);
  return metrics;
}

try {
  const room = await http('/api/rooms', { settings: { rounds: 1, lastChance: false, clean: true, pace: 'normal' } });
  const code = room.code;
  const hostKey = room.hostKey;
  const host = () => http(`/api/rooms/${code}/state?hostKey=${encodeURIComponent(hostKey)}`);
  const playerState = (p) => http(`/api/rooms/${code}/state?playerId=${encodeURIComponent(p.id)}&token=${encodeURIComponent(p.token)}`);
  const hostPost = (action, payload = {}) => http(`/api/rooms/${code}/${action}`, { ...payload, hostKey });
  const players = [];
  for (const name of NAMES) {
    const r = await http(`/api/rooms/${code}/join`, { name });
    players.push({ name, id: r.playerId, token: r.token });
  }
  ok(players.length === 8, 'eight players join the room');
  await assert.rejects(() => http(`/api/rooms/${code}/join`, { name: 'Ninth' }), /full/, 'ninth player is rejected while lobby is full');

  await page.goto(`${BASE}/host?room=${code}&key=${encodeURIComponent(hostKey)}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#qrSlot svg', { timeout: 15000 });
  await hostWait('lobby');
  await page.waitForFunction(() => document.querySelectorAll('.ticket:not(.ticket--empty)').length === 8);
  ok((await page.locator('.ticket:not(.ticket--empty)').count()) === 8, 'host lobby shows all eight players');
  await shot('full-01-lobby');

  await page.click('[data-action="start"]');
  await hostWait('draw');
  const prompts = {};
  for (const [index, p] of players.entries()) {
    const st = await playerState(p);
    prompts[p.id] = st.you.prompt;
    ok(typeof prompts[p.id] === 'string', 'every player has a prompt');
    await http(`/api/rooms/${code}/draw`, { playerId: p.id, token: p.token, image: makeImage(index) });
  }
  await hostWait('describe');
  await shot('full-02-describe');

  const hs0 = await host();
  const artistId = hs0.drawing.artist.id;
  const artists = players.filter((p) => p.id === artistId);
  const writers = players.filter((p) => p.id !== artistId);
  const prompt = prompts[artistId];
  ok(writers.length === 7, 'seven writers on the first drawing');

  for (let i = 0; i < writers.length; i++) {
    await http(`/api/rooms/${code}/lie`, { playerId: writers[i].id, token: writers[i].token, text: `A full-table whopper ${i + 1}` });
  }
  await hostWait('choose');
  ok((await page.locator('.answer-card').count()) === 8, 'host choose shows eight answers');
  ok((await page.locator('.answers-host--many').count()) === 1, 'dense choose layout activates for eight answers');
  await shot('full-03-choose');

  for (const w of writers) {
    const st = await playerState(w);
    const real = st.answers.find((a) => a.text === prompt);
    assert.ok(real, 'real answer present for voter');
    await http(`/api/rooms/${code}/vote`, { playerId: w.id, token: w.token, answerId: real.id });
  }
  await hostWait('reveal');
  ok((await page.locator('.answer-result').count()) === 8, 'host reveal shows eight answers');
  ok((await page.locator('.reveal-list--many').count()) === 1, 'dense reveal layout activates for eight answers');
  const realShown = (await page.locator('.answer-result.is-real .answer-result__copy p').innerText()).trim();
  ok(realShown === prompt, 'dense reveal highlights the real answer');
  await page.waitForTimeout(900);
  await shot('full-04-reveal');

  // Remaining seven drawings go through with no lies and no votes (host-forced).
  for (let d = 2; d <= 8; d++) {
    await page.click('[data-action="advance"][data-expected="reveal"]');
    await hostWait('describe');
    await page.click('[data-action="advance"][data-expected="describe"]');
    await page.click('#endEarly');
    await hostWait('choose');
    await page.click('[data-action="advance"][data-expected="choose"]');
    await page.click('#endEarly');
    await hostWait('reveal');
  }
  await page.click('[data-action="advance"][data-expected="reveal"]');
  await hostWait('scores');
  ok((await page.locator('.board--many').count()) === 1, 'eight-player standings use the two-column board');
  ok((await page.locator('.board-row').count()) === 8, 'eight-player standings list everyone');
  await shot('full-05-scores');

  await page.click('[data-action="advance"][data-expected="scores"]');
  await hostWait('final');
  ok((await page.locator('.podium-card').count()) === 3, 'eight-player finale has three podium cards');
  ok((await page.locator('.board--rest .board-row').count()) === 5, 'eight-player finale lists the remaining five players');
  await page.waitForTimeout(900);
  await shot('full-06-final');

  ok(errors.length === 0, `no browser errors, got: ${errors.join(' | ')}`);
  console.log(`\nDrawsome full-table check: ${passed} checks passed. Screenshots: ${SHOT_DIR}\n`);
} catch (err) {
  console.error('\nFULL-TABLE TEST FAILED:', err.message);
  console.error(err.stack);
  if (errors.length) console.error('Browser errors:', errors.join('\n'));
  await page.screenshot({ path: path.join(SHOT_DIR, 'full-failure.png') }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close().catch(() => {});
  if (server) await new Promise((resolve) => server.close(resolve));
}
