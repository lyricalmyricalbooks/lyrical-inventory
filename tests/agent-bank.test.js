// The assistant on the bank lines, the emailed receipts and the settings: each answer is saved in the real app, then taken
// back, and everything has to stand exactly as it did.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';
import { entriesHtml } from '../src/agent/views/entries-view.js';
import { escapeHtml } from '../src/lib/html.js';
import { BANK_CHANGES } from '../src/agent/change-bank.js';
import { SETTING_CHANGES } from '../src/agent/change-settings.js';
import { cloud } from '../src/data/cloud.js';

let app; let rec; let entriesMod; let rules; let receipts; let settings;
const tax = () => app.main.TAX_CENTER;
const state = () => app.main.states.night;
const plain = (v) => JSON.parse(JSON.stringify(v ?? null));
const line = (id, description, amount, over = {}) => ({ id, date: '2026-12-10', description, amount, currency: 'CAD', source: 'bank:TD', account: 'TD Visa ••1234', ...over });
const LINES = [
  line('paper', 'Paper Trail Supply', 84.5), line('table', 'Pier Market Table', 150), line('press', 'Litho Works', 312), line('mixed', 'Corner Grocer', 60), line('lunch', 'Noodle House', 21.4),
  line('move', 'Moved 0091', 500), line('atm', 'ATM withdrawal', 100), line('news', 'Mailer Monthly', 27), line('train', 'Via Rail', 119.2), line('friend', 'E-TRANSFER TO ROSA DIAZ', 45),
  line('rule', 'Inkwell Depot 0042', 33), line('two', 'Twofold Papers', 80), line('later', 'Quill and Co', 19),
  line('sales', 'STRIPE PAYOUT', -176), line('gift', 'E-TRANSFER FROM OMAR HADDAD', -75), line('interest', 'Interest paid', -3.2), line('shop', 'CORNER BOOKS LTD', -80),
];

const ctx = () => rec.entriesContext();
const prepare = (...changes) => entriesMod.prepareChanges({ changes }, ctx());
const tried = new Set();
const run = async (...changes) => {
  for (const c of changes) tried.add(c.do);
  const out = prepare(...changes);
  expect(out.error || '').toBe('');
  expect(out.rejected).toEqual([]);
  const saved = await rec.saveEntries(out.batch.items);
  await app.settle();
  expect(saved.problem).toBe('');
  const { batch, ...told } = out;
  return { ...saved, batch, told };
};
const undo = async (logged) => {
  const kept = plain(logged);
  const why = rec.whyNotBack(kept);
  if (why) return why;
  await rec.takeBackEntries(kept);
  await app.settle();
  return '';
};
const at = (id) => { const { id: _id, ...l } = ctx().bank.find((x) => x.id === id) || {}; return l; };
const place = (id) => [at(id).place, at(id).as];
const noStamp = (list) => list.map(({ updatedAt: _u, modifiedAt: _m, ...x }) => x);
const books = () => plain({ costs: noStamp(tax().businessExpenses), income: tax().businessIncome || [], recurring: tax().recurring, night: noStamp(state().expenses), rules: tax().expenseRules || [], bank: ctx().bank, bankRules: ctx().bankRules?.map(({ at: _at, ...r }) => r) });
const roundTrip = async (changes, look) => {
  const before = books();
  const { logged, batch, told } = await run(...[].concat(changes));
  await look?.(batch, told);
  expect(books()).not.toEqual(before);
  expect(await undo(logged)).toBe('');
  expect(books()).toEqual(before);
};
const why = (change) => { const out = prepare(change); return out.error || out.rejected[0]?.reason || ''; };
const look = (args) => rules.lookUpRecords(args, ctx());
const waiting = (over = {}) => ({ ref: 'mail-1', msgId: 'm1', vendor: 'Paper Trail', description: 'Envelopes', amount: 18.2, currency: 'CAD', date: '2026-12-08', category: 'Office Supplies', savedFiles: ['https://example.com/r.html'], ...over });

