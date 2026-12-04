// A book whose sales history outgrows one cloud record (Firestore's 1 MiB)
// keeps saving: the history is stored in pieces and read back whole.
//
// Runs the real save path end to end (saveState in main.js, _fbSave / _fbLoad
// / _fbWatch in firebase.js) against an in-memory Firestore.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createFakeFirestore } from './helpers/fake-firestore.js';
import { loadApp, makeBook } from './helpers/load-app.js';
import { CHUNKED, ONE_RECORD_BYTES, textsFromDocs, utf8Bytes } from '../src/lib/stored-chunks.js';

const BOOK = 'harbour';
const store = createFakeFirestore();
let app;
let kept; // the real firebase.js functions, kept before the harness swaps in fakes

// A website order with its shipping details, about 600 bytes stored.
const webRow = (id) => ({
  num: `#WEB-${id}`, chan: 'Website', qty: 1, price: 40, date: '2026-10-01', notes: 'Café order',
  shipName: 'Rae Example', shipAddr1: '123 Long Street Name', shipCity: 'Toronto', shipProvince: 'ON',
  shipPostal: 'M5V 2T6', shipCountry: 'Canada', shippingPaid: 12.5, subtotal: 40, taxPaid: 5.2,
  totalPaid: 57.7, shippingMethod: 'Expedited Parcel', enteredBy: 'Publisher', cur: 'CAD',
  sheetsId: `web-${id}`, recordedAt: '2026-10-01T12:00:00.000Z',
});
// Past 1 MiB of history: about 2,500 website orders.
const bigHistory = (n = 2500) => Array.from({ length: n }, (_, i) => webRow(i));

const dataDocs = () => [...store.docs.entries()]
  .filter(([path]) => path.startsWith(`books/${BOOK}/data/`))
  .map(([path, fields]) => ({ id: path.split('/').pop(), fields }));
const docIds = () => dataDocs().map(d => d.id).sort();
const cloudHist = () => JSON.parse(textsFromDocs(dataDocs()).hist);
const histHead = () => store.docs.get(`books/${BOOK}/data/hist`);

beforeAll(async () => {
  store.install();
  await import('../src/firebase.js');
  kept = { save: window._fbSaveBackupSnapshot, load: window._fbLoadBackupSnapshot, del: window._fbDeleteBackupSnapshot, publish: window._fbPublishWebsiteLink };
  const real = {};
  for (const k of ['_fbSave', '_fbLoad', '_fbWatch', '_fbBaseFor', '_fbDeleteBook']) real[k] = window[k];
  app = await loadApp({ books: [makeBook({ id: BOOK })], overrides: real });
}, 30000);

afterAll(() => store.uninstall());

beforeEach(async () => {
  store.setSilent(false);
  store.setOffline(false);
  store.docs.clear();
  await app.resetBook(BOOK, { hist: [webRow('base')] });
});

