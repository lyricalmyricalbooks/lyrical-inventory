// The register at a fair: bad signal, a hurried double tap, several books in
// one checkout. Driven through the real app, like sale-recording-behaviour.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';
import { cloud } from '../src/data/cloud.js';

const HARBOUR = 'harbour';
const FABLE = 'fable';
const books = [
  makeBook({ id: HARBOUR, title: 'Harbour Lights', currency: 'CA$', listPrice: 40, maxPrint: 100 }),
  makeBook({ id: FABLE, title: 'Small Fables', currency: 'CA$', listPrice: 25, maxPrint: 50 }),
];

let app;
let win;
const state = (id) => app.main.states[id];

function fillCart(lines, method = 'Cash') {
  win.posSetCurrency('CAD');
  for (const [bookId, qty] of Object.entries(lines)) win.posUpdateQty(bookId, qty);
  document.getElementById('pos-payment-method').value = method;
  win.posCheckout();
}

beforeAll(async () => {
  app = await loadApp({ books });
  win = app.window;
}, 30000);

beforeEach(async () => {
  await app.resetBook(HARBOUR, {});
  await app.resetBook(FABLE, {});
  if (app.main.activeBook !== HARBOUR) win.switchBook(HARBOUR);
  // A dialog closed by the previous test is still playing its close animation:
  // closeM hides it on a 240ms timer, and settle() only drains zero-delay ones.
  // Left alone, the sale-confirm dialog from the last checkout still reads as
  // open here whenever the tests run faster than that timer, so finish the
  // animation now rather than let a test's result depend on the clock.
  for (const el of document.querySelectorAll('.overlay.closing')) {
    el.style.display = 'none';
    el.classList.remove('closing');
  }
});

afterEach(() => { vi.restoreAllMocks(); });

describe('the register holds up at a busy fair', () => {
  it('records a sale once, even when Complete Sale is tapped twice', async () => {
    fillCart({ [HARBOUR]: 1 });
    const first = win.posConfirmSale();
    const second = win.posConfirmSale();
    await Promise.all([first, second]);
    await app.settle();
    expect(state(HARBOUR).hist).toHaveLength(1);
    expect(state(HARBOUR).stock).toBe(99);
  });

  it('records the sale straight away, even when the connection hangs', async () => {
    // A catalogue load that never answers — a fair with one bar of signal.
    const never = new Promise(() => {});
    const original = cloud.loadCatalog;
    cloud.loadCatalog = () => never;
    try {
      fillCart({ [HARBOUR]: 2 });
      win.posConfirmSale(); // deliberately not awaited
      await new Promise(r => setTimeout(r, 0));
      expect(state(HARBOUR).hist).toHaveLength(1);
      expect(state(HARBOUR).hist[0]).toMatchObject({ qty: 2, chan: 'Book Fair' });
      expect(state(HARBOUR).stock).toBe(98);
    } finally {
      cloud.loadCatalog = original;
    }
  });

  it('gives every book in one checkout the same sale number', async () => {
    // Time moves on between rows — each row repaints the screen.
    let t = Date.parse('2026-09-20T10:00:00Z');
    vi.spyOn(Date, 'now').mockImplementation(() => (t += 1500));
    fillCart({ [HARBOUR]: 1, [FABLE]: 1 }, 'Card');
    await win.posConfirmSale();
    await app.settle();
    const a = state(HARBOUR).hist[0].num;
    const b = state(FABLE).hist[0].num;
    expect(a).toMatch(/^POS-/);
    expect(a).toBe(b);
  });

  it('leaves the screen on the book it started on', async () => {
    fillCart({ [HARBOUR]: 1, [FABLE]: 1 });
    await win.posConfirmSale();
    await app.settle();
    expect(app.main.activeBook).toBe(HARBOUR);
  });
});

