// @vitest-environment jsdom
// The one way a book's records change (src/actions/change-book.js): completely or not at all, saved once, and the
// Google Sheet told only when it worked.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const saves = [], sent = [];
vi.mock('../src/core/book-saves.js', () => ({ saveState: async (id) => { saves.push(id); } }));
vi.mock('../src/core/sheet-queue.js', () => ({
  makeEventId: () => `evt-${Math.random()}`,
  syncToSheets: (row) => { sent.push({ ...row, savesBefore: saves.length }); },
}));
vi.mock('../src/core/session.js', () => ({ isAuthor: () => false }));

const { BOOKS, states } = await import('../src/core/store.js');
const { changeBook, lastChanges, sendRow } = await import('../src/actions/change-book.js');
const { correctSale, unvoidSale, voidSale, writeOrderToLedger } = await import('../src/actions/sales-ledger.js');
const { correctStoreEntry, shipToStores, recordStoreSale, voidStoreEntry } = await import('../src/actions/consignment-moves.js');

const emptyBook = () => ({
  stock: 100, sold: 0, revenue: 0, hist: [], expenses: [], invoices: [], artistPayouts: [], artistTransfers: [], chStats: {}, ledger: [],
  stores: [{ id: 1, name: 'Type', rate: 40, sent: 0, sold: 0, returned: 0, outstanding: 0, amountOwed: 0 }, { id: 2, name: 'Flying', rate: 50, sent: 0, sold: 0, returned: 0, outstanding: 0, amountOwed: 0 }],
});

beforeEach(() => {
  saves.length = sent.length = 0;
  for (const id of ['hound', 'zine']) {
    BOOKS[id] = { id, title: `The ${id}`, currency: 'CA$', listPrice: 30, maxPrint: 100 };
    states[id] = emptyBook();
  }
});

describe('a change that works', () => {
  it('is saved once, then its rows leave for the sheet with the figures worked out', () => {
    const row = writeOrderToLedger('hound', { num: '#1', chan: 'Fair', qty: 3, price: 30 });
    expect(states.hound).toMatchObject({ stock: 97, sold: 3, revenue: 90 });
    expect(row.after).toBe(97);
    expect(saves).toEqual(['hound']);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: 'order', num: '#1', total: 90, stockAfter: 97, savesBefore: 1 });
  });

  it('made of several is one save', () => {
    shipToStores('hound', [{ storeId: 1, qty: 5 }, { storeId: 2, qty: 7 }]);
    expect(states.hound.stock).toBe(88);
    expect(states.hound.stores.map((st) => st.outstanding)).toEqual([5, 7]);
    expect(saves).toEqual(['hound']);
    expect(sent.map((r) => r.store)).toEqual(['Type', 'Flying']);
  });

  it('says what was done and when, without names or amounts', () => {
    writeOrderToLedger('hound', { num: '#2', chan: 'Fair', qty: 1, price: 30, notes: 'For a customer' });
    expect(lastChanges(Date.now() + 5000)).toMatch(/^Sale recorded 5s ago/);
    expect(lastChanges()).not.toMatch(/customer|hound|30/);
  });
});

