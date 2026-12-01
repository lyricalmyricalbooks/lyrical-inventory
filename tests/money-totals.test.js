import { describe, it, expect } from 'vitest';
import { isOpenAuthorExpense, authorExpensesOwed, storesOwedTotals, moneyTotalText } from '../src/lib/money-totals.js';

describe('authorExpensesOwed', () => {
  const state = {
    expenses: [
      { id: 1, amount: 10, currency: 'CAD' },
      { id: 2, amount: '5.25', currency: 'CAD' },
      { id: 3, amount: 4, currency: 'USD' },
      { id: 4, amount: 9, received: true },
      { id: 5, amount: 9, voided: true },
      { id: 6, amount: 9, pendingAuth: true },
      { id: 7, amount: 9, amountUnknown: true },
      { id: 8, amount: 9, ref: 'GRAT-1' },
      { id: 9, amount: -3 },
    ],
  };

  it('counts only open receipts, one total per currency, the book’s first', () => {
    const r = authorExpensesOwed(state, 'CAD');
    expect(r.count).toBe(3);
    expect(r.byCurrency).toEqual([{ code: 'CAD', amount: 15.25 }, { code: 'USD', amount: 4 }]);
    expect(moneyTotalText(r.byCurrency)).toBe('CA$15.25 + US$4.00');
  });

  it('treats a gratuity by its description too', () => {
    expect(isOpenAuthorExpense({ amount: 2, desc: 'Gratuity: gift' })).toBe(false);
    expect(isOpenAuthorExpense(null)).toBe(false);
  });

  it('says nothing is owed for an empty book', () => {
    expect(authorExpensesOwed(undefined, 'CAD')).toEqual({ rows: [], count: 0, byCurrency: [] });
    expect(moneyTotalText([], '—')).toBe('—');
  });
});

describe('storesOwedTotals', () => {
  it('adds only stores that owe, never lets a store in credit cancel another', () => {
    const r = storesOwedTotals([
      { currency: 'CAD', stores: [{ amountOwed: 30 }, { amountOwed: -10 }, { amountOwed: 0 }] },
      { currency: 'cad', stores: [{ amountOwed: 12.5 }] },
      { currency: 'EUR', stores: [{ amountOwed: 40 }] },
    ], 'CAD');
    expect(r.count).toBe(3);
    expect(moneyTotalText(r.byCurrency)).toBe('CA$42.50 + €40.00');
  });
});
