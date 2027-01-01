// A sale queued in an earlier session (or by a tab that has since closed) is
// uploaded by this one, but this screen never showed it. The next sale made
// here must not write over it.
//
// Runs the real save path end to end: saveState / sendWaitingChanges in core/book-saves.js
// and loadBook / saveBook / watchBook in data/firebase/books.js, against an in-memory
// Firestore (tests/helpers/fake-firestore.js).
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createFakeFirestore } from './helpers/fake-firestore.js';
import { loadApp, makeBook } from './helpers/load-app.js';
import { cloud as door } from '../src/data/cloud.js';

const BOOK = 'harbour';
const store = createFakeFirestore();
let app;

const state = () => app.main.states[BOOK];
const ids = list => list.map(h => h.sheetsId).filter(id => id !== 'BASE').sort();
const cloudHist = () => ids(store.read(`books/${BOOK}/data/hist`) || []);
const screenHist = () => ids(state().hist);
const sale = id => ({ num: id, chan: 'Book Fair', qty: 1, price: 20, date: '2026-11-01', cur: 'CAD', notes: '', sheetsId: id });

beforeAll(async () => {
  store.install();
  // The real Firebase-backed functions, kept before the harness swaps them for fakes.
  await import('../src/firebase.js');
  const real = {};
  for (const k of ['saveBook', 'loadBook', 'watchBook', 'baseFor', 'deleteBook']) real[k] = door[k];
  door.moveApp(); door.setBookMoved(BOOK, true); // every record is in the newer storage
  app = await loadApp({ books: [makeBook({ id: BOOK })], overrides: real });
}, 30000);

afterAll(() => store.uninstall());

beforeEach(async () => {
  store.setSilent(false);
  store.setOffline(false);
  // One sale already in the cloud, so every part has a stored document.
  await app.resetBook(BOOK, { hist: [sale('BASE')] });
  // Load the book the way the app does, so the screen is built on the cloud copy.
  await app.main.loadBook(BOOK);
  await app.settle();
});

/** A sale this screen never showed, waiting in the queue (as adopted on start-up). */
function queueUnseenSale(id) {
  const s = JSON.parse(JSON.stringify(state()));
  s.hist.unshift(sale(id));
  app.waiting.syncQueue.push({ bookId: BOOK, state: s, base: door.baseFor(BOOK), ts: Date.now(), qid: `gone-tab#${id}`, adopted: true });
}

