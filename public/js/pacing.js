(() => {
  'use strict';
  const el=id=>document.getElementById(id);
  const dialog=document.createElement('dialog');
  dialog.id='timePanel';dialog.setAttribute('aria-labelledby','timeTitle');
  const fields=[['draw','Drawing',10,300],['describe','Bluff / caption',6,180],['choose','Voting',6,120],['reveal','Reveal minimum',10,90]];
  // Fixed form template. No player or room content.
  dialog.innerHTML=`<form><h2 id="timeTitle">Turn timers</h2><p>Seconds per turn. Big reveals get extra time for every vote.</p>
    ${fields.map(([id,label,min,max])=>`<label>${label}<input type="number" id="time-${id}" required min="${min}" max="${max}" inputmode="numeric"></label>`).join('')}
    <p>Custom times override pace and Speed Draw until reset.</p><button class="btn btn--yellow" id="timingSave">Save timers</button>
    <button class="btn" id="resetTimes" type="button">Use preset</button><button class="btn" id="cancelTimes" type="button">Cancel</button></form>`;
  document.body.append(dialog);
  let save,stamp;
  el('cancelTimes').onclick=()=>dialog.close();
  el('resetTimes').onclick=()=>{dialog.close();save(null);};
  dialog.querySelector('form').onsubmit=e=>{
    e.preventDefault();dialog.close();save(Object.fromEntries(fields.map(([k])=>[k,el('time-'+k).valueAsNumber])));
  };
  function timers(s,send){
    const btn=el('timingBtn');
    const next=JSON.stringify([s.timing,s.settings.timers,s.settings.mode,s.settings.pace]);
    if(dialog.open && (s.phase!=='lobby'||!btn||next!==stamp)){
      dialog.close();
      if(s.phase==='lobby' && btn)window.DS.toast('Timers changed on another screen. Reopen to review.');
    }
    if(!btn)return;
    btn.hidden=s.phase!=='lobby';
    btn.textContent=s.settings.timers?'Timers ✓':'Timers';
    btn.onclick=()=>{
      stamp=next;save=send;
      for(const [k] of fields)el('time-'+k).value=s.timing[k];
      dialog.showModal();
    };
  }
  let active=[],key='',shown=false;
  function reveal(s,clock,host){
    if(s.phase!=='reveal'){
      for(const anim of active){anim.unhide?.();anim.cancel();}
      key='';active=[];return;
    }
    const rows=[...document.querySelectorAll(host?'.answer-result':'.reveal-answer')];
    if(!rows.length)return;
    if(key!==s.drawing.id || !active[0]?.effect.target.isConnected){
      key=s.drawing.id;active=[];shown=false;
      const reduce=matchMedia('(prefers-reduced-motion: reduce)').matches;
      const instant=el('instant');
      if(instant)instant.hidden=false;
      let delay=0;
      const add=(target,when,summary=false)=>{
        if(!target)return;
        const anim=target.animate([{opacity:0,transform:reduce?'none':'translateY(8px)'},{opacity:1,transform:'none'}],{duration:reduce?1:240,delay:when,fill:'backwards'});
        if(!host || summary){
          target.style.visibility='hidden';target.inert=true;
          const show=()=>{target.style.visibility='';target.inert=false;};
          anim.onfinish=show;anim.showAt=when;anim.unhide=show;
        }
        active.push(anim);
      };
      rows.sort((a,b)=>Number(a.classList.contains('is-real'))-Number(b.classList.contains('is-real')));
      for(const row of rows){
        add(row,delay);delay+=650;
        for(const voter of row.querySelectorAll(host?'.answer-result__voters .mini-avatar':'.voter-pill')){
          add(voter,delay);delay+=1000;
        }
        delay+=600;
      }
      if(host){
        add(document.querySelector('.reveal-summary'),delay,true);
        instant.onclick=()=>{shown=true;for(const anim of active){anim.unhide?.();anim.finish();}instant.hidden=true;};
        const summary=active.at(-1);
        summary.onfinish=()=>{summary.unhide();instant.hidden=true;};
      } else {
        for(const node of document.querySelectorAll('.truth-copy,.award-card,.pview--reveal > p:not(.p-kicker,.fan-tip),#scorePill'))add(node,delay,true);
      }
    }
    if(shown)return;
    const elapsed=Math.max(0,s.duration*1000-clock.remainingMs(s));
    for(const anim of active){
      if(anim.playState==='finished')continue;
      if(s.pausedMs)anim.pause();else if(anim.playState==='paused')anim.play();
      if(Math.abs(anim.currentTime-elapsed)>100)anim.currentTime=elapsed;
    }
  }
  function fly(emoji){
    if(matchMedia('(prefers-reduced-motion: reduce)').matches)return;
    const span=document.createElement('span');span.className='flying-reaction';span.setAttribute('aria-hidden','true');span.textContent=emoji;
    span.style.left=(12+Math.random()*76)+'vw';document.body.append(span);
    const drift=Math.random()*140-70;
    const animation=span.animate([{transform:'scale(.4)',opacity:0},{transform:`translate(${drift/2}px,-22vh) scale(1.2) rotate(12deg)`,opacity:1,offset:.3},{transform:`translate(${drift}px,-74vh) scale(.8) rotate(-12deg)`,opacity:0}],{duration:2200,easing:'ease-out'});
    animation.onfinish=()=>span.remove();
  }
  window.pacing={timers,reveal,fly};
})();
