// A button that is busy, and the running log under a long job.
import { $ } from './dom.js';

// Disables the clicked button and shows a spinner while an async op runs, so
// users can't double-submit. Pass the click event; safe to call with none.
export async function withButtonLoading(ev, busyLabel, fn) {
  const btn = ev && (ev.currentTarget ||
    (ev.target && ev.target.closest && ev.target.closest('button')));
  let original;
  if (btn) { original = btn.innerHTML; btn.disabled = true; btn.innerHTML = `<span class="spinner"></span>${busyLabel}`; }
  try { return await fn(); }
  finally { if (btn) { btn.disabled = false; btn.innerHTML = original; } }
}

export function addLog(lid, msg, type = '') { const el = $(lid); el.style.display = 'block'; const s = document.createElement('span'); s.className = 'log-line ' + type; s.textContent = new Date().toLocaleTimeString() + ' · ' + msg; el.appendChild(s); el.scrollTop = el.scrollHeight; }
