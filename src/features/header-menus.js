// The top bar's menus and the account menu at the foot of the side bar: one open at a time, closed by a click elsewhere.
import { exposeToPage } from '../lib/actions.js';

let _headerMenuOutsideHandler = null;
let _headerMenuOutsideTimer = null;

export function toggleHeaderMenu(key) {
  const wrap = document.getElementById('hmenu-' + key);
  if (!wrap) return;
  const wasOpen = wrap.classList.contains('open');
  closeHeaderMenus();
  if (!wasOpen) {
    wrap.classList.add('open');
    wrap.querySelector('.header-menu-trigger')?.setAttribute('aria-expanded', 'true');
    // Defer outside-click listener so it doesn't fire on the click that opened the menu
    _headerMenuOutsideTimer = setTimeout(() => {
      _headerMenuOutsideTimer = null;
      // Picking something from the menu closes it too.
      _headerMenuOutsideHandler = (e) => { if (!wrap.contains(e.target) || e.target.closest('.header-menu-item, .profile-tab')) closeHeaderMenus(); };
      document.addEventListener('click', _headerMenuOutsideHandler, true);
    }, 0);
  }
}

export function closeHeaderMenus() {
  clearTimeout(_headerMenuOutsideTimer);
  _headerMenuOutsideTimer = null;
  document.querySelectorAll('.header-menu.open').forEach((w) => {
    w.classList.remove('open');
    w.querySelector('.header-menu-trigger')?.setAttribute('aria-expanded', 'false');
  });
  if (_headerMenuOutsideHandler) {
    document.removeEventListener('click', _headerMenuOutsideHandler, true);
    _headerMenuOutsideHandler = null;
  }
}

// ── PUBLISHER APP-SHELL: sidebar footer account menu (opens UPWARD).
// Self-contained so it never entangles with the header menu logic above.
let _sideAcctOutsideHandler = null;
let _sideAcctOutsideTimer = null;
let _sideAcctKeyHandler = null;

export function closeSideAccount() {
  clearTimeout(_sideAcctOutsideTimer);
  _sideAcctOutsideTimer = null;
  const foot = document.getElementById('side-acct');
  if (foot) foot.classList.remove('open');
  document.getElementById('side-acct-trigger')?.setAttribute('aria-expanded', 'false');
  if (_sideAcctOutsideHandler) {
    document.removeEventListener('click', _sideAcctOutsideHandler, true);
    _sideAcctOutsideHandler = null;
  }
  if (_sideAcctKeyHandler) {
    document.removeEventListener('keydown', _sideAcctKeyHandler, true);
    _sideAcctKeyHandler = null;
  }
}

export function toggleSideAccount(ev) {
  if (ev) ev.stopPropagation();
  const foot = document.getElementById('side-acct');
  if (!foot) return;
  const wasOpen = foot.classList.contains('open');
  closeSideAccount();
  if (!wasOpen) {
    foot.classList.add('open');
    document.getElementById('side-acct-trigger')?.setAttribute('aria-expanded', 'true');
    // Defer the outside-click listener so it doesn't fire on the opening click.
    _sideAcctOutsideTimer = setTimeout(() => {
      _sideAcctOutsideTimer = null;
      _sideAcctOutsideHandler = (e) => { if (!foot.contains(e.target)) closeSideAccount(); };
      document.addEventListener('click', _sideAcctOutsideHandler, true);
    }, 0);
    // Esc closes the menu and returns focus to its trigger. Listener is bound
    // only while open and torn down by closeSideAccount(), so it never leaks
    // or competes with the global modal Esc handler when the menu is shut.
    _sideAcctKeyHandler = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeSideAccount();
        document.getElementById('side-acct-trigger')?.focus();
      }
    };
    document.addEventListener('keydown', _sideAcctKeyHandler, true);
  }
}

/** Let the page's buttons reach this. */
export function startHeaderMenus() {
  exposeToPage({ toggleHeaderMenu, closeHeaderMenus, toggleSideAccount });
}
