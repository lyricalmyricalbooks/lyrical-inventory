import { describe, it, expect } from 'vitest';
import { dayIndex } from '../src/lib/day-index.js';
import { dayMs } from '../src/lib/memo-text.js';
import { costsWorthALook } from '../src/lib/bank-ledger.js';
import { matchBankLines } from '../src/lib/bank-match.js';

const row = (id, date, amount = 10) => ({ id, date, amount, desc: 'Canva', currency: 'CAD' });

describe('finding rows near a day', () => {
  const rows = [row('c', '2026-03-03'), row('a', '2026-02-27'), row('b', '2026-03-10'), row('x', ''), row('d', '2026-03-03')];
  const ids = places => places.map(i => rows[i].id);

  it('keeps the order given and both ends of the window', () => {
    const near = dayIndex(rows);
    expect(ids(near([dayMs('2026-03-01')], 2, 2))).toEqual(['c', 'a', 'd']);
    expect(ids(near([dayMs('2026-03-01')], 1, 9))).toEqual(['c', 'b', 'd']);
  });

  it('returns a row once when two days both reach it, and never one without a date', () => {
    const near = dayIndex(rows);
    expect(ids(near([dayMs('2026-03-02'), dayMs('2026-03-04')], 3, 3))).toEqual(['c', 'a', 'd']);
    expect(near([], 400, 400)).toEqual([]);
  });

  it('looks past the week for a cost of exactly the same amount', () => {
    const look = costsWorthALook([row('old bill', '2026-01-02', 41), row('other', '2026-01-02', 42), row('week', '2026-03-05', 7)]);
    expect(look({ date: '2026-03-01', amount: 41 }).map(e => e.id)).toEqual(['old bill', 'week']);
  });

  it('matches from five days before a charge to two days after it, and no further', () => {
    const line = { id: 'l', date: '2026-03-10', description: 'CANVA', amount: 10, currency: 'CAD' };
    const matches = date => matchBankLines([line], [row('e', date)]).matched.length;
    expect(['2026-03-04', '2026-03-05', '2026-03-12', '2026-03-13'].map(matches)).toEqual([0, 1, 1, 0]);
  });
});
