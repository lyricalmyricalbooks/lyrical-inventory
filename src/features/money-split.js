// To sort, one charge shared between books: pick the covers, and each gets an even part unless an amount is typed for it. The
// sums are in lib/money-sort.js; bank-check-hand.js writes the answer.
import { now, on } from '../lib/actions.js';
import { shareOut } from '../lib/money-sort.js';
import { act, bookCoverHtml, esc, money, titleOf } from './money-parts.js';
import { M } from './money-state.js';

/** How a charge is shared now, or nothing when it goes on one book. @param {{ amount: number }} x */
export const sharesOf = (x) => (M.pick.split ? shareOut(x.amount, M.pick.split, M.pick.typed) : null);

const nameOf = (/** @type {string} */ id) => titleOf(id) || 'The press';

/** Each book's part, with the amount to change. @param {any} x */
export function sharesHtml(x) {
  const s = sharesOf(x);
  if (!s) return '';
  const typed = M.pick.typed || {};
  const line = s.parts.length < 2 ? 'Pick at least two.' : s.left > 0 ? `${money(s.left, x.currency)} still to place.` : s.left < 0 ? `${money(-s.left, x.currency)} more than the charge.` : s.ok ? 'It adds up. Each part is a cost of its own.' : 'Every book needs an amount.';
  return `<div class="mp-shares">${s.parts.length ? `<ul>${s.parts.map((p) => `<li>${p.bookId ? bookCoverHtml(p.bookId, 'chip') : '<span class="mp-share-press" aria-hidden="true"></span>'}<b>${esc(nameOf(p.bookId))}</b><input type="number" inputmode="decimal" min="0" step="0.01" aria-label="${esc(`${nameOf(p.bookId)}, in ${x.currency}`)}" value="${esc(String(typed[p.bookId] ?? p.amount.toFixed(2)))}" ${on.change('moneyPress', 'share', p.bookId, now('value'))}></li>`).join('')}</ul>` : ''}
    <p class="mp-small" role="status">${esc(line)}</p></div>`;
}
/** The way in and out of it, starting from the book that is picked. */
export const splitLink = (/** @type {string} */ bookId) => `<button type="button" class="mp-link" ${act('split', bookId)}>${M.pick.split ? 'Only one book' : 'Split it between books'}</button>`;
export const shareWords = (/** @type {{ bookId: string }[]} */ parts) => parts.map((p) => titleOf(p.bookId) || 'the press').join(parts.length === 2 ? ' and ' : ', ');

/** @type {Record<string, (...args: any[]) => any>} */
export const SPLIT_LOOKS = {
  split(first) {
    if (M.pick.split) { M.pick.book = M.pick.split[0]; delete M.pick.split; delete M.pick.typed; } else { M.pick.split = first ? [first] : []; M.pick.typed = {}; }
  },
  /** A cover pressed: in or out. */
  share1(id) {
    const was = M.pick.split || [];
    M.pick.split = was.includes(id) ? was.filter((b) => b !== id) : [...was, id];
    if (M.pick.typed) delete M.pick.typed[id];
  },
  /** An amount typed. An empty one goes back to an even part. */
  share(id, value) { M.pick.typed = { ...M.pick.typed }; if (String(value).trim() === '') delete M.pick.typed[id]; else M.pick.typed[id] = String(value); },
};
