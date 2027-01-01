// Drop-down lists on a computer: the list a <select> opens is the app's own (parts.css), with a book's cover beside its
// name. The <select> itself is untouched, so everything that reads or fills one works as before, and a phone or a
// browser that can't draw the list shows its usual one.
import { BOOKS } from '../core/store.js';
import { bookTone } from './bento.js';

/** Give each option that is a book the colour of its cover. @param {HTMLSelectElement} select */
export function markBooks(select) {
  for (const o of select.options) {
    const tone = o.value && Object.hasOwn(BOOKS, o.value) ? bookTone(o.value) : '';
    if (tone) o.dataset.tone = tone; else delete o.dataset.tone;
  }
}

const openPart = () => {
  try { return document.querySelector('select:open, .bn-cal:popover-open, .cl-menu:popover-open'); } catch { return document.querySelector('.bn-cal:popover-open, .cl-menu:popover-open'); }
};

export function startDropLists() {
  for (const kind of ['pointerdown', 'focusin']) {
    document.addEventListener(kind, (e) => { if (e.target instanceof HTMLSelectElement) markBooks(e.target); }, true);
  }
  // An open list or calendar has the keyboard to itself: letters find an option, and Esc closes it, not the pop-up under it.
  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLOptionElement || (e.key === 'Escape' && openPart())) e.stopPropagation();
  }, true);
}
