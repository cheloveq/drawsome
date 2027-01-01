import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
const base=process.env.BASE_URL||'http://localhost:3088';
const browser=await chromium.launch({channel:'chrome'});
try {
  const errors=[];
  async function page(width,height) {
    const p=await browser.newPage({viewport:{width,height}});
    p.setDefaultTimeout(6000);p.on('pageerror',e=>errors.push(e.message));return p;
  }
  const host=await page(1280,720);
  await host.goto(base+'/host');await host.waitForSelector('#gameMode');
  const room=(await host.innerText('#roomChip')).slice(-4);
  async function join(name){
    const p=await page(320,568);await p.goto(base+'/play?room='+room);
    await p.fill('#joinName',name);await p.click('#joinSubmit');await p.waitForSelector('.pview--lobby');return p;
  }
  const lead=await join('June');assert.ok(await lead.isVisible('#leadStart'),'First player has start button');
  assert.ok(await lead.isDisabled('#leadStart'));
  const other=await join('Kai');assert.equal(await other.locator('#leadStart').count(),0);
  const request=(p,action,data={})=>p.evaluate(async ([action,data])=>{
    const {playerId,token,room}=JSON.parse(localStorage['drawsome.player']);
    return (await fetch(`/api/rooms/${room}/${action}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({playerId,token,...data})})).status;
  },[action,data]);
  for(const action of ['settings','start','library'])assert.equal(await request(other,action,{confirmed:true,settings:{clean:false},enabled:true}),403);
  assert.equal(await request(lead,'start'),409);
  assert.equal(await request(lead,'start',{confirmed:true,expectedVersion:-1}),409);
  assert.equal(await request(lead,'control',{operation:'restart'}),403);
  await lead.reload();await lead.waitForSelector('#leadStart:enabled');
  await lead.selectOption('#leadMode','speed');await host.waitForFunction(()=>gameMode.value==='speed');
  await lead.selectOption('#leadRounds','2');await lead.selectOption('#leadPace','quick');
  await lead.uncheck('#leadLast');await lead.uncheck('#leadClean');await lead.check('#leadCollect');
  await other.waitForSelector('#suggestForm');await lead.selectOption('#leadReview',{label:'Kai'});await other.waitForSelector('#privateWords');
  assert.equal(await lead.locator('#privateWords').count(),0);
  for(const [name,value] of Object.entries({rounds:2,pace:'quick',lastChance:false,clean:false})){
    const attr=['rounds','pace'].includes(name)?`[data-value="${value}"][aria-pressed=true]`:'[aria-checked=false]';
    await host.waitForSelector(`[data-name=${name}]${attr}`);
  }
  assert.ok(await lead.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await lead.click('#leadStart');await lead.click('#leadCancel');await host.waitForSelector('[data-phase=lobby]');
  await lead.click('#leadStart');await host.selectOption('#gameMode','blind');await lead.waitForSelector('#leadConfirm',{state:'hidden'});
  await lead.waitForFunction(()=>leadMode.value==='blind');await lead.click('#leadStart');
  assert.match(await lead.innerText('#leadConfirm'),/Blind Artist.*2 players/s);
  await lead.click('#leadGo');await host.waitForSelector('[data-phase=draw]');
  for(const p of [lead,other])await p.waitForSelector('#drawCanvas');
  assert.equal(await request(lead,'settings',{settings:{clean:true}}),409);
  await host.click('#roomChip');await host.click('#restartGame');await host.click('#confirmGameAction');
  await lead.waitForSelector('#leadStart:enabled');await other.waitForSelector('.pview--lobby');assert.equal(await other.locator('#leadStart').count(),0);
  assert.deepEqual(errors,[]);console.log('First phone only: settings, moderator privacy, reconnect, cancel, stale confirmation, confirmed start, lobby-only rights and restart passed');
} finally {await browser.close();}
