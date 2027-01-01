// The books and their numbers: one home for the state every screen reads.
//
// Before this module, these lived in main.js, so every screen that needed a
// book had to import main.js — and main.js imports every screen. Screens now
// read them from here, a module that imports nothing, so the shared data no
// longer drags the whole app along with it.
//
// The bindings are `export let`, so importers always see the current value;
// only this module can reassign them, through the setters below. That is
// also where the one invariant lives: BOOK_LIST is always Object.values(BOOKS).

/** @typedef {import('../types/ledger').Book} Book */
/** @typedef {import('../types/ledger').BookState} BookState */

export function isSafeKey(key) {
  return typeof key === 'string' && key.length > 0 && key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
}

/** The catalog, by book id. @type {Record<string, Book>} */
export let BOOKS = Object.create(null);
/** Object.values(BOOKS), kept in step by setBooks / refreshBookList. @type {Book[]} */
export let BOOK_LIST = [];
/** Each book's saved state, by book id. @type {Record<string, BookState>} */
export let states = Object.create(null);
/** The book on screen: a book id, 'all', or null before start-up picks one. @type {string | null} */
export let activeBook = null;

/** Replace the catalog. @param {Record<string, Book>} next */
export function setBooks(next) {
  const safe = Object.create(null);
  if (next && typeof next === 'object') {
    for (const k of Object.keys(next)) {
      if (isSafeKey(k)) safe[k] = next[k];
    }
  }
  BOOKS = safe;
  BOOK_LIST = Object.values(BOOKS);
}

/** After adding, removing or editing entries of BOOKS in place. */
export function refreshBookList() {
  BOOK_LIST = Object.values(BOOKS);
}

/** @param {string | null} bookId */
export function setActiveBook(bookId) {
  if (bookId != null && !isSafeKey(bookId)) return;
  activeBook = bookId;
}

/** A new book's empty state. @param {{maxPrint?: number}} book @returns {BookState} */
export function defaultState(book) {
  return { stock: book.maxPrint || 0, authorStock: 0, stockTransfers: [], sold: 0, revenue: 0, chStats: {}, hist: [], stores: [], ledger: [], doneIds: [], artistTransfers: [], artistPayouts: [], artistReceivables: [], payoutRequests: [], expenses: [], artistPaymentLink: '', invoices: [], invoiceSeq: 0, openCall: [] };
}

/** The on-screen book's state, created empty the first time. @returns {BookState} */
export function getState() {
  if (!isSafeKey(activeBook)) return defaultState(BOOK_LIST[0] || { maxPrint: 0 });
  if (!Object.prototype.hasOwnProperty.call(states, activeBook)) {
    states[activeBook] = defaultState(getBook());
  }
  return states[activeBook];
}

/** The on-screen book, or the first book when none is chosen. @returns {Book} */
export function getBook() {
  return (isSafeKey(activeBook) && Object.prototype.hasOwnProperty.call(BOOKS, activeBook))
    ? BOOKS[activeBook]
    : BOOK_LIST[0];
}

/**
 * Run `fn` as if `bookId` were on screen. The void/unvoid Sheets sync names
 * the on-screen book, so a sale on another book points it there first.
 * @param {string} bookId @param {() => void} fn
 */
export function withActiveBook(bookId, fn) {
  if (bookId != null && !isSafeKey(bookId)) return;
  const prev = activeBook;
  activeBook = bookId;
  try { fn(); } finally { activeBook = prev; }
}

// ── Change notices ────────────────────────────────────────────────────────
// "This book changed" and "the cloud now holds this book", announced once by
// the code that knows, so the things that follow a change (the header counts,
// the Google Sheet, the website's stock) subscribe instead of every action
// having to remember to call each of them by hand.
//
//   book-changed  { bookId, source: 'local' | 'remote' }
//                 A change on this device is being saved (saveState), or
//                 another device's change has just replaced this device's copy.
//   book-saved    { bookId }
//                 The cloud confirmed it holds this book as this device has it.
const bookEvents = new EventTarget();

/** @param {string} bookId @param {'local' | 'remote'} [source] */
export function announceBookChanged(bookId, source = 'local') {
  bookEvents.dispatchEvent(new CustomEvent('book-changed', { detail: { bookId, source } }));
}

/** @param {string} bookId */
export function announceBookSaved(bookId) {
  bookEvents.dispatchEvent(new CustomEvent('book-saved', { detail: { bookId } }));
}

/**
 * Subscribe to a change notice. A listener that throws is reported and the
 * others still run, so one broken screen can't stop the sheet sync.
 * @param {'book-changed' | 'book-saved'} type
 * @param {(detail: { bookId: string, source?: 'local' | 'remote' }) => void} fn
 * @returns {() => void} unsubscribe
 */
export function onBookEvent(type, fn) {
  const listener = (e) => {
    try { fn(/** @type {CustomEvent} */ (e).detail); } catch (err) { console.error(`[${type}] listener failed`, err); }
  };
  bookEvents.addEventListener(type, listener);
  return () => bookEvents.removeEventListener(type, listener);
}

export function getAllStores() {
  const stores = [];
  const seenIds = new Set();
  Object.values(states).forEach(s => {
    if (s && Array.isArray(s.stores)) {
      s.stores.forEach(st => {
        if (!seenIds.has(st.id)) {
          seenIds.add(st.id);
          stores.push(st);
        }
      });
    }
  });
  return stores;
}
