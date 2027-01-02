// The Money page's rules: what goes in the one list and its one question, what you are owed, what is missing a receipt, and
// that no job acts before a yes.
import { describe, expect, it } from 'vitest';
import { costsWithoutReceipt, payNext, saleTracks, spentIn, sumsOf, whoOwes } from '../src/lib/money-figures.js';
import { findLikelyDoubles } from '../src/lib/ledger-checks-doubles.js';
import { didInMonth, jobKey, jobOn, jobsDone, jobState, jobToOffer, mayBeInBooks, mayFileItself } from '../src/lib/money-jobs.js';
import { questionFor, receiptsForCharges, sameShop, shareOut, toSort } from '../src/lib/money-sort.js';

const line = (id, over = {}) => ({ id, out: true, place: 'waiting', as: '', guess: '', guessCat: '', bill: null, maybe: null, locked: false, date: '2026-12-10', name: 'CLOUD ATTIC 4412', amount: 12, currency: 'CAD', ...over });
const receipt = (key, over = {}, item = {}) => ({ key, kind: 'receipt', state: 'ready', title: 'Cloud Attic', draft: { vendor: 'Cloud Attic', amount: 12, currency: 'CAD', date: '2026-12-09', category: 'Software & Subscriptions', ...over }, ...item });
const ids = (list) => list.map((x) => x.id);

describe('a charge and the receipt that came for it', () => {
  it('are one question', () => {
    const list = toSort({ lines: [line('a')], reviews: [receipt('r')] });
    expect(ids(list)).toEqual(['line:a']);
    expect(questionFor(list[0])).toMatchObject({ how: 'pair', file: 'Software & Subscriptions', ask: 'Is this Software & Subscriptions?' });
    expect(questionFor(list[0], 'Tides').ask).toBe('Is this Software & Subscriptions for Tides?');
  });
  it.each([['another amount', { amount: 12.01 }], ['another currency', { currency: 'USD' }], ['another shop', { vendor: 'Ink House' }], ['eight days apart', { date: '2026-12-02' }], ['no amount read', { amountUnknown: true }]])('are two when it has %s', (_, over) => {
    expect(ids(toSort({ lines: [line('a')], reviews: [receipt('r', over)] })).sort()).toEqual(['line:a', 'review:r']);
  });
  it('are left apart when two charges fit one receipt equally well', () => {
    expect(receiptsForCharges([line('a'), line('b')], [receipt('r')]).size).toBe(0);
  });
  it('knows a shop by a word that means something', () => {
    expect(sameShop('POS PURCHASE STAPLES #44', 'Staples Canada')).toBe(true);
    expect(sameShop('THE SHOP TORONTO', 'Another Shop Toronto')).toBe(false);
  });
});

it('a receipt for a charge that is a cost already is its proof, never a second cost', () => {
  const done = line('a', { place: 'done', as: 'business' });
  const [x] = toSort({ lines: [done], reviews: [receipt('r', {}, { duplicate: true })] });
  expect(x.filed.id).toBe('a');
  expect(questionFor(x)).toMatchObject({ how: 'onto', yes: 'Yes, keep it there' });
  const [personal] = toSort({ lines: [line('a', { place: 'aside', as: 'personal' })], reviews: [receipt('r')] });
  expect(personal.filed).toBeNull();
});

it('puts what one press can answer first, what was put off last, and leaves out what is sure or locked', () => {
  const list = toSort({
    lines: [line('hard', { name: 'ODD PLACE', amount: 3 }), line('easy', { name: 'OTHER', amount: 5, guess: 'personal', date: '2026-11-01' }), line('sure', { name: 'X1' }), line('locked', { locked: true }), line('late', { name: 'Z', guess: 'personal' })],
    sure: new Set(['sure']), skip: ['line:late'],
  });
  expect(ids(list)).toEqual(['line:easy', 'line:hard', 'line:late']);
});

