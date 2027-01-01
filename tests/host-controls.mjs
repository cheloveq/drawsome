import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
const base=process.env.BASE_URL||'http://localhost:3087';
const b=await chromium.launch({channel:'chrome'});
try {
 const h=await b.newPage({viewport:{width:1280,height:720}}),errors=[];
 h.setDefaultTimeout(7000);h.on('pageerror',e=>errors.push(e.message));
 const phase=x=>h.waitForSelector(`#hostApp[data-phase=${x}]`);
 const code=async()=> (await h.innerText('#roomChip')).slice(-4);
 const action=async id=>{await h.click('#roomChip');await h.click('#'+id);await h.click('#confirmGameAction');};
 await h.goto(base+'/');await h.click('#hostBtn');await phase('lobby');const old=await code();
 await h.goto(base+'/');await h.click('#hostBtnBottom');await phase('lobby');const room=await code();
 assert.notEqual(room,old,'hosting again must not reopen the saved room');
 await h.reload();await phase('lobby');assert.equal(await code(),room);
 await h.goto(base+'/');await h.goto(base+'/host');await h.waitForSelector('#savedGame[open]');
 await h.click('#returnToRoom');await phase('lobby');assert.equal(await code(),room);
 await h.goto(base+'/');assert.match(await h.innerText('#resumeHost'),new RegExp(room));await h.click('#resumeHost');await phase('lobby');assert.equal(await code(),room);
 const phones=[];
 for(const name of ['June','Kai']){
  const p=await b.newPage({viewport:{width:390,height:844}});phones.push(p);p.setDefaultTimeout(7000);p.on('pageerror',e=>errors.push(e.message));
  await p.goto(base+'/play?room='+room);await p.fill('#joinName',name);await p.click('#joinSubmit');await p.waitForSelector('.pview--lobby');
 }
 await h.click('[data-action=start]');await phase('draw');await phones[0].click('#drawCanvas');
 await h.click('#roomChip');await h.click('#restartGame');await h.keyboard.press('Escape');await phase('draw');
 const rejected=await h.evaluate(async room=>{
  const send=async hostKey=>(await fetch(`/api/rooms/${room}/control`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({hostKey,operation:'restart',expectedVersion:-1})})).status;
  return [await send('invalid'),await send(JSON.parse(localStorage['drawsome.host']).key)];
 },room);assert.deepEqual(rejected,[403,409]);
 await action('nextRound');await h.waitForFunction(()=>document.querySelector('#roundChip').textContent.includes('2'));
 for(const p of phones)await p.waitForSelector('#drawCanvas');
 await h.click('#pauseBtn');await phones[0].waitForSelector('#pausedNotice');await action('restartGame');await phase('lobby');
 assert.equal(await code(),room);
 for(const p of phones){await p.waitForSelector('.pview--lobby');await p.waitForSelector('#pausedNotice',{state:'hidden'});}
 await h.click('[data-action=start]');await phase('draw');await action('endGame');await phase('final');
 await action('restartGame');await phase('lobby');assert.equal(await code(),room);
 await action('freshRoom');await h.waitForFunction(r=>!document.querySelector('#roomChip').hidden&&!document.querySelector('#roomChip').textContent.endsWith(r),room);await phase('lobby');
 assert.notEqual(await code(),room);assert.equal(await h.locator('.ticket:not(.ticket--empty)').count(),0);
 assert.deepEqual(errors,[]);console.log('New room, refresh, resume, cancel, auth, stale guard, next round, paused restart, both phones, finish and fresh code passed');
} finally {await b.close();}