describe('register-only books', () => {
  // A guest title's sales stay in its register log; clear it so the next
  // test's "today" starts empty.
  afterEach(async () => {
    await app.settle();
    for (const pb of Object.values(app.main.posExtraBooks || {})) pb.registerLog = [];
    // The shared catalogue holds the log too, and the next sale re-reads it.
    await app.main.saveCatalogWithDeletions();
    await app.settle();
  });

  it('counts a register-only book without touching the catalogue ledger', async () => {
    win.openPosBookModal();
    document.getElementById('pb-title').value = 'Fair Zine';
    document.getElementById('pb-price').value = '10';
    await win.savePosBook();
    await app.settle();
    const extras = () => app.cloud.catalog?._posExtra || {};
    const id = Object.keys(extras()).find(k => extras()[k].title === 'Fair Zine');
    expect(id).toBeTruthy();

    fillCart({ [id]: 2, [HARBOUR]: 1 });
    await win.posConfirmSale();
    await app.settle();

    // The tally reaches the cloud catalogue…
    expect(extras()[id]).toMatchObject({ sold: 2, revenue: 20 });
    // The catalogue book in the same cart is recorded normally.
    expect(state(HARBOUR).hist).toHaveLength(1);
  });

  async function addZine(title) {
    win.openPosBookModal();
    document.getElementById('pb-title').value = title;
    document.getElementById('pb-price').value = '10';
    await win.savePosBook();
    await app.settle();
    const extras = app.cloud.catalog?._posExtra || {};
    return Object.keys(extras).find(k => extras[k].title === title);
  }

  it("shows in Fair Mode's Today totals, so the day matches the card reader", async () => {
    const id = await addZine('Today Zine');
    fillCart({ [id]: 2, [HARBOUR]: 1 });
    await win.posConfirmSale();
    await app.settle();
    win.fairOpenToday();
    const total = document.getElementById('fm-today-total').textContent;
    // 2 zines at 10 plus the catalogue book, in one sale.
    expect(total).toMatch(/3 books in 1 sale/);
    expect(document.getElementById('fm-today-list').textContent).toContain('Today Zine');
  });

  it('Fair Mode keeps charging and Undo still works while a guest-title save hangs', async () => {
    const id = await addZine('Hang Zine');
    // The guest title's tally save never answers — a connection that drops
    // mid-save. Every other catalogue save goes through.
    const never = new Promise(() => {});
    const original = cloud.saveCatalog;
    cloud.saveCatalog = (cat) => ((cat?._posExtra?.[id]?.sold || 0) > 0 ? never : original(cat));
    try {
      win.posSetCurrency('CAD');
      win.posUpdateQty(id, 1);
      win.fairCharge('Card'); // deliberately not awaited: its cloud save hangs
      await app.settle();
      expect(app.main.posExtraBooks[id]).toMatchObject({ sold: 1, revenue: 10 });

      // Undo does not wait on the stuck save.
      await win.fairUndoLastSale();
      expect(app.main.posExtraBooks[id]).toMatchObject({ sold: 0, revenue: 0 });

      // The next customer can still be charged.
      win.posUpdateQty(HARBOUR, 1);
      await win.fairCharge('Cash');
      await app.settle();
      expect(state(HARBOUR).hist).toHaveLength(1);
      expect(state(HARBOUR).hist[0]).toMatchObject({ qty: 1, chan: 'Book Fair' });
    } finally {
      cloud.saveCatalog = original;
    }
  });

  it('voids from the Today list, taking the guest title back out', async () => {
    const id = await addZine('Void Zine');
    fillCart({ [id]: 1 });
    await win.posConfirmSale();
    await app.settle();
    const extras = () => app.cloud.catalog?._posExtra || {};
    expect(extras()[id]).toMatchObject({ sold: 1, revenue: 10 });
    const num = extras()[id].registerLog[0].num;
    const p = win.fairVoidSale(num);
    await app.settle();
    app.answerConfirm(true);
    await p;
    await app.settle();
    expect(extras()[id]).toMatchObject({ sold: 0, revenue: 0, registerLog: [] });
  });
});

