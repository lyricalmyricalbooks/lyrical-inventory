import { describe, it, expect } from 'vitest';
import { monthMoney } from '../src/lib/month-money.js';
import { salesForDay } from '../src/lib/today-summary.js';

const books = [
  {
    id: 'a', title: 'A', currency: 'CAD',
    state: {
      hist: [
        { num: '1', chan: 'Direct', qty: 2, price: 10, date: '2026-12-01' },
        { num: '2', chan: 'Direct', qty: 1, price: 10, date: '2026-11-30' },
        { num: '3', chan: 'Direct', qty: 1, price: 10, date: '2026-12-02', voided: true },
      ],
      expenses: [{ id: 1, amount: 15, currency: 'CAD', date: '2026-12-03' }, { id: 2, amount: 5, date: '2026-12-03', pendingAuth: true }],
      stores: [{ amountOwed: 30 }, { amountOwed: -5 }],
      invoices: [
        { id: 'i1', status: 'sent', total: 50, currency: 'CA$', currencyCode: 'CAD' },
        { id: 'i2', status: 'paid', total: 70 },
        { id: 'i3', status: 'draft', total: 20 },
      ],
    },
  },
  { id: 'b', title: 'B', currency: 'EUR', state: { hist: [{ num: '9', chan: 'Website', qty: 1, price: 18, date: '2026-12-05' }], stores: [], expenses: [] } },
];

describe('monthMoney', () => {
  const r = monthMoney({ books, month: '2026-12', businessExpenses: [{ id: 7, amount: 40, currency: 'USD', date: '2026-12-02' }, { id: 8, amount: 9, date: '2026-11-02' }] });

  it('counts this month’s sales per currency, as the Today strip does', () => {
    expect(r.sold).toEqual({ byCurrency: [{ code: 'CAD', amount: 20 }, { code: 'EUR', amount: 18 }], sales: 2, units: 3 });
  });

  it('adds business and book costs dated this month, submissions left out', () => {
    expect(r.spent).toEqual({ byCurrency: [{ code: 'CAD', amount: 15 }, { code: 'USD', amount: 40 }], count: 2 });
  });

  it('says what is still owed: stores, sent invoices, author receipts', () => {
    expect(r.stores).toEqual({ byCurrency: [{ code: 'CAD', amount: 30 }], count: 1, books: ['a'] });
    expect(r.invoices).toEqual({ byCurrency: [{ code: 'CAD', amount: 50 }], count: 1, items: [{ id: 'i1', bookId: 'a' }] });
    expect(r.authors).toEqual({ byCurrency: [{ code: 'CAD', amount: 15 }], count: 1, books: ['a'] });
  });

  it('leaves the day count as it was', () => {
    expect(salesForDay([{ id: 'a', hist: books[0].state.hist }], '2026-12-01')).toEqual({ sales: 1, units: 2, totals: { CAD: 20 } });
  });
});
