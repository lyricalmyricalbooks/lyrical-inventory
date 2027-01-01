// Hover tips in the app's own look, on a computer: what a `title` or a `data-tip` says, in one dark bubble over the page.
// The bubble is in the browser's top layer, so a pop-up's edge never cuts it off. While a tip shows, its `title` is put
// aside, or the browser would draw its own beside ours; it is back the moment the pointer leaves.
const WAIT = 350;

/** @type {HTMLElement | null} */ let bubble = null;
/** @type {{ el: Element, text: string, back: () => void } | null} */ let held = null;
/** @type {ReturnType<typeof setTimeout> | undefined} */ let timer;

/** Take the words off an element, with the way to put them back. */
function take(/** @type {Element} */ el) {
  const tip = el.getAttribute('data-tip');
  if (tip) return { el, text: tip, back: () => {} };
  const title = el.getAttribute('title');
  if (title !== null) {
    el.removeAttribute('title');
    return { el, text: title, back: () => { if (!el.hasAttribute('title')) el.setAttribute('title', title); } };
  }
  const drawn = el.querySelector(':scope > title'); // a bar in a chart
  if (!drawn) return null;
  drawn.remove();
  return { el, text: drawn.textContent || '', back: () => { if (!el.querySelector(':scope > title')) el.prepend(drawn); } };
}

/** The nearest thing under the pointer with something to say. */
function teller(/** @type {EventTarget | null} */ target) {
  for (let el = target instanceof Element ? target : null; el && el !== document.body; el = el.parentElement) {
    if (el === held?.el || el.getAttribute('data-tip') || el.getAttribute('title')) return el; // the one showing has no title just now
    if (el instanceof SVGElement && el.localName !== 'svg' && el.querySelector(':scope > title')) return el;
  }
  return null;
}

function hide() {
  clearTimeout(timer);
  held?.back();
  held = null;
  if (bubble?.matches(':popover-open')) bubble.hidePopover();
}

function show() {
  if (!held || !held.el.isConnected || !held.text.trim()) return;
  if (!bubble) {
    bubble = document.createElement('div');
    bubble.className = 'bn-tip';
    bubble.setAttribute('popover', 'manual');
    bubble.setAttribute('aria-hidden', 'true'); // a screen reader has the words already
    document.body.append(bubble);
  }
  bubble.textContent = held.text.trim();
  if (bubble.matches(':popover-open')) bubble.hidePopover(); // shown again, it is over whatever opened since
  bubble.showPopover();
  const at = held.el.getBoundingClientRect(), w = bubble.offsetWidth, h = bubble.offsetHeight;
  const over = at.top - h - 8 >= 8;
  const menu = document.getElementById('pub-sidebar')?.getBoundingClientRect().right || 0; // dark on dark: a tip on the page keeps clear of it
  bubble.style.left = `${Math.max(at.left >= menu ? menu + 8 : 8, Math.min(at.left + at.width / 2 - w / 2, window.innerWidth - w - 8))}px`;
  bubble.style.top = `${over ? at.top - h - 8 : Math.min(at.bottom + 8, window.innerHeight - h - 8)}px`;
}

function start(/** @type {Element | null} */ el, wait = WAIT) {
  if (el && held?.el === el) return;
  hide();
  if (!el || !window.matchMedia?.('(min-width: 769px)').matches) return;
  held = take(el);
  timer = setTimeout(show, wait);
}

export function startHoverTips() {
  if (!HTMLElement.prototype.showPopover) return;
  document.addEventListener('pointerover', (e) => { if (e.pointerType === 'mouse') start(teller(e.target)); }, true);
  document.documentElement.addEventListener('pointerleave', hide);
  // The ? marks also answer to the keyboard and to a press.
  document.addEventListener('focusin', (e) => { const el = /** @type {Element} */ (e.target); if (el.matches?.('[data-tip]')) start(el, 0); });
  document.addEventListener('focusout', (e) => { if (held?.el === e.target) hide(); });
  document.addEventListener('pointerdown', (e) => { if (!held?.el.hasAttribute('data-tip') || !held.el.contains(/** @type {Node} */ (e.target))) hide(); }, true);
  document.addEventListener('keydown', hide, true);
  document.addEventListener('scroll', hide, true);
}
