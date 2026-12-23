import { describe, it, expect } from 'vitest';
import { bankDay } from '../src/lib/bank-day.js';
import { prettyShop } from '../src/lib/bank-names.js';
import { firstStep, missingReceipts, monthBounds, monthTitle, monthToOpen, monthWords, planMonth } from '../src/lib/bank-month.js';
import { askStripe, assignPayouts, exactPayout, readPayout } from '../src/lib/bank-stripe-payouts.js';

const NOW = new Date('2026-12-23T12:00:00');
const line = (id, date, amount, description = 'SHOP') => ({ id, date, amount, description, currency: 'CAD', account: 'Visa' });
const none = { combos: [], parts: [], refunds: [] };
const month = over => planMonth({
  month: '2026-11', lines: [], charges: { review: [], confirm: [], done: [] }, deposits: { ready: [], review: [] },
  plan: { ready: [], waiting: [], ask: [] }, extra: none, today: '2026-12-23', ...over,
});

describe('words on the bank check', () => {
  it('shows the year only when it is not this one, and says names properly', () => {
    expect(bankDay('2026-12-18', NOW)).not.toMatch(/2026/);
    expect(bankDay('2025-12-18', NOW)).toMatch(/2025/);
    expect(monthTitle('2026-11', NOW)).toBe('November');
    expect(monthTitle('2025-11', NOW)).toBe('November 2025');
    expect(prettyShop('GOOGLE *WORKSPACE')).toBe('Google Workspace');
    expect(prettyShop('GOOGLE *GOOGLE STORAGE')).toBe('Google Storage');
    expect(prettyShop('INTERAC E-TRANSFER FROM DRIFTWOOD BOOKS')).toBe('Driftwood Books');
    expect(prettyShop('E-TRANSFER TO 123')).not.toBe('');
  });
});

