import { describe, expect, it } from 'vitest';
import { planBoxes } from '../src/lib/shop-topup.js';

const NOW = new Date('2026-12-31T12:00:00');
const row = (type, qty, date, over = {}) => ({ type, qty, date, storeName: 'Driftwood Books', amountDue: type === 'Sale' ? 10 : 0, status: 'paid', ...over });
const book = (ledger, over = {}) => ({ stock: 51, stores: [{ id: 1, name: 'Driftwood Books' }], ledger, invoices: [], ...over });
const plan = (harbour, over = {}) => planBoxes({ books: [{ id: 'harbour', title: 'Harbour Lights' }, { id: 'meadow', title: 'Meadow Hymns' }], states: { harbour, all: harbour, ...over.states }, now: NOW, ...over.rest });
// 7 sent 60 days ago, 6 sold: 3 a month, one left.
const selling = [row('Shipment', 7, '2026-11-01'), row('Sale', 3, '2026-11-20'), row('Sale', 3, '2026-12-20')];

describe('the next box for a shop', () => {
  it('fills up to two months of sales', () => {
    const { boxes } = plan(book(selling));
    expect(boxes).toHaveLength(1);
    expect(boxes[0]).toMatchObject({ store: 'Driftwood Books', copies: 5, sold: 6, books: [{ bookId: 'harbour', left: 1, qty: 5, withYou: 51 }] });
    expect(boxes[0].books[0].pace).toBeCloseTo(3);
  });
  it('puts two books for one shop in one box, whatever the capitals', () => {
    const meadow = book(selling.map(r => ({ ...r, storeName: 'driftwood books' })), { stores: [{ id: 9, name: 'DRIFTWOOD BOOKS' }] });
    const { boxes } = plan(book(selling), { states: { meadow } });
    expect(boxes.map(b => [b.copies, b.books.map(x => x.storeId)])).toEqual([[10, [1, 9]]]);
  });
  it('offers nothing to a shop with enough left, one that barely sells, or one whose rows don’t add up', () => {
    expect(plan(book([row('Shipment', 12, '2026-11-01'), ...selling.slice(1)])).boxes).toEqual([]);
    expect(plan(book([row('Shipment', 2, '2026-11-01'), row('Sale', 1, '2026-12-01')])).boxes).toEqual([]);
    expect(plan(book([row('Shipment', 4, '2026-11-01'), ...selling.slice(1)])).boxes).toEqual([]);
    expect(plan(book([row('Shipment', 6, '2025-01-01'), row('Sale', 5, '2025-02-01')])).boxes).toEqual([]);
  });
  it('counts returns and leaves out voided rows', () => {
    expect(plan(book([row('Shipment', 12, '2026-11-01'), row('Return', 5, '2026-12-01'), ...selling.slice(1)])).boxes[0].copies).toBe(5);
    expect(plan(book([...selling.slice(0, 2), row('Sale', 3, '2026-12-20', { voided: true })])).boxes).toEqual([]);
  });
  it('never offers more copies than there are, and shares them out fastest shop first', () => {
    expect(plan(book(selling, { stock: 3 })).boxes[0].copies).toBe(3);
    expect(plan(book(selling, { stock: 0 })).boxes).toEqual([]);
    const fast = [row('Shipment', 13, '2026-11-01'), row('Sale', 12, '2026-12-20')].map(r => ({ ...r, storeName: 'Blue Heron' }));
    const { boxes } = plan(book([...selling, ...fast], { stock: 13, stores: [{ id: 1, name: 'Driftwood Books' }, { id: 2, name: 'Blue Heron' }] }));
    expect(boxes.map(b => [b.store, b.copies])).toEqual([['Blue Heron', 11], ['Driftwood Books', 2]]);
  });
  it('holds the box of a shop more than 60 days late, by its invoice when there is one', () => {
    const owing = date => [...selling, row('Sale', 0, date, { status: 'pending' })];
    expect(plan(book(owing('2026-10-02'))).boxes).toHaveLength(1);        // due 1 Nov, 60 days
    expect(plan(book(owing('2026-10-01')))).toMatchObject({ boxes: [], late: [{ store: 'Driftwood Books', days: 61 }] });
    const billed = [...selling, row('Sale', 0, '2026-09-01', { status: 'pending', invoiceId: 7 })];
    expect(plan(book(billed, { invoices: [{ id: 7, dueDate: '2026-12-15' }] })).boxes).toHaveLength(1);
  });
  it('stays away after “Not this time” until the shop sells more', () => {
    expect(plan(book(selling), { rest: { notNow: { 'driftwood books': 6 } } }).boxes).toEqual([]);
    expect(plan(book(selling), { rest: { notNow: { 'driftwood books': 5 } } }).boxes).toHaveLength(1);
  });
});
