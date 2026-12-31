import { describe, expect, it } from 'vitest';
import { checkBalance, monthNeeds, typedBalance } from '../src/lib/month-close.js';

const line = (id, date, amount) => ({ id, date, amount, description: 'SHOP', currency: 'CAD', account: 'TD Visa' });
const lines = [line('old', '2026-10-20', 50), line('a', '2026-11-02', 100), line('b', '2026-11-20', -30), line('next', '2026-12-02', 9)];
const oct = { oct: { id: 'oct', account: 'TD Visa', statementDate: '2026-10-31', endingBalance: 50, status: 'locked', clearedIds: ['old'], lockedAt: 1 } };
const check = over => checkBalance({ month: '2026-11', account: 'TD Visa', lines, closing: '$120.00', reconciliations: oct, now: 5, ...over });

describe('a month that closes itself', () => {
  it('says what still keeps it open', () => {
    const plan = { ended: true, yes: [], tell: { count: 0 }, waiting: [], receipts: [], accountsOpen: 1 };
    expect(monthNeeds(plan)).toBe('balance');
    expect(monthNeeds({ ...plan, accountsOpen: 0 })).toBe('nothing');
    expect(monthNeeds({ ...plan, receipts: [1] })).toBe('receipts');
    expect(monthNeeds({ ...plan, waiting: [1], receipts: [1] })).toBe('answers');
    expect(monthNeeds({ ...plan, ended: false })).toBe('time');
  });
  it('locks that month’s lines when the balance matches', () => {
    const out = check();
    expect(out.status).toBe('closed');
    expect(out.recon).toMatchObject({ statementDate: '2026-11-30', clearedIds: ['a', 'b'], openingBalance: 50, endingBalance: 120, status: 'locked' });
  });
  it('stays open and says how far off it is', () => {
    expect(check({ closing: 90 })).toMatchObject({ status: 'off', differenceCents: -3000 });
  });
  it('asks for the opening balance the first time, and leaves older lines out', () => {
    expect(check({ reconciliations: {} }).status).toBe('opening');
    expect(check({ reconciliations: {}, opening: '50' }).status).toBe('closed');
  });
  it('won’t jump over a month still open, or close one twice', () => {
    const sep = { sep: { ...oct.oct, statementDate: '2026-09-30', clearedIds: [] } };
    expect(check({ reconciliations: sep }).status).toBe('earlier');
    expect(check({ reconciliations: { nov: { ...oct.oct, statementDate: '2026-11-30' } } }).status).toBe('already');
  });
  it('reads a typed balance', () => {
    expect([typedBalance('$1,234.50'), typedBalance('−20'), typedBalance('0')]).toEqual([1234.5, -20, 0]);
    expect([typedBalance(''), typedBalance('12.345'), typedBalance('abc')].every(Number.isNaN)).toBe(true);
    expect(check({ closing: '' }).status).toBe('unreadable');
  });
});
