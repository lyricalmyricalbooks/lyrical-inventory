import { describe, it, expect } from 'vitest';
import { comboMatches, partMatches, refundPairs, monthCheck, accountsHeld, monthsHeld } from '../src/lib/bank-combine.js';
import { sortCharges } from '../src/lib/bank-sort.js';

const line = (id, description, amount, date = '2026-11-10', extra = {}) => ({ id, description, amount, date, currency: 'CAD', source: 'bank:TD', ...extra });
const receipt = (id, vendor, amount, date = '2026-11-09', extra = {}) => ({ id, vendor, amount, date, currency: 'CAD', cat: 'Office Supplies', ...extra });

describe('comboMatches', () => {
  it('finds two receipts from the same shop that add up to one charge, to the cent', () => {
    const found = comboMatches([line('a', 'AMAZON.CA MKTP', 57.48)], [receipt('r1', 'Amazon', 23.49), receipt('r2', 'Amazon', 33.99), receipt('r3', 'Staples', 23.99)]);
    expect(found).toHaveLength(1);
    expect(found[0].expenses.map(e => e.id).sort()).toEqual(['r1', 'r2']);
  });

  it('needs the shop to agree, the days to be close and the sum to be exact', () => {
    expect(comboMatches([line('a', 'AMAZON', 57.48)], [receipt('r1', 'Staples', 23.49), receipt('r2', 'Staples', 33.99)])).toEqual([]);
    expect(comboMatches([line('a', 'AMAZON', 57.48)], [receipt('r1', 'Amazon', 23.49, '2026-10-01'), receipt('r2', 'Amazon', 33.99)])).toEqual([]);
    expect(comboMatches([line('a', 'AMAZON', 57.50)], [receipt('r1', 'Amazon', 23.49), receipt('r2', 'Amazon', 33.99)])).toEqual([]);
  });

  it('offers each receipt once', () => {
    const found = comboMatches([line('a', 'AMAZON', 30), line('b', 'AMAZON', 30)], [receipt('r1', 'Amazon', 10), receipt('r2', 'Amazon', 20)]);
    expect(found).toHaveLength(1);
  });
});

describe('partMatches', () => {
  it('finds one receipt paid as a deposit and a balance', () => {
    const found = partMatches([line('d', 'MARQUIS IMPRIMEUR', 500, '2026-10-01'), line('b', 'MARQUIS IMPRIMEUR', 1250.5, '2026-10-28')], [receipt('inv', 'Marquis Imprimeur', 1750.5, '2026-09-30')]);
    expect(found).toHaveLength(1);
    expect(found[0].lines.map(l => l.id).sort()).toEqual(['b', 'd']);
  });

  it('ignores charges after the 60 days', () => {
    expect(partMatches([line('d', 'MARQUIS', 500, '2026-10-01'), line('b', 'MARQUIS', 500, '2027-01-15')], [receipt('inv', 'Marquis', 1000, '2026-09-30')])).toEqual([]);
  });
});

describe('refundPairs', () => {
  const lines = [line('c', 'STAPLES 123', 45.2, '2026-11-01'), line('r', 'STAPLES 123', -45.2, '2026-11-08'), line('x', 'STAPLES 123', 45.2, '2026-11-02')];
  it('pairs money back with the charge it reverses, only for a cost in the books', () => {
    expect(refundPairs(lines, new Set(['c']))).toEqual([{ refund: lines[1], charge: lines[0] }]);
    expect(refundPairs(lines, new Set())).toEqual([]);
  });

  it('is not offered again once answered either way', () => {
    expect(refundPairs(lines, new Set(['c']), { c: { by: 'r', at: 1 } })).toEqual([]);
    expect(refundPairs(lines, new Set(['c']), { c: { no: 'r', at: 1 } })).toEqual([]);
  });

  it('still offers a later refund for a charge after one was turned down', () => {
    const later = [...lines, line('r2', 'STAPLES 123', -45.2, '2026-11-20')];
    expect(refundPairs(later, new Set(['c']), { c: { no: 'r', at: 1 } })).toEqual([{ refund: later[3], charge: later[0] }]);
  });
});

