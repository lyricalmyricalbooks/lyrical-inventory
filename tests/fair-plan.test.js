import { describe, it, expect } from 'vitest';
import {
  comeHome, copyPlan, countBack, fairDates, fairOnDay, fairPhase, fairSales, goingIds, lastFair, newPlan, normalizePlan, packWarnings,
  pickPlan, plansFromDoc, plansFromPresets, plansToDoc, soldLastTime, suggestCopies, tripsToPlan,
} from '../src/lib/fair-plan.js';
import { mergeSettingDoc } from '../src/lib/merge-state.js';

const plan = (over = {}) => newPlan({ id: 'f1', name: 'Zine Fair', start: '2027-01-15', end: '2027-01-17', currency: 'CAD', ...over });
const row = (date, qty, over = {}) => ({ id: Date.parse(`${date}T12:00:00Z`) + qty, chan: 'Book Fair', date, qty, num: 'POS-1', price: 20, rev: 20 * qty, currency: 'CAD', notes: 'Cash', ...over });

describe('a plan is always usable', () => {
  it('turns down nonsense and repairs the rest', () => {
    expect(normalizePlan(null)).toBeNull();
    expect(normalizePlan({ name: 'no id' })).toBeNull();
    const p = normalizePlan({ id: 1, start: '2027-01-15', end: '2027-01-01', currency: 'cad', float: 'x', books: { a: { qty: '4.9', price: '20' }, b: { qty: -2 } }, sheets: { tallyCols: 900 } });
    expect(p).toMatchObject({ id: '1', end: '2027-01-15', currency: 'CAD', float: 0, books: { a: { qty: 4, price: 20 } } });
    expect(p.books.b).toBeUndefined();
    expect(p.sheets.tallyCols).toBe(30);
  });

  it('keeps only secure pay links', () => {
    const p = normalizePlan({ id: 'x', links: { a: { price: 20, currency: 'CAD', url: 'https://buy.example/a' }, b: { price: 20, url: 'javascript:alert(1)' } } });
    expect(Object.keys(p.links)).toEqual(['a']);
  });

  it('survives the trip to the shared record and back', () => {
    const p = plan({ books: { a: { qty: 3, price: 18 } }, extras: [{ id: 'x1', title: 'Guest zine', qty: 2 }] });
    expect(plansFromDoc(plansToDoc([p]))).toEqual([p]);
  });

  it('keeps both devices\' edits when they meet', () => {
    const base = plan({ books: { a: { qty: 3 }, b: { qty: 1 } } });
    const phone = structuredClone(base); phone.checks[0].done = true;
    const desk = structuredClone(base); desk.books.a.qty = 9;
    const json = (p) => JSON.stringify(plansToDoc([p]));
    const [merged] = plansFromDoc(mergeSettingDoc(json(base), json(desk), plansToDoc([phone])).value);
    expect(merged.books.a.qty).toBe(9);
    expect(merged.checks[0].done).toBe(true);
  });
});

describe('which fair, and when', () => {
  it('counts down, counts the days and knows when it is over', () => {
    expect(fairPhase(plan(), '2027-01-05')).toEqual({ phase: 'before', days: 10 });
    expect(fairPhase(plan(), '2027-01-16')).toMatchObject({ phase: 'during', dayNo: 2, of: 3 });
    expect(fairPhase(plan(), '2027-01-18')).toEqual({ phase: 'after', days: 1 });
    expect(fairOnDay([plan({ name: '' })], '2027-01-16')).toBeNull();
  });

  it('opens on today\'s fair, then the next one, then the one just finished', () => {
    const now = plan(), next = plan({ id: 'f2', start: '2027-02-10', end: '2027-02-11' });
    expect(pickPlan([next, now], '2027-01-16').id).toBe('f1');
    expect(pickPlan([next, now], '2027-01-20').id).toBe('f2');
    expect(pickPlan([now], '2027-01-20').id).toBe('f1');
    expect(pickPlan([now], '2027-03-20')).toBeNull();
    expect(pickPlan([next, now], '2027-01-16', 'f2').id).toBe('f2');
  });

  it('writes the dates the short way', () => {
    expect(fairDates('2027-01-15', '2027-01-17')).toBe('15 to 17 January 2027');
    expect(fairDates('2027-01-31', '2027-02-01', '2027-01-01')).toBe('31 January to 1 February');
    expect(fairDates('2027-01-15', '2027-01-15')).toBe('15 January 2027');
    expect(fairDates('', '')).toBe('');
  });

  it('offers only coming trips that have no fair yet', () => {
    const trips = [{ id: 1, name: 'Past', startDate: '2026-01-01', endDate: '2026-01-02' }, { id: 2, name: 'zine fair', startDate: '2027-01-15' }, { id: 3, name: 'New York', startDate: '2027-04-01' }];
    expect(tripsToPlan(trips, [plan()], '2027-01-01').map((t) => t.id)).toEqual([3]);
  });
});

