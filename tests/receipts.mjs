import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
const base=process.env.BASE_URL||'http://localhost:3095';
const b=await chromium.launch({channel:'chrome'});
try{
 const h=await b.newPage({viewport:{width:1280,height:800}});h.setDefaultTimeout(9000);
 await h.goto(base+'/host?new=1');await h.waitForSelector('#gameMode');
 await h.click('#audioBtn');await h.uncheck('#audioMusic');await h.uncheck('#audioVoice');await h.click('#audioDone');
 await h.evaluate(()=>{window.received=[];const play=DS.Sfx.play;const orig=AudioParam.prototype.setValueAtTime;let active=null;AudioParam.prototype.setValueAtTime=function(v,t){if(active&&v>30)active.push(v);return orig.call(this,v,t);};DS.Sfx.play=name=>{if(['ink','fake','vote'].includes(name)){active=[name];received.push(active);}play(name);active=null;};});
 const code=(await h.innerText('#roomChip')).slice(-4),phones=[];
 for(const name of ['April','May','June']){const p=await b.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});phones.push(p);await p.goto(base+'/play?room='+code);await p.fill('#joinName',name);await p.click('#joinSubmit');await p.waitForSelector('.pview--lobby');}
 await h.waitForFunction(()=>document.querySelector('.session-plan').innerText.includes('180s draw · 60s bluff · 45s vote'));await h.click('[data-action=start]');
 const p=phones[0];await p.waitForSelector('#drawCanvas');const c=await p.context().newCDPSession(p);
 const touch=(type,xs,y)=>c.send('Input.dispatchTouchEvent',{type,touchPoints:xs.map((x,id)=>({id,x,y}))});
 for(const y of [55,300]){await touch('touchStart',[150,230],y);await touch('touchMove',[110,270],y);await touch('touchEnd',[],y);assert.equal(await p.evaluate(()=>visualViewport.scale),1);}
 await p.waitForFunction(()=>zoomToggle.textContent==='2×');assert.ok(await p.isDisabled('#undoBtn'));
 for(const q of phones){await q.click('#drawCanvas');await q.click('#submitDrawingBtn');}
 const writers=[];for(const q of phones){await q.waitForSelector('.pview--describe');if(await q.locator('#lieInput').count()){writers.push(q);assert.equal(await q.getAttribute('#lieInput','autocapitalize'),'off');await q.fill('#lieInput','Flying Saucer '+writers.length);await q.click('#lieSubmit');}}
 await h.waitForSelector('.answer-card');const answers=await h.locator('.answer-card p').allTextContents();assert.ok(answers.includes('flying Saucer 1')&&answers.includes('flying Saucer 2'));
 for(const q of writers)await q.locator('button.vote-card:enabled').first().click();await h.waitForSelector('[data-phase=reveal]');await h.waitForFunction(()=>received.length>=7);
 const got=await h.evaluate(()=>received);assert.deepEqual(got,[...Array(3).fill(['ink',215,1260]),...Array(2).fill(['fake',480,960]),...Array(2).fill(['vote',740,1480])]);console.log(base,'PASS: mobile page 1×, canvas 2×, lowercase, 180/60/45, host Web Audio oscillators',got);
}finally{await b.close();}
