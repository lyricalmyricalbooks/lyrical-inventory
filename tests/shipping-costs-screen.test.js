// The shipping costs page, run in the real app: the totals, the filters and
// the search, fixing an order by hand, picking up, dismissing, the CSV, the
// price boxes, and matching a counter receipt to its order.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';

let app;
let screen;

const $ = (id) => document.getElementById(id);
const all = (sel) => [...document.querySelectorAll(sel)];
const text = (el) => (el?.textContent || '').replace(/\s+/g, ' ').trim();
const hub = () => text($('ship-analysis-hub'));
const row = (num) => $(`shipping-ledger-row-${num}`);
const shown = () => all('.shipping-pnl-ledger-row').map((r) => r.id.replace('shipping-ledger-row-', ''));
const order = (book, num) => app.main.states[book].hist.find((h) => h.num === num);
const receipt = (id) => app.main.TAX_CENTER.businessExpenses.find((e) => e.id === id);
const change = async (el, value) => { el.value = value; el.dispatchEvent(new Event('change')); await app.settle(); };
const pressing = async (promise, ok = true) => { await app.settle(); app.answerConfirm(ok); await promise; await app.settle(); };

const sale = (num, name, country, paid, date) => ({
  id: num, num, chan: 'Website', qty: 1, price: 40, date, shipName: name, shipCountry: country, shippingPaid: paid,
});
const postage = (id, amount, date, over = {}) => ({
  id, date, cat: 'Shipping & Postage', desc: 'Shipping Label: Canada Post Xpresspost', amount, currency: 'CAD', baseAmount: amount, ref: `shippo:${id}`, ...over,
});
const linked = (num) => ({ shippingOrderNumber: num, shippingMatchStatus: 'matched' });

beforeAll(async () => {
  app = await loadApp({ books: [makeBook({ id: 'bk', title: 'Harbour Lights' }), makeBook({ id: 'other', title: 'Night Walks', listPrice: 25 })] });
  screen = await app.main.shippingScreen.get();
}, 30000);

beforeEach(async () => {
  await app.resetBook('bk', { hist: [
    sale('#LYRI-100001', 'Mara Quist', 'Canada', 12, '2026-11-02'), sale('#LYRI-100002', 'Ivo Brandt', 'Germany', 20, '2026-11-05'), sale('#LYRI-100004', 'Una Pell', 'Canada', 9, '2026-11-09'),
  ] });
  await app.resetBook('other', { hist: [sale('#LYRI-100003', 'Rosa Lind', 'United States', 15, '2026-11-07')] });
  app.main.TAX_CENTER.businessExpenses = [
    postage('e1', 9, '2026-11-02', linked('#LYRI-100001')), postage('e2', 31, '2026-11-05', linked('#LYRI-100002')),
    postage('e3', 11, '2026-11-08', { desc: 'Canada Post counter', ref: '' }),
  ];
  app.window.switchTab('shipping');
  screen.clearAllShipAnalysisFilters();
  await app.settle();
});

describe('what shipping took in and what it cost', () => {
  it('adds up what customers paid against the postage on their orders', () => {
    expect(hub()).toContain('Shipping revenue 56.00 CAD');
    expect(hub()).toContain('Link coverage 2 / 4 orders');
    expect(text(row('#LYRI-100001'))).toContain('+3.00 CAD');
    expect(text(row('#LYRI-100002'))).toMatch(/Undercharged.*[-−–]11\.00 CAD/);
    // No postage yet is said plainly, never shown as a cost of zero that was settled.
    expect(text(row('#LYRI-100003'))).toContain('Needs link');
  });

  it('files each order under where it went, whatever the country was called', async () => {
    order('bk', '#LYRI-100004').shipCountry = 'Serbia';
    screen.renderShippingAnalysisHub();
    const region = (code) => text(all('.insight-clickable-row').find((r) => /RegionFilter/.test(r.dataset.action) && r.dataset.action.includes(`"${code}"`)));
    expect(region('CA')).toMatch(/Canadian 1 12\.00 CAD/);
    expect(region('US')).toMatch(/USA 1 15\.00 CAD/);
    expect(region('intl')).toMatch(/International 2 29\.00 CAD/);
  });

  it('keeps the search box, the sync button, and a tap-sized box on every row', () => {
    expect($('ship-analysis-search').placeholder).toBe('Order #, name...');
    expect(text($('ship-bc-sync-btn'))).toContain('Sync Big Cartel Shipping');
    expect(all('.ship-order-checkbox').every((b) => b.closest('label.ship-check-hit'))).toBe(true);
    expect($('selectAllShipOrders').closest('label.ship-check-hit')).not.toBeNull();
  });
});