describe('voiding and correcting', () => {
  const sell = () => { const row = writeOrderToLedger('hound', { num: '#1', chan: 'Fair', qty: 3, price: 30 }); saves.length = sent.length = 0; return row; };

  it('a void and its undo are one save each, and the sheet follows', () => {
    const row = sell();
    voidSale('hound', row, { voidedReason: 'Refunded' });
    expect(states.hound).toMatchObject({ stock: 100, sold: 0, revenue: 0 });
    expect(row).toMatchObject({ voided: true, voidedReason: 'Refunded' });
    unvoidSale('hound', row);
    expect(states.hound).toMatchObject({ stock: 97, sold: 3, revenue: 90 });
    expect(row.voidedReason).toBeUndefined();
    expect(saves).toEqual(['hound', 'hound']);
    expect(sent[0]).toMatchObject({ action: 'delete', savesBefore: 1 });
  });

  it('a corrected sale moves the figures once', () => {
    const row = sell();
    correctSale('hound', row, { qty: 5, price: 20 });
    expect(states.hound).toMatchObject({ stock: 95, sold: 5, revenue: 100 });
    expect(row).toMatchObject({ qty: 5, price: 20, after: 95, edited: true });
    expect(saves).toEqual(['hound']);
  });

  it('a corrected shop sale moves what the shop owes', () => {
    shipToStores('hound', [{ storeId: 1, qty: 5 }]);
    const { entry } = recordStoreSale('hound', 1, { qty: 2, amountDue: 36 });
    saves.length = 0;
    correctStoreEntry('hound', entry, { qty: 3 });
    expect(states.hound.stores[0]).toMatchObject({ sold: 3, outstanding: 2, amountOwed: 54 });
    expect(states.hound.revenue).toBe(54);
    expect(saves).toEqual(['hound']);
  });

  it('refuses a row that is not in that book, and changes nothing', () => {
    const row = sell();
    for (const wrong of [() => voidSale('zine', row), () => unvoidSale('zine', row), () => correctSale('zine', row, { qty: 1 }), () => voidSale('hound', null), () => correctStoreEntry('hound', {}, {})]) {
      expect(wrong).toThrow('Unknown');
    }
    expect(row.voided).toBeUndefined();
    expect(saves).toEqual([]);
  });
});

describe('a change that fails', () => {
  it('leaves every record as it was, the very same rows, and saves and sends nothing', () => {
    writeOrderToLedger('hound', { num: '#1', chan: 'Fair', qty: 3, price: 30 });
    const s = states.hound, row = s.hist[0], before = JSON.stringify(s);
    saves.length = sent.length = 0;
    expect(() => changeBook('hound', 'Broken', (book) => {
      book.stock = 1; book.extra = true; delete book.revenue;
      book.hist[0].qty = 50; book.hist.unshift({ num: '#half' }); book.stores.pop();
      sendRow({ type: 'order' });
      throw new Error('the connection to sense was lost');
    })).toThrow('lost');
    expect(states.hound).toBe(s);
    expect(s.hist[0]).toBe(row);
    expect(JSON.stringify(s)).toBe(before);
    expect([saves, sent]).toEqual([[], []]);
  });

  it('takes back the whole of a change made of several', () => {
    expect(() => shipToStores('hound', [{ storeId: 1, qty: 5 }, { storeId: 99, qty: 7 }])).toThrow('Unknown shop');
    expect(states.hound).toEqual(emptyBook());
    expect([saves, sent]).toEqual([[], []]);
  });

  it('is one that leaves a count or a sum without a number', () => {
    expect(() => writeOrderToLedger('hound', { num: '#1', chan: 'Fair', qty: 2, price: NaN })).toThrow('without a number');
    expect(() => recordStoreSale('hound', 1, { qty: 1, amountDue: undefined })).toThrow('without a number');
    expect(states.hound).toEqual(emptyBook());
    expect(saves).toEqual([]);
  });

  it('does not stop the next one', () => {
    expect(() => changeBook('hound', 'Broken', () => { throw new Error('no'); })).toThrow();
    writeOrderToLedger('zine', { num: '#1', chan: 'Fair', qty: 1, price: 10 });
    expect(saves).toEqual(['zine']);
  });
});

describe('what is not allowed', () => {
  it('a book that is not there', () => {
    for (const id of ['nope', '__proto__', 'constructor']) expect(() => changeBook(id, 'x', () => {})).toThrow('Unknown book');
  });
  it('waiting for something halfway, or reaching into a second book', () => {
    expect(() => changeBook('hound', 'Slow', async () => {})).toThrow('still going');
    expect(() => changeBook('hound', 'Two', () => changeBook('zine', 'Other', () => {}))).toThrow('second book');
  });
});

it('a shop sale voided and brought back adds up to the same', () => {
  shipToStores('hound', [{ storeId: 1, qty: 10 }]);
  const { entry } = recordStoreSale('hound', 1, { qty: 4, amountDue: 72 });
  const figures = () => { const { stock, sold, revenue, stores } = states.hound; return JSON.stringify([stock, sold, revenue, stores]); };
  const before = figures();
  voidStoreEntry('hound', entry);
  expect(states.hound).toMatchObject({ sold: 0, revenue: 0 });
  voidStoreEntry('hound', entry, { undo: true });
  expect(figures()).toBe(before);
});