describe('a sales history bigger than one cloud record', () => {
  it('saves in pieces that each fit, and reads back exactly', async () => {
    const hist = bigHistory();
    expect(utf8Bytes(JSON.stringify(hist))).toBeGreaterThan(ONE_RECORD_BYTES);
    await app.resetBook(BOOK, { hist });

    expect(histHead()).toMatchObject({ data: CHUNKED });
    expect(histHead().chunks).toBeGreaterThan(1);
    for (const { id, fields } of dataDocs()) {
      expect(utf8Bytes(JSON.stringify(fields)), id).toBeLessThan(1024 * 1024);
    }
    expect(cloudHist()).toEqual(hist);

    const loaded = JSON.parse(await window._fbLoad(BOOK));
    expect(loaded.hist).toEqual(hist);
  }, 30000);

  it('takes the next sale like any other book', async () => {
    await app.resetBook(BOOK, { hist: bigHistory() });
    await app.main.loadBook(BOOK);
    await app.settle();
    app.main.states[BOOK].hist.unshift(webRow('new'));
    await app.main.saveState(BOOK);
    await app.settle(20);
    const hist = cloudHist();
    expect(hist).toHaveLength(2501);
    expect(hist[0].sheetsId).toBe('web-new');
  }, 30000);

  it('merges another device\'s sale that lands while this one saves, instead of writing over it', async () => {
    await app.resetBook(BOOK, { hist: bigHistory() });
    await app.main.loadBook(BOOK);
    await app.settle();
    // Another device adds a sale between this save's read and its commit.
    store.beforeNextCommit(async () => {
      const theirs = cloudHist();
      theirs.unshift(webRow('other-device'));
      const { writesFor } = await import('../src/lib/stored-chunks.js');
      const old = histHead().chunks;
      const { sets, deletes } = writesFor('hist', JSON.stringify(theirs), { oldChunks: old });
      sets.forEach(([id, fields]) => store.docs.set(`books/${BOOK}/data/${id}`, fields));
      deletes.forEach(id => store.docs.delete(`books/${BOOK}/data/${id}`));
    });
    app.main.states[BOOK].hist.unshift(webRow('this-device'));
    await app.main.saveState(BOOK);
    await app.settle(20);
    const ids = cloudHist().map(h => h.sheetsId);
    expect(ids).toContain('web-other-device');
    expect(ids).toContain('web-this-device');
    expect(ids).toHaveLength(2502);
  }, 30000);

  it('goes back to one record, leaving no stray pieces, once the history is small again', async () => {
    await app.resetBook(BOOK, { hist: bigHistory() });
    expect(docIds().some(id => id.startsWith('hist@'))).toBe(true);
    app.main.states[BOOK].hist = [webRow('only')];
    await app.main.saveState(BOOK);
    await app.settle(20);
    expect(docIds().some(id => id.startsWith('hist@'))).toBe(false);
    expect(histHead()).toMatchObject({ chunks: 0 });
    expect(cloudHist().map(h => h.sheetsId)).toEqual(['web-only']);
  }, 30000);

  it('refuses to load a history with a piece missing rather than showing half of it', async () => {
    await app.resetBook(BOOK, { hist: bigHistory() });
    store.docs.delete(`books/${BOOK}/data/hist@2`);
    await expect(window._fbLoad(BOOK)).rejects.toThrow(/Piece 2 of/);
  }, 30000);

  it('removes every piece when the book is deleted', async () => {
    await app.resetBook(BOOK, { hist: bigHistory() });
    await window._fbDeleteBook(BOOK);
    expect(docIds()).toEqual([]);
  }, 30000);
});

describe('a system backup bigger than one cloud record', () => {
  const snapshot = { version: '2.6', states: { [BOOK]: { hist: bigHistory(3000) } } };

  it('saves in pieces, reads back whole, and deletes every piece', async () => {
    const real = kept;
    const was = window._useFirestoreGlobal;
    window._useFirestoreGlobal = () => true;
    try {
      await real.save('sb-1', snapshot);
      const ids = [...store.docs.keys()].filter(k => k.startsWith('backups/')).sort();
      expect(ids.length).toBeGreaterThan(2);
      expect(store.docs.get('backups/sb-1')).toMatchObject({ data: CHUNKED });
      expect(await real.load('sb-1')).toEqual(snapshot);
      await real.del('sb-1');
      expect([...store.docs.keys()].filter(k => k.startsWith('backups/'))).toEqual([]);
    } finally {
      window._useFirestoreGlobal = was;
    }
  }, 30000);
});

describe('the website link for a book whose history is in pieces', () => {
  it('still reads the book and publishes its stock count', async () => {
    await app.resetBook(BOOK, { hist: bigHistory(), stock: 40 });
    expect(histHead().chunks).toBeGreaterThan(1);
    store.docs.set('settings/catalog', { data: JSON.stringify({ [BOOK]: { title: 'Harbour Lights', price: 40 } }) });
    const auth = globalThis.__firebaseStub.auth;
    const was = { user: auth.currentUser, pub: window.IS_PUBLISHER, global: window._useFirestoreGlobal };
    auth.currentUser = { email: 'publisher@example.com' };
    window.IS_PUBLISHER = true;
    window._useFirestoreGlobal = () => true;
    try {
      const res = await kept.publish({ bookIds: [BOOK] });
      expect(res.unavailable).toEqual([]);
      expect(res.feeds).toBe(1);
      expect(store.docs.get(`websiteStockFeed/${BOOK}`)).toBeTruthy();
    } finally {
      auth.currentUser = was.user;
      window.IS_PUBLISHER = was.pub;
      window._useFirestoreGlobal = was.global;
    }
  }, 30000);
});
