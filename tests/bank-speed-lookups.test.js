import { describe, it, expect } from 'vitest';
import { matchDepositCandidate, sortDeposits } from '../src/lib/bank-deposits.js';
import { refundPairs } from '../src/lib/bank-combine.js';

const sale = (id, date, cents, extra = {}) => ({ id, kind: 'sale', date, amount: cents / 100, cents, currency: 'CAD', label: id, words: [], ...extra });
const deposit = (amount, extra = {}) => ({ id: 'd', date: '2026-06-15', description: 'DEPOSIT', amount: -amount, currency: 'CAD', ...extra });

describe('a deposit looks only at records that could be it', () => {
  it('finds one within five cents and no further, unless the name agrees', () => {
    const pool = [sale('6 off', '2026-06-14', 2006), sale('5 off', '2026-06-14', 2005), sale('named', '2026-06-14', 2100, { words: ['harbour'] })];
    expect(matchDepositCandidate(deposit(20), pool).candidates.map(c => c.id)).toEqual(['5 off']);
    expect(matchDepositCandidate(deposit(20, { description: 'HARBOUR FAIR' }), pool).candidates.map(c => c.id)).toEqual(['5 off', 'named']);
  });

  it('adds up sales from two weeks before to two days after, and undated ones', () => {
    const batch = dates => matchDepositCandidate(deposit(50), dates.map((d, i) => sale(`s${i}`, d, 2500))).best?.items?.length || 0;
    expect(batch(['2026-06-01', '2026-06-17'])).toBe(2);
    expect(batch(['2026-05-31', '2026-06-17'])).toBe(0);
    expect(batch(['', '2026-06-10'])).toBe(2);
  });

  it('never offers one sale to two deposits', () => {
    const pool = [sale('only', '2026-06-14', 2000)];
    const out = sortDeposits([deposit(20), deposit(20, { id: 'd2' })], { pool });
    expect(out.ready.filter(r => r.bestMatch).length).toBe(1);
  });

  it('pairs each refund with its own charge when two are for the same money', () => {
    const line = (id, date, amount) => ({ id, date, amount, description: 'STAPLES', currency: 'CAD' });
    const lines = [line('c1', '2026-06-01', 30), line('c2', '2026-06-02', 30), line('r1', '2026-06-05', -30), line('r2', '2026-06-06', -30)];
    expect(refundPairs(lines, ['c1', 'c2']).map(p => [p.refund.id, p.charge.id])).toEqual([['r1', 'c1'], ['r2', 'c2']]);
  });
});
