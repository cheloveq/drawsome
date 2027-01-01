'use strict';
// Shared by the LAN server and the Durable Object. Keep all state cloneable.
function lower(text){return text.replace(/\p{L}/u,c=>c.toLowerCase());}
function receipt(room,kind){
  const counts=room.receipts??={ink:0,fake:0,vote:0};
  counts[kind]++;
}
function color(room) {
  const taken=new Set([...room.players.values()].map(p=>p.color));
  return ['#3064DC','#D83D39','#008574','#9550C6','#CA7000','#CB327C','#528516','#605346',
    '#468DA9','#CF6867','#9971A7','#CC9844','#506271','#BA587F','#689A88','#996843'].find(c=>!taken.has(c));
}
function checkTurn(room,p,body,fail) {
  if(room.deadline<=Date.now() || (body.deadline!=null && room.deadline!==body.deadline) ||
     (body.drawingId!=null && room.drawings[room.drawingIndex]?.id!==body.drawingId) ||
     (body.prompt!=null && room.prompts.get(p.id)!==body.prompt)) fail(409,'Turn changed.');
}
function canSwap(room,p){
  if(p.spectator || room.phase!=='draw'||room.relay?.has(p.id)||room.settings.mode==='inside')return false;
  const deck=room.isLastChance?room.decks.lastChance:room.decks.standard;
  const reserve=room.isLastChance?0:Math.max(0,room.settings.rounds-room.roundIndex-1)*room.prompts.size;
  return deck.length>=(reserve+1)*(room.settings.mode==='double'?2:1);
}
function burst(d,emoji){
  d.burst={emoji,seq:(d.burst?.seq||0)+1};
  d.bursts=[...(d.bursts||[]).slice(-23),d.burst];
}
function change(room, action, body, player, fail, norm) {
  if(action==='swap'){
    checkTurn(room,player,body,fail);
    if(!canSwap(room,player)||body.prompt!==room.prompts.get(player.id))fail(409,'No spare prompt this turn.');
    const deck=room.isLastChance?room.decks.lastChance:room.decks.standard;
    room.prompts.set(player.id,lower(room.settings.mode==='double'?`${deck.pop()} + ${deck.pop()}`:deck.pop()));
    room.drawSubs.delete(player.id);room.drafts?.delete(player.id);return;
  }
  if(action==='face') {
    if(room.phase!=='lobby' || player.spectator || typeof body.png!=='string' || body.png.length>16000 || !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/=]+$/.test(body.png)) fail(400,'Draw a smaller avatar in the lobby.');
    player.face=body.png; return;
  }
  if(action==='react') {
    const d=room.drawings[room.drawingIndex];
    if(room.phase!=='reveal'|| d?.id!==body.drawingId || !['😂','🤯','👏','❤️'].includes(body.emoji)) fail(409,'Reaction window closed.');
    (d.reactions??=new Map()).set(player.id,body.emoji);
    burst(d,body.emoji);return;
  }
  if (action === 'heart') {
    const d = room.drawings[room.drawingIndex];
    if (!d || d.id !== body.drawingId || !(room.phase==='reveal'||(room.phase==='choose'&&d.votes.has(player.id)))) fail(409, 'Vote first or wait for the reveal.');
    const answer = d.answers.find(a => body.answerId==='drawing'?a.isReal:a.id===body.answerId);
    // Keep the blind choice private. Do not expose decoys or authors through validation.
    if(room.phase==='choose'){
      if(!answer||answer.authorId===player.id)fail(400,'Choose another entry.');
      (d.early??=new Map()).set(player.id,body.answerId);return;
    }
    if (!answer?.authorId || answer.authorId === player.id || (answer.isReal && !d.image)) fail(400, 'Pick someone else’s drawing or bluff.');
    recordHeart(room,d,player.id,answer.authorId,body.answerId);
    return;
  }
  if (room.phase !== 'lobby') fail(409, 'The library closes when the game starts.');
  if(!player && typeof body.moderator==='string') {
    const candidate=room.players.get(body.moderator);
    if(body.moderator && (!candidate || candidate.spectator)) fail(400,'Choose an active player.');
    room.moderator=body.moderator;return;
  }
  if(player && Number.isInteger(body.index)) {
    if(player.id!==room.moderator || !room.collect || body.replace) fail(403,'Host phone only.');
    body={index:body.index,original:body.original,text:body.text,remove:body.remove===true};
    player=null;
  }
  const list = [...(room.words || [])];
  if (player && (!room.collect || player.spectator)) fail(403, 'Contributions are closed.');
  if (!player && typeof body.enabled === 'boolean') { room.collect = body.enabled; return; }
  if (!player && body.replace) {
    if (body.revision !== (room.wordRev || 0)) fail(409, 'New prompts arrived. Review the list before replacing it.');
    if (!Array.isArray(body.replace)) fail(400, 'Expected a list.');
    list.length = 0;
  }
  if (!player && Number.isInteger(body.index)) {
    if (body.index < 0 || body.index >= list.length || list[body.index] !== body.original) fail(409, 'That entry changed. Reopen the editor.');
    list.splice(body.index, 1);
  }
  const entries = player ? [body.text] : body.replace || (body.remove ? [] : [body.text]);
  if (entries.length + list.length > 200) fail(400, 'Library full. Remove a prompt first.');
  const known = new Set(list.map(norm));
  for (const raw of entries) {
    const text = typeof raw === 'string' ? lower(raw.trim().replace(/\s+/gu, ' ')) : '';
    if (!norm(text) || text.length > 48 || !/[\p{L}\p{N}]/u.test(text)) fail(400, 'Use 1–48 characters including a letter or number.');
    if (known.has(norm(text))) fail(409, 'Already in the library. Try another idea.');
    known.add(norm(text));
    if (Number.isInteger(body.index) && !player) list.splice(body.index, 0, text);
    else list.push(text);
  }
  room.words = list;
  room.wordRev = (room.wordRev || 0) + 1;
}
function timers(input) {
  if (!input) return null;
  const result={};
  for(const [key,min,max] of [['draw',10,300],['describe',6,180],['choose',6,120],['reveal',10,90]]){
    if(!Number.isInteger(input[key]))return null;
    result[key]=Math.max(min,Math.min(max,input[key]));
  }
  return result;
}
function timing(settings) {
  if(settings.timers)return settings.timers;
  if(settings.mode==='speed')return {draw:25,describe:15,choose:10,reveal:12};
  return settings.pace==='quick'?{draw:50,describe:28,choose:20,reveal:13}:{draw:180,describe:60,choose:45,reveal:10};
}
function revealTime(room,d) {
  return Math.max(timing(room.settings).reveal,Math.ceil(d.answers.length*1.25 + d.votes.size + 5));
}
function draft(room,p,body,fail,parseImage,collapse) {
  if(p.spectator)fail(403,'Players only.');
  checkTurn(room,p,body,fail);
  if(!room.deadline || room.deadline!==body.deadline || room.deadline<=Date.now() || room.phase!==body.phase)fail(409,'Turn changed.');
  const drafts=room.drafts??=new Map();
  if(room.phase==='draw' && !room.drawSubs.has(p.id)) {
    if(body.image===null) drafts.delete(p.id); else drafts.set(p.id,parseImage(body.image));
  } else if(room.phase==='describe') {
    const d=room.drawings[room.drawingIndex];
    if(d.id!==body.drawingId || p.id===d.artistId || d.lies.has(p.id))fail(409,'Not writing.');
    const text=collapse(body.text);
    if(text && Array.from(text).length<=64) drafts.set(p.id,text); else drafts.delete(p.id);
  } else fail(409,'No draft needed.');
}
function lockDrafts(room,norm){
  if(!room.drafts)return;
  if(room.phase==='draw') {
    for(const [id,image] of room.drafts) if(!room.drawSubs.has(id)){room.drawSubs.set(id,image);receipt(room,'ink');}
  } else if(room.phase==='describe') {
    const d=room.drawings[room.drawingIndex];
    const used=new Set([d.prompt,...d.lies.values()].map(norm));
    for(const [id,text] of room.drafts){
      const key=norm(text);
      if(key && !used.has(key) && !d.lies.has(id)){d.lies.set(id,lower(text));used.add(key);receipt(room,'fake');}
    }
  }
  room.drafts.clear();
}
function mode(value) {
  return ['speed','line','blind','double','inside','telephone','endless','coop'].includes(value) ? value : 'classic';
}
function prepare(room, normal, last, shuffle, norm, recent, fail) {
  if(room.settings.mode==='inside' && (!room.collect || (room.words?.length||0)<normal+last))
    fail(400,`Inside Jokes needs ${normal+last} prompts. Open Word library and enable collection.`);
  const seen=new Set(Array.isArray(recent)?recent.slice(-80).filter(x=>typeof x==='string').map(lower):[]);
  const prioritize=list=>list.map(lower).sort((a,b)=>Number(seen.has(b))-Number(seen.has(a)));
  for(const kind of Object.keys(room.decks))room.decks[kind]=prioritize(room.decks[kind]);
  room.fans = new Map();
  room.album = [];
  room.relay = new Map();
  if(room.settings.mode==='telephone') {
    room.settings={...room.settings,rounds:Math.max(2,room.settings.rounds),lastChance:false};
  }
  if (!room.collect || !room.words?.length) return;
  const words = prioritize(shuffle([...room.words])).reverse().slice(0, normal + last);
  const used = new Set(words.map(norm));
  for (const [kind, count] of [['standard', normal], ['lastChance', last]]) {
    const deck = room.decks[kind].filter(text => !used.has(norm(text)));
    const custom = words.splice(0, count);
    const hand = shuffle([...custom, ...deck.splice(0, count - custom.length)]);
    room.decks[kind] = [...deck, ...hand];
  }
}
const emojis = Array.from('🐙🦩🍕👻🐸🦖🌮👾🦑🐝🪩🐌🦊🐼🐱🐶🐧🐵🐷🐲🦄🐳🦀🐢🍉🥑🍓🍄🍩🍟🤖👽🤠🤡😎🤩');
function profile(room, p, body, fail, collapse, maxName) {
  if (room.phase !== 'lobby') fail(409, 'Players can only leave or edit their profile in the lobby.');
  if (body.leave === true) {
    room.players.delete(p.id);
    // Keep private prompts off the shared screen when the reviewer leaves.
    if (room.moderator === p.id) room.moderator = 'unassigned';
    return;
  }
  const others = [...room.players.values()].filter(other => other !== p);
  if (typeof body.name === 'string') {
    const name = collapse(body.name);
    if (!name || Array.from(name).length > maxName) fail(400, `Use 1–${maxName} characters.`);
    if (others.some(other => other.name.toLocaleLowerCase() === name.toLocaleLowerCase())) fail(409, 'That name is taken. Try another.');
    p.name = name;
  } else {
    if (p.spectator || !emojis.includes(body.emoji)) fail(400, 'Pick an emoji from the list.');
    if (others.some(other => other.avatar === body.emoji)) fail(409, 'Someone already picked that emoji.');
    p.avatar = body.emoji;
    delete p.face;
  }
}
function lobbyLead(room) {
  return [...room.players.values()].filter(p => !p.spectator).sort((a,b) => a.joinedSeq-b.joinedSeq)[0];
}

