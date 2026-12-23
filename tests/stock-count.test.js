// The year-end stock count: copies on a past day, a count carried back to it,
// and the record that later sales don't change.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { changedSince, countEntry, countTotals, countYear, lineWorth, shelfOn, stockOn, unitCostOf, writtenDownFor } from '../src/lib/stock-count.js';
import { deriveOnHand } from '../src/lib/inventory.js';
import { loadApp, makeBook } from './helpers/load-app.js';

const DAY = '2026-12-31';
const book = { id: 'b', maxPrint: 100, listPrice: 30 };
const sale = (date, qty, more = {}) => ({ date, qty, price: 30, chan: 'Website', ...more });
const make = () => ({
  stock: 0,
  hist: [sale('2026-05-01', 10), sale('2027-01-04', 3), sale('2027-01-05', 9, { voided: true }), sale('2027-01-06', 2, { consignmentLink: true, chan: 'Consignment' }), sale('', 1)],
  ledger: [
    { type: 'Shipment', date: '2026-06-01', qty: 20 }, { type: 'Sale', date: '2026-07-01', qty: 5 },
    { type: 'Shipment', date: '2027-01-02', qty: 6 }, { type: 'Sale', date: '2027-01-06', qty: 2 },
    { type: 'Return', status: 'restocked', date: '2027-01-07', qty: 4 }, { type: 'Return', status: 'written off', date: '2027-01-08', qty: 1 },
    { type: 'Inventory Disposal', date: '2027-01-09', qty: 2 },
  ],
  stores: [{ outstanding: 14 }],
});

describe('stock on a past day', () => {
  it('puts back what left since and takes off what came in since', () => {
    // 100 printed, less 11 sold and 20 delivered by 31 December.
    expect(stockOn(make(), book, DAY)).toEqual({ shelf: 69, shops: 15, author: 0 });
  });

  it('matches what the app showed that day', () => {
    const s = make();
    const then = { ...s, hist: s.hist.filter((h) => h.date <= DAY), ledger: s.ledger.filter((e) => e.date <= DAY) };
    expect(stockOn(s, book, DAY).shelf).toBe(deriveOnHand(then, book));
  });

  it('works for a book with no print run, from its stored count', () => {
    const s = { stock: 4, hist: [sale('2027-01-04', 5, { stockTaken: 3 })], ledger: [], stores: [] };
    expect(stockOn(s, { id: 'b' }, DAY).shelf).toBe(7);
  });

  it('keeps copies with the author apart from the shelf', () => {
    const s = { hist: [sale('2027-01-03', 2, { enteredBy: 'Artist' })], ledger: [], stores: [], authorStock: 8, stockTransfers: [{ date: '2026-03-01', delta: 5 }, { date: '2027-01-02', delta: 5 }] };
    expect(stockOn(s, book, DAY)).toEqual({ shelf: 95, shops: 0, author: 5 });
  });
});

describe('a count made on another day', () => {
  const s0 = () => ({ hist: [], ledger: [], stores: [] });

  it('carries the gap back past sales made since', () => {
    const s = s0(); s.hist.push(sale('2027-01-01', 4));
    const entry = countEntry(s, book, 94, '2027-01-02'); // the app says 96
    expect(shelfOn(s, book, entry, DAY)).toBe(98);
    s.hist.push(sale('2027-01-02', 1), sale('2027-01-10', 7));
    expect(shelfOn(s, book, entry, DAY)).toBe(98);
  });

  it('takes off sales between an early count and the last day', () => {
    const s = s0();
    const entry = countEntry(s, book, 97, '2026-12-28');
    s.hist.push(sale('2026-12-29', 5));
    expect(shelfOn(s, book, entry, DAY)).toBe(92);
  });

  it('does not take a late-typed sale off twice', () => {
    const s = s0();
    const entry = countEntry(s, book, 98, '2027-01-02'); // two copies the app didn't know had sold
    s.hist.push(sale('2026-12-30', 2));                  // typed in afterwards
    expect(shelfOn(s, book, entry, DAY)).toBe(98);
  });
});

