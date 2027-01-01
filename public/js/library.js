(() => {
  'use strict';
  const el = id => document.getElementById(id);
  const dialog = el('library'), button = el('libraryBtn'), input = el('wordText');
  const lists = el('savedLists'), status = el('wordStatus');
  const prefix = 'drawsome.words.';
  let room, send, edit, last, key;
  function storageError() { status.textContent = 'Browser storage unavailable. Changes are only in this room.'; }
  function options() {
    try {
      const previous = lists.value;
      lists.replaceChildren();
      for (const id of Object.keys(localStorage).filter(k => k.startsWith(prefix) && k !== key)) {
        const words = JSON.parse(localStorage.getItem(id));
        if (Array.isArray(words) && words.length) lists.add(new Option(`${id.slice(prefix.length)} · ${words.length} saved`, id));
      }
      if ([...lists.options].some(o => o.value === previous)) lists.value = previous;
      lists.parentElement.hidden = !lists.length;
    } catch { storageError(); }
  }
  function editing(item) {
    edit = item;
    input.value = item?.original || '';
    el('wordSave').textContent = item ? 'Save' : 'Add';
    el('wordCancel').hidden = !item;
    if (dialog.open) input.focus();
  }
  async function change(payload) {
    const result = await send(payload);
    if (!result) status.textContent = 'Not saved. Check for duplicates or changed entries.';
    return result;
  }
  button.onclick = () => { options(); dialog.showModal(); };
  el('libraryDone').onclick = () => dialog.close();
  el('moderator').onchange=async e=>{
    const moderator=e.target.value;
    if(!moderator && room.wordCount && !confirm('Reveal the list on the shared screen?')) {e.target.value=room.moderator;return;}
    if(!await change({moderator})) e.target.value=room.moderator;
  };
  el('collectWords').onchange = async e => {
    const box = e.target;
    if (!await change({enabled:box.checked})) box.checked = room.collect;
  };
  el('wordCancel').onclick = () => editing(null);
  el('editWord').onsubmit = async e => {
    e.preventDefault();
    const text = input.value, item = edit;
    if (await change({...edit, text}) && input.value === text && item === edit) editing(null);
  };
  el('loadList').onclick = async () => {
    if (room.words.length && !confirm('Replace the current list and its browser copy?')) return;
    try {
      const replace = JSON.parse(localStorage.getItem(lists.value));
      if (Array.isArray(replace) && await change({replace, revision:room.wordRev})) editing(null);
    } catch { storageError(); }
  };
  el('forgetList').onclick = () => {
    if (lists.value.startsWith(prefix) && confirm('Delete this saved list from this browser?')) {
      try { localStorage.removeItem(lists.value); options(); } catch { storageError(); }
    }
  };
  window.updateLibrary = (s, post) => {
    button.hidden = s.phase !== 'lobby';
    if (button.hidden) { dialog.close(); editing(null); return; }
    room = s; send = post; key = prefix + s.code;
    button.textContent = `Word library${s.collect ? ` · ${s.wordCount} live` : ''}`;
    el('collectWords').checked = s.collect;
    const total = s.players.length * (s.settings.rounds + Number(s.settings.lastChance));
    el('deckPlan').textContent = !s.collect ? 'Off · Built-in prompts only. You can still edit the list.' : `${s.wordCount} saved in room · ${Math.min(total,s.wordCount)} custom + ${Math.max(0,total-s.wordCount)} built-in drawings. Add ideas on phones now.`;
    const picker=el('moderator');
    picker.replaceChildren(new Option('Shared screen',''),...s.players.map(p=>new Option(p.name,p.id)));
    if (s.moderator === 'unassigned') picker.add(new Option('Private · choose reviewer','unassigned'));
    picker.value=s.moderator;
    const stamp=JSON.stringify([key,s.wordRev,s.moderator]);
    if (last === stamp) return;
    last=stamp;
    el('editWord').style.display=s.moderator?'none':'';
    if(s.moderator) editing(null);
    status.textContent = 'Up to 200 prompts. Changes save in this browser.';
    try {
      if (s.wordRev) {
        const data = JSON.stringify(s.words);
        if (s.words.length) localStorage.setItem(key, data); else localStorage.removeItem(key);
        if (localStorage.getItem(key) !== (s.words.length ? data : null)) throw Error();
        status.textContent = `Saved on this browser · ${s.code} · ${s.wordCount}/200`;
      }
    } catch { storageError(); }
    el('words').replaceChildren(...(s.moderator?[]:s.words).map((original,index) => {
      const li = document.createElement('li'), title = document.createElement('span');
      title.textContent = original; li.append(title);
      for (const action of ['Edit','Remove']) {
        const b = document.createElement('button'); b.textContent = action;
        b.onclick = async () => {
          if (action === 'Edit') return editing({index,original});
          if (confirm(`Remove “${original}”?`) && await change({index,original,remove:true})) editing(null);
        };
        li.append(b);
      }
      return li;
    }));
  };
})();
