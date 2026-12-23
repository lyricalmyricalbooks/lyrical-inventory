import { describe, it, expect } from 'vitest';
import { buildDepositMatchPool, matchedIds, matchDepositCandidate, sortDeposits } from '../src/lib/bank-deposits.js';
import { depositHint, isCardPaymentIn, storeOnDeposit } from '../src/lib/bank-deposit-hints.js';
import { findRun } from '../src/lib/bank-payouts.js';
import { transferPairMap } from '../src/lib/bank-sort.js';

const books = { hound: { title: 'The Hound', currency: 'CAD' }, altrove: { title: 'Altrove', currency: 'CAD' } };
const card = (id, date, amount, fee, extra = {}) => ({
  sheetsId: `stripe-${id}`, chan: 'Website', date, qty: 1, price: amount,
  payment: { currency: 'CAD', amount, convertedTotal: amount, ...(fee == null ? {} : { fee, feeCurrency: 'CAD' }), ref: id }, ...extra,
});
const web = (id, date, totalPaid, extra = {}) => ({ sheetsId: `web-${id}-x`, webOrderId: id, chan: 'Website', num: id, date, qty: 1, price: totalPaid - 10, totalPaid, notes: 'Website · Stripe', ...extra });
const paid = (id, date, amount, description = 'STRIPE PAYOUT', extra = {}) => ({ id, date, description, amount: -amount, currency: 'CAD', account: 'Chequing', source: 'bank:TD', ...extra });
const poolOf = (hist, more = {}) => buildDepositMatchPool({ books, states: { hound: { hist, ...more } } });

describe('Stripe payouts', () => {
  it('matches a payout to the card sales in it, with each fee taken off', () => {
    const pool = poolOf([
      card('ch_1', '2026-11-20', 50, 1.75), card('ch_2', '2026-11-21', 32, 1.23),
      card('ch_3', '2026-11-22', 60, 2.04), card('ch_4', '2026-11-26', 25, 1.03),
    ]);
    const { best } = matchDepositCandidate(paid('p', '2026-11-25', 30.77 + 57.96), pool);
    expect(best.ids).toEqual(['sale:hound:stripe-ch_2', 'sale:hound:stripe-ch_3']);
    expect(best.answer).toBe('payout');
    expect(best.sublabel).toContain('$92.00 less $3.27 in fees');
  });

  it('handles far more than four sales, and one payment split over two books', () => {
    const many = Array.from({ length: 12 }, (_, i) => card(`ch_${i}`, `2026-11-${String(10 + i).padStart(2, '0')}`, 30 + i, 1.2));
    const pool = buildDepositMatchPool({ books, states: {
      hound: { hist: [...many, card('ch_s', '2026-11-22', 20, 0.6)] },
      altrove: { hist: [card('ch_s-2', '2026-11-22', 40, 1.2)] },
    } });
    const net = many.reduce((s, h) => s + h.price - 1.2, 0) + 58.2;
    const { best } = matchDepositCandidate(paid('p', '2026-11-23', net), pool);
    expect(best.items).toHaveLength(13);
    expect(best.ids).toContain('sale:altrove:stripe-ch_s-2');
  });

  it('uses what the buyer paid on a website order, shipping included, at the usual fee', () => {
    const pool = poolOf([web('LB-1', '2026-11-20', 62)]);
    expect(pool).toHaveLength(1);
    const { best } = matchDepositCandidate(paid('p', '2026-11-24', 62 - 2.1), pool);
    expect(best.id).toBe('sale:hound:web-LB-1-x');
    expect(best.sublabel).toContain('about');
    // A card from abroad costs 0.8% more.
    expect(matchDepositCandidate(paid('p', '2026-11-24', 62 - 2.1 - 0.5), pool).best).not.toBeNull();
    expect(matchDepositCandidate(paid('p', '2026-11-24', 58), pool).best).toBeNull();
  });

  it('never matches a payout to cash, PayPal or an amount that only nearly fits', () => {
    const cash = { sheetsId: 'x1', chan: 'In Person', date: '2026-11-22', qty: 1, price: 57.96 };
    const paypal = web('LB-2', '2026-11-22', 57.96, { notes: 'Website · PayPal' });
    const pool = poolOf([cash, paypal, card('ch_1', '2026-11-22', 60, 2.1)]);
    expect(matchDepositCandidate(paid('p', '2026-11-24', 57.96), pool).best).toBeNull();
  });

  it('gives up when different runs of sales fit the same amount', () => {
    const s = (id, date, net) => ({ id, members: [id], date, order: '', gross: net + 100, fee: 100, net, known: true });
    expect(findRun(3000, '2026-11-20', [s('a', '2026-11-10', 1000), s('b', '2026-11-11', 2000), s('c', '2026-11-15', 3000)])).toBeNull();
    // Two sales for the same price: the older one was paid out first.
    expect(findRun(3000, '2026-11-20', [s('b', '2026-11-12', 3000), s('a', '2026-11-10', 3000)]).items[0].id).toBe('a');
  });

  it('offers a sale to one deposit only, and not at all once it is matched', () => {
    const pool = poolOf([card('ch_1', '2026-11-18', 50, 1.75), card('ch_2', '2026-11-19', 50, 1.75)]);
    const lines = [paid('new', '2026-11-24', 48.25), paid('old', '2026-11-21', 48.25), paid('third', '2026-11-25', 48.25)];
    const got = sortDeposits(lines, { pool });
    const of = id => got.all.find(r => r.line.id === id).bestMatch?.id;
    expect([of('old'), of('new'), of('third')]).toEqual(['sale:hound:stripe-ch_1', 'sale:hound:stripe-ch_2', undefined]);
    const after = sortDeposits(lines, { pool, depositAnswers: { third: { value: 'payout' } }, depositLinks: { third: { id: 'batch:sale:hound:stripe-ch_1+sale:hound:stripe-ch_2' } } });
    expect(after.ready.every(r => !r.bestMatch)).toBe(true);
    expect(after.matched[0].linkedLabel).toBe('2 records in your books');
  });

  it('reads every saved shape of a match', () => {
    expect(matchedIds({ id: 'batch:a+b' })).toEqual(['a', 'b']);
    expect(matchedIds({ ids: ['a', 'b'], id: 'a' })).toEqual(['a', 'b']);
    expect(matchedIds('a')).toEqual(['a']);
    expect(matchedIds({ id: '' })).toEqual([]);
  });
});

