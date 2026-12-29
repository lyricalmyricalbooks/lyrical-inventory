// A label Shippo is "still processing" must not be forgotten when the next
// order's label is bought, or the first order can be charged twice.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';

describe('unfinished Shippo labels', () => {
  let app, shipping, posts, stuck;
  const A = 'LMB-1001';
  const B = 'LMB-1002';
  const C = 'LMB-1003';
  const quote = (orderNumber) => ({
    orderNumber, bookId: 'a', quotedAt: Date.now(),
    rate: { object_id: `rate_${orderNumber}`, provider: 'Canada Post', servicelevel: { name: 'Expedited' }, amount: '14.25', currency: 'CAD' },
  });
  const buy = async (...orders) => {
    const done = shipping.buyQuotedLabels(orders.map(quote));
    await vi.advanceTimersByTimeAsync(20000);
    return done;
  };

  beforeAll(async () => {
    app = await loadApp({ books: [makeBook({ id: 'a' })] });
    shipping = await import('../src/features/shipping.js');
  }, 30000);

  beforeEach(() => {
    vi.useFakeTimers();
    app.main.TAX_CENTER.settings = { shippoKey: 'shippo_live_x' };
    app.main.TAX_CENTER.businessExpenses = [];
    posts = [];
    stuck = new Set([A]);
    // Made-up answers only: nothing here reaches Shippo.
    vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
      const answer = (order) => new Response(JSON.stringify({
        status: stuck.has(order) ? 'QUEUED' : 'SUCCESS', object_id: `tx_${order}`, tracking_number: `T${order}`, label_url: '',
      }), { status: 200 });
      if (opts?.method === 'POST' && String(url).endsWith('/transactions/')) {
        const order = JSON.parse(opts.body).rate.replace('rate_', '');
        posts.push(order);
        return answer(order);
      }
      const asked = String(url).match(/\/transactions\/tx_([^/?]+)/);
      return asked ? answer(asked[1]) : new Response('down', { status: 500 });
    }));
  });

  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('still blocks the first order after another order is bought', async () => {
    expect((await buy(A, C)).unsure).toBe(true);
    expect(posts).toEqual([A]); // its own run stops there

    const second = await buy(B, C);
    expect(second.unsure).toBe(false);
    expect(second.rows.map(r => r.status)).toEqual(['bought', 'bought']);

    const again = await buy(A);
    expect(again.rows[0].status).toBe('failed');
    expect(posts).toEqual([A, B, C]);
  });

  it('files the first label once Shippo has finished it, without buying another', async () => {
    await buy(A);
    await buy(B);
    stuck.clear();
    expect((await shipping.checkPendingShippoPurchase(A)).status).toBe('resolved');
    expect(posts).toEqual([A, B]);
    expect(app.main.TAX_CENTER.businessExpenses.map(e => e.ref).sort()).toEqual([`shippo:tx_${A}`, `shippo:tx_${B}`]);
    expect((await shipping.checkPendingShippoPurchase(A)).status).toBe('clear');
  });
});
