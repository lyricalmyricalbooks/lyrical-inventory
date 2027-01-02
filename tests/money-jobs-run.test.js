// @vitest-environment jsdom
// The Money page's jobs at work on a real bank check: nothing before a yes, what each one does after it, and an Undo that
// leaves the books as they were.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { localDayPlus } from '../src/lib/calendar-day.js';

const KEY = 'lyrical-bank-check-v1:u1';
const L = (id, date, description, amount) => ({ id, date, description, amount, currency: 'CAD', source: 'bank:TD', account: 'TD Chequing ••1' });
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0)); };
const kept = () => JSON.parse(localStorage.getItem(KEY));
const on = (id) => ({ [`jobs_${id}`]: { choice: 'on', at: 1 } });
const personal = Object.fromEntries(['p1', 'p2', 'p3'].map((id) => [id, { as: 'personal', at: 1 }]));
const LINES = [
  ...[150, 120, 90].map((n, i) => L(`p${i + 1}`, localDayPlus(-n), 'GREEN GROCER', 20 + i)), L('food', localDayPlus(-20), 'GREEN GROCER', 41.2),
  L('ink', localDayPlus(-15), 'INK HOUSE', 58.1), L('odd', localDayPlus(-10), 'ODD PLACE', 12),
];

let deps, costs, hand, saved;
async function open(data = {}) {
  vi.resetModules();
  localStorage.clear();
  localStorage.setItem(KEY, JSON.stringify({ lines: LINES, links: {}, answers: { ...personal, ink: { as: 'business', cat: 'Printing', at: 1 } }, who: {}, rules: [], cursors: {}, prefs: { auto: { startedOn: '2026-01-01', choice: 'off', at: 1 } }, ...data }));
  const { bankHand, mountBankCheck } = await import('../src/features/bank-check.js');
  const host = document.createElement('div');
  document.body.replaceChildren(host);
  await mountBankCheck(host, deps);
  await settle();
  hand = bankHand;
}
const withJob = (id) => open({ prefs: { auto: { startedOn: '2026-01-01', choice: 'off', at: 1 }, ...on(id) } });
const lineOf = (id) => hand.lines().find((l) => l.id === id);

beforeEach(() => {
  costs = []; saved = [];
  let next = 1;
  deps = {
    publisher: () => true, user: () => ({ uid: 'u1' }), service: () => '', ruleCategory: () => '', habitCategory: () => '',
    expenses: () => costs, bookCosts: () => [], categories: ['Printing', 'Other'], ledgerReady: () => true, saveLedger: vi.fn(async () => true),
    fileBankExpense: async (row) => { const e = { id: next++, ...row }; costs.push(e); return e; },
    removeBankExpense: (line, id) => { costs = costs.filter((e) => e.bankLine !== line ); return true; },
    fileBankIncome: vi.fn(), removeBankIncome: vi.fn(), restoreFoundReceipts: vi.fn(async () => {}),
    foundReceiptsFor: (rows, no) => new Map(rows.filter((r) => r.id === 'ink' && !no(r.id).includes('d1')).map((r) => [r.id, { id: 'd1', vendor: 'Ink House', amount: 58.1, currency: 'CAD', date: r.line.date, url: '' }])),
    foundReceiptEmail: () => ({ emailMsgId: 'm1' }),
    addFoundReceipt: vi.fn(async () => ['local:r.pdf']), dropFoundReceipt: vi.fn(async (...args) => { saved.push(args); return true; }),
    bankEnterpriseData: () => ({ books: {}, states: {}, baseCurrency: 'CAD', businessIncome: [], taxCategories: ['Other'] }),
  };
});

describe('setting aside what isn’t business', () => {
  it('does nothing before a yes, and says what it could do', async () => {
    await open();
    expect(lineOf('food').place).toBe('waiting');
    expect(hand.jobs.could().aside).toBe(1);
    expect(deps.addFoundReceipt).not.toHaveBeenCalled();
  });
  it('works with everyday bank costs switched off, touches nothing else, and never repeats what was undone', async () => {
    await withJob('aside');
    expect(lineOf('food')).toMatchObject({ place: 'aside', as: 'personal' });
    expect(lineOf('odd').place).toBe('waiting');
    expect(costs.map((c) => c.bankLine)).toEqual(['ink']);
    const [did] = hand.jobs.done();
    expect(await hand.jobs.undo(did.key)).toBe('');
    expect(lineOf('food').place).toBe('waiting');
    await hand.jobs.set('aside', 'on');
    expect(lineOf('food').place).toBe('waiting');
  });
  it('leaves a line alone when its month was locked since', async () => {
    await withJob('aside');
    const { bank } = await import('../src/features/bank-check-state.js');
    const { reconciledLineMap } = await import('../src/lib/bank-reconcile.js');
    bank.data.reconciliations = { r: { account: 'TD Chequing ••1', statementDate: localDayPlus(-1), status: 'locked', clearedIds: ['food'] } };
    expect(reconciledLineMap(bank.data.reconciliations).has('food')).toBe(true);
    expect(await hand.jobs.undo(hand.jobs.done()[0].key)).toContain('Locked');
    expect(lineOf('food').place).toBe('aside');
  });
});