describe('Fair Mode on a phone', () => {
  function cart(lines) {
    win.posSetCurrency('CAD');
    for (const [bookId, qty] of Object.entries(lines)) win.posUpdateQty(bookId, qty);
  }

  it('records the sale the moment a way to pay is tapped — no confirm dialog', async () => {
    cart({ [HARBOUR]: 2 });
    await win.fairCharge('Card');
    await app.settle();
    expect(state(HARBOUR).hist).toHaveLength(1);
    expect(state(HARBOUR).hist[0]).toMatchObject({ qty: 2, chan: 'Book Fair', notes: 'Card' });
    expect(state(HARBOUR).stock).toBe(98);
    expect(document.getElementById('m-pos-sale-confirm').style.display).not.toBe('flex');
    expect(document.getElementById('fm-undo').hidden).toBe(false);
  });

  it('a double tap on the payment button still records once', async () => {
    cart({ [HARBOUR]: 1 });
    await Promise.all([win.fairCharge('Card'), win.fairCharge('Card')]);
    await app.settle();
    expect(state(HARBOUR).hist).toHaveLength(1);
  });

  it('Undo puts every book in the checkout back and takes the money out', async () => {
    cart({ [HARBOUR]: 1, [FABLE]: 2 });
    await win.fairCharge('Stripe QR');
    await app.settle();
    expect(state(FABLE).stock).toBe(48);
    await win.fairUndoLastSale();
    await app.settle();
    for (const id of [HARBOUR, FABLE]) {
      expect(state(id).hist[0].voided).toBe(true);
      expect(state(id).revenue).toBe(0);
      expect(state(id).sold).toBe(0);
    }
    expect(state(HARBOUR).stock).toBe(100);
    expect(state(FABLE).stock).toBe(50);
    expect(app.main.activeBook).toBe(HARBOUR);
  });

  it('Undo cannot reach a sale once its window has passed, or twice', async () => {
    let t = Date.parse('2026-09-20T10:00:00Z');
    vi.spyOn(Date, 'now').mockImplementation(() => t);
    cart({ [HARBOUR]: 1 });
    await win.fairCharge('Card');
    await app.settle();
    t += 60_000;
    await win.fairUndoLastSale();
    expect(state(HARBOUR).hist[0].voided).toBeFalsy();
    expect(state(HARBOUR).stock).toBe(99);

    cart({ [HARBOUR]: 1 });
    await win.fairCharge('Card');
    await app.settle();
    await win.fairUndoLastSale();
    await win.fairUndoLastSale();
    expect(state(HARBOUR).hist.filter(h => h.voided)).toHaveLength(1);
    expect(state(HARBOUR).stock).toBe(99);
  });
});

describe('Fair Mode with patchy signal', () => {
  function cart(lines) {
    win.posSetCurrency('CAD');
    for (const [bookId, qty] of Object.entries(lines)) win.posUpdateQty(bookId, qty);
  }
  const offline = (v) => Object.defineProperty(win.navigator, 'onLine', { configurable: true, get: () => !v });
  afterEach(() => offline(false));

  it('with no signal, QR points to the printed code and records a sale to check', async () => {
    offline(true);
    cart({ [HARBOUR]: 1 });
    win.fairOpenCharge();
    await win.fairShowQR();
    expect(document.getElementById('fm-qr-offline').hidden).toBe(false);
    expect(state(HARBOUR).hist).toHaveLength(0);
    await win.fairCharge('Stripe QR', { printedQr: true });
    await app.settle();
    expect(state(HARBOUR).hist[0].notes).toMatch(/Stripe QR \(printed code, check it arrived in Stripe\)/);
    expect(state(HARBOUR).stock).toBe(99);
  });

  it("shows today's register takings and voids one sale from the list", async () => {
    cart({ [HARBOUR]: 1, [FABLE]: 1 });
    await win.fairCharge('Card');
    await app.settle();
    cart({ [HARBOUR]: 2 });
    await win.fairCharge('Card');
    await app.settle();
    expect(document.getElementById('fm-today-sum').textContent).toMatch(/^2 sales · /);
    win.fairOpenToday();
    expect(document.querySelectorAll('#fm-today-list .fm-today-sale')).toHaveLength(2);

    const firstNum = state(FABLE).hist[0].num;
    const voiding = win.fairVoidSale(firstNum);
    await app.answerConfirm(true);
    await voiding;
    await app.settle();
    expect(state(FABLE).hist[0].voided).toBe(true);
    expect(state(FABLE).stock).toBe(50);
    expect(state(HARBOUR).hist.find((h) => h.num === firstNum).voided).toBe(true);
    expect(state(HARBOUR).stock).toBe(98);
    expect(document.getElementById('fm-today-sum').textContent).toMatch(/^1 sale · /);
  });

  it('the upload pill reads the real queue', () => {
    offline(true);
    win.dispatchEvent(new win.Event('offline'));
    expect(document.getElementById('fm-sync').textContent).toMatch(/^No signal/);
  });
});