beforeAll(async () => {
  app = await loadApp({ books: [makeBook({ id: 'night', title: 'Night Walks', author: 'Ada Quill', currency: 'CA$', listPrice: 45 })] });
  rec = await import('../src/agent/record-entries.js');
  entriesMod = await import('../src/agent/entries.js');
  rules = await import('../src/agent/change-rules.js');
  receipts = await import('../src/features/receipts.js');
  settings = await import('../src/agent/change-settings-saves.js');
  cloud.saveSettings = async () => true;
  delete tax()._preview;
  cloud.auth = { ...cloud.auth, currentUser: { uid: 'u1' } };
  localStorage.setItem('lyrical-bank-check-v1:u1', JSON.stringify({ lines: LINES, links: {}, answers: {}, who: {}, rules: [], cursors: {} }));
  await app.resetBook('night', { expenses: [], hist: [{ num: 'S-1', sheetsId: 'S-1', date: '2026-12-08', chan: 'Website', qty: 4, price: 45, stripeFee: 4, notes: 'for Rosa', type: 'sale' }], ledger: [], stores: [], invoices: [] });
  Object.assign(tax(), {
    businessExpenses: [{ id: 'b1', date: '2026-12-05', desc: 'Train to Halifax', cat: 'Travel', amount: 120, currency: 'CAD' }, { id: 'b2', date: '2026-12-09', desc: 'Card stock', cat: 'Office Supplies', amount: 50, currency: 'CAD' }, { id: 'b3', date: '2026-12-09', desc: 'Glue', cat: 'Office Supplies', amount: 30, currency: 'CAD' }],
    businessIncome: [], expenseRules: [],
    recurring: [{ id: 'r1', desc: 'Newsletter', cat: 'Software & Subscriptions', amount: 26, currency: 'CAD', frequency: 'monthly', startDate: '2026-12-09', endDate: '', lastInjected: '2026-12-09', paused: false, rateChanges: [] }],
    trips: [{ id: 't1', name: 'Pier Market', destination: 'Halifax', startDate: '2026-12-05', endDate: '2026-12-06' }],
  });
}, 30000);

describe('before the bank is open', () => {
  it('says so in place of guessing', () => {
    expect(look({ kind: 'bank_line' }).error).toMatch(/still opening/);
    expect(why({ do: 'file_bank', id: 'bank_line::paper', as: 'personal' })).toMatch(/not open here/);
  });
  it('opens', async () => {
    await rec.bankFor([{ on: 'bank_line' }]);
    expect(ctx().bank).toHaveLength(LINES.length);
  });
});

describe('what a bank line was, saved and taken back', () => {
  const file = (id, as, more = {}) => ({ do: 'file_bank', id: `bank_line::${id}`, as, ...more });
  it('a business cost', () => roundTrip(file('paper', 'business', { category: 'office supplies' }), () => {
    expect(place('paper')).toEqual(['done', 'business']);
    expect(tax().businessExpenses.find((e) => e.bankLine === 'paper')).toMatchObject({ amount: 84.5, cat: 'Office Supplies' });
  }));
  it('a cost of a fair', () => roundTrip(file('table', 'business', { category: 'Events & Exhibitions', fair: 'pier market' }), () => expect(tax().businessExpenses.find((e) => e.bankLine === 'table').trip).toBe('Pier Market')));
  it('a cost of one book', () => roundTrip(file('press', 'business', { category: 'Printing & Production', bookId: 'night' }), () => expect(state().expenses[0]).toMatchObject({ amount: 312, bankLine: 'press' })));
  it('part of it business', () => roundTrip(file('mixed', 'split', { category: 'Office Supplies', amount: 25 }), () => expect(tax().businessExpenses.find((e) => e.bankLine === 'mixed').amount).toBe(25)));
  it.each([['lunch', 'personal'], ['move', 'transfer'], ['atm', 'cash']])('%s: %s', (id, as) => roundTrip(file(id, as), () => {
    expect(at(id).as).toBe(as);
    expect(tax().businessExpenses.some((e) => e.bankLine === id)).toBe(false);
  }));
  it.each([['sales', 'payout'], ['gift', 'debt_repayment'], ['shop', 'consignment'], ['gift', 'owner_contrib'], ['gift', 'skip']])('%s: %s', (id, as) => roundTrip(file(id, as), () => expect(at(id).as).toBe(as)));
  it('other income, with its kind', () => roundTrip(file('interest', 'other_income'), () => expect(at('interest').as).toBe('other_income')));
  it('several at once', () => roundTrip([file('lunch', 'personal'), file('paper', 'business', { category: 'Office Supplies' })], (batch) => expect(batch.items).toHaveLength(2)));
  it('asks rather than guesses', () => {
    expect(why(file('paper', 'business', { category: 'Snacks' }))).toMatch(/no category called Snacks/);
    expect(why(file('paper', 'payout'))).toMatch(/money out/);
    expect(why(file('sales', 'business'))).toMatch(/money in/);
    expect(why(file('mixed', 'split', { category: 'Office Supplies', amount: 60 }))).toMatch(/How much/);
    expect(why(file('table', 'business', { category: 'Travel', fair: 'Moon Fair' }))).toMatch(/no fair called/);
  });
  it('will not take back over a later answer', async () => {
    const { logged } = await run(file('later', 'personal'));
    await run({ do: 'bank_back', id: 'bank_line::later' });
    await run(file('later', 'cash'));
    expect(await undo(logged)).toMatch(/changed since/);
    expect(at('later').as).toBe('cash');
  });
  it('changes the answer of one that was set aside, and puts a filed one back first', async () => {
    await roundTrip(file('later', 'personal'), () => expect(at('later').as).toBe('personal'));
    expect(why(file('later', 'cash'))).toMatch(/filed as that already/);
    const { logged } = await run(file('paper', 'business', { category: 'Office Supplies' }));
    expect(why(file('paper', 'personal'))).toMatch(/Put it back first/);
    expect(await undo(logged)).toBe('');
  });
  it('the charge of a subscription', () => roundTrip(file('news', 'subscription', { subscription: 'subscription::r1' }), () => expect(at('news').place).toBe('done')));
});

