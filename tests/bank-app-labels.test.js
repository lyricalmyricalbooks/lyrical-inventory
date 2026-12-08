import { describe, it, expect } from 'vitest';
import { appCostFor, appAmountFit, chargeAppSource, appCostSource } from '../src/lib/bank-ledger.js';
import { sortCharges, receiptsForFiled } from '../src/lib/bank-sort.js';
import { findLikelyDoubles } from '../src/lib/ledger-checks.js';

// Julian's books, Nov 2026: Shippo labels the app recorded, and the card
// charges for them two days later, 2.5% higher (Shippo bills in US dollars).
const labels = [
  { id: 1, date: '2026-11-14', desc: 'Shippo shipping label #1028972934435322', vendor: 'Shippo', ref: 'shippo:8d3ed362', amount: 15.57, currency: 'CAD', cat: 'Shipping & Postage' },
  { id: 2, date: '2026-11-14', desc: 'Shippo shipping label #1028972932567322', vendor: 'Shippo', ref: 'shippo:28e74e37', amount: 11.31, currency: 'CAD', cat: 'Shipping & Postage' },
  { id: 3, date: '2026-11-28', desc: 'Shippo shipping label #1028972467850340', vendor: 'Shippo', ref: 'shippo:f1ee8a8a', amount: 9.86, currency: 'CAD', cat: 'Shipping & Postage' },
];
const charges = [
  { id: 'plaid:a', date: '2026-11-16', description: 'Shippo', amount: 11.59, currency: 'CAD', source: 'plaid' },
  { id: 'plaid:b', date: '2026-11-16', description: 'Shippo', amount: 15.97, currency: 'CAD', source: 'plaid' },
];
const filedRows = [
  { id: 11, date: '2026-11-16', desc: 'Shippo', amount: 11.59, currency: 'CAD', cat: 'Shipping & Postage', bankLine: 'plaid:a', ref: 'Bank: TD Aeroplan Visa Infinite ••4923' },
  { id: 12, date: '2026-11-16', desc: 'Shippo', amount: 15.97, currency: 'CAD', cat: 'Shipping & Postage', bankLine: 'plaid:b', ref: 'Bank: TD Aeroplan Visa Infinite ••4923' },
];

describe('labels the app recorded count as the receipt for their card charge', () => {
  it('knows the sources', () => {
    expect(appCostSource(labels[0])).toBe('shippo');
    expect(appCostSource({ ref: 'chitchats:9' })).toBe('chitchats');
    expect(appCostSource({ ref: 'Bank: TD' })).toBe('');
    expect(chargeAppSource({ description: 'SHIPPO* LABELS SAN FRANCISCO' })).toBe('shippo');
    expect(chargeAppSource({ description: 'CHIT CHATS EXPRESS' })).toBe('chitchats');
    expect(chargeAppSource({ description: 'Piss Press' })).toBe('');
  });

  it('fits exact amounts and the card foreign fee, not a bigger gap', () => {
    expect(appAmountFit(1557, 1557)).toEqual({ fee: false, diff: 0 });
    expect(appAmountFit(1597, 1557)?.fee).toBe(true);
    expect(appAmountFit(1700, 1557)).toBeNull();
    expect(appAmountFit(1500, 1557)).toBeNull();
  });

  it('pairs each Shippo charge with its own label', () => {
    expect(appCostFor(charges[0], labels).rows.map(r => r.id)).toEqual([2]);
    expect(appCostFor(charges[1], labels).rows.map(r => r.id)).toEqual([1]);
    expect(appCostFor(charges[1], labels).why).toMatch(/foreign-transaction fee/);
  });

  it('finds labels billed together in one charge', () => {
    const one = { id: 'plaid:c', date: '2026-11-16', description: 'Shippo', amount: 27.56, currency: 'CAD' };
    expect(appCostFor(one, labels).rows.map(r => r.id).sort()).toEqual([1, 2]);
  });

  it('never reaches past a week or to another shop', () => {
    expect(appCostFor({ ...charges[0], date: '2026-11-30' }, labels.slice(0, 2))).toBeNull();
    expect(appCostFor({ ...charges[0], description: 'Staples' }, labels)).toBeNull();
    expect(appCostFor(charges[0], labels.map(l => ({ ...l, bankLine: 'plaid:z' })))).toBeNull();
  });

  it('a new Shippo charge is matched, never filed beside the label', () => {
    const sorted = sortCharges({ lines: charges, expenses: labels });
    expect(sorted.done.map(d => [d.line.id, d.as, d.expense?.id])).toEqual(expect.arrayContaining([['plaid:a', 'receipt', 2], ['plaid:b', 'receipt', 1]]));
  });

  it('a Shippo charge answered Business stands on the label instead of being filed', () => {
    const answers = { 'plaid:a': { as: 'business', at: 1 }, 'plaid:b': { as: 'business', at: 1 } };
    const sorted = sortCharges({ lines: charges, expenses: labels, answers });
    const swaps = receiptsForFiled({ sorted, expenses: labels, links: {} });
    expect(swaps.map(s => [s.line.id, s.bankExpense, s.receipt.id])).toEqual(expect.arrayContaining([['plaid:a', null, 2], ['plaid:b', null, 1]]));
  });

  it('cleans up the rows already filed twice (Julian, Nov 16)', () => {
    const answers = { 'plaid:a': { as: 'business', at: 1 }, 'plaid:b': { as: 'business', at: 1 } };
    const links = { 'plaid:a': '11', 'plaid:b': '12' };
    const expenses = [...labels, ...filedRows];
    const sorted = sortCharges({ lines: charges, expenses, answers, links });
    const swaps = receiptsForFiled({ sorted, expenses, links });
    expect(swaps.map(s => [s.line.id, s.bankExpense.id, s.receipt.id])).toEqual(expect.arrayContaining([['plaid:a', 11, 2], ['plaid:b', 12, 1]]));
    expect(swaps.every(s => s.app === 'shippo')).toBe(true);
  });

  it('the Checks tab flags a bank row and a label off by the card fee', () => {
    const rows = [...labels, ...filedRows].map(e => ({ ...e, _scope: 'business', _cat: e.cat, _cur: 'CAD' }));
    const found = findLikelyDoubles(rows);
    const pairs = found.map(f => f.rows.map(r => r.id).sort((x, y) => x - y));
    expect(pairs).toEqual(expect.arrayContaining([[1, 12], [2, 11]]));
    expect(found.find(f => f.rows.some(r => r.id === 12)).detail).toMatch(/foreign-transaction fee/);
  });
});
