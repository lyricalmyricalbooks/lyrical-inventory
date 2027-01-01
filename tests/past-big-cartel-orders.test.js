// @vitest-environment jsdom
// The shop sold on Big Cartel until 2026. The connection to it is gone, but the
// orders it brought in are part of the books: they stay on the history screen,
// in the sums, findable by number, and in the tax report. This keeps both true.
import { globSync, readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';
import { historyRowSearchWords } from '../src/lib/order-history-search.js';

const ORDERS = [
  // As the scan wrote them, and as the earliest ones were written.
  { num: '#GPWT-916083', chan: 'Website', qty: 2, price: 30, after: 97, date: '2026-09-01', notes: 'Big Cartel', sheetsId: 'bc-GPWT-916083', cur: 'CAD', shipName: 'Dana Reader', shippingPaid: 12, shipped: true, trackingNumber: '7023000000000001', trackingSource: 'bigcartel' },
  { num: '#ABCD-42', chan: 'Big Cartel', qty: 1, price: 30, after: 99, date: '2026-05-04', notes: '', sheetsId: 'bc-ABCD-42', cur: 'CAD' },
];

let app;
beforeAll(async () => {
  app = await loadApp({ books: [makeBook({ id: 'harbour', listPrice: 30 })] });
  await app.resetBook('harbour', {
    stock: 97, sold: 3, revenue: 90,
    chStats: { Website: { txns: 2, units: 3, revenue: 90 } },
    hist: ORDERS.map((o) => ({ ...o })),
  });
  app.window.switchBook('harbour');
  app.window.switchTab('history');
  await app.settle();
}, 30000);

const shown = () => document.getElementById('tab-history').textContent;

describe('orders that came from Big Cartel', () => {
  it('are on the history screen, as website sales', () => {
    expect(shown()).toContain('#GPWT-916083');
    expect(shown()).toContain('#ABCD-42');
    expect([...document.querySelectorAll('#tab-history .ch-bc')].map((el) => el.textContent.trim())).toEqual([expect.stringContaining('Website'), expect.stringContaining('Website')]);
  });

  it('still count: stock, copies sold and money are as they were', () => {
    expect(app.main.states.harbour).toMatchObject({ stock: 97, sold: 3, revenue: 90 });
    expect(app.main.states.harbour.hist).toHaveLength(2);
  });

  it('are found by searching for the shop or the website', () => {
    for (const h of ORDERS) expect(historyRowSearchWords({ type: 'hist', h })).toEqual(expect.arrayContaining(['Website', 'Big Cartel', h.num]));
  });
});

describe('the connection that was taken out', () => {
  it('is asked for by nothing in the app', () => {
    const asks = globSync('src/**/*.js').filter((f) => /api\.bigcartel\.com|proxybigcartel/.test(readFileSync(f, 'utf8')));
    expect(asks).toEqual([]);
  });

  it('an old link to its page opens the dashboard, not a blank screen', () => {
    app.window.switchTab('bigcartel');
    expect(document.querySelector('.tab-panel.active')?.id).toBe('tab-dashboard');
  });
});
