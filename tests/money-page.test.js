// The Money page in the real app: one entry in the menu with the way back to the old three, the row that joins its pages, and a
// bank charge answered with its Undo, on the page and on the phone's Money tab.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';

let app, M, nav;
const $ = (id) => document.getElementById(id);
const all = (sel, root = document) => [...root.querySelectorAll(sel)];
const text = (el) => (el?.textContent || '').replace(/\s+/g, ' ').trim();
const byText = (root, label) => all('button', root).find((b) => text(b) === label);

/** A stand-in for the bank check's answers: what it is asked, and lines that stay answered. */
function fakeHand() {
  const lines = [{ id: 'a', out: true, place: 'waiting', as: '', guess: 'business', guessCat: 'Printing & Production', bill: null, maybe: null, locked: false, date: '2026-12-10', name: 'INK HOUSE', amount: 41.2, currency: 'CAD', account: 'Visa' }];
  let mark = null;
  const hand = {
    pressed: [], lines: () => lines, months: () => ['2026-12'],
    month: () => ({ month: '2026-12', total: 1, answered: lines[0].place === 'done' ? 1 : 0, ended: true, sure: [] }),
    undoMark: () => mark,
    async press(ds) { hand.pressed.push(ds); mark = { ds }; lines[0].place = 'done'; lines[0].as = 'business'; return 'Done.'; },
    async undo() { lines[0].place = 'waiting'; return 'Undid it'; },
    addReceipt: async () => false,
    async fileSplit(id, cat, parts) { hand.pressed.push({ id, cat, parts }); mark = { id }; lines[0].place = 'done'; lines[0].as = 'business'; return ''; },
    paidFor: () => new Map(Object.entries(hand.matched || {}).map(([cost, of]) => [cost, { lines: new Set(of), maybe: new Set(), shared: !!hand.shared }])), lockedOn: () => hand.locked || '',
    async relink(of, cost) { hand.relinked.push([of, cost]); return async () => { hand.relinked.push('back'); }; }, relinked: [],
    jobs: { state: () => 'new', could: () => ({}), log: () => ({}), limit: () => 50, done: () => [] },
  };
  return hand;
}

beforeAll(async () => {
  app = await loadApp({ books: [makeBook({ id: 'bk', title: 'Harbour Lights', listPrice: 40 }), makeBook({ id: 'b2', title: 'Ember Season', listPrice: 30 })] });
  ({ M } = await import('../src/features/money-state.js'));
  nav = await import('../src/features/money-nav.js');
  await (await import('../src/core/lazy-screens.js')).moneyScreen.get();
}, 30000);

beforeEach(() => { M.hand = fakeHand(); M.skip = []; M.front = ''; M.said = null; });

describe('the menu', () => {
  it('has one Money entry, and the old three when they are asked back', () => {
    const shown = () => all('.pub-nav [data-menu-money]').filter((b) => !b.hidden).map((b) => b.title);
    nav.setMoneyMenu(true);
    expect(shown()).toEqual(['Money']);
    nav.setMoneyMenu(false);
    expect(shown()).toEqual(['Stripe', 'Expenses', 'Receipts']);
    nav.setMoneyMenu(true);
  });
  it('leads from every one of its pages to the others', async () => {
    for (const [part, tab] of [['stripe', 'reconcile'], ['bank', 'receipts'], ['receipts', 'receipts'], ['in', 'money']]) {
      nav.openMoney(part);
      await app.settle();
      expect($(`tab-${tab}`).classList.contains('active'), part).toBe(true);
      expect(all(`#tab-${tab} [data-money-strip] button`).map((b) => text(b).replace(/\d+\+?$/, '')), part).toEqual(['To sort', 'Money in', 'Money out', 'Stripe', 'Bank check', 'Receipts']);
    }
  });
});

