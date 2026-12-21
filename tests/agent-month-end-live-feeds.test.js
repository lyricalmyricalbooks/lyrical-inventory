import { describe, expect, it } from 'vitest';
import {
  buildLiveMonthEndFeeds,
  countAuthorSubmissionsPending,
  normalizeCachedBigCartel,
  normalizeCachedCustomers,
  normalizeCachedStripe,
  normalizeFxHistoryToRates,
  normalizeLatestBackup,
} from '../src/agent/month-end-live-feeds.js';
import { defaultReviewMonth, loadAndRenderMonthEndPanel } from '../src/agent/views/month-end-panel.js';

describe('month-end live feeds adapters', () => {
  it('normalizes strictly dated FX history keys and drops undated spot rates', () => {
    const rates = normalizeFxHistoryToRates({
      USD_CAD: 1.42, // spot rate — must be ignored
      'USD_CAD@2026-11-12': 1.39,
      'EUR_CAD@2026-11-10': 1.49,
      'BAD_RATE@2026-11-10': 1.5,
      'CAD_CAD@2026-11-10': 1,
      'GBP_CAD@2026-11-10': 0,
      'GBP_CAD@2026-11-11': -1.2,
    });
    expect(rates).toEqual([
      { date: '2026-11-12', from: 'USD', to: 'CAD', rate: 1.39, source: 'fx-history-cache' },
      { date: '2026-11-10', from: 'EUR', to: 'CAD', rate: 1.49, source: 'fx-history-cache' },
    ]);
  });

  it('picks newest backup and keeps verified false unless metadata confirms it', () => {
    expect(normalizeLatestBackup([])).toBeNull();
    expect(
      normalizeLatestBackup([
        { id: 'sb-old', dayKey: '2026-11-01', createdAt: 1000, verified: true },
        { id: 'sb-new', dayKey: '2026-11-28', createdAt: 2000 },
      ]),
    ).toEqual({
      latest: { id: 'sb-new', date: '2026-11-28', verified: false },
    });
    expect(
      normalizeLatestBackup([{ id: 'sb-ok', dayKey: '2026-11-29', createdAt: 3000, integrityOk: true }]),
    ).toEqual({
      latest: { id: 'sb-ok', date: '2026-11-29', verified: true },
    });
  });

  it('handles malformed caches safely and preserves null for absent feeds', () => {
    expect(normalizeCachedBigCartel('{not-json')).toBeNull();
    expect(normalizeCachedBigCartel(null)).toBeNull();
    expect(
      normalizeCachedBigCartel(
        JSON.stringify({
          orders: [
            {
              id: 'bc-1',
              attributes: {
                number: 'BC-101',
                completed_at: '2026-11-14T15:00:00Z',
                currency_code: 'USD',
                total_price: '32.50',
              },
            },
          ],
        }),
      ),
    ).toEqual({
      orders: [{ id: 'bc-1', num: 'BC-101', date: '2026-11-14', currency: 'USD', total: 32.5 }],
    });
    expect(normalizeCachedStripe(null, { years: [2025] })).toBeNull();
    expect(normalizeCachedCustomers({ subs: { 'a@b.test': {} } })).toBeNull();
  });

  it('keeps manuscript submissions null while counting author submissions separately', () => {
    expect(
      countAuthorSubmissionsPending({
        harbour: { sales: { s1: {}, s2: {} }, expenses: { e1: {} } },
        desert: { sales: { s3: {} } },
      }),
    ).toBe(4);

    const feeds = buildLiveMonthEndFeeds({
      systemBackups: [{ id: 'sb-1', dayKey: '2026-11-20', createdAt: 100 }],
      fxHistory: { USD_CAD: 1.4, 'USD_CAD@2026-11-12': 1.39 },
      stripeFeesReport: { version: 1, years: [2025] },
      authorSubmissions: { harbour: { sales: { s1: {} }, expenses: {} } },
      syncConflictCount: 2,
    });
    expect(feeds.submissions).toBeNull();
    expect(feeds.authorSubmissionsPending).toBe(1);
    expect(feeds.syncConflictCount).toBe(2);
    expect(feeds.stripe).toBeNull();
    expect(feeds.feedCoverage.find((c) => c.feed === 'FX history')?.note).toBe('1 rate');
    expect(feeds.feedCoverage.find((c) => c.feed === 'Stripe')?.note).toBe('annual fee report only');
  });

  it('defaults review month to previous month during days 01-07 and current month on day 08+', () => {
    expect(defaultReviewMonth('2026-12-01')).toBe('2026-11');
    expect(defaultReviewMonth('2026-12-07')).toBe('2026-11');
    expect(defaultReviewMonth('2026-01-03')).toBe('2025-12');
    expect(defaultReviewMonth('2026-12-08')).toBe('2026-12');
    expect(defaultReviewMonth('2026-12-21')).toBe('2026-12');
  });

  it('passes non-null live feeds, syncConflicts, and separate author submissions line through loadAndRenderMonthEndPanel', async () => {
    let capturedArgs = null;
    const html = await loadAndRenderMonthEndPanel({
      context: {
        today: '2026-12-05',
        books: { h: { id: 'h', title: 'Harbour', currency: 'CAD' } },
        states: {},
        input: {
          sync: { online: true, pending: 0, failed: false },
          automation: { syncConflicts: 3 },
        },
        monthEndFeeds: () =>
          buildLiveMonthEndFeeds({
            systemBackups: [{ id: 'sb-9', dayKey: '2026-11-28', createdAt: 999 }],
            fxHistory: { 'USD_CAD@2026-11-12': 1.39 },
            authorSubmissions: { h: { sales: { a: {}, b: {} }, expenses: {} } },
            syncConflictCount: 3,
          }),
      },
      runReviewFn: async (args) => {
        capturedArgs = args;
        return {
          month: args.month,
          baseCurrency: 'CAD',
          profitTrace: {},
          fx: { baseCurrency: 'CAD', unconverted: [], status: 'complete', consolidatedBaseTotal: null },
          sections: {},
          conflicts: [],
          missingEvidence: [],
          conclusion: 'Checked November.',
        };
      },
    });
    expect(capturedArgs.month).toBe('2026-11');
    expect(capturedArgs.sync.conflictCount).toBe(3);
    expect(capturedArgs.backups).toEqual({ latest: { id: 'sb-9', date: '2026-11-28', verified: false } });
    expect(capturedArgs.fxRates).toHaveLength(1);
    expect(capturedArgs.submissions).toBeNull();
    expect(html).toContain('id="ag-me-month"');
    expect(html).toContain('value="2026-11"');
    expect(html).toContain('data-agent="month-end-reload"');
    expect(html).toContain('Author submissions pending');
    expect(html).toContain('Feed coverage');
  });
});
