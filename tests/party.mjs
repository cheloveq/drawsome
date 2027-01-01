import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
const base=process.env.BASE_URL || 'http://localhost:3017';
const dir=mkdtempSync(tmpdir()+'/draw-party-');
console.log(base,dir);
const browser=await chromium.launch({channel:'chrome'}), errors=[];
async function page(width,height){const p=await browser.newPage({viewport:{width,height}});p.setDefaultTimeout(6000);p.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});return p;}
try {
 const h=await page(1280,720), phase=name=>h.waitForSelector(`#hostApp[data-phase=${name}]`);
 await h.goto(base+'/host');await phase('lobby');
 const code=(await h.innerText('#roomChip')).match(/[A-Z]{4}$/i)[0];
 const players=[];
 for(const name of ['June','Kai','Rosa']){
  const p=await page(390,844);players.push(p);await p.goto(base+'/play?room='+code);await p.fill('#joinName',name);await p.click('#joinSubmit');await p.waitForSelector('.pview--lobby');assert.equal(await p.locator('#suggestForm').count(),0);
 }
 await h.click('[data-name=rounds][data-value="1"]');await h.waitForSelector('[data-name=rounds][data-value="1"].is-on');await h.click('[data-name=lastChance]');await h.waitForSelector('[data-name=lastChance][aria-checked=false]');
 await players[0].click('#makeAvatar');await players[0].click('#faceCanvas');await players[0].click('#saveFace');await h.waitForSelector('.ticket__avatar img');
 await h.click('#libraryBtn');await h.check('#collectWords');await h.selectOption('#moderator',{label:'June'});await players[0].waitForSelector('#privateWords');
 const words=['a sleepy mango','a singing tram','a tiny universe'];
 await Promise.all(players.map(async (p,i)=>{await p.fill('#suggestWord',words[i]);await p.click('#suggestForm button');await p.waitForSelector('#suggestForm small:text("Added")');}));
 await players[0].waitForSelector('#privateWords li:nth-child(3)');
 await h.waitForSelector('#deckPlan:text("3 saved in room")');
 assert.ok(!(await h.innerText('body')).includes(words[1]));assert.ok(!(await players[2].innerText('body')).includes(words[1]));
 await players[0].fill('#privateWords li:first-child input','private edit');await players[0].click('#privateWords li:first-child button');await players[0].waitForSelector('#privateWords input[value="private edit"]');
 h.once('dialog',d=>d.accept());await h.selectOption('#moderator','');await h.waitForSelector('#words li:nth-child(3)');await h.getByText('private edit').waitFor();
 words.splice(0,3,...await h.locator('#words li span').allTextContents());const first=players[0];
 await first.fill('#suggestWord',words[0].toUpperCase());await first.click('#suggestForm button');await first.waitForSelector('#suggestForm small:text("Already")');
 await h.locator('#words li').filter({hasText:words[0]}).getByRole('button',{name:'Edit',exact:true}).click();words[0]='a mango in a tuxedo';await h.fill('#wordText',words[0]);await h.click('#wordSave');await h.getByText(words[0]).waitFor();
 await h.fill('#wordText','delete me');await h.click('#wordSave');h.once('dialog',d=>d.accept());await h.locator('#words li').filter({hasText:'delete me'}).getByText('Remove').click();await h.getByText('delete me').waitFor({state:'detached'});
 assert.deepEqual((await h.evaluate(c=>JSON.parse(localStorage.getItem('drawsome.words.'+c)),code)).sort(),words.slice().sort());
 await h.screenshot({path:dir+'/library.png'});await h.click('#libraryDone');await h.click('[data-action=start]');await phase('draw');
 await h.waitForSelector('.mini-avatar img[src^="data:image/png"]');
 const dealt=[];for(const p of players){dealt.push(await p.innerText('.prompt-text'));await p.click('#drawCanvas');await p.click('#submitDrawingBtn');}
 assert.deepEqual(dealt.slice().sort(),words.slice().sort());console.log('Concurrent suggestions, privacy, deduplication, editing, local save and dealing passed');
 for(let i=0;i<3;i++){
  await phase('describe');await Promise.all(players.map(p=>p.waitForSelector('.pview--describe')));
  const artist=(await Promise.all(players.map(p=>p.locator('#lieInput').count()))).indexOf(0);
  for(const [j,p] of players.entries())if(j!==artist){await p.fill('#lieInput','a duck number '+j);await p.click('#lieSubmit');}
  await phase('choose');for(const [j,p] of players.entries())if(j!==artist)await p.locator('button.vote-card').filter({hasText:artist===2 && j===1?'a duck number 0':dealt[artist]}).click();
  await phase('reveal');const voter=players[1];await voter.waitForSelector('.heart');assert.equal(await voter.locator('.heart').count(),2);
  await voter.locator('.heart[aria-label*="Rosa"]').click();await voter.waitForSelector('.heart[aria-pressed=true][aria-label*="Rosa"]');
  await voter.locator('.heart[aria-label*="June"]').click();await voter.waitForSelector('.heart[aria-pressed=true][aria-label*="June"]');
  if(!i){await voter.reload();await voter.waitForSelector('.heart[aria-pressed=true][aria-label*="June"]');await voter.screenshot({path:dir+'/heart.png',fullPage:true});}
  await voter.click('[data-react="😂"]');await h.waitForSelector('#liveReactions:text("😂")');
  await h.waitForSelector(artist===2?'.reveal-summary:text("June fooled Kai!")':'.reveal-summary:text("guessed")');
  await h.click('[data-expected=reveal]');
 }
 await phase('scores');assert.equal(await h.evaluate(()=>JSON.parse(localStorage['drawsome.recent']).length),3);await h.click('[data-expected=scores]');await phase('final');
 for(const p of [h,players[0]]) {
   await p.click('#showGallery');await p.waitForSelector('#gallery article:nth-of-type(3)');
   assert.match(await p.innerText('#gallery'),/Funniest Bluff/);
   assert.match(await p.innerText('#gallery'),/June: a duck number 0 · 2 hearts/);
   for(const selector of ['#gallery article button','#collage']) {
     const [download]=await Promise.all([p.waitForEvent('download'),p.locator(selector).first().click()]);
     assert.equal(await download.failure(),null);assert.match(download.suggestedFilename(),/\.png$/);
   const bytes=readFileSync(await download.path());
   assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
   const dimensions=[bytes.readUInt32BE(16),bytes.readUInt32BE(20)];
   assert.deepEqual(dimensions,selector==='#collage'?[1080,1620]:[960,1440]);
   console.log(p===h?'host':'phone',selector,dimensions,bytes.length,'bytes');
   }
   await p.keyboard.press('Escape');
 }
 for (const p of [h,...players]) { assert.equal(await p.innerText('.fan-award strong'),'June');assert.match(await p.innerText('.fan-award'),/3 hearts/i); }
 await h.waitForTimeout(600);await h.screenshot({path:dir+'/final.png'});console.log('Heart changes, reload, independent winner on host + phones passed');
 await h.click('[data-action=again]');await phase('lobby');await h.goto(base+'/host?room=ZZZZZ');await phase('lobby');assert.notEqual((await h.innerText('#roomChip')).slice(-4),code);await h.click('#libraryBtn');await h.selectOption('#savedLists','drawsome.words.'+code);await h.click('#loadList');await h.waitForSelector('#words li:nth-child(3)');assert.deepEqual((await h.locator('#words li span').allTextContents()).sort(),words.sort());assert.deepEqual(errors,[]);console.log('Fresh room loaded saved library; no browser errors');
} catch (err) {
 for(const ctx of browser.contexts()) for(const p of ctx.pages()) console.log((await p.innerText('body')).slice(0,320));
 throw err;
} finally {await browser.close();}