describe('what you are owed', () => {
  const bill = (id, left, over = {}) => ({ bookId: 'bk', left, state: 'open', inv: { id, storeId: 's', num: id, dueDate: '2026-12-20', currencyCode: 'CAD', ...over } });
  const from = { artists: [], codeOf: () => 'CAD', codeOn: (i) => i.currencyCode, today: '2027-01-01' };
  const shop = (amountOwed) => ({ key: 'quay', name: 'Quay Books', parts: [{ bookId: 'bk', st: { id: 's', amountOwed } }] });
  it('counts a shop’s balance and its bill once, whichever is larger', () => {
    expect(sumsOf(whoOwes({ ...from, shops: [shop(60)], invoices: [bill('i', 60)] }))).toEqual({ CAD: 60 });
    expect(sumsOf(whoOwes({ ...from, shops: [shop(100)], invoices: [bill('i', 60)] }))).toEqual({ CAD: 100 });
  });
  it('shares an invoice for two books out before it is set against each balance', () => {
    const two = { ...bill('i', 100), inv: { id: 'i', storeId: 's', num: 'i', dueDate: '2026-12-20', currencyCode: 'CAD', total: 100, items: [{ bookId: 'bk', qty: 1, unitPrice: 60 }, { bookId: 'b2', qty: 1, unitPrice: 40 }] } };
    const both = { key: 'quay', name: 'Quay Books', parts: [{ bookId: 'bk', st: { id: 's', amountOwed: 60 } }, { bookId: 'b2', st: { id: 't', amountOwed: 40 } }] };
    const books = [{ id: 'bk', title: 'A' }, { id: 'b2', title: 'B' }];
    expect(sumsOf(whoOwes({ ...from, books, shops: [both], invoices: [two] }))).toEqual({ CAD: 100 });
    expect(sumsOf(whoOwes({ ...from, books, shops: [{ ...both, parts: [both.parts[0]] }], invoices: [two] }))).toEqual({ CAD: 100 });
  });
  it('never adds currencies together, and says what is late', () => {
    const rows = whoOwes({ ...from, shops: [], invoices: [{ ...bill('a', 20), state: 'late' }, bill('b', 30, { currencyCode: 'USD' })] });
    expect(sumsOf(rows)).toEqual({ CAD: 20, USD: 30 });
    expect(sumsOf(rows, 'late')).toEqual({ CAD: 20 });
    expect(rows[0].daysLate).toBe(12);
  });
});

it('splits a month by kind, in whole cents', () => {
  const cost = (amount, _cat, date = '2026-12-03') => ({ amount, currency: 'CAD', baseAmount: amount, date, _cat });
  const out = spentIn([cost(0.1, 'A'), cost(0.2, 'A'), cost(5, 'B'), cost(9, 'B', '2026-11-30')], '2026-12', {});
  expect(out).toMatchObject({ total: 5.3, count: 3 });
  expect(out.kinds.map((k) => [k.name, k.amount])).toEqual([['B', 5], ['A', 0.3]]);
});

it('does not ask for a receipt where there never is one', () => {
  const costs = [{ id: 1, amount: 5, date: '2026-12-01', vendor: 'Ink' }, { id: 2, amount: 5, date: '2026-12-02', ref: 'stripe-fees-2026-12' }, { id: 3, amount: 5, date: '2026-12-03', receipt: 'https://x.example/r.pdf' }];
  expect(costsWithoutReceipt(costs).map((e) => e.id)).toEqual([1]);
});

it('lists artists to pay and the subscriptions of the next month', () => {
  const list = payNext({ today: '2027-01-01', artists: [{ id: 'bk', name: 'Ada', pay: 10, code: 'CAD' }, { id: 'x', name: 'No', pay: 0, code: 'CAD' }], subscriptions: [{ id: 's', name: 'Cloud', date: '2027-01-09', amount: 4, currency: 'USD' }, { id: 'far', name: 'Far', date: '2027-04-01', amount: 4, currency: 'USD' }] });
  expect(list.map((x) => x.name)).toEqual(['Ada', 'Cloud']);
});

it('only says a sale is in the bank when the bank says so', () => {
  const sale = { id: 'a', name: 'A', date: '2026-12-01', amount: 1, currency: 'CAD' };
  expect(saleTracks([sale, { ...sale, paid: true }, { ...sale, paid: true, inBank: true }]).map((s) => s.step)).toEqual([1, 2, 3]);
});

describe('a charge shared between books', () => {
  const sums = (s) => s.parts.map((p) => p.amount);
  it('goes out evenly to the cent, and around what was typed', () => {
    expect(shareOut(10, ['a', 'b', 'c'])).toEqual({ parts: [{ bookId: 'a', amount: 3.34 }, { bookId: 'b', amount: 3.33 }, { bookId: 'c', amount: 3.33 }], left: 0, ok: true });
    expect(sums(shareOut(10, ['a', '', 'c'], { a: '4.99' }))).toEqual([4.99, 2.51, 2.5]);
  });
  it('can only be filed when it adds up and every book has something', () => {
    expect(shareOut(10, ['a'])).toMatchObject({ ok: false, left: 0 });
    expect(shareOut(10, ['a', 'b'], { a: '4', b: '5' })).toMatchObject({ ok: false, left: 1 });
    expect(shareOut(10, ['a', 'b'], { a: '12' })).toMatchObject({ ok: false, left: -2 });
    expect(shareOut(10, ['a', 'b'], { a: '10' })).toMatchObject({ ok: false, left: 0 });
    expect(shareOut(10, ['a', 'b'], { a: '-3', b: '10' }).ok).toBe(false);
    expect(shareOut(10, ['a', 'b'], { a: 'x' }).ok).toBe(false);
    expect(shareOut(0.1, ['a', 'b'], { a: '0.07', b: '0.03' }).ok).toBe(true);
  });
  it('is never taken for the same cost twice', () => {
    const part = (id, over) => ({ id, _scope: 'business', _cur: 'CAD', _cat: 'Printing', desc: 'Ink House', date: '2026-12-10', amount: 20, currency: 'CAD', bankLine: 'L1', ...over });
    expect(findLikelyDoubles([part(1, { bankSplitId: 's0' }), part(2, { bankSplitId: 's1' })])).toEqual([]);
    expect(findLikelyDoubles([part(1), part(2)])).toHaveLength(1);
  });
});

