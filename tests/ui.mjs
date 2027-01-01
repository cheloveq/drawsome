#!/usr/bin/env node
/**
 * Drawsome browser UI test (Playwright + Chrome).
 *
 * Runs a real 3-player game through the actual pages: lobby, settings, drawing
 * with tools + draft restore, lying, voting, reveal, standings, Last Chance,
 * finale, rematch, and a late-joining audience member.
 *
 * Usage: npm run test:ui          (needs `npm install` once)
 *        HEADED=1 npm run test:ui
 *        SHOT_DIR=/tmp/drawsome-shots npm run test:ui
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';

const require = createRequire(import.meta.url);
const { startServer } = require('../server.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOT_DIR = process.env.SHOT_DIR || path.join(ROOT, 'screenshots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

const EXTERNAL_BASE = process.env.BASE_URL ? process.env.BASE_URL.replace(/\/+$/, '') : null;
let server = null;
let BASE = EXTERNAL_BASE;
if (!EXTERNAL_BASE) {
  const started = await startServer(0, '127.0.0.1');
  server = started.server;
  BASE = `http://127.0.0.1:${started.port}`;
}
const NAMES = ['Alice', 'Bob', 'Cara'];
const TIMEOUT = 15000;
const HOST_VIEWPORT = {
  width: Number(process.env.HOST_W) || 1440,
  height: Number(process.env.HOST_H) || 900,
};

let passed = 0;
function ok(condition, message) {
  assert.ok(condition, message);
  passed += 1;
}

function attachDiagnostics(page, label, errors) {
  page.on('pageerror', (err) => errors.push(`${label} pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`${label} console: ${msg.text()}`);
  });
}

async function shot(page, name, fullPage = false) {
  await page.waitForTimeout(260);
  await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`), fullPage });
}

const channel = process.env.PW_CHANNEL === 'chromium' ? undefined : (process.env.PW_CHANNEL || 'chrome');
const browser = await chromium.launch({ ...(channel ? { channel } : {}), headless: !process.env.HEADED });
const errors = [];
const contexts = [];
let host;
let code;

async function newPlayerPage(name, roomCode) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  contexts.push(context);
  const page = await context.newPage();
  attachDiagnostics(page, name, errors);
  await page.goto(`${BASE}/play?room=${roomCode}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#joinForm', { timeout: TIMEOUT });
  await page.fill('#joinName', name);
  await page.click('#joinSubmit');
  return { name, context, page };
}

async function drawStroke(page, relPoints) {
  const box = await page.locator('#drawCanvas').boundingBox();
  assert.ok(box && box.width > 100, 'canvas is visible before drawing');
  const pts = relPoints.map(([rx, ry]) => ({ x: box.x + box.width * rx, y: box.y + box.height * ry }));
  await page.mouse.move(pts[0].x, pts[0].y);
  await page.mouse.down();
  for (const pt of pts.slice(1)) {
    await page.mouse.move(pt.x, pt.y, { steps: 10 });
  }
  await page.mouse.up();
}

async function hostWait(phase) {
  await host.waitForFunction((p) => document.getElementById('hostApp').dataset.phase === p, phase, { timeout: TIMEOUT });
}

async function hostText(selector) {
  return (await host.locator(selector).first().innerText()).trim();
}

async function waitPlayer(player, selector) {
  await player.page.waitForSelector(selector, { timeout: TIMEOUT });
}

async function clickVoteByText(page, text) {
  const clicked = await page.evaluate((wanted) => {
    const cards = [...document.querySelectorAll('.vote-card[data-vote]')];
    const card = cards.find((c) => {
      const p = c.querySelector('p');
      return p && p.textContent.trim() === wanted;
    });
    if (!card || card.disabled) return false;
    card.click();
    return true;
  }, text);
  assert.ok(clicked, `vote card for "${text}" should be clickable`);
}

async function checkSticker(page, selector, widths) {
  const original = page.viewportSize();
  const sticker = page.locator(selector);
  for (const width of widths) {
    await page.setViewportSize({ width, height: original.height });
    const aligned = await sticker.evaluate(async el => {
      await document.fonts.ready;
      const label = el.querySelector('span');
      const a = el.getBoundingClientRect(), b = label.getBoundingClientRect();
      return b.width > 0 && Math.abs(a.width - a.height) < 1 &&
        Math.abs(a.left + a.right - b.left - b.right) < 2 &&
        Math.abs(a.top + a.bottom - b.top - b.bottom) < 2 &&
        Math.hypot(label.scrollWidth, label.scrollHeight) <= el.clientWidth;
    });
    if (!aligned) errors.push(`${selector} text off-center or outside circle at ${width}px`);
  }
  await page.setViewportSize(original);
}

function money(n) {
  return Math.round(n).toLocaleString('en-US');
}

function fmtPlus(n) {
  return `+${money(n)}`;
}

try {
  // -------------------------------------------------------------------------
  // Host + lobby
  // -------------------------------------------------------------------------
  const hostContext = await browser.newContext({ viewport: HOST_VIEWPORT, deviceScaleFactor: 1 });
  contexts.push(hostContext);
  host = await hostContext.newPage();
  attachDiagnostics(host, 'host', errors);

  await host.goto(`${BASE}/`);
  await checkSticker(host, '.art-sticker', [320, 390, 768, 1024, 1440, 1920]);
  await host.goto(`${BASE}/host`, { waitUntil: 'domcontentloaded' });
  await host.waitForSelector('#qrSlot svg', { timeout: TIMEOUT });
  await hostWait('lobby');
  const chip = await hostText('#roomChip');
  const match = /Room\s+([A-Z]{4})/i.exec(chip);
  assert.ok(match, `room chip should show a code, got "${chip}"`);
  code = match[1];
  ok(code.length === 4, 'host opens a lobby with a 4-letter room code');
  ok(/\/play\?room=[A-Z]{4}/.test(await hostText('.lobby-url')), 'lobby shows the phone join address');
  await host.click('#qrSlot');
  await host.waitForSelector('#joinPoster[open] svg');
  ok(await hostText('#joinPoster strong') === code, 'big QR shows the current room');
  await host.keyboard.press('Escape');
  ok((await host.locator('#qrSlot svg').count()) === 1, 'lobby renders a QR code');
  ok(await host.locator('[data-action="start"]').isDisabled(), 'start is disabled with no players');

  const players = [];
  for (const name of NAMES) {
    const p = await newPlayerPage(name, code);
    await waitPlayer(p, '.pview--lobby');
    players.push(p);
  }
  await host.waitForFunction(() => document.querySelectorAll('.ticket:not(.ticket--empty)').length === 3, null, { timeout: TIMEOUT });
  ok((await host.locator('.ticket:not(.ticket--empty)').count()) === 3, 'host roster shows all three players');
  ok((await players[0].page.locator('.me-text strong').innerText()).trim() === 'Alice', 'player sees their own name in the lobby');
  await host.evaluate(() => Object.defineProperty(navigator, 'clipboard', {configurable:true, value:{writeText: async link => { window.invitation = link; }}}));
  await host.click('[data-action="invite"]');
  ok(await host.evaluate(code => { const url = new URL(window.invitation); return url.pathname === '/play' && url.search === '?room='+code && !url.hash; },code), 'invite copies just the player link');
  await host.evaluate(() => delete navigator.clipboard);
  await shot(host, 'host-01-lobby');
  await shot(players[0].page, 'player-01-lobby');

  // Rounds = 1, keep everything else at the helpful defaults.
  await host.click('[data-action="setting"][data-name="rounds"][data-value="1"]');
  await host.waitForFunction(() => document.querySelector('[data-action="setting"][data-name="rounds"][data-value="1"]').classList.contains('is-on'));
  ok((await hostText('.session-plan')).includes('6 drawings'), 'three players, one round plus Last Chance = six drawings');

  // -------------------------------------------------------------------------
  // Round 1: drawing
  // -------------------------------------------------------------------------
  await host.click('[data-action="start"]');
  await hostWait('draw');
  for (const p of players) await waitPlayer(p, '.pview--draw');
  ok(true, 'all players receive the drawing screen');

  const drawUi = await players[0].page.evaluate(() => {
    const c = document.getElementById('drawCanvas').getBoundingClientRect();
    const submit = document.getElementById('submitDrawingBtn').getBoundingClientRect();
    return {
      width: c.width,
      height: c.height,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      submitBottom: submit.bottom,
      swatches: document.querySelectorAll('[data-color]').length,
      hasRedo: !!document.getElementById('redoBtn'),
    };
  });
  ok(drawUi.swatches === 3, 'palette is limited to three shades of one colour');
  ok(drawUi.width >= 380 && drawUi.height >= 500 && Math.abs(drawUi.height / drawUi.width - 4 / 3) < 0.02, `canvas is the main focus on a phone (${Math.round(drawUi.width)}x${Math.round(drawUi.height)}, 3:4)`);
  ok((drawUi.width * drawUi.height) / (drawUi.viewportWidth * drawUi.viewportHeight) >= 0.55, 'canvas takes up most of the phone viewport');
  ok(drawUi.submitBottom <= drawUi.viewportHeight + 1, 'submit stays on screen with the larger canvas at 390x844');
  ok(drawUi.hasRedo, 'redo control is present');

  for (const [width,height] of [[320,568],[360,640],[375,667],[390,844]]) {
    const page = players[0].page;
    await page.setViewportSize({width,height});
    const fit = await page.evaluate(() => {
      const p = document.querySelector('.prompt-text'), text = p.textContent;
      p.textContent = 'a superhero whose only power is coupons';
      const bottom = document.querySelector('#submitDrawingBtn').getBoundingClientRect().bottom;
      const canvas = document.querySelector('#drawCanvas').getBoundingClientRect();
      p.textContent = text;
      return {bottom,w:canvas.width,h:canvas.height,vh:innerHeight,vw:innerWidth};
    });
    console.log(width,height,fit);
    ok(fit.bottom <= height+1 && fit.w >= width*.84 && Math.abs(fit.h-fit.w*4/3)<2, `drawing and submit fit ${width}x${height}`);
  }
  await host.click('[data-expected="draw"]');
  await host.waitForSelector('#early[open]');
  await host.click('#early [value="wait"]');
  ok(await host.locator('#hostApp[data-phase="draw"]').isVisible(), 'cancel early end keeps everyone drawing');
  await host.keyboard.press('ArrowRight');
  await host.waitForTimeout(300);
  ok(await host.locator('#hostApp').getAttribute('data-phase') === 'draw', 'arrow cannot end a timed turn');
  const prompts = {};
  for (const p of players) {
    prompts[p.name] = (await p.page.locator('.prompt-text').innerText()).trim();
    ok(prompts[p.name].length > 5, `${p.name} sees a secret prompt`);
  }
  ok(new Set(Object.values(prompts)).size === 3, 'prompts are unique per player');
  await shot(host, 'host-02-draw');

  // Late joiner becomes audience mid-draw.
  const dax = await newPlayerPage('Dax', code);
  await waitPlayer(dax, '.pview--draw-done');
  ok((await dax.page.locator('#drawCanvas').count()) === 0, 'audience member gets no drawing canvas');
  ok((await dax.page.locator('.pview--draw-done h1').innerText()).includes('artists are working'), 'audience member sees the drawing-break view');

  // Alice exercises the tools, clears, draws for real, then reloads to prove draft restore.
  const alice = players[0];
  await drawStroke(alice.page, [[0.18, 0.3], [0.32, 0.22], [0.44, 0.34]]);
  ok(await alice.page.locator('#submitDrawingBtn').isEnabled(), 'drawing enables the submit button');
  const image = () => alice.page.locator('#drawCanvas').evaluate(c => c.toDataURL());
  const before = await image();
  await host.click('#pauseBtn');
  await Promise.all(players.map(p => p.page.waitForSelector('#pausedNotice')));
  await host.waitForSelector('#pauseBtn:has-text("Resume")');
  const held = await hostText('#stageClock');
  await host.waitForTimeout(1250);
  ok(held === await hostText('#stageClock') && held === await alice.page.innerText('#timeHeld') && /\d+:\d\d/.test(held),'frozen timer matches across devices');
  await host.reload();
  await host.waitForSelector('#pauseBtn:has-text("Resume")');
  await host.click('#pauseBtn');
  await alice.page.waitForSelector('#pausedNotice',{state:'hidden'});
  ok(before === await image(),'pause preserves drawing');
  await host.waitForFunction(t=>document.querySelector('#stageClock').textContent!==t,held,{timeout:3500});
  ok(await alice.page.locator('#redoBtn').isDisabled(), 'redo is unavailable before an undo');
  await alice.page.click('[data-color="1"]');
  await alice.page.click('[data-size="2"]');
  await drawStroke(alice.page, [[0.5, 0.4], [0.62, 0.5], [0.72, 0.42]]);
  await alice.page.click('#undoBtn');
  ok(await alice.page.locator('#redoBtn').isEnabled(), 'undo makes redo available');
  await alice.page.click('#redoBtn');
  ok(await alice.page.locator('#redoBtn').isDisabled(), 'redo restores the undone stroke and then disables itself');
  await alice.page.click('#undoBtn');
  await alice.page.click('#eraserBtn');
  ok((await alice.page.locator('#eraserBtn').getAttribute('class')).includes('is-active'), 'eraser toggles on');
  await drawStroke(alice.page, [[0.2, 0.32], [0.42, 0.32]]);
  await alice.page.click('[data-color="0"]');
  ok(!(await alice.page.locator('#eraserBtn').getAttribute('class')).includes('is-active'), 'picking a shade turns the eraser off');
  await alice.page.click('#clearBtn');
  ok((await alice.page.locator('#clearBtn').innerText()).trim() === 'Tap again', 'first clear click asks for confirmation');
  await alice.page.click('#clearBtn');
  ok(await alice.page.locator('#submitDrawingBtn').isDisabled(), 'confirmed clear empties the canvas');
  ok(await alice.page.locator('#redoBtn').isDisabled(), 'clear discards redo history');
  await alice.page.click('[data-color="0"]');
  await alice.page.click('[data-size="1"]');
  await drawStroke(alice.page, [[0.2, 0.68], [0.25, 0.4], [0.34, 0.56], [0.43, 0.36], [0.5, 0.64]]);
  await alice.page.click('[data-color="2"]');
  await drawStroke(alice.page, [[0.3, 0.76], [0.52, 0.7], [0.72, 0.78]]);
  await alice.page.click('[data-color="1"]');
  await drawStroke(alice.page, [[0.68, 0.3], [0.74, 0.3], [0.74, 0.4], [0.68, 0.4], [0.68, 0.3]]);
  ok(true, 'three shades, brush sizes, eraser, undo, redo and clear all respond');
  await shot(alice.page, 'player-02-draw');

  await alice.page.reload({ waitUntil: 'domcontentloaded' });
  await waitPlayer(alice, '.pview--draw');
  await alice.page.waitForSelector('#submitDrawingBtn:not([disabled])', { timeout: TIMEOUT });
  ok(await alice.page.locator('#canvasHint').isHidden(), 'draft is restored after reload (hint hidden, submit enabled)');
  ok((await alice.page.locator('.prompt-text').innerText()).trim() === prompts.Alice, 'same prompt is restored after reload');
  ok(true, 'player reconnects and keeps their drawing after a refresh');

  await alice.page.click('#submitDrawingBtn');
  await waitPlayer(alice, '.pview--draw-done');
  ok((await alice.page.locator('.pview--draw-done h1').innerText()).includes('Masterpiece'), 'submitting shows the locked-in view');
  ok((await alice.page.locator('.preview-frame img,.prompt-text,#drawCanvas').count()) === 0, 'submitted drawing and prompt stay private');
  await shot(alice.page, 'player-03-draw-done');

  // Bob and Cara draw simple pictures and submit.
  await drawStroke(players[1].page, [[0.22, 0.62], [0.36, 0.3], [0.5, 0.64], [0.64, 0.32], [0.78, 0.62]]);
  await players[1].page.click('[data-color="2"]');
  await drawStroke(players[1].page, [[0.26, 0.74], [0.72, 0.74]]);
  ok(true, 'Bob can draw with multiple shades');
  await players[1].page.click('#submitDrawingBtn');
  await waitPlayer(players[1], '.pview--draw-done');

  await drawStroke(players[2].page, [[0.3, 0.35], [0.6, 0.35], [0.6, 0.65], [0.3, 0.65], [0.3, 0.35]]);
  await drawStroke(players[2].page, [[0.45, 0.5], [0.55, 0.5]]);
  await players[2].page.click('#submitDrawingBtn');
  await hostWait('describe');
  ok(true, 'the last drawing submission moves the room to lying');

  await Promise.all(players.map((p) => waitPlayer(p, '.pview--describe')));
  await shot(host, 'host-03-describe');
  const firstArtist = await hostText('.artist-tag strong');
  ok(NAMES.includes(firstArtist), 'host shows which artist drew the first picture');
  const firstWriters = players.filter((p) => p.name !== firstArtist);
  await waitPlayer(players.find((p) => p.name === firstArtist), '.watch-note');
  ok((await players.find((p) => p.name === firstArtist).page.locator('.watch-note h2').innerText()).includes('Sit tight'), 'artist cannot write a lie on their own drawing');
  await waitPlayer(firstWriters[0], '#lieForm');
  await shot(firstWriters[0].page, 'player-03-describe-writer');
  await shot(players.find((p) => p.name === firstArtist).page, 'player-03-describe-artist');

  // -------------------------------------------------------------------------
  // Round 1: lie, vote, reveal, for each of the three drawings
  // -------------------------------------------------------------------------
  const expected = Object.fromEntries(NAMES.map((n) => [n, 0]));
  const active = players;

  async function playDrawPhases({ roundNo, artist, writers, drawingNo, isLC, votePattern }) {
    ok(active.some((p) => p.name === artist), `${artist} is an active player`);
    ok(writers.length === 2, 'two writers per drawing in a 3-player game');

    // Writers' views: artist gets the watch note, writers get the lie form.
    await waitPlayer(active.find((p) => p.name === artist), '.watch-note');
    for (const w of writers) await waitPlayer(w, '#lieForm');
    ok(true, 'role-specific lying views are rendered');

    const lieTexts = {};
    lieTexts[writers[0].name] = `A suspicious ${roundNo === 'LC' ? 'last' : 'little'} goose`;
    lieTexts[writers[1].name] = `Taxes for ${roundNo === 'LC' ? 'winners' : 'goblins'}`;

    // Typing persistence: second writer submits while first is mid-sentence.
    ok(await writers[0].page.isDisabled('#lieSubmit'), 'blank bluff cannot be submitted');
    await writers[0].page.fill('#lieInput', 'A suspicious');
    const phone = writers[0].page;
    if (drawingNo === 1) {
      await phone.reload();
      await phone.waitForSelector('#lieInput');
      ok(await phone.inputValue('#lieInput') === 'A suspicious', 'refresh restores only this turn’s bluff');
      ok(await phone.innerText('#lieCount') === '12 / 64', 'restored counter matches draft');
    }
    await phone.click('button.mini-art');
    await phone.waitForSelector('dialog.art-view[open] img');
    await phone.keyboard.press('Escape');
    ok(await phone.inputValue('#lieInput') === 'A suspicious', 'inspecting the art preserves the bluff');
    await host.click('.inspect-art');
    await host.waitForSelector('dialog.art-view[open]');
    await host.keyboard.press('Escape');
    await writers[1].page.fill('#lieInput', lieTexts[writers[1].name]);
    await writers[1].page.click('#lieSubmit');
    await waitPlayer(writers[1], '.submitted-note');
    await writers[0].page.waitForTimeout(350);
    ok((await writers[0].page.inputValue('#lieInput')) === 'A suspicious', 'incoming room updates do not wipe a lie being typed');
    await writers[0].page.fill('#lieInput', lieTexts[writers[0].name]);
    await writers[0].page.click('#lieSubmit');
    await hostWait('choose');
    ok(true, 'all lies submitted moves to voting');
    await Promise.all(active.map((p) => waitPlayer(p, '.pview--choose')));

    ok(await phone.evaluate(() => sessionStorage.getItem('drawsome.unsentTitle') === null), 'bluff draft cleared after submission');
    for (const [page, selector] of [[phone, '.vote-card p'], [host, '.answer-card p']]) {
      ok(await page.locator(selector).evaluateAll(rows => rows.length === 3 && rows.every(row => getComputedStyle(row, '::first-letter').textTransform === 'none' && !/^[A-Z]/.test(row.textContent))), 'lowercase voting entries');
    }
    if (drawingNo === 1 && !isLC) {
      for (const [width, height] of [[320,568],[390,844]]) {
        await phone.setViewportSize({width,height});
        await phone.evaluate(() => document.fonts.ready);
        ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('.vote-cards').getBoundingClientRect().bottom <= innerHeight), `all three choices fit at ${width}`);
      }
    }
    // Artist sees a read-only list; writers get real buttons.
    const artistPage = active.find((p) => p.name === artist).page;
    ok((await artistPage.locator('.vote-cards.is-readonly').count()) === 1, 'artist gets a read-only answer list');
    ok((await artistPage.locator('button.vote-card').count()) === 0, 'artist has no voting buttons');
    for (const w of writers) {
      ok((await w.page.locator('button.vote-card[data-vote]').count()) === 3, 'writer sees real, own lie and the other lie as vote options');
    }
    await artistPage.locator('.vote-cards.is-readonly').waitFor({ timeout: TIMEOUT });
    ok((await writers[0].page.locator('.vote-hint').count()) === 1, 'voting warning appears above the answer cards');
    ok((await host.locator('.answer-card').count()) === 3, 'host shows three answers during voting');
    if (drawingNo === 1) {
      await shot(host, isLC ? 'host-07-lastchance-choose' : 'host-04-choose');
      await shot(writers[0].page, isLC ? 'player-07-lastchance-choose' : 'player-04-choose');
    }

    const realText = prompts[artist];
    const plan = votePattern.map((entry) => {
      const targetName = entry.real ? realText : lieTexts[entry.writer].replace(/^./,c=>c.toLowerCase());
      return { ...entry, targetText: targetName };
    });

    // Click votes one writer at a time; the first click locks that page immediately.
    for (const entry of plan) {
      const voter = active.find((p) => p.name === entry.voter);
      await clickVoteByText(voter.page, entry.targetText);
      await voter.page.waitForTimeout(120);
    }
    await hostWait('reveal');
    await Promise.all(active.map((p) => waitPlayer(p, '.pview--reveal')));

    const realShown = (await host.locator('.answer-result.is-real .answer-result__copy p').innerText()).trim();
    ok(realShown === realText, 'reveal highlights the actual prompt');
    ok((await host.locator('.answer-result').count()) === 3, 'reveal lists every answer');
    ok((await host.locator('.answer-result.is-real').count()) === 1, 'only one answer is marked real');

    // Expected score math.
    const mult = isLC ? 2 : 1;
    const roundDelta = {};
    for (const entry of plan) {
      if (entry.real) {
        expected[entry.voter] += 1000 * mult;
        expected[artist] += 1000 * mult;
        roundDelta[entry.voter] = (roundDelta[entry.voter] || 0) + 1000 * mult;
        roundDelta[artist] = (roundDelta[artist] || 0) + 1000 * mult;
      } else {
        expected[entry.writer] += 500 * mult;
        roundDelta[entry.writer] = (roundDelta[entry.writer] || 0) + 500 * mult;
      }
    }
    for (const p of active) {
      await p.page.waitForSelector('.award-total',{state:'visible', timeout:9000});
      const shown = (await p.page.locator('.award-total').innerText()).trim();
      ok(shown === fmtPlus(roundDelta[p.name] || 0), `${p.name}'s revealed haul is ${fmtPlus(roundDelta[p.name] || 0)} (got ${shown})`);
    }
    if (isLC) {
      ok((await host.locator('.double-note').count()) === 1, 'Last Chance reveal calls out the doubled points');
    }
    if (drawingNo === 1) {
      await shot(host, isLC ? 'host-08-lastchance-reveal' : 'host-05-reveal');
      const scorer = [...active].sort((a, b) => (roundDelta[b.name] || 0) - (roundDelta[a.name] || 0))[0];
      await shot(active.find((p) => p.name === scorer.name).page, isLC ? 'player-08-lastchance-reveal' : 'player-05-reveal');
    }
    return { lieTexts };
  }

  // ----- Drawings 1..3 of round 1 -----
  for (let drawingNo = 1; drawingNo <= 3; drawingNo++) {
    if (drawingNo > 1) {
      await host.keyboard.press('ArrowRight');
      await hostWait('describe');
      await Promise.all(active.map((p) => waitPlayer(p, '.pview--describe')));
    }
    const artist = (await hostText('.artist-tag strong')) || firstArtist;
    const writers = active.filter((p) => p.name !== artist);
    if (drawingNo === 1) {
      ok(writers[0].name === firstWriters[0].name && writers[1].name === firstWriters[1].name, 'drawing 1 writers match the first artist');
    }
    let votePattern;
    if (drawingNo === 1) {
      votePattern = [
        { voter: writers[0].name, real: true },
        { voter: writers[1].name, real: false, writer: writers[0].name },
      ];
    } else if (drawingNo === 2) {
      votePattern = [
        { voter: writers[0].name, real: true },
        { voter: writers[1].name, real: true },
      ];
    } else {
      votePattern = [
        { voter: writers[1].name, real: true },
        { voter: writers[0].name, real: false, writer: writers[1].name },
      ];
    }
    await playDrawPhases({ roundNo: 'R1', artist, writers, drawingNo, isLC: false, votePattern });
  }

  // After the third reveal we advance to standings.
  await host.click('[data-action="advance"][data-expected="reveal"]');
  await hostWait('scores');
  await Promise.all(active.map((p) => waitPlayer(p, '.pview--scores')));
  ok((await hostText('.next-card strong')) === 'Last Chance', 'standings announce Last Chance up next');
  ok((await hostText('.scene-foot .btn')).includes('Start Last Chance'), 'host gets a Start Last Chance button');
  ok((await host.locator('.board-row').count()) === 3, 'standings list all three players');
  await shot(host, 'host-05-scores');
  await shot(active[0].page, 'player-06-scores');

  // -------------------------------------------------------------------------
  // Last Chance: double points, fresh prompts
  // -------------------------------------------------------------------------
  const oldPrompts = { ...prompts };
  await host.click('[data-action="advance"][data-expected="scores"]');
  await hostWait('draw');
  await Promise.all(active.map((p) => waitPlayer(p, '.pview--draw')));
  ok((await hostText('.host-chip--phase')).toLowerCase().includes('last chance'), 'host header switches to Last Chance');
  for (const p of active) {
    prompts[p.name] = (await p.page.locator('.prompt-text').innerText()).trim();
    ok(prompts[p.name] !== oldPrompts[p.name], `${p.name} gets a fresh Last Chance prompt`);
  }
  await shot(host, 'host-07-lastchance-draw');

  for (const p of active) {
    await drawStroke(p.page, [[0.24, 0.3], [0.36, 0.6], [0.48, 0.34], [0.6, 0.62], [0.74, 0.36]]);
    await p.page.click('[data-color="2"]');
    await drawStroke(p.page, [[0.28, 0.72], [0.72, 0.72]]);
    await p.page.click('#submitDrawingBtn');
    if (p !== active[2]) await waitPlayer(p, '.pview--draw-done');
  }
  await hostWait('describe');
  await Promise.all(active.map((p) => waitPlayer(p, '.pview--describe')));
  ok(true, 'Last Chance drawing submissions advance to lying');

  for (let drawingNo = 1; drawingNo <= 3; drawingNo++) {
    if (drawingNo > 1) {
      await host.keyboard.press('ArrowRight');
      await hostWait('describe');
      await Promise.all(active.map((p) => waitPlayer(p, '.pview--describe')));
    }
    const artist = await hostText('.artist-tag strong');
    const writers = active.filter((p) => p.name !== artist);
    const votePattern = writers.map((w) => ({ voter: w.name, real: true }));
    await playDrawPhases({ roundNo: 'LC', artist, writers, drawingNo, isLC: true, votePattern });
  }

  await host.click('[data-action="advance"][data-expected="reveal"]');
  await hostWait('scores');
  await Promise.all(active.map((p) => waitPlayer(p, '.pview--scores')));
  ok((await hostText('.next-card strong')) === 'Final scores', 'final standings screen leads to the finale');
  await shot(host, 'host-09-scores-final');

  // -------------------------------------------------------------------------
  // Finale
  // -------------------------------------------------------------------------
  const topScore = Math.max(...NAMES.map((n) => expected[n]));
  const winnerNames = NAMES.filter((n) => expected[n] === topScore);
  await host.click('[data-action="advance"][data-expected="scores"]');
  await hostWait('final');
  await Promise.all([...active, dax].map((p) => waitPlayer(p, '.pview--final')));
  const finalHeading = await hostText('.final-head h1');
  ok(winnerNames.some((n) => finalHeading.includes(n)), 'host finale names the winner(s)');
  ok((await host.locator('.podium-card').count()) === 3, 'host finale builds a three-place podium');
  const podiumScores = (await host.locator('.podium-score').allInnerTexts()).map((txt) => Number(txt.replace(/[^0-9]/g, '')));
  const sortedScores = NAMES.map((n) => expected[n]).sort((a, b) => b - a);
  ok(podiumScores.slice().sort((a, b) => b - a).every((score, i) => score === sortedScores[i]), 'podium scores match expected totals');
  ok((await host.locator('.final-stamp').count()) === 1, 'finale shows the legendary stamp');
  await checkSticker(host, '.final-stamp', [1024, 1440, 1920]);
  await shot(host, 'host-10-final');

  for (const p of active) {
    const champion = (await p.page.locator('.champion-score').innerText()).trim();
    ok(champion === `${money(topScore)} pts` || champion === `${money(topScore)} pts each`, `${p.name}'s finale shows the top score`);
    const isWinner = winnerNames.includes(p.name);
    ok((await p.page.locator('.champion-card.is-you').count()) === (isWinner ? 1 : 0), `${p.name}'s finale highlights them only if they won`);
  }
  const winnerPage = active.find((p) => winnerNames.includes(p.name)).page;
  await shot(winnerPage, 'player-10-final-win');
  ok((await dax.page.locator('.pview--final .champion-card.is-you').count()) === 0, 'audience member is never highlighted as a winner');
  ok((await dax.page.locator('.pview--final .p-lede').innerText()).includes('audience'), 'audience member gets a watching-from-the-sidelines finale');

  // -------------------------------------------------------------------------
  // Rematch: audience is promoted, scores reset
  // -------------------------------------------------------------------------
  await host.click('[data-action="again"]');
  await hostWait('lobby');
  await Promise.all([...active, dax].map((p) => waitPlayer(p, '.pview--lobby')));
  await host.waitForFunction(() => document.querySelectorAll('.ticket:not(.ticket--empty)').length === 4, null, { timeout: TIMEOUT });
  ok((await host.locator('.ticket:not(.ticket--empty)').count()) === 4, 'play again promotes the audience member into the lobby');
  ok((await dax.page.locator('.me-label').innerText()).trim().toLowerCase() === 'playing as', 'the promoted audience member is now an active player');
  ok(await dax.page.locator('#scorePill').isHidden(), 'score pill is hidden back in the lobby');
  ok((await host.locator('[data-action="start"]').isEnabled()), 'start button is ready for the rematch');
  await shot(host, 'host-11-lobby-again');

  // -------------------------------------------------------------------------
  ok(errors.length === 0, `browser reported no errors, got: ${errors.join(' | ')}`);
  console.log(`\nDrawsome UI test (${EXTERNAL_BASE ? 'external Worker' : 'local Node'}): ${passed} checks passed. Screenshots: ${SHOT_DIR}\n`);
} catch (err) {
  console.error('\nUI TEST FAILED:', err.message);
  console.error(err.stack);
  if (errors.length) console.error('Browser errors:', errors.join('\n'));
  try {
    for (const [i, ctx] of contexts.entries()) {
      const pages = ctx.pages();
      if (pages[0]) {
        await pages[0].screenshot({ path: path.join(SHOT_DIR, `failure-${i}.png`) }).catch(() => {});
      }
    }
  } catch (_) {
    /* ignore */
  }
  process.exitCode = 1;
} finally {
  await browser.close().catch(() => {});
  if (server) await new Promise((resolve) => server.close(resolve));
}
