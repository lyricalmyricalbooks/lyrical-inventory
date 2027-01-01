// @vitest-environment jsdom
import { describe, expect, test, vi } from 'vitest';
import { saleMethod, fairDaySummary, readCurrentFair, saveCurrentFair, fairSyncPill, registerSalesForDay, eventTime, FAIR_METHODS, FAIR_UNDO_MS, readLastMethod, rememberMethod, undoOpen, soldLabel, countLabel, fairTileHtml, keepScreenAwake, appendRegisterLog, registerLogAsHist, removeRegisterSale, REGISTER_LOG_LIMIT } from '../src/lib/fair-mode.js';
import { calls, on } from '../src/lib/actions.js';

const memStore = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };

describe('payment memory', () => {
  test('defaults to the card reader and remembers a real method', () => {
    const st = memStore();
    expect(readLastMethod(st)).toBe('Card');
    rememberMethod('Stripe QR', st);
    expect(readLastMethod(st)).toBe('Stripe QR');
  });
  test('ignores unknown values and storage that throws', () => {
    const st = memStore();
    rememberMethod('Bitcoin', st);
    expect(readLastMethod(st)).toBe('Card');
    const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
    expect(() => rememberMethod('Cash', broken)).not.toThrow();
    expect(readLastMethod(broken)).toBe('Card');
  });
  test('every method is one the register already records', () => {
    expect(FAIR_METHODS.map(m => m.value)).toEqual(['Card', 'Stripe QR', 'Bank Transfer', 'Cash', 'Comp/Gift']);
  });
});

describe('undo window', () => {
  test('open right after the sale, closed after the window or for a future time', () => {
    expect(undoOpen(1000, 1000)).toBe(true);
    expect(undoOpen(1000, 1000 + FAIR_UNDO_MS)).toBe(true);
    expect(undoOpen(1000, 1001 + FAIR_UNDO_MS)).toBe(false);
    expect(undoOpen(2000, 1000)).toBe(false);
    expect(undoOpen(undefined, 1000)).toBe(false);
  });
});

test('labels read naturally', () => {
  expect(soldLabel(1, '€20.00')).toBe('Sold 1 book · €20.00');
  expect(soldLabel(3, '')).toBe('Sold 3 books');
  expect(countLabel(0)).toBe('0 books');
});

describe('tile', () => {
  const stock = (onHand, inCart) => ({ tracked: true, onHand, remaining: onHand - inCart, level: onHand - inCart < 0 ? 'short' : 'ok' });
  test('tap adds one; minus appears only once in the sale', () => {
    const empty = fairTileHtml({ id: 'b1', title: 'Moth <Poems>', priceText: '€20.00', qty: 0, stock: stock(5, 0) });
    expect(empty).toContain(on.click('posUpdateQty', 'b1', 1));
    expect(empty).not.toContain('fm-tile-minus');
    expect(empty).toContain('Moth &lt;Poems&gt;');
    expect(empty).toContain('5 left');
    const inCart = fairTileHtml({ id: 'b1', title: 'Moth', priceText: '€20.00', qty: 2, stock: stock(5, 2) });
    expect(inCart).toContain('is-in-cart');
    expect(inCart).toContain(on.click('posUpdateQty', 'b1', -1));
    expect(inCart).toContain('3 left');
  });
  test('last copy, sold out and untracked stock', () => {
    expect(fairTileHtml({ id: 'a', title: 'A', priceText: '1', qty: 0, stock: stock(1, 0) })).toContain('Last copy');
    const out = fairTileHtml({ id: 'a', title: 'A', priceText: '1', qty: 0, stock: stock(0, 0) });
    expect(out).toContain('Sold out');
    expect(out).toContain('is-out');
    expect(fairTileHtml({ id: 'a', title: 'A', priceText: '1', qty: 0, stock: { tracked: false } })).not.toContain('fm-tile-stock');
  });
  test('an id with a quote cannot break out of the handler', () => {
    const html = fairTileHtml({ id: `x");alert(1);("`, title: 'A', priceText: '1' });
    document.body.innerHTML = html;
    expect(document.querySelector('.fm-tile-add').dataset.action).toBe(calls('posUpdateQty', 'x");alert(1);("', 1));
  });
});

describe('screen wake lock', () => {
  test('requests on start, re-requests when the page comes back, releases on stop', async () => {
    const release = vi.fn(() => Promise.resolve());
    const request = vi.fn(() => Promise.resolve({ release, addEventListener() {} }));
    const doc = document;
    Object.defineProperty(doc, 'visibilityState', { configurable: true, get: () => 'visible' });
    const stop = keepScreenAwake({ wakeLock: { request } }, doc);
    await Promise.resolve(); await Promise.resolve();
    expect(request).toHaveBeenCalledTimes(1);
    stop();
    expect(release).toHaveBeenCalled();
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(request).toHaveBeenCalledTimes(1);
  });
  test('no wake lock support is a quiet no-op', () => {
    expect(() => keepScreenAwake({}, document)()).not.toThrow();
  });
});

