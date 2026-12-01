import { describe, it, expect } from 'vitest';
import { searchMoneyRecords, typedAmount } from '../src/lib/money-search.js';

const businessExpenses = [
  { id: 1, desc: 'Staples, packing tape', cat: 'Office Supplies', amount: 23.5, currency: 'CAD', date: '2026-11-12' },
  { id: 2, desc: 'Shopify plan', amount: 39, currency: 'USD', date: '2026-11-01', ref: 'stripe-billing:2026:USD' },
];
const books = [{
  id: 'hound', title: 'Hound',
  state: {
    currency: 'CAD',
    expenses: [{ id: 5, desc: 'Printing proofs', amount: 80, currency: 'CAD', date: '2026-10-02' }, { id: 6, desc: 'Staples run', amount: 4, pendingAuth: true }],
    invoices: [{ id: 'inv-a', num: 'INV-0042', storeName: 'Bookshop & Café', total: 120, currency: 'CA$', status: 'sent', date: '2026-11-03' }],
    hist: [
      { id: 's1', num: 'ST-9001', chan: 'Direct', qty: -1, price: 23.5, sheetsId: 'stripe-ch_1', date: '2026-11-20' },
      { id: 's2', num: 'POS-1', chan: 'Event', qty: -1, price: 23.5, date: '2026-11-21', notes: 'sold to staples staff' },
      { num: 'ART-1', artistPending: true, price: 23.5, qty: -1 },
    ],
  },
}];

describe('typedAmount', () => {
  it('reads amounts as people type them', () => {
    expect(typedAmount('23.50')).toBe(23.5);
    expect(typedAmount('$23.5')).toBe(23.5);
    expect(typedAmount('CA$ 1,204.00')).toBe(1204);
    expect(typedAmount('23,50')).toBe(23.5);
    expect(typedAmount('staples')).toBeNull();
    expect(typedAmount('0')).toBeNull();
  });
});

describe('searchMoneyRecords', () => {
  it('finds expenses by shop, book expenses by description, and leaves submissions out', () => {
    const r = searchMoneyRecords('staples', { businessExpenses, books });
    expect(r.expenses.map(e => e.ref)).toEqual([{ to: 'ledger', src: 'businessExpense', id: '1' }]);
    expect(r.expenses[0].sub).toBe('Business expense · Nov 12 · CAD23.50');
    // A word in a sale's note doesn't make the sale a match.
    expect(r.sales).toEqual([]);
    expect(searchMoneyRecords('printing', { books }).expenses[0].ref).toEqual({ to: 'bookExpense', book: 'hound', id: '5' });
  });

  it('finds an invoice by number or customer', () => {
    expect(searchMoneyRecords('0042', { books }).invoices[0].ref).toEqual({ to: 'invoice', id: 'inv-a' });
    const byShop = searchMoneyRecords('bookshop', { books }).invoices[0];
    expect(byShop.title).toBe('Invoice INV-0042 · Bookshop & Café');
    expect(byShop.sub).toBe('Not paid yet · Nov 3 · CA$120.00');
  });

  it('finds an amount across expenses and card sales, not other sales', () => {
    const r = searchMoneyRecords('23.50', { businessExpenses, books });
    expect(r.expenses.map(e => e.ref.id)).toEqual(['1']);
    expect(r.sales.map(s => s.ref)).toEqual([{ to: 'sale', book: 'hound', id: 's1' }]);
  });

  it('finds a sale by its number, and ignores one-letter searches', () => {
    expect(searchMoneyRecords('st-90', { books }).sales[0].title).toBe('Sale ST-9001 · Hound');
    expect(searchMoneyRecords('s', { businessExpenses, books })).toEqual({ expenses: [], invoices: [], sales: [] });
  });
});
