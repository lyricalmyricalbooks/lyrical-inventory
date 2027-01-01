// A new book's checklist, on its own page: what is done, what is waiting, and the pop-up for the national library's copies.
// What counts as done is lib/book-checklist.js. The phone app's screens (app/phone/checklist.js) use the same steps from here.
import { recordGratuity, voidSale } from '../actions/sales-ledger.js';
import { bookNetScreen } from '../core/lazy-screens.js';
import { switchTab } from '../core/navigation.js';
import { screens } from '../core/screens.js';
import { isAuthor } from '../core/session.js';
import { BOOKS, activeBook, states } from '../core/store.js';
import { registerActions } from '../lib/actions.js';
import { websiteBookUrl } from '../lib/app-switch.js';
import { LIBRARY, LIBRARY_ADDRESS, LIBRARY_FORM, STEP_NAMES, bookSteps, checklistOn, checklistView, libraryCopies, libraryRule } from '../lib/book-checklist.js';
import { withButtonLoading } from '../lib/busy-button.js';
import { today } from '../lib/calendar-day.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { guardScreen } from '../lib/guarded-screen.js';
import { escapeHtml as esc } from '../lib/html.js';
import { closeM, openM } from '../lib/modal.js';
import { fmt, fmtWhole } from '../lib/money.js';
import { isTestBook } from '../lib/test-book.js';
import { showToast } from '../lib/toast.js';
import { saveBookChecklist } from './book-catalogue.js';
import { openEditBookModal } from './book-form.js';
import { openEditBookField } from './todo-actions.js';
import { shopHere, site } from './website-link-state.js';

const cad = (/** @type {number} */ n) => (Number.isInteger(n) ? fmtWhole(n, 'CAD') : fmt(n, 'CAD'));
const ofBook = (/** @type {string | null} */ id) => (id && Object.hasOwn(BOOKS, id) ? BOOKS[id] : null);

// ── What is known ──────────────────────────────────────────────────────────

let asking = false, failed = false;
/** What BookNet's page knows about this book. Its details are read once, and only for a book with a list. @param {string} id */
function bookNetKnown(id) {
  const entry = bookNetScreen.module()?.bookNetEntry(id);
  if (entry !== undefined) return { state: /** @type {const} */ ('known'), entry };
  if (failed) return { state: /** @type {const} */ ('failed') };
  if (navigator.onLine === false) return { state: /** @type {const} */ ('offline') };
  if (!asking) {
    asking = true;
    void bookNetScreen.get().then((m) => m.openBookNetDetails()).catch(() => { failed = true; }).finally(() => { asking = false; dispatchEvent(new Event('website-link-changed')); });
  }
  return { state: /** @type {const} */ ('loading') };
}

/** One book's list as it stands, or null when there is none to show. @param {string | null} id */
export function bookChecklist(id) {
  const book = ofBook(id);
  if (!id || !book || !window.IS_PUBLISHER || isAuthor() || isTestBook(book) || !checklistOn(book)) return null;
  const linked = shopHere() && Array.isArray(site.link.catalog?.linked) ? site.link.catalog.linked : null;
  const view = checklistView(bookSteps({ book, hist: states[id]?.hist, booknet: bookNetKnown(id), linked, money: cad }));
  if (view.finished) { finish(id); return null; }
  // Everything known is done and the rest is still being looked up: it may be finished, so nothing is shown yet.
  return view.todo.length ? view : null;
}
/** Can this book have a list it isn't showing? @param {string | null} id */
export const canShowChecklist = (id) => { const book = ofBook(id); return !!book && !!window.IS_PUBLISHER && !isAuthor() && !isTestBook(book) && !checklistOn(book); };

// ── Changing it ────────────────────────────────────────────────────────────

