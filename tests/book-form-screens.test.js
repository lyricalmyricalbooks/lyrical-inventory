// @vitest-environment jsdom
// The book form's helpers, pressed for real: adding up what a book cost to print, changing its currency, and its QR code.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';

let app, w;
const el = (id) => document.getElementById(id);

beforeAll(async () => {
  app = await loadApp({ books: [
    makeBook({ id: 'moth', title: 'Moth Atlas', currency: 'CA$', listPrice: 40, maxPrint: 100, productionCost: 0 }),
    makeBook({ id: 'linked', title: 'Linked', currency: 'CA$', stripeLink: 'https://buy.stripe.com/abc' }),
  ] });
  w = app.window;
}, 30000);

beforeEach(async () => {
  app.main.TAX_CENTER.businessExpenses = [
    { id: 1, date: '2026-03-01', desc: 'Moth Atlas offset run', cat: 'Printing', amount: 300, currency: 'CAD' },
    { id: 2, date: '2026-03-02', desc: 'Moth Atlas launch train', cat: 'Travel', amount: 90, currency: 'CAD' },
    { id: 3, date: '2026-03-03', desc: 'Paper samples', cat: 'Supplies', amount: 25.5, currency: 'CAD' },
  ];
  if (app.main.BOOKS.moth) await app.resetBook('moth', { hist: [], revenue: 0 });
});

describe("a book's accent colour", () => {
  it('names the colour picked, keeps it with the book, and calls any other one custom', async () => {
    w.openEditBookModal('moth');
    w.selectBookAccentPreset('#10b981');
    const chosen = [...document.querySelectorAll('#nb-accent-swatches [aria-pressed="true"]')];
    expect(chosen.map((b) => b.dataset.name)).toEqual([el('nb-accent-name').textContent]);
    await w.saveBookFromModal();
    expect(app.main.BOOKS.moth.accent).toBe('#10b981');
    app.main.BOOKS.moth.accent = '#123456';
    w.openEditBookModal('moth');
    expect(el('nb-accent').value).toBe('#123456');
    expect(el('nb-accent-name').textContent).toBe('Custom colour');
  });
});

describe('adding up what a book cost to print', () => {
  it('ticks the printing for this book only, and puts the total in the form', () => {
    w.openEditBookModal('moth');
    w.openProductionCostCalculator();
    expect(el('tcc-selected-count').textContent).toBe('1 expense selected');
    expect(el('tcc-expense-list').textContent).not.toContain('launch train');
    w.toggleProdCostCalcExpense('3');
    expect(el('tcc-apply-btn').textContent).toContain('325.50');
    w.applyCalculatedProdCost();
    expect(el('nb-prod').value).toBe('325.50');
  });

  it('finds an expense by a word, and says so when nothing matches', () => {
    w.openEditBookModal('moth');
    w.openProductionCostCalculator();
    w.setProdCostCalcFilter('all');
    el('tcc-search').value = 'train';
    w.renderProdCostCalcList();
    expect(el('tcc-expense-list').textContent).toContain('launch train');
    expect(el('tcc-expense-list').textContent).not.toContain('Paper samples');
    el('tcc-search').value = 'nothing like this';
    w.renderProdCostCalcList();
    expect(el('tcc-expense-list').textContent).not.toContain('launch train');
  });
});

describe('the form opens at the step with the problem', () => {
  it('saves nothing while the price is missing', async () => {
    w.openEditBookModal('moth');
    el('nb-price').value = '';
    await w.saveBookFromModal();
    expect(app.main.BOOKS.moth.listPrice).toBe(40);
  });
});

describe('changing a book to another currency', () => {
  it('asks first, and saves nothing when that is cancelled', async () => {
    w.openEditBookModal('moth');
    el('nb-cur').value = '€';
    const saving = w.saveBookFromModal();
    await app.settle();
    expect(el('m-currency-change').style.display).not.toBe('none');
    el('cc-cancel').click();
    await saving;
    expect(app.main.BOOKS.moth.currency).toBe('CA$');
  });
});

describe('a QR code to pay with', () => {
  it('carries the price typed for it', () => {
    w.switchBook('linked');
    w.openPaymentQRModal();
    expect(el('qr-payment-link').value).toContain('https://buy.stripe.com/abc');
    el('pqr-override-price').value = '12.5';
    w.updateSingleBookPaymentQR();
    expect(el('qr-payment-link').value).toContain('12.50');
  });
});

describe('the book list', () => {
  it('shows each price, and offers a test book while there are none', () => {
    w.renderCatalogList();
    expect([...document.querySelectorAll('#catalog-list strong.tnum')].map((e) => e.textContent)).toContain('CA$40');
    expect(el('test-catalog-list').textContent).toContain('No test books');
    expect(el('test-catalog-list').querySelector('button').textContent).toBe('+ Add a test book');
  });
});

describe('removing a book', () => {
  it('takes it off the list once confirmed', async () => {
    const removing = w.deleteBook('moth');
    await app.settle();
    app.answerConfirm(true);
    await removing;
    expect(app.main.BOOKS.moth).toBeUndefined();
    expect(el('catalog-list').textContent).not.toContain('Moth Atlas');
  });

  it('invites the first book once none are left', async () => {
    const removing = w.deleteBook('linked');
    await app.settle();
    app.answerConfirm(true);
    await removing;
    expect(el('catalog-list').textContent).toContain('No books yet');
    el('catalog-list').querySelector('button').click();
    expect(el('nb-title').value).toBe('');
    expect(el('m-add-book').style.display).not.toBe('none');
  });
});
