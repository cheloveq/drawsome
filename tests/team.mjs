import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
const base=process.env.BASE_URL||'http://localhost:3075';
const browser=await chromium.launch({channel:'chrome'});
try {
 for(const mode of ['coop','endless','telephone']) {
 const h=await browser.newPage({viewport:{width:1280,height:720}});h.setDefaultTimeout(5000);
 const phase=x=>h.waitForSelector(`#hostApp[data-phase=${x}]`);
 await h.goto(base+'/host');await phase('lobby');const code=(await h.innerText('#roomChip')).slice(-4);
 const phones=[];
 for(const name of ['One','Two']) {
 const p=await browser.newPage({viewport:{width:390,height:844}});phones.push(p);p.setDefaultTimeout(5000);
 await p.goto(base+'/play?room='+code);await p.fill('#joinName',name);await p.click('#joinSubmit');await p.waitForSelector('.pview--lobby');
 }
 const phone=mode==='telephone';
 if(mode==='coop')await h.emulateMedia({reducedMotion:'reduce'});
 await h.click(`[data-name=rounds][data-value="${phone?2:1}"]`);await h.waitForSelector(`[data-name=rounds][data-value="${phone?2:1}"].is-on`);
 await h.click('[data-name=lastChance]');await h.waitForSelector('[data-name=lastChance][aria-checked=false]');
 await h.selectOption('#gameMode',mode);await h.waitForSelector('#gameMode:enabled');await h.click('[data-action=start]');
 for(let r=1;r<=(mode==='coop'?1:2);r++) {
 await phase('draw');const titles=[];
 for(const p of phones){titles.push(await p.innerText('.prompt-text'));await p.click('#drawCanvas');await p.click('#submitDrawingBtn');}
 if(phone&&r===2)assert.ok(titles.every(t=>t.includes('relay')));
 for(let i=0;i<2;i++){
 await phase('describe');await Promise.all(phones.map(p=>p.waitForSelector(`.pview--describe .p-kicker:text("${i+1}/2")`)));
 const j=await phones[0].locator('#lieInput').count()?0:1,p=phones[j];await p.fill('#lieInput',`relay ${r} ${i}`);await p.click('#lieSubmit');
 if(!phone){
   await phase('choose');
   if(mode==='endless'&&r===2&&j===0)await p.locator('button.vote-card:enabled').filter({hasNotText:titles[1-j]}).click();
   else await p.locator('button.vote-card').filter({hasText:titles[1-j]}).click();
   await phase('reveal');
   if(mode==='coop') assert.ok(await h.locator('.answer-result').evaluateAll(rows=>rows.flatMap(row=>row.getAnimations()).every(a=>a.effect.getKeyframes().every(k=>k.transform==='none'))));
   if(mode==='endless') {
     const delays=await h.locator('.answer-result').evaluateAll(rows=>rows.map(row=>row.getAnimations().find(a=>a.effect.getTiming().duration===240)?.effect.getTiming().delay));
     delays.sort((a,b)=>a-b);assert.equal(delays.length,3);assert.equal(delays[0],0);assert.ok(delays[1]>=1100&&delays[2]-delays[1]>=1100);await h.click('#instant');
   }
   await h.click('[data-expected=reveal]');
 }
 }
 await phase('scores');if(mode==='endless'&&r===2){
   assert.equal(await h.locator('.board-row').evaluateAll(rows=>rows.filter(row=>row.getAnimations().some(a=>a.effect.getTiming().duration===850)).length),2);
   await h.click('#finishRun');
 }else await h.click('[data-expected=scores]');
 }
 await phase('final');for(const p of [h,...phones]){
 if(mode==='coop'){await p.waitForSelector('.team-result');assert.match(await p.innerText('.team-result'),/Goal reached/);}
 await p.click('#showGallery');if(phone)assert.match(await p.innerText('#gallery'),/Chain 1/);
 assert.equal(await p.locator('#gallery article').count(),mode==='coop'?2:4);
 }
 console.log(mode,'passed on host and two phones');for(const page of [h,...phones])await page.close();
 }
}finally{await browser.close()}