describe('copies', () => {
  it('suggests a little more than last time, never more than there are', () => {
    expect(suggestCopies({ sold: 8, onHand: 50 })).toBe(10);
    expect(suggestCopies({ sold: 8, onHand: 3 })).toBe(3);
    expect(suggestCopies({ sold: null, onHand: null })).toBe(10);
    expect(suggestCopies({ sold: 0, onHand: 40 })).toBe(5);
  });

  it('warns about packing too many, running short and forgetting a seller', () => {
    const w = packWarnings([
      { title: 'A', qty: 9, onHand: 4, sold: 1 }, { title: 'B', qty: 2, onHand: 2, sold: 7 }, { title: 'C', qty: 0, onHand: 9, sold: 5 }, { title: 'D', qty: 3, onHand: 9, sold: 2 },
    ]);
    expect(w.map((x) => [x.kind, x.title])).toEqual([['over', 'A'], ['short', 'B'], ['missing', 'C']]);
  });

  it('lists every book until something is packed', () => {
    expect(goingIds(plan(), ['a', 'b'])).toEqual(['a', 'b']);
    expect(goingIds(plan({ books: { b: { qty: 1 } } }), ['a', 'b'])).toEqual(['b']);
  });

  it('copies an earlier fair, with prices only in the same currency', () => {
    const from = plan({ id: 'old', float: 150, books: { a: { qty: 4, price: 20 } }, checks: [{ id: 'c', group: 'Paper', label: 'Pens', done: true }] });
    expect(copyPlan(plan(), from)).toMatchObject({ id: 'f1', float: 150, books: { a: { qty: 4, price: 20 } }, checks: [{ label: 'Pens', done: false }] });
    expect(copyPlan(plan({ currency: 'EUR' }), from)).toMatchObject({ float: 0, currency: 'EUR', books: { a: { qty: 4, price: null } } });
  });
});

describe('what sold and what comes home', () => {
  const books = [{ id: 'a', title: 'A', hist: [row('2027-01-15', 2), row('2027-01-16', 1), row('2027-01-16', 5, { voided: true }), row('2027-01-16', 4, { chan: 'Website' })] }];

  it('counts the register\'s sales for the fair\'s days, cash apart', () => {
    const s = fairSales(books, '2027-01-15', '2027-01-17');
    expect(s).toMatchObject({ copies: 3, sales: 2, byBook: { a: 3 }, totals: { CAD: 60 }, cash: { CAD: 60 } });
    expect(fairSales(books, '', '')).toMatchObject({ copies: 0 });
  });

  it('says how many should be left, and when more sold than were packed', () => {
    const s = fairSales(books, '2027-01-15', '2027-01-17');
    expect(comeHome(plan({ books: { a: { qty: 10 } } }), s, () => 'A')).toEqual([{ id: 'a', title: 'A', packed: 10, sold: 3, left: 7, over: 0 }]);
    expect(comeHome(plan({ books: { a: { qty: 1 } } }), s, () => 'A')[0]).toMatchObject({ left: 0, over: 2 });
  });

  it('finds the last fair and passes over a stray sale at the till', () => {
    const hist = [row('2026-06-01', 4), row('2026-06-02', 6), row('2026-09-09', 1)];
    const last = lastFair([{ id: 'a', hist }, { id: 'b', hist: [row('2025-06-01', 1)] }], '2027-01-15');
    expect(last).toMatchObject({ from: '2026-06-01', to: '2026-06-02', byBook: { a: 10 } });
    expect([soldLastTime(last, 'a'), soldLastTime(last, 'b'), soldLastTime(last, 'c')]).toEqual([10, 0, null]);
  });
});

describe('counting what came home', () => {
  const packed = (counts, sold = 3, lost) => {
    const p = plan({ books: { a: { qty: 10 } }, counts });
    return countBack(p, comeHome(p, { byBook: { a: sold } }, () => 'A'), lost);
  };
  it('tells a blank from a zero, and finds the gap either way', () => {
    expect(packed({}).rows[0]).toMatchObject({ n: null, due: 7, gap: 0 });
    expect(packed({ a: { n: '' } })).toMatchObject({ counted: 0, off: [] });
    expect(packed({ a: { n: 0 } }).off[0]).toMatchObject({ n: 0, gap: -7 });
    expect(packed({ a: { n: 7 } })).toMatchObject({ counted: 1, total: 1, off: [] });
    expect(packed({ a: { n: 9 } }).off[0].gap).toBe(2);
  });
  it('closes the gap once the copies are in the records, and forgets a reason that no longer fits', () => {
    expect(packed({ a: { n: 5, why: 'lost' } }).ready).toHaveLength(1);
    expect(packed({ a: { n: 5, why: 'lost' } }, 3, { a: 2 }).off).toEqual([]);
    expect(packed({ a: { n: 5, why: 'cash' } }, 5).off).toEqual([]);
    expect(packed({ a: { n: 9, why: 'lost' } }).ready).toEqual([]);
  });
  it('sees a book that sold more than was packed', () => {
    expect(packed({ a: { n: 1 } }, 12).off[0]).toMatchObject({ due: -2, gap: 3 });
  });
  it('is shared like the rest of the plan, and never copied to the next fair', () => {
    const p = plan({ books: { a: { qty: 10 } }, counts: { a: { n: 4, why: 'cash' }, b: { n: 0 }, c: { n: 'x' } } });
    expect(p.counts).toEqual({ a: { n: 4, why: 'cash' }, b: { n: 0, why: '' } });
    expect(plansFromDoc(plansToDoc([p]))).toEqual([p]);
    expect(copyPlan(plan({ id: 'f2' }), p).counts).toEqual({});
  });
});

it('turns fairs saved the old way into ones to copy from', () => {
  const [p] = plansFromPresets([{ id: 'nyabf', name: 'NYABF', cols: 12, includeNotes: true, currencyCode: 'USD', bookIds: ['a'], qtyBrought: { a: 6, gone: 2 }, customBooks: [] }], [{ id: 'nyabf', name: 'NYABF', baseCur: 'USD', overrides: { a: 25 }, cols: 2, currencies: ['USD'], fitOnePage: true }]);
  expect(p).toMatchObject({ id: 'old-nyabf', name: 'NYABF', currency: 'USD', start: '', books: { a: { qty: 6, price: 25 } }, sheets: { tallyCols: 12, codeCols: 2 } });
  expect(p.books.gone).toBeUndefined();
});
