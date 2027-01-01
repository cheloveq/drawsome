(function () {
  'use strict';

  const { esc, api, makeClock, toast, confetti, Sfx } = window.DS;
  const LETTERS = 'ABCDEFGH';

  const app = document.getElementById('hostApp');
  const stage = document.getElementById('stage');
  const roundChip = document.getElementById('roundChip');
  const roomChip = document.getElementById('roomChip');
  const connBanner = document.getElementById('connBanner');
  const muteBtn = document.getElementById('muteBtn');
  const fullscreenBtn = document.getElementById('fullscreenBtn');
  const confettiLayer = document.getElementById('confetti');

  const clock = makeClock();
  let state = null;
  let creds = null;
  let es = null;
  let sceneKey = '';
  let lastTickSecond = null;
  let busy = false;

  window.DS.unlockAudioOnFirstGesture();
  syncMuteLabel();
  setInterval(tick, 200);

  // -------------------------------------------------------------------------
  // Small view helpers
  // -------------------------------------------------------------------------

  function fmt(n) {
    return Math.round(Number(n) || 0).toLocaleString('en-US');
  }

  function avatar(p, cls = 'mini-avatar') {
    if (!p) return '';
    return `<span class="${esc(cls)}" style="--pcolor:${esc(p.color || '#FFC53D')}" title="${esc(p.name || '')}">${esc(p.avatar || '?')}</span>`;
  }

  function prettyUrl(url) {
    return String(url || '').replace(/^https?:\/\//, '');
  }

  function joinUrlFor(state) {
    return `${location.origin}/play?room=${state.code}`;
  }

  function artistOf(d) {
    return (d && d.artist) || { name: 'Unknown', avatar: '?', color: '#FFC53D' };
  }

  function artboardMarkup(d, alt) {
    const a = artistOf(d);
    const inner = d.imageUrl
      ? `<img class="artboard__img" src="${esc(d.imageUrl)}" alt="${esc(alt)}" draggable="false">`
      : `<div class="artboard__empty"><span class="artboard__q" aria-hidden="true">?</span><p>No drawing.<br><strong>${esc(a.name)}</strong> ran out of time.</p></div>`;
    return `<div class="artboard-wrap">
      <div class="artboard-frame">
        <span class="tape tape--tl"></span><span class="tape tape--tr"></span>
        <div class="artboard">${inner}${d.imageUrl ? '<button type="button" class="inspect-art" aria-label="Enlarge drawing">⤢</button>' : ''}</div>
      </div>
      <div class="artist-tag">${avatar(a)}<span>drawn by <strong>${esc(a.name)}</strong></span></div>
    </div>`;
  }

  const stageClock = document.getElementById('stageClock');
  const early = document.getElementById('early');
  function pending(s) {
    if (s.phase === 'draw') return s.total - s.submittedCount;
    if (s.phase === 'describe') return s.lieTotal - s.lieCount;
    if (s.phase === 'choose') return s.voteTotal - s.voteCount;
    return 0;
  }

  function nextMeta(s) {
    if (s.nextStep === 'next-round') {
      const n = s.roundOrdinal + 1;
      return {
        title: `Round ${n}`,
        copy: 'Fresh phrases. Same questionable judgment.',
        button: `Start Round ${n}`,
        foot: 'Hydrate. Stretch. Forget everything you know about drawing.',
      };
    }
    if (s.nextStep === 'last-chance') {
      return {
        title: 'Last Chance',
        copy: 'Every point is doubled. One last drawing each. No mercy.',
        button: 'Start Last Chance',
        foot: 'Everything is worth double from here on. Yes, everything.',
      };
    }
    return {
      title: 'Final scores',
      copy: 'The crown is polished and waiting.',
      button: 'Show final scores',
      foot: 'One more reveal and the arguing can begin.',
    };
  }

  // -------------------------------------------------------------------------
  // Scene templates
  // -------------------------------------------------------------------------

  function settingsHtml(s) {
    const set = s.settings;
    const seg = (name, label, options, current) => `<div class="setting">
      <span class="mini-label">${esc(label)}</span>
      <div class="seg" role="group" aria-label="${esc(label)}">
        ${options.map((o) => {
          const on = String(current) === String(o.value);
          return `<button type="button" class="seg__btn ${on ? 'is-on' : ''}" data-action="setting" data-name="${esc(name)}" data-value="${esc(o.value)}" aria-pressed="${on}">${esc(o.label)}</button>`;
        }).join('')}
      </div>
    </div>`;

    const sw = (name, title, sub, on) => `<button type="button" class="switch ${on ? 'is-on' : ''}" role="switch" aria-checked="${on}" data-action="setting" data-name="${esc(name)}" data-toggle="true">
      <span class="switch__track"><i></i></span>
      <span class="switch__text"><strong>${esc(title)}</strong><small>${esc(sub)}</small></span>
    </button>`;

    return `<div class="settings-bar" aria-label="Game settings">
      ${seg('rounds', 'Rounds', [{ value: 1, label: '1' }, { value: 2, label: '2' }, { value: 3, label: '3' }], set.rounds)}
      ${seg('pace', 'Pace', [{ value: 'normal', label: 'Normal' }, { value: 'quick', label: 'Quick' }], set.pace)}
      ${sw('lastChance', 'Last Chance', 'double-points finale', set.lastChance)}
      ${sw('clean', 'Keep it clean', 'skip cheeky prompts', set.clean)}
    </div>`;
  }

  function renderLobby(s) {
    const players = s.players;
    const tickets = players.map((p) => `<div class="ticket" ${p.connected ? '' : 'data-away'} style="--pcolor:${esc(p.color)}">
      <span class="ticket__avatar">${esc(p.avatar)}</span>
      <span class="ticket__text"><strong>${esc(p.name)}</strong><small>${p.connected ? 'Ready' : 'Disconnected'}</small></span>
      <span class="ticket__dot" aria-hidden="true"></span>
    </div>`).join('');
    const empties = Array.from({ length: Math.max(0, 8 - players.length) }, () => `<div class="ticket ticket--empty" aria-hidden="true">
      <span class="ticket__avatar">+</span>
      <span class="ticket__text"><small>empty chair</small></span>
    </div>`).join('');
    const note = players.length === 0
      ? 'Nobody here yet. No pressure.'
      : players.length < 2
        ? 'One more player and we can start.'
        : players.length < 3
          ? 'Duo: +1,000 for guessing right, +500 for the artist.'
          : 'Everyone in? Start when you’re ready.';

    return `<section class="scene scene--lobby">
      <div class="lobby-left">
        <div class="lobby-join paper">
          <span class="tape tape--tl"></span><span class="tape tape--tr"></span>
          <div class="lobby-join__copy">
            <p class="kicker">One phone per player</p>
            <h1>Scan to <span class="hl">join.</span></h1>
            <p class="scene-lede">Point your camera at the code and pick a name.</p>
            <div class="lobby-code">
              <span class="mini-label">Or type this code</span>
              <div class="code-tiles" aria-label="Room code ${esc(s.code)}">${[...s.code].map((c) => `<span>${esc(c)}</span>`).join('')}</div>
            </div>
            <button type="button" class="lobby-url" data-action="invite" style="background:none;border:none;padding:0;cursor:pointer;overflow-wrap:anywhere" title="Copy the room link">${esc(prettyUrl(s.joinUrl || joinUrlFor(s)))} · <u>Copy link</u></button>
          </div>
          <div class="qr-wrap">
            <button type="button" class="qr-slot" id="qrSlot" data-action="poster" aria-label="Enlarge join code"></button>
            <p class="hand-note">click to enlarge</p>
          </div>
        </div>
        ${settingsHtml(s)}
        <p class="session-plan" role="status"><strong>${players.length >= 2 ? `${players.length * (s.settings.rounds + Number(s.settings.lastChance))} drawings` : '2–8 players'}</strong> · ${s.timing.draw}s draw · ${s.timing.describe}s bluff · ${s.timing.choose}s vote</p>
      </div>
      <aside class="lobby-right">
        <div class="lobby-right__head">
          <div>
            <p class="kicker">Tonight’s suspects</p>
            <h2><span>${players.length}</span> of 8 at the table</h2>
          </div>
          <button class="btn btn--yellow btn--big" type="button" data-action="start" ${s.canStart ? '' : 'disabled'}>Start the game <span aria-hidden="true">→</span></button>
        </div>
        <div class="roster" aria-live="polite">${tickets}${empties}</div>
        <p class="lobby-note hand-note">${esc(note)}</p>
      </aside>
    </section>`;
  }

  function renderDraw(s) {
    const total = s.total || 0;
    const done = s.submittedCount || 0;
    const pct = total ? Math.round((done / total) * 100) : 0;
    const cards = (s.drawProgress || []).map((p) => {
      const away = !p.connected && !p.submitted;
      const label = p.submitted ? 'Masterpiece locked in' : away ? 'Offline' : 'Drawing, probably…';
      const mark = p.submitted ? '✓' : away ? '×' : '…';
      return `<div class="artist-card ${p.submitted ? 'is-done' : ''} ${away ? 'is-away' : ''}">
        <span class="mini-avatar" style="--pcolor:${esc(p.color)}">${esc(p.avatar)}</span>
        <span class="artist-card__text"><strong>${esc(p.name)}</strong><span>${esc(label)}</span></span>
        <span class="artist-card__mark" aria-hidden="true">${mark}</span>
      </div>`;
    }).join('');

    return `<section class="scene scene--draw">
      <div class="draw-top">
        <div class="draw-timer">
          <div class="big-dial" data-dial style="--p:100">
            <div class="big-dial__inner"><span class="mini-label">Time left</span><strong data-time>--:--</strong></div>
          </div>
          <p class="hand-note draw-timer__note">pencils down at zero</p>
        </div>
        <div class="draw-copy">
          <p class="kicker">${esc(s.roundLabel)} of ${s.totalRounds} · secret drawing time</p>
          <h1>Everyone’s cooking up<br>something <span class="hl">weird.</span></h1>
          <p class="scene-lede">A ridiculous prompt is on every phone. Nobody show the screen. Nobody trust the quiet one.</p>
          <div class="draw-meter">
            <div class="draw-meter__labels"><span>Masterpieces in</span><strong>${done} / ${total}</strong></div>
            <div class="meter"><i style="width:${pct}%"></i></div>
          </div>
        </div>
      </div>
      <div class="artist-grid">${cards}</div>
      <footer class="scene-foot">
        <p class="foot-note hand-note">${done === total ? 'Every masterpiece is in.' : 'Draw the idea. No letters, no numbers, no peeking.'}</p>
        <button class="btn btn--ghost-light" type="button" data-action="advance" data-expected="draw">End drawing early <span aria-hidden="true">→</span></button>
      </footer>
    </section>`;
  }

  function writerChip(p) {
    return `<span class="wait-chip ${p.submitted ? 'is-in' : ''}">
      <span class="mini-avatar mini-avatar--xs" style="--pcolor:${esc(p.color)}">${esc(p.avatar)}</span>
      <span class="wait-chip__name">${esc(p.name)}</span>
      <span class="wait-chip__mark" aria-hidden="true">${p.submitted ? '✓' : '···'}</span>
    </span>`;
  }

  function voterChip(p) {
    return `<span class="voter-chip ${p.voted ? 'is-in' : ''}">
      <span class="mini-avatar mini-avatar--xs" style="--pcolor:${esc(p.color)}">${esc(p.avatar)}</span>
      <span class="voter-chip__name">${esc(p.name)}</span>
      <span class="voter-chip__mark" aria-hidden="true">${p.voted ? '✓' : ''}</span>
    </span>`;
  }

  function renderDescribe(s) {
    const d = s.drawing;
    const a = s.artist || artistOf(d);
    const total = s.lieTotal || 0;
    const count = s.lieCount || 0;
    const pct = total ? Math.round((count / total) * 100) : 0;
    const chips = (s.writerProgress || []).map(writerChip).join('');

    return `<section class="scene scene--drawing">
      <div class="drawing-grid">
        ${artboardMarkup(d, `Drawing by ${a.name}`)}
        <div class="side">
          <p class="kicker">Drawing ${d.number} of ${d.total}</p>
          <h1>Write a <span class="hl">bluff.</span></h1>
          <p class="scene-lede">${s.settings.mode==='telephone'?'Describe this picture. A caption passes to the next artist.':`Give ${esc(a.name)}’s drawing a fake title that sounds real.`}</p>
          <div class="count-card">
            <div class="count-card__top">
              <span class="mini-label">Titles submitted</span>
              <span class="count-big"><strong>${count}</strong><span>/ ${total}</span></span>
            </div>
            <div class="meter meter--ink"><i style="width:${pct}%"></i></div>
            <div class="wait-grid">${chips}</div>
          </div>
          <p class="hand-note side-note">Keep a straight face.</p>
        </div>
      </div>
      <footer class="scene-foot">
        <p class="foot-note">The turn ends when everyone is in.</p>
        <button class="btn btn--yellow" type="button" data-action="advance" data-expected="describe">${s.settings.mode==='telephone'?'Pass it on':'Go to voting'} <span aria-hidden="true">→</span></button>
      </footer>
    </section>`;
  }

  function renderChoose(s) {
    const d = s.drawing;
    const a = s.artist || artistOf(d);
    const many = s.answers.length > 5;
    const rows = s.answers.map((ans, i) => `<div class="answer-card ${many ? 'answer-card--dense' : ''}">
      <span class="answer-card__key">${LETTERS[i]}</span>
      <p>${esc(ans.text)}</p>
    </div>`).join('');
    const total = s.voteTotal || 0;
    const count = s.voteCount || 0;
    const chips = (s.voterProgress || []).map(voterChip).join('');

    return `<section class="scene scene--drawing">
      <div class="drawing-grid">
        ${artboardMarkup(d, `Drawing by ${a.name}`)}
        <div class="side">
          <p class="kicker">Drawing ${d.number} of ${d.total}</p>
          <h1>Spot the <span class="hl">truth.</span></h1>
          <p class="scene-lede">Vote on your phone. ${esc(a.name)} drew this one and sits out.</p>
          <div class="answers-host ${many ? 'answers-host--many' : ''}">${rows}</div>
          <div class="vote-status">
            <div class="vote-status__line"><strong>${count} of ${total}</strong><span>picks locked in</span></div>
            <div class="vote-chips">${chips}</div>
          </div>
        </div>
      </div>
      <footer class="scene-foot">
        <p class="foot-note">Pick the real prompt. Every vote for your bluff earns you points.</p>
        <button class="btn btn--yellow" type="button" data-action="advance" data-expected="choose">Reveal the answer <span aria-hidden="true">→</span></button>
      </footer>
    </section>`;
  }

  function renderReveal(s) {
    const d = s.drawing;
    const a = s.artist || artistOf(d);
    const many = s.answers.length > 5;
    const rows = s.answers.map((ans, i) => {
      const author = ans.author || { name: 'Someone', avatar: '?', color: '#FFC53D' };
      const by = ans.isReal
        ? `the real answer · drawn by <strong>${esc(author.name)}</strong>`
        : ans.author ? `lie by <strong>${esc(author.name)}</strong>` : 'Drawsome decoy';
      const voters = ans.voters.length
        ? ans.voters.map((v) => avatar(v, 'mini-avatar mini-avatar--xs')).join('')
        : `<span class="nobody">${ans.isReal ? 'nobody found it' : 'nobody bit'}</span>`;
      return `<div class="answer-result ${ans.isReal ? 'is-real' : ''} ${many ? 'answer-result--dense' : ''}">
        <div class="answer-result__main">
          <span class="answer-result__key">${LETTERS[i]}</span>
          <div class="answer-result__copy"><p>${esc(ans.text)}</p><span class="answer-result__by">${by}</span></div>
          ${ans.isReal ? '<span class="stamp">the real one</span>' : ''}
        </div>
        <div class="answer-result__voters">${voters}</div>
      </div>`;
    }).join('');

    let summary;
    if (s.correctCount === 0) {
      summary = '<strong>Nobody</strong> found the truth. Absolute chaos.';
    } else {
      summary = `<strong>${s.correctCount}</strong> of ${s.voterCount} guesser${s.voterCount === 1 ? '' : 's'} found the truth.`;
    }
    const nextLabel = s.isLastDrawing ? 'See standings now' : 'Next drawing';
    const trick=s.answers.filter(x=>!x.isReal && x.author && x.voters.length).sort((x,y)=>y.voters.length-x.voters.length)[0];
    if(trick) summary=`${esc(trick.author.name)} fooled ${trick.voters.map(v=>esc(v.name)).join(', ')}!`;
    else if(s.correctCount) summary=`${s.correctCount} guessed ${esc(a.name)}’s title.`;

    return `<section class="scene scene--drawing scene--reveal">
      <div class="drawing-grid">
        ${artboardMarkup(d, `Drawing by ${a.name}`)}
        <div class="side">
          <p class="kicker">Drawing ${d.number} of ${d.total} · the big reveal</p>
          <h1>The <span class="hl">truth.</span></h1>
          <p class="fan-tip">♥ Fan Favorite · <span id="liveReactions" aria-live="polite">${esc(s.reactions.join(' '))}</span> <button type="button" id="instant">Show all</button></p>
          <div class="reveal-list ${many ? 'reveal-list--many' : ''}">${rows}</div>
          <p class="reveal-summary">${summary}</p>
        </div>
      </div>
      <footer class="scene-foot">
        <p class="foot-note">${s.deadline ? `${s.isLastDrawing ? 'Standings' : 'Next drawing'} at zero. Pause for more time.` : '+1,000 per correct guess for both guesser and artist. +500 per player fooled.'}${s.multiplier === 2 ? ' <strong class="double-note">Last Chance: doubled.</strong>' : ''}</p>
        <button class="btn btn--yellow" type="button" data-action="advance" data-expected="reveal">${nextLabel} <span aria-hidden="true">→</span></button>
      </footer>
    </section>`;
  }

  function renderScores(s) {
    const meta = nextMeta(s);
    const rows = s.leaderboard.map((p) => `<li class="board-row ${p.rank === 1 ? 'is-leader' : ''}">
      <span class="board-rank">${p.tied ? `T${p.rank}` : p.rank}</span>
      ${avatar(p, 'mini-avatar board-avatar')}
      <span class="board-name">${esc(p.name)}</span>
      <span class="board-delta ${p.roundPoints > 0 ? 'has-points' : ''}">${p.roundPoints > 0 ? '+' : ''}${fmt(p.roundPoints)} this round</span>
      <strong class="board-score">${fmt(p.score)}</strong>
    </li>`).join('');

    return `<section class="scene scene--scores">
      <div class="scores-head">
        <div>
          <p class="kicker">After ${esc(s.roundLabel)}</p>
          <h1>Somebody’s <span class="hl">lying</span> ahead.</h1>
        </div>
        <div class="next-card">
          <span class="mini-label">Up next</span>
          <strong>${esc(meta.title)}</strong>
          <p>${esc(meta.copy)}</p>
        </div>
      </div>
      <ol class="board ${s.leaderboard.length > 6 ? 'board--many' : ''}">${rows}</ol>
      <footer class="scene-foot">
        <p class="foot-note hand-note">Auto-advance at zero · Pause for more time</p>
        <button class="btn btn--yellow btn--big" type="button" data-action="advance" data-expected="scores">${esc(meta.button)} <span aria-hidden="true">→</span></button>
      </footer>
    </section>`;
  }

  function renderFinal(s) {
    const b = s.leaderboard;
    const top = b.length ? b[0].score : 0;
    const winners = b.filter((p) => (s.winners || []).includes(p.id));
    let title;
    if (winners.length === 1) {
      title = `${avatar(winners[0], 'mini-avatar winner-avatar')}<span>${esc(winners[0].name)} takes the crown.</span>`;
    } else if (winners.length > 1) {
      title = `<span>It’s a split crown: ${winners.map((w) => esc(w.name)).join(' & ')}.</span>`;
    } else {
      title = '<span>Somehow, nobody won.</span>';
    }
    const sub = top > 0
      ? `${fmt(top)} point${winners.length > 1 ? 's each' : 's'} and a permanent spot in family legend.`
      : 'Zero points. An unforgettable disaster.';

    // Top three by score, displayed with ties sharing a place (second, then first, then third).
    const top3 = b.slice(0, 3);
    const rest = b.slice(3);
    const placeOrder = (p) => (p.rank === 2 ? 0 : p.rank === 1 ? 1 : 2);
    const podiumOrder = top3.slice().sort((a, c) => placeOrder(a) - placeOrder(c) || a.rank - c.rank);
    const podium = podiumOrder.map((p) => {
      const place = p.rank === 1 ? 'first' : p.rank === 2 ? 'second' : 'third';
      return `<div class="podium-card podium-card--${place}">
        <div class="podium-who">
          ${avatar(p, 'mini-avatar mini-avatar--lg')}
          <strong>${esc(p.name)}</strong>
          <span class="podium-score">${fmt(p.score)} pts</span>
        </div>
        <div class="podium-step"><span class="${p.tied ? 'is-tied' : ''}">${p.tied ? `T${p.rank}` : p.rank}</span></div>
      </div>`;
    }).join('');

    const restRows = rest.length ? `<ol class="board board--rest">${rest.map((p) => `<li class="board-row">
      <span class="board-rank">${p.tied ? `T${p.rank}` : p.rank}</span>
      ${avatar(p, 'mini-avatar board-avatar')}
      <span class="board-name">${esc(p.name)}</span>
      <strong class="board-score">${fmt(p.score)}</strong>
    </li>`).join('')}</ol>` : '';

    return `<section class="scene scene--final">
      <div class="final-head">
        <div>
          <p class="kicker">That’s a wrap</p>
          <h1>${title}</h1>
          <p class="scene-lede">${esc(sub)}</p>
        </div>
        ${window.DS.fanAward(s) || '<div class="final-stamp" aria-hidden="true"><span>officially<br>legendary</span></div>'}
      </div>
      <div class="podium">${podium}</div>
      ${restRows}
      <footer class="scene-foot">
        <p class="foot-note hand-note">Same crew, fresh phrases?</p>
        <button class="btn" id="showGallery">Gallery & awards</button>
        <button class="btn btn--yellow btn--big" type="button" data-action="again">Play again <span aria-hidden="true">↻</span></button>
      </footer>
    </section>`;
  }

  // -------------------------------------------------------------------------
  // Rendering plumbing
  // -------------------------------------------------------------------------

  function computeSceneKey(s) {
    if (s.phase === 'describe' || s.phase === 'choose' || s.phase === 'reveal') {
      return `${s.phase}:${s.drawing ? s.drawing.id : '-'}`;
    }
    if (s.phase === 'draw') return `draw:${s.roundOrdinal}:${s.isLastChance}`;
    if (s.phase === 'scores') return `scores:${s.roundOrdinal}:${s.nextStep}`;
    return s.phase;
  }

  function renderStage(s, entering) {
    let html;
    switch (s.phase) {
      case 'lobby': html = renderLobby(s); break;
      case 'draw': html = renderDraw(s); break;
      case 'describe': html = renderDescribe(s); break;
      case 'choose': html = renderChoose(s); break;
      case 'reveal': html = renderReveal(s); break;
      case 'scores': html = renderScores(s); break;
      case 'final': html = renderFinal(s); break;
      default: html = '<div class="host-loading"><p class="kicker">One moment</p><h1>Shuffling the pencils…</h1></div>';
    }
    // Every room/player-supplied value is escaped with esc() while the template is built.
    // The only raw HTML assembled here is our own markup plus the local QR generator's SVG.
    if((s.team || s.settings.mode==='telephone') && ['scores','final'].includes(s.phase)) html=window.teamScene(s,true);
    stage.innerHTML = html;
    if(s.settings.mode==='endless' && s.phase==='scores') {
      const finish=document.createElement('button');finish.className='btn';finish.id='finishRun';finish.textContent='Finish game';
      finish.onclick=()=>post('advance',{expectedPhase:'scores',roundIndex:s.roundOrdinal-1,finish:true});stage.querySelector('footer').prepend(finish);
    }
    stage.dataset.phase = s.phase;
    stage.setAttribute('aria-busy', 'false');
    app.dataset.phase = s.phase;

    const scene = stage.firstElementChild;
    if (scene && entering) scene.classList.add('is-entering');

    if (s.phase === 'lobby') mountQr(s);
    tick();

    if (entering && s.phase === 'final') confetti(confettiLayer, 110);
  }

  function mountQr(s) {
    const slot = document.getElementById('qrSlot');
    if (!slot) return;
    const url = s.joinUrl || joinUrlFor(s);
    const svg = window.DS.makeQrSvg(url);
    slot.innerHTML = svg || `<span class="qr-fallback">Join at<br><strong>${esc(prettyUrl(url))}</strong></span>`;
  }

  function updateChrome(s) {
    const label = s.phase === 'lobby'
      ? 'Lobby'
      : s.phase === 'final'
        ? 'Final scores'
        : s.isLastChance ? 'Last Chance · 2×' : s.settings.mode==='endless'?`Round ${s.roundOrdinal}`:`Round ${s.roundOrdinal} of ${s.totalRounds}`;
    roundChip.textContent = label;
    roundChip.dataset.phase = s.phase;
    roomChip.hidden = false;
    roomChip.textContent = `Room ${s.code}`;
    document.title = `${s.phase === 'lobby' ? 'Lobby' : s.roundLabel} · Drawsome ${s.code}`;
  }

  const mode = document.getElementById('gameMode');
  mode.onchange = async () => {
    mode.disabled=true;
    try { await post('settings',{settings:{mode:mode.value}}); } finally { mode.disabled=false; }
  };
  const recentKey='drawsome.recent';
  function historyList() {
    try { const list=JSON.parse(localStorage.getItem(recentKey)); if(Array.isArray(list)) return list; } catch {}
    return [];
  }
  function applyState(next) {
    if (!next) return;
    if(state?.code===next.code && state.version>next.version)return;
    const previous = state;
    // Monotonic totals include the last submission even when it closes the phase.
    if(previous?.code===next.code && !document.hidden && !next.pausedMs){
      let delay=0;
      for(const kind of ['ink','fake','vote']){
        const n=Math.min(8,(next.receipts?.[kind]||0)-(previous.receipts?.[kind]||0));
        for(let i=0;i<n;i++){
          setTimeout(()=>{if(!document.hidden&&!state?.pausedMs&&state?.code===next.code)Sfx.play(kind);},delay);
          delay+=115;
        }
      }
    }
    clock.sync(next);
    state = next;
    updateChrome(next);
    mode.hidden=next.phase!=='lobby'; mode.value=next.settings.mode||'classic';
    if(next.phase==='reveal') {
      const truth=next.answers.find(a=>a.isReal)?.text;
      if(truth) try {
        const words=next.settings.mode==='double'?truth.split(' + '):[truth];
        localStorage.setItem(recentKey,JSON.stringify([...historyList().filter(t=>!words.includes(t)),...words].slice(-80)));
      } catch {}
    }
    window.updateLibrary(next, payload => post('library', payload));
    window.pacing.timers(next,timers=>post('settings',{settings:{timers}}));

    const key = computeSceneKey(next);
    const entering = key !== sceneKey;
    if (entering) lastTickSecond = null;
    sceneKey = key;
    const sameReveal=!entering && next.phase==='reveal' && document.getElementById('liveReactions');
    if(sameReveal) sameReveal.textContent=next.reactions.join(' ');
    else renderStage(next, entering);
    const plan=stage.querySelector('.session-plan');
    if(plan && mode.value!=='classic') {
      if(mode.value==='speed') plan.append(' · Speed Draw');
      else if(mode.value==='endless')plan.textContent='Endless · Finish at any standings screen';
      else if(mode.value==='telephone')plan.textContent=`Telephone · ${Math.max(2,next.settings.rounds)} passes · Draw and describe, no votes`;
      else if(mode.value==='coop')plan.append(` · Team goal: ${fmt(next.team.goal)}`);
      else plan.append(' · '+({inside:'Library only',line:'Draw without lifting',blind:'Ink disappears',double:'Combine both prompts'})[mode.value]);
    }
    window.bindGallery(next);
    window.DS.faces(next);
    window.pacing.reveal(next,clock,true);
    if(next.phase==='reveal' && previous){
      const seen=sameReveal?(previous.bursts?.at(-1)?.seq||0):0;
      for(const burst of next.bursts||[])if(burst.seq>seen)window.pacing.fly(burst.emoji);
    }
    if(next.phase==='scores' && entering && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const order=next.players.map(p=>p.id);
      const before=[...next.leaderboard].sort((a,b)=>(b.score-b.roundPoints)-(a.score-a.roundPoints)||order.indexOf(a.id)-order.indexOf(b.id));
      const rows=[...stage.querySelectorAll('.board-row')];
      rows.forEach((row,i)=>{const j=before.indexOf(next.leaderboard[i]);if(j!==i && rows[j]) row.animate([{transform:`translateY(${rows[j].offsetTop-row.offsetTop}px)`},{transform:'none'}],{duration:850,easing:'ease-in-out'});});
    }
    pauseBtn.hidden = !next.deadline;
    stageClock.hidden = !next.deadline || next.phase === 'draw';
    if (entering || next.pausedMs) {
      early.close('wait');
      document.getElementById('joinPoster').close();
      window.DS.closeArt();
    }
    const left = pending(next);
    document.getElementById('earlyNote').textContent = `${left} ${left === 1 ? 'player is' : 'players are'} still playing. Unsubmitted work won’t count. The timer is still running.`;
    pauseBtn.querySelector('span').textContent = next.pausedMs ? 'Paused · Resume' : 'Pause';
    stage.inert = !!next.pausedMs;
    stage.style.opacity = next.pausedMs ? '0.5' : '';
    window.hostAudio?.update(next, entering);
    tick();

    if (previous) {
      if (next.phase === 'reveal' && previous.phase !== 'reveal') Sfx.play('reveal');
      else if (next.phase === 'final' && previous.phase !== 'final') Sfx.play('win');
      else if (next.phase === 'scores' && previous.phase !== 'scores') Sfx.play('scores');
      else if (next.phase === 'draw' && previous.phase !== 'draw') Sfx.play('start');
      else if ((next.phase === 'describe' || next.phase === 'choose') && entering) Sfx.play('whoosh');
      else if (next.phase === 'lobby' && previous.phase !== 'lobby') Sfx.play('click');
    }
  }

  function tick() {
    if (!state) return;
    const timed = typeof state.deadline === 'number' && state.deadline > 0 && state.duration > 0;
    const rem = timed ? clock.remainingMs(state) : 0;
    const pct = timed ? Math.max(0, Math.min(100, (rem / (state.duration * 1000)) * 100)) : 0;
    stageClock.classList.toggle('urgent', timed && rem <= 10000);
    document.querySelectorAll('[data-time]').forEach((el) => {
      el.textContent = timed ? clock.format(rem) : '–';
    });
    document.querySelectorAll('[data-dial]').forEach((el) => {
      el.style.setProperty('--p', pct.toFixed(1));
      el.classList.toggle('is-low', timed && rem <= 10000);
    });
    if (timed) {
      const sec = Math.max(0, Math.ceil(rem / 1000));
      window.hostAudio?.countdown(sec);
      if (!state.pausedMs && sec > 0 && sec <= 5 && sec !== lastTickSecond) {
        lastTickSecond = sec;
        Sfx.play('tick');
      }
    }
  }

  // -------------------------------------------------------------------------
  // Actions
  // -------------------------------------------------------------------------

  async function post(action, payload) {
    try {
      return await api(`/api/rooms/${encodeURIComponent(creds.code)}/${action}`, { ...payload, hostKey: creds.key });
    } catch (err) {
      toast(err.message, 'bad', 4200);
      Sfx.play('error');
      return null;
    }
  }

  async function onStageClick(event) {
    const btn = event.target.closest('[data-action]');
    if (!btn || !state || btn.disabled) return;
    Sfx.unlock();
    const action = btn.dataset.action;

    if (action === 'poster') {
      const poster = document.getElementById('joinPoster');
      poster.querySelector('div').replaceChildren(btn.firstElementChild.cloneNode(true));
      poster.querySelector('strong').textContent = state.code;
      poster.showModal();
      return;
    }
    if (action === 'invite') {
      const link = state.joinUrl || joinUrlFor(state);
      try {
        await navigator.clipboard.writeText(link);
        toast('Room link copied!');
      } catch {
        window.prompt('Copy this link for your friends:', link);
      }
      return;
    }
    if (action === 'setting') {
      const name = btn.dataset.name;
      let value;
      if (btn.dataset.toggle === 'true') value = !state.settings[name];
      else if (name === 'rounds') value = Number(btn.dataset.value);
      else value = btn.dataset.value;
      const settings = { [name]: value };
      if(name==='pace')settings.timers=null;
      Sfx.play('click');
      btn.disabled = true;
      const result = await post('settings', { settings });
      if (!result) renderStage(state, false);
      return;
    }

    if (action === 'start') {
      if (busy || !state.canStart) return;
      busy = true;
      btn.disabled = true;
      btn.textContent = 'Dealing the prompts…';
      Sfx.play('start');
      const result = await post('start', {recent:historyList()});
      busy = false;
      if (!result) {
        renderStage(state, false);
        return;
      }
      return;
    }

    if (action === 'advance') {
      if (busy || state.pausedMs) return;
      const expected = btn.dataset.expected || state.phase;
      if (pending(state) > 0) {
        const turn = sceneKey;
        early.returnValue = 'wait';
        early.showModal();
        await new Promise(resolve => early.addEventListener('close', resolve, {once:true}));
        if (early.returnValue !== 'end' || turn !== sceneKey || state.pausedMs || busy) return;
      }
      busy = true;
      Sfx.play('click');
      const oldLabel = btn.innerHTML;
      btn.disabled = true;
      btn.textContent = 'One moment…';
      const result = await post('advance', { expectedPhase: expected });
      busy = false;
      if (!result) {
        btn.disabled = false;
        btn.innerHTML = oldLabel;
      }
      return;
    }

    if (action === 'again') {
      if (busy) return;
      busy = true;
      Sfx.play('click');
      btn.disabled = true;
      btn.textContent = 'Wiping the slate…';
      const result = await post('again', {});
      busy = false;
      if (!result) {
        btn.disabled = false;
        btn.innerHTML = 'Play again <span aria-hidden="true">↻</span>';
      }
    }
  }

  function toggleFullscreen() {
    Sfx.unlock();
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else if (document.documentElement.requestFullscreen) {
      document.documentElement.requestFullscreen().catch(() => {});
    } else {
      toast('Fullscreen is not available in this browser.', '', 2400);
    }
  }

  function syncMuteLabel() {
    const muted = Sfx.muted;
    muteBtn.textContent = muted ? 'Unmute' : 'Mute';
    muteBtn.setAttribute('aria-pressed', String(muted));
  }

  function showFatal(message) {
    stage.setAttribute('aria-busy', 'false');
    stage.innerHTML = `<div class="host-fatal">
      <p class="kicker">Host screen offline</p>
      <h1>The room didn’t open.</h1>
      <p>${esc(message)}</p>
      <div class="host-fatal__actions">
        <a class="btn btn--yellow" href="/host">Try again</a>
        <a class="btn btn--ghost-light" href="/">Back to the front door</a>
      </div>
    </div>`;
  }

  // -------------------------------------------------------------------------
  // Boot and live connection
  // -------------------------------------------------------------------------

  function stateUrl(c) {
    return `/api/rooms/${encodeURIComponent(c.code)}/state?hostKey=${encodeURIComponent(c.key)}`;
  }

  function eventsUrl(c) {
    return `/api/rooms/${encodeURIComponent(c.code)}/events?hostKey=${encodeURIComponent(c.key)}`;
  }

  async function openRoom() {
    const room = await api('/api/rooms', { settings: {} });
    const fresh = { code: room.code, key: room.hostKey };
    const first = await api(stateUrl(fresh));
    return { fresh, first };
  }

  function connect(c) {
    if (es) es.close();
    es = window.DS.connectEvents(eventsUrl(c), {
      onState: (next) => {
        connBanner.hidden = true;
        applyState(next);
      },
      onStatus: (ok) => {
        connBanner.hidden = ok || !state;
      },
    });
  }

  async function boot() {
    const params = new URLSearchParams(location.search);
    const qCode = (params.get('room') || '').toUpperCase().replace(/[^A-Z]/g, '');
    const qKey = params.get('key') || '';
    const stored = params.get('new') === '1' ? null : window.DS.store.get('drawsome.host', null);

    let candidate = null;
    if (qCode && qKey) candidate = { code: qCode, key: qKey };
    else if (stored && stored.code && stored.key && (!qCode || stored.code === qCode)) candidate = stored;

    // Only refreshes of this room or an explicit Resume should reconnect silently.
    if (candidate && !qCode && params.get('resume') !== '1' && history.state?.hostRoom !== candidate.code) {
      const savedGame = document.getElementById('savedGame');
      document.getElementById('returnToRoom').textContent = `Resume room ${candidate.code}`;
      savedGame.showModal();
      await new Promise(resolve => savedGame.addEventListener('close', resolve, {once:true}));
      if (savedGame.returnValue === 'new') candidate = null;
      else if (savedGame.returnValue !== 'resume') { location.replace('/'); return; }
    }

    let initial = null;
    if (candidate) {
      try {
        initial = await api(stateUrl(candidate));
        creds = candidate;
      } catch (err) {
        if (err.status === 403 || err.status === 404) {
          creds = null;
          initial = null;
        } else {
          showFatal(err.message);
          return;
        }
      }
    }

    if (!creds) {
      try {
        const fresh = await openRoom();
        creds = fresh.fresh;
        initial = fresh.first;
      } catch (err) {
        showFatal(err.message);
        return;
      }
    }

    window.DS.store.set('drawsome.host', creds);
    history.replaceState({hostRoom:creds.code}, '', '/host');
    roomChip.hidden = false;
    roomChip.textContent = `Room ${creds.code}`;
    applyState(initial);
    connect(creds);
  }

  const menu = document.getElementById('gameControls');
  const options = document.getElementById('gameOptions');
  const confirmGame = document.getElementById('confirmGameAction');
  const heading = document.getElementById('gameHeading');
  const help = document.getElementById('gameHelp');
  let menuVersion, operation;
  const choices = {
    restartGame: ['restart', 'Return everyone to the lobby with this code, players, settings and word library. Scores, hearts and the gallery will reset.'],
    nextRound: ['next', 'Keep earned points and revealed drawings. Unfinished turns will be skipped and the next drawing timer will start.'],
    endGame: ['finish', 'Go straight to the results. Only completed reveals and earned points count. You can play again with this group.'],
    freshRoom: ['fresh', 'Create an empty lobby with a new code. Everyone must join again. This replaces the saved room on this browser.']
  };
  roomChip.onclick = () => {
    if (!state || busy) return;
    menuVersion = state.version;
    heading.textContent = `Room ${state.code}`;
    help.textContent = state.phase === 'lobby' ? 'Share this code to keep this group, or start with an empty room.' : 'Keep your group or start fresh. Opening this menu does not pause the game.';
    const next = document.getElementById('nextRound');
    next.hidden = !state.skipTarget;
    next.textContent = state.skipTarget === 'last-chance' ? 'Start Last Chance' : 'Start next round';
    document.getElementById('endGame').hidden = ['lobby','final'].includes(state.phase);
    document.getElementById('restartGame').hidden = state.phase === 'lobby';
    options.hidden = false;
    confirmGame.hidden = true;
    menu.showModal();
  };
  options.onclick = event => {
    const btn = event.target.closest('button');
    if (!btn) return;
    const [action, detail] = choices[btn.id];
    operation = action;
    heading.textContent = btn.textContent + '?';
    help.textContent = detail;
    options.hidden = true;
    confirmGame.textContent = btn.textContent;
    confirmGame.hidden = false;
    document.getElementById('cancelGameAction').focus();
  };
  confirmGame.onclick = async () => {
    if (busy || !menu.open) return;
    menu.close();
    if (operation === 'fresh') { location.assign('/host?new=1'); return; }
    busy = true;
    try { await post('control', {operation, expectedVersion:menuVersion}); }
    finally { busy = false; }
  };
  const pauseBtn = document.getElementById('pauseBtn');
  pauseBtn.addEventListener('click', async () => {
    if (busy || !state?.deadline) return;
    pauseBtn.disabled = true;
    try { await post('pause', {paused: !state.pausedMs, expectedDeadline: state.deadline}); }
    finally { pauseBtn.disabled = false; }
  });
  stage.addEventListener('click', onStageClick);
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowRight' || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || busy) return;
    if (state?.pausedMs || document.querySelector('dialog[open]') || !['reveal', 'scores'].includes(state?.phase)) return;
    event.preventDefault();
    stage.querySelector(`[data-action="advance"][data-expected="${state.phase}"]`)?.click();
  });
  muteBtn.addEventListener('click', () => {
    Sfx.unlock();
    Sfx.toggle();
    window.hostAudio?.mix();
    syncMuteLabel();
  });
  fullscreenBtn.addEventListener('click', toggleFullscreen);
  document.addEventListener('fullscreenchange', () => {
    fullscreenBtn.textContent = document.fullscreenElement ? 'Exit fullscreen' : 'Fullscreen';
  });
  window.addEventListener('beforeunload', () => {
    if (es) es.close();
  });

  boot();
})();
