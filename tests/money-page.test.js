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
    jobs: { state: () => 'new', could: () => ({}), log: () => ({}), limit: () => 50, done: () => [] },
  };
  return hand;
}

beforeAll(async () => {
  app = await loadApp({ books: [makeBook({ id: 'bk', title: 'Harbour Lights', listPrice: 40 })] });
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
    await vi.waitFor(() => expect(text($('money-body'))).toContain('INK HOUSE'));
    expect(text($('money-body').querySelector('.mp-ask'))).toBe('Is this Printing & Production?');
    byText($('money-body'), 'Yes, file it').click();
    await vi.waitFor(() => expect(text($('money-said'))).toContain('Filed as Printing & Production.'));
    expect(M.hand.pressed).toEqual([{ bankFileCat: 'a', cat: 'Printing & Production' }]);
    expect(text($('money-body'))).not.toContain('INK HOUSE');
    byText($('money-said'), 'Undo').click();
    await vi.waitFor(() => expect(text($('money-body'))).toContain('INK HOUSE'));
  });

  it('is asked on the phone’s Money tab too, with what you are owed and what is missing', async () => {
    const { moneyScreen } = await import('../src/app/phone/money.js');
    const host = document.createElement('div');
    host.innerHTML = moneyScreen().bd;
    expect(text(host.querySelector('h1'))).toBe('1 to sort');
    expect(text(host.querySelector('.mp-ask'))).toBe('Is this Printing & Production?');
    expect(text(host.querySelector('.two-sums'))).toContain('still owed to you');
    for (const place of ['Stripe', 'Bank', 'Receipts', 'Tax Centre', 'Costs of a book', 'Every sale', 'Pay codes']) expect(all('.apps button', host).some((b) => text(b).startsWith(place)), place).toBe(true);
  });
});
