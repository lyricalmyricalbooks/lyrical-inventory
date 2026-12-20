import { describe, it, expect } from 'vitest';
import {
  buildSampleShopFixture,
  createMetricsTracker,
  lookupHistoricalFxRate,
  reconcileMonthEndToManual,
  requirePublisherReviewAccess,
  runMonthEndReview,
} from '../src/agent/month-end-review.js';

describe('Month-end review (Phase 2 Step 5)', () => {
  it('reconciles the repeatable multi-currency sample shop to manual reports with zero drift', () => {
    const fixture = buildSampleShopFixture();
    const review = runMonthEndReview(fixture);
    const recon = reconcileMonthEndToManual(review, fixture.manualReports);

    expect(recon.ok).toBe(true);
    expect(recon.drifts).toEqual([]);
    expect(recon.currenciesChecked).toEqual(['CAD', 'EUR', 'USD']);

    expect(review.profitTrace.CAD).toMatchObject({
      grossSales: 250,
      discounts: 5,
      returns: 25,
      netSales: 220,
      printCosts: 80,
      fees: 38.39,
      postage: 14.5,
      otherExpenses: 130,
      royalties: 95,
      netProfit: -137.89,
      taxCollected: 11,
      taxPaid: 7.98,
      netTax: 3.02,
      outstandingReceivables: 40,
      outstandingPayables: 62.5,
      authorHeldPublisherCut: 12.5,
      stripeGross: 85,
      stripeFees: 3.39,
      stripeRefunds: 25,
      stripePayouts: 47.2,
      stripeVariance: 9.41,
    });

    expect(review.profitTrace.USD).toMatchObject({
      grossSales: 100,
      discounts: 4,
      returns: 0,
      netSales: 96,
      printCosts: 22,
      fees: 2.04,
      postage: 6.5,
      otherExpenses: 0,
      royalties: 40,
      netProfit: 25.46,
      outstandingReceivables: 32,
      outstandingPayables: 40,
      stripeVariance: 0,
    });

    expect(review.profitTrace.EUR).toMatchObject({
      grossSales: 60,
      discounts: 0,
      returns: 0,
      netSales: 60,
      printCosts: 18,
      fees: 1.95,
      postage: null,
      royalties: 21,
      netProfit: null,
      taxCollected: 3,
      taxPaid: 0.9,
      netTax: 2.1,
      outstandingReceivables: 45,
      outstandingPayables: 21,
      stripeVariance: 0,
    });

    // Re-running with drifted manual expectations flags exact numeric and unknown mismatches.
    const badRecon = reconcileMonthEndToManual(review, {
      ...fixture.manualReports,
      CAD: { ...fixture.manualReports.CAD, netProfit: -137.0 },
      EUR: { ...fixture.manualReports.EUR, postage: 0 },
    });
    expect(badRecon.ok).toBe(false);
    expect(badRecon.drifts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ currency: 'CAD', field: 'netProfit', drift: -0.89, status: 'mismatch' }),
        expect.objectContaining({ currency: 'EUR', field: 'postage', actual: null, expected: 0, status: 'unknown-mismatch' }),
      ]),
    );
  });

  it('keeps currencies strictly separated when no historical FX rate exists for a date/pair', () => {
    const fixture = buildSampleShopFixture();
    const review = runMonthEndReview(fixture);

    expect(review.currenciesSeparated).toBe(true);
    expect(lookupHistoricalFxRate(fixture.fxRates, '2026-11-10', 'USD', 'CAD')).toMatchObject({
      rate: 1.38,
      date: '2026-11-10',
      pair: 'USD->CAD',
    });
    // Different date or missing currency pair must never reuse another day's rate.
    expect(lookupHistoricalFxRate(fixture.fxRates, '2026-11-18', 'USD', 'CAD')).toBeNull();
    expect(lookupHistoricalFxRate(fixture.fxRates, '2026-11-22', 'EUR', 'CAD')).toBeNull();
    expect(lookupHistoricalFxRate(fixture.fxRates, '2026-11-10', 'CAD', 'USD')).toBeNull();

    expect(review.fx.status).toBe('incomplete-missing-rates');
    expect(review.fx.consolidatedBaseTotal).toBeNull();
    expect(review.fx.converted.map((x) => x.sourceId)).toContain('h-usd-web-1');
    expect(review.fx.unconverted.map((x) => x.sourceId)).toEqual(
      expect.arrayContaining(['h-usd-pos-1', 'h-eur-bc-1', 'exp-eur-print']),
    );
    expect(review.fx.missingEvidence.length).toBeGreaterThanOrEqual(3);
  });

  it('keeps unknown costs marked null/unknown and never silently coerces them to 0', () => {
    const fixture = buildSampleShopFixture();
    // Add a missing-fee Stripe charge and missing-tier book with sales in USD.
    fixture.stripe.charges.push({ id: 'ch_usd_nofee', date: '2026-11-21', currency: 'USD', gross: 10, fee: null, orderNum: 'POS-U1' });
    fixture.books.orphan = { id: 'orphan', title: 'Untiered Book', currency: 'USD', authorId: 'author-z', profitTiers: [] };
    fixture.states.orphan = {
      hist: [{ id: 'h-orphan-1', date: '2026-11-14', chan: 'Website', qty: 1, price: 15, printCost: null }],
      expenses: [],
      artistPayouts: [],
      stores: [],
      ledger: [],
      invoices: [],
    };

    const review = runMonthEndReview(fixture);
    const eur = review.profitTrace.EUR;
    expect(eur.postage).toBeNull();
    expect(eur.costStatuses.postage).toBe('unknown');
    expect(eur.netProfit).toBeNull();
    expect(eur.unknownFields).toContain('postage');

    const usd = review.profitTrace.USD;
    expect(usd.fees).toBeNull();
    expect(usd.printCosts).toBeNull();
    expect(usd.royalties).toBeNull();
    expect(usd.netProfit).toBeNull();
    expect(usd.unknownFields).toEqual(expect.arrayContaining(['fees', 'printCosts', 'royalties']));
    expect(usd.knownComponents.printCosts).toBe(22);
  });

  it('links material numbers to source IDs and attaches missingEvidence beside conclusions', () => {
    const fixture = buildSampleShopFixture();
    const review = runMonthEndReview(fixture);

    expect(review.profitTrace.CAD.sourceMap.grossSales).toEqual(
      expect.arrayContaining(['h-cad-pos-1', 'h-cad-bc-1', 'h-cad-web-1', 'h-cad-fair-1', 'h-cad-direct-1']),
    );
    expect(review.profitTrace.CAD.sourceMap.grossSales).not.toContain('h-cad-void-1');
    expect(review.profitTrace.CAD.sourceMap.grossSales).not.toContain('h-cad-grat-1');
    expect(review.profitTrace.CAD.sourceMap.printCosts).toContain('exp-cad-print');
    expect(review.profitTrace.CAD.sourceMap.postage).toContain('exp-cad-post');
    expect(review.profitTrace.CAD.sourceMap.outstandingReceivables).toContain('inv-cad-1');

    // Rent is receipt-exempt; only sub-1 and eur-print should be flagged as missing receipts.
    const missingReceiptIds = review.sections.tax.missingReceipts.map((r) => r.sourceId);
    expect(missingReceiptIds).toContain('exp-cad-sub-1');
    expect(missingReceiptIds).toContain('exp-eur-print');
    expect(missingReceiptIds).not.toContain('exp-cad-rent');

    // Every section exposes conclusion, sources, and missingEvidence together.
    for (const section of Object.values(review.sections)) {
      expect(typeof section.conclusion).toBe('string');
      expect(Array.isArray(section.sources)).toBe(true);
      expect(Array.isArray(section.missingEvidence)).toBe(true);
    }
    expect(typeof review.profitTrace.EUR.conclusion).toBe('string');
    expect(review.profitTrace.EUR.missingEvidence.length).toBeGreaterThan(0);
    expect(review.sources.length).toBeGreaterThan(15);
  });

  it('covers sales/POS, fairs, Stripe, website, Big Cartel, subscriptions, customers, submissions, Open Call, backups, and sync health', () => {
    const fixture = buildSampleShopFixture();
    const review = runMonthEndReview(fixture);

    expect(review.sections.sales.count).toBe(9);
    expect(review.sections.pos.count).toBe(2);
    expect(review.sections.fairs.events).toEqual([
      expect.objectContaining({ event: 'Montreal Indie Fair', currency: 'CAD', copies: 5, gross: 125, boothFees: 35, net: 90 }),
    ]);

    expect(review.sections.stripe.byCurrency.CAD).toMatchObject({ gross: 85, fees: 3.39, refunds: 25, payouts: 47.2, variance: 9.41 });
    expect(review.sections.website.matchedCount).toBe(2);
    expect(review.sections.website.unmatchedOrders.map((o) => o.orderNum)).toEqual(['WEB-MISSING-1']);
    expect(review.sections.bigCartel.matchedCount).toBe(2);
    expect(review.sections.bigCartel.unmatchedOrders.map((o) => o.orderNum)).toEqual(['BC-E2']);

    expect(review.sections.subscriptions.duplicateSubscriptions).toHaveLength(1);
    expect(review.sections.subscriptions.missingSubscriptions).toHaveLength(1);

    expect(review.sections.customers.uniqueBuyers).toBe(6);
    expect(review.sections.customers.repeatBuyers).toBe(1);
    expect(review.sections.customers.openFollowUps).toHaveLength(1);

    expect(review.sections.stores.discrepancies).toEqual([
      expect.objectContaining({ bookId: 'harbour', storeId: 'st-bay', inferredSale: false }),
    ]);

    expect(review.sections.submissions.counts).toMatchObject({ total: 3, submitted: 1, reviewing: 1, accepted: 1, awaitingReply: 1 });
    expect(review.sections.openCall).toMatchObject({ roundCount: 1, waiting: 12 });
    expect(review.sections.backups).toMatchObject({ healthy: true, ageDays: 5 });
    expect(review.sections.sync).toMatchObject({ healthy: false, pendingCount: 2, conflictCount: 1 });
  });

  it('blocks author view, signed-out sessions, non-publishers, and account switches', () => {
    const fixture = buildSampleShopFixture();
    const ok = requirePublisherReviewAccess({ signedIn: true, uid: 'pub-1', isPublisher: true, role: 'publisher' }, 'pub-1');
    expect(ok).toEqual({ allowed: true, reason: null, message: '', uid: 'pub-1' });

    const signedOut = requirePublisherReviewAccess({ signedIn: false, uid: '' }, 'pub-1');
    expect(signedOut).toMatchObject({ allowed: false, reason: 'signed-out' });

    const authorView = requirePublisherReviewAccess({ signedIn: true, uid: 'pub-1', isAuthor: true, role: 'author' }, 'pub-1');
    expect(authorView).toMatchObject({ allowed: false, reason: 'author-view' });

    const switched = requirePublisherReviewAccess({ signedIn: true, uid: 'pub-2', isPublisher: true, role: 'publisher' }, 'pub-1');
    expect(switched).toMatchObject({ allowed: false, reason: 'account-switched' });

    const notPublisher = requirePublisherReviewAccess({ signedIn: true, uid: 'staff-1', isPublisher: false, role: 'viewer' }, 'pub-1');
    expect(notPublisher).toMatchObject({ allowed: false, reason: 'not-publisher' });

    expect(() => runMonthEndReview({ ...fixture, session: { signedIn: true, uid: 'pub-2', isPublisher: true }, expectedPublisherUid: 'pub-1' }))
      .toThrow(/account changed/i);
    expect(() => runMonthEndReview({ ...fixture, session: { signedIn: true, uid: 'pub-1', authorView: true }, expectedPublisherUid: 'pub-1' }))
      .toThrow(/publisher view/i);
    expect(() => runMonthEndReview({ ...fixture, session: { signedIn: false }, expectedPublisherUid: 'pub-1' }))
      .toThrow(/sign in/i);
  });

  it('tracks completed work, corrections, duplicates prevented, unresolved tasks, provider usage, and measured time saved', () => {
    const tracker = createMetricsTracker();

    expect(tracker.recordCompleted({ id: 'step-stripe', area: 'stripe', label: 'Matched Stripe payouts', sourceIds: ['po_cad_1'] })).toBe(true);
    expect(tracker.recordCompleted({ id: 'step-stripe', area: 'stripe', label: 'Duplicate completion ignored' })).toBe(false);

    tracker.recordCorrection({ id: 'corr-1', area: 'expenses', field: 'cat', reason: 'Reclassified to Printing', before: 'Other', after: 'Printing' });
    expect(tracker.recordDuplicatePrevented({ id: 'dup-sub-1', area: 'subscriptions', kind: 'duplicate-subscription', sourceId: 'sub-cloud' })).toBe(true);
    expect(tracker.recordDuplicatePrevented({ id: 'dup-sub-1', area: 'subscriptions', kind: 'duplicate-subscription', sourceId: 'sub-cloud' })).toBe(false);

    tracker.recordUnresolved({ id: 'fx-eur', area: 'fx', reason: 'Missing EUR->CAD rate for 2026-11-22', blocking: true });
    tracker.recordUnresolved({ id: 'bc-e2', area: 'bigCartel', reason: 'Log unmatched order BC-E2', blocking: false });
    expect(tracker.resolveTask('bc-e2', { area: 'bigCartel', label: 'Logged BC-E2', sourceIds: ['bc-3'] })).toBe(true);

    tracker.recordProviderUsage({ provider: 'gemini', model: 'flash', mode: 'provider', inputTokens: 1200, outputTokens: 350, costUsd: 0.02 });
    tracker.recordProviderUsage({ provider: 'local', mode: 'local', fallback: true, inputTokens: 0, outputTokens: 0, costUsd: 0 });

    const saved = tracker.recordTimeSaved({ taskId: 'step-stripe', area: 'stripe', baselineMinutes: 25, actualMinutes: 6.5, measurementSource: 'stopwatch' });
    expect(saved).toBe(18.5);
    tracker.recordTimeSaved({ taskId: 'step-tax', area: 'tax', baselineMinutes: 15, actualMinutes: 5, measurementSource: 'stopwatch' });

    const snap = tracker.snapshot();
    expect(snap.completedCount).toBe(2);
    expect(snap.correctionCount).toBe(1);
    expect(snap.duplicatesPreventedCount).toBe(1);
    expect(snap.unresolvedCount).toBe(1);
    expect(snap.unresolved[0].id).toBe('fx-eur');
    expect(snap.providerUsage).toMatchObject({
      calls: 2,
      localFallbackCalls: 1,
      inputTokens: 1200,
      outputTokens: 350,
      estimatedCostUsd: 0.02,
    });
    expect(snap.timeSaved).toMatchObject({
      totalBaselineMinutes: 40,
      totalActualMinutes: 11.5,
      totalMinutesSaved: 28.5,
    });
  });
});
