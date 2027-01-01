/* Drawsome shared client helpers. No framework, no build step. */
(function () {
  'use strict';
  // Keep the viewport still. Canvas pointer and wheel handlers own artwork zoom.
  document.documentElement.style.touchAction='pan-x pan-y';
  for(const name of ['gesturestart','gesturechange','gestureend'])document.addEventListener(name,e=>e.preventDefault(),{passive:false});
  document.addEventListener('touchmove',e=>{if(e.touches.length>1)e.preventDefault();},{passive:false});
  document.addEventListener('wheel',e=>{if(e.ctrlKey||e.metaKey)e.preventDefault();},{passive:false});
  document.addEventListener('keydown',e=>{if((e.ctrlKey||e.metaKey)&&['+','=','-','0'].includes(e.key))e.preventDefault();});

  const store = {
    get(key, fallback = null) {
      try {
        const raw = window.localStorage.getItem(key);
        return raw === null ? fallback : JSON.parse(raw);
      } catch (_) {
        return fallback;
      }
    },
    set(key, value) {
      try {
        window.localStorage.setItem(key, JSON.stringify(value));
        return true;
      } catch (_) {
        return false;
      }
    },
    remove(key) {
      try {
        window.localStorage.removeItem(key);
      } catch (_) {
        /* private mode or storage disabled */
      }
    },
  };

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => {
      switch (ch) {
        case '&': return '&amp;';
        case '<': return '&lt;';
        case '>': return '&gt;';
        case '"': return '&quot;';
        case "'": return '&#39;';
        default: return ch;
      }
    });
  }

  async function api(path, body) {
    const init = { method: body === undefined ? 'GET' : 'POST', headers: {} };
    if (body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetch(path, init);
    } catch (_) {
      const err = new Error('Cannot reach the game server. Check your Wi-Fi and try again.');
      err.network = true;
      throw err;
    }
    let data = {};
    const text = await res.text();
    if (text) {
      try {
        data = JSON.parse(text);
      } catch (_) {
        data = {};
      }
    }
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status}).`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  // Transport is chosen from the server's health document so the same pages work
  // against the local Node server (Server-Sent Events) and the Cloudflare Worker
  // (WebSockets). The returned handle exposes close() for both transports.
  let transportPromise = null;
  function detectTransport() {
    if (!transportPromise) {
      transportPromise = fetch('/api/health', { cache: 'no-store' })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => (data && data.transport === 'ws' ? 'ws' : 'sse'))
        .catch(() => {
          transportPromise = null;
          return 'sse';
        });
    }
    return transportPromise;
  }

  function connectEvents(url, handlers = {}) {
    let closed = false;
    let socket = null;
    let source = null;
    let retryTimer = null;
    let attempts = 0;

    function notify(ok) {
      if (!closed && handlers.onStatus) handlers.onStatus(ok);
    }

    function scheduleReconnect() {
      if (closed) return;
      clearTimeout(retryTimer);
      const delay = Math.min(5000, 600 * Math.pow(1.6, attempts));
      attempts += 1;
      retryTimer = window.setTimeout(openSocket, delay);
    }

    function openSocket() {
      if (closed) return;
      let wsUrl;
      try {
        const u = new URL(url, window.location.href);
        if (u.protocol === 'https:') u.protocol = 'wss:';
        else if (u.protocol === 'http:') u.protocol = 'ws:';
        wsUrl = u.toString();
      } catch (_) {
        scheduleReconnect();
        return;
      }
      try {
        socket = new WebSocket(wsUrl);
      } catch (_) {
        socket = null;
        scheduleReconnect();
        return;
      }
      socket.onopen = () => {
        if (closed) {
          try { socket.close(); } catch (_) { /* ignore */ }
          return;
        }
        attempts = 0;
        notify(true);
      };
      socket.onmessage = (event) => {
        if (closed) return;
        try {
          const data = JSON.parse(event.data);
          const state = data && data.type === 'state' && data.state ? data.state : data;
          if (state && handlers.onState) handlers.onState(state);
        } catch (err) {
          console.error('Bad state message', err);
        }
      };
      socket.onerror = () => {};
      socket.onclose = () => {
        if (closed) return;
        socket = null;
        notify(false);
        scheduleReconnect();
      };
    }

    function openSource() {
      try {
        source = new EventSource(url);
      } catch (_) {
        notify(false);
        scheduleReconnect();
        return;
      }
      source.addEventListener('state', (event) => {
        try {
          const state = JSON.parse(event.data);
          if (handlers.onState) handlers.onState(state);
        } catch (err) {
          console.error('Bad state event', err);
        }
      });
      source.onopen = () => {
        if (closed) return;
        attempts = 0;
        notify(true);
      };
      source.onerror = () => {
        notify(false);
      };
    }

    function open() {
      if (closed) return;
      detectTransport().then((transport) => {
        if (closed) return;
        if (transport === 'ws') openSocket();
        else openSource();
      });
    }

    open();
    return {
      close() {
        closed = true;
        clearTimeout(retryTimer);
        if (socket) {
          try { socket.close(); } catch (_) { /* ignore */ }
        }
        if (source) {
          try { source.close(); } catch (_) { /* ignore */ }
        }
      },
    };
  }

  function makeClock() {
    let offset = 0;
    return {
      sync(state) {
        if (state && typeof state.serverNow === 'number') offset = state.serverNow - Date.now();
      },
      remainingMs(state) {
        if (!state || !state.deadline) return 0;
        return state.pausedMs || Math.max(0, state.deadline - (Date.now() + offset));
      },
      seconds(state) {
        return Math.ceil(this.remainingMs(state) / 1000);
      },
      format(ms) {
        const total = Math.max(0, Math.ceil(ms / 1000));
        const m = Math.floor(total / 60);
        const s = total % 60;
        return `${m}:${String(s).padStart(2, '0')}`;
      },
      formatSec(seconds) {
        const total = Math.max(0, Math.ceil(Number(seconds) || 0));
        return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
      },
    };
  }

  function toast(message, type = '', ms = 3200) {
    const stack = document.getElementById('toastStack');
    if (!stack) return;
    const el = document.createElement('div');
    el.className = `toast${type ? ` toast--${type}` : ''}`;
    el.textContent = message;
    stack.appendChild(el);
    window.setTimeout(() => {
      el.classList.add('is-leaving');
      window.setTimeout(() => el.remove(), 240);
    }, ms);
  }

  function makeQrSvg(text) {
    if (typeof window.qrcode !== 'function') return '';
    const qr = window.qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    return qr.createSvgTag({ cellSize: 6, margin: 8, scalable: true, alt: 'QR code to join this room' });
  }

  function confetti(container, count = 70) {
    if (!container) return;
    const colors = ['#FFC53D', '#FF6252', '#35D0B8', '#6AA7FF', '#FF8FBE', '#B59BFF', '#A8E05A', '#FFF9ED'];
    const frag = document.createDocumentFragment();
    for (let i = 0; i < count; i++) {
      const piece = document.createElement('i');
      piece.className = 'confetti-piece';
      const size = 6 + Math.random() * 9;
      piece.style.left = `${Math.random() * 100}%`;
      piece.style.width = `${size}px`;
      piece.style.height = `${size * (0.45 + Math.random() * 0.9)}px`;
      piece.style.background = colors[i % colors.length];
      piece.style.setProperty('--drift', `${(Math.random() - 0.5) * 34}vw`);
      piece.style.setProperty('--spin', `${(Math.random() > 0.5 ? 1 : -1) * (360 + Math.random() * 720)}deg`);
      piece.style.setProperty('--delay', `${Math.random() * 0.35}s`);
      piece.style.setProperty('--dur', `${1.7 + Math.random() * 1.5}s`);
      piece.style.borderRadius = Math.random() > 0.6 ? '50%' : '2px';
      frag.appendChild(piece);
    }
    container.appendChild(frag);
    window.setTimeout(() => {
      const pieces = [...container.querySelectorAll('.confetti-piece')];
      pieces.forEach((p) => p.remove());
    }, 3400);
  }

  /* Tiny synthesised sound effects so the game has a voice without audio files. */
  const Sfx = (() => {
    let ctx = null;
    let muted = store.get('drawsome.muted', false) === true;
    let effects, level = 1;

    function ensure() {
      if (muted) return null;
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      if (!ctx) {
        try {
          ctx = new AC();
          effects = ctx.createGain();
          effects.gain.value = level;
          effects.connect(ctx.destination);
        } catch (_) {
          return null;
        }
      }
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      return ctx;
    }

    function tone(freq, startOffset, dur, type = 'sine', gain = 0.06, freqEnd = null) {
      const c = ensure();
      if (!c) return;
      const t0 = c.currentTime + startOffset;
      const osc = c.createOscillator();
      const g = c.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(Math.max(30, freq), t0);
      if (freqEnd) osc.frequency.exponentialRampToValueAtTime(Math.max(30, freqEnd), t0 + dur);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + 0.014);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(g);
      g.connect(effects);
      osc.start(t0);
      osc.stop(t0 + dur + 0.03);
    }

    const sounds = {
      ink(){ // rubber stamp and bright snap
        tone(215,0,.15,'triangle',.17,65);tone(1260,.035,.075,'sine',.075,680);
      },
      fake(){ // a little sideways whistle
        tone(480,0,.15,'sine',.105,1030);tone(960,.105,.14,'triangle',.08,520);
      },
      vote(){ // two crisp confirmation pips
        tone(740,0,.09,'triangle',.115);tone(1480,.075,.16,'sine',.085);
      },
      boot(){tone(1120,0,.065,'square',.028);tone(510,.075,.09,'square',.023);},
      unlock() {
        ensure();
      },
      click() {
        tone(620, 0, 0.055, 'triangle', 0.035);
      },
      pick() {
        tone(760, 0, 0.05, 'triangle', 0.04);
        tone(1040, 0.045, 0.07, 'triangle', 0.03);
      },
      start() {
        [392, 523.25, 659.25, 783.99].forEach((f, i) => tone(f, i * 0.085, 0.17, 'triangle', 0.06));
      },
      whoosh() {
        tone(300, 0, 0.28, 'sawtooth', 0.022, 900);
      },
      in() {
        tone(523.25, 0, 0.09, 'triangle', 0.045);
        tone(783.99, 0.07, 0.14, 'triangle', 0.04);
      },
      tick() {
        tone(900, 0, 0.045, 'square', 0.018);
      },
      reveal() {
        [523.25, 659.25, 783.99].forEach((f, i) => tone(f, i * 0.025, 0.34, 'triangle', 0.05));
        tone(1046.5, 0.05, 0.42, 'sine', 0.035);
      },
      scores() {
        [392, 493.88, 587.33, 783.99].forEach((f, i) => tone(f, i * 0.11, 0.22, 'triangle', 0.05));
      },
      win() {
        const notes = [523.25, 659.25, 783.99, 1046.5, 783.99, 1046.5, 1318.5];
        notes.forEach((f, i) => tone(f, i * 0.12, i === notes.length - 1 ? 0.65 : 0.23, 'triangle', 0.065));
        tone(261.63, 0, 0.8, 'sine', 0.035);
        tone(392, 0.05, 0.78, 'sine', 0.03);
      },
      error() {
        tone(196, 0, 0.14, 'sawtooth', 0.035, 150);
      },
    };

    function play(name) {
      if (muted) return;
      const fn = sounds[name];
      if (fn) {
        try {
          fn();
        } catch (_) {
          /* audio is a nicety, never a blocker */
        }
      }
    }

    function setMuted(value) {
      muted = !!value;
      if (effects) effects.gain.value = muted ? 0 : level;
      store.set('drawsome.muted', muted);
      if (!muted) ensure();
    }

    return {
      play,
      context: ensure,
      setLevel(value) {
        level = Math.min(1, Math.max(0, value));
        if (effects) effects.gain.value = muted ? 0 : level;
      },
      unlock() {
        ensure();
      },
      get muted() {
        return muted;
      },
      setMuted,
      toggle() {
        setMuted(!muted);
        return muted;
      },
    };
  })();

  function unlockAudioOnFirstGesture() {
    const unlock = () => {
      Sfx.unlock();
      window.removeEventListener('pointerdown', unlock, true);
      window.removeEventListener('keydown', unlock, true);
    };
    window.addEventListener('pointerdown', unlock, { capture: true, passive: true });
    window.addEventListener('keydown', unlock, { capture: true });
  }

  // Native modal keeps focus inside the enlarged artwork, not on live votes behind it.
  const viewer = document.createElement('dialog');
  viewer.className = 'art-view';
  viewer.setAttribute('aria-label', 'Full drawing');
  // Static template only. Artist names go through textContent below.
  viewer.innerHTML = '<img alt=""><footer><span></span><strong data-time></strong><button type="button" autofocus>Done</button></footer>';
  document.body.append(viewer);
  function closeArt() { if (viewer.open) viewer.close(); }
  viewer.addEventListener('click', e => { if (!e.target.closest('footer') || e.target.closest('button')) closeArt(); });
  document.addEventListener('click', e => {
    const target = e.target.closest('.inspect-art, .artboard__img');
    if (!target || viewer.open) return;
    const img = target.closest('.artboard, .mini-art')?.querySelector('img');
    if (!img) return;
    const copy = viewer.querySelector('img');
    copy.src = img.src;
    copy.alt = img.alt;
    viewer.querySelector('span').textContent = img.alt;
    const timer = document.querySelector('#stageClock, .play-pill--timer [data-time]');
    const time = viewer.querySelector('strong');
    time.hidden = !timer?.getClientRects().length;
    time.textContent = timer?.textContent || '';
    viewer.showModal();
  });

  window.DS = {
    faces(s) {
      const faces=new Map(s.faces);
      for(const el of document.querySelectorAll('.mini-avatar,.me-avatar,.ticket__avatar,.champion-avatar')) {
        const src=faces.get(el.textContent.trim()); if(!src) continue;
        const img=new Image();img.src=src;img.alt='Custom avatar';img.style='width:100%;height:100%;object-fit:contain;max-width:5rem;max-height:5rem;border-radius:50%';el.replaceChildren(img);
      }
    },
    fanAward(s) {
      const award = s.fanAward;
      if (!award) return '';
      return `<aside class="fan-award"><b>♥ Fan Favorite</b><strong>${esc(award.names.join(' & '))}</strong><span>${award.count} heart${award.count === 1 ? '' : 's'}${award.names.length > 1 ? ' each' : ''}</span></aside>`;
    },
    closeArt,
    store,
    esc,
    api,
    connectEvents,
    makeClock,
    toast,
    makeQrSvg,
    confetti,
    Sfx,
    unlockAudioOnFirstGesture,
  };
})();