describe('upload pill', () => {
  test('says the good news, the waiting count, and no signal', () => {
    expect(fairSyncPill({ online: true, pending: 0 })).toMatchObject({ tone: 'ok', text: 'All uploaded ✓' });
    expect(fairSyncPill({ online: true, pending: 2 }).text).toBe('Uploading · 2 changes waiting to upload');
    expect(fairSyncPill({ online: true, pending: 1, retrying: true }).tone).toBe('failed');
    expect(fairSyncPill({ online: false, pending: 3 })).toMatchObject({ tone: 'offline', text: 'No signal · 3 saved on this phone' });
    expect(fairSyncPill({ online: false, pending: 0 }).text).toBe('No signal · sales save on this phone');
  });
  test('warns loudest when the phone could not store the queue', () => {
    expect(fairSyncPill({ online: false, pending: 2, atRisk: true })).toMatchObject({ tone: 'failed', text: 'Keep the app open · 2 changes waiting to upload' });
  });
});

describe("today's register sales", () => {
  const t = (ms) => `evt-${ms.toString(36)}-abc`;
  const books = [
    { id: 'a', title: 'Harbour', currency: 'CAD', hist: [
      { num: 'POS-2', chan: 'Book Fair', date: '2026-09-24', qty: 1, price: 40, cur: 'CAD', sheetsId: t(2000) },
      { num: 'POS-1', chan: 'Book Fair', date: '2026-09-24', qty: 2, price: 40, cur: 'CAD', sheetsId: t(1000) },
      { num: 'POS-0', chan: 'Book Fair', date: '2026-09-23', qty: 1, price: 40, cur: 'CAD', sheetsId: t(500) },
      { num: 'W-9', chan: 'Website', date: '2026-09-24', qty: 1, price: 40, cur: 'CAD', sheetsId: t(1500) },
      { num: 'POS-3', chan: 'Book Fair', date: '2026-09-24', qty: 1, price: 40, cur: 'CAD', voided: true, sheetsId: t(3000) },
    ] },
    { id: 'b', title: 'Fables', currency: 'EUR', hist: [
      { num: 'POS-1', chan: 'Book Fair', date: '2026-09-24', qty: 1, price: 20, cur: 'EUR', sheetsId: t(1001) },
    ] },
  ];
  test('groups a checkout across books, newest first, only live fair sales from that day', () => {
    const day = registerSalesForDay(books, '2026-09-24');
    expect(day.sales.map((s) => s.num)).toEqual(['POS-2', 'POS-1']);
    expect(day.sales[1].lines.map((l) => l.bookId)).toEqual(['a', 'b']);
    expect(day.sales[1].totals).toEqual({ CAD: 80, EUR: 20 });
    expect(day.totals).toEqual({ CAD: 120, EUR: 20 });
    expect(day.units).toBe(4);
  });
  test('orders by real time even when the short sale numbers wrap', () => {
    const wrapped = [{ id: 'a', title: 'A', hist: [
      { num: 'POS-999990', chan: 'Book Fair', date: 'd', qty: 1, price: 1, sheetsId: t(1_000) },
      { num: 'POS-000010', chan: 'Book Fair', date: 'd', qty: 1, price: 1, sheetsId: t(2_000_000) },
    ] }];
    expect(registerSalesForDay(wrapped, 'd').sales[0].num).toBe('POS-000010');
  });
  test('totals what the customer paid, in the currency they paid in', () => {
    const paidInEuros = [{ id: 'a', title: 'Harbour', currency: 'CAD', hist: [
      // A CAD 40 book rung up in euros at a discount: €25 changed hands.
      { num: 'POS-1', chan: 'Book Fair', date: 'd', qty: 1, price: 40, cur: 'CAD', payment: { currency: 'EUR', amount: 25, rate: 1.6 }, sheetsId: t(1) },
      // A comp: nothing changed hands.
      { num: 'POS-2', chan: 'Book Fair', date: 'd', qty: 1, price: 0, cur: 'CAD', gratuity: true, payment: { currency: 'CAD', amount: 0 }, sheetsId: t(2) },
      // An older row with no payment record keeps the list price.
      { num: 'POS-3', chan: 'Book Fair', date: 'd', qty: 2, price: 40, cur: 'CAD', sheetsId: t(3) },
    ] }];
    const day = registerSalesForDay(paidInEuros, 'd');
    expect(day.totals).toEqual({ EUR: 25, CAD: 80 });
    expect(day.sales.find((s) => s.num === 'POS-1').lines[0]).toMatchObject({ amount: 25, cur: 'EUR' });
    expect(fairDaySummary(day).titles[0].totals).toEqual({ EUR: 25, CAD: 80 });
  });
  test('event ids decode to their time, anything else to 0', () => {
    expect(eventTime(t(123456789))).toBe(123456789);
    expect(eventTime('')).toBe(0);
    expect(eventTime(undefined)).toBe(0);
  });
});

