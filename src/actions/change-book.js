// The one way to change a book's records: a sale, a void, copies to a shop, a payout, an expense.
//
//   changeBook(bookId, 'Sale recorded', (s, book) => { ...change s... });
//
// The change happens completely or not at all. If anything goes wrong inside it, the records go back exactly as they
// were and nothing is saved or sent. When it works, every figure is worked out again from the records, the book is saved
// once, and only then do its rows leave for the Google Sheet (sendRow). A change made inside another one to the same
// book is part of it: one save, and both undone together.
//
// A change that finds it cannot be made answers { ok: false }: everything goes back, and nothing is saved or sent.
// Something outside the records, such as switching off a payment link, waits until the change has worked (afterwards).
//
// A change is made in one go, so look up whatever it needs (an exchange rate, an answer from the owner) before it.
// Nothing here draws: whoever asked for the change redraws the screen afterwards.
import { BOOKS, states } from '../core/store.js';
import { recomputeAfters } from '../core/recompute.js';
import { saveState } from '../core/book-saves.js';
import { syncToSheets } from '../core/sheet-queue.js';

/** @typedef {import('../types/ledger').BookState} BookState */
/** @typedef {import('../types/ledger').Book} Book */

/** The change being made right now, and what is waiting for it to work. @type {{ bookId: string, waiting: (() => any)[] } | null} */
let current = null;

/** @param {string} bookId */
function bookToChange(bookId) {
  // Own keys only: a book id can be a picked or spoken value, and "__proto__" must name no book.
  if (!Object.hasOwn(states, bookId) || !Object.hasOwn(BOOKS, bookId) || !states[bookId] || !BOOKS[bookId]) throw new Error('Unknown book');
  return { s: states[bookId], book: BOOKS[bookId] };
}

/**
 * Remember everything a book holds, and give back a function that puts it all back. The same rows and lists are kept,
 * not copies of them: a screen may be holding one.
 * @param {Record<string, any>} whole
 */
function remember(whole) {
  /** @type {Map<Record<string, any>, any>} */
  const before = new Map();
  const visit = (/** @type {any} */ thing) => {
    if (!thing || typeof thing !== 'object' || before.has(thing)) return;
    before.set(thing, Array.isArray(thing) ? thing.slice() : { ...thing });
    Object.values(thing).forEach(visit);
  };
  visit(whole);
  return () => before.forEach((was, thing) => {
    if (Array.isArray(thing)) { thing.splice(0, thing.length, ...was); return; }
    for (const key of Object.keys(thing)) delete thing[key];
    Object.assign(thing, was);
  });
}

const BOOK_FIGURES = ['stock', 'sold', 'revenue', 'authorStock'];
const CHANNEL_FIGURES = ['txns', 'units', 'revenue'];
const SHOP_FIGURES = ['sent', 'sold', 'returned', 'outstanding', 'amountOwed'];
const ROW_FIGURES = { hist: ['qty', 'price'], ledger: ['qty', 'amountDue'], expenses: ['amount'] };

/** Everything in a book with a count or a sum that is not a number. Once saved, such a figure is lost. @param {any} s */
function withoutNumbers(s) {
  /** @type {Set<any>} */
  const found = new Set();
  const check = (/** @type {any} */ holder, /** @type {string[]} */ figures) => {
    if (figures.some((figure) => typeof holder?.[figure] === 'number' && !Number.isFinite(holder[figure]))) found.add(holder);
  };
  check(s, BOOK_FIGURES);
  Object.values(s.chStats || {}).forEach((totals) => check(totals, CHANNEL_FIGURES));
  (s.stores || []).forEach((/** @type {any} */ shop) => check(shop, SHOP_FIGURES));
  for (const [list, figures] of Object.entries(ROW_FIGURES)) (s[list] || []).forEach((/** @type {any} */ row) => check(row, figures));
  return found;
}

/** What was changed lately, newest first. Only what and when, for a problem report: no names, no amounts. @type {{ what: string, at: number }[]} */
const lately = [];

/** The last few changes in words, such as "Sale recorded 4s ago, Sale voided 2m ago". */
export function lastChanges(now = Date.now()) {
  return lately.slice(0, 5).map(({ what, at }) => {
    const seconds = Math.max(0, Math.round((now - at) / 1000));
    return `${what} ${seconds < 120 ? `${seconds}s` : `${Math.round(seconds / 60)}m`} ago`;
  }).join(', ');
}

/**
 * Do something outside the book's records once the change being made has worked, or right away when there is none.
 * @param {() => any} job
 */
export function afterwards(job) {
  if (current) current.waiting.push(job);
  else job();
}

/** One that goes wrong is reported and stops none of the others: the book is already changed and saved. @param {() => any} job */
function doNow(job) {
  try { job(); } catch (err) { console.error('After a change to a book', err); }
}

/**
 * Send a row to the Google Sheet: once the change being made has worked, or right away when there is none. Give a
 * function when the row holds a figure that is worked out from the records, such as the copies left after a sale.
 * @param {any} row the row, or a function that makes it
 */
export function sendRow(row) {
  afterwards(() => syncToSheets(typeof row === 'function' ? row() : row));
}

/**
 * @template T
 * @param {string} bookId
 * @param {string} what in plain words, such as 'Sale recorded'; never a name or an amount
 * @param {(s: any, book: any) => T} change must do all its work before it returns
 * @returns {{ result: T, saved: Promise<void> }} `saved` settles once the book is in the cloud or waiting on this device
 */
export function changeBook(bookId, what, change) {
  const { s, book } = bookToChange(bookId);
  if (current) {
    if (current.bookId !== bookId) throw new Error(`"${what}" changes a second book in the middle of a change`);
    return { result: change(s, book), saved: Promise.resolve() };
  }
  const putBack = remember(s);
  const brokenBefore = withoutNumbers(s);
  /** @type {{ bookId: string, waiting: (() => any)[] }} */
  const mine = current = { bookId, waiting: [] };
  /** @type {T} */
  let result;
  try {
    result = change(s, book);
    if (typeof /** @type {any} */ (result)?.then === 'function') throw new Error(`"${what}" was still going when it had to be finished`);
    if (/** @type {any} */ (result)?.ok === false) {
      putBack();
      return { result, saved: Promise.resolve() };
    }
    // Looked at before the figures are worked out again, which would hide it. A book that was already broken can still be changed.
    for (const part of withoutNumbers(s)) if (!brokenBefore.has(part)) throw new Error(`"${what}" would have left a count or a sum without a number`);
    recomputeAfters(s, book);
  } catch (err) {
    putBack();
    throw err;
  } finally {
    current = null;
  }
  lately.unshift({ what, at: Date.now() });
  lately.length = Math.min(lately.length, 20);
  const saved = saveState(bookId);
  mine.waiting.forEach(doNow);
  return { result, saved };
}
