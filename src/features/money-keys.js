// To sort answered from the keyboard: each button says its letter, and the letter presses the button that is on the screen, so
// it can never do something that isn't offered. Nothing happens while a field, a menu or a pop-up has the keyboard.
import { $ } from '../lib/dom.js';
import { moneyPart } from './money-nav.js';
import { M } from './money-state.js';

/** What a button needs to answer to a letter. @param {string} letter */
export const pressKey = (letter) => `data-press-key="${letter}" aria-keyshortcuts="${letter}"`;

function busyElsewhere(/** @type {any} */ at) {
  if (at?.closest?.('input, select, textarea, [contenteditable], .overlay, dialog, [role="dialog"], [popover]')) return true;
  return !!document.querySelector('.overlay[style*="flex"], dialog[open], #money-body .cl-menu:popover-open');
}

/** @param {KeyboardEvent} e */
function onKey(e) {
  if (e.defaultPrevented || e.repeat || e.ctrlKey || e.metaKey || e.altKey || M.busy || moneyPart() !== 'sort' || !$('tab-money')?.classList.contains('active') || $('tab-money').closest('[inert]') || busyElsewhere(e.target)) return;
  const letter = e.key.toUpperCase();
  if (!/^[A-Z]$/.test(letter)) return;
  const button = /** @type {HTMLButtonElement | null} */ (document.querySelector(`:is(#money-body, #money-said) [data-press-key="${letter}"]:not(:disabled)`));
  if (!button) return;
  e.preventDefault();
  button.click();
}
/** Asked each time the page is drawn; the same listener is only ever added once. */
export const listenForKeys = () => document.addEventListener('keydown', onKey);
