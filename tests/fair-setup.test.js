// @vitest-environment jsdom
// The fair set-up page and the register together, driven through the real app:
// what is typed on the page is what the till charges and what comes home.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';
import { resetFairPlans, fairPlans, saveFairPlan } from '../src/lib/fair-plan-store.js';
import { newPlan } from '../src/lib/fair-plan.js';
import { cloud } from '../src/data/cloud.js';

const HARBOUR = 'harbour';
const ORCHARD = 'orchard';
let app;
let win;
let day;
const kit = () => document.getElementById('m-fair-kit');
const $ = (sel) => kit().querySelector(sel);
const type = (sel, value) => { const el = $(sel); el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
const tap = async (action, id) => { $(`[data-action="${action}"]${id ? `[data-id="${id}"]` : ''}`).click(); await app.settle(); };
const plan = () => fairPlans()[0];
const ahead = (days) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
const atTheFair = (over = {}) => saveFairPlan(newPlan({ id: 'f1', name: 'Zine Fair', start: day, end: ahead(1), currency: 'CAD', float: 50, books: { [HARBOUR]: { qty: 10, price: 30 } }, ...over }));

beforeAll(async () => {
  app = await loadApp({ books: [
    makeBook({ id: HARBOUR, title: 'Harbour Lights', currency: 'CA$', listPrice: 40, maxPrint: 100 }),
    makeBook({ id: ORCHARD, title: 'Orchard Songs', currency: 'CA$', listPrice: 25, maxPrint: 60 }),
  ] });
  win = app.window;
  day = app.main.today();
}, 30000);

beforeEach(async () => {
  resetFairPlans();
  for (const k of Object.keys(localStorage)) if (k.startsWith('lm-fair')) localStorage.removeItem(k);
  localStorage.removeItem('lm-pos-fair');
  await app.resetBook(HARBOUR, { hist: [], stock: 100, sold: 0, revenue: 0, chStats: {} });
  await app.resetBook(ORCHARD, { hist: [], stock: 60, sold: 0, revenue: 0, chStats: {} });
  win.switchTab('pos');
  win.switchPOSSubTab('register');
});

async function sell(bookId, qty) {
  win.posUpdateQty(bookId, qty);
  document.getElementById('pos-payment-method').value = 'Cash';
  win.posCheckout();
  const total = document.getElementById('pos-confirm-total').textContent;
  await win.posConfirmSale();
  await app.settle();
  return total;
}

describe('setting a fair up', () => {
  it('saves what is typed as it is typed, and shows what is left to do', async () => {
    win.switchPOSSubTab('fairkit');
    expect($('h2').textContent).toBe('Which fair are you getting ready for?');
    type('#fs-name', 'Zine Fair');
    type('#fs-start', ahead(9));
    type('#fs-end', ahead(10));
    await tap('fair.done');
    expect($('.fs-fair h2').textContent).toBe('Zine Fair');
    expect($('.fs-count').textContent).toBe('9 days to go');

    type(`.fs-qty[data-id="${HARBOUR}"]`, '3');
    type(`.fs-price[data-id="${HARBOUR}"]`, '30');
    await tap('fair.more', ORCHARD);
    expect(plan().books).toEqual({ [HARBOUR]: { qty: 3, price: 30 }, [ORCHARD]: { qty: 1, price: null } });
    expect($('[data-say="packed"]').textContent).toBe('4');
    expect($('[data-say="worth"]').textContent).toContain('CA$115');
  });

  it('gives way to a fair that arrives from another device, unless a new one was asked for', async () => {
    win.switchPOSSubTab('fairkit');
    atTheFair({ start: ahead(3), end: ahead(4) });
    expect($('.fs-fair h2').textContent).toBe('Zine Fair');
    await tap('fair.new');
    saveFairPlan(newPlan({ id: 'f2', name: 'Another', start: ahead(1) }));
    expect($('.fs-fair h2').textContent).toBe('Which fair are you getting ready for?');
    await tap('fair.cancel');
  });

  it('warns when more is packed than there is', () => {
    atTheFair({ start: ahead(3), end: ahead(4), books: { [ORCHARD]: { qty: 61 } } });
    win.switchPOSSubTab('fairkit');
    expect($('#fs-warn').textContent).toContain('Orchard Songs: you are packing 61 but have 60.');
    expect($(`.fs-qty[data-id="${ORCHARD}"]`).getAttribute('aria-invalid')).toBe('true');
  });

  it('fills the copies in, never more than are on hand', async () => {
    await app.resetBook(ORCHARD, { hist: [], stock: 4, sold: 0 });
    atTheFair({ start: ahead(3), end: ahead(4), books: {} });
    win.switchPOSSubTab('fairkit');
    await tap('fair.fill');
    expect(plan().books[HARBOUR].qty).toBe(10);
    expect(plan().books[ORCHARD].qty).toBeLessThanOrEqual(10);
  });

  it('ticks, adds and removes things on the checklist', async () => {
    atTheFair({ start: ahead(3), end: ahead(4) });
    win.switchPOSSubTab('fairkit');
    await tap('fair.step', 'checks');
    $('[data-on-change="fair.tick"]').click();
    expect(plan().checks[0].done).toBe(true);
    const before = plan().checks.length;
    await tap('fair.addTo');
    $('#fs-add').value = 'Stapler';
    $('.fs-add').dispatchEvent(new Event('submit', { cancelable: true }));
    expect(plan().checks).toHaveLength(before + 1);
    await tap('fair.editList');
    await tap('fair.checkGone', plan().checks.at(-1).id);
    expect(plan().checks).toHaveLength(before);
  });
});

describe('the till follows the fair', () => {
  it('charges the door price, names the sale, and counts back what is left', async () => {
    atTheFair();
    win.switchPOSSubTab('register');
    expect(document.getElementById('pos-where').textContent).toContain('Selling at Zine Fair · day 1 of 2');
    expect(await sell(HARBOUR, 2)).toBe('CA$60.00');

    const [h] = app.main.states[HARBOUR].hist;
    expect(h).toMatchObject({ chan: 'Book Fair', qty: 2, price: 30 });
    expect(h.notes).toContain('Zine Fair');
    expect(app.main.states[HARBOUR]).toMatchObject({ stock: 98, revenue: 60 });

    win.switchPOSSubTab('fairkit');
    await tap('fair.step', 'after');
    expect([...kit().querySelectorAll('tbody td')].map((td) => td.textContent)).toEqual(['10', '2', '8']);
    expect($('.is-sky .fs-big').textContent).toBe('CA$110.00');
  });

  it('charges the list price again once the fair is over', async () => {
    atTheFair({ start: ahead(-3), end: ahead(-1) });
    win.switchPOSSubTab('register');
    expect(await sell(HARBOUR, 1)).toBe('CA$40.00');
    expect(app.main.states[HARBOUR].hist[0].notes).not.toContain('Zine Fair');
  });

  it('leaves a book without a door price at its list price', async () => {
    atTheFair();
    win.switchPOSSubTab('register');
    expect(await sell(ORCHARD, 1)).toBe('CA$25.00');
  });
});

describe('counting what came home', () => {
  const state = (id = HARBOUR) => app.main.states[id];
  const over = (more = {}) => {
    atTheFair({ start: ahead(-2), end: ahead(-1), ...more });
    win.switchPOSSubTab('fairkit');
  };
  const why = (id, value) => { const el = $(`#fs-w-${id}`); el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); };
  const save = async () => {
    $('#fs-settle').click();
    await app.settle();
    const said = document.getElementById('m-confirm-body').textContent;
    document.getElementById('m-confirm-ok').click();
    for (let i = 0; i < 5; i++) await app.settle();
    return said;
  };

  it('only asks once the last day has come', async () => {
    atTheFair();
    win.switchPOSSubTab('fairkit');
    expect($('[data-count]')).toBeNull();
  });

  it('leaves stock alone while counting, and when everything is there', async () => {
    over();
    expect($(`#fs-c-${HARBOUR}`).placeholder).toBe('10');
    await tap('fair.countRest');
    expect($('#fs-counted').textContent).toContain('All counted');
    expect($('#fs-settle')).toBeNull();
    type(`#fs-c-${HARBOUR}`, '8');
    expect($('.fs-gaprow').textContent).toContain('2 missing');
    expect($('#fs-settle').disabled).toBe(true);
    expect(state()).toMatchObject({ stock: 100, hist: [] });
  });

  it('records a sale nobody rang up, once, at the door price on the last day', async () => {
    over();
    type(`#fs-c-${HARBOUR}`, '8');
    why(HARBOUR, 'cash');
    expect(await save()).toContain('2 sold for cash');
    expect(state().hist).toHaveLength(1);
    expect(state().hist[0]).toMatchObject({ chan: 'Book Fair', qty: 2, price: 30, date: ahead(-1) });
    expect(state()).toMatchObject({ stock: 98, revenue: 60, sold: 2 });
    expect($('#fs-counted').textContent).toContain('All counted');
    expect($('.is-sky .fs-big').textContent).toBe('CA$110.00');
    expect($('#fs-settle')).toBeNull();

    // Taken back in its History, the gap opens again.
    state().hist[0].voided = true;
    win.switchPOSSubTab('fairkit');
    expect($('.fs-gaprow').textContent).toContain('2 missing');
  });

  it('gives copies away without earning anything', async () => {
    over();
    type(`#fs-c-${HARBOUR}`, '9');
    why(HARBOUR, 'gift');
    await save();
    expect(state().hist[0]).toMatchObject({ qty: 1, price: 0, gratuity: true });
    expect(state()).toMatchObject({ stock: 99, revenue: 0, sold: 0 });
    expect($('#fs-counted').textContent).toContain('All counted');
  });

  it('writes lost copies off, once, and says so when it could not', async () => {
    over();
    type(`#fs-c-${HARBOUR}`, '7');
    why(HARBOUR, 'lost');
    const real = cloud.saveSettings;
    cloud.saveSettings = async () => false;
    await save();
    expect(state()).toMatchObject({ stock: 100 });
    expect($('.fs-gaprow').textContent).toContain('3 missing');
    cloud.saveSettings = async () => true;
    await save();
    cloud.saveSettings = real;
    expect(state().ledger.filter((e) => e.type === 'Inventory Disposal')).toMatchObject([{ qty: 3, fair: 'f1', date: ahead(-1) }]);
    expect(state().stock).toBe(97);
    expect($('.fs-book-id small').textContent).toBe('10 packed, 0 sold, 3 written off. All there.');
    state().ledger = [];
  });

  it('corrects the packing number without touching stock', async () => {
    over();
    type(`#fs-c-${HARBOUR}`, '12');
    expect($(`#fs-w-${HARBOUR}`).options).toHaveLength(2);
    why(HARBOUR, 'packed');
    expect(await save()).toContain('packed 12, not 10');
    expect(plan().books[HARBOUR]).toEqual({ qty: 12, price: 30 });
    expect(state()).toMatchObject({ stock: 100, hist: [] });
  });

  it('records every book as its own sale', async () => {
    over({ books: { [HARBOUR]: { qty: 10, price: 30 }, [ORCHARD]: { qty: 5 } } });
    type(`#fs-c-${HARBOUR}`, '9'); why(HARBOUR, 'cash');
    type(`#fs-c-${ORCHARD}`, '4'); why(ORCHARD, 'card');
    await save();
    expect(state().hist[0].num).not.toBe(state(ORCHARD).hist[0].num);
    expect(state(ORCHARD).hist[0]).toMatchObject({ price: 25, qty: 1 });
    expect($('.is-sky .fs-big').textContent).toBe('CA$80.00');
  });
});

it('fills the packing list from the assistant without touching stock', () => {
  win.openFairKitModal({ packing: { [HARBOUR]: 12 } });
  expect($(`.fs-qty[data-id="${HARBOUR}"]`).value).toBe('12');
  expect(app.main.states[HARBOUR].stock).toBe(100);
});

it('shows a book title as text, never as markup', () => {
  atTheFair({ start: ahead(3), end: ahead(4), name: '<img src=x>', extras: [{ id: 'x', title: '<img src=y>', qty: 1 }] });
  win.switchPOSSubTab('fairkit');
  expect(kit().querySelector('img[src="x"], img[src="y"]')).toBeNull();
});
