// The review against the owner’s own figures for the month.
import { roundCents } from '../lib/money.js';
import { isKnownNumber } from './month-end-words.js';

const DEFAULT_RECONCILE_FIELDS = [
  'grossSales',
  'discounts',
  'returns',
  'netSales',
  'printCosts',
  'fees',
  'postage',
  'otherExpenses',
  'royalties',
  'netProfit',
  'taxCollected',
  'taxPaid',
  'netTax',
  'outstandingReceivables',
  'outstandingPayables',
  'stripeGross',
  'stripeFees',
  'stripeRefunds',
  'stripePayouts',
  'stripeVariance',
];

/**
 * Compares per-currency month-end review totals against manual shop reports
 * and flags every numeric drift or unknown-vs-known mismatch.
 */
export function reconcileMonthEndToManual(review, manualReports = {}) {
  const actualByCur = review?.profitTrace || {};
  const expectedByCur = manualReports || {};
  const currencySet = [...new Set([...Object.keys(actualByCur), ...Object.keys(expectedByCur)])].sort();
  const drifts = [];
  const perCurrency = {};

  for (const cur of currencySet) {
    const actual = actualByCur[cur];
    const expected = expectedByCur[cur];
    if (!actual || !expected) {
      const item = {
        currency: cur,
        field: '*',
        actual: actual ? 'present' : 'missing',
        expected: expected ? 'present' : 'missing',
        drift: null,
        status: 'missing-currency',
      };
      drifts.push(item);
      perCurrency[cur] = { ok: false, drifts: [item] };
      continue;
    }

    const fields = [...new Set([...Object.keys(expected), ...DEFAULT_RECONCILE_FIELDS.filter((f) => f in expected)])];
    const curDrifts = [];

    for (const field of fields) {
      const actVal = actual[field];
      const expVal = expected[field];
      if (actVal === null && expVal === null) continue;
      if (actVal === null || expVal === null) {
        const item = {
          currency: cur,
          field,
          actual: actVal ?? null,
          expected: expVal ?? null,
          drift: null,
          status: 'unknown-mismatch',
        };
        curDrifts.push(item);
        drifts.push(item);
        continue;
      }
      if (!isKnownNumber(actVal) || !isKnownNumber(expVal)) {
        const item = {
          currency: cur,
          field,
          actual: actVal,
          expected: expVal,
          drift: null,
          status: 'invalid-value',
        };
        curDrifts.push(item);
        drifts.push(item);
        continue;
      }
      const drift = roundCents(Number(actVal) - Number(expVal));
      if (drift !== 0) {
        const item = {
          currency: cur,
          field,
          actual: roundCents(Number(actVal)),
          expected: roundCents(Number(expVal)),
          drift,
          status: 'mismatch',
        };
        curDrifts.push(item);
        drifts.push(item);
      }
    }

    perCurrency[cur] = { ok: curDrifts.length === 0, drifts: curDrifts };
  }

  return {
    ok: drifts.length === 0,
    currenciesChecked: currencySet,
    drifts,
    perCurrency,
    summary: drifts.length === 0
      ? `Reconciled cleanly across ${currencySet.join(', ')} with zero drift.`
      : `Found ${drifts.length} drift item(s) across ${currencySet.join(', ')}.`,
  };
}
