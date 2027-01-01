(() => {
  const node = (parent, tag, text) => {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    parent.append(el);
    return el;
  };
  const dialog = node(document.body,'dialog');
  dialog.id='gallery';
  dialog.setAttribute('aria-label','Match gallery and awards');
  const button = (parent,text,action) => {
    const b=node(parent,'button',text);
    b.type='button'; b.className='btn btn--yellow'; b.onclick=action;
    return b;
  };
  async function save(images, b) {
    b.disabled=true;
    try {
      const canvas=document.createElement('canvas'), cols=Math.ceil(Math.sqrt(images.length));
      const w=images.length===1 ? 960 : 540, h=w*1.5;
      canvas.width=cols*w; canvas.height=Math.ceil(images.length/cols)*h;
      const c=canvas.getContext('2d');
      c.fillStyle='#ffcf48'; c.fillRect(0,0,canvas.width,canvas.height);
      for(const [i,{img,d}] of images.entries()) {
        await img.decode();
        c.save(); c.translate(i%cols*w,Math.floor(i/cols)*h);
        c.fillStyle='#fffdf7'; c.fillRect(10,10,w-20,h-20);
        c.drawImage(img,w*.05,w*.04,w*.9,w*1.2);
        c.fillStyle='#211c28'; c.textAlign='center'; c.font=`bold ${w*.046}px sans-serif`;
        c.fillText(d.prompt,w/2,w*1.32,w*.91);
        c.fillStyle='#2353ca'; c.font=`bold ${w*.035}px sans-serif`;
        c.fillText(`drawsome.   /   ${d.artist}`,w/2,w*1.42,w*.9); c.restore();
      }
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      const link=document.createElement('a'); link.download=images.length>1?'drawsome-collage.png':'drawsome-art.png';
      link.href=URL.createObjectURL(blob); link.click(); setTimeout(()=>URL.revokeObjectURL(link.href),30000);
    } catch { b.textContent='Download failed · retry'; } finally { b.disabled=false; }
  }
  function show(s) {
    dialog.replaceChildren();
    const bar=node(dialog,'header'), images=[];
    button(bar,'Done',()=>dialog.close());
    const collage=button(bar,'Save highlights',e=>save(images.slice(0,9),e.currentTarget)); collage.id='collage';
    if(s.settings.mode!=='telephone')node(dialog,'h2','The awards');
    const awards=node(dialog,'section');
    for(const t of s.settings.mode==='telephone'?[]:[...s.trophies,...(s.fanAward?[{label:'Fan Favorite',unit:'hearts',...s.fanAward}]:[])]) {
      const card=node(awards,'div'); node(card,'strong',t.label);
      node(card,'p',t.count?`${t.names.join(' & ')} · ${t.count} ${t.unit}`:'No qualifying votes');
    }
    node(dialog,'h2','The sketchbook');
    const grid=node(dialog,'section');
    for(const d of [...s.gallery].sort((a,b)=>(a.chain||0)-(b.chain||0))) {
      const card=node(grid,'article');
      node(card,'small',`${d.chain?'Chain '+d.chain+' · ':''}ROUND ${d.round}  /  ${d.artist}`);
      if(d.imageUrl) {
        const img=node(card,'img'); img.src=d.imageUrl; img.alt=d.prompt;
        images.push({img,d}); button(card,'Save drawing',e=>save([{img,d}],e.currentTarget));
      } else node(card,'p','No drawing submitted');
      node(card,'h3',d.prompt);
      for(const a of d.answers) node(card,'p',d.chain?`${a.passed?'→ ':''}${a.by}: ${a.text}`:`${a.real?'Truth':`${a.by || 'House'}: ${a.text}`} → ${a.voters.join(', ')||'no votes'}${a.hearts?'  ♥ '+a.hearts:''}`);
    }
    collage.disabled=!images.length;
    collage.textContent=images.length>9?'Save first 9 drawings':'Save collage';
    dialog.showModal(); dialog.scrollTop=0;
  }
  // Only fixed labels, numeric totals and the escaped fanAward component enter HTML.
  window.teamScene=(s,host)=>{
    const final=s.phase==='final',team=s.team;
    const label=team?(team.points>=team.goal?'Goal reached!':final?'So close!':'Team challenge'):(final?'Follow the chains':'Pass the picture');
    const info=team?`${team.points.toLocaleString()} / ${team.goal.toLocaleString()} team points`:final?'See how each drawing changed.':'A caption becomes the next drawing.';
    const next=s.nextStep==='final'?'Show results':'Next round';
    return `<section class="${host?'scene':'pview'} ${host?'scene':'pview'}--${s.phase}"><div class="team-result"><p class="kicker">${team?'Co-op':'Telephone'}</p><h1>${label}</h1><p>${info}</p>
    ${final?`${window.DS.fanAward(s)}<button id="showGallery" class="btn btn--yellow">${team?'Gallery & awards':'View chains'}</button>`:''}
    ${host?(final?'<button class="btn" data-action="again">Play again</button>':`<button class="btn btn--yellow" data-action="advance" data-expected="scores">${next}</button>`):final?'<p>Waiting for the host</p>':'<p>Continuing at zero</p>'}</div></section>`;
  };
  window.bindGallery=s=>{
    if(s.settings.mode==='telephone' && s.phase==='describe') {
      const heading=document.querySelector('.scene--describe h1,.turn-title label');if(heading)heading.textContent='What do you see?';
      const help=document.getElementById('bluffHelp');if(help)help.textContent='Your description may become the next drawing.';
      const field=document.getElementById('lieInput');if(field)field.placeholder='Describe the drawing';
      const send=document.getElementById('lieSubmit');if(send)send.textContent='Pass it on';
    }
    const trigger=document.getElementById('showGallery');
    if(s.phase==='final' && trigger) trigger.onclick=()=>show(s);
    else if(s.phase!=='final') { dialog.close(); dialog.replaceChildren(); }
  };
})();
