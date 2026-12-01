import { describe, it, expect } from 'vitest';
import { bankIdentity, bankSubscriptionMatch, closeAmount, repeatSeries, subscriptionFromSeries, periodName } from '../src/lib/bank-recurring.js';
import { sortCharges, chargesToFile } from '../src/lib/bank-sort.js';

const line = (id, date, description, amount, extra = {}) => ({ id, date, description, amount, currency: 'CAD', source: 'bank:TD Canada Trust', ...extra });
const freedom = (extra = {}) => ({ id: 'r1', desc: 'Freedom Mobile', cat: 'Other', currency: 'CAD', amount: 56.5, startDate: '2026-08-09', frequency: 'monthly', lastInjected: '2026-10', ...extra });
const posted = (period, amount = 56.5, extra = {}) => ({ id: `e-${period}`, desc: 'Freedom Mobile (Recurring)', amount, currency: 'CAD', date: `${period}-09`, recurringId: 'r1', recurringPeriod: period, ...extra });

describe('bank charges and subscriptions', () => {
  it('knows the subscription’s shop from its name, or from the shop linked before', () => {
    expect(bankIdentity(line('a', '2026-11-09', 'FREEDOM MOBILE', 56.5), freedom())).toBe('name');
    expect(bankIdentity(line('a', '2026-11-09', 'Freedom Mobile #4411 TORONTO', 56.5), freedom({ bankMatch: 'freedom mobile toronto' }))).toBe('bank');
    expect(bankIdentity(line('a', '2026-11-09', 'Chipotle', 14), freedom())).toBe('');
    expect(closeAmount(56.5, 59.1)).toBe(true);
    expect(closeAmount(56.5, 120)).toBe(false);
    expect(periodName('2026-11')).toBe('November 2026');
  });

  it('matches a charge to the subscription’s posted charge for its period', () => {
    const subs = [freedom()];
    const expenses = [posted('2026-08'), posted('2026-09'), posted('2026-10')];
    const m = bankSubscriptionMatch(line('a', '2026-10-11', 'FREEDOM MOBILE', 58.76), subs, expenses);
    expect(m).toMatchObject({ period: '2026-10', posted: true, close: true, identity: 'name', auto: false });
    expect(m.line.id).toBe('e-2026-10');
    // A period already paid by another charge is skipped.
    expect(bankSubscriptionMatch(line('b', '2026-10-11', 'FREEDOM MOBILE', 56.5), subs, [posted('2026-10', 56.5, { bankLine: 'a' })])?.period).not.toBe('2026-10');
  });

  it('offers the next charge when the bank takes the money before the subscription posts it', () => {
    const m = bankSubscriptionMatch(line('a', '2026-11-07', 'FREEDOM MOBILE', 56.5), [freedom()], [posted('2026-10')]);
    expect(m).toMatchObject({ period: '2026-11', posted: false, line: null, close: true });
    // A paused subscription owes nothing new.
    expect(bankSubscriptionMatch(line('a', '2026-11-07', 'FREEDOM MOBILE', 56.5), [freedom({ paused: true })], [posted('2026-10')])).toBeNull();
  });

  it('needs the right money when the name only resembles the subscription’s', () => {
    const sub = freedom({ desc: 'Freedom phone plan', vendor: '' });
    expect(bankSubscriptionMatch(line('a', '2026-10-09', 'FREEDOM WIRELESS', 56.5), [sub], [posted('2026-10')])).not.toBeNull();
    expect(bankSubscriptionMatch(line('a', '2026-10-09', 'FREEDOM WIRELESS', 300), [sub], [posted('2026-10')])).toBeNull();
  });

  it('spots a shop that charges about the same every month, and not one that charges at random', () => {
    const lines = [
      line('f1', '2026-08-09', 'FREEDOM MOBILE', 56.5), line('f2', '2026-09-09', 'FREEDOM MOBILE', 56.5),
      line('f3', '2026-10-10', 'FREEDOM MOBILE', 58.1), line('f4', '2026-11-09', 'FREEDOM MOBILE', 56.5),
      line('phone', '2026-09-20', 'FREEDOM MOBILE', 899),   // a phone bought there: not the bill
      line('c1', '2026-11-01', 'Chipotle', 14), line('c2', '2026-11-05', 'Chipotle', 16), line('c3', '2026-11-12', 'Chipotle', 12),
      line('y1', '2025-11-20', 'Squarespace', 276), line('y2', '2026-11-19', 'Squarespace', 276),
    ];
    const series = repeatSeries(lines);
    expect(series.get('f4')).toMatchObject({ cadence: 'monthly', count: 4, first: '2026-08-09', last: '2026-11-09', amount: 56.5, ids: ['f1', 'f2', 'f3', 'f4'] });
    expect(series.has('phone')).toBe(false);
    expect(series.has('c1')).toBe(false);
    expect(series.get('y2')).toMatchObject({ cadence: 'annual', count: 2 });
    expect(subscriptionFromSeries(series.get('f4'), { cat: 'Home Office' })).toMatchObject({
      desc: 'Freedom Mobile', amount: 56.5, startDate: '2026-08-09', frequency: 'monthly', cat: 'Home Office', bankMatch: 'freedom mobile',
    });
  });
});

