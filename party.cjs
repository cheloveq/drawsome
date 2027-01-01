'use strict';
// Shared by the LAN server and the Durable Object. Keep all state cloneable.
function change(room, action, body, player, fail, norm) {
  if(action==='face') {
    if(room.phase!=='lobby' || player.spectator || typeof body.png!=='string' || body.png.length>16000 || !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/=]+$/.test(body.png)) fail(400,'Draw a smaller avatar in the lobby.');
    player.face=body.png; return;
  }
  if(action==='react') {
    const d=room.drawings[room.drawingIndex];
    if(room.phase!=='reveal'|| d?.id!==body.drawingId || !['😂','🤯','👏','❤️'].includes(body.emoji)) fail(409,'Reaction window closed.');
    (d.reactions??=new Map()).set(player.id,body.emoji);return;
  }
  if (action === 'heart') {
    const d = room.drawings[room.drawingIndex];
    if (room.phase !== 'reveal' || !d || d.id !== body.drawingId) fail(409, 'That reveal has ended.');
    const answer = d.answers.find(a => a.id === body.answerId);
    if (!answer?.authorId || answer.authorId === player.id || (answer.isReal && !d.image)) fail(400, 'Pick someone else’s drawing or bluff.');
    d.hearts ??= new Map();
    room.fans ??= new Map();
    const old = d.hearts.get(player.id);
    if (old) room.fans.set(old, room.fans.get(old) - 1);
    d.hearts.set(player.id, answer.authorId);
    room.fans.set(answer.authorId, (room.fans.get(answer.authorId) || 0) + 1);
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
    const text = typeof raw === 'string' ? raw.trim().replace(/\s+/gu, ' ') : '';
    if (!norm(text) || text.length > 48 || !/[\p{L}\p{N}]/u.test(text)) fail(400, 'Use 1–48 characters including a letter or number.');
    if (known.has(norm(text))) fail(409, 'Already in the library. Try another idea.');
    known.add(norm(text));
    if (Number.isInteger(body.index) && !player) list.splice(body.index, 0, text);
    else list.push(text);
  }
  room.words = list;
  room.wordRev = (room.wordRev || 0) + 1;
}
function mode(value) {
  return ['speed','line','blind','double','inside','telephone','endless','coop'].includes(value) ? value : 'classic';
}
function prepare(room, normal, last, shuffle, norm, recent, fail) {
  if(room.settings.mode==='inside' && (!room.collect || (room.words?.length||0)<normal+last))
    fail(400,`Inside Jokes needs ${normal+last} prompts. Open Word library and enable collection.`);
  const seen=new Set(Array.isArray(recent)?recent.slice(-80).filter(x=>typeof x==='string'):[]);
  const prioritize=list=>list.sort((a,b)=>Number(seen.has(b))-Number(seen.has(a)));
  for(const deck of Object.values(room.decks)) prioritize(deck);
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
function view(room, s, p) {
  if(room.settings.mode==='coop') {
    const n=s.players.length;
    s.team={points:s.players.reduce((sum,x)=>sum+x.score,0),goal:1000*n*(n-1)*(room.settings.rounds+2*Number(room.settings.lastChance))};
  }
  s.faces=[...room.players.values()].filter(x=>x.face).map(x=>[x.avatar,x.face]);
  if(room.phase==='reveal') s.reactions=[...(room.drawings[room.drawingIndex].reactions?.values()||[])];
  if (room.phase === 'lobby') {
    s.collect = !!room.collect;
    s.wordCount = room.words?.length || 0;
    if (!p) s.moderator=room.moderator||'';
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
module.exports = { change, prepare, view, archive, mode, relay, finish };