describe('matching a line to the books', () => {
  it('a cost that was there already', async () => {
    const seen = look({ kind: 'bank_line', find: 'via rail' }).records[0];
    expect(seen.couldBe[0]).toMatchObject({ amount: 120 });
    await roundTrip({ do: 'match_bank', id: seen.id, match: ['cost::b1'] }, () => expect(place('train')[0]).toBe('done'));
    expect(tax().businessExpenses.find((e) => e.id === 'b1')).toBeTruthy();
  });
  it('two costs paid together', () => roundTrip({ do: 'match_bank', id: 'bank_line::two', match: ['cost::b2', 'cost::b3'] }, () => expect(place('two')[0]).toBe('done')));
  it('a sale paid out', () => roundTrip({ do: 'match_bank', id: 'bank_line::sales', match: ['sale:night:S-1'] }, () => expect(at('sales').with).toContain('Night Walks')));
  it('refuses what is not there', () => expect(why({ do: 'match_bank', id: 'bank_line::two', match: ['cost::nope'] })).toMatch(/could not be matched/));
});

describe('putting a line back to be looked at', () => {
  it.each([['paper', { as: 'business', category: 'Office Supplies' }], ['press', { as: 'business', category: 'Printing & Production', bookId: 'night' }], ['lunch', { as: 'personal' }], ['sales', { as: 'payout' }]])('%s', async (id, how) => {
    const first = await run({ do: 'file_bank', id: `bank_line::${id}`, ...how });
    await roundTrip({ do: 'bank_back', id: `bank_line::${id}` }, () => expect(at(id).place).toBe('waiting'));
    expect(await undo(first.logged)).toBe('');
  });
});

describe('the names of people', () => {
  it('stay on the card and never go to the AI', async () => {
    const all = JSON.stringify(look({ kind: 'bank_line' })) + JSON.stringify(look({ kind: 'bank_line', find: 'rosa' })) + JSON.stringify(look({ kind: 'bank_line', find: 'omar' })) + JSON.stringify(look({ kind: 'bank_line', find: 'stripe' }));
    expect(all).not.toMatch(/rosa|omar/i);
    expect(look({ kind: 'bank_line', find: 'rosa' }).found).toBe(1);
    const { batch, ...said } = prepare({ do: 'file_bank', id: 'bank_line::friend', as: 'personal' });
    expect(JSON.stringify(said)).not.toMatch(/rosa/i);
    const b = { ...batch, id: 'b1', status: 'open', skipped: [] };
    const html = entriesHtml(b, rec.readCard(b), escapeHtml);
    expect(html).toMatch(/ROSA DIAZ/i);
    expect(html).not.toMatch(/For E-TRANSFER/i);
  });
});

