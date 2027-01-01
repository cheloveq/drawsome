import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
const base=process.env.BASE_URL||'http://localhost:3089';
const browser=await chromium.launch({channel:'chrome'});
try {
 const errors=[];
 async function page(width,height){const p=await browser.newPage({viewport:{width,height}});p.setDefaultTimeout(6000);p.on('pageerror',e=>errors.push(e.message));return p;}
 const h=await page(1280,720);await h.goto(base+'/host');await h.waitForSelector('#gameMode');
 const room=(await h.innerText('#roomChip')).slice(-4);
 const join=async name=>{const p=await page(320,568);await p.goto(base+'/play?room='+room);await p.fill('#joinName',name);await p.click('#joinSubmit');await p.waitForSelector('.pview--lobby');return p;};
 const a=await join('June'), b=await join('Kai');
 const change=(p,data)=>p.evaluate(async data=>{const id=JSON.parse(localStorage['drawsome.player']);return (await fetch(`/api/rooms/${id.room}/profile`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({playerId:id.playerId,token:id.token,...data})})).status;},data);
 await a.click('#changeName');await a.fill('#newName','kAi');await a.click('#saveName');await a.waitForSelector('#nameError:not(:empty)');
 await a.fill('#newName','Rae');await a.click('#saveName');await h.locator('.roster').getByText('Rae',{exact:true}).waitFor();await b.waitForFunction(()=>lobbyChips.innerText.includes('Rae'));
 assert.equal(await change(a,{name:'  '}),400);assert.equal(await change(a,{emoji:'invalid'}),400);
 await a.click('#chooseEmoji');await a.click('[data-emoji="🦊"]');await h.waitForFunction(()=>document.querySelector('.roster').innerText.includes('🦊'));
 await b.click('#chooseEmoji');assert.ok(await b.isDisabled('[data-emoji="🦊"]'));await b.keyboard.press('Escape');
 await a.click('#makeAvatar');await a.click('#faceCanvas');await a.click('#saveFace');await h.waitForSelector('.ticket__avatar img');
 await a.click('#chooseEmoji');await a.click('[data-emoji="🐼"]');await h.waitForSelector('.ticket__avatar img',{state:'detached'});await a.reload();await a.waitForSelector('#leadStart');
 assert.equal(await a.innerText('.me-avatar'),'🐼');assert.equal(await a.innerText('.me-text strong'),'Rae');
 await a.click('#leaveRoom');await a.click('#stayRoom');await a.waitForSelector('#leadStart');
 await a.click('#leaveRoom');await a.click('#disconnectNow');await a.waitForSelector('#joinName');await b.waitForSelector('#leadStart:disabled');
 assert.ok(await a.evaluate(()=>!localStorage['drawsome.player']));await h.waitForFunction(()=>!document.querySelector('.roster').innerText.includes('Rae'));
 await a.fill('#joinCode',room);await a.fill('#joinName','Rae');await a.click('#joinSubmit');await a.waitForSelector('.pview--lobby');assert.equal(await a.locator('#leadStart').count(),0);
 await b.click('#leadStart');await b.click('#leadGo');await a.waitForSelector('#drawCanvas');assert.equal(await change(a,{name:'No'}),409);
 await a.click('#roomPill');await a.click('#disconnectNow');await a.waitForSelector('#rejoinSeat');await a.reload();await a.click('#rejoinSeat');await a.waitForSelector('#drawCanvas');
 assert.deepEqual(errors,[]);console.log('Rename, duplicate/invalid rejection, emoji/drawing swaps, reload, leave, lead handoff, rejoin and in-match disconnect/reconnect passed');
} finally {await browser.close();}