describe('finding an order', () => {
  it('narrows by book, losses, region and search, and clears them together', () => {
    expect(shown()).toEqual(['#LYRI-100004', '#LYRI-100003', '#LYRI-100002', '#LYRI-100001']);
    screen.setShipAnalysisMarginFilter('loss');
    expect(shown()).toEqual(['#LYRI-100002']);
    screen.setShipAnalysisMarginFilter('all');
    screen.toggleShipAnalysisRegionFilter('CA');
    expect(shown()).toEqual(['#LYRI-100004', '#LYRI-100001']);
    screen.onShipAnalysisSearch('quist');
    expect(shown()).toEqual(['#LYRI-100001']);
    screen.clearAllShipAnalysisFilters();
    expect(shown()).toHaveLength(4);
  });

  it('saves the filtered rows as a spreadsheet', async () => {
    const saved = [];
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (blob) => { saved.push(blob); return 'blob:x'; }, revokeObjectURL: () => {} }));
    screen.toggleShipAnalysisRegionFilter('CA');
    screen.downloadFilteredShippingLedgerCSV();
    const csv = await saved[0].text();
    expect(csv).toContain('Mara Quist');
    expect(csv).toContain('Una Pell');
    expect(csv).not.toContain('Ivo Brandt');
  });
});

describe('fixing an order by hand', () => {
  it('saves the postage and what the customer paid, and gives both back when cleared', async () => {
    await change(all('.inline-postage-input[data-on-change*="onInlinePostageChange"]').find((i) => i.dataset.orderId === '#LYRI-100003'), '6.50');
    expect(order('other', '#LYRI-100003')).toMatchObject({ postagePaid: 6.5, manualPostagePaid: true });
    expect(app.cloud.lastSave('other').state.hist[0].postagePaid).toBe(6.5);
    expect(text(row('#LYRI-100003'))).toContain('+8.50 CAD');
    await screen.unlinkManualPostage('other', '#LYRI-100003');
    expect(order('other', '#LYRI-100003').postagePaid).toBeUndefined();
    await change(all('.inline-postage-input[data-on-change*="onInlineShippingPaidChange"]').find((i) => i.dataset.orderId === '#LYRI-100002'), '35');
    expect(order('bk', '#LYRI-100002')).toMatchObject({ shippingPaid: 35, manualShippingPaid: true });
    expect(text(row('#LYRI-100002'))).toContain('+4.00 CAD');
  });

  it('refuses a figure that is not one', async () => {
    await change(all('.inline-postage-input[data-on-change*="onInlinePostageChange"]').find((i) => i.dataset.orderId === '#LYRI-100003'), '-4');
    expect(order('other', '#LYRI-100003').postagePaid).toBeUndefined();
    expect(app.toast()).toContain('Invalid postage cost amount');
  });

  it('marks a pick-up as nothing to post, and takes it back', async () => {
    await screen.markShippingOrderLocalPickup('bk', '#LYRI-100004');
    expect(order('bk', '#LYRI-100004')).toMatchObject({ localPickup: true, postagePaid: 0 });
    expect(text(row('#LYRI-100004'))).toMatch(/pick-up/i);
    await screen.unmarkShippingOrderLocalPickup('bk', '#LYRI-100004');
    expect(order('bk', '#LYRI-100004').localPickup).toBeFalsy();
  });

  it('dismisses only what she ticked, only after asking, and can bring it back', async () => {
    all('.ship-order-checkbox').filter((b) => /10000[34]$/.test(b.value)).forEach((b) => { b.checked = true; });
    await pressing(screen.batchDismissShippingAnalysisOrders(), false);
    expect(shown()).toHaveLength(4);
    all('.ship-order-checkbox').filter((b) => /10000[34]$/.test(b.value)).forEach((b) => { b.checked = true; });
    await pressing(screen.batchDismissShippingAnalysisOrders());
    expect(shown()).toEqual(['#LYRI-100002', '#LYRI-100001']);
    expect(hub()).toContain('Shipping revenue 32.00 CAD');
    await screen.restoreShippingAnalysisOrder('other', '#LYRI-100003');
    expect(shown()).toEqual(['#LYRI-100003', '#LYRI-100002', '#LYRI-100001']);
  });
});

