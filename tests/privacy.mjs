import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
const base=process.env.BASE_URL||'http://localhost:3092';
const b=await chromium.launch({channel:'chrome'});
try {
 const errors=[];
 async function open(path,width=390){const p=await b.newPage({viewport:{width,height:844}});p.setDefaultTimeout(5000);p.on('pageerror',e=>errors.push(e.message));await p.goto(base+path);return p;}
 const h=await open('/host?new=1',1280);await h.waitForSelector('#gameMode');const code=(await h.innerText('#roomChip')).slice(-4);
 const phones=[],colors=[];
 for(const name of ['June','May','April']){const p=await open('/play?room='+code);await p.fill('#joinName',name);await p.click('#joinSubmit');await p.waitForSelector('.me-avatar');colors.push(await p.locator('.me-avatar').evaluate(e=>getComputedStyle(e).getPropertyValue('--pcolor').trim()));phones.push(p);}
 assert.equal(new Set(colors).size,3);await h.click('[data-action=start]');
 const first=phones[0];const old=await first.innerText('.prompt-text');await first.click('#swapPrompt');await first.waitForFunction(old=>document.querySelector('.prompt-text').innerText!==old,old);
 for(const [i,p] of phones.entries()){
  await p.click('#drawCanvas');const ink=await p.evaluate(()=>Array.from(drawCanvas.getContext('2d').getImageData(450,600,1,1).data.slice(0,3)));
  assert.deepEqual(ink,colors[i].slice(1).match(/../g).map(x=>parseInt(x,16)));await p.click('#submitDrawingBtn');
  if(!i){await p.waitForSelector('#editEntry');assert.equal(await p.locator('.preview-frame,.prompt-text,#drawCanvas').count(),0);await p.click('#editEntry');await p.waitForSelector('#undoBtn:enabled');await p.click('#submitDrawingBtn');await p.waitForSelector('#editEntry');}
 }
 for(let round=0;round<3;round++){
  await h.waitForSelector('[data-phase=describe]');const writers=[];for(const p of phones){await p.waitForSelector('.pview--describe');if(await p.locator('#lieInput').count())writers.push(p);}
  const [a,c]=writers;await a.fill('#lieInput','private lizard');await a.click('#lieSubmit');await a.waitForSelector('#editEntry');assert.ok(!(await a.innerText('body')).includes('private lizard'));
  await a.click('#editEntry');assert.equal(await a.inputValue('#lieInput'),'private lizard');await a.fill('#lieInput','replacement lizard');await a.click('#lieSubmit');await a.waitForSelector('#editEntry');
  await c.fill('#lieInput','other penguin');await c.click('#lieSubmit');await h.waitForSelector('[data-phase=choose]');assert.match((await h.locator('.answer-card p').allTextContents()).join('|'),/replacement lizard/i);
  await a.locator('button.vote-card:enabled').first().click();await a.waitForSelector('#editEntry');assert.equal(await a.locator('.vote-card,.is-picked').count(),0);
  const fan=a.locator('.earlyFan [data-heart]:enabled');await (round?fan.last():fan.first()).click();await a.waitForSelector('.earlyFan [aria-pressed=true]');await a.click('#editEntry');await a.locator('button.vote-card:enabled').last().click();await a.waitForSelector('#editEntry');
  await c.locator('button.vote-card:enabled').first().click();await h.waitForSelector('[data-phase=reveal]');await c.waitForSelector('.earlyFan');await a.waitForSelector('.earlyFan [aria-pressed=true]');
  await a.evaluate(()=>{for(let i=0;i<6;i++)document.querySelector('[data-react]').click();});await h.waitForFunction(()=>[...document.querySelectorAll('.flying-reaction')].filter(e=>e.textContent==='😂').length>=6);
  await h.click('[data-expected=reveal]');
 }
 await h.waitForSelector('[data-phase=scores]');await h.waitForSelector('[data-phase=draw]',{timeout:17000});assert.deepEqual(errors,[]);console.log('PASS private resubmissions, prompt swap, matching ink, immediate hearts, repeat reactions and unattended round 2',base);
}finally{await b.close();}
