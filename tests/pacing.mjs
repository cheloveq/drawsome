import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
const base=process.env.BASE_URL||'http://localhost:3090';
const browser=await chromium.launch({channel:'chrome'});
try {
 const errors=[];
 async function page(width,height){const p=await browser.newPage({viewport:{width,height},hasTouch:true});p.setDefaultTimeout(6000);p.on('pageerror',e=>errors.push(e.message));return p;}
 const h=await page(1280,720);await h.goto(base+'/host');await h.waitForSelector('#gameMode');
 const phase=x=>h.waitForSelector(`[data-phase=${x}]`,{timeout:20000});
 const room=(await h.innerText('#roomChip')).slice(-4);
 const phones=[];
 for(const name of ['Tina','Rosa','Kai']){const p=await page(390,844);await p.goto(base+'/play?room='+room);await p.fill('#joinName',name);await p.click('#joinSubmit');await p.waitForSelector('.pview--lobby');phones.push(p);}
 await h.click('#timingBtn');for(const [k,v] of Object.entries({draw:180,describe:60,choose:45,reveal:10}))assert.equal(await h.inputValue('#time-'+k),String(v));
 for(const [k,v] of Object.entries({draw:10,describe:6,choose:6,reveal:12}))await h.fill('#time-'+k,String(v));
 await h.click('#timingSave');await phones[0].waitForFunction(()=>timingBtn.textContent.includes('✓'));await phones[0].click('#timingBtn');assert.equal(await phones[0].inputValue('#time-choose'),'6');await phones[0].click('#timingSave');
 await h.waitForFunction(()=>document.querySelector('.session-plan').innerText.includes('10s draw'));await h.click('[data-action=start]');await phase('draw');
 for(const p of phones){await p.click('#zoomToggle');await p.waitForFunction(()=>drawCanvas.getBoundingClientRect().width>600);await p.click('#drawCanvas');await p.click('#zoomToggle');await p.click('#zoomToggle');await p.waitForFunction(()=>drawCanvas.getBoundingClientRect().width<420);}
 await phase('describe');await h.waitForSelector('.artboard img');assert.ok(await h.evaluate(async()=>{const img=document.querySelector('.artboard img');await img.decode();return img.naturalWidth===900&&img.naturalHeight===1200;}));
 const writers=[];for(const [i,p] of phones.entries()){await p.waitForSelector('.pview--describe');if(await p.locator('#lieInput').count()){writers.push(p);await p.fill('#lieInput','Silly spoon '+i);}}
 await phase('choose');assert.equal(await h.getByText(/Silly spoon/i).count(),2);
 for(const p of writers)await p.locator('button.vote-card:enabled').filter({hasNotText:'Silly spoon'}).first().click();
 await phase('reveal');await h.waitForSelector('.answer-result.is-real');
 const seq=await h.evaluate(()=>[...document.querySelectorAll('.answer-result.is-real,.answer-result.is-real .mini-avatar,.reveal-summary')].map(e=>e.getAnimations()[0]?.effect.getTiming().delay));
 assert.ok(seq.length===4 && seq[0]>=1600 && seq.every((v,i)=>!i||v>seq[i-1]),JSON.stringify(seq));
 assert.ok(await writers[0].isHidden('.reveal-lead h1'));
 await writers[0].click('[data-react="😂"]');await h.waitForSelector('.flying-reaction');
 await writers[0].waitForSelector('.reveal-lead h1',{timeout:8500});
 await writers[0].locator('.heart').first().click();await h.waitForSelector('.flying-reaction:text("❤️")');await phase('describe');
 assert.deepEqual(errors,[]);console.log('Custom clocks, full-size zoom export, timeout drawings + bluffs, truth last, sequential votes, flying reaction and automatic group advance passed',seq);
}finally{await browser.close();}
