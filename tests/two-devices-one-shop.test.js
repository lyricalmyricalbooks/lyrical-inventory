// Two devices change the same shop before either has seen the other: what it owes counts both sales. Runs the real save
// path (saveState in main.js, saveBook in data/firebase/books.js) against an in-memory Firestore.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createFakeFirestore } from './helpers/fake-firestore.js';
import { loadApp, makeBook } from './helpers/load-app.js';
import { cloud as door } from '../src/data/cloud.js';

const BOOK = 'harbour';
const cloud = createFakeFirestore();
let app;
const part = (name) => cloud.read(`books/${BOOK}/data/${name}`);
const clone = (v) => JSON.parse(JSON.stringify(v));
const sale = (id) => ({ id, storeId: 7, storeName: 'Paper Moon', type: 'Sale', date: '2026-11-01', qty: 1, rate: 40, amountDue: 12, paid: 'pending', status: 'pending', notes: '', sheetsId: `c-${id}`, cur: 'CAD' });
const sell = (s, id) => { s.ledger.push(sale(id)); s.stores[0].amountOwed += 12; s.stores[0].sold += 1; };

beforeAll(async () => {
  cloud.install();
  await import('../src/firebase.js');
  const real = {};
  for (const k of ['saveBook', 'loadBook', 'watchBook', 'baseFor', 'deleteBook']) real[k] = door[k];
  door.moveApp(); door.setBookMoved(BOOK, true); // every record is in the newer storage
  app = await loadApp({ books: [makeBook({ id: BOOK })], overrides: real });
}, 30000);
afterAll(() => cloud.uninstall());

describe('one shop, two devices', () => {
  it('owes for the sale each device recorded', async () => {
    await app.resetBook(BOOK, {
      hist: [],
      ledger: [{ id: 1, storeId: 7, storeName: 'Paper Moon', type: 'Shipment', date: '2026-10-01', qty: 10, rate: 40, amountDue: 0, paid: 'n/a', status: 'sent', sheetsId: 'c-1' }],
      stores: [{ id: 7, name: 'Paper Moon', rate: 40, sent: 10, sold: 0, returned: 0, outstanding: 10, amountOwed: 0 }],
    });
    await app.main.loadBook(BOOK);
    await app.settle();

    // The other device's sale reaches the cloud without this screen hearing of it.
    cloud.setSilent(true);
    const other = clone(app.main.states[BOOK]);
    sell(other, 2);
    await door.saveBook(BOOK, JSON.stringify(other), { base: door.baseFor(BOOK) });
    cloud.setSilent(false);

    sell(app.main.states[BOOK], 3);
    await app.main.saveState(BOOK);
    await app.settle(20);

    expect(part('ledger').map((e) => e.id).sort()).toEqual([1, 2, 3]);
    expect(part('stores')[0]).toMatchObject({ amountOwed: 24, sold: 2, outstanding: 8 });
  });
});