describe('Other deposits', () => {
  const stores = ['Driftwood Books', 'Type Books', 'The Book Shop'];

  it('matches a shop paying for several months to the sales it reported', () => {
    const sale = (id, date, amountDue, more = {}) => ({ id, sheetsId: `s${id}`, type: 'Sale', storeName: 'Driftwood Books', date, amountDue, paid: 'pending', cur: 'CAD', ...more });
    const pool = poolOf([], { ledger: [sale(1, '2026-08-01', 60), sale(2, '2026-09-01', 48), sale(3, '2026-10-01', 120), sale(4, '2026-10-02', 9, { storeName: 'Type Books' })] });
    const line = paid('e', '2026-11-20', 168, 'INTERAC E-TRANSFER FROM DRIFTWOOD BOOKS');
    const row = sortDeposits([line], { pool, stores }).ready[0];
    expect(row.bestMatch).toMatchObject({ answer: 'consignment', ids: ['consale:hound:s2', 'consale:hound:s3'] });
  });

  it('knows a shop only by the words that are its own', () => {
    expect(storeOnDeposit({ description: 'E-TRANSFER DRIFTWOOD BOOKS' }, stores)).toBe('Driftwood Books');
    expect(storeOnDeposit({ description: 'E-TRANSFER OTHER BOOKS' }, stores)).toBe('');
    expect(storeOnDeposit({ description: 'E-TRANSFER BOOK' }, stores)).toBe('');
    expect(storeOnDeposit({ description: 'THE BOOK SHOP DEP' }, stores)).toBe('The Book Shop');
  });

  it('suggests what a deposit is, and only suggests', () => {
    const ask = (description, known) => depositHint({ description, amount: -5 }, known);
    expect(ask('CANADA COUNCIL FOR THE ARTS')).toMatchObject({ answer: 'other_income', cat: 'Grant / Funding' });
    expect(ask('INTERAC E-TRANSFER FROM GRANT SMITH', { proc: { processor: 'interac' } })).toBeNull();
    expect(ask('INTEREST PAID')).toMatchObject({ cat: 'Interest & Bank Rebates' });
    expect(ask('PINTEREST ADS')).toBeNull();
    expect(ask('DEPOSIT - CHEQUE')).toBeNull();
    const got = sortDeposits([paid('g', '2026-11-20', 5000, 'CANADA COUNCIL FOR THE ARTS'), paid('c', '2026-11-20', 240, 'DEPOSIT - CHEQUE')]);
    expect(got.ready.map(r => r.line.id)).toEqual(['g']);
    expect(got.review.map(r => r.line.id)).toEqual(['c']);
    expect(got.filedIncome).toEqual([]);
  });

  it('sets a card payment aside, until it is moved back', () => {
    const line = paid('t', '2026-11-20', 2200, 'PAYMENT - THANK YOU');
    expect(isCardPaymentIn(line)).toBe(true);
    expect(sortDeposits([line]).transferIn).toHaveLength(1);
    expect(sortDeposits([line], { depositAnswers: { t: { value: '', at: 5 } } }).transferIn).toHaveLength(0);
  });

  it('pairs money moved between two accounts at the same bank', () => {
    const out = { id: 'o', date: '2026-11-19', description: 'TFR', amount: 2200, currency: 'CAD', source: 'bank:TD', account: 'Chequing' };
    const into = { ...out, id: 'i', date: '2026-11-20', amount: -2200, account: 'Visa' };
    expect(transferPairMap([out, into]).inToOut.get('i')).toBe('o');
    expect(transferPairMap([out, { ...into, account: 'Chequing' }]).inToOut.size).toBe(0);
  });

  it('does not take a deposit for a refund because a cost was the same amount', () => {
    const pool = buildDepositMatchPool({ expenses: [{ id: 'u', date: '2026-11-10', vendor: 'Uline Canada', desc: 'Boxes', amount: 212.4 }] });
    expect(matchDepositCandidate(paid('p', '2026-11-20', 212.4), pool).best).toBeNull();
    expect(matchDepositCandidate(paid('p', '2026-11-20', 212.4, 'ULINE CANADA'), pool).best?.answer).toBe('refund');
    expect(matchDepositCandidate(paid('p', '2026-11-05', 212.4, 'ULINE CANADA'), pool).best).toBeNull();
  });
});