it('puts a receipt on its cost, and another device can take it off again', async () => {
  await withJob('receipts');
  expect(deps.addFoundReceipt).toHaveBeenCalledTimes(1);
  const [did] = hand.jobs.done();
  expect(did).toMatchObject({ job: 'receipts', name: expect.stringMatching(/ink house/i) });
  expect(await hand.jobs.undo(did.key)).toBe('');
  expect(saved[0]).toEqual(['d1', expect.anything(), ['local:r.pdf'], { emailMsgId: 'm1' }]);
  await hand.jobs.set('receipts', 'on');
  expect(deps.addFoundReceipt).toHaveBeenCalledTimes(1);
});

it('files a bank charge again when the receipt that stood for it is taken back', async () => {
  await open();
  costs = [{ id: 'R', vendor: 'Ink House', amount: 58.1, currency: 'CAD', date: localDayPlus(-15), ref: 'receipt-email:m1' }];
  const { bank } = await import('../src/features/bank-check-state.js');
  bank.data.links.ink = 'R';
  expect(hand.lockedOn(['R'])).toBe('');
  costs = [];
  await hand.unlink(['R']);
  expect(costs.map((c) => [c.bankLine, c.amount])).toEqual([['ink', 58.1]]);
  expect(kept().links.ink).not.toBe('R');
});

it('says a cost a finished month counts on has to stay', async () => {
  await open();
  const { bank } = await import('../src/features/bank-check-state.js');
  bank.data.links.ink = 'R';
  bank.data.reconciliations = { r: { account: 'TD Chequing ••1', statementDate: localDayPlus(-1), status: 'locked', clearedIds: ['ink'] } };
  expect(hand.lockedOn(['R'])).toContain('Locked');
  expect(hand.lockedOn(['other'])).toBe('');
});

it('can take back a match, and “not that one”', async () => {
  costs = [{ id: 'C', desc: 'Odd Place tape', amount: 12, currency: 'CAD', date: localDayPlus(-9) }];
  await open();
  const before = lineOf('odd').place;
  expect(await hand.press({ bankConfirm: 'odd', expense: 'C' })).toContain('counted once');
  expect(lineOf('odd').place).toBe('done');
  await hand.undo(hand.undoMark());
  expect(lineOf('odd').place).toBe(before);
  await hand.press({ bankReject: 'odd' });
  await hand.undo(hand.undoMark());
  expect(lineOf('odd').place).toBe(before);
});

it('shares a charge between books, each part a cost of its own, and takes it back whole', async () => {
  deps.fileBankSplitExpense = async (row) => { const e = { id: 100 + costs.length, ...row }; costs.push(e); return e; };
  deps.removeBankSplitExpenses = async (line) => { costs = costs.filter((e) => e.bankLine !== line); };
  await open();
  const before = lineOf('odd').place, others = costs.length;
  expect(await hand.fileSplit('odd', 'Printing', [{ bookId: 'a', amount: 5 }, { bookId: '', amount: 6 }])).toContain('add up');
  expect(costs).toHaveLength(others);
  expect(await hand.fileSplit('odd', 'Printing', [{ bookId: 'a', amount: 7.01 }, { bookId: '', amount: 4.99 }])).toBe('');
  expect(costs.filter((e) => e.bankLine === 'odd').map((e) => [e.bookId, e.amount, e.cat])).toEqual([['a', 7.01, 'Printing'], ['', 4.99, 'Printing']]);
  expect(lineOf('odd').place).toBe('done');
  expect(hand.sharedWith('odd')).toEqual(['a', '']);
  await hand.undo(hand.undoMark());
  expect(costs.some((e) => e.bankLine === 'odd')).toBe(false);
  expect(lineOf('odd').place).toBe(before);
  expect(hand.sharedWith('odd')).toEqual([]);
});