describe('a charge to sort', () => {
  it('is answered by one press, and Undo brings it back', async () => {
    nav.openMoney('sort');
    await vi.waitFor(() => expect(text($('money-body'))).toContain('Ink House'));
    expect(text($('money-body').querySelector('.mp-ask'))).toBe('Is this Printing & Production?');
    byText($('money-body'), 'Yes, file it').click();
    await vi.waitFor(() => expect(text($('money-said'))).toContain('Filed as Printing & Production.'));
    expect(M.hand.pressed).toEqual([{ bankFileCat: 'a', cat: 'Printing & Production' }]);
    expect(text($('money-body'))).not.toContain('Ink House');
    byText($('money-said'), 'Undo').click();
    await vi.waitFor(() => expect(text($('money-body'))).toContain('Ink House'));
  });

  it('is asked on the phone’s Money tab too, with what you are owed and what is missing', async () => {
    const { moneyScreen } = await import('../src/app/phone/money.js');
    const host = document.createElement('div');
    host.innerHTML = moneyScreen().bd;
    expect(text(host.querySelector('h1'))).toBe('1 to sort');
    expect(text(host.querySelector('.mp-ask'))).toBe('Is this Printing & Production?');
    expect(text(host.querySelector('.two-sums'))).toContain('still owed to you');
    for (const place of ['Stripe', 'Bank', 'Receipts', 'Tax Centre', 'Costs of a book', 'Every sale', 'Pay codes']) expect(all('.apps button', host).some((b) => text(b).startsWith(place)), place).toBe(true);
    // The full page opened after it still has its own Undo; under the phone's screens the words go to the phone.
    nav.openMoney('sort');
    M.said = { text: 'Filed.', undo: () => 'ok' };
    M.redraw();
    expect(M.said).toBeTruthy();
    $('tab-money').setAttribute('inert', '');
    M.redraw();
    expect(M.said).toBeNull();
    $('tab-money').removeAttribute('inert');
  });
});

const press = (key, on = document.body) => on.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
async function sorting() {
  nav.openMoney('sort');
  await vi.waitFor(() => expect(text($('money-body'))).toContain('Ink House'));
}

describe('a charge for two books', () => {
  it('is shared in the question, and can only be filed when it adds up', async () => {
    await sorting();
    byText($('money-body'), 'Change').click();
    byText($('money-body'), 'Split it between books').click();
    const cover = (name) => all('.mp-change .mp-covers button').find((b) => b.getAttribute('aria-label') === name);
    cover('Harbour Lights').click();
    expect(byText($('money-body'), 'File it').disabled).toBe(true);
    cover('Ember Season').click();
    const amounts = () => all('.mp-shares input').map((i) => i.value);
    expect(amounts()).toEqual(['20.60', '20.60']);
    const type = (i, value) => { const el = all('.mp-shares input')[i]; el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); };
    type(0, '30');
    expect(amounts()).toEqual(['30', '11.20']);
    type(1, '5');
    expect(text($('money-body').querySelector('.mp-shares'))).toContain('CA$6.20 still to place');
    expect(byText($('money-body'), 'File it').disabled).toBe(true);
    type(1, '');
    byText($('money-body'), 'File it').click();
    await vi.waitFor(() => expect(text($('money-said'))).toContain('shared between Harbour Lights and Ember Season'));
    expect(M.hand.pressed).toEqual([{ id: 'a', cat: 'Printing & Production', parts: [{ bookId: 'bk', amount: 30 }, { bookId: 'b2', amount: 11.2 }] }]);
  });
});

describe('the keyboard', () => {
  it('presses the button that says the letter, and nothing while a field has it', async () => {
    await sorting();
    press('c');
    expect(byText($('money-body'), 'File it')).toBeTruthy();
    press('y', $('money-body').querySelector('.mp-cat select'));
    press('x');
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true }));
    expect(M.hand.pressed).toEqual([]);
    press('c');
    press('y');
    await vi.waitFor(() => expect(text($('money-said'))).toContain('Filed as'));
    press('u');
    await vi.waitFor(() => expect(text($('money-body'))).toContain('Ink House'));
    $('tab-money').setAttribute('inert', '');
    press('y');
    $('tab-money').removeAttribute('inert');
    nav.openMoney('in');
    press('y');
    expect(M.hand.pressed).toHaveLength(1);
  });
});