// Only these three lobby actions can use a player token instead of a host key.
function lobbyAuth(room, action, body, requireHost, getPlayer, fail) {
  if (!body.playerId || body.hostKey !== undefined) {
    requireHost(room, body.hostKey);
    return body;
  }
  const player = getPlayer(room, body.playerId, body.token);
  if (room.phase !== 'lobby') fail(409, 'The lobby is closed.');
  if (player !== lobbyLead(room)) fail(403, 'Only the first player can manage the lobby.');
  if (action === 'settings') return {settings:body.settings};
  if (action === 'start') {
    if (body.confirmed !== true || body.expectedVersion !== room.version) fail(409, 'Check the latest settings and confirm again.');
    return {};
  }
  if (action === 'library') {
    if (typeof body.enabled === 'boolean') return {enabled:body.enabled};
    if (typeof body.moderator === 'string') return {moderator:body.moderator};
  }
  fail(403, 'Shared screen only.');
}
function recordHeart(room,d,id,author,choice){
  (d.fanPicks??=new Map()).set(id,choice);
  d.hearts??=new Map();room.fans??=new Map();
  const old=d.hearts.get(id);
  if(old===author)return;
  if(old)room.fans.set(old,room.fans.get(old)-1);
  d.hearts.set(id,author);
  burst(d,'❤️');
  room.fans.set(author,(room.fans.get(author)||0)+1);
}
function settle(room,d){
  for(const [id,answerId] of d.early||[]){
    const a=d.answers.find(x=>answerId==='drawing'?x.isReal:x.id===answerId);
    if(a?.authorId && id!==a.authorId && (!a.isReal||d.image))recordHeart(room,d,id,a.authorId,answerId);
  }
  d.early?.clear();
}
function view(room, s, p) {
  if(!p)s.receipts=room.receipts||{};
  if(p && room.phase==='draw')s.you.canSwap=canSwap(room,p);
  if(p && ['choose','reveal'].includes(room.phase)){
    const d=room.drawings[room.drawingIndex];
    if(d.votes.has(p.id)){
      s.fanChoices=d.answers.map(a=>a.authorId===p.id?null:a.id);
      s.fanPick=d.early?.get(p.id)||d.fanPicks?.get(p.id)||null;
    }
  }
  s.timing=timing(room.settings);
  s.gameEpoch = room.gameEpoch || 0;
  if (!p) s.skipTarget = skipTarget(room);
  if(room.settings.mode==='coop') {
    const n=s.players.length;
    s.team={points:s.players.reduce((sum,x)=>sum+x.score,0),goal:1000*n*(n-1)*(room.settings.rounds+2*Number(room.settings.lastChance))};
  }
  s.faces=[...room.players.values()].filter(x=>x.face).map(x=>[x.avatar,x.face]);
  if(room.phase==='reveal') s.reactions=[...(room.drawings[room.drawingIndex].reactions?.values()||[])];
  if(!p && room.phase==='reveal') s.bursts=room.drawings[room.drawingIndex].bursts||[];
  if (room.phase === 'lobby') {
    s.collect = !!room.collect;
    s.wordCount = room.words?.length || 0;
    if (p) s.you.lobbyLead = p === lobbyLead(room);
    if (p && !p.spectator) {
      s.emojiOptions = emojis;
      s.takenEmoji = [...room.players.values()].filter(other => other !== p).map(other => other.avatar);
    }
    if (!p || s.you.lobbyLead) s.moderator=room.moderator||'';
    if (!p || (room.collect && p.id===room.moderator)) { s.words = room.words || []; s.wordRev = room.wordRev || 0; }
  }
  if (room.phase === 'reveal' && p) s.heart = room.drawings[room.drawingIndex]?.hearts?.get(p.id) || null;
  if (room.phase === 'final') {
    s.gallery = (room.album || []).map(({image, ...entry}) => entry);
    s.trophies = trophies(s.gallery);
    const count = Math.max(0, ...Array.from(room.fans?.values() || []));
    if (count) s.fanAward = { count, names: [...room.players.values()].filter(p => room.fans.get(p.id) === count).map(p => p.name) };
  }
}
function archive(room) {
  const d = room.drawings[room.drawingIndex];
  const name = id => room.players.get(id)?.name || 'House';
  const hearts = [...(d.hearts?.values() || [])];
  (room.album ??= []).push({id:d.id, image:d.image, artist:name(d.artistId), prompt:d.prompt,
    round:room.roundIndex+1, imageUrl:d.image ? `/api/rooms/${room.code}/drawings/${d.id}/image` : null,
    answers:d.answers.map(a=>({text:a.text, real:a.isReal, by:a.authorId ? name(a.authorId) : null,
      voters:a.voters.map(name), hearts:hearts.filter(id=>id===a.authorId).length}))});
}
function trophies(entries) {
  const art=new Map(), bluffs=new Map(), fooled=new Map(), laughs=new Map(), mystery=new Map();
  const add=(m,key,n)=>m.set(key,(m.get(key)||0)+n);
  for(const d of entries) for(const a of d.answers) {
    if(a.real) { if(d.imageUrl) add(art,d.artist,a.voters.length); continue; }
    if(d.imageUrl) add(mystery,`${d.artist}: ${d.prompt}`,a.voters.length);
    if(!a.by) continue;
    add(bluffs,a.by,a.voters.length);
    for(const v of a.voters) add(fooled,v,1);
    add(laughs,`${a.by}: ${a.text}`,a.hearts);
  }
  return [['Best Artist',art,'correct guesses'],['Master Manipulator',bluffs,'votes won by bluffs'],
    ['Most Gullible',fooled,'bluffs believed'],['Funniest Bluff',laughs,'hearts'],
    ['Most Confusing Drawing',mystery,'wrong guesses']].map(([label,m,unit])=>{
      const count=Math.max(0,...m.values());
      return {label,count,unit,names:[...m.keys()].filter(k=>count && m.get(k)===count)};
    });
}
function relay(room,d,players) {
  const i=players.findIndex(p=>p.id===d.artistId), n=players.length;
  const next=players[(i+1)%n],writer=players[(i+n-1)%n];
  const caption=d.lies.get(writer.id)||[...d.lies.values()][0];
  const chain=(i-room.roundIndex%n+n)%n+1;
  room.relay.set(next.id,caption||d.prompt);
  room.album.push({chain,id:d.id,image:d.image,artist:players[i].name,prompt:d.prompt,round:room.roundIndex+1,
    imageUrl:d.image?`/api/rooms/${room.code}/drawings/${d.id}/image`:null,
    answers:[...d.lies].map(([id,text])=>({text,by:room.players.get(id).name,passed:text===caption,voters:[],hearts:0}))});
  if(++room.drawingIndex<n) return true;
  room.drawingIndex=n-1;room.phase='scores';room.nextStep=room.roundIndex+1<room.settings.rounds?'next-round':'final';return false;
}
function finish(room,body,fail) {
  if(!body.finish) return;
  if(room.settings.mode!=='endless'||room.phase!=='scores'||body.expectedPhase!=='scores'||room.roundIndex!==body.roundIndex) fail(409,'Wait for the current standings.');
  room.nextStep='final';
}
function skipTarget(room) {
  if (['lobby','final'].includes(room.phase) || room.isLastChance) return null;
  if (room.phase === 'scores') return room.nextStep === 'final' ? null : room.nextStep;
  if (room.settings.mode === 'telephone') return null; // Finish the captions before passing them on.
  if (room.settings.mode === 'endless' || room.roundIndex + 1 < room.settings.rounds) return 'next-round';
  return room.settings.lastChance ? 'last-chance' : null;
}

// Both transports authenticate the host before entering this transition.
function control(room, body, fail, restart, advance) {
  if (body.expectedVersion !== room.version || room.phase === 'lobby') fail(409, 'Game changed. Open the room menu again.');
  if (body.operation === 'restart') return restart();
  if (room.phase === 'final') fail(409, 'This game has ended.');
  const next = body.operation === 'finish' ? 'final' : body.operation === 'next' ? skipTarget(room) : null;
  if (!next) fail(409, 'No next round available.');
  if (room.phase === 'reveal') archive(room);
  room.drafts?.clear();
  room.pausedMs = 0;
  room.phase = 'scores';
  room.nextStep = next;
  advance();
}
module.exports = { lower,receipt,color,checkTurn,settle,change, prepare, view, archive, mode, relay, finish, control, lobbyAuth, profile, emojis, timers, timing, revealTime, draft, lockDrafts };
