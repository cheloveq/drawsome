(function () {
  'use strict';

  const { esc, api, makeClock, toast, confetti, Sfx } = window.DS;
  const LETTERS = 'ABCDEFGH';
  const PAPER = '#fffdf7';
  const CANVAS_W = 900;
  const CANVAS_H = 1200;
  // Drawing ink: one base colour, offered as three shades from light to deep.
  const PEN_COLOR = '#2f6bff';
  function mixHex(from, to, amount) {
    const a = [1, 3, 5].map((i) => parseInt(from.slice(i, i + 2), 16));
    const b = [1, 3, 5].map((i) => parseInt(to.slice(i, i + 2), 16));
    return '#' + a.map((v, i) => Math.round(v + (b[i] - v) * amount).toString(16).padStart(2, '0')).join('');
  }
  const COLORS = [
    { name: 'Light shade', value: mixHex(PEN_COLOR, '#ffffff', 0.58) },
    { name: 'Mid shade', value: PEN_COLOR },
    { name: 'Deep shade', value: mixHex(PEN_COLOR, '#000000', 0.42) },
  ];
  const DEFAULT_COLOR_INDEX = 1;
  const SIZES = [
    { label: 'S', value: 6, dot: 6 },
    { label: 'M', value: 13, dot: 9 },
    { label: 'L', value: 24, dot: 13 },
  ];
  const ALLOWED_COLORS = new Set([...COLORS.map((c) => c.value), PAPER]);
  const ALLOWED_SIZES = new Set(SIZES.map((s) => s.value));

  const phoneApp = document.getElementById('phoneApp');
  const playHead = document.getElementById('playHead');
  const playMain = document.getElementById('playMain');
  const roomPill = document.getElementById('roomPill');
  const scorePill = document.getElementById('scorePill');
  const timerPill = document.getElementById('timerPill');
  const timerBar = document.getElementById('timerBar');
  const connBanner = document.getElementById('connBanner');
  const confettiLayer = document.getElementById('confetti');

  const clock = makeClock();
  let state = null;
  let identity = null;
  let es = null;
  let currentKey = '';
  let editing='';
  function closeEdit(key){
    if(editing && key===currentKey){editing='';renderView(state);window.DS.faces(state);}
  }
  let editor = null;
  let joining = false;

  window.DS.unlockAudioOnFirstGesture();
  setInterval(()=>{
    tick();
    if(state?.phase==='draw'||state?.phase==='describe')saveTimedDraft(clock.remainingMs(state));
  },200);

  // -------------------------------------------------------------------------
  // Basics
  // -------------------------------------------------------------------------

  function fmt(n) {
    return Math.round(Number(n) || 0).toLocaleString('en-US');
  }

  function stateUrl(id) {
    return `/api/rooms/${encodeURIComponent(id.room)}/state?playerId=${encodeURIComponent(id.playerId)}&token=${encodeURIComponent(id.token)}`;
  }

  function eventsUrl(id) {
    return `/api/rooms/${encodeURIComponent(id.room)}/events?playerId=${encodeURIComponent(id.playerId)}&token=${encodeURIComponent(id.token)}`;
  }

  function setConn(visible, text) {
    connBanner.hidden = !visible;
    if (text) connBanner.textContent = text;
  }

  function setText(bind, value) {
    document.querySelectorAll(`[data-bind="${bind}"]`).forEach((el) => {
      el.textContent = String(value);
    });
  }

  function setBar(bind, pct) {
    document.querySelectorAll(`[data-bind="${bind}"]`).forEach((el) => {
      el.style.width = `${Math.max(0, Math.min(100, pct)).toFixed(1)}%`;
    });
  }

  function progressBlock(kind, count, total, label) {
    const pct = total ? Math.round((count / total) * 100) : 0;
    return `<div class="progress-block">
      <div class="progress-block__line"><span><strong data-bind="${kind}Count">${count}</strong> of <span data-bind="${kind}Total">${total}</span> ${esc(label)}</span></div>
      <div class="meter meter--light"><i data-bind="${kind}Bar" style="width:${pct}%"></i></div>
    </div>`;
  }

  function avatar(p, cls = 'mini-avatar mini-avatar--xs') {
    if (!p) return '';
    return `<span class="${esc(cls)}" style="--pcolor:${esc(p.color || '#FFC53D')}">${esc(p.avatar || '?')}</span>`;
  }

  // -------------------------------------------------------------------------
  // Clock and header
  // -------------------------------------------------------------------------

  function updateHeader(s) {
    playHead.hidden = false;
    phoneApp.dataset.view = 'game';
    roomPill.textContent = s.code;
    scorePill.hidden = s.phase === 'lobby'||s.settings.mode==='telephone';
    scorePill.textContent = s.team?`Team ${fmt(s.team.points)}`:`${fmt(s.you.score)} pts`;
    const timed = !!(s.deadline && s.duration);
    timerPill.hidden = !timed;
    timerBar.hidden = !timed;
    tick();
  }

  let draftSent='',draftBusy=false,draftTime=0;
  async function saveTimedDraft(rem){
    if(!identity || draftBusy || state.pausedMs || rem<=0 || state.you.spectator)return;
    const ed=state.phase==='draw' && !state.you.hasSubmitted && editor?.canvas.isConnected && editor;
    const field=state.phase==='describe' && document.getElementById('lieInput');
    if((!ed && !field) || (field && field.readOnly))return;
    if(state.you.hasLied)return;
    const mark=JSON.stringify([state.deadline,state.you.prompt,ed?ed.revision:field.value]);
    if(mark===draftSent || Date.now()-draftTime<(rem<3000?160:rem<8000?600:2400))return;
    draftBusy=true;draftTime=Date.now();
    try {
      const payload=ed?{prompt:state.you.prompt,image:ed.strokes.length?ed.exportImage():null}:{text:field.value,drawingId:state.drawing.id};
      await api(`/api/rooms/${identity.room}/draft`,{playerId:identity.playerId,token:identity.token,phase:state.phase,deadline:state.deadline,...payload});
      draftSent=mark;
    }catch{ /* A new phase rejects late snapshots. Retry on the next active tick. */ }
    finally{draftBusy=false;}
  }
  function tick() {
    if (!state) return;
    const timed = !!(state.deadline && state.duration);
    if (!timed) return;
    const rem = clock.remainingMs(state);
    const pct = Math.max(0, Math.min(100, (rem / (state.duration * 1000)) * 100));
    const low = rem <= 10000;
    const timeEl = timerPill.querySelector('[data-time]');
    if (timeEl) timeEl.textContent = clock.format(rem);
    const enlargedTimer = document.querySelector('.art-view [data-time]');
    if (enlargedTimer) enlargedTimer.textContent = clock.format(rem);
    const barEl = timerBar.querySelector('[data-bar]');
    if (barEl) barEl.style.width = `${pct.toFixed(1)}%`;
    timerPill.classList.toggle('is-low', low);
    timerBar.classList.toggle('is-low', low);
  }

  // -------------------------------------------------------------------------
  // View keys and state handling
  // -------------------------------------------------------------------------

  function viewKey(s) {
    switch (s.phase) {
      case 'lobby':
        return `lobby:${s.you.spectator ? 1 : 0}:${!!s.collect}`;
      case 'draw':
        if (s.you.spectator) return 'draw:audience';
        return `draw:${s.you.hasSubmitted ? 'done' : 'drawing'}:${s.roundOrdinal}:${s.isLastChance ? 1 : 0}:${s.you.prompt || ''}`;
      case 'describe':
        return `describe:${s.drawing ? s.drawing.id : '-'}:${s.you.canLie ? 1 : 0}:${s.you.hasLied ? 1 : 0}`;
      case 'choose':
        return `choose:${s.drawing ? s.drawing.id : '-'}:${s.you.canVote ? 1 : 0}:${s.you.hasVoted ? 1 : 0}`;
      case 'reveal':
        return `reveal:${s.drawing ? s.drawing.id : '-'}`;
      case 'scores':
        return `scores:${s.roundOrdinal}:${s.nextStep || ''}`;
      case 'final':
        return 'final';
      default:
        return s.phase;
    }
  }

  function handleState(next) {
    if (!next) return;
    // A GET begun before a live event can finish after the next turn starts.
    if (state?.code === next.code && state.you.id === next.you.id && next.version < state.version) return;
    const previous = state;
    if (previous?.phase !== next.phase) document.querySelectorAll('.profileBox[open]').forEach(box=>box.close());
    if (identity && identity.name !== next.you.name) {
      identity.name = next.you.name;
      if (window.DS.store.get('drawsome.player', null)?.playerId === identity.playerId) window.DS.store.set('drawsome.player',identity);
    }
    clock.sync(next);
    state = next;
    updateHeader(next);
    document.getElementById('pausedNotice').hidden = !next.pausedMs;
    document.getElementById('timeHeld').textContent = clock.format(next.pausedMs || 0);
    playMain.inert = !!next.pausedMs;
    if (next.pausedMs && editor) {
      editor.drawing = false;
      editor.persist();
    }

    const key = viewKey(next);
    if (key !== currentKey || next.pausedMs) window.DS.closeArt();
    if (key !== currentKey) {
      editing='';
      currentKey = key;
      renderView(next);
    } else {
      patchView(next);
    }
    window.bindGallery(next);
    window.DS.faces(next);
    updateLead(next);
    window.pacing.timers(next,timers=>sendLead('settings',{settings:{timers}}));
    window.pacing.reveal(next,clock,false);
    if(next.phase==='lobby') moderate(next);
    if(next.phase!=='lobby') document.getElementById('faceDialog')?.close();
    const reactions=document.getElementById('reactionCount');
    if(reactions) reactions.textContent=next.reactions?.join(' ')||'';

    if (previous && previous.phase !== next.phase) {
      if (next.phase === 'draw' && !next.you.spectator) {
        Sfx.play('start');
      } else if (next.phase === 'reveal' && next.you.award && next.you.award.points > 0) {
        Sfx.play('pick');
      } else if (next.phase === 'final' && !next.you.spectator && (next.winners || []).includes(next.you.id)) {
        Sfx.play('win');
      }
    }
  }

  async function syncState() {
    if (!identity) return;
    try {
      const st = await api(stateUrl(identity));
      if (identity && state && st.code === identity.room) handleState(st);
    } catch (err) {
      if (err.status === 403 || err.status === 404) {
        window.DS.store.remove('drawsome.player');
        identity = null;
        showJoin('That room has closed. Ask the host to open a new one.');
      }
    }
  }

  function connect() {
    if (!identity) return;
    if (es) {
      try {
        es.close();
      } catch (_) {
        /* ignore */
      }
    }
    const attemptRoom = identity.room;
    let errorTimer = null;
    es = window.DS.connectEvents(eventsUrl(identity), {
      onState: (next) => {
        if (!identity || identity.room !== attemptRoom) return;
        if (errorTimer) {
          clearTimeout(errorTimer);
          errorTimer = null;
        }
        setConn(false);
        handleState(next);
      },
      onStatus: (ok) => {
        if (!identity || identity.room !== attemptRoom) return;
        if (ok) {
          if (errorTimer) {
            clearTimeout(errorTimer);
            errorTimer = null;
          }
          setConn(false);
          return;
        }
        if (!state) return;
        setConn(true, 'Reconnecting…');
        if (!errorTimer) {
          errorTimer = window.setTimeout(async () => {
            errorTimer = null;
            if (!identity) return;
            try {
              const st = await api(stateUrl(identity));
              setConn(false);
              handleState(st);
            } catch (err) {
              if (err.status === 403 || err.status === 404) {
                window.DS.store.remove('drawsome.player');
                identity = null;
                showJoin('That room has closed. Ask the host to open a new one.');
              }
            }
          }, 2500);
        }
      },
    });
  }

  // -------------------------------------------------------------------------
  // Join screen
  // -------------------------------------------------------------------------

  function joinHtml(message) {
    return `<section class="join-view">
      <div class="join-head">
        <a class="brand brand--light" href="/" aria-label="Drawsome home">drawsome<span>.</span></a>
        <span class="join-tag">player screen</span>
      </div>
      <div class="join-card paper">
        <span class="tape tape--tl"></span><span class="tape tape--tr"></span>
        <p class="p-kicker">Join a room</p>
        <h1>Join the table.</h1>
        <p class="join-sub">Pick a name your friends will recognize.</p>
        <form id="joinForm" class="join-form" novalidate>
          <div class="join-field">
            <label for="joinCode">Room code</label>
            <input id="joinCode" class="text-input code-input" type="text" inputmode="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="4" placeholder="ABCD" aria-label="Four letter room code">
          </div>
          <div class="join-field">
            <label for="joinName">Your name</label>
            <input id="joinName" class="text-input" type="text" maxlength="14" placeholder="e.g. Maya" autocomplete="off" autocapitalize="words" enterkeyhint="go">
          </div>
          <p class="form-error join-error" id="joinError" role="alert" ${message ? '' : 'hidden'}>${message ? esc(message) : ''}</p>
          <button class="btn btn--yellow btn--big join-submit" id="joinSubmit" type="submit">Let me in <span aria-hidden="true">→</span></button>
        </form>
        <p class="join-foot">Choose an emoji or draw your avatar in the lobby.</p>
      </div>
      <p class="join-help">The room code is on the host’s big screen, right next to the QR square.</p>
    </section>`;
  }

  function showJoin(message) {
    if (es) {
      try {
        es.close();
      } catch (_) {
        /* ignore */
      }
      es = null;
    }
    identity = null;
    state = null;
    joining = false;
    editor = null;
    currentKey = 'join';
    playHead.hidden = true;
    setConn(false);
    playMain.setAttribute('aria-busy', 'false');
    phoneApp.dataset.view = 'join';
    document.title = 'Join · Drawsome';
    // message and all other text are escaped in joinHtml.
    playMain.innerHTML = joinHtml(message || '');

    const params = new URLSearchParams(location.search);
    const preset = (params.get('room') || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
    const saved = window.DS.store.get('drawsome.player', null);
    const codeEl = document.getElementById('joinCode');
    const nameEl = document.getElementById('joinName');
    if (codeEl) codeEl.value = preset || (saved && saved.room) || '';
    if (preset.length === 4 && !message) {
      codeEl.closest('.join-field').hidden = true;
      const change = document.createElement('button');
      change.type = 'button';
      change.className = 'btn btn--ink';
      change.textContent = `Room ${preset} · Change`;
      codeEl.closest('.join-field').before(change);
      change.onclick = () => { change.remove(); codeEl.closest('.join-field').hidden = false; codeEl.select(); };
      document.querySelector('.join-help').hidden = true;
    }
    if (nameEl && saved && saved.name) nameEl.value = saved.name;
  }

  function showJoinError(message) {
    const el = document.getElementById('joinError');
    if (!el) {
      toast(message, 'bad');
      return;
    }
    el.textContent = message;
    el.hidden = false;
  }

  async function submitJoin() {
    if (joining) return;
    const codeEl = document.getElementById('joinCode');
    const nameEl = document.getElementById('joinName');
    const errEl = document.getElementById('joinError');
    const btn = document.getElementById('joinSubmit');
    if (!codeEl || !nameEl || !btn) return;
    const code = (codeEl.value || '').toUpperCase().replace(/[^A-Z]/g, '');
    const name = (nameEl.value || '').trim();

    if (code.length !== 4) {
      showJoinError('Room codes are four letters. Check the big screen.');
      codeEl.focus();
      Sfx.play('error');
      return;
    }
    if (!name) {
      showJoinError('Give yourself a name so your friends know who to blame.');
      nameEl.focus();
      Sfx.play('error');
      return;
    }

    joining = true;
    btn.disabled = true;
    btn.textContent = 'Knocking on the door…';
    if (errEl) errEl.hidden = true;
    Sfx.play('click');

    const saved = window.DS.store.get('drawsome.player', null);
    const token = saved && saved.room === code && saved.token ? saved.token : undefined;

    try {
      const res = await api(`/api/rooms/${encodeURIComponent(code)}/join`, { name, token });
      const id = { room: code, playerId: res.playerId, token: res.token, name: res.name };
      window.DS.store.set('drawsome.player', id);
      identity = id;
      joining = false;
      history.replaceState(null, '', `/play?room=${encodeURIComponent(code)}`);
      resume();
    } catch (err) {
      joining = false;
      btn.disabled = false;
      btn.innerHTML = 'Let me in <span aria-hidden="true">→</span>';
      showJoinError(err.message);
      Sfx.play('error');
    }
  }

  function loadingHtml(label) {
    return `<section class="play-loading">
      <p class="p-kicker">Drawsome</p>
      <h1>${esc(label || 'Finding your seat…')}</h1>
      <div class="loading-dots" aria-hidden="true"><i></i><i></i><i></i></div>
    </section>`;
  }

  async function resume() {
    if (!identity) return;
    playHead.hidden = true;
    setConn(false);
    phoneApp.dataset.view = 'loading';
    playMain.setAttribute('aria-busy', 'true');
    // loadingHtml only receives a hard-coded label.
    playMain.innerHTML = loadingHtml('Finding your seat…');
    currentKey = 'loading';
    state = null;
    editor = null;
    connect();
    try {
      const st = await api(stateUrl(identity));
      setConn(false);
      handleState(st);
    } catch (err) {
      if (err.status === 403 || err.status === 404) {
        window.DS.store.remove('drawsome.player');
        showJoin('That seat has expired. Join the room again below.');
      } else {
        setConn(true, err.network ? 'Waiting for the Wi-Fi…' : 'Reconnecting…');
      }
    }
  }

  async function boot() {
    const params = new URLSearchParams(location.search);
    const preset = (params.get('room') || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
    const saved = window.DS.store.get('drawsome.player', null);

    if (saved?.disconnected && (!preset || preset === saved.room)) {
      showJoin('');
      const resume = document.createElement('button');
      resume.id='rejoinSeat'; resume.className='btn btn--yellow';
      resume.textContent=`Reconnect as ${saved.name} · ${saved.room}`;
      resume.onclick=()=>{delete saved.disconnected;window.DS.store.set('drawsome.player',saved);boot();};
      document.getElementById('joinForm').before(resume);
      document.querySelector('.join-sub').textContent='You’re disconnected. Reconnect or join another room.';
      return;
    }
    if (saved && saved.room && saved.playerId && saved.token && (!preset || preset === saved.room)) {
      identity = { ...saved };
      phoneApp.dataset.view = 'loading';
      playMain.setAttribute('aria-busy', 'true');
      playMain.innerHTML = loadingHtml('Finding your seat…');
      currentKey = 'loading';
      try {
        const st = await api(stateUrl(identity));
        handleState(st);
        connect();
        return;
      } catch (err) {
        identity = null;
        if (err.status === 403 || err.status === 404) {
          window.DS.store.remove('drawsome.player');
          showJoin('That room has closed. Join a new one below.');
        } else {
          showJoin(err.network ? 'Can’t reach the host screen. Check the Wi-Fi, then try again.' : err.message);
        }
        return;
      }
    }
    showJoin('');
  }

  // -------------------------------------------------------------------------
  // Lobby view
  // -------------------------------------------------------------------------

  function rosterChipsHtml(s) {
    return (s.players || []).map((p) => `<span class="roster-chip ${p.id === s.you.id ? 'is-me' : ''}">
      <span class="mini-avatar mini-avatar--xs" style="--pcolor:${esc(p.color)}">${esc(p.avatar)}</span>${esc(p.name)}
    </span>`).join('');
  }

  function moderate(s) {
    const old=document.getElementById('privateWords');
    if(!s.words) { old?.remove();return; }
    if(old?.dataset.rev===String(s.wordRev)) return;
    const box=document.createElement('ol');box.id='privateWords';box.className='suggest-box';box.dataset.rev=s.wordRev;
    box.textContent=`Private review · ${s.wordCount} prompts`;
    s.words.forEach((original,index)=>{
      const row=document.createElement('li'),input=document.createElement('input');row.className='word-line';input.defaultValue=original;input.maxLength=48;input.autocapitalize='off';input.setAttribute('aria-label',`Prompt ${index+1}`);row.append(input);
      for(const remove of [false,true]) {
        const button=document.createElement('button');button.textContent=remove?'Remove':'Save';
        button.onclick=()=>{if(!remove||confirm('Remove this prompt?'))partyPost('suggest',{index,original,text:input.value,remove}).catch(e=>toast(e.message));};row.append(button);
      }
      box.append(row);
    });
    if(old)old.replaceWith(box);else document.getElementById('suggestForm')?.after(box);
  }
  const leadDialog = document.getElementById('leadConfirm');
  let leadBusy = false, confirmingVersion;
  async function sendLead(action, payload) {
    if (leadBusy || !state.you.lobbyLead) return;
    leadBusy = true;
    document.getElementById('leadPanel').disabled = true;
    try { await partyPost(action, payload); }
    catch (error) { toast(error.message); await syncState(); }
    finally { leadBusy = false; if (state) updateLead(state); }
  }
  document.getElementById('leadCancel').onclick = () => leadDialog.close();
  document.getElementById('leadGo').onclick = () => {
    if (!leadDialog.open) return;
    leadDialog.close();
    sendLead('start', {confirmed:true, expectedVersion:confirmingVersion});
  };
  function updateLead(s) {
    if (leadDialog.open && (!s.you.lobbyLead || s.version !== confirmingVersion)) {
      leadDialog.close();
      if (s.you.lobbyLead) toast('Lobby changed. Check the settings and start again.');
    }
    let panel = document.getElementById('leadPanel');
    if (!s.you.lobbyLead) { panel?.remove(); return; }
    if (!panel) {
      panel = document.getElementById('leadTemplate').content.firstElementChild.cloneNode(true);
      document.querySelector('.profileActions').after(panel);
      panel.onchange = ({target}) => {
        const key = target.name;
        const value = target.type === 'checkbox' ? target.checked : key === 'rounds' ? Number(target.value) : target.value;
        if (key === 'moderator' && !value && state.wordCount && !confirm('Reveal the list on the shared screen?')) {
          target.value = state.moderator; return;
        }
        if (key === 'enabled' || key === 'moderator') sendLead('library', {[key]:value});
        else sendLead('settings', {settings:{[key]:value,...(key==='pace'?{timers:null}:{})}});
      };
    }
    panel.disabled = leadBusy;
    const fields = panel.elements, settings = s.settings;
    for (const key of ['mode','rounds','pace']) fields.namedItem(key).value = settings[key];
    for (const key of ['clean','lastChance']) fields.namedItem(key).checked = settings[key];
    fields.namedItem('enabled').checked = s.collect;
    const picker = fields.namedItem('moderator');
    picker.replaceChildren(new Option('Shared screen',''), ...s.players.map(p => new Option(p.name,p.id)));
    if (s.moderator === 'unassigned') picker.add(new Option('Private · choose reviewer','unassigned'));
    picker.value = s.moderator;
    const count = s.players.length, start = document.getElementById('leadStart');
    const needed = count * (settings.rounds + Number(settings.lastChance));
    const missing = settings.mode === 'inside' && (!s.collect || s.wordCount < needed);
    start.disabled = count < 2 || missing;
    document.getElementById('leadStatus').textContent = count < 2 ? 'Waiting for one more player.' : missing ? `Inside Jokes needs collection on and ${needed} prompts (${s.wordCount} added).` : `${count} players · ${s.collect ? s.wordCount + ' custom prompts' : 'Built-in prompts'}`;
    start.onclick = () => {
      confirmingVersion = s.version;
      const mode = fields.namedItem('mode').selectedOptions[0].text;
      const rounds = settings.mode === 'telephone' ? Math.max(2,settings.rounds) : settings.rounds;
      const plan = settings.mode === 'endless' ? 'Endless rounds' : `${rounds} round${rounds===1?'':'s'}${settings.lastChance && settings.mode !== 'telephone' ? ' + Last Chance' : ''}`;
      document.getElementById('leadSummary').textContent = `${mode} · ${count} players · ${plan}`;
      leadDialog.showModal();
    };
  }
  function renderLobby(s) {
    const me = s.you;
    return `<section class="pview pview--lobby">
      <p class="p-kicker">You’re in · room ${esc(s.code)}</p>
      <h1>You’re <span class="mark">ready.</span></h1>
      <div class="profileActions">
        ${me.spectator?'':'<button class="btn btn--yellow" id="chooseEmoji">Choose emoji</button><button class="btn btn--yellow" id="makeAvatar">Draw your avatar</button>'}
        <button class="btn" id="changeName">Change name</button><button class="btn" id="leaveRoom">Disconnect</button>
      </div>
      ${s.collect && !me.spectator ? `<form id="suggestForm" class="suggest-box">
        <label for="suggestWord">Add a secret prompt · <span data-bind="wordCount">${s.wordCount}</span> in the mix</label>
        <div class="word-line"><input id="suggestWord" autocapitalize="off" maxlength="48" placeholder="a moonwalking snail" required><button>Add</button></div>
        <small role="status">The host can edit and save your ideas for future games.</small>
      </form>` : ''}
      <div class="me-card">
        <span class="me-avatar" style="--pcolor:${esc(me.color)}">${esc(me.avatar)}</span>
        <div class="me-text">
          <span class="me-label">${me.spectator ? 'In the audience' : 'Playing as'}</span>
          <strong>${esc(me.name)}</strong>
          <small>${me.spectator ? 'Watching this one' : 'Ready to draw'}</small>
        </div>
      </div>
      <p class="p-lede">Keep this tab open. Your secret prompt appears here when the game starts.</p>
      <div class="lobby-roster-mini">
        <span class="p-kicker">At the table</span>
        <div class="roster-chips" id="lobbyChips">${rosterChipsHtml(s)}</div>
      </div>
      <div class="lobby-tips">
        <div class="tip"><span class="tip__num">1</span><p><strong>Draw.</strong> Keep your prompt secret. No words or numbers.</p></div>
        <div class="tip"><span class="tip__num">2</span><p><strong>Bluff.</strong> Give another drawing a fake title.</p></div>
        <div class="tip"><span class="tip__num">3</span><p><strong>Vote.</strong> Pick the real title. Sit out on your own art.</p></div>
      </div>
      <p class="p-hand">look up at the big screen ↑</p>
    </section>`;
  }

  // -------------------------------------------------------------------------
  // Drawing editor
  // -------------------------------------------------------------------------

  function draftStorageKey() {
    return `drawsome.draft.${identity.room}.${identity.playerId}`;
  }

  function draftKeyFor(s, prompt) {
    return `${s.gameEpoch ? s.gameEpoch + '/' : ''}${s.roundOrdinal}:${s.isLastChance ? 1 : 0}:${prompt || ''}`;
  }

  function savedDraftFor(s, prompt) {
    if (!identity) return null;
    const d = window.DS.store.get(draftStorageKey(), null);
    if (!d || d.key !== draftKeyFor(s, prompt)) return null;
    return d;
  }


  function sanitizeStrokes(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const st of raw.slice(0, 6000)) {
      if (!st || typeof st !== 'object') continue;
      if (!ALLOWED_COLORS.has(st.color) || !ALLOWED_SIZES.has(st.size) || !Array.isArray(st.points)) continue;
      const points = [];
      for (const p of st.points.slice(0, 4000)) {
        if (p && Number.isFinite(p.x) && Number.isFinite(p.y) && p.x >= 0 && p.x <= CANVAS_W && p.y >= 0 && p.y <= CANVAS_H) {
          points.push({ x: p.x, y: p.y });
        }
      }
      if (points.length) out.push({ color: st.color, size: st.size, points });
    }
    return out;
  }

  function pointFromEvent(canvas, event) {
    const rect = canvas.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / Math.max(1, rect.width)) * CANVAS_W;
    const y = ((event.clientY - rect.top) / Math.max(1, rect.height)) * CANVAS_H;
    return {
      x: Math.max(0, Math.min(CANVAS_W, Math.round(x * 10) / 10)),
      y: Math.max(0, Math.min(CANVAS_H, Math.round(y * 10) / 10)),
    };
  }

  function redrawCanvas(ed) {
    const ctx = ed.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if(ed.blind) return;
    for (const stroke of ed.strokes) {
      ctx.strokeStyle = stroke.color;
      ctx.fillStyle = stroke.color;
      ctx.lineWidth = stroke.size;
      if (stroke.points.length === 1) {
        const p = stroke.points[0];
        ctx.beginPath();
        ctx.arc(p.x, p.y, stroke.size / 2, 0, Math.PI * 2);
        ctx.fill();
        continue;
      }
      ctx.beginPath();
      ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
      for (let i = 1; i < stroke.points.length; i++) ctx.lineTo(stroke.points[i].x, stroke.points[i].y);
      ctx.stroke();
    }
  }

  function drawDot(ed, stroke, p) {
    const ctx = ed.ctx;
    ctx.fillStyle = stroke.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, stroke.size / 2, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawSegment(ed, stroke, from, to) {
    const ctx = ed.ctx;
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = stroke.size;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
  }

  function resetClearArm(ed) {
    if (ed.clearTimer) {
      clearTimeout(ed.clearTimer);
      ed.clearTimer = null;
    }
    ed.clearArmed = false;
    const btn = document.getElementById('clearBtn');
    if (btn) {
      btn.textContent = 'Clear';
      btn.classList.remove('is-armed');
    }
  }

  function armClear(ed) {
    ed.clearArmed = true;
    const btn = document.getElementById('clearBtn');
    if (btn) {
      btn.textContent = 'Tap again';
      btn.classList.add('is-armed');
    }
    if (ed.clearTimer) clearTimeout(ed.clearTimer);
    ed.clearTimer = window.setTimeout(() => {
      if (editor === ed) resetClearArm(ed);
    }, 2400);
  }

  function refreshTools(ed) {
    if (editor !== ed) return;
    playMain.querySelectorAll('[data-color]').forEach((btn) => {
      const on = !ed.erasing && Number(btn.dataset.color) === ed.colorIndex;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', String(on));
    });
    playMain.querySelectorAll('[data-size]').forEach((btn) => {
      const on = Number(btn.dataset.size) === ed.sizeIndex;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', String(on));
    });
    const eraser = document.getElementById('eraserBtn');
    if (eraser) {
      eraser.classList.toggle('is-active', ed.erasing);
      eraser.setAttribute('aria-pressed', String(ed.erasing));
    }
    const hasInk = ed.strokes.length > 0;
    const undo = document.getElementById('undoBtn');
    if (undo) undo.disabled = !hasInk;
    const redo = document.getElementById('redoBtn');
    if (redo) redo.disabled = !ed.redoStack || !ed.redoStack.length;
    const clear = document.getElementById('clearBtn');
    if (clear) {
      clear.disabled = !hasInk;
      if (!hasInk) resetClearArm(ed);
      else if (ed.clearArmed) {
        clear.textContent = 'Tap again';
        clear.classList.add('is-armed');
      } else {
        clear.textContent = 'Clear';
        clear.classList.remove('is-armed');
      }
    }
    const submit = document.getElementById('submitDrawingBtn');
    if (submit) submit.disabled = !hasInk || !!ed.submitting;
    const hint = document.getElementById('canvasHint');
    if (hint) hint.hidden = hasInk;
  }

  function createEditor(s) {
    const prompt = s.you.prompt || '';
    const canvas = document.getElementById('drawCanvas');
    if (!canvas) return null;
    const ed = {
      canvas,
      ctx: canvas.getContext('2d'),
      prompt,
      key: draftKeyFor(s, prompt),
      colorIndex: DEFAULT_COLOR_INDEX,
      sizeIndex: 1,
      erasing: false,
      strokes: [],
      redoStack: [],
      preview: null,
      drawing: false,
      pointerId: null,
      lastPoint: null,
      clearArmed: false,
      clearTimer: null,
      saveTimer: null,
      submitting: false,
    };

    const saved = savedDraftFor(s, prompt);
    if (saved) {
      ed.strokes = sanitizeStrokes(saved.strokes);
      if (typeof saved.preview === 'string' && saved.preview.startsWith('data:image/jpeg;base64,')) ed.preview = saved.preview;
    }

    ed.persist = function persist() {
      ed.revision++;
      window.DS.store.set(draftStorageKey(), {
        key: ed.key,
        prompt: ed.prompt,
        strokes: ed.strokes,
        preview: ed.preview || null,
      });
    };
    ed.redraw = function redraw() {
      redrawCanvas(ed);
    };
    ed.saveSoon = function saveSoon() {
      if (ed.saveTimer) clearTimeout(ed.saveTimer);
      ed.saveTimer = window.setTimeout(() => {
        if (editor === ed) ed.persist();
      }, 180);
    };
    ed.exportImage = function exportImage() {
      if(ed.blind) {
        const copy=document.createElement('canvas');copy.width=CANVAS_W;copy.height=CANVAS_H;
        redrawCanvas({...ed,ctx:copy.getContext('2d'),blind:false});
        return copy.toDataURL('image/jpeg',0.82);
      }
      return ed.canvas.toDataURL('image/jpeg', 0.82);
    };

    const c = canvas;
    ed.revision=0;ed.refresh=()=>refreshTools(ed);
    window.installZoom(ed);
    ed.blind=state.settings.mode==='blind';
    c.addEventListener('pointerdown', (event) => {
      if(state.settings.mode==='line' && ed.strokes.length) { toast('One stroke only. Undo to try again.'); return; }
      if(ed.blind) { clearTimeout(ed.fade);ed.redraw(); }
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      if (ed.drawing) return;
      event.preventDefault();
      Sfx.unlock();
      const p = pointFromEvent(c, event);
      ed.drawing = true;
      ed.pointerId = event.pointerId;
      ed.lastPoint = p;
      ed.redoStack.length = 0;
      resetClearArm(ed);
      const stroke = {
        color: ed.erasing ? PAPER : COLORS[ed.colorIndex].value,
        size: SIZES[ed.sizeIndex].value,
        points: [p],
      };
      ed.strokes.push(stroke);
      ed.revision++;
      try {
        c.setPointerCapture(event.pointerId);
      } catch (_) {
        /* some browsers don't support capture for touch */
      }
      drawDot(ed, stroke, p);
      refreshTools(ed);
    });

    c.addEventListener('pointermove', (event) => {
      if (!ed.drawing || event.pointerId !== ed.pointerId) return;
      event.preventDefault();
      const events = typeof event.getCoalescedEvents === 'function' ? event.getCoalescedEvents() : [event];
      const list = events.length ? events : [event];
      for (const ev of list) {
        const p = pointFromEvent(c, ev);
        const stroke = ed.strokes[ed.strokes.length - 1];
        if (!stroke) continue;
        const last = ed.lastPoint || stroke.points[stroke.points.length - 1];
        const dx = p.x - last.x;
        const dy = p.y - last.y;
        if (dx * dx + dy * dy < 1.6) continue;
        stroke.points.push(p);
        ed.revision++;
        drawSegment(ed, stroke, last, p);
        ed.lastPoint = p;
      }
    });

    const endStroke = (event) => {
      if (!ed.drawing) return;
      if (event && event.pointerId !== undefined && event.pointerId !== ed.pointerId) return;
      ed.drawing = false;
      ed.pointerId = null;
      ed.lastPoint = null;
      if(ed.blind) ed.fade=setTimeout(()=>ed.redraw(),850);
      ed.saveSoon();
      refreshTools(ed);
    };
    c.addEventListener('pointerup', endStroke);
    c.addEventListener('pointercancel', endStroke);
    c.addEventListener('lostpointercapture', () => {
      if (ed.drawing) endStroke();
    });

    ed.redraw();
    return ed;
  }

  function swatchesHtml() {
    return COLORS.map((c, i) => `<button type="button" class="swatch ${i === DEFAULT_COLOR_INDEX ? 'is-active' : ''}" data-color="${i}" style="background:${c.value}" aria-label="${esc(c.name)}" aria-pressed="${i === DEFAULT_COLOR_INDEX}" title="${esc(c.name)}"></button>`).join('');
  }

  function sizesHtml() {
    return SIZES.map((sz, i) => `<button type="button" class="size-btn ${i === 1 ? 'is-active' : ''}" data-size="${i}" aria-label="${esc(sz.label)} brush" aria-pressed="${i === 1}"><i style="width:${sz.dot}px;height:${sz.dot}px"></i></button>`).join('');
  }

  function drawWaitingText(s) {
    const waiting = Math.max(0, (s.total || 0) - (s.submittedCount || 0));
    if (s.you.spectator) {
      return waiting > 0 ? `Waiting on ${waiting} artist${waiting === 1 ? '' : 's'}.` : 'All drawings are in.';
    }
    return waiting > 0 ? `Waiting for ${waiting} more artist${waiting === 1 ? '' : 's'}…` : 'Everyone’s in. Onto the lies.';
  }

  function waitingCardHtml(s) {
    const total = s.total || 0;
    const done = s.submittedCount || 0;
    const pct = total ? Math.round((done / total) * 100) : 0;
    return `<div class="waiting-card">
      <div class="waiting-dots" aria-hidden="true"><i></i><i></i><i></i></div>
      <p data-bind="drawWaiting">${esc(drawWaitingText(s))}</p>
      <div class="meter meter--light"><i data-bind="drawProgressBar" style="width:${pct}%"></i></div>
      <small data-bind="drawCount">${done} of ${total} drawings in</small>
    </div>`;
  }

  function renderDraw(s) {
    const you = s.you;
    if (you.spectator) {
      return `<section class="pview pview--draw-done">
        <p class="p-kicker">${esc(s.roundLabel)} · audience</p>
        <h1>The artists are <span class="mark">working.</span></h1>
        <p class="p-lede">Secret prompts are out. Drawings are being made. You’re in the audience for this one.</p>
        ${waitingCardHtml(s)}
        <p class="p-hand">watch the big screen ↑</p>
      </section>`;
    }

    if (you.hasSubmitted) {
      return `<section class="pview pview--draw-done">
        <p class="p-kicker">${esc(s.roundLabel)} · ${s.submittedCount || 0} of ${s.total || 0} in</p>
        <h1>Masterpiece <span class="mark">sent.</span></h1>
        <button class="btn" id="editEntry">Edit drawing or prompt</button>
        ${waitingCardHtml(s)}
        <p class="p-hand">eyes on the big screen ↑</p>
      </section>`;
    }

    const prompt = you.prompt || '';
    const ink=you.color||PEN_COLOR;
    COLORS[0].value=mixHex(ink,'#ffffff',.58);COLORS[1].value=ink;COLORS[2].value=mixHex(ink,'#000000',.42);
    ALLOWED_COLORS.clear();ALLOWED_COLORS.add(PAPER);COLORS.forEach(c=>ALLOWED_COLORS.add(c.value));
    return `<section class="pview pview--draw">
      <div class="prompt-card">
        <span class="prompt-label">${({line:'One stroke',blind:'Fading ink',double:'Combine',speed:'Speed draw'})[s.settings.mode] || 'Draw this'}</span>
        <p class="prompt-text">${esc(prompt)}</p>
      </div>
      <div class="canvas-frame">
        <canvas id="drawCanvas" width="${CANVAS_W}" height="${CANVAS_H}" aria-label="Drawing canvas for ${esc(prompt)}"></canvas>
        <div class="canvas-hint" id="canvasHint">Draw or pinch to zoom · auto-saves</div>
        <button type="button" id="zoomToggle" aria-label="Cycle canvas zoom: 1×, 2×, 4×">1×</button>
        <button type="button" id="panToggle" hidden>Pan</button>
        ${you.canSwap?'<button type="button" id="swapPrompt">New prompt</button>':''}
      </div>
      <div class="toolbar">
        <div class="swatches" role="group" aria-label="Ink shade">${swatchesHtml()}</div>
        <div class="tool-row">
          <div class="size-group" role="group" aria-label="Brush size">${sizesHtml()}</div>
          <button type="button" class="tool-btn" id="eraserBtn" aria-pressed="false">Erase</button>
          <button type="button" class="tool-btn" id="undoBtn" disabled>Undo</button>
          <button type="button" class="tool-btn" id="redoBtn" disabled>Redo</button>
          <button type="button" class="tool-btn" id="clearBtn" disabled>Clear</button>
        </div>
      </div>
      <p class="form-error" id="drawError" role="alert" hidden></p>
      <button class="btn btn--yellow btn--big draw-submit" id="submitDrawingBtn" type="button" disabled>Lock it in <span aria-hidden="true">→</span></button>
      <p class="p-help">Pinch or tap the zoom level. At zero, your last saved drawing goes in.</p>
    </section>`;
  }

  function mountDraw(s) {
    if (!s || s.phase !== 'draw') {
      editor = null;
      return;
    }
    if (s.you.spectator || s.you.hasSubmitted) {
      editor = null;
      return;
    }
    editor = createEditor(s);
    if (editor) refreshTools(editor);
  }

  async function submitDrawing(ed) {
    const key=currentKey;
    if (!ed || editor !== ed || ed.submitting || !identity) return;
    if (!ed.strokes.length) {
      toast('Draw something first. Even a squiggle counts.');
      return;
    }
    const errEl = document.getElementById('drawError');
    if (errEl) errEl.hidden = true;
    const btn = document.getElementById('submitDrawingBtn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Locking it in…';
    }
    ed.submitting = true;
    Sfx.play('click');

    const image = ed.exportImage();
    ed.preview = image;
    ed.persist();

    try {
      await api(`/api/rooms/${encodeURIComponent(identity.room)}/draw`, {
        playerId: identity.playerId,
        token: identity.token,
        image,deadline:state.deadline,prompt:state.you.prompt,
      });
      closeEdit(key);
      ed.submitting = false;
      await syncState();
    } catch (err) {
      ed.submitting = false;
      ed.preview = null;
      ed.persist();
      if (errEl) {
        errEl.textContent = err.message;
        errEl.hidden = false;
      }
      toast(err.message, 'bad', 3800);
      Sfx.play('error');
      refreshTools(ed);
      await syncState();
    }
  }

  // -------------------------------------------------------------------------
  // Describe (write a lie)
  // -------------------------------------------------------------------------

  function drawingMarkup(s, alt) {
    const d = s.drawing || {};
    const a = d.artist || {};
    if (d.imageUrl) {
      return `<button type="button" class="mini-art inspect-art" aria-label="Enlarge drawing by ${esc(a.name)}"><img src="${esc(d.imageUrl)}" alt="${esc(alt)}" draggable="false"><span aria-hidden="true">⤢</span></button>`;
    }
    return `<div class="mini-art mini-art--empty"><span aria-hidden="true">?</span><p>No drawing.<br><strong>${esc(a.name || 'The artist')}</strong> ran out of time.</p></div>`;
  }

  function kickerRow(s, right) {
    const d = s.drawing;
    return `<div class="p-kicker-row">
      <span class="p-kicker">${esc(s.roundLabel)} · Art ${d.number}/${d.total}</span>
      <span class="artist-note">${right}</span>
    </div>`;
  }

  function byline(a) {
    return `by ${a.name || 'Unknown'}`;
  }

  // One unsent title per tab. Never reuse it across drawings, players or rooms.
  const bluffSlot = 'drawsome.unsentTitle';
  function bluffKey(s) {
    return JSON.stringify([s.code, s.you.id, s.drawing.id]);
  }
  function mountBluff(s) {
    const field = document.getElementById('lieInput');
    if(field && editing){field.value=s.you.myLie||'';field.dispatchEvent(new Event('input',{bubbles:true}));return;}
    try {
      const saved = JSON.parse(sessionStorage.getItem(bluffSlot));
      if (field && saved?.key === bluffKey(s) && typeof saved.text === 'string') {
        field.value = saved.text.slice(0, field.maxLength);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      } else sessionStorage.removeItem(bluffSlot);
    } catch { /* Private browsing may disable storage. */ }
  }

  function renderDescribe(s) {
    const you = s.you;
    const a = s.drawing.artist;
    const art = drawingMarkup(s, `Drawing by ${a.name}`);
    const kick = kickerRow(s, `<span aria-hidden="true">${esc(a.avatar)}</span> ${esc(byline(a))}`);

    if (you.canLie && !you.hasLied) {
      return `<section class="pview pview--describe">
        ${kick}
        <div class="turn-title">
          <h1><label for="lieInput">Write a <span class="mark">bluff.</span></label></h1>
          <p id="bluffHelp">Write a believable title. At zero, your last saved entry goes in.</p>
        </div>
        ${art}
        <form id="lieForm" class="lie-form" novalidate>
          <input class="text-input lie-input" id="lieInput" name="lie" type="text" maxlength="64" placeholder="your fake title" aria-describedby="bluffHelp lieCount lieError" autocomplete="off" autocapitalize="off" enterkeyhint="done">
          <div class="lie-row">
            <span class="char-count" id="lieCount">0 / 64</span>
            <button class="btn btn--yellow btn--big lie-submit" id="lieSubmit" type="submit" disabled>Send bluff <span aria-hidden="true">→</span></button>
          </div>
          <p class="form-error" id="lieError" role="alert" hidden></p>
        </form>
        ${progressBlock('lie', s.lieCount, s.lieTotal, 'bluffs in')}
      </section>`;
    }

    if (you.canLie && you.hasLied) {
      return `<section class="pview pview--describe">
        ${kick}
        ${art}
        <div class="submitted-note">
          <span class="submitted-note__stamp">${s.settings.mode==='telephone'?'Caption sent':'Bluff sent'}</span>
          <button class="btn" id="editEntry">Edit ${s.settings.mode==='telephone'?'caption':'bluff'}</button>
          <p>The turn ends when everyone’s in or time runs out.</p>
          ${progressBlock('lie', s.lieCount, s.lieTotal, 'lies in')}
        </div>
      </section>`;
    }

    if (you.isArtist) {
      return `<section class="pview pview--describe">
        ${kick}
        <h1>This one’s <span class="mark">yours.</span></h1>
        ${art}
        <div class="watch-note">
          <span class="watch-badge">your drawing</span>
          <h2>Sit tight, artist.</h2>
          <p>Everyone else is inventing stories about your work. You don’t write a lie for this one.</p>
          ${progressBlock('lie', s.lieCount, s.lieTotal, 'lies in')}
        </div>
      </section>`;
    }

    return `<section class="pview pview--describe">
      ${kickerRow(s, 'audience')}
      ${art}
      <div class="watch-note">
        <span class="watch-badge">audience</span>
        <h2>Watch the lies roll in.</h2>
        <p>You’re in the audience for this round.</p>
        ${progressBlock('lie', s.lieCount, s.lieTotal, 'lies in')}
      </div>
    </section>`;
  }

  function showInlineError(el, text) {
    if (!el) {
      toast(text, 'bad');
      return;
    }
    el.textContent = text;
    el.hidden = false;
  }

  async function submitLie() {
    const key=currentKey;
    if (!identity) return;
    const input = document.getElementById('lieInput');
    const errEl = document.getElementById('lieError');
    const btn = document.getElementById('lieSubmit');
    if (!input || !btn || btn.disabled) return;
    const text = (input.value || '').trim();
    if (!text) {
      showInlineError(errEl, 'Write a lie first. Anything ridiculous will do.');
      input.focus();
      Sfx.play('error');
      return;
    }
    if (Array.from(text).length > 64) {
      showInlineError(errEl, 'Keep your lie under 64 characters.');
      input.focus();
      Sfx.play('error');
      return;
    }
    const oldLabel = btn.innerHTML;
    input.readOnly = true;
    btn.disabled = true;
    btn.textContent = 'Sending it…';
    if (errEl) errEl.hidden = true;
    Sfx.play('click');
    try {
      await api(`/api/rooms/${encodeURIComponent(identity.room)}/lie`, {
        playerId: identity.playerId,
        token: identity.token,
        text,deadline:state.deadline,drawingId:state.drawing.id,
      });
      closeEdit(key);
      await syncState();
    } catch (err) {
      btn.disabled = false;
      btn.innerHTML = oldLabel;
      input.readOnly = false;
      showInlineError(errEl, err.message);
      Sfx.play('error');
      input.focus();
      await syncState();
    }
  }

  // -------------------------------------------------------------------------
  // Choose (vote for the truth)
  // -------------------------------------------------------------------------

  function fanBar(s){
    if(!s.fanChoices)return '';
    return `<div class="earlyFan"><strong>♥ Fan Favorite</strong><p>Pick the art or a letter from the TV. House decoys can’t earn hearts.</p>
      ${s.drawing.imageUrl?'<button class="btn" data-heart="drawing" data-label="Drawing">Drawing</button>':''}
      ${s.fanChoices.map((id,i)=>id?`<button class="btn" data-heart="${esc(id)}" data-label="${LETTERS[i]}" aria-label="Fan Favorite ${LETTERS[i]}">${LETTERS[i]}</button>`:'').join('')}</div>`;
  }
  function renderChoose(s) {
    const you = s.you;
    if(you.hasVoted)return `<section class="pview pview--choose"><h1>Vote sent.</h1><button class="btn" id="editEntry">Change vote</button>${fanBar(s)}${progressBlock('vote',s.voteCount,s.voteTotal,'votes in')}</section>`;
    const a = s.drawing.artist;
    const interactive = !!(you.canVote && !you.hasVoted);
    const cards = s.answers.map((ans, i) => {
      const classes = 'vote-card';
      const inner = `<span class="vote-card__key">${LETTERS[i]}</span><p>${esc(ans.isOwn?'private entry':ans.text)}</p>`;
      if (you.canVote) {
        const disabled = !interactive || ans.isOwn;
        return `<button type="button" class="${classes}" data-vote="${esc(ans.id)}" ${disabled ? 'disabled' : ''}>${inner}</button>`;
      }
      return `<div class="${classes}">${inner}</div>`;
    }).join('');

    let note;
    if (you.hasVoted) note = 'Waiting for the other votes.';
    else if (you.isArtist) note = 'Your drawing. You don’t get a vote on this one.';
    else if (you.spectator) note = 'Audience members watch this round.';
    else note = 'Tap the answer you think is real.';

    const lockHint = interactive
      ? '<p class="vote-hint">Pick the real title. You can change it until voting closes.</p>'
      : '';
    const noteHtml = interactive ? '' : `<p class="vote-note">${esc(note)}</p>`;

    return `<section class="pview pview--choose">
      ${kickerRow(s, `<span aria-hidden="true">${esc(a.avatar)}</span> ${esc(byline(a))}`)}
      <div class="vote-lead">
        <div class="turn-title" role="status">
          <h1>${interactive ? 'Spot the <span class="mark">truth.</span>' : you.hasVoted ? 'Vote locked in.' : 'The room is voting.'}</h1>
          ${lockHint}${noteHtml}
        </div>
        ${drawingMarkup(s, `Drawing by ${a.name}`)}
      </div>
      <div class="vote-cards ${you.canVote ? '' : 'is-readonly'}" role="group" aria-label="Answer choices">${cards}</div>
      ${progressBlock('vote', s.voteCount, s.voteTotal, 'picks locked in')}
    </section>`;
  }

  async function submitVote(answerId, btn) {
    if (!identity || !state || state.phase !== 'choose' || !state.you.canVote || (state.you.hasVoted&&!editing)) return;
    const key=currentKey;
    const answer = (state.answers || []).find((a) => a.id === answerId);
    if (!answer || answer.isOwn) return;

    const cards = [...playMain.querySelectorAll('.vote-card[data-vote]')];
    cards.forEach((card) => {
      card.disabled = true;
    });
    Sfx.play('click');

    try {
      await api(`/api/rooms/${encodeURIComponent(identity.room)}/vote`, {
        playerId: identity.playerId,
        token: identity.token,
        answerId,deadline:state.deadline,drawingId:state.drawing.id,
      });
      closeEdit(key);
      await syncState();
    } catch (err) {
      toast(err.message, 'bad', 3600);
      Sfx.play('error');
      await syncState();
      if (state && state.phase === 'choose' && currentKey===key) {
        currentKey = viewKey(state);
        renderView(state);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Reveal
  // -------------------------------------------------------------------------

  function renderReveal(s) {
    const you = s.you;
    const award = you.award;
    const points = award ? award.points : 0;
    const mult = s.multiplier || 1;
    const d = s.drawing;
    const a = d.artist;

    const truth = s.answers.find(ans => ans.isReal);
    const pick = s.answers.find(ans => ans.voters.some(v => v.id === you.id));
    const result = you.spectator ? `Drawn by ${a.name}` : you.isArtist
      ? `${s.correctCount} of ${s.voterCount} votes found your prompt.`
      : !pick ? 'No vote recorded.' : pick.isReal ? 'You picked the real title!' : pick.author ? `You picked ${pick.author.name}’s bluff.` : 'You picked the house decoy.';

    const rows = s.answers.map((ans, i) => {
      const author = ans.author || { name: 'Someone', avatar: '?', color: '#FFC53D' };
      const own = !ans.isReal && ans.author && ans.author.id === you.id;
      const tag = ans.isReal
        ? '<span class="reveal-answer__tag tag--real">the real one</span>'
        : own
          ? '<span class="reveal-answer__tag tag--yours">your lie</span>'
          : '';
      const meta = ans.isReal
        ? `Real answer · drawn by <strong>${esc(author.name)}</strong>`
        : ans.author ? `Lie by <strong>${esc(author.name)}</strong>` : 'Drawsome decoy';
      const voters = ans.voters.length
        ? '<span class="picked-by">Picked by</span>' + ans.voters.map((v) => `<span class="voter-pill"><span class="mini-avatar mini-avatar--xs" style="--pcolor:${esc(v.color)}">${esc(v.avatar)}</span>${esc(v.name)}</span>`).join('')
        : `<span class="reveal-answer__none">${ans.isReal ? 'Nobody found it.' : 'Nobody bit.'}</span>`;
      const gain = !ans.isReal && ans.author && ans.voters.length
        ? `<span class="reveal-answer__gain">+${fmt(500 * mult * ans.voters.length)} to ${esc(author.name)}</span>`
        : '';
      return `<div class="reveal-answer ${ans.isReal ? 'is-real' : ''}">
        <div class="reveal-answer__row">
          <span class="reveal-answer__key">${LETTERS[i]}</span>
          <p class="reveal-answer__text">${esc(ans.text)}</p>
          ${tag}
        </div>
        <div class="reveal-answer__meta">${meta}</div>
        ${eligibleHeart(s, ans) ? `<button class="heart" type="button" data-heart="${esc(ans.id)}" data-author="${esc(ans.author.id)}" data-label="♡ ${ans.isReal ? 'Drawing' : 'Bluff'}" aria-label="Fan Favorite: ${esc(ans.author.name)}’s ${ans.isReal ? 'drawing' : 'bluff'}"></button>` : ''}
        <div class="reveal-answer__voters">${voters}${gain}</div>
      </div>`;
    }).join('');

    let awardBlock = '';
    if (!you.spectator) {
      const lines = award && award.lines.length
        ? award.lines.map((l) => `<div class="award-line"><span>${esc(l.text)}</span><strong>+${fmt(l.points)}</strong></div>`).join('')
        : '<p class="award-empty">No points on this one. The plot thickens.</p>';
      awardBlock = `<div class="award-card">
        <div class="award-card__top">
          <div><span class="p-kicker">Your haul</span><span class="award-total">+${fmt(points)}</span></div>
          <span class="award-total-score">${fmt(you.score)} pts total</span>
        </div>
        <div class="award-lines">${lines}</div>
      </div>`;
    }

    return `<section class="pview pview--reveal">
      <p class="p-kicker">Drawing ${d.number} of ${d.total} · ${s.isLastDrawing ? 'Standings at zero' : s.deadline ? 'Next drawing at zero' : 'Host advances next'}</p>
      <div class="reveal-lead">
        ${drawingMarkup(s, `Drawing by ${a.name}`)}
        <div class="truth-copy"><p class="p-kicker">The real title</p><h1>${esc(truth.text)}</h1><p>${esc(result)}</p></div>
      </div>
      ${s.answers.some(ans => eligibleHeart(s, ans)) ? '<p class="fan-tip">♥ Fan Favorite · Pick one funny or clever entry below. Hearts don’t change scores.</p>' : ''}
      <div class="reaction-bar">${['😂','🤯','👏','❤️'].map(x=>`<button data-react="${x}">${x}</button>`).join('')}<span id="reactionCount"></span></div>
      ${fanBar(s)}
      ${s.team ? `<p>Team progress: ${fmt(s.team.points)} / ${fmt(s.team.goal)}</p>` : awardBlock}
      <div class="reveal-answers">${rows}</div>
    </section>`;
  }

  // -------------------------------------------------------------------------
  // Standings and finale
  // -------------------------------------------------------------------------

  function boardRowsHtml(s, withDelta) {
    return s.leaderboard.map((p) => `<li class="p-board__row ${p.rank === 1 ? 'is-leader' : ''} ${p.id === s.you.id ? 'is-me' : ''}">
      <span class="p-board__rank">${p.tied ? `T${p.rank}` : p.rank}</span>
      <span class="mini-avatar board-avatar" style="--pcolor:${esc(p.color)}">${esc(p.avatar)}</span>
      <span class="p-board__name">${esc(p.name)}${p.id === s.you.id ? '<span class="p-board__you">you</span>' : ''}</span>
      <span class="p-board__nums"><strong class="p-board__score">${fmt(p.score)}</strong>${withDelta ? `<span class="p-board__delta">${p.roundPoints > 0 ? '+' : ''}${fmt(p.roundPoints)} this round</span>` : ''}</span>
    </li>`).join('');
  }

  function nextMetaPlayer(s) {
    if (s.nextStep === 'next-round') {
      const n = s.roundOrdinal + 1;
      return {
        title: `Round ${n}`,
        copy: 'Fresh prompts, same friends, more lies. The host starts it from the big screen.',
      };
    }
    if (s.nextStep === 'last-chance') {
      return {
        title: 'Last Chance',
        copy: 'Every point is doubled. One final drawing each. No mercy.',
      };
    }
    return {
      title: 'Final scores',
      copy: 'The crown is polished and waiting. One more reveal.',
    };
  }

  function renderScores(s) {
    const you = s.you;
    const meta = nextMetaPlayer(s);
    const pts = you.roundPoints || 0;
    let heading;
    if (you.spectator) heading = `That round is <span class="mark">in the books.</span>`;
    else if (pts > 0) heading = `You bagged <span class="mark">+${fmt(pts)}</span>`;
    else heading = `A quiet <span class="mark">round.</span>`;

    return `<section class="pview pview--scores">
      <p class="p-kicker">After ${esc(s.roundLabel)}</p>
      <h1>${heading}</h1>
      <p class="p-lede">${you.spectator ? 'The players are getting their affairs in order.' : 'Here’s where everyone stands before the next round of nonsense.'}</p>
      <ol class="p-board">${boardRowsHtml(s, true)}</ol>
      <div class="next-up">
        <span class="p-kicker">Up next at zero</span>
        <strong>${esc(meta.title)}</strong>
        <p>${esc(meta.copy)}</p>
      </div>
      <p class="p-hand">eyes on the big screen ↑</p>
    </section>`;
  }

  function renderFinal(s) {
    const you = s.you;
    const winners = (s.leaderboard || []).filter((p) => (s.winners || []).includes(p.id));
    const top = s.leaderboard.length ? s.leaderboard[0].score : 0;
    const youWin = !you.spectator && (s.winners || []).includes(you.id);
    const winnerNames = winners.length ? winners.map((w) => w.name).join(' & ') : 'Nobody';

    let heading;
    if (you.spectator) heading = `The crowd <span class="mark">goes wild.</span>`;
    else if (youWin) heading = winners.length > 1 ? `You share the <span class="mark">crown.</span>` : `You took the <span class="mark">crown.</span>`;
    else if (winners.length > 1) heading = `${esc(winnerNames)} share the <span class="mark">crown.</span>`;
    else heading = `${esc(winnerNames)} takes the <span class="mark">crown.</span>`;

    const lede = you.spectator
      ? 'You watched from the audience. The real prize was the lies we told along the way.'
      : youWin
        ? 'You are legally required to gloat modestly.'
        : 'Rematch? The host can run it back from the lobby.';

    const avatars = winners.slice(0, 3).map((w) => `<span class="champion-avatar" style="--pcolor:${esc(w.color)}">${esc(w.avatar)}</span>`).join('') || '<span class="champion-avatar" style="--pcolor:#FFC53D">?</span>';
    const avatarClass = winners.length > 1 ? 'champion-avatars champion-avatars--multi' : 'champion-avatars';

    return `<section class="pview pview--final">
      <p class="p-kicker">That’s a wrap</p>
      <h1>${heading}</h1>
      <div class="champion-card ${youWin ? 'is-you' : ''}">
        <span class="${avatarClass}">${avatars}</span>
        <div class="champion-text">
          <span class="p-kicker">${winners.length > 1 ? 'split crown' : 'top score'}</span>
          <strong>${esc(winnerNames)}</strong>
          <span class="champion-score">${fmt(top)} pts${winners.length > 1 ? ' each' : ''}</span>
        </div>
      </div>
      ${window.DS.fanAward(s)}
      <button id="showGallery" class="btn btn--yellow">Gallery & awards</button>
      <ol class="p-board p-board--final">${boardRowsHtml(s, false)}</ol>
      <p class="p-lede">${esc(lede)}</p>
      <p class="p-hand">waiting for the host to restart…</p>
    </section>`;
  }

  // -------------------------------------------------------------------------
  // Rendering plumbing
  // -------------------------------------------------------------------------

  function renderView(s) {
    if(editing===currentKey && editing)s={...s,you:{...s.you,hasLied:false,hasSubmitted:false,hasVoted:false}};
    editor = null;
    playMain.setAttribute('aria-busy', 'false');
    phoneApp.dataset.view = s.phase;

    let html;
    switch (s.phase) {
      case 'lobby': html = renderLobby(s); break;
      case 'draw': html = renderDraw(s); break;
      case 'describe': html = renderDescribe(s); break;
      case 'choose': html = renderChoose(s); break;
      case 'reveal': html = renderReveal(s); break;
      case 'scores': html = renderScores(s); break;
      case 'final': html = renderFinal(s); break;
      default: html = loadingHtml('Finding your seat…');
    }

    // All room, player and prompt text in these templates passes through esc() first.
    if((s.team || s.settings.mode==='telephone') && ['scores','final'].includes(s.phase)) html=window.teamScene(s,false);
    playMain.innerHTML = html;
    if(editing){const hide=document.createElement('button');hide.className='btn';hide.id='hideEntry';hide.textContent='Hide · keep previous submission';playMain.append(hide);}
    window.scrollTo(0, 0);

    mountBluff(s);
    if (s.phase === 'reveal'||s.phase==='choose') updateHearts(s);
    if (s.phase === 'draw') mountDraw(s);

    if (s.phase === 'final' && !s.you.spectator && (s.winners || []).includes(s.you.id)) {
      confetti(confettiLayer, 60);
    }
  }

  function patchView(s) {
    if (s.phase === 'reveal'||s.phase==='choose') updateHearts(s);
    if (s.phase === 'lobby') {
      setText('wordCount', s.wordCount);
      document.querySelector('.me-text strong').textContent = s.you.name;
      document.querySelector('.me-avatar').textContent = s.you.avatar;
      for (const button of document.querySelectorAll('[data-emoji]')) button.disabled = s.takenEmoji?.includes(button.dataset.emoji);
      const chips = document.getElementById('lobbyChips');
      if (chips) {
        // rosterChipsHtml escapes every player field.
        chips.innerHTML = rosterChipsHtml(s);
      }
      return;
    }
    if (s.phase === 'draw') {
      const total = s.total || 0;
      const done = s.submittedCount || 0;
      setText('drawWaiting', drawWaitingText(s));
      setText('drawCount', `${done} of ${total} drawings in`);
      setBar('drawProgressBar', total ? (done / total) * 100 : 0);
      return;
    }
    if (s.phase === 'describe') {
      setText('lieCount', s.lieCount);
      setText('lieTotal', s.lieTotal);
      setBar('lieBar', s.lieTotal ? (s.lieCount / s.lieTotal) * 100 : 0);
      return;
    }
    if (s.phase === 'choose') {
      setText('voteCount', s.voteCount);
      setText('voteTotal', s.voteTotal);
      setBar('voteBar', s.voteTotal ? (s.voteCount / s.voteTotal) * 100 : 0);
    }
  }

  // -------------------------------------------------------------------------
  // Event delegation
  // -------------------------------------------------------------------------

  playMain.addEventListener('input', (event) => {
    const t = event.target;
    if (!t) return;
    if (t.id === 'joinCode') {
      const cleaned = (t.value || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
      if (t.value !== cleaned) t.value = cleaned;
      const err = document.getElementById('joinError');
      if (err) err.hidden = true;
    } else if (t.id === 'joinName') {
      const err = document.getElementById('joinError');
      if (err) err.hidden = true;
    } else if (t.id === 'lieInput') {
      const count = document.getElementById('lieCount');
      if (count) count.textContent = `${t.value.length} / ${t.maxLength}`;
      document.getElementById('lieSubmit').disabled = t.readOnly || !t.value.trim();
      try {
        if (t.value) sessionStorage.setItem(bluffSlot, JSON.stringify({ key: bluffKey(state), text: t.value }));
        else sessionStorage.removeItem(bluffSlot);
      } catch { /* The form still works without storage. */ }
      const err = document.getElementById('lieError');
      if (err) err.hidden = true;
    }
  });

  function eligibleHeart(s, ans) {
    return ans.author && ans.author.id !== s.you.id && (!ans.isReal || s.drawing.imageUrl);
  }
  function updateHearts(s) {
    for (const btn of playMain.querySelectorAll('[data-heart]')) {
      const selected = btn.dataset.author?btn.dataset.author === s.heart:btn.dataset.heart===s.fanPick;
      btn.setAttribute('aria-pressed', String(selected));
      btn.textContent = selected ? (btn.dataset.author?'♥ Your pick':'♥ '+btn.dataset.label) : btn.dataset.label;
    }
  }
  async function partyPost(action, payload) {
    await api(`/api/rooms/${encodeURIComponent(identity.room)}/${action}`, {
      playerId:identity.playerId, token:identity.token, ...payload
    });
    if(action!=='react')await syncState();
  }
  const profileEl = id => document.getElementById(id);
  for (const btn of document.querySelectorAll('.profileBox [data-dismiss]')) btn.onclick=()=>btn.closest('dialog').close();
  profileEl('renameForm').onsubmit = async event => {
    event.preventDefault();
    const save = profileEl('saveName'); save.disabled=true;
    try { await partyPost('profile',{name:profileEl('newName').value}); profileEl('renameBox').close(); }
    catch (err) {profileEl('nameError').textContent=err.message;}
    finally {save.disabled=false;}
  };
  function chooseEmoji() {
    profileEl('emojiError').textContent='';
    const grid=profileEl('emojiGrid');grid.replaceChildren();
    for (const emoji of state.emojiOptions) {
      const button=document.createElement('button');button.textContent=button.dataset.emoji=emoji;
      button.disabled=state.takenEmoji.includes(emoji);
      button.setAttribute('aria-pressed',String(state.you.avatar===emoji && !document.querySelector('.me-avatar img')));
      button.onclick=async()=>{
        if (grid.inert) return;
        grid.inert=true;
        try {await partyPost('profile',{emoji});profileEl('emojiBox').close();}
        catch(err) {profileEl('emojiError').textContent=err.message;}
        finally {grid.inert=false;}
      };
      grid.append(button);
    }
    profileEl('emojiBox').showModal();
  }
  roomPill.onclick = () => {
    if (!state) return;
    const lobby=state.phase==='lobby';
    profileEl('leaveTitle').textContent=lobby?'Leave the lobby?':'Disconnect from the game?';
    profileEl('leaveInfo').textContent=lobby?'Your seat will be freed. You can join again.'+(state.you.lobbyLead?' Lobby controls will pass to the next player.':''):'The game continues. Reconnect on this device to return to your seat and score.';
    profileEl('leaveBox').showModal();
  };
  profileEl('disconnectNow').onclick=async event=>{
    const button=event.currentTarget, seat=identity, lobby=state.phase==='lobby';
    button.disabled=true;
    try {
      if (lobby) await api(`/api/rooms/${seat.room}/profile`,{playerId:seat.playerId,token:seat.token,leave:true});
      if (window.DS.store.get('drawsome.player',null)?.playerId===seat.playerId) {
        if (lobby) window.DS.store.remove('drawsome.player');
        else window.DS.store.set('drawsome.player',{...seat,disconnected:true});
      }
      editor?.persist(); es?.close();
      location.replace('/play');
    } catch (err) {profileEl('leaveInfo').textContent=err.message;button.disabled=false;}
  };
  playMain.addEventListener('click', async event => {
    if(event.target.id==='leaveRoom') return roomPill.click();
    if(event.target.id==='chooseEmoji') return chooseEmoji();
    if(event.target.id==='changeName') {
      profileEl('newName').value=state.you.name;profileEl('nameError').textContent='';
      profileEl('renameBox').showModal();profileEl('newName').select();return;
    }
    if(event.target.id==='editEntry'){editing=currentKey;renderView(state);window.DS.faces(state);return;}
    if(event.target.id==='hideEntry'){closeEdit(currentKey);return;}
    if(event.target.id==='swapPrompt'){
      const payload={deadline:state.deadline,prompt:state.you.prompt};
      if((state.you.hasSubmitted||editor?.strokes.length)&&!confirm('Replace the prompt and discard this drawing? The clock keeps running.'))return;
      try{await partyPost('swap',payload);}catch(e){toast(e.message);}return;
    }
    const emoji=event.target.dataset.react;
    if(emoji) return partyPost('react',{emoji,drawingId:state.drawing.id}).catch(e=>toast(e.message));
    if(event.target.id==='makeAvatar') {
      // Static dialog template only; no player input is interpolated.
      const dialog=document.createElement('dialog');dialog.id='faceDialog';
      dialog.innerHTML='<h2>Draw yourself</h2><canvas width="128" height="128" id="faceCanvas"></canvas><button class="btn">Clear</button> <button class="btn btn--yellow" id="saveFace" disabled>Save</button> <button class="btn">Cancel</button>';
      document.body.append(dialog);dialog.onclose=()=>dialog.remove();dialog.showModal();
      const canvas=dialog.querySelector('canvas'),ctx=canvas.getContext('2d'),[clear,save,cancel]=dialog.querySelectorAll('button');
      ctx.lineWidth=5;ctx.lineCap='round';ctx.strokeStyle=state.you.color;
      const draw=e=>{ctx.lineTo(e.offsetX*128/canvas.clientWidth,e.offsetY*128/canvas.clientHeight);ctx.stroke();save.disabled=false;};
      canvas.onpointerdown=e=>{canvas.setPointerCapture(e.pointerId);ctx.beginPath();ctx.moveTo(e.offsetX*128/canvas.clientWidth+.01,e.offsetY*128/canvas.clientHeight);draw(e);};
      canvas.onpointermove=e=>{if(canvas.hasPointerCapture(e.pointerId))draw(e);};
      clear.onclick=()=>{ctx.clearRect(0,0,128,128);save.disabled=true;};cancel.onclick=()=>dialog.close();
      save.onclick=async()=>{try{await partyPost('face',{png:canvas.toDataURL()});dialog.close();}catch(e){toast(e.message);}};
      return;
    }
    const btn = event.target.closest('[data-heart]');
    if (!btn || !['choose','reveal'].includes(state.phase) || btn.disabled) return;
    const group = [...playMain.querySelectorAll('[data-heart]')];
    group.forEach(b => b.disabled = true);
    try { await partyPost('heart', {drawingId:state.drawing.id, answerId:btn.dataset.heart}); }
    catch (err) { toast(err.message, 'bad'); }
    finally { group.forEach(b => b.disabled = false); }
  });
  playMain.addEventListener('submit', async event => {
    const form = event.target;
    if (form.id !== 'suggestForm') return;
    event.preventDefault();
    const field = form.querySelector('input'), btn = form.querySelector('button'), note = form.querySelector('small');
    if (btn.disabled) return;
    const text = field.value;
    btn.disabled = true;
    try {
      await partyPost('suggest', {text});
      if (field.value === text) field.value = '';
      note.textContent = 'Added! Send another or wait for the host.';
    } catch (err) { note.textContent = err.message; }
    finally { btn.disabled = false; }
  });

  playMain.addEventListener('submit', (event) => {
    if (event.target && event.target.id === 'joinForm') {
      event.preventDefault();
      submitJoin();
    } else if (event.target && event.target.id === 'lieForm') {
      event.preventDefault();
      submitLie();
    }
  });

  playMain.addEventListener('click', (event) => {
    const btn = event.target.closest('button');
    if (!btn || btn.disabled) return;

    if (btn.dataset.vote) {
      submitVote(btn.dataset.vote, btn);
      return;
    }
    if (btn.id === 'submitDrawingBtn') {
      if (editor) submitDrawing(editor);
      return;
    }
    if (!editor) return;

    if (btn.dataset.color !== undefined) {
      editor.erasing = false;
      editor.colorIndex = Number(btn.dataset.color);
      refreshTools(editor);
      Sfx.play('click');
      return;
    }
    if (btn.dataset.size !== undefined) {
      editor.sizeIndex = Number(btn.dataset.size);
      refreshTools(editor);
      Sfx.play('click');
      return;
    }
    if (btn.id === 'eraserBtn') {
      editor.erasing = !editor.erasing;
      refreshTools(editor);
      Sfx.play('click');
      return;
    }
    if (btn.id === 'undoBtn') {
      if (!editor.strokes.length) return;
      editor.redoStack.push(editor.strokes.pop());
      if (!editor.strokes.length) editor.preview = null;
      resetClearArm(editor);
      redrawCanvas(editor);
      editor.persist();
      refreshTools(editor);
      Sfx.play('click');
      return;
    }
    if (btn.id === 'redoBtn') {
      if (!editor.redoStack.length) return;
      editor.strokes.push(editor.redoStack.pop());
      resetClearArm(editor);
      redrawCanvas(editor);
      editor.persist();
      refreshTools(editor);
      Sfx.play('click');
      return;
    }
    if (btn.id === 'clearBtn') {
      if (!editor.strokes.length) return;
      if (!editor.clearArmed) {
        armClear(editor);
        Sfx.play('click');
        return;
      }
      resetClearArm(editor);
      editor.strokes = [];
      editor.redoStack = [];
      editor.preview = null;
      redrawCanvas(editor);
      editor.persist();
      refreshTools(editor);
      Sfx.play('click');
    }
  });

  window.addEventListener('beforeunload', () => {
    if (editor) editor.persist();
  });

  boot();
})();
