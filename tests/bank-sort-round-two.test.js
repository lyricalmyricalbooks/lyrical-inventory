import { describe, it, expect } from 'vitest';
import { isCashWithdrawal, sortCharges, subscriptionFor, groupReview, reviewGroupMeta, sortReviewGroups, receiptsForFiled, chargesToFile } from '../src/lib/bank-sort.js';

const line = (id, description, amount, extra = {}) => ({ id, date: '2026-11-26', description, amount, currency: 'CAD', source: 'bank:TD Canada Trust', ...extra });

describe('bank charges, round two', () => {
  it('spots cash taken out, asks about it, and keeps business cash out of the ledger', () => {
    expect(isCashWithdrawal(line('a', 'ATM W/D 1234 QUEEN ST', 60))).toBe(true);
    expect(isCashWithdrawal(line('b', 'Cash', 40, { kindDetail: 'TRANSFER_OUT_WITHDRAWAL' }))).toBe(true);
    expect(isCashWithdrawal(line('c', 'Chipotle', 14.46))).toBe(false);
    expect(isCashWithdrawal(line('d', 'ATM DEPOSIT', -100))).toBe(false);
    const lines = [line('a', 'ATM W/D 1234 QUEEN ST', 60)];
    expect(sortCharges({ lines }).review[0]).toMatchObject({ cash: true });
    const answered = sortCharges({ lines, answers: { a: { as: 'cash', at: 1 } } });
    expect(answered.aside).toEqual([expect.objectContaining({ as: 'cash', by: 'you' })]);
    expect(chargesToFile(answered)).toEqual([]);
  });

  it('files only the business part of a split charge, and ignores a part that is not less than the charge', () => {
    const lines = [line('a', 'Costco', 120)];
    const split = sortCharges({ lines, answers: { a: { as: 'split', amount: 45.555, at: 1 } } });
    expect(split.done).toEqual([expect.objectContaining({ as: 'business', split: true, amount: 45.56, filed: false })]);
    expect(chargesToFile(split)).toHaveLength(1);
    const linked = sortCharges({ lines, expenses: [{ id: 9, desc: 'Costco (business part)', amount: 45.56, date: '2026-11-26', bankLine: 'a', cat: 'Supplies' }], links: { a: '9' }, answers: { a: { as: 'split', amount: 45.56, at: 1 } } });
    expect(linked.done[0]).toMatchObject({ filed: true, category: 'Supplies' });
    expect(chargesToFile(linked)).toEqual([]);
    expect(sortCharges({ lines, answers: { a: { as: 'split', amount: 120, at: 1 } } }).review).toHaveLength(1);
  });

  it('offers the subscription the Tax Centre posted instead of filing the charge again', () => {
    const sub = { id: 7, desc: 'Adobe Creative Cloud', amount: 33, currency: 'CAD', date: '2026-11-25', recurringId: 'r1' };
    const lines = [line('a', 'ADOBE *CREATIVE CLD', 37.28)];
    const sorted = sortCharges({ lines, expenses: [sub] });
    expect(sorted.confirm).toEqual([expect.objectContaining({ subscription: true, expense: sub })]);
    expect(sorted.review).toEqual([]);
    expect(subscriptionFor(lines[0], new Map([['7', { ...sub, recurringId: '' }]]))).toBeNull();
    expect(subscriptionFor(lines[0], new Map([['7', { ...sub, amount: 90 }]]))).toBeNull();
    expect(subscriptionFor(lines[0], new Map([['7', { ...sub, date: '2026-11-10' }]]))).toBeNull();
    // "Not this one" stops offering it.
    expect(sortCharges({ lines, expenses: [sub], links: { a: 'nomatch' } }).confirm).toEqual([]);
  });

  it('gathers review charges by shop and by e-transfer recipient', () => {
    const { review } = sortCharges({ lines: [
      line('a', 'CHIPOTLE 1234', 14.46), line('b', 'CHIPOTLE 5678', 12, { date: '2026-11-20' }),
      line('c', 'SEND E-TFR ***dMb', 300), line('d', 'SEND E-TFR ***dMb', 100, { date: '2026-11-01' }), line('e', 'Adobe', 37.28),
    ] });
    const groups = groupReview(review);
    expect(groups.map(g => g.items.map(i => i.line.id))).toEqual(expect.arrayContaining([['a', 'b'], ['c', 'd'], ['e']]));
    expect(groups.find(g => g.items.length === 2 && g.items[0].recipient).label).toBe('***dMb');
  });

  it('computes group date spans and sorts groups by total, count, date, and account', () => {
    const { review } = sortCharges({ lines: [
      line('a1', 'CHIPOTLE 1234', 10, { date: '2026-11-20', account: 'Visa B' }),
      line('a2', 'CHIPOTLE 5678', 12, { date: '2026-11-05', account: 'Visa B' }),
      line('a3', 'CHIPOTLE 9999', 8, { date: '2026-11-12', account: 'Visa B' }),
      line('b1', 'ADOBE', 80, { date: '2026-11-18', account: 'Chequing A' }),
    ] });
    const groups = groupReview(review);
    const chipotle = groups.find(g => g.items.length === 3);
    expect(reviewGroupMeta(chipotle)).toMatchObject({ minDate: '2026-11-05', maxDate: '2026-11-20', totalCents: 3000, count: 3, account: 'Visa B' });
    expect(sortReviewGroups(groups, { col: 'amount', dir: 'desc' })[0].label).toBe('ADOBE');
    expect(sortReviewGroups(groups, { col: 'count', dir: 'desc' })[0].items).toHaveLength(3);
    expect(sortReviewGroups(groups, { col: 'date', dir: 'asc' })[0].items).toHaveLength(3);
    expect(sortReviewGroups(groups, { col: 'account', dir: 'asc' })[0].label).toBe('ADOBE');
  });

  it('swaps the bank row for a receipt filed later, once', () => {
    const lines = [line('a', 'Adobe', 37.28)];
    const bankRow = { id: 1, desc: 'Adobe', amount: 37.28, currency: 'CAD', date: '2026-11-26', bankLine: 'a' };
    const receipt = { id: 2, vendor: 'Adobe', desc: 'Creative Cloud', amount: 37.28, currency: 'CAD', date: '2026-11-26' };
    const answers = { a: { as: 'business', at: 1 } };
    const sorted = sortCharges({ lines, expenses: [bankRow, receipt], links: { a: '1' }, answers });
    expect(receiptsForFiled({ sorted, expenses: [bankRow, receipt], links: { a: '1' } })).toEqual([{ line: lines[0], bankExpense: bankRow, receipt }]);
    const after = sortCharges({ lines, expenses: [receipt], links: { a: '2' }, answers });
    expect(after.done[0]).toMatchObject({ filed: true, expense: receipt });
    expect(receiptsForFiled({ sorted: after, expenses: [receipt], links: { a: '2' } })).toEqual([]);
    expect(chargesToFile(after)).toEqual([]);
  });
});