describe('one purchase in the books twice', () => {
  let tax;
  const cost = (id, over = {}) => ({ id, desc: 'Paper Barn', vendor: 'Paper Barn', cat: 'Printing & Production', amount: 63.27, currency: 'CAD', baseAmount: 63.27, date: '2026-12-12', ...over });
  beforeEach(async () => {
    ({ TAX_CENTER: tax } = await import('../src/core/tax-book.js'));
    tax.businessExpenses = [cost(1, { receipt: 'local:a.pdf', emailMsgId: 'm1' }), cost(2, { bankLine: 'z' })];
    tax.deductionNotes = {};
    M.hand.lines()[0].place = 'done';
    nav.openMoney('in');
  });
  const ask = async () => { nav.openMoney('sort'); await vi.waitFor(() => expect(text($('money-body').querySelector('.mp-ask'))).toBe('Is this one purchase, in your books twice?')); };

  it('keeps one with everything the other had, tells the bank, and Undo puts both back', async () => {
    M.hand.matched = { 2: ['z'] };
    await ask();
    byText($('money-body'), 'Yes, keep one').click();
    await vi.waitFor(() => expect(text($('money-said'))).toContain('One copy of Paper Barn stays'));
    expect(tax.businessExpenses).toMatchObject([{ id: 1, receipt: 'local:a.pdf', bankLine: 'z' }]);
    expect(M.hand.relinked).toEqual([[['z'], '1']]);
    byText($('money-said'), 'Undo').click();
    await vi.waitFor(() => expect(text($('money-said'))).toContain('Taken back'));
    expect(tax.businessExpenses.map((e) => [e.id, e.bankLine])).toEqual([[1, undefined], [2, 'z']]);
    expect(M.hand.relinked[1]).toBe('back');
  });
  it('asks again when the copy that stays has changed since, and takes nothing out', async () => {
    tax.businessExpenses = [cost(1, { receipt: 'local:a.pdf' }), cost(2)];
    await ask();
    Object.assign(tax.businessExpenses[1], { receipt: 'local:b.pdf', emailMsgId: 'm2', bankLine: 'z' });
    delete tax.businessExpenses[0].receipt;
    byText($('money-body'), 'Yes, keep one').click();
    await vi.waitFor(() => expect(text($('money-said'))).toContain('Those two changed since'));
    expect(tax.businessExpenses).toHaveLength(2);
    expect(M.hand.relinked).toEqual([]);
  });
  it('Undo leaves a cost that was filed in between', async () => {
    await ask();
    byText($('money-body'), 'Yes, keep one').click();
    await vi.waitFor(() => expect(text($('money-said'))).toContain('One copy of'));
    tax.businessExpenses.push(cost(9, { desc: 'Other', vendor: 'Other', amount: 5 }));
    byText($('money-said'), 'Undo').click();
    await vi.waitFor(() => expect(text($('money-said'))).toContain('Taken back'));
    expect(tax.businessExpenses.map((e) => e.id)).toEqual([1, 2, 9]);
  });
  it('keeps both, and does not ask again', async () => {
    await ask();
    byText($('money-body'), 'Keep both').click();
    await vi.waitFor(() => expect(text($('money-said'))).toContain('Both stay'));
    expect(tax.businessExpenses).toHaveLength(2);
    expect(text($('money-body'))).not.toContain('in your books twice');
  });
  it('is never asked about two costs the bank paid separately, nor changed in a finished month', async () => {
    M.hand.locked = 'Locked by reconciliation';
    await ask();
    byText($('money-body'), 'Yes, keep one').click();
    await vi.waitFor(() => expect(text($('money-said'))).toContain('Locked'));
    expect(tax.businessExpenses).toHaveLength(2);
    for (const [matched, shared] of [[{ 1: ['y'], 2: ['z'] }, false], [{ 2: ['z'] }, true]]) {
      Object.assign(M.hand, { matched, shared });
      M.redraw();
      expect(text($('money-body'))).not.toContain('in your books twice');
    }
  });
});
