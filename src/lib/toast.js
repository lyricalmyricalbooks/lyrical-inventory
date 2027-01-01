// The passing message at the foot of the screen.
//
// A problem stays up long enough to read: an error that vanished in under
// three seconds was often gone before anyone looked down at it. Problems can
// also be pressed away, so a long one never sits over a button.
const MIN_MS = { ok: 0, warn: 5000, err: 7000 };

/** @type {ReturnType<typeof setTimeout> | undefined} */
let timer;
/** @type {HTMLElement | null} */
let pressable = null;

/** @param {string} msg @param {'ok' | 'warn' | 'err'} [type] @param {number} [dur] how long it stays, in ms */
export function showToast(msg, type = 'ok', dur = 2800) {
  const toast = document.getElementById('toast');
  if (!toast) return;
  toast.textContent = msg;
  toast.className = 'toast show' + (type === 'warn' ? ' warn' : type === 'err' ? ' err' : '');
  const hide = () => toast.classList.remove('show');
  if (pressable !== toast) {
    pressable = toast;
    toast.addEventListener('click', () => { clearTimeout(timer); hide(); });
  }
  clearTimeout(timer);
  timer = setTimeout(hide, Math.max(dur, MIN_MS[type] || 0));
}

/** The same message, kept up a little longer. @param {string} msg @param {'ok' | 'warn' | 'err'} [type] */
export function notify(msg, type = 'warn') {
  showToast(msg, type, 3600);
}