describe('Fair Mode, a whole fair day', () => {
  function cart(lines) {
    win.posSetCurrency('CAD');
    for (const [bookId, qty] of Object.entries(lines)) win.posUpdateQty(bookId, qty);
  }
  afterEach(() => { try { localStorage.removeItem('lm-fair-current'); } catch (_) {} });

  it('labels sales with the fair and sums the day by payment and book', async () => {
    const naming = win.fairSetName();
    await new Promise((r) => setTimeout(r, 0));
    document.getElementById('m-prompt-input').value = 'Toronto Art Book Fair';
    document.getElementById('m-prompt-ok').click();
    await naming;
    expect(document.getElementById('fm-fair-name').textContent).toBe('Toronto Art Book Fair');

    cart({ [HARBOUR]: 2 });
    await win.fairCharge('Card');
    await app.settle();
    cart({ [FABLE]: 1 });
    await win.fairCharge('Stripe QR');
    await app.settle();
    expect(state(HARBOUR).hist[0].notes).toBe('Card · Toronto Art Book Fair');

    win.fairOpenSummary();
    const body = document.getElementById('fm-summary-body').textContent;
    expect(document.getElementById('fm-summary-title').textContent).toBe('End of day · Toronto Art Book Fair');
    expect(body).toMatch(/Card reader/);
    expect(body).toMatch(/QR \/ Stripe/);
    expect(body).toMatch(/Harbour Lights.*2 sold · 98 left/);
    expect(body).toMatch(/3 books in 2 sales/);
  });
});

describe('printed QR sales on the To-do list', () => {
  it('tapping Paid on the To-do line marks every book in that checkout as paid', async () => {
    Object.defineProperty(win.navigator, 'onLine', { configurable: true, get: () => false });
    try {
      win.posSetCurrency('CAD');
      win.posUpdateQty(HARBOUR, 1);
      win.posUpdateQty(FABLE, 1);
      await win.fairCharge('Stripe QR', { printedQr: true });
      await app.settle();
    } finally {
      Object.defineProperty(win.navigator, 'onLine', { configurable: true, get: () => true });
    }
    const num = state(HARBOUR).hist[0].num;
    const btn = document.createElement('button');
    Object.assign(btn.dataset, { fix: 'action', fixTab: 'qr-arrived', fixBook: HARBOUR, fixNum: num });
    document.body.append(btn);
    btn.click();
    await app.settle();
    expect(state(HARBOUR).hist[0].qrConfirmed).toBe(true);
    expect(state(FABLE).hist[0].qrConfirmed).toBe(true);
    btn.remove();
  });
});

describe('changing currency on the phone register', () => {
  it('the switch at the top reprices the tiles, charges in that currency, and is remembered', async () => {
    win.posSetCurrency('CAD');
    const select = document.getElementById('fm-currency');
    expect([...select.options].map((o) => o.value)).toEqual(expect.arrayContaining(['CAD', 'EUR', 'USD']));
    expect(select.value).toBe('CAD');
    select.value = 'EUR';
    select.dispatchEvent(new win.Event('change', { bubbles: true }));
    expect(document.getElementById('pos-currency').value).toBe('EUR');
    expect(document.querySelector('#fm-tiles .fm-tile-price').textContent).toMatch(/€/);
    expect(localStorage.getItem('lm-pos-currency')).toBe('EUR');
    win.posSetCurrency('CAD');
  });
});
