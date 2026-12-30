// Sales the app wrote down, or read back, with the wrong money: another currency for several copies, a corrected sale,
// a restore from the Google Sheet. The first ones run in the real app.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';
import { buildDepositMatchPool } from '../src/lib/bank-deposits.js';
import { correctedPayment, salePayment } from '../src/lib/money.js';
import { summarizeRecurring } from '../src/lib/recurring.js';
import { restoredSale } from '../src/lib/restored-sale.js';
import { saleCadRate } from '../src/lib/sale-fx.js';

let app, win, editHistEntry;
const $ = (id) => document.getElementById(id);
const saved = { currency: 'CAD', amount: 45, rate: 2 / 3 }; // three copies at €30, written down as one

beforeAll(async () => {
  app = await loadApp({
    books: [
      makeBook({ id: 'harbour', currency: 'CA$', listPrice: 40 }),
      makeBook({ id: 'euro', title: 'Euro Book', currency: '€', listPrice: 30 }),
      makeBook({ id: 'tiers', title: 'Tier Book', currency: 'CA$', listPrice: 40, productionCost: 1000, profitTiers: [{ label: 'Pre Break-even', revenueUpTo: 1000, artistPct: 15 }, { label: 'Post Break-even', revenueUpTo: null, artistPct: 35 }] }),
    ],
    storage: { 'lm-sheets-url': 'https://script.google.com/macros/s/AKfycbTESTTESTTEST/exec' },
  });
  win = app.window;
  ({ editHistEntry } = await import('../src/features/sales-ledger.js'));
}, 60000);
beforeEach(async () => { for (const id of ['harbour', 'euro']) await app.resetBook(id, {}); win.switchBook('harbour'); });

describe('a sale paid in another currency', () => {
  it('counts every copy when typed in by hand', async () => {
    win.switchBook('euro');
    $('m-qty').value = '3';
    $('m-chan').selectedIndex = 0;
    $('m-payment-type').value = [...$('m-payment-type').options].map((o) => o.value).find((v) => v && !/artist/i.test(v));
    $('m-price-cur').value = 'CAD';
    win.onManualCurrencyChange();
    await app.settle(10);
    $('m-price').value = '45';
    $('m-manual-rate').value = '0.6666666667';
    win.calcManualFxRate();
    await win.submitManual();
    await app.settle();
    expect(app.main.states.euro.hist[0].payment).toMatchObject({ currency: 'CAD', amount: 135 });
  });

  it('reads one saved the old way in full, and leaves right ones alone', () => {
    const row = { qty: 3, price: 30, date: '2026-09-01', payment: saved };
    expect(salePayment(row).amount).toBe(135);
    expect(saved.amount).toBe(45); // the record itself is untouched
    expect(saleCadRate(row, 'EUR', {}).rate).toBeCloseTo(1.5, 5);
    const right = { ...saved, amount: 135 };
    expect(salePayment({ ...row, payment: right })).toBe(right);
    expect(salePayment({ ...row, qty: 1, payment: saved })).toBe(saved);
    expect(salePayment({ qty: 3, price: 30 })).toBeUndefined();
    // The book moved from euros to dollars since: two €10 copies paid with CA$40 stay CA$40, and one saved as CA$20 is found.
    const moved = { qty: 2, price: 20, _fx: { from: 'EUR', to: 'CAD', rate: 2 } };
    expect(salePayment({ ...moved, payment: { currency: 'CAD', amount: 40, rate: 0.5 } }).amount).toBe(40);
    expect(salePayment({ ...moved, payment: { currency: 'CAD', amount: 20, rate: 0.5 } }).amount).toBe(40);
  });

  it('follows when the sale is corrected, and comes back when it is undone', () => {
    const s = { stock: 10, sold: 3, revenue: 90, chStats: { Website: { txns: 1, units: 3, revenue: 90 } } };
    const h = { num: 'M1', chan: 'Website', qty: 3, price: 30, date: '2026-09-01', consignmentLink: 'x', payment: { ...saved, amount: 135 } };
    editHistEntry(s, {}, h, { qty: 2, price: 30 });
    expect(h.payment.amount).toBe(90);
    editHistEntry(s, {}, h, { qty: 3, price: 30 });
    expect(h.payment.amount).toBe(135);
    expect(correctedPayment({ qty: 1, price: 0, payment: saved }, 1, 20)).toBe(saved);
  });
});

it('correcting sales never leaves part of a cent in the totals', () => {
  const s = { stock: 10, sold: 3, revenue: 0.3, chStats: { Website: { txns: 1, units: 3, revenue: 0.3 } } };
  editHistEntry(s, {}, { num: 'M1', chan: 'Website', qty: 3, price: 0.1, consignmentLink: 'x' }, { qty: 3, price: 1.1 });
  expect(s.revenue).toBe(3.3);
  expect(s.chStats.Website.revenue).toBe(3.3);
});

