// A page follows its book: whoever changes it, the page that is showing draws itself again, and nothing somebody is in the
// middle of is lost. In the real app.
import { beforeAll, beforeEach, expect, test } from 'vitest';
import { changeBook } from '../src/actions/change-book.js';
import { addSaleToState } from '../src/actions/sales-ledger.js';
import { onBookEvent } from '../src/core/store.js';
import { loadApp, makeBook } from './helpers/load-app.js';

const BOOK = 'harbour';
/** @type {any} */
let app;
/** @type {Record<string, (json: string) => void>} */
const fromCloud = {};
const $ = (id) => document.getElementById(id);
const aFrame = () => new Promise((done) => setTimeout(done, 60));
const sale = { chan: 'Book Fair', qty: 2, price: 40, date: '2026-02-01' };

beforeAll(async () => {
  app = await loadApp({
    books: [makeBook({ id: BOOK, currency: 'CA$', profitTiers: [{ label: 'All', revenueUpTo: null, artistPct: 50 }] })],
    overrides: { watchBook: (id, hear) => { fromCloud[id] = hear; return () => {}; } },
  });
  app.window.switchBook(BOOK);
}, 30000);
beforeEach(async () => { await app.resetBook(BOOK, { stock: 100 }); });

const soldElsewhere = (num) => {
  const copy = JSON.parse(JSON.stringify(app.main.states[BOOK]));
  addSaleToState(copy, app.main.BOOKS[BOOK], { ...sale, num });
  fromCloud[BOOK](JSON.stringify(copy));
};

test('a change shows on the page that is open without anybody asking for it', async () => {
  app.window.switchTab('history');
  changeBook(BOOK, 'Sale recorded', (s, book) => { addSaleToState(s, book, { ...sale, num: 'HERE-1' }); });
  await aFrame();
  expect($('hist-body').textContent).toContain('HERE-1');
  await app.settle(10);
  soldElsewhere('THERE-1');
  await aFrame();
  expect($('hist-body').textContent).toContain('THERE-1');
});

test('the revenue at the top counts a sale straight away', async () => {
  app.window.switchTab('dashboard');
  expect($('d-revenue').textContent).toBe('CA$0');
  changeBook(BOOK, 'Sale recorded', (s, book) => { addSaleToState(s, book, { ...sale, num: 'HERE-3' }); });
  app.window.updateDash();
  expect($('d-revenue').textContent).toBe('CA$80');
});

test('a payout being typed survives a sale made on another device', async () => {
  app.window.switchTab('dashboard');
  app.window.toggleArtistPayoutForm(BOOK);
  const currency = $(`ap-cur-${BOOK}`);
  currency.value = 'USD';
  currency.dispatchEvent(new Event('change', { bubbles: true }));
  await app.settle();
  const amount = $(`ap-amount-${BOOK}`);
  amount.value = '40';
  amount.dispatchEvent(new Event('input', { bubbles: true }));
  soldElsewhere('THERE-2');
  await aFrame();
  expect($(`ap-amount-${BOOK}`).value).toBe('40');
  expect($(`ap-cur-${BOOK}`).value).toBe('USD');
  expect($(`ap-fx-row-${BOOK}`).hidden).toBe(false);
  expect($('d-sold').textContent).toBe('2');
});

test('a payout opened to be corrected stays open and filled in, and the page catches up once it is closed', async () => {
  app.window.switchTab('dashboard');
  changeBook(BOOK, 'Payout recorded', (s) => {
    (s.artistPayouts ||= []).push({ id: 'pay-1', amount: 30, cur: 'CA$', date: '2026-02-01', method: 'Cash' });
  });
  await aFrame();
  const form = () => $(`artist-payout-form-${BOOK}`);
  const panel = () => form().closest('[id^="d-"], [id*="sharing"]')?.textContent ?? '';
  await app.window.editArtistPayout(BOOK, 'pay-1');
  const before = panel();
  soldElsewhere('THERE-3');
  await aFrame();
  expect(form().hidden).toBe(false);
  expect($(`ap-amount-${BOOK}`).value).toBe('30.00');
  expect($(`ap-save-${BOOK}`).textContent).toBe('Update payout');
  form().querySelector('[data-action*="toggleArtistPayoutForm"]').click();
  await aFrame();
  expect(form().hidden).toBe(true);
  expect($(`ap-amount-${BOOK}`).value).toBe('');
  expect(panel()).not.toBe(before);
});

test('drawing a page never changes a book, which would draw it again for ever', async () => {
  changeBook(BOOK, 'Sale recorded', (s, book) => { addSaleToState(s, book, { ...sale, num: 'HERE-2' }); });
  for (const page of ['dashboard', 'history', 'consignment', 'expenses', 'website', 'today', 'pos', 'todo']) {
    app.window.switchTab(page);
    await aFrame();
    let changes = 0;
    const stop = onBookEvent('book-changed', () => { changes++; });
    app.window.scheduleRender();
    await aFrame();
    stop();
    expect(changes, page).toBe(0);
  }
});