it('files a charge whose old cost was deleted since, shared or not, instead of counting it as done', async () => {
  deps.fileBankSplitExpense = async (row) => { const e = { id: 100 + costs.length, ...row }; costs.push(e); return e; };
  deps.removeBankSplitExpenses = async (line) => { costs = costs.filter((e) => e.bankLine !== line); };
  await open({ links: { odd: 'gone', food: 'gone2' } });
  expect(await hand.fileSplit('odd', 'Printing', [{ bookId: 'a', amount: 7 }, { bookId: '', amount: 5 }])).toBe('');
  expect(costs.filter((e) => e.bankLine === 'odd')).toHaveLength(2);
  await hand.undo(hand.undoMark());
  expect(costs.some((e) => e.bankLine === 'odd')).toBe(false);
  await hand.press({ bankFileCat: 'food', cat: 'Other' });
  expect(costs.filter((e) => e.bankLine === 'food')).toHaveLength(1);
});

it('knows every cost a charge paid for, also by a match nobody wrote down, a shared charge, and a finished month', async () => {
  const c = (id, n, desc, amount, more) => ({ id, date: localDayPlus(-n), desc, vendor: desc, cat: 'Other', amount, currency: 'CAD', ...more });
  costs = [c('r', 10, 'Odd Place', 12), c('s1', 20, 'Green Grocer', 20), c('s2', 20, 'Green Grocer', 21.2)];
  await open({ links: { food: 's1,s2' } });
  const paid = hand.paidFor();
  expect([...paid.get('r').lines]).toEqual(['odd']);
  expect(paid.get('s1')).toMatchObject({ shared: true });
  const { bank } = await import('../src/features/bank-check-state.js');
  expect(bank.data.links.odd).toBeUndefined();
  const back = await hand.relink(['odd'], 'x');
  expect(bank.data.links.odd).toBe('x');
  await back();
  expect(bank.data.links.odd).toBeUndefined();
  bank.data.reconciliations = { r: { account: 'TD Chequing ••1', statementDate: localDayPlus(-1), status: 'locked', clearedIds: ['odd'] } };
  expect(hand.lockedOn(['r'])).toContain('Locked');
});

