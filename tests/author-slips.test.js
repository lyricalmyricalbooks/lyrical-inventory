// Author slips: one total per author across their books, on the slip the CRA asks for.
import { describe, expect, it } from 'vitest';
import { buildSlips, costKey, lastDay, slipBoxes, slipCsvRows } from '../src/lib/author-slips.js';
import { authorPayments } from '../src/lib/income-tax.js';

const books = { a: { title: 'Harbour', author: 'Anaïs Roy', currency: 'CAD' }, b: { title: 'Meadow', author: 'anais  roy', currency: 'CAD' }, c: { title: 'Tidal', author: 'Tom Lee', currency: 'CAD' } };
const pay = (id, amount, more) => ({ id, date: '2026-04-02', amount, ...more });
const run = (payouts, more) => {
  const states = Object.fromEntries(Object.keys(books).map((id) => [id, { artistPayouts: payouts[id] || [] }]));
  return buildSlips({ year: 2026, books, payments: authorPayments({ books, states }), ...more });
};
const cost = (more) => ({ id: 9, _scope: 'business', _cat: 'Artist Royalties', date: '2026-06-01', desc: 'Paid Tom', currency: 'CAD', amount: 80, baseAmount: 80, ...more });

describe('who gets a slip', () => {
  it('adds up one author over all their books before looking at the $50', () => {
    const r = run({ a: [pay(1, 30)], b: [pay(2, 20)], c: [pay(3, 49.99)] });
    expect(r.ask.map((p) => [p.name, p.cad])).toEqual([['Anaïs Roy', 50]]);
    expect(r.none.map((p) => [p.name, p.small])).toEqual([['Tom Lee', true]]);
  });

  it('follows where the author lives', () => {
    const r = run({ a: [pay(1, 300)], c: [pay(3, 200)] }, { home: { 'anais roy': 'ca', 'tom lee': 'abroad' } });
    expect([r.t5.length, r.nr4.length, r.ask.length, r.total]).toEqual([1, 1, 0, 500]);
    expect(slipBoxes(r.t5[0])).toContainEqual(['17', 'Royalties from Canadian sources', '300.00']);
    expect(Object.fromEntries(slipBoxes(r.nr4[0]).map(([no, , v]) => [no, v]))).toMatchObject({ 14: '05', 16: '200.00', 17: '0.00', 18: 'G' });
    expect(run({ a: [pay(1, 300)] }, { home: { 'anais roy': 'none' } }).none[0].small).toBe(false);
  });

  it('counts money kept against what they owed, and leaves out undone payments and other years', () => {
    const r = run({ a: [pay(1, 40, { offsets: [{ amount: 25 }] }), pay(2, 500, { voided: true }), pay(3, 500, { date: '2025-12-31' })] });
    expect(r.ask[0]).toMatchObject({ cad: 65, kept: 25 });
  });

  it('never calls a total too small while a payment waits for its exchange rate', () => {
    const r = buildSlips({ year: 2026, books, payments: [{ bookId: 'c', date: '2026-01-05', cad: 0, missing: true }] });
    expect([r.ask.length, r.waiting]).toEqual([1, 1]);
  });
});

describe('royalties logged as an expense', () => {
  it('asks who, then adds it to that author', () => {
    const e = cost();
    expect(run({}, { expenses: [e] }).unplaced).toHaveLength(1);
    expect(run({}, { expenses: [e], who: { [costKey(e)]: 'tom lee' } }).ask[0]).toMatchObject({ name: 'Tom Lee', cad: 80 });
    expect(run({}, { expenses: [e], who: { [costKey(e)]: 'none' } })).toMatchObject({ people: [], unplaced: [], total: 0 });
    expect(run({}, { expenses: [cost({ _cat: 'Travel' }), cost({ deleted: true })] }).unplaced).toEqual([]);
  });

  it('asks again when the author it was given to has left the catalogue', () => {
    const e = cost();
    expect(run({}, { expenses: [e], who: { [costKey(e)]: 'gone' } }).unplaced).toHaveLength(1);
  });
});

it('moves a due date off the weekend', () => {
  expect([lastDay(2027, 2), lastDay(2027, 3), lastDay(2028, 2), lastDay(2026, 2)]).toEqual(['2027-03-01', '2027-03-31', '2028-02-29', '2026-03-02']);
});

it('warns when a name may be two people, or two names one person', () => {
  const pair = { a: { title: 'A', author: 'Ann & Bo', authorEmail: 'x@example.com' }, b: { title: 'B', author: 'Ann B', authorEmail: 'X@example.com' } };
  const r = buildSlips({ year: 2026, books: pair, payments: ['a', 'b'].map((bookId) => ({ bookId, date: '2026-02-02', cad: 60 })) });
  expect(r.people.map((p) => [p.several, p.sameEmail])).toEqual([[true, ['Ann B']], [false, ['Ann & Bo']]]);
});

it('puts every author and payment in the spreadsheet', () => {
  const rows = slipCsvRows(run({ a: [pay(1, 300)] }, { home: { 'anais roy': 'ca' } }));
  expect(rows).toContainEqual(['Anaïs Roy', 'T5', '300.00', '0.00', '17: 300.00, 21: O, 23: 1']);
  expect(rows).toContainEqual(['Anaïs Roy', '2026-04-02', 'Harbour', '300.00']);
});