describe('sortCharges with combined, part and refund answers', () => {
  it('counts a charge matched to two receipts as done, and the receipts as taken', () => {
    const out = sortCharges({ lines: [line('a', 'AMAZON', 30)], expenses: [receipt('r1', 'Amazon', 10), receipt('r2', 'Amazon', 20)], combos: { a: { ids: ['r1', 'r2'], at: 1 } } });
    expect(out.done[0]).toMatchObject({ as: 'receipt', combo: true });
    expect(out.done[0].expenses).toHaveLength(2);
    expect(out.unmatched).toEqual([]);
  });

  it('counts the charges that paid one receipt as done', () => {
    const out = sortCharges({ lines: [line('d', 'MARQUIS', 500, '2026-10-01'), line('b', 'MARQUIS', 500, '2026-10-20')], expenses: [receipt('inv', 'Marquis', 1000, '2026-09-30')], parts: { d: { of: 'inv' }, b: { of: 'inv' } } });
    expect(out.done.map(i => i.part)).toEqual([true, true]);
  });

  it('sets a refunded charge aside, so a row filed for it comes out', () => {
    const out = sortCharges({ lines: [line('c', 'STAPLES', 45, '2026-11-01'), line('r', 'STAPLES', -45, '2026-11-05')], answers: { c: { as: 'business', at: 1 } }, refunds: { c: { by: 'r', at: 2 } } });
    expect(out.aside[0]).toMatchObject({ as: 'refunded' });
    expect(out.done).toEqual([]);
  });

  it('ignores a combo whose receipt was deleted', () => {
    const out = sortCharges({ lines: [line('a', 'AMAZON', 30)], expenses: [receipt('r1', 'Amazon', 10)], combos: { a: { ids: ['r1', 'gone'], at: 1 } } });
    expect(out.done).toEqual([]);
  });
});

describe('monthCheck', () => {
  const lines = [
    line('1', 'SHOP A', 100, '2026-11-03', { accountId: 'chq', account: 'TD Chequing' }),
    line('2', 'SHOP B', 50, '2026-11-15', { accountId: 'chq', account: 'TD Chequing' }),
    line('3', 'DEPOSIT', -200, '2026-11-20', { accountId: 'chq', account: 'TD Chequing' }),
    line('4', 'SHOP C', 30, '2026-12-01', { accountId: 'chq', account: 'TD Chequing' }),
    line('5', 'CARD BUY', 80, '2026-11-04', { accountId: 'visa', account: 'TD Visa ••1234' }),
  ];
  const statement = { account: 'acct:chq', month: '2026-11', card: false };

  it('adds up when opening minus closing equals what left', () => {
    const r = monthCheck(lines, { ...statement, start: 1000, end: 1050 });
    expect(r).toMatchObject({ adds: true, ok: true, held: -50, expected: -50, count: 3 });
  });

  it('says when charges are still to answer', () => {
    expect(monthCheck(lines, { ...statement, start: 1000, end: 1050 }, { open: new Set(['2']) })).toMatchObject({ adds: true, ok: false, open: 1 });
  });

  it('points at a charge just outside the month', () => {
    const r = monthCheck(lines, { ...statement, start: 1000, end: 1020 });
    expect(r.difference).toBe(30);
    expect(r.causes).toContain('date');
    expect(r.suspects[0].id).toBe('4');
  });

  it('points at a charge the statement does not have', () => {
    const r = monthCheck(lines, { ...statement, start: 1000, end: 1100 });
    expect(r.causes).toContain('extra');
    expect(r.suspects[0].id).toBe('2');
  });

  it('reads a credit card the other way round', () => {
    expect(monthCheck(lines, { account: 'acct:visa', month: '2026-11', card: true, start: 20, end: 100 }).adds).toBe(true);
  });

  it('lists accounts and months', () => {
    expect(accountsHeld(lines).map(a => [a.name, a.card])).toEqual([['TD Chequing', false], ['TD Visa ••1234', true]]);
    expect(monthsHeld(lines, 'acct:chq')).toEqual(['2026-12', '2026-11']);
  });
});
