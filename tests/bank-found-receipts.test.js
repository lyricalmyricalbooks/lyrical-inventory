// The emailed receipt offered beside a cost with none: only when it can hardly
// be anything else.
import { describe, it, expect } from 'vitest';
import { likelyReceipts } from '../src/lib/bank-found-receipts.js';

const row = (id, description, amount, date, more = {}) => ({ id, line: { id, description, amount, date, currency: 'CAD', ...more }, expense: { id: `e-${id}` } });
const draft = (id, vendor, amount, date, more = {}) => ({ id, vendor, amount, date, currency: 'CAD', status: 'draft', account: 'a@example.com', messageId: `m-${id}`, reference: '', attachmentIds: [], updatedAt: 1, ...more });
const pairs = (...args) => Object.fromEntries([...likelyReceipts(...args)].map(([k, d]) => [k, d.id]));

describe('likelyReceipts', () => {
  it('offers the same amount from the same shop a few days before the charge', () => {
    expect(pairs([row('a', 'SQ *CURRYS ARTISTS MATERIALS TORONTO ON', 54.18, '2026-11-05')], [draft('d', 'Curry’s Artists’ Materials', 54.18, '2026-11-03')])).toEqual({ a: 'd' });
  });

  it.each([
    ['a cent off', { amount: 54.19 }],
    ['another currency', { currency: 'USD' }],
    ['weeks earlier', { date: '2026-10-20' }],
    ['written long after', { date: '2026-11-09' }],
    ['another shop', { vendor: 'Staples' }],
    ['only the city in common', { vendor: 'Uline Toronto' }],
    ['refunded', { paymentStatus: 'refunded' }],
    ['already filed', { status: 'imported' }],
    ['set aside', { status: 'ignored' }],
    ['no date', { date: '' }],
  ])('leaves out one that is %s', (_, change) => {
    expect(pairs([row('a', 'CURRYS ARTISTS MATERIALS TORONTO', 54.18, '2026-11-05')], [{ ...draft('d', 'Currys', 54.18, '2026-11-05'), ...change }])).toEqual({});
  });

  it('offers nothing when two receipts, or two charges, fit as well', () => {
    const a = row('a', 'UBER TRIP', 20, '2026-11-05'), b = row('b', 'UBER TRIP', 20, '2026-11-05');
    expect(pairs([a], [draft('d', 'Uber', 20, '2026-11-05'), draft('e', 'Uber', 20, '2026-11-05')])).toEqual({});
    expect(pairs([a, b], [draft('d', 'Uber', 20, '2026-11-05')])).toEqual({});
  });

  it('gives two equal charges their own day’s receipt', () => {
    expect(pairs([row('a', 'UBER TRIP', 20, '2026-11-05'), row('b', 'UBER TRIP', 20, '2026-11-08')], [draft('d', 'Uber', 20, '2026-11-08'), draft('e', 'Uber', 20, '2026-11-05')])).toEqual({ a: 'e', b: 'd' });
  });

  it('counts an order confirmation and its receipt as one', () => {
    const drafts = [draft('d', 'Uline', 88, '2026-11-05', { reference: 'S1' }), draft('e', 'Uline', 88, '2026-11-05', { reference: 'S1', updatedAt: 2 })];
    expect(pairs([row('a', 'ULINE CANADA', 88, '2026-11-06')], drafts)).toEqual({ a: 'd' });
  });

  it('never offers one that was turned down, or that another cost holds', () => {
    const rows = [row('a', 'ULINE CANADA', 88, '2026-11-05')], d = draft('d', 'Uline', 88, '2026-11-05');
    expect(pairs(rows, [d], { turnedDown: () => ['d'] })).toEqual({});
    const held = id => [{ id, vendor: 'Uline', amount: 88, currency: 'CAD', date: '2026-11-05' }];
    expect(pairs(rows, [d], { expenses: held('other') })).toEqual({});
    expect(pairs(rows, [d], { expenses: held('e-a') })).toEqual({ a: 'd' });
  });
});