describe('a change this screen never showed', () => {
  it('survives the next sale made on this screen', async () => {
    app.setOnline(false);
    queueUnseenSale('S-earlier');
    app.setOnline(true);
    await app.settle(20);
    expect(app.queued()).toHaveLength(0);
    expect(cloudHist()).toEqual(['S-earlier']);

    state().hist.unshift(sale('T-now'));
    await app.main.saveState(BOOK);
    await app.settle(20);

    expect(cloudHist()).toEqual(['S-earlier', 'T-now']);
    expect(screenHist()).toEqual(['S-earlier', 'T-now']);
  });

  it('shows up on screen once it has uploaded', async () => {
    app.setOnline(false);
    queueUnseenSale('S-earlier');
    app.setOnline(true);
    await app.settle(20);
    expect(screenHist()).toEqual(['S-earlier']);
  });

  it('is merged in, not written over, when the cloud moved under the screen', async () => {
    // The cloud (and the live merge base) now hold a sale the screen was not
    // told about: what happens while the live listener stands aside for a
    // queued change. A direct save from this screen must merge with it.
    store.setSilent(true);
    const s = JSON.parse(JSON.stringify(state()));
    s.hist.unshift(sale('S-earlier'));
    await door.saveBook(BOOK, JSON.stringify(s), { base: door.baseFor(BOOK) });
    store.setSilent(false);
    expect(cloudHist()).toEqual(['S-earlier']);

    state().hist.unshift(sale('T-now'));
    await app.main.saveState(BOOK);
    await app.settle(20);
    expect(cloudHist()).toEqual(['S-earlier', 'T-now']);
  });

  it('is kept when the next sale is queued offline instead', async () => {
    store.setSilent(true);
    const s = JSON.parse(JSON.stringify(state()));
    s.hist.unshift(sale('S-earlier'));
    await door.saveBook(BOOK, JSON.stringify(s), { base: door.baseFor(BOOK) });
    store.setSilent(false);

    app.setOnline(false);
    state().hist.unshift(sale('T-now'));
    await app.main.saveState(BOOK);
    app.setOnline(true);
    await app.settle(20);
    expect(app.queued()).toHaveLength(0);
    expect(cloudHist()).toEqual(['S-earlier', 'T-now']);
  });

  // Last: it deletes the book.
  it('a book deleted and re-added under the same id keeps what is entered on its first save', async () => {
    state().authorStock = 4;
    await app.main.saveState(BOOK);
    await app.settle(20);
    expect(store.read(`books/${BOOK}/data/metadata`)?.authorStock).toBe(4);

    const done = app.window.deleteBook(BOOK);
    await app.answerConfirm(true);
    await done;
    await app.settle(20);
    expect(store.docs.has(`books/${BOOK}/data/metadata`)).toBe(false);

    // Added again with the same id, in the same session.
    app.main.BOOKS[BOOK] = makeBook({ id: BOOK });
    app.main.states[BOOK] = app.main.defaultState(app.main.BOOKS[BOOK]);
    app.main.states[BOOK].authorStock = 2;
    await app.main.saveState(BOOK);
    await app.settle(20);
    expect(store.read(`books/${BOOK}/data/metadata`)?.authorStock).toBe(2);
    expect(app.main.states[BOOK].authorStock).toBe(2);
  });
});

describe('a change for a book no longer in the catalogue', () => {
  it('is set aside once the catalogue has loaded, so "changes pending" clears', async () => {
    const s = JSON.parse(JSON.stringify(state()));
    app.setOnline(false);
    app.waiting.syncQueue.push({ bookId: 'gone-book', state: s, base: null, ts: Date.now(), qid: 'gone#1' });
    expect(app.waiting.syncQueue.some(i => i.bookId === 'gone-book')).toBe(true);
    expect(app.waiting.parkSyncItemsForMissingBooks()).toBe(1);
    expect(app.waiting.syncQueue.some(i => i.bookId === 'gone-book')).toBe(false);
    expect(app.queued().some(i => i.bookId === 'gone-book')).toBe(false);
    const parked = JSON.parse(localStorage.getItem('lyrical_parked_sync_v1'));
    expect(parked.map(i => i.bookId)).toContain('gone-book');
    app.setOnline(true);
    await app.settle(20);
    // Nothing brings the deleted book back to the cloud.
    expect(store.read('books/gone-book/data/hist')).toBeFalsy();
  });

  it('leaves changes for books still in the catalogue alone', async () => {
    app.setOnline(false);
    queueUnseenSale('S-kept');
    expect(app.waiting.parkSyncItemsForMissingBooks()).toBe(0);
    expect(app.waiting.syncQueue.some(i => i.bookId === BOOK)).toBe(true);
    app.setOnline(true);
    await app.settle(20);
    expect(cloudHist()).toContain('S-kept');
  });
});

// Two phones saving in the same split second: the other phone's sale lands
// after this one read the cloud but before it wrote. The read and the write
// are one transaction, so the cloud refuses the stale write and the merge runs
// again on the newer copy, keeping both sales.
describe('another phone saving in the same split second', () => {
  it('keeps both sales', async () => {
    store.setSilent(true);
    store.beforeNextCommit(() => {
      const hist = store.read(`books/${BOOK}/data/hist`) || [];
      store.docs.set(`books/${BOOK}/data/hist`, { data: JSON.stringify([sale('P-other-phone'), ...hist]), ts: Date.now() });
    });
    state().hist.unshift(sale('T-this-phone'));
    await app.main.saveState(BOOK);
    await app.settle(20);
    store.setSilent(false);

    expect(cloudHist()).toEqual(['P-other-phone', 'T-this-phone']);
  });
});
