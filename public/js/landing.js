(function () {
  'use strict';

  const hostButtons = [document.getElementById('hostBtn'), document.getElementById('hostBtnBottom')].filter(Boolean);
  hostButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      hostButtons.forEach((b) => {
        b.disabled = true;
        b.setAttribute('aria-busy', 'true');
      });
      const label = btn.querySelector('.btn-label');
      if (label) label.textContent = 'Setting the table';
      else btn.firstChild.textContent = 'Setting the table ';
      window.location.href = '/host?new=1';
    });
  });

  function showSavedRoom() {
    const saved = window.DS.store.get('drawsome.host', null);
    const resume = document.getElementById('resumeHost');
    resume.hidden = !(saved?.key && /^[A-Z]{4}$/.test(saved.code));
    if (!resume.hidden) resume.textContent = `Resume room ${saved.code} →`;
  }
  window.addEventListener('pageshow', () => {
    showSavedRoom();
    for (const btn of hostButtons) {
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
      (btn.querySelector('.btn-label') || btn.firstChild).textContent = 'Host a new game ';
    }
  });
  window.addEventListener('storage', showSavedRoom);
  const form = document.getElementById('joinForm');
  const input = document.getElementById('codeInput');
  const error = document.getElementById('joinError');

  const params = new URLSearchParams(window.location.search);
  const preset = (params.get('room') || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
  if (preset && input) input.value = preset;

  function showError(message) {
    if (!error) return;
    error.textContent = message;
    error.hidden = false;
  }

  if (input) {
    input.addEventListener('input', () => {
      const cleaned = input.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
      if (input.value !== cleaned) input.value = cleaned;
      if (error) error.hidden = true;
    });
  }

  if (form) {
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const code = (input.value || '').toUpperCase().replace(/[^A-Z]/g, '');
      if (code.length !== 4) {
        showError('Room codes are four letters. Check the big screen.');
        input.focus();
        window.DS.Sfx.play('error');
        return;
      }
      window.DS.Sfx.play('click');
      window.location.href = `/play?room=${encodeURIComponent(code)}`;
    });
  }

  // If someone lands with ?room=ABCD, put the cursor on the code and nudge them on.
  if (preset && input) {
    input.focus({ preventScroll: true });
    input.select();
  }
})();