/** One change after the other: an Undo must not be overtaken by the save it undoes. @type {Promise<any> | null} */
let line = null;
const inTurn = () => line || Promise.resolve();
/** @param {string} id @param {(now: any) => any} change @returns {Promise<boolean>} */
function change(id, change) {
  const run = inTurn().then(() => saveBookChecklist(id, change));
  line = run.catch(() => {});
  return run.then((done) => {
    if (!done.ok) showToast('⚠ That wasn’t saved. Check your connection and try again.', 'err', 5000);
    dispatchEvent(new Event('website-link-changed'));
    return done.ok;
  });
}
/** @type {Set<string>} */
const finishing = new Set();
/** All of it is done: the list goes for good, so a page taken off the website next year doesn't bring it back. @param {string} id */
function finish(id) {
  if (finishing.has(id)) return;
  finishing.add(id);
  line = inTurn().then(() => saveBookChecklist(id, (now) => (now?.on ? { ...now, finished: today() } : now))).catch(() => {}).finally(() => finishing.delete(id));
}
/** @param {string} id @param {string} step @param {boolean} [skip] */
export const skipStep = (id, step, skip = true) => change(id, (now) => {
  const others = (now?.skip || []).filter((/** @type {string} */ s) => s !== step);
  const { finished: _, ...rest } = now || {};
  return { ...rest, on: true, skip: skip ? [...others, step] : others };
});
/** Hidden and shown again, it keeps what was left out. A finished one starts over. @param {string} id */
export const showChecklist = (id) => change(id, (now) => ({ on: true, skip: now?.finished ? [] : now?.skip || [] }));
/** @param {string} id */
export const hideChecklist = (id) => change(id, (now) => ({ ...now, on: false }));

/**
 * The copies are in the post: they come off the stock as given away, which is how the step knows it is done.
 * @param {string} id @param {{ qty: number, date?: string }} sent
 * @returns {Promise<{ ok: boolean, undo?: () => Promise<any> }>}
 */
export async function recordLibraryCopies(id, { qty, date }) {
  const done = await recordGratuity(id, { qty, date, ref: LIBRARY, notes: 'Legal deposit' });
  if (!done.ok) return { ok: false };
  const repaint = () => guardScreen('after-library-copies', () => { screens.renderHist(); screens.updateDash(); });
  repaint();
  return { ok: true, undo: async () => {
    voidSale(id, done.row); repaint();
    await inTurn();
    if (BOOKS[id]?.checklist?.finished) await change(id, ({ finished: _, ...now }) => now);
  } };
}

// ── On the book's page ─────────────────────────────────────────────────────

/** @type {Record<string, string>} */
const ICONS = { isbn: 'pencil', booknet: 'books', website: 'globe', press: 'send', library: 'library' };
const icon = (/** @type {string} */ name) => `<svg class="ic" aria-hidden="true"><use href="#ic-${name}"/></svg>`;

/** @param {import('../lib/book-checklist.js').Step} s @param {boolean} next */
function stepHtml(s, next) {
  const words = `<b>${esc(s.name)}</b><span>${esc(s.words)}</span>`;
  const press = s.press ? `<button type="button" class="btn ${next ? 'gold' : 'sm'}" data-action="checklist.do" data-step="${s.id}"${next ? '' : ` aria-label="${esc(`${s.press}: ${s.name}`)}"`}>${esc((!next && s.short) || s.press)}</button>` : '';
  if (next) return `<li class="is-next"><i>${icon(ICONS[s.id])}</i><div class="nb-go"><div>${words}</div>${press}</div></li>`;
  return `<li class="is-${s.state}"><div class="nb-top"><i>${icon(s.state === 'done' ? 'check' : ICONS[s.id])}</i>${press}</div>${words}</li>`;
}
/** @param {ReturnType<typeof checklistView>} view */
function tileHtml(view) {
  const line = (/** @type {string} */ does, /** @type {string} */ words, step = '') => `<button type="button" class="cl-menu-item" popovertarget="nb-menu" popovertargetaction="hide" ${does}${step ? ` data-step="${step}"` : ''}>${esc(words)}</button>`;
  return `<header><h2>New book checklist</h2><p>${esc(view.says)}</p>
    <button type="button" class="row-more" popovertarget="nb-menu" aria-haspopup="menu" aria-label="More for the new book checklist">⋯</button>
    <div id="nb-menu" class="cl-menu" popover>${view.shown.filter((s) => s.state !== 'done').map((s) => line('data-action="checklist.skip"', `Leave out ${s.name}`, s.id)).join('')}${view.steps.filter((s) => s.chosen).map((s) => line('data-action="checklist.back"', `Bring back ${s.name}`, s.id)).join('')}${line('data-action="checklist.hide"', 'Hide this checklist')}</div></header>
  <ol>${view.shown.map((s) => stepHtml(s, s === view.next)).join('')}</ol>`;
}
export function renderBookChecklist() {
  const tile = $('dash-new-book');
  if (!tile) return;
  const view = bookChecklist(activeBook);
  tile.hidden = !view;
  draw(tile, view ? tileHtml(view) : '');
  const more = $('d-book-more');
  if (more) more.hidden = !window.IS_PUBLISHER || isAuthor();
  const show = $('d-book-more-checklist');
  if (show) show.hidden = !canShowChecklist(activeBook);
}