describe('receipts that came by email', () => {
  beforeEach(() => receipts.returnReviewedReceipt(waiting()));
  const drafts = () => plain(receipts.reviewableReceiptDrafts({ refresh: false }).drafts);
  it('is found by its shop', () => expect(look({ kind: 'receipt' }).records[0]).toMatchObject({ from: 'Paper Trail', amount: 18.2 }));
  it('is filed, corrected, and comes back to the list', async () => {
    const before = drafts();
    const { id: found } = look({ kind: 'receipt' }).records[0];
    await roundTrip({ do: 'file_receipt', id: found, amount: 19.2, category: 'Packaging Materials' }, () => {
      expect(tax().businessExpenses.find((e) => e.amount === 19.2)).toMatchObject({ cat: 'Packaging Materials', date: '2026-12-08' });
      expect(drafts()).toHaveLength(0);
    });
    expect(drafts()).toEqual(before);
  });
  it('is thrown away, and comes back', async () => {
    const { id: found } = look({ kind: 'receipt' }).records[0];
    const { logged } = await run({ do: 'drop_receipt', id: found });
    expect(drafts()).toHaveLength(0);
    expect(await undo(logged)).toBe('');
    expect(drafts()).toHaveLength(1);
  });
  it('asks what it came to when the amount could not be read', async () => {
    receipts.editReviewedReceipt(receipts.reviewableReceiptDrafts({ refresh: false }).drafts[0], 'amount', 0);
    expect(why({ do: 'file_receipt', id: look({ kind: 'receipt' }).records[0].id })).toMatch(/could not be read/);
    receipts.returnReviewedReceipt(waiting());
    expect(why({ do: 'file_receipt', id: look({ kind: 'receipt' }).records[0].id })).toBe('');
  });
});

describe('settings', () => {
  const one = (find) => look({ kind: 'setting', find }).records[0].id;
  it.each([
    ['payment terms', 'Net 15'], ['closing line', 'Thank you.\nSee you soon.'], ['email on invoices', 'hello@example.com'], ['business name on the letterhead', 'Night Press'], ['letter on the letterhead', 'Dear reader'], ['postal code you ship from', 'M5V 1A1'],
    ['chit chats', 'off'], ['record themselves', 'off'], ['day or night', 'night'], ['days late', '10'],
  ])('%s', async (find, value) => {
    const kept = plain(settings.settingsNow());
    const { logged } = await run({ do: 'change_setting', id: one(find), value });
    expect(plain(settings.settingsNow())).not.toEqual(kept);
    expect(await undo(logged)).toBe('');
    expect(plain(settings.settingsNow())).toMatchObject(kept);
  });
  it('never tells the AI a contact detail, before or after', async () => {
    const { logged, told } = await run({ do: 'change_setting', id: one('phone on invoices'), value: '416 555 0199' });
    expect(JSON.stringify(told)).not.toContain('0199');
    expect(look({ kind: 'setting', find: 'phone on invoices' }).records[0].is).toMatch(/^set/);
    await undo(logged);
  });
  it('does not turn on emails that send themselves', () => expect(why({ do: 'change_setting', id: one('send themselves'), value: 'on' })).toMatch(/a button of its own/));
  it('says when nothing would change', () => expect(why({ do: 'change_setting', id: one('chit chats'), value: 'on' })).toMatch(/already/));
});

describe('rules that file things by themselves', () => {
  it('for costs', async () => {
    await roundTrip({ do: 'add_rule', list: 'costs', match: 'Staples', category: 'Office Supplies' }, () => expect(tax().expenseRules).toHaveLength(1));
    await run({ do: 'add_rule', list: 'costs', match: 'Staples', category: 'Office Supplies' });
    await roundTrip({ do: 'remove_rule', id: look({ kind: 'sorting_rule', find: 'staples' }).records[0].id }, () => expect(tax().expenseRules).toHaveLength(0));
  });
  it('for the bank, and what is waiting with it', async () => {
    await roundTrip({ do: 'add_rule', list: 'bank', match: 'inkwell depot', as: 'business', category: 'Office Supplies' }, () => {
      expect(at('rule')).toMatchObject({ place: 'done' });
      expect(tax().businessExpenses.some((e) => e.bankLine === 'rule')).toBe(true);
    });
    await run({ do: 'add_rule', list: 'bank', match: 'inkwell depot', as: 'personal' });
    await roundTrip({ do: 'remove_rule', id: look({ kind: 'sorting_rule', find: 'inkwell' }).records[0].id }, () => expect(at('rule').place).toBe('waiting'));
  });
});

it('has tried every change on offer', () => expect([...BANK_CHANGES, ...SETTING_CHANGES].filter((c) => !tried.has(c))).toEqual([]));
