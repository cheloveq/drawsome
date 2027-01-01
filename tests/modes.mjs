import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
const base=process.env.BASE_URL||'http://localhost:3072';
const browser=await chromium.launch({channel:'chrome'});
try {
 for(const mode of ['speed','line','blind','double','inside']) {
 const h=await browser.newPage({viewport:{width:1280,height:720}});h.setDefaultTimeout(5000);
 await h.goto(base+'/host');await h.waitForSelector('#hostApp[data-phase=lobby]');const code=(await h.innerText('#roomChip')).slice(-4);
 const phones=[];
 for(const name of ['One','Two']) {
 const p=await browser.newPage({viewport:{width:390,height:844}});phones.push(p);p.setDefaultTimeout(5000);
 await p.goto(base+'/play?room='+code);await p.fill('#joinName',name);await p.click('#joinSubmit');await p.waitForSelector('.pview--lobby');
 }
 await h.selectOption('#gameMode',mode);await h.waitForSelector(`#gameMode option[value=${mode}]:checked`,{state:'attached'});
 if(mode==='inside') {
 await h.click('[data-name=rounds][data-value="1"]');await h.waitForSelector('[data-name=rounds][data-value="1"].is-on');await h.click('[data-name=lastChance]');await h.waitForSelector('[data-name=lastChance][aria-checked=false]');
 await h.click('#libraryBtn');await h.check('#collectWords');for(const word of ['secret apple','secret carrot']){await h.fill('#wordText',word);await h.click('#wordSave');await h.waitForSelector(`#words span:text("${word}")`);}await h.click('#libraryDone');
 }
 await h.click('[data-action=start]');const p=phones[0];await p.waitForSelector('#drawCanvas');
 if(mode==='speed')assert.match(await h.innerText('body'),/0:2[0-5]|\b2[0-5]s?\b/);
 if(mode==='double')assert.match(await p.innerText('.prompt-text'),/ \+ /);
 if(mode==='inside')for(const q of phones)assert.match(await q.innerText('.prompt-text'),/^secret /i);
 const shot=()=>p.evaluate(()=>document.querySelector('#drawCanvas').toDataURL());
 const empty=await shot();await p.click('#drawCanvas');const drawn=await shot();assert.notEqual(empty,drawn);
 if(mode==='line'){await p.locator('#drawCanvas').click({position:{x:50,y:50}});assert.equal((await shot())===drawn,true);}
 if(mode==='blind'){await p.waitForTimeout(1400);assert.equal((await shot())===empty,true);}
 await p.click('#submitDrawingBtn');await phones[1].click('#drawCanvas');await phones[1].click('#submitDrawingBtn');await h.waitForSelector('[data-phase=describe]');
 if(mode==='speed') {
   const writer=await Promise.any(phones.map(async q=>{await q.waitForSelector('#lieInput');return q;}));
   await writer.fill('#lieInput','A tiny racing potato');await writer.click('#lieSubmit');
   await h.waitForSelector('[data-phase=choose]');await h.waitForSelector('#stageClock');
   assert.match(await h.innerText('#stageClock'),/0:(10|09|08)\b/);
 }
 if(mode==='blind') {
   await h.waitForSelector('.artboard img');
   assert.ok(await h.evaluate(async()=>{const img=document.querySelector('.artboard img');await img.decode();const c=document.createElement('canvas');c.width=900;c.height=1200;const ctx=c.getContext('2d');ctx.drawImage(img,0,0);return Math.min(...ctx.getImageData(450,600,1,1).data.slice(0,3))<140;}),'ink survives in submitted art');
 }
 console.log(mode,'passed');for(const page of [h,...phones])await page.close();
 }
}finally{await browser.close()}