describe('restoring from the Google Sheet', () => {
  const sheet = { num: 'M1', chan: 'Website', qty: 1, price: 40, notes: 'Paid', sheetsId: 'a', enteredBy: 'Publisher', payment: { currency: 'CAD', amount: 40, rate: 1 } };

  it('keeps what only this device knows', () => {
    const was = { ...sheet, taxPaid: 2, address: 'Kept', enteredBy: 'Artist', voided: true, voidedReason: 'x', payment: { currency: 'USD', amount: 29, rate: 1.38 } };
    const back = restoredSale(sheet, was);
    expect(back).toMatchObject({ taxPaid: 2, address: 'Kept', enteredBy: 'Artist', payment: { currency: 'USD', amount: 29 } });
    expect(back.voided).toBeUndefined();
    expect(restoredSale({ ...sheet, qty: 2 }, was).payment.amount).toBe(58);
    // Settled on another device since: the Sheet says so, and it is no longer waiting here.
    const held = { ...sheet, artistPending: true, directToArtist: true };
    for (const mark of ['[ARTIST TRANSFER RECEIVED]', '[ARTIST KEPT SHARE]', '[ARTIST KEPT ALL — PUBLISHER CUT FORGIVEN]', '[AUTHOR NET SETTLEMENT RECORDED]', '· Transfer received']) {
      expect(restoredSale({ ...sheet, notes: `Paid ${mark}` }, held)).toMatchObject({ artistPending: false, notes: `Paid ${mark}` });
    }
    expect(restoredSale(sheet, held).artistPending).toBe(true);
  });

  it('reads the Sheet when this device knows nothing', () => {
    expect(restoredSale(sheet)).toBe(sheet);
    expect(restoredSale({ ...sheet, chan: 'Gratuity', price: 0, notes: 'Review · author pile' })).toMatchObject({ gratuity: true, gratSource: 'author', notes: 'Review' });
    expect(restoredSale({ ...sheet, chan: 'Book Fair', price: 0, notes: 'Comp/Gift' })).toMatchObject({ gratuity: true });
    expect(restoredSale({ ...sheet, notes: 'Cash [PENDING ARTIST TRANSFER]' })).toMatchObject({ artistPending: true, directToArtist: true, notes: 'Cash' });
  });

  it('a gift stays a gift and money the artist holds stays waiting', async () => {
    const row = (id, num, chan, price, notes) => ({ _eventId: id, Date: '2026-09-01', Type: 'order', 'Event/Num': num, 'Store/Chan': chan, Qty: 1, Currency: 'CAD', 'Price/Rate': price, 'Total/Amount': price, 'CAD Equivalent': price, Status: 'OK', Notes: notes });
    const rows = [row('g1', 'GRAT-1', 'Gratuity', 0, 'author pile'), row('p1', 'MAN-1', 'In Person', 40, ' [PENDING ARTIST TRANSFER]'), row('n1', 'MAN-2', 'In Person', 40, '')];
    const before = globalThis.fetch;
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ rows }), text: async () => JSON.stringify({ rows }) });
    try {
      // Twice: a second restore must not add the waiting line again.
      for (let i = 0; i < 2; i++) {
        await win.restoreBookDataFromSheets();
        await win.confirmRestoreBookDataFromSheets();
        await app.settle();
      }
    } finally { globalThis.fetch = before; }
    const s = app.main.states.harbour;
    const by = Object.fromEntries(s.hist.map((h) => [h.num, h]));
    expect(by['GRAT-1']).toMatchObject({ gratuity: true, gratSource: 'author' });
    expect(by['MAN-1']).toMatchObject({ artistPending: true, directToArtist: true });
    expect(s.artistTransfers).toEqual([expect.objectContaining({ num: 'MAN-1', total: 40, sheetsId: 'p1' })]);
    expect(by['MAN-2'].artistPending).toBeUndefined();
    expect(s.revenue).toBe(40);

    // Received on another device: a restore counts it here too and clears it from the waiting list.
    rows[1].Notes = '[ARTIST TRANSFER RECEIVED]';
    const fetchNow = globalThis.fetch;
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ rows }), text: async () => JSON.stringify({ rows }) });
    try {
      await win.restoreBookDataFromSheets();
      await win.confirmRestoreBookDataFromSheets();
      await app.settle();
    } finally { globalThis.fetch = fetchNow; }
    expect(app.main.states.harbour.artistTransfers).toEqual([]);
    expect(app.main.states.harbour.revenue).toBe(80);
  });
});

it('a price corrected to nothing and back brings the payment back', () => {
  const row = { qty: 2, price: 20, payment: { currency: 'CAD', amount: 40, rate: 1, convertedTotal: 40 } };
  const free = correctedPayment(row, 2, 0);
  expect(free).toMatchObject({ amount: 0, convertedTotal: 0 });
  expect(correctedPayment({ qty: 2, price: 0, payment: free }, 2, 20)).toEqual(row.payment);
});

describe('figures on the screens', () => {
  it('a yearly plan of 100.00 costs 100.00 a year', () => {
    const sum = summarizeRecurring([{ id: 'a', desc: 'Domain', amount: 100, frequency: 'annual', currency: 'CAD', startDate: '2025-03-01' }], {}, 'CAD', new Date('2026-09-10'));
    expect(sum).toMatchObject({ monthlyBase: 8.33, annualBase: 100 });
  });

  it('a gift is never offered as a bank deposit', () => {
    const hist = [{ num: 'G', qty: 1, price: 0, gratuity: true, date: '2026-09-01' }, { num: 'S', qty: 1, price: 40, date: '2026-09-01' }];
    const pool = buildDepositMatchPool({ books: { bk: { id: 'bk', title: 'Bk', currency: 'CAD' } }, states: { bk: { hist } }, debts: [], expenses: [] });
    expect(pool.map((c) => c.amount)).toEqual([40]);
  });

  it('the stage after break-even has no ceiling', async () => {
    win.switchBook('tiers');
    await app.resetBook('tiers', { hist: Array.from({ length: 30 }, (_, i) => ({ num: `M${i}`, chan: 'Website', qty: 1, price: 40, date: '2026-09-01', sheetsId: `t${i}`, notes: '' })) });
    win.updateDash?.();
    await app.settle();
    const post = [...document.querySelectorAll('.ps-tier-row')].map((r) => r.textContent.replace(/\s+/g, ' ').trim()).find((t) => t.includes('Post Break-even'));
    expect(post).toContain('No cap');
  });
});
