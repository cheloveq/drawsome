// Host only. Never pass player text, prompts, votes or room IDs to speech.
(() => {
  'use strict';
  const {store,Sfx}=window.DS;
  const el=id=>document.getElementById(id);
  const key='drawsome.hostAudio.v1';
  const prefs={Master:75,Music:true,MusicLevel:32,Voice:true,Warnings:true,Rules:false,VoiceLevel:95,Effects:true,EffectsLevel:75};
  const titles={Master:'Master volume',Music:'Background music',MusicLevel:'Music level',Voice:'Phase announcements',Warnings:'Spoken time warnings',Rules:'Explain mode at start',VoiceLevel:'Voice level',Effects:'Sound effects & ticks',EffectsLevel:'Effects level'};
  const stored=store.get(key,{});
  const panel=el('audioPanel'), status=el('audioStatus');
  const synth=window.speechSynthesis;
  const canSpeak=!!(synth && window.SpeechSynthesisUtterance);
  let state, unlocked=false, current=null, watchdog, bus, timer, nextBeat=0, step=0;
  const volume=channel=>Sfx.muted ? 0 : prefs.Master*prefs[channel+'Level']/10000;
  const rules={
    classic:'Classic. Draw your secret prompt. Invent convincing titles for other drawings. Guess the real title and fool your friends.',
    speed:'Speed Draw. Twenty five seconds to draw, fifteen to bluff, ten to vote. Go!',
    line:'One Line. Keep your finger down for one continuous stroke. Undo to try again.',
    blind:'Blind Artist. Your ink vanishes when you lift your finger. Every stroke comes back at the reveal.',
    double:'Double Trouble. Combine both prompts in one picture. Try to make both ideas clear.',
    inside:'Inside Jokes. Every drawing prompt comes from your group. Guess the real title among the bluffs.',
    telephone:'Telephone. Draw, then describe another picture. Your captions become drawing prompts. No voting. See the chains at the end.',
    endless:'Endless. Draw, bluff and vote. Keep playing until the host finishes at the standings.',
    coop:'Co-op. You share one score. Make your drawings clear and find the true titles to reach the team goal.'
  };
  const mode=()=>state?.settings.mode || 'classic';
  const modeRules=()=>rules[mode()]||rules.classic;

  // Original swung eight-bar groove. Schedule against audio time, not UI frames.
  const chords=[[48,55,64,69],[45,52,60,67],[41,48,57,64],[43,50,59,65],
                [40,47,55,62],[45,52,60,64],[38,45,53,60],[43,50,57,65]];
  function note(t,midi,length,level,wave='sine',kick=false){
    const c=bus.context, osc=c.createOscillator(), env=c.createGain();
    osc.type=wave;
    osc.frequency.setValueAtTime(440*2**((midi-69)/12),t);
    if(kick) osc.frequency.exponentialRampToValueAtTime(47,t+.09);
    env.gain.setValueAtTime(0,t);
    env.gain.linearRampToValueAtTime(level,t+.009);
    env.gain.exponentialRampToValueAtTime(.0001,t+length);
    osc.connect(env).connect(bus);osc.start(t);osc.stop(t+length+.01);
  }
  function schedule(){
    const now=bus.context.currentTime;
    if(nextBeat<now) nextBeat=now+.025;
    const busy=['choose','reveal'].includes(state?.phase);
    const eighth=30/(busy?116:state?.phase==='lobby'?94:104);
    while(nextBeat<now+.16){
      const slot=step%8, bar=Math.floor(step/8)%8, chord=chords[bar];
      const t=nextBeat+(slot%2 ? .11*eighth : 0);
      if(slot===0 || slot===4) note(t,47,.16,.17,'sine',true);
      if([0,3,6].includes(slot)) note(t,chord[slot===3?1:0]-12,.44,.19,'triangle');
      if(slot===2 || slot===5) chord.slice(1).forEach(n=>note(t,n,.32,.053,'triangle'));
      if((bar%2 || busy) && [1,4,7].includes(slot)) {
        const n=chord[(bar+slot+Math.floor(step/64))%4]+12;
        note(t,n,.39,.09);note(t,n+12,.08,.019);
      }
      step++;nextBeat+=eighth;
    }
  }
  function music(){
    const level=unlocked && state && !state.pausedMs && !document.hidden && prefs.Music ? volume('Music') : 0;
    if(level && !bus){
      const ctx=Sfx.context();if(!ctx)return;
      bus=ctx.createGain();bus.gain.value=0;bus.connect(ctx.destination);
    }
    if(!bus)return;
    bus.gain.setTargetAtTime(level*(current?.utterance ? .2 : 1),bus.context.currentTime,level?.06:.012);
    if(!level){clearInterval(timer);timer=null;}
    else if(!timer){schedule();timer=setInterval(schedule,65);}
  }
  function stop(){
    if(!current)return;
    clearTimeout(watchdog);current=null;synth.cancel();music();
  }
  function say(text,channel='Voice'){
    if(!text || !canSpeak || !unlocked || document.hidden || !volume('Voice') || state?.pausedMs || (channel!=='Preview' && !prefs[channel]))return;
    stop();
    const u=new SpeechSynthesisUtterance(text);
    u.lang='en-US';u.volume=volume('Voice');u.rate=1.04;
    const local=synth.getVoices().find(v=>v.localService && /^en[-_]US/i.test(v.lang));
    if(local)u.voice=local;
    current={utterance:u,channel};music();
    const finish=()=>{if(current?.utterance===u){clearTimeout(watchdog);current=null;music();}};
    u.onend=finish;
    u.onerror=()=>{if(current?.utterance===u){status.textContent='Voice unavailable. Check your browser’s English speech settings.';finish();}};
    watchdog=setTimeout(()=>{if(current?.utterance===u)stop();},15000);
    try{synth.speak(u);}catch{u.onerror();}
  }
  function mix(){
    Sfx.setLevel(prefs.Effects ? volume('Effects') : 0);
    if(current && (!volume('Voice') || (current.channel!=='Preview' && !prefs[current.channel])))stop();
    music();
    el('hearRules').disabled=!canSpeak || !volume('Voice') || !!state?.pausedMs;
    status.textContent=!canSpeak?'No speech support. Use the on-screen instructions.':Sfx.muted?'Muted. Close this panel and select Unmute.':!volume('Voice')?'Raise master and voice levels to hear speech.':state?.pausedMs?'Resume to hear audio.':'Music softens while the host speaks. Timers keep running here.';
  }
  for(const [name,value] of Object.entries(prefs)){
    const range=typeof value==='number';
    const label=document.createElement('label'), input=document.createElement('input');
    input.id='audio'+name;input.type=range?'range':'checkbox';input.setAttribute('aria-label',titles[name]);
    const saved=stored?.[name];
    if(typeof saved===typeof value && (!range || (saved>=0 && saved<=100)))prefs[name]=saved;
    label.append(titles[name],input);
    const output=document.createElement('output');
    if(range){input.min=0;input.max=100;input.value=prefs[name];output.value=input.value+'%';label.append(output);}
    else input.checked=prefs[name];
    input.oninput=()=>{
      prefs[name]=range?input.valueAsNumber:input.checked;
      if(range)output.value=input.value+'%';
      store.set(key,prefs);mix();
    };
    el('audioMix').append(label);
  }
  function unlock(){if(!unlocked){unlocked=true;mix();}}
  for(const event of ['pointerdown','keydown','click'])document.addEventListener(event,unlock,{capture:true,once:true});
  el('audioBtn').onclick=()=>{mix();panel.showModal();};
  el('hearRules').onclick=()=>say(modeRules(),'Preview');
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();music();});
  window.addEventListener('pagehide',()=>{unlocked=false;stop();music();});
  mix();
  function announcement(s){
    const relay=mode()==='telephone';
    switch(s.phase){
      case 'lobby': return 'Back to the lobby. Join on your phone.';
      case 'draw':
        if(s.isLastChance)return 'Last Chance! Double points. Draw your prompt now.';
        if(relay && s.roundOrdinal>1)return 'Next pass. Draw the caption on your phone.';
        return `Round ${s.roundOrdinal}. Draw the prompt on your phone.`;
      case 'describe': return relay?'Describe this picture. Your words could become the next drawing.':'Write a fake title that sounds real.';
      case 'choose': return 'Vote for the real title now.';
      case 'reveal': return 'Time for the reveal! Give a heart to your favorite.';
      case 'scores':
        if(relay)return s.nextStep==='final'?'Ready to see the chains?':'Pass it on. The captions become new prompts.';
        if(s.team)return `Team score. ${s.team.points} out of ${s.team.goal} points.`;
        return mode()==='endless'?'Here are the standings. Play another round or finish here.':'Let’s check the standings.';
      case 'final':
        if(relay)return 'Open the gallery to see how the drawings changed.';
        if(s.team)return s.team.points>=s.team.goal?'Goal reached! You did it together!':'So close! Give it another go.';
        return 'Game over! Here are your winners. Save your highlights in the gallery.';
    }
  }
  const warned=new Set();
  function update(next,entering){
    const previous=state;
    state=next;
    if(entering)warned.clear();
    if(!entering && !!previous?.pausedMs===!!next.pausedMs)return;
    stop();mix();
    if(next.pausedMs || !previous)return;
    if(!entering){say('Resume play.');return;}
    if(next.phase==='draw' && previous.phase==='lobby' && prefs.Rules){
      say((prefs.Voice?'Start drawing! ':'')+modeRules(),'Rules');
    }else say(announcement(next));
  }
  function countdown(sec){
    if(!state || state.pausedMs || !['draw','describe','choose'].includes(state.phase))return;
    if(!sec){stop();return;}
    if(warned.has(sec) || (sec!==5 && !(sec===10 && state.duration>=20)))return;
    warned.add(sec);
    say(sec===10?'Ten seconds left!':'Five seconds!','Warnings');
  }
  window.hostAudio={mix,update,countdown};
})();
