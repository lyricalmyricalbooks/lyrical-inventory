// Where each page was scrolled to on a phone, so going back lands in the same place. View state only: never store financial data or duplicate existing controls.
export function createPhonePageMemory(win) {
  const positions = new Map();
  let frame = null;
  const phone = () => win.matchMedia?.('(max-width: 768px)').matches;
  // Reading scrollY while the page is changing makes the browser lay it out
  // there and then; at the start of a tab switch that cost a quarter of a
  // second on a phone. The position is kept as the page scrolls instead.
  let lastY = win.scrollY || 0;
  const tracked = typeof win.addEventListener === 'function';
  if (tracked) win.addEventListener('scroll', () => { lastY = win.scrollY; }, { passive: true });
  return {
    leave(key) {
      if (phone() && key) positions.set(key, tracked ? lastY : win.scrollY);
      if (frame !== null) win.cancelAnimationFrame(frame);
      frame = null;
    },
    enter(key) {
      if (!phone()) return;
      if (frame !== null) win.cancelAnimationFrame(frame);
      const top = positions.get(key) || 0;
      frame = win.requestAnimationFrame(() => {
        frame = null;
        win.scrollTo({ top, left: 0, behavior: 'instant' });
      });
    },
    clear() {
      positions.clear();
      if (frame !== null) win.cancelAnimationFrame(frame);
      frame = null;
    },
  };
}

// On a phone the sync chip sits under the top bar; elsewhere it floats where
// the page put it.
export function initPhoneWorkspace(root, win = window) {
  const header = root.querySelector('.app-header');
  const chip = root.ownerDocument.getElementById('sync-chip');
  if (!header || !chip) return () => {};
  const media = win.matchMedia('(max-width: 768px)');
  const home = root.ownerDocument.createComment('sync chip home');
  chip.before(home);
  const update = () => {
    if (media.matches && root.classList.contains('pub-shell')) header.after(chip); else home.after(chip);
  };
  media.addEventListener('change', update);
  const observer = new MutationObserver(update);
  observer.observe(root, { attributes: true, attributeFilter: ['class'] });
  update();
  return () => {
    media.removeEventListener('change', update);
    observer.disconnect();
    home.after(chip);
    home.remove();
  };
}

// Call `onChange` whenever a badge in the sidebar appears, disappears or is
// added. Badges are shown through `hidden` or an inline display style, and
// change after a sync or a background check, not only on a screen change.
// Watches the sidebar alone, and attributes that can show or hide a badge.
export function observeSidebarBadges(sidebar, onChange) {
  if (!sidebar || typeof MutationObserver !== 'function') return null;
  const observer = new MutationObserver(() => onChange());
  observer.observe(sidebar, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'style'] });
  onChange();
  return observer;
}