describe('one month of the bank check', () => {
  it('knows the last day of the month and opens on the newest one with something left', () => {
    expect(monthBounds('2028-02')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    const lines = [line('a', '2026-10-03', 5), line('b', '2026-11-03', 5), line('c', '2026-12-03', 5)];
    expect(monthToOpen(lines, new Set(['a', 'b']))).toBe('2026-11');
    expect(monthToOpen(lines, new Set())).toBe('2026-12');
    expect(monthToOpen([], new Set())).toBe('');
  });

  it('only offers a yes for matches exact to the cent, never a worked-out fee, a line put back or a locked one', () => {
    const dep = (id, bestMatch) => ({ line: line(id, '2026-11-05', -10), payee: 'Stripe', bestMatch });
    const sure = { score: 98, diffCents: 0, items: [{}] };
    const ready = [dep('ok', sure), dep('fee', { ...sure, score: 90 }), dep('near', { ...sure, diffCents: 40 }), dep('back', sure), dep('locked', sure), dep('half', { ...sure, score: 99, complete: false }), dep('guess', { score: 100, diffCents: 0 })];
    const p = month({ lines: ready.map(r => r.line), deposits: { ready, review: [] }, depositAnswers: { back: { value: '', at: 1 } }, locked: new Set(['locked']) });
    expect(p.yes.map(y => y.id)).toEqual(['ok']);
    expect(p.tell.deposits.map(r => r.line.id)).toEqual(['fee', 'near', 'back', 'locked', 'half', 'guess']);
    expect(p.toGo).toBe(7);
    expect(p.answered).toBe(0);
  });

  it('settles a refunded charge with its refund, so it is asked about once', () => {
    const cost = { line: line('cost', '2026-11-01', 54) };
    const row = { line: line('back', '2026-11-05', -54), hint: { sure: true, chargeId: 'cost' } };
    const p = month({ lines: [cost.line, row.line], deposits: { ready: [row], review: [] }, plan: { ready: [], waiting: [], ask: [cost] } });
    expect(p.yes.map(y => y.id)).toEqual(['back']);
    expect(p.tell.count).toBe(0);
  });

  it('lists business costs with no receipt, and leaves out files, app labels and ones with none to find', () => {
    const cost = (id, expense, as = 'business') => ({ as, line: line(id, '2026-11-02', 12.5), expense });
    const done = [cost('bare', { id: 1 }), cost('file', { id: 2, receipt: 'x.pdf' }), cost('never', { id: 3 }), cost('mine', null, 'personal')];
    const list = missingReceipts(done, { never: { none: true } });
    expect(list.map(r => [r.id, r.cents])).toEqual([['bare', 1250]]);
  });

  it('walks the steps in order and says when the month is closed', () => {
    const cost = { as: 'business', line: line('a', '2026-11-02', 12.5), expense: { id: 1 } };
    const base = { lines: [cost.line], charges: { review: [], confirm: [], done: [cost] } };
    let p = month(base);
    expect([firstStep(p), monthWords(p, NOW).title]).toEqual(['receipts', 'November: 1 receipt to find']);
    p = month({ ...base, noReceipt: { a: { none: true } } });
    expect([firstStep(p), monthWords(p, NOW).title]).toEqual(['statement', 'November: 1 statement to check']);
    p = month({ ...base, noReceipt: { a: { none: true } }, matchedThrough: () => '2026-11-30' });
    expect(monthWords(p, NOW)).toMatchObject({ title: 'November is closed', clear: true });
    p = month({ ...base, noReceipt: { a: { none: true } }, today: '2026-11-20' });
    expect(monthWords(p, NOW).title).toBe('November is up to date');
  });
});

describe('what Stripe says is in a payout', () => {
  const unix = iso => Date.parse(`${iso}T00:00:00Z`) / 1000;
  const po = { id: 'po_1', amount: 11500, currency: 'cad', arrival_date: unix('2026-12-10'), automatic: true };
  const tx = [
    { type: 'payout', amount: -11500, fee: 0, net: -11500, source: 'po_1' },
    { type: 'charge', amount: 15000, fee: 465, net: 14535, source: { id: 'ch_a', metadata: {} } },
    { type: 'payment', amount: 5000, fee: 175, net: 4825, source: { id: 'py_b', metadata: { order_id: 'web9' } } },
    { type: 'refund', amount: -7860, fee: 0, net: -7860, source: { id: 're_1', charge: 'ch_z' } },
  ];
  const pool = [
    { id: 's1', card: true, members: ['s1'], charges: ['ch_a'], bookId: 'h', bookTitle: 'Harbour Lights' },
    { id: 's2', card: true, members: ['s2', 's3'], charges: [], webOrder: 'web9', bookId: 'm', bookTitle: 'Meadow Hymns' },
  ];
  const deposit = line('d', '2026-12-11', -115);

  it('explains refunds and fees, finding sales by charge or website order', () => {
    const m = exactPayout(readPayout(po, tx), pool);
    expect(m).toMatchObject({ ids: ['s1', 's2', 's3'], score: 99, complete: true, diffCents: 0, answer: 'payout' });
    expect(m.label).toBe('2 card sales and 1 refund · Harbour Lights, Meadow Hymns');
    expect(m.sublabel).toBe('$200.00 less $6.40 in fees, $78.60 refunded');
  });

  it('is never sure when a sale is missing from the books or spoken for, or the list does not add up', () => {
    const payout = readPayout(po, tx);
    expect(exactPayout(payout, pool.slice(0, 1))).toMatchObject({ complete: false, score: 89 });
    expect(exactPayout(payout, pool, new Set(['s1'])).complete).toBe(false);
    expect(readPayout(po, tx.slice(0, 2))).toBeNull();
  });

  it('gives each payout to one deposit, by amount and arrival', () => {
    const p = readPayout(po, tx);
    const got = assignPayouts([deposit, { ...deposit, id: 'twin' }, { ...deposit, id: 'late', date: '2026-12-29' }], [p]);
    expect([...got.keys()]).toEqual(['d']);
  });

  it('asks only for payouts it does not know, and says when the key is not allowed', async () => {
    const calls = [];
    const get = async url => { calls.push(url); return { ok: true, json: async () => ({ data: url.includes('balance_transactions') ? tx : [po], has_more: false }) }; };
    const first = await askStripe([deposit], { key: 'rk', get });
    expect(first.payouts.map(p => p.id)).toEqual(['po_1']);
    expect(calls).toHaveLength(2);
    await askStripe([deposit], { key: 'rk', known: first.payouts, get });
    expect(calls).toHaveLength(2);
    const refused = await askStripe([deposit], { key: 'rk', get: async () => ({ ok: false, status: 403 }) });
    expect(refused).toEqual({ payouts: [], problem: 'permission' });
    const offline = await askStripe([deposit], { key: 'rk', get: async () => { throw new TypeError('fetch'); } });
    expect(offline.problem).toBe('offline');
  });
});
