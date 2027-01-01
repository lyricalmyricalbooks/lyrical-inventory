// A new book's checklist on the phone: a card on the book's screen, and the sheet with every step. The steps, and what counts
// as done, are features/book-checklist.js.
import { BOOKS, states } from '../../core/store.js';
import { bookChecklist, canShowChecklist, hideChecklist, recordLibraryCopies, showChecklist, skipStep, tryBookNetAgain } from '../../features/book-checklist.js';
import { bookNetScreen } from '../../core/lazy-screens.js';
import { on } from '../../lib/actions.js';
import { websiteBookUrl } from '../../lib/app-switch.js';
import { LIBRARY_ADDRESS, LIBRARY_FORM, libraryRule } from '../../lib/book-checklist.js';
import { S, btn, esc, ic, list, many, mark, pick, row, sheet, tool } from './kit.js';
import { go, hashOf, closeSheet } from './nav.js';
import { alone, redraw, saved, say } from './shell.js';

/** @typedef {import('../../lib/book-checklist.js').Step} Step */
/** @type {Record<string, string>} */
const ICONS = { isbn: 'pencil', booknet: 'barn', website: 'globe', press: 'send', library: 'bank' };
/** @type {Record<string, string>} */
const DO = { isbn: 'Add the ISBN', booknet: 'Fill in BookNet’s details', website: 'Match it to its page', press: 'Record a copy given away' };
/** @type {Record<string, string>} */
const ABOUT = {
  isbn: 'Shops and libraries order by it.', booknet: 'What bookshops and libraries see. Your file leaves a book out until its details are complete.',
  website: 'The book needs a page on your website with a price, matched to this book.', press: 'Copies sent to reviewers and press. They come off your stock as given away.',
};

/** @param {string} id */
export function checklistCard(id) {
  const view = bookChecklist(id);
  if (!view?.next) return '';
  const last = view.todo.length === 1 && view.done === view.total - 1;
  return `<button type="button" class="card hot newb" ${sheet('checklist', id)}><span class="m"><b>${esc(view.next.name)}</b><span>${esc(view.next.words)}${last ? ', the last thing for this new book' : ''}</span>
    <span class="parts" role="img" aria-label="New book checklist, ${esc(view.says)}">${view.shown.map((_, i) => `<i${i < view.done ? ' class="on"' : ''}></i>`).join('')}</span></span>${ic('next')}</button>`;
}
/** The row under a book's three dots. @param {string} id */
export const checklistRow = (id) => (bookChecklist(id)
  ? row({ t: 'Hide the new book checklist', pic: ic('tally'), act: tool('checklist-hide', id), lo: true })
  : canShowChecklist(id) ? row({ t: 'Show the new book checklist', pic: ic('tally'), act: tool('checklist-show', id), lo: true }) : '');

/** @param {string} id @returns {import('./kit.js').Sheet} */
export function checklistSheet(id) {
  const view = bookChecklist(id);
  if (!view) return { t: 'New book checklist', b: '<p class="under1">Nothing is left to do for this book.</p>' };
  const key = `step:${id}`, open = view.steps.find((s) => s.id === S.pick[key] && s.state !== 'done') || view.next;
  const line = (/** @type {Step} */ s) => row({
    t: s.name, d: s.words, lo: true, pic: s.state === 'done' ? `<span class="av ok">${ic('check')}</span>` : mark(ICONS[s.id]), act: s.state === 'done' || (s.state === 'skip' && !s.chosen) || s === open ? '' : pick(key, s.id),
  });
  return { t: 'New book checklist', b: `${list(view.steps.filter((s) => s !== open || s.state !== 'todo').map(line))}${open ? panel(id, open) : ''}`, f: open ? foot(id, open) : '' };
}
/** @param {string} id @param {Step} s */
function panel(id, s) {
  if (s.state !== 'todo') return '';
  const words = s.id === 'library'
    ? `<p>${esc(libraryRule(BOOKS[id].maxPrint))}</p><p>${LIBRARY_ADDRESS.map(esc).join('<br>')}</p><p><a href="${LIBRARY_FORM}" target="_blank" rel="noopener">Get the form</a></p>`
    : `<p>${esc(s.words)}. ${ABOUT[s.id]}</p>`;
  return `<div class="card hot step1"><b>${esc(s.name)}</b>${words}</div>${s.id === 'library' ? `<p class="sm in1">${enough(id, s) ? 'They come off your stock as given away.' : `Only ${many(Number(states[id]?.stock) || 0, 'copy', 'copies')} on hand.`}</p>` : ''}`;
}
/** @param {string} id @param {Step} s */
const enough = (id, s) => (Number(states[id]?.stock) || 0) >= s.left;
/** @param {string} id @param {Step} s */
function foot(id, s) {
  if (s.state === 'skip') return btn(`Bring back ${esc(s.name)}`, on.click('phoneStepBack', id, s.id), 'k full');
  if (s.state === 'check') return s.press ? btn(esc(s.press), tool('checklist-do', id, s.id), 'k full') : '';
  const main = s.id === 'library' ? btn(`I sent ${many(s.left, 'copy', 'copies')}`, on.click('phoneLibrarySent', id, s.left), 'k full', !enough(id, s))
    : s.websiteBookId ? `<a class="b k full" href="${esc(websiteBookUrl(s.websiteBookId))}" target="lm-website-admin" rel="noopener">Open its page</a>`
      : btn(DO[s.id], s.id === 'isbn' ? tool('edit-book', id, 'isbn') : tool('checklist-do', id, s.id), 'k full');
  return `<div class="stack">${main}${btn('Not for this book', on.click('phoneStepSkip', id, s.id), 'i full')}</div>`;
}

/** What the sheet's buttons open. @type {Record<string, (...args: any[]) => void>} */
export const CHECKLIST_TOOLS = {
  'checklist-show': (id) => { void showChecklist(id).then((ok) => { redraw(); if (ok) say(bookChecklist(id) ? 'The checklist is on the book' : 'Everything on it is done'); }); },
  'checklist-hide': (id) => { void hideChecklist(id).then((ok) => { redraw(); if (ok) saved('Checklist hidden', () => { void showAgain(id); }); }); },
  'checklist-do': (id, step) => {
    if (step === 'booknet') {
      const entry = bookNetScreen.module()?.bookNetEntry(id);
      if (entry) bookNetScreen.module()?.openBookNetEntry(entry.id); else { tryBookNetAgain(); redraw(); }
    } else if (step === 'website') go(hashOf('page', `website/${id}`));
    else if (step === 'press') go(hashOf('page', `manual/${id}`));
  },
};
/** @param {string} id */
const showAgain = (id) => showChecklist(id).then(redraw);

/** @param {string} id @param {number} qty */
export const phoneLibrarySent = (id, qty) => alone(`library:${id}`, async () => {
  const done = await recordLibraryCopies(id, { qty });
  closeSheet(() => { redraw(); if (done.ok) saved(`${many(qty, 'copy', 'copies')} sent to the library`, () => { void done.undo?.().then(redraw); }); else say('There aren’t that many copies on hand.', { bad: true }); });
});
/** @param {string} id @param {string} step */
export const phoneStepSkip = (id, step) => alone(`skip:${id}`, async () => {
  const ok = await skipStep(id, step);
  delete S.pick[`step:${id}`];
  closeSheet(() => { redraw(); if (ok) saved('Left out for this book', () => { void skipStep(id, step, false).then(redraw); }); });
});
/** @param {string} id @param {string} step */
export const phoneStepBack = (id, step) => alone(`skip:${id}`, async () => { await skipStep(id, step, false); redraw(); });
