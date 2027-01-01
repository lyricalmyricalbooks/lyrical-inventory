// Forms on a phone: a choice of a few becomes a row of buttons, and long parts fold away.
import { exposeToPage } from '../lib/actions.js';

// A <select data-phone-seg> gets a row of big buttons beside it that a phone
// shows instead of the dropdown. The select stays the single source of truth
// (every save reads it); the buttons only set it and fire its change event.
function buildPhoneSeg(select) {
  let seg = select.nextElementSibling;
  if (!seg || !seg.classList.contains('phone-seg')) {
    seg = document.createElement('div');
    seg.className = 'phone-seg';
    seg.setAttribute('role', 'radiogroup');
    const label = select.id && document.querySelector(`label[for="${select.id}"]`);
    if (label) seg.setAttribute('aria-label', label.textContent.replace(/\s+/g, ' ').trim());
    select.after(seg);
    select.closest('.form-group')?.classList.add('has-phone-seg');
  }
  seg.replaceChildren(...[...select.options].filter((o) => o.value !== '' && !o.disabled).map((o) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'phone-seg-opt';
    b.setAttribute('role', 'radio');
    b.dataset.value = o.value;
    b.textContent = o.textContent.trim();
    b.addEventListener('click', () => {
      select.value = o.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      syncPhoneSegs();
    });
    return b;
  }));
  syncPhoneSegs();
}

export function syncPhoneSegs() {
  document.querySelectorAll('select[data-phone-seg]').forEach((select) => {
    const seg = select.nextElementSibling;
    if (!seg?.classList.contains('phone-seg')) return;
    seg.querySelectorAll('.phone-seg-opt').forEach((b) => {
      b.setAttribute('aria-checked', String(b.dataset.value === select.value));
    });
  });
}

// Rebuilt whenever Add sale opens (switchTab), so options code added since —
// the book's payment types and channels — always show as buttons.
export function refreshPhoneSegs() {
  document.querySelectorAll('select[data-phone-seg]').forEach((select) => {
    buildPhoneSeg(select);
    if (select.dataset.phoneSegBound) return;
    select.dataset.phoneSegBound = '1';
    select.addEventListener('change', syncPhoneSegs);
  });
}

// Add sale on a phone: show the sale form or the gift-copy form, not both.
function setManualMode(mode) {
  const gift = mode === 'gift';
  document.getElementById('tab-manual')?.classList.toggle('is-gift', gift);
  document.getElementById('man-mode-sale')?.setAttribute('aria-selected', String(!gift));
  document.getElementById('man-mode-gift')?.setAttribute('aria-selected', String(gift));
}

// ── Phone fold-open sections ───────────────────────────────────────────
// Long dashboard sections marked data-phone-fold start folded on a phone:
// only their heading shows, with a Show/Hide button. On wider screens the
// button is hidden by CSS and nothing is folded.
function initPhoneFolds() {
  document.querySelectorAll('[data-phone-fold]').forEach((section, i) => {
    const head = section.querySelector('.sec-head');
    if (!head || head.querySelector('.phone-fold-btn')) return;
    if (!section.id) section.id = `phone-fold-${i}`;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'phone-fold-btn';
    btn.setAttribute('aria-controls', section.id);
    const sync = () => {
      const folded = section.classList.contains('is-phone-folded');
      btn.setAttribute('aria-expanded', String(!folded));
      btn.textContent = folded ? 'Show' : 'Hide';
    };
    btn.addEventListener('click', () => { section.classList.toggle('is-phone-folded'); sync(); });
    section.classList.add('is-phone-folded');
    head.appendChild(btn);
    sync();
  });
}

/** Let the page's buttons reach this. */
export function startPhoneForms() {
  exposeToPage({ setManualMode, syncPhoneSegs });
  initPhoneFolds();
}