describe('a charge that says filed with no cost behind it', () => {
  const filed = { odd: { as: 'business', cat: 'Other', at: 1 }, ...personal };
  const row = (id, more) => ({ id, date: localDayPlus(-9), desc: 'Odd Place Ltd', cat: 'Other', amount: 12, currency: 'CAD', ...more });
  it('is only found, never changed, until it is answered; put back is one cost, and Undo leaves it as it was', async () => {
    await open({ answers: filed, links: { odd: 'gone' } });
    expect(hand.lostCosts()).toMatchObject([{ id: 'odd', amount: 12, category: 'Other', missing: 1, of: 1, like: null }]);
    await hand.commit();
    expect(costs).toEqual([]);
    const { why, undo } = await hand.putCostBack('odd');
    expect(why).toBe('');
    expect(costs).toMatchObject([{ bankLine: 'odd', amount: 12, cat: 'Other' }]);
    expect(hand.lostCosts()).toEqual([]);
    expect(await hand.putCostBack('odd')).toMatchObject({ why: expect.stringContaining('changed') });
    expect(await undo()).toBe('');
    expect(costs).toEqual([]);
    expect(hand.lostCosts()).toHaveLength(1);
    expect(lineOf('odd')).toMatchObject({ place: 'done', as: 'business' });
  });
  it('stays out when it was deleted on purpose, and can be asked again', async () => {
    await open({ answers: filed, links: { odd: 'gone' } });
    const undo = await hand.leaveCostOut('odd');
    expect(hand.lostCosts()).toEqual([]);
    expect(kept().answers.odd).toMatchObject({ as: 'business', cat: 'Other', noCost: true });
    expect(costs).toEqual([]);
    await undo();
    expect(hand.lostCosts()).toHaveLength(1);
  });
  it('may be another cost in the books: then it is matched to that one, not counted again', async () => {
    costs = [row('r')];
    await open({ answers: filed, links: { odd: 'gone' } });
    expect(hand.lostCosts()[0].like.id).toBe('r');
    const { why, undo } = await hand.lostIsThisCost('odd', 'r');
    expect(why).toBe('');
    expect(costs).toHaveLength(1);
    expect(hand.lostCosts()).toEqual([]);
    await undo();
    expect(hand.lostCosts()).toHaveLength(1);
    expect(costs).toHaveLength(1);
  });
  it('never offers a cost that was deleted or voided, or that another charge was matched to by itself', async () => {
    for (const off of [{ deleted: true }, { voided: true }]) {
      costs = [row('r', off)];
      await open({ answers: filed, links: { odd: 'gone' } });
      expect(hand.lostCosts()).toMatchObject([{ id: 'odd', like: null }]);
    }
    costs = [row('r')];
    await open({ lines: [...LINES, L('odd2', localDayPlus(-9), 'ODD PLACE', 12)], answers: filed, links: { odd: 'gone' } });
    expect(kept().links.odd2).toBeUndefined();
    expect(hand.paidFor().get('r')).toBeDefined();
    expect(hand.lostCosts()).toMatchObject([{ id: 'odd', like: null }]);
  });
  it('doesn’t undo a match once its month is finished', async () => {
    costs = [row('r')];
    await open({ answers: filed, links: { odd: 'gone' } });
    const { undo } = await hand.lostIsThisCost('odd', 'r');
    const { bank } = await import('../src/features/bank-check-state.js');
    bank.data.reconciliations = { r: { account: 'TD Chequing ••1', statementDate: localDayPlus(-1), status: 'locked', clearedIds: ['odd'] } };
    expect(await undo()).toContain('Locked');
    expect(bank.data.links.odd).toBe('r');
  });
  it('is not claimed while books are still arriving, for a voided cost, or for one that is there', async () => {
    await open({ answers: filed, links: { odd: 'gone' } });
    const all = deps.bankEnterpriseData;
    deps.bankEnterpriseData = () => ({ ...all(), books: { a: {} } });
    expect(hand.lostCosts()).toEqual([]);
    deps.bankEnterpriseData = () => ({ ...all(), books: { a: {} }, states: { a: { expenses: [] } } });
    expect(hand.lostCosts()).toHaveLength(1);
    deps.bankEnterpriseData = () => ({ ...all(), books: { a: {} }, states: { a: { expenses: [row('gone', { voided: true })] } } });
    expect(hand.lostCosts()).toEqual([]);
    deps.bankEnterpriseData = all;
    deps.ledgerReady = () => false;
    expect(hand.lostCosts()).toEqual([]);
  });
  it('says when only part of a shared charge is gone, and leaves those to be looked at', async () => {
    costs = [row('1', { amount: 7, bankLine: 'odd', bankSplitId: 's0' })];
    await open({ answers: { ...personal, odd: { as: 'business', multiSplit: true, at: 1 } }, links: { odd: '1,2' }, splits: { odd: { rows: [{ cat: 'Other', amount: 7 }, { cat: 'Other', amount: 5 }], at: 1 } } });
    expect(hand.lostCosts()).toMatchObject([{ missing: 1, of: 2, kept: { name: expect.any(String), amount: 7 } }]);
    expect((await hand.putCostBack('odd')).why).toContain('changed');
    expect(costs).toHaveLength(1);
  });
  it('has a partly gone charge filed again without counting the part that stayed twice', async () => {
    costs = [row('1', { amount: 7, bankLine: 'odd', bankSplitId: 's0' })];
    deps.removeBankSplitExpenses = async (line) => { costs = costs.filter((c) => c.bankLine !== line); return true; };
    const rows = [{ cat: 'Other', amount: 7 }, { cat: 'Other', amount: 5 }];
    await open({ answers: { ...personal, odd: { as: 'business', multiSplit: true, at: 1 } }, links: { odd: '1,2' }, splits: { odd: { rows, at: 1 } } });
    await hand.press({ bankBack: 'odd' });
    await hand.press({ bankFileCat: 'odd', cat: 'Other' });
    expect(costs.map((c) => c.amount)).toEqual([12]);
    expect(hand.lostCosts()).toEqual([]);
  });
  it('is refused in a finished month', async () => {
    await open({ answers: filed, links: { odd: 'gone' } });
    const { bank } = await import('../src/features/bank-check-state.js');
    bank.data.reconciliations = { r: { account: 'TD Chequing ••1', statementDate: localDayPlus(-1), status: 'locked', clearedIds: ['odd'] } };
    expect((await hand.putCostBack('odd')).why).toContain('Locked');
    expect(costs).toEqual([]);
  });
});
