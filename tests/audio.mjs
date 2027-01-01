import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
const base=process.env.BASE_URL||'http://localhost:3075';
const browser=await chromium.launch({channel:'chrome'});
try {
  const h=await browser.newPage({viewport:{width:1280,height:720}});
  h.setDefaultTimeout(6500);
  const errors=[];h.on('pageerror',e=>errors.push(e.message));
  await h.addInitScript(()=>{
    window.lines=[];window.started=[];window.ended=[];window.buses=[];
    const synth=speechSynthesis, speak=synth.speak.bind(synth);
    synth.speak=u=>{
      lines.push([u.text,u.volume]);
      u.addEventListener('start',()=>started.push(u.text));
      u.addEventListener('end',()=>ended.push(u.text));
      speak(u);
    };
    const connect=AudioNode.prototype.connect;
    AudioNode.prototype.connect=function(node,...args){
      if(node===this.context.destination && this instanceof GainNode){
        const meter=this.context.createAnalyser();connect.call(this,meter);
        buses.push({gain:this.gain,meter});
      }
      return connect.call(this,node,...args);
    };
  });
  await h.goto(base+'/host');await h.waitForSelector('#hostApp[data-phase=lobby]');
  assert.equal(await h.locator('#audioBtn').count(),1,'host audio mixer');
  await h.click('#audioBtn');await h.uncheck('#audioEffects');
  await h.selectOption('#narrator','browser'); // Keep testing the original speech fallback.
  await h.fill('#audioMaster','50');await h.fill('#audioVoiceLevel','80');
  await h.check('#audioRules');await h.click('#hearRules');
  await h.waitForFunction(()=>started.some(t=>t.includes('Classic')));
  await h.waitForFunction(()=>ended.some(t=>t.includes('Classic')),null,{timeout:16000});
  assert.ok(Math.abs((await h.evaluate(()=>lines.at(-1)[1]))-.4)<.001);
  await h.waitForFunction(()=>buses.some(({meter})=>{const a=new Float32Array(meter.fftSize);meter.getFloatTimeDomainData(a);return a.some(x=>Math.abs(x)>.0001);}));
  await h.uncheck('#audioMusic');await h.waitForFunction(()=>buses.every(b=>b.gain.value<.0001));
  await h.reload();await h.waitForSelector('#hostApp[data-phase=lobby]');await h.click('#audioBtn');
  assert.equal(await h.inputValue('#audioMaster'),'50');assert.ok(!await h.isChecked('#audioMusic'));
  await h.check('#audioMusic');await h.click('#audioDone');
  console.log('Music signal, actual speech start/end, master × voice level, persistence passed');
  const code=(await h.innerText('#roomChip')).slice(-4), phones=[];
  for(const name of ['June','Kai']){
    const p=await browser.newPage({viewport:{width:390,height:844}});phones.push(p);
    await p.goto(base+'/play?room='+code);await p.fill('#joinName',name);await p.click('#joinSubmit');await p.waitForSelector('.pview--lobby');
    assert.equal(await p.evaluate(()=>typeof window.hostAudio),'undefined');
  }
  await h.selectOption('#gameMode','speed');await h.waitForSelector('#gameMode:enabled');
  await h.click('[data-action=start]');await h.waitForSelector('[data-phase=draw]');
  const heard=async text=>h.waitForFunction(t=>started.some(s=>s.includes(t)),text,{timeout:8500});
  await heard('Speed Draw');await h.click('#pauseBtn');
  await h.waitForFunction(()=>!speechSynthesis.speaking && buses.every(b=>b.gain.value<.0001));
  await h.click('#pauseBtn');await heard('Resume');
  await h.waitForFunction(()=>started.includes('Ten seconds left!'),null,{timeout:19000});
  await h.click('#audioBtn');await h.uncheck('#audioWarnings');await h.click('#audioDone');
  await h.waitForFunction(()=>document.querySelector('[data-time]').textContent.endsWith(':04'));
  assert.ok(!await h.evaluate(()=>lines.some(([s])=>s.includes('Five seconds'))));
  await h.click('#audioBtn');await h.check('#audioWarnings');await h.click('#audioDone');
  for(const p of phones){await p.click('#drawCanvas');await p.click('#submitDrawingBtn');}
  await heard('fake title');
  const writer=await Promise.any(phones.map(async p=>{await p.waitForSelector('#lieInput');return p;}));
  await writer.fill('#lieInput','private blue penguin');await writer.click('#lieSubmit');
  await heard('Vote');await heard('Five seconds');
  await writer.locator('button.vote-card:enabled').first().click();await heard('reveal');
  await h.click('#muteBtn');await h.waitForFunction(()=>!speechSynthesis.speaking && buses.every(b=>b.gain.value<.0001));
  const lines=await h.evaluate(()=>started);console.log(lines);
  assert.equal(lines.filter(s=>s.includes('Five seconds')).length,1);
  assert.ok(!lines.join(' ').includes('penguin'));
  assert.deepEqual(errors,[]);
} finally {await browser.close();}