describe('sorting bank charges with subscriptions', () => {
  const subs = [freedom()];

  it('asks whether a charge is the subscription’s bill instead of filing it beside it', () => {
    const sorted = sortCharges({ lines: [line('a', '2026-10-09', 'FREEDOM MOBILE', 56.5)], expenses: [posted('2026-10')], subscriptions: subs });
    expect(sorted.review).toEqual([expect.objectContaining({ bill: expect.objectContaining({ period: '2026-10' }) })]);
    expect(sorted.confirm).toEqual([]);
    expect(chargesToFile(sorted)).toEqual([]);
    // Not this one: back to a normal answer.
    const no = sortCharges({ lines: [line('a', '2026-10-09', 'FREEDOM MOBILE', 56.5)], expenses: [posted('2026-10')], subscriptions: subs, links: { a: 'nomatch' } });
    expect(no.review[0].bill).toBeUndefined();
  });

  it('keeps a charge answered as the monthly bill with the subscription’s charge, never in the ledger twice', () => {
    const answers = { a: { as: 'subscription', subId: 'r1', at: 1 } };
    const waiting = sortCharges({ lines: [line('a', '2026-10-09', 'FREEDOM MOBILE', 56.5)], expenses: [posted('2026-10')], subscriptions: subs, answers });
    expect(waiting.done).toEqual([expect.objectContaining({ as: 'subscription', by: 'you', subId: 'r1', expense: undefined })]);
    expect(chargesToFile(waiting)).toEqual([]);
    const linked = sortCharges({ lines: [line('a', '2026-10-09', 'FREEDOM MOBILE', 56.5)], expenses: [posted('2026-10', 56.5, { bankLine: 'a' })], subscriptions: subs, answers, links: { a: 'e-2026-10' } });
    expect(linked.done[0]).toMatchObject({ as: 'subscription', period: '2026-10', expense: expect.objectContaining({ id: 'e-2026-10' }) });
    expect(linked.unmatched).toEqual([]);
  });

  it('links the next charges by itself once the shop is linked, unless you answered or a rule says personal', () => {
    const known = [freedom({ bankMatch: 'freedom mobile' })];
    const auto = sortCharges({ lines: [line('a', '2026-10-09', 'FREEDOM MOBILE', 57)], expenses: [posted('2026-10')], subscriptions: known });
    expect(auto.done).toEqual([expect.objectContaining({ as: 'subscription', by: 'match', subId: 'r1' })]);
    const mine = sortCharges({ lines: [line('a', '2026-10-09', 'FREEDOM MOBILE', 57)], expenses: [posted('2026-10')], subscriptions: known, answers: { a: { as: 'personal', at: 1 } } });
    expect(mine.aside).toEqual([expect.objectContaining({ as: 'personal' })]);
    const rule = sortCharges({ lines: [line('a', '2026-10-09', 'FREEDOM MOBILE', 57)], expenses: [posted('2026-10')], subscriptions: known, rules: [{ id: 1, match: 'Freedom', as: 'personal', auto: true }] });
    expect(rule.aside).toEqual([expect.objectContaining({ as: 'personal', by: 'rule' })]);
    // Moved back by hand: asked again, not linked by itself.
    const held = sortCharges({ lines: [line('a', '2026-10-09', 'FREEDOM MOBILE', 57)], expenses: [posted('2026-10')], subscriptions: known, answers: { a: { as: 'review', at: 1 } } });
    expect(held.review[0].bill).toBeTruthy();
  });

  it('gives two charges in a row their own periods, and lists a subscription charge no bank charge paid', () => {
    const lines = [line('a', '2026-09-09', 'FREEDOM MOBILE', 56.5), line('b', '2026-10-09', 'FREEDOM MOBILE', 56.5)];
    const sorted = sortCharges({ lines, expenses: [posted('2026-08'), posted('2026-09'), posted('2026-10')], subscriptions: subs });
    expect(sorted.review.map(item => [item.line.id, item.bill.period]).sort()).toEqual([['a', '2026-09'], ['b', '2026-10']]);
    expect(sorted.unmatched.map(e => e.id)).toEqual(['e-2026-08']);
  });
});
