import { describe, expect, it } from 'vitest';
import { completeBook, openBook } from '../src/core/open-book.js';
import { defaultState } from '../src/core/store.js';

const book = /** @type {any} */ ({ id: 'b1', title: 'A', maxPrint: 100, listPrice: 20 });
const sale = (over = {}) => ({ id: 1, num: '#1', chan: 'Website', qty: 3, price: 20, date: '2026-01-02', ...over });

describe('opening a saved book', () => {
  it('a book that was never saved opens empty, with its whole print run on hand', () => {
    expect(openBook(book)).toMatchObject({ stock: 100, sold: 0, hist: [], expenses: [], chStats: {} });
  });

  it('gives a book from an older version every list it lacks, and keeps its records', () => {
    const s = openBook(book, { hist: [sale()], stock: 97 });
    for (const [name, start] of Object.entries(defaultState(book))) expect(s[name], name).toBeTypeOf(typeof start);
    expect(s.hist).toHaveLength(1);
    expect(s.sold).toBe(3);
  });

  it('puts back a list that came out of a merge as nothing', () => {
    const s = completeBook(book, { expenses: null, artistPayouts: undefined, stores: null, chStats: null });
    expect([s.expenses, s.artistPayouts, s.stores, s.chStats]).toEqual([[], [], [], {}]);
  });

  it('never replaces something that is there, however odd, or drops what it does not know', () => {
    const s = completeBook(book, { expenses: { 0: { id: 9 } }, somethingNew: [1] });
    expect(s.expenses).toEqual({ 0: { id: 9 } });
    expect(s.somethingNew).toEqual([1]);
  });

  it('works the figures out from the records, whatever was saved', () => {
    const s = openBook(book, { hist: [sale(), sale({ id: 2, num: '#2', qty: 1, voided: true })], stock: 5, sold: 50, revenue: 9999 });
    expect([s.stock, s.sold, s.revenue]).toEqual([97, 3, 60]);
  });

  it('opening twice changes nothing', () => {
    const once = openBook(book, { hist: [sale()], stores: [{ id: 's', name: 'Shop' }], ledger: [{ id: 'l', storeId: 's', type: 'Shipment', qty: 5 }] });
    const text = JSON.stringify(once);
    expect(JSON.stringify(openBook(book, JSON.parse(text)))).toBe(text);
  });
});