describe('a counter receipt', () => {
  const field = (kind) => document.querySelector(`#postage-match-list [id^="pm-${kind}"], #postage-match-list [id$="-${kind}"]`);

  it('waits in the list until it is linked, then puts its tracking number on the order', async () => {
    expect(text($('postage-match-count'))).toBe('1 to match');
    const name = field('name');
    const key = document.querySelector('.postage-match-row').dataset.key;
    name.value = 'Rosa Lind';
    field('track').value = 'LE 055 214 725 CA';
    field('order').innerHTML = '<option value="#LYRI-100003" selected>#LYRI-100003</option>';
    await screen.linkPostageExpense(key);
    await app.settle();
    expect(receipt('e3')).toMatchObject({ shippingOrderNumber: '#LYRI-100003', shippingMatchStatus: 'matched' });
    expect(order('other', '#LYRI-100003')).toMatchObject({ trackingNumber: 'LE055214725CA', shipped: true });
    expect(text($('postage-match-count'))).toBe('0 to match');
    expect(text(row('#LYRI-100003'))).toContain('+4.00 CAD');
    await screen.unlinkShippoExpense(key);
    expect(receipt('e3').shippingOrderNumber).toBeUndefined();
    expect(text($('postage-match-count'))).toBe('1 to match');
  });

  it('asks for an order and a whole tracking number first', async () => {
    const key = document.querySelector('.postage-match-row').dataset.key;
    field('order').value = '';
    await screen.linkPostageExpense(key);
    expect(app.toast()).toContain('Choose the order this postage paid for');
    field('order').innerHTML = '<option value="#LYRI-100003" selected>#LYRI-100003</option>';
    field('track').value = 'LE0';
    await screen.linkPostageExpense(key);
    expect(app.toast()).toContain('too short');
    expect(receipt('e3').shippingOrderNumber).toBeUndefined();
  });
});

it('shows the stock of the book you pick when writing down a missing website order', async () => {
  app.window.switchBook('bk');
  app.main.states.bk.stock = 40;
  app.main.states.other.stock = 7;
  screen.openRecoverWebsiteOrder('shippo:e2');
  expect(text($('rwo-stock-hint'))).toContain('Harbour Lights stock 40');
  $('rwo-book').value = 'other';
  screen.onRecoverWebsiteOrderBookChange();
  expect(text($('rwo-stock-hint'))).toBe('Night Walks stock 7 → 6 after saving');
});

it('saves the price for one region without touching the others', async () => {
  app.window.switchBook('bk');
  app.window.switchTab('shipping');
  screen.updateManualShippingRates('US', 'base', '27.5');
  await app.settle();
  expect(app.main.states.bk.shippingRates).toMatchObject({ US: { base: 27.5, addon: 10 }, CA: { base: 20, addon: 10 } });
  screen.applySmartShippingRates('CA', 18, 4, 'bk');
  await app.settle();
  expect(app.cloud.lastSave('bk').state.shippingRates).toMatchObject({ US: { base: 27.5 }, CA: { base: 18, addon: 4 } });
  screen.updateManualShippingRates('nowhere', 'base', '1');
  expect(app.main.states.bk.shippingRates.nowhere).toBeUndefined();
});