it('asks about one purchase that is in the books twice', () => {
  const [x] = toSort({ twice: [{ id: 'd', shop: { name: 'Ink House' }, amount: 20, currency: 'CAD', drop: { date: '2026-12-10' }, keep: {} }] });
  expect(x).toMatchObject({ id: 'twice:d', kind: 'twice', name: 'Ink House', amount: 20 });
  expect(questionFor(x)).toMatchObject({ how: 'twice', yes: 'Yes, keep one' });
});

describe('the jobs', () => {
  it('say how many they did this month, old ones included, never one that was taken back', () => {
    const log = { [jobKey('aside', 'a')]: { job: 'aside', at: 5 }, [jobKey('aside', 'b')]: { job: 'aside', past: true, did: 6, at: 50 }, [jobKey('aside', 'c')]: { job: 'aside', past: true, at: 6 }, [jobKey('file', 'd')]: { job: 'file', undone: true, at: 6 }, [jobKey('receipts', 'e')]: { job: 'receipts', at: 99 }, x: { done: true, at: 5 } };
    expect(didInMonth(log, (at) => at < 10)).toEqual({ aside: 2 });
  });
  it('are off until somebody says yes, and a no is not asked again', () => {
    for (const id of /** @type {const} */ (['receipts', 'file', 'aside', 'sales'])) { expect(jobState({}, id)).toBe('new'); expect(jobOn({}, id)).toBe(false); }
    expect(jobToOffer({}, {})).toBeNull();
    expect(jobToOffer({}, { aside: 2 })?.id).toBe('aside');
    expect(jobToOffer({ jobs_aside: { choice: 'off' } }, { aside: 2 })).toBeNull();
  });
  it('keep what was undone out of the list of what was done', () => {
    expect(jobsDone({ [jobKey('aside', 'a')]: { job: 'aside', at: 1 }, [jobKey('aside', 'b')]: { job: 'aside', undone: true } }).map((j) => j.key)).toEqual(['job:aside:a']);
  });
  it('file a receipt only when nothing is left to ask', () => {
    const item = { state: 'ready' }, draft = { amount: 12, category: 'Software' }, habit = { category: 'Software', count: 3, of: 3 };
    expect(mayFileItself(item, draft, habit, 50)).toBe(true);
    expect(mayFileItself({ ...item, duplicate: true }, draft, habit, 50)).toBe(false);
    expect(mayFileItself({ state: 'needs-you' }, draft, habit, 50)).toBe(false);
    expect(mayFileItself(item, draft, { ...habit, count: 2, of: 2 }, 50)).toBe(false);
    expect(mayFileItself(item, draft, { ...habit, of: 4 }, 50)).toBe(false);
    expect(mayFileItself(item, draft, habit, 11.99)).toBe(false);
    expect(mayFileItself(item, { ...draft, amountUnknown: true }, habit, 50)).toBe(false);
  });
});

describe('a receipt that may be in the books already waits for the owner', () => {
  const draft = { vendor: 'Ink House', amount: 41.2, currency: 'CAD', date: '2026-12-10' };
  const cost = (over) => ({ vendor: 'Ink House', amount: 41.2, currency: 'CAD', date: '2026-12-08', ...over });
  it.each([
    ['the same bill two days apart', [cost()], [], true],
    ['typed by hand, with no shop of its own', [cost({ vendor: '', desc: 'Ink house paper' })], [], true],
    ['last month’s bill', [cost({ date: '2026-11-10' })], [], false],
    ['another amount', [cost({ amount: 41.21 })], [], false],
    ['a shop whose costs are a book’s', [cost({ amount: 9, date: '2026-01-01', _bookId: 'bk' })], [], true],
    ['an order and then its receipt, both waiting', [], [cost()], true],
    ['nothing like it', [], [], false],
  ])('%s', (_, costs, waiting, held) => expect(mayBeInBooks(draft, costs, waiting)).toBe(held));
});
