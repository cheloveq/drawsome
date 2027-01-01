import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
const base=process.env.BASE_URL||'http://127.0.0.1:3001';
const browser=await chromium.launch({channel:'chrome'});
const errors=[];
const newPage=async(width,height)=>{
  const page=await browser.newPage({viewport:{width,height}});
  page.setDefaultTimeout(6000);
  page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
  return page;
};
try {
 const host=await newPage(1280,720);
 const phase=name=>host.waitForSelector(`#hostApp[data-phase="${name}"]`);
 const reduced=process.env.MOTION==='reduce';
 await host.emulateMedia({reducedMotion:reduced?'reduce':'no-preference'});
 await host.addInitScript(()=>{
   window.moves=[];
   const animate=Element.prototype.animate;
   Element.prototype.animate=function(frames,options){
     if(this.matches('.answer-result,.board-row')) window.moves.push({board:this.matches('.board-row'),real:this.matches('.is-real'),delay:options.delay,from:frames[0].transform});
     return animate.call(this,frames,options);
   };
 });
 await host.goto(base+'/host');await phase('lobby');
 const code=(await host.innerText('#roomChip')).match(/[A-Z]{4}$/i)[0];
 const phones=[];
 for(const name of ['June','Kai']){
   const p=await newPage(360,640);phones.push(p);
   await p.goto(base+'/play?room='+code);await p.fill('#joinName',name);await p.click('#joinSubmit');
 }
 await host.click('[data-action=start]');await phase('draw');
 const prompts=[];
 for(const p of phones){
   prompts.push(await p.innerText('.prompt-text'));
   await p.click('#drawCanvas');await p.click('#submitDrawingBtn');
 }
 const choices=[];
 for(let i=0;i<2;i++){
   await phase('describe');
   const p=await Promise.any(phones.map(async p=>{await p.waitForSelector('#lieInput');return p;}));
   await p.fill('#lieInput','a violin made of soup');await p.click('#lieSubmit');await phase('choose');
   const votes=p.locator('button.vote-card:enabled');await votes.first().waitFor();choices.push(await votes.count());
   const truth=prompts[1-phones.indexOf(p)];
   await votes.filter(p===phones[0] ? {hasNotText:truth} : {hasText:truth}).first().click();await phase('reveal');
   if(!i && !reduced){
     const rows=await host.evaluate(()=>window.moves.filter(x=>!x.board));
     assert.ok(rows.length>1 && rows.at(-1).real && rows.at(-1).delay>rows[0].delay);
     await host.click('#instant');assert.ok(await host.isHidden('#instant'));
   }
   await p.waitForSelector('.pview--reveal');
   assert.match(await p.innerText('.pview--reveal'),/Drawsome decoy/);
   if(i && !process.env.MANUAL){
     await host.click('#pauseBtn');await p.waitForSelector('#pausedNotice');
     await p.reload();await p.waitForSelector('#pausedNotice');
     await host.click('#pauseBtn');await p.waitForSelector('#pausedNotice',{state:'hidden'});
   }
   const btn=host.locator('[data-expected=reveal]');await host.waitForTimeout(500);
   console.log('reveal',i+1,await btn.innerText(),await btn.boundingBox(),'selectable answers',choices.at(-1));
   if(process.env.MANUAL) await btn.click();
   else if(!i) await host.waitForSelector('#hostApp[data-phase=describe]',{timeout:11500});
 }
 await host.waitForSelector('#hostApp[data-phase=scores]',{timeout:11500});
 for(const p of phones){await p.waitForSelector('.pview--scores');const text=await p.innerText('.pview--scores');assert.match(text,/June/);assert.match(text,/Kai/);}
 const moves=await host.evaluate(()=>window.moves);
 assert.match(await host.locator('.board-row').first().innerText(),/Kai/);
 if(reduced) assert.deepEqual(moves,[]);
 else assert.equal(moves.filter(x=>x.board && x.from!=='translateY(0px)').length,2);
 console.log('Standings visible on host and both phones; Kai overtakes June; reduced motion:',reduced);assert.deepEqual(errors,[]);
 assert.ok(choices.every(n=>n>=2),'voting should not give away the answer');
} finally {await browser.close()}
