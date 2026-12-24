// The income tax return: the CRA's lines from the app's own sales, stock counts, expenses and author payments.
import { describe, expect, it } from 'vitest';
import { authorPayments, buildIncomeReturn, formLines, incomeCsvRows, lineOf, linesFor } from '../src/lib/income-tax.js';

const sale = (more) => ({ key: 's1', date: '2026-05-01', titles: ['Book'], num: '1', group: 'person', value: 105, recorded: 0, ...more });
const cost = (cat, amount, more) => ({ id: cat, date: '2026-03-01', cat, _cat: cat, desc: cat, currency: 'CAD', amount, baseAmount: amount, ...more });
const run = (more) => buildIncomeReturn({ year: 2026, sales: [], expenses: [], ...more });
const at = (r, no) => formLines(r).find(([n]) => n === no)?.[2];

describe('the cost of books', () => {
  it('counts the print bill through the stock at each end of the year', () => {
    const r = run({ sales: [sale({ value: 3000 })], expenses: [cost('Printing & Production', 5000), cost('Editorial & Proofreading', 400)], stock: { open: 1000, close: 4500 } });
    expect(r).toMatchObject({ l8299: 3000, l8518: 1900, l8519: 1100, profit: 1100 });
    expect(at(r, '8320')).toBe(5000);
    expect(at(r, '8360')).toBe(400);
  });

  it('says a count is missing instead of calling it zero', () => {
    const r = run({ stock: { open: null, close: 0 } });
    expect(at(r, '8300')).toBeNull();
    expect(at(r, '8500')).toBe(0);
    expect(incomeCsvRows(r)).toContainEqual(['8300', 'Stock on 1 January', 'missing']);
  });

  it('leaves out costs that are only on paper, so stock is not counted twice', () => {
    const r = run({ expenses: [cost('Inventory Valuation Adjustment', 90, { inventoryAdjustment: {}, affectsCashFlow: false }), cost('Marketing & Advertising', 12, { gratuity: true }), cost('Other', 5, { deleted: true })] });
    expect(r.lines).toEqual([]);
  });
});

describe('GST/HST', () => {
  const gst = { registered: 'yes', often: 'year' };
  it('comes out of sales and costs once registered', () => {
    const books = { sales: [sale()], expenses: [cost('Travel', 113, { gst: 13 })] };
    expect(run(books)).toMatchObject({ l8000: 105, l9368: 113 });
    expect(run({ ...books, gst })).toMatchObject({ l8000: 100, l9368: 100 });
    expect(run({ ...books, gst: { ...gst, since: '2026-04-01' } })).toMatchObject({ l8000: 100, l9368: 113 });
  });

  it('takes out the tax typed for a group, only for the year and the way of filing in use', () => {
    const own = { '2026-01-12|person': 7, '2025-01-12|person': 3, '2026-01-3|person': 2, '2026-01-12|shops': 9 };
    expect(run({ sales: [sale()], gst: { ...gst, how: { person: 'own' }, own } }).l8000).toBe(98);
  });
});

describe('expenses on their lines', () => {
  it('halves meals for a T2125, and shows them in full with the half to add back on a T2', () => {
    const expenses = [cost('Meals & Entertainment', 100)];
    expect(at(run({ expenses }), '8523')).toBe(50);
    const corp = run({ type: 'corp', expenses });
    expect(at(corp, '8523')).toBe(100);
    expect(corp.mealsBack).toBe(50);
  });

  it('puts each category on the form in use, and follows the owner’s choice', () => {
    expect([lineOf('Artist Royalties', 'sole'), lineOf('Artist Royalties', 'corp'), lineOf('Something new', 'sole')]).toEqual(['9270', '9277', '9270']);
    expect(lineOf('Travel', 'sole', { Travel: '8521' })).toBe('8521');
    expect(lineOf('Artist Royalties', 'sole', { 'Artist Royalties': '9277' })).toBe('9270'); // chosen while on the other form
    const r = run({ expenses: [cost('Other', 40)], map: { Other: 'none' } });
    expect(r).toMatchObject({ l9368: 0, profit: 0 });
    expect(r.leftOut[0].cad).toBe(40);
  });

  it('knows every line once', () => {
    for (const type of ['sole', 'corp']) { const nos = linesFor(type).map(([no]) => no); expect(new Set(nos).size).toBe(nos.length); }
  });

  it('adds the numbers only the owner knows, and never lets a home office make a loss', () => {
    const books = { sales: [sale({ value: 1000 })], expenses: [cost('Home Office', 300)], own: { home: 500, car: 100, equipment: 200 } };
    expect(run(books)).toMatchObject({ l9368: 300, l9369: 700, l9945: 700, homeLater: 100, profit: 0 });
    const corp = run({ ...books, type: 'corp' });
    expect(at(corp, '8910')).toBe(800);
    expect(at(corp, '9368')).toBe(1100);
    expect(corp.profit).toBe(-100);
    expect(run({ own: { home: 50, car: 10 } })).toMatchObject({ l9945: 0, homeLater: 50, profit: -10 });
  });

  it('counts only the year, and says how many amounts wait for a rate', () => {
    const r = run({ sales: [sale(), sale({ date: '2025-12-31' })], expenses: [cost('Travel', 9, { date: '2027-01-01' }), cost('Travel', 80, { currency: 'EUR', baseAmount: null })] });
    expect(r).toMatchObject({ l8000: 105, l9368: 0, waiting: 1 });
    expect(run({ expenses: [cost('Travel', 80, { currency: 'EUR', baseAmount: null })], rates: { EUR_CAD: 1.5 } }).l9368).toBe(120);
  });
});

describe('author payments', () => {
  it('counts what was paid, what was kept against a debt, and a cut let go', () => {
    const books = { b: { title: 'B', author: 'A. Writer', currency: 'CA$' }, e: { title: 'E', currency: '€' }, t: { title: 'Test', currency: 'CA$' } };
    const states = {
      b: { artistPayouts: [{ id: 1, date: '2026-02-01', amount: 60, offsets: [{ amount: 15 }], forgivenCut: 5 }, { id: 2, date: '2026-02-01', amount: 9, voided: true }] },
      e: { artistPayouts: [{ id: 3, date: '2026-02-01', amount: 10 }] }, t: { artistPayouts: [{ id: 4, date: '2026-02-01', amount: 99 }] },
    };
    const payments = authorPayments({ books, states, rates: { EUR_CAD: 1.5 }, skip: (id) => id === 't' });
    expect(payments.map((p) => p.cad)).toEqual([80, 15]);
    expect(at(run({ payments }), '9270')).toBe(95);
  });
});