/** Go and do one step. @param {string} id @param {string} step */
function doStep(id, step) {
  if (step === 'isbn') openEditBookField(id, 'isbn');
  else if (step === 'booknet') { if (failed) { failed = false; renderBookChecklist(); } else void bookNetScreen.call('openBookNetFor', id); }
  else if (step === 'website') {
    const at = bookChecklist(id)?.steps.find((s) => s.id === 'website')?.websiteBookId;
    if (at) window.open(websiteBookUrl(at), 'lm-website-admin', 'noopener'); else switchTab('website');
  } else if (step === 'press') { switchTab('manual'); window.setManualMode?.('gift'); setTimeout(() => $('g-ref')?.focus(), 80); }
  else if (step === 'library') openLibraryCopies(id);
}
export const tryBookNetAgain = () => { failed = false; };

// ── The library's copies ───────────────────────────────────────────────────

/** @param {string} id */
function openLibraryCopies(id) {
  const book = ofBook(id);
  if (!book) return;
  const left = bookChecklist(id)?.steps.find((s) => s.id === 'library')?.left || libraryCopies(book.maxPrint) || 1;
  $('lc-need').textContent = String(left);
  $('lc-rule').textContent = libraryRule(book.maxPrint);
  draw($('lc-address'), LIBRARY_ADDRESS.map(esc).join('<br>'));
  $('lc-form').href = LIBRARY_FORM;
  $('lc-qty').value = String(left);
  $('lc-date').value = today();
  showLibraryStock();
  openM('library-copies');
}
const libraryQty = () => Math.max(1, parseInt($('lc-qty').value, 10) || 1);
/** What the stock will be after it, before it is pressed. */
function showLibraryStock() {
  const here = Number(states[activeBook || '']?.stock) || 0, left = here - libraryQty();
  $('lc-stock').textContent = left < 0 ? `Only ${here} ${here === 1 ? 'copy is' : 'copies are'} on hand.` : `They come off your stock as given away. ${left} will be left.`;
  $('lc-save').disabled = left < 0;
}
/** @param {Event} event */
async function sendLibraryCopies(event) {
  const id = activeBook;
  if (!ofBook(id)) return;
  return withButtonLoading(event, 'Saving…', async () => {
    const qty = libraryQty(), done = await recordLibraryCopies(/** @type {string} */ (id), { qty, date: $('lc-date').value || today() });
    if (!done.ok) { showToast('⚠ Not enough copies on hand', 'warn'); return; }
    closeM('library-copies');
    showToast(`✓ ${qty} ${qty === 1 ? 'copy' : 'copies'} sent to the library`);
  });
}

/** Once, as the app starts. */
export function startBookChecklist() {
  const here = (/** @type {(id: string, step: string) => any} */ run) => (/** @type {HTMLElement} */ el) => {
    for (const menu of document.querySelectorAll('#nb-menu, #d-book-menu')) /** @type {any} */ (menu).hidePopover?.();
    if (ofBook(activeBook)) return run(/** @type {string} */ (activeBook), el.dataset.step || '');
  };
  registerActions({
    'checklist.do': here(doStep),
    'checklist.skip': here(async (id, step) => { if (await skipStep(id, step)) { closeM('library-copies'); showToast(`${STEP_NAMES[/** @type {import('../lib/book-checklist.js').StepId} */ (step)]} left out for this book. Bring it back from ⋯.`); } }),
    'checklist.back': here((id, step) => skipStep(id, step, false)),
    'checklist.show': here(async (id) => { if (await showChecklist(id) && finishing.has(id)) showToast('Everything on the checklist is done for this book'); }),
    'checklist.hide': here(async (id) => { if (await hideChecklist(id)) showToast('Checklist hidden. Bring it back from ⋯ at the top of the book.'); }),
    'checklist.sent': (_el, event) => sendLibraryCopies(event),
    'checklist.qty': () => showLibraryStock(),
    'checklist.editBook': here((id) => openEditBookModal(id)),
  });
  addEventListener('website-link-changed', () => { if ($('tab-dashboard')?.classList.contains('active')) renderBookChecklist(); });
}
