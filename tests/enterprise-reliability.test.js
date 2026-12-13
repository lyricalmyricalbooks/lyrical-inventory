import { describe, it, expect, vi, afterEach } from 'vitest';
import { refundsToRaise } from '../src/lib/stripe-sale-autorecord.js';
import { saleCadAmounts, saleCadRate } from '../src/lib/sale-fx.js';
import { fmt, fmtNum, buildPaymentMeta } from '../src/lib/money.js';
import { linkedShippingSummary } from '../src/lib/shipping-reconciliation.js';
import { consignmentLedgerTotals } from '../src/lib/consignment.js';
import { findExistingLabel } from '../src/lib/carriers/label-duplicate-guard.js';
import { withGasToken } from '../src/lib/gas-auth.js';
import { unknownPurchaseOutcomeError, executeCanadaPostProxy } from '../src/lib/carriers/canadapost.js';

describe('Enterprise reliability regression suite', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    if (typeof window !== 'undefined') delete window.sheetsUrl;
  });

  it('refundsToRaise does not double-count charge-level refundedSoFar across split-charge rows', () => {
    const ledgerRows = [
      { bookId: 'b1', idx: 0, num: 'POS-1', chargeId: 'ch_split', paidAmount: 10, refundNoted: 're_1', refundPartial: true, refundedSoFar: 10 },
      { bookId: 'b2', idx: 0, num: 'POS-1', chargeId: 'ch_split', paidAmount: 10, refundNoted: 're_1', refundPartial: true, refundedSoFar: 10 },
    ];
    const refunds = [
      { id: 're_2', chargeId: 'ch_split', amount: 5, fullyRefunded: false },
    ];
    // Total paid = 20, prior charge refunded = 10, new refund = 5 -> total 15 < 20 (still partial, not full).
    const raised = refundsToRaise(refunds, ledgerRows);
    expect(raised).toHaveLength(0);
  });

  it('saleCadAmounts and saleCadRate preserve qty === 0 instead of coercing to 1', () => {
    const row = { qty: 0, price: 25, date: '2026-01-10', shippingPaid: 0 };
    const res = saleCadAmounts(row, 'CAD', {});
    expect(res.merchandise).toBe(0);
    expect(res.merchandiseCad).toBe(0);

    const rateRes = saleCadRate({ qty: 0, price: 25, payment: { currency: 'CAD', amount: 10 }, date: '2026-01-10' }, 'USD', { USD_CAD: 1.4 });
    expect(rateRes.rate).toBe(1.4);
  });

  it('buildPaymentMeta rounds multi-unit totals to cents', () => {
    const meta = buildPaymentMeta({ book: { currency: 'CA$' }, qty: 3, unitPrice: 1.1 });
    expect(meta.amount).toBe(3.3);
    expect(meta.convertedTotal).toBe(3.3);
  });

  it('linkedShippingSummary skips voided and deleted postage expenses', () => {
    const expenses = [
      { shippingMatchStatus: 'matched', shippingOrderNumber: '#BC-1001', baseAmount: 12.5, voided: true },
      { shippingMatchStatus: 'matched', shippingOrderNumber: '#BC-1001', baseAmount: 8.25, deleted: true },
    ];
    const summary = linkedShippingSummary({ num: '#BC-1001', shippingPaid: 10 }, expenses, 1);
    expect(summary.linkedCount).toBe(0);
    expect(summary.postageBase).toBeNull();
  });

  it('consignmentLedgerTotals rounds accumulations to avoid float drift', () => {
    const ledger = [
      { status: 'pending', amountDue: 0.1, cur: 'CAD' },
      { status: 'pending', amountDue: 0.2, cur: 'CAD' },
    ];
    const totals = consignmentLedgerTotals(ledger, 'CAD');
    expect(totals[0].outstanding).toBe(0.3);
  });

  it('findExistingLabel detects tracking on a later row of a multi-book order', () => {
    const found = findExistingLabel('#BC-2002', {
      hist: [
        { num: '#BC-2002', voided: false, trackingNumber: '' },
        { num: '#BC-2002', voided: false, trackingNumber: '7012345678901234' },
      ],
      expenses: [],
    });
    expect(found).not.toBeNull();
    expect(found.tracking).toBe('7012345678901234');
  });

  it('withGasToken handles whitespace-prefixed JSON POST bodies', () => {
    const [, nextInit] = withGasToken(
      'https://script.google.com/macros/s/abc/exec',
      { method: 'POST', body: '  {"action":"ping"}' },
      'tok123'
    );
    expect(JSON.parse(nextInit.body)).toEqual({ idToken: 'tok123', action: 'ping' });
  });

  it('unknownPurchaseOutcomeError sets outcomeUnknown and executeCanadaPostProxy does not mask GAS shipment timeout as simulated', async () => {
    const err = unknownPurchaseOutcomeError('timed out');
    expect(err.outcomeUnknown).toBe(true);

    window.sheetsUrl = 'https://script.google.com/macros/s/test/exec';
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      if (String(url).startsWith('/api/') || String(url).startsWith('https://script.google.com')) {
        throw new Error('Failed to fetch');
      }
      throw new Error('CORS');
    }));

    await expect(executeCanadaPostProxy({
      targetEndpoint: 'https://soa-gw.canadapost.ca/rs/123/123/shipment',
      method: 'POST',
      jsonPayload: '{}',
      apiKey: 'user123',
      apiSecret: 'pass123',
      customerNumber: '123',
      isTest: true,
      isShipment: true,
    })).rejects.toThrow(/could not confirm whether Canada Post created this label/i);
  });
});