describe('phase 3', () => {
  test('reads the way of paying from a sale note, fair name and all', () => {
    expect(saleMethod('Card · Toronto Art Book Fair')).toBe('Card');
    expect(saleMethod('Stripe QR (printed code, check it arrived in Stripe) · TABF')).toBe('Stripe QR');
    expect(saleMethod('Comp/Gift')).toBe('Comp/Gift');
    expect(saleMethod('')).toBe('Other');
  });
  test('end of day adds up by payment and by book, with copies left', () => {
    const day = { units: 4, totals: { CAD: 120 }, sales: [
      { num: '1', method: 'Card', totals: { CAD: 80 }, lines: [{ bookId: 'a', title: 'Harbour', qty: 2, amount: 80, cur: 'CAD' }] },
      { num: '2', method: 'Stripe QR', totals: { CAD: 40 }, lines: [{ bookId: 'a', title: 'Harbour', qty: 1, amount: 40, cur: 'CAD' }] },
      { num: '3', method: 'Card', totals: { CAD: 0 }, lines: [{ bookId: 'z', title: 'Zine', qty: 1, amount: 0, cur: 'CAD' }] },
    ] };
    const sum = fairDaySummary(day, { a: 7, z: null });
    expect(sum.methods.map((m) => [m.label, m.sales, m.totals.CAD])).toEqual([['Card reader', 2, 80], ['QR / Stripe', 1, 40]]);
    expect(sum.titles[0]).toMatchObject({ title: 'Harbour', units: 3, left: 7, totals: { CAD: 120 } });
    expect(sum.titles[1].left).toBeNull();
    expect(sum.sales).toBe(3);
  });
  test('the fair name is kept for today only, tidied, and cleared when emptied', () => {
    const st = memStore(); st.removeItem = (k) => st.setItem(k, 'null');
    expect(saveCurrentFair('  Toronto   Art Book Fair ', '2026-09-24', st)).toBe('Toronto Art Book Fair');
    expect(readCurrentFair('2026-09-24', st)).toEqual({ name: 'Toronto Art Book Fair', day: '2026-09-24' });
    expect(readCurrentFair('2026-09-25', st)).toBeNull();
    expect(saveCurrentFair('', '2026-09-24', st)).toBeNull();
    expect(readCurrentFair('2026-09-24', st)).toBeNull();
  });
  test('a book with none left asks before adding', () => {
    const html = fairTileHtml({ id: 'a', title: 'A', priceText: '1', qty: 1, stock: { tracked: true, onHand: 1, remaining: 0, level: 'ok' } });
    expect(html).toContain(on.click('fairTileNoneLeft', 'a'));
    expect(html).toContain('aria-label="None left: A');
  });
});

describe('compExpense', () => {
  test('values a comp at print cost in the book currency', async () => {
    const { compExpense } = await import('../src/lib/fair-mode.js');
    const cad = compExpense({ currency: 'CA$', productionCost: 300, maxPrint: 200 }, { qty: 3, date: '2026-11-04', num: 'POS-1', fair: 'Art Fair' });
    expect(cad).toMatchObject({ amount: 4.5, baseAmount: 4.5, currency: 'CAD', cat: 'Marketing & Advertising', ref: 'POS-1', date: '2026-11-04', gratuity: true, comp: true });
    expect(cad.desc).toBe('Comp: 3 copies given away at Art Fair');
    // Another currency waits for its dated rate rather than booking 1:1.
    const eur = compExpense({ currency: '€', productionCost: 300, maxPrint: 200 }, { qty: 1, date: '2026-11-04', num: 'POS-2' });
    expect(eur).toMatchObject({ amount: 1.5, currency: 'EUR', baseAmount: null, fxMissing: true });
    // Nothing to value it by.
    expect(compExpense({ currency: 'CA$', productionCost: 0, maxPrint: 100 }, { qty: 1 })).toBeNull();
    expect(compExpense({ currency: 'CA$', productionCost: 100 }, { qty: 1 })).toBeNull();
  });
});

describe('register log for guest titles', () => {
  test('keeps only the newest entries', () => {
    let log = [];
    for (let i = 0; i < REGISTER_LOG_LIMIT + 5; i++) log = appendRegisterLog(log, { num: `P-${i}` });
    expect(log).toHaveLength(REGISTER_LOG_LIMIT);
    expect(log[0].num).toBe('P-5');
  });

  test("counts in the day's totals in the currency paid", () => {
    const log = [{ num: 'POS-1', date: '2026-11-04', at: 1, qty: 2, unit: 10, amount: 14, cur: 'EUR', method: 'Card' }];
    const day = registerSalesForDay([{ id: 'zine', title: 'Zine', currency: 'CAD', hist: registerLogAsHist(log) }], '2026-11-04');
    expect(day.totals).toEqual({ EUR: 14 });
    expect(day.units).toBe(2);
    expect(day.sales[0].method).toBe('Card');
  });

  test('takes a sale back out, counts and all', () => {
    const pb = { sold: 3, revenue: 30, registerLog: [{ num: 'A', qty: 2, unit: 10 }, { num: 'B', qty: 1, unit: 10 }] };
    expect(removeRegisterSale(pb, 'A')).toBe(2);
    expect(pb).toMatchObject({ sold: 1, revenue: 10 });
    expect(pb.registerLog.map(e => e.num)).toEqual(['B']);
    expect(removeRegisterSale(pb, 'A')).toBe(0);
  });
});
