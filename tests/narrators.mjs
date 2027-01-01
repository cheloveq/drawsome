import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
const b=await chromium.launch({channel:'chrome'});
try{
 const h=await b.newPage({viewport:{width:1280,height:720}}), errors=[];
 h.on('pageerror',e=>errors.push(e.message));h.setDefaultTimeout(6000);
 await h.goto((process.env.BASE_URL||'http://localhost:3075')+'/host');
 await h.waitForSelector('[data-phase=lobby]');await h.click('#audioBtn');
 assert.equal(await h.locator('#narrator').count(),1,'host narrator selector');
 assert.equal(await h.inputValue('#narrator'),'shuffle');
 const cast=await h.locator('#narrator option').evaluateAll(nodes=>nodes.map(n=>n.value).filter(x=>!['shuffle','browser'].includes(x)));
 assert.deepEqual(cast,['reggie','velvet','baz','dot','grimjaw','poppy','hikari','yoru','bot']);
 await h.evaluate(()=>{window.robotLines=[];const speak=speechSynthesis.speak.bind(speechSynthesis);speechSynthesis.speak=u=>{u.addEventListener('start',()=>robotLines.push(u.text));speak(u);};});
 const plays=[];h.on('response',r=>{if(r.url().includes('/voices/') && r.ok())plays.push(new URL(r.url()).pathname)});
 for(const actor of cast){
  await h.selectOption('#narrator',actor);await h.click('#previewActor');
  if(actor==='bot'){await h.waitForFunction(()=>robotLines.some(t=>t.includes('One zero zero one zero one zero one one')));continue;}
  await h.waitForFunction(()=>document.querySelector('#voiceClip').currentTime>.08);
  assert.ok(plays.includes(`/voices/${actor==='velvet'?'velvet-night':actor}/intro.mp3`),actor);
 }
 await h.reload();await h.waitForSelector('[data-phase=lobby]');await h.click('#audioBtn');
 assert.equal(await h.inputValue('#narrator'),cast.at(-1));
 await h.selectOption('#narrator','shuffle');
 const order=await h.evaluate(async n=>{
  const a=window.hostAudio, out=[];
  for(let i=0;i<2*n-1;i++){
   a.update({phase:'choose',settings:{mode:'classic',clean:i<n-1},duration:30},true);
   const clip=document.querySelector('#voiceClip');if(!clip.hasAttribute('src')){out.push('bot');continue;}await clip.play();out.push(clip.src.split('/').at(-2));
  }
  return out;
 },cast.length);
 assert.equal(order[0],'reggie');
 const cut=cast.length-1;
 assert.deepEqual(new Set(order.slice(0,cut)),new Set(cast.filter(x=>x!=='yoru')));
 assert.deepEqual(new Set(order.slice(cut)),new Set(cast.map(x=>x==='velvet'?'velvet-night':x)));
 assert.notEqual(order[cut-1].split('-')[0],order[cut].split('-')[0]);
 for(const id of cast){
   await h.selectOption('#narrator',id);
   if(id==='bot'){
     const lines=await h.evaluate(()=>{const out=[],speak=speechSynthesis.speak.bind(speechSynthesis);speechSynthesis.speak=u=>{out.push(u.text);speak(u);};for(let i=0;i<9;i++)hostAudio.update({phase:'describe',settings:{mode:'classic'}},true);return out;});
     assert.equal(new Set(lines).size,4);assert.ok(lines.every((x,i)=>!i||x!==lines[i-1]));continue;
   }
   const files=await h.evaluate(async()=>{const out=[];for(let i=0;i<9;i++){hostAudio.update({phase:'describe',settings:{mode:'classic'}},true);await voiceClip.play();out.push(voiceClip.src);}return out;});
   assert.equal(new Set(files).size,4);assert.ok(files.every((x,i)=>!i||x!==files[i-1]));
 }
 await h.selectOption('#narrator','reggie');await h.click('#hearRules');
 await h.waitForFunction(()=>document.querySelector('#voiceClip').currentTime>.1);
 assert.ok(plays.includes('/voices/reggie/classic.mp3'));
 await h.click('#audioDone');await h.click('#muteBtn');
 assert.ok(await h.evaluate(()=>document.querySelector('#voiceClip').paused));
 assert.deepEqual(errors,[]);console.log('Previews, lock, reload, shuffle, rules and mute passed',order);
}finally{await b.close();}