describe('what the copies are worth', () => {
  it('shares a print bill over the run, and reads a small figure as one copy', () => {
    expect(unitCostOf({ productionCost: 15000, listPrice: 65 }, 300).cost).toBe(50);
    expect(unitCostOf({ productionCost: 9.5, listPrice: 30 }, 300)).toEqual({ cost: 9.5, total: 9.5, copies: 1 });
  });

  it('has no worth without a cost, and none is needed for no copies', () => {
    expect(lineWorth({ shelf: 3, shops: 0, author: 0 }, null).worth).toBe(null);
    expect(lineWorth({ shelf: 0, shops: 0, author: 0 }, null).worth).toBe(0);
    expect(lineWorth({ shelf: 3, shops: 1, author: 0 }, 0).worth).toBe(0);
    expect(lineWorth({ shelf: 3, shops: 1, author: 1 }, 9.5, 7.5)).toEqual({ copies: 5, worth: 40 });
  });

  it('uses only the write-down of that year', () => {
    const wd = (date, v) => ({ date, inventoryAdjustment: { type: 'section10', bookId: 'b', closingWriteDownCAD: v } });
    expect(writtenDownFor([wd('2025-12-31', 9), wd('2026-12-31', 20), wd('2027-01-01', 50)], 'b', 2026)).toBe(20);
  });

  it('adds up and spots what changed since saving', () => {
    const l = (id, copies, worth) => ({ id, title: id, shelf: copies, shops: 0, author: 0, copies, worth, counted: true });
    expect(countTotals([l('a', 2, 10.1), l('b', 1, 0.2), l('c', 1, null)])).toMatchObject({ copies: 4, worth: 10.3, noCost: 1, counted: 3 });
    expect(changedSince([l('a', 2, 1)], [l('a', 1, 1)])).toEqual([{ id: 'a', title: 'a', was: 2, now: 1 }]);
  });

  it('counts this year from November and last year until then', () => {
    expect([countYear('2026-12-23'), countYear('2027-01-05'), countYear('2027-10-31'), countYear('2027-11-01')]).toEqual([2026, 2026, 2026, 2027]);
  });
});

describe('the Year end tab', () => {
  let app, screen, year;
  const input = (id) => document.getElementById(id);
  const type = (id, value) => { input(id).value = value; input(id).dispatchEvent(new Event('change', { bubbles: true })); };
  const text = () => document.getElementById('yc-root').textContent;
  const press = (name) => document.querySelector(`#yc-root [data-action="yearEnd.${name}"]`).click();

  beforeAll(async () => {
    app = await loadApp({ books: [
      makeBook({ id: 'costed', title: 'Costed Book', currency: 'CA$', listPrice: 30, maxPrint: 100, productionCost: 1000 }),
      makeBook({ id: 'bare', title: 'Bare Book', currency: 'CA$', listPrice: 20, maxPrint: 10, productionCost: 0 }),
    ] });
    screen = await import('../src/features/stock-count.js');
    year = countYear(app.main.today());
  }, 30000);

  beforeEach(async () => {
    await app.resetBook('costed', { hist: [sale(`${year - 1}-06-01`, 10)], ledger: [], stores: [] });
    await app.resetBook('bare', { hist: [sale(`${year - 1}-06-01`, 1)], ledger: [], stores: [] });
    delete app.main.TAX_CENTER.stockCounts;
    delete app.main.TAX_CENTER.stockCountsSaved;
    screen.renderYearEnd({ fresh: true });
  });

  it('asks for a missing cost instead of counting it as nothing', () => {
    expect(text()).toContain('1 book needs a cost');
    type('yc-c-bare', '4');
    expect(text()).toContain('$936.00'); // 90 at $10 and 9 at $4
  });

  it('keeps each count as it is typed, and puts the app’s number back when it is emptied', () => {
    type('yc-n-costed', '88');
    expect(app.main.TAX_CENTER.stockCounts).toMatchObject([{ id: `${year}:costed`, n: 88, was: 90 }]);
    expect(text()).toContain('2 fewer than the app said');
    expect(input('yc-n-costed').value).toBe('88');
    type('yc-n-costed', '');
    expect(app.main.TAX_CENTER.stockCounts).toEqual([]);
  });

  it('refuses half a copy', () => {
    type('yc-n-costed', '3.5');
    expect(app.main.TAX_CENTER.stockCounts).toBeUndefined();
  });

  it('saves the opening stock, which later sales do not change', async () => {
    document.querySelector('#yc-root [data-day="start"]').click();
    type('yc-c-bare', '4');
    type('yc-n-costed', '90');
    const stockBefore = app.main.states.costed.stock;
    press('save');
    await app.settle();
    app.answerConfirm(true);
    await app.settle();
    const saved = app.main.TAX_CENTER.stockCountsSaved[0];
    expect(saved).toMatchObject({ id: String(year - 1), day: `${year - 1}-12-31`, worth: 936, copies: 99 });
    expect(app.main.states.costed.stock).toBe(stockBefore);
    expect(text()).toContain('Later sales don’t change it');
    expect(document.querySelectorAll('#yc-root input')).toHaveLength(0);
    app.main.states.costed.hist.push(sale(`${year}-02-01`, 5));
    screen.renderYearEnd();
    expect(text()).not.toContain('have changed since you saved');
    app.main.states.bare.hist.push(sale(`${year - 1}-12-30`, 5));
    screen.renderYearEnd();
    expect(text()).toContain('Bare Book is now 4, not 9');
    expect(app.main.TAX_CENTER.stockCountsSaved[0].worth).toBe(936);
  });
});
