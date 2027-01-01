// Money in the month-end review: one total per currency, and the rate used for each.
import { normalizeCurrencyCode, roundCents } from '../lib/money.js';
import { evidenceItem, isKnownNumber, isoDay, uniqueStrings } from './month-end-words.js';

/**
 * Strictly resolves an established historical FX rate for an exact ISO date and
 * currency pair. Never falls back to nearby dates, inverted pairs, or today's rate.
 */
export function lookupHistoricalFxRate(fxRates, date, fromCur, toCur) {
  const from = normalizeCurrencyCode(fromCur, '');
  const to = normalizeCurrencyCode(toCur, '');
  const day = isoDay(date);
  if (!from || !to) return null;
  if (from === to) return { rate: 1, date: day, pair: `${from}->${to}`, source: 'identity' };
  if (!day || !fxRates) return null;

  const pair = `${from}->${to}`;
  if (Array.isArray(fxRates)) {
    for (const row of fxRates) {
      if (!row || typeof row !== 'object') continue;
      const rDate = isoDay(row.date);
      const rPair = row.pair
        ? String(row.pair).toUpperCase().replace(/\s+/g, '')
        : `${normalizeCurrencyCode(row.from, '')}->${normalizeCurrencyCode(row.to, '')}`;
      const rate = Number(row.rate);
      if (rDate === day && rPair === pair && Number.isFinite(rate) && rate > 0) {
        return { rate, date: day, pair, source: String(row.source || 'fx-table') };
      }
    }
    return null;
  }

  if (typeof fxRates === 'object') {
    const byDate = fxRates[day];
    if (byDate && typeof byDate === 'object') {
      const entry = byDate[pair];
      const rate = Number(typeof entry === 'object' && entry !== null ? entry.rate : entry);
      if (Number.isFinite(rate) && rate > 0) {
        return {
          rate,
          date: day,
          pair,
          source: String((typeof entry === 'object' && entry?.source) || 'fx-table'),
        };
      }
    }
    const flatEntry = fxRates[`${day}|${pair}`];
    if (flatEntry != null) {
      const rate = Number(typeof flatEntry === 'object' && flatEntry !== null ? flatEntry.rate : flatEntry);
      if (Number.isFinite(rate) && rate > 0) {
        return {
          rate,
          date: day,
          pair,
          source: String((typeof flatEntry === 'object' && flatEntry?.source) || 'fx-table'),
        };
      }
    }
  }
  return null;
}

function makeMetricTracker() {
  return {
    known: 0,
    unknown: false,
    unknownCount: 0,
    sources: [],
    add(value, sourceId) {
      if (sourceId != null && String(sourceId) !== '') this.sources.push(String(sourceId));
      if (!isKnownNumber(value)) {
        this.unknown = true;
        this.unknownCount += 1;
        return;
      }
      this.known = roundCents(this.known + Number(value));
    },
    value() {
      return this.unknown ? null : roundCents(this.known);
    },
    status() {
      return this.unknown ? 'unknown' : 'complete';
    },
  };
}

function createCurrencyAccumulator(currency) {
  return {
    currency,
    grossSales: makeMetricTracker(),
    discounts: makeMetricTracker(),
    returns: makeMetricTracker(),
    printCosts: makeMetricTracker(),
    fees: makeMetricTracker(),
    postage: makeMetricTracker(),
    otherExpenses: makeMetricTracker(),
    royalties: makeMetricTracker(),
    taxCollected: makeMetricTracker(),
    taxPaid: makeMetricTracker(),
    outstandingReceivables: makeMetricTracker(),
    outstandingPayables: makeMetricTracker(),
    authorHeldPublisherCut: makeMetricTracker(),
    stripeGross: makeMetricTracker(),
    stripeFees: makeMetricTracker(),
    stripeRefunds: makeMetricTracker(),
    stripePayouts: makeMetricTracker(),
    stripeInTransit: makeMetricTracker(),
    missingEvidence: [],
  };
}

export function ensureCurrency(map, cur) {
  if (!map.has(cur)) map.set(cur, createCurrencyAccumulator(cur));
  return map.get(cur);
}

function finalizeProfitTrace(acc) {
  const grossSales = acc.grossSales.value();
  const discounts = acc.discounts.value();
  const returns = acc.returns.value();
  const netSales = (grossSales !== null && discounts !== null && returns !== null)
    ? roundCents(grossSales - discounts - returns)
    : null;

  const printCosts = acc.printCosts.value();
  const fees = acc.fees.value();
  const postage = acc.postage.value();
  const otherExpenses = acc.otherExpenses.value();
  const royalties = acc.royalties.value();

  const knownComponents = {
    grossSales: acc.grossSales.known,
    discounts: acc.discounts.known,
    returns: acc.returns.known,
    printCosts: acc.printCosts.known,
    fees: acc.fees.known,
    postage: acc.postage.known,
    otherExpenses: acc.otherExpenses.known,
    royalties: acc.royalties.known,
  };

  const trackedFields = [
    'grossSales',
    'discounts',
    'returns',
    'printCosts',
    'fees',
    'postage',
    'otherExpenses',
    'royalties',
  ];
  const unknownFields = trackedFields.filter((f) => acc[f].unknown);
  const netProfit = unknownFields.length === 0
    ? roundCents(netSales - printCosts - fees - postage - otherExpenses - royalties)
    : null;

  const taxCollected = acc.taxCollected.value();
  const taxPaid = acc.taxPaid.value();
  const netTax = (taxCollected !== null && taxPaid !== null)
    ? roundCents(taxCollected - taxPaid)
    : null;

  const stripeGross = acc.stripeGross.value();
  const stripeFees = acc.stripeFees.value();
  const stripeRefunds = acc.stripeRefunds.value();
  const stripePayouts = acc.stripePayouts.value();
  const stripeInTransit = acc.stripeInTransit.value();
  const stripeVariance = (
    stripeGross !== null &&
    stripeFees !== null &&
    stripeRefunds !== null &&
    stripePayouts !== null &&
    stripeInTransit !== null
  )
    ? roundCents(stripeGross - stripeFees - stripeRefunds - stripePayouts - stripeInTransit)
    : null;

  const sourceMap = {
    grossSales: uniqueStrings(acc.grossSales.sources),
    discounts: uniqueStrings(acc.discounts.sources),
    returns: uniqueStrings(acc.returns.sources),
    printCosts: uniqueStrings(acc.printCosts.sources),
    fees: uniqueStrings(acc.fees.sources),
    postage: uniqueStrings(acc.postage.sources),
    otherExpenses: uniqueStrings(acc.otherExpenses.sources),
    royalties: uniqueStrings(acc.royalties.sources),
    taxCollected: uniqueStrings(acc.taxCollected.sources),
    taxPaid: uniqueStrings(acc.taxPaid.sources),
    outstandingReceivables: uniqueStrings(acc.outstandingReceivables.sources),
    outstandingPayables: uniqueStrings(acc.outstandingPayables.sources),
    stripe: uniqueStrings([
      ...acc.stripeGross.sources,
      ...acc.stripeFees.sources,
      ...acc.stripeRefunds.sources,
      ...acc.stripePayouts.sources,
      ...acc.stripeInTransit.sources,
    ]),
  };

  const sources = uniqueStrings(Object.values(sourceMap).flat());
  const status = unknownFields.length === 0 ? 'complete' : 'unknown';

  const conclusion = status === 'complete'
    ? `${acc.currency}: net sales ${netSales.toFixed(2)}, net profit ${netProfit.toFixed(2)}.`
    : `${acc.currency}: net profit is unknown because ${unknownFields.join(', ')} has missing values.`;

  return {
    currency: acc.currency,
    status,
    conclusion,
    grossSales,
    discounts,
    returns,
    netSales,
    printCosts,
    fees,
    postage,
    otherExpenses,
    royalties,
    netProfit,
    knownComponents,
    unknownFields,
    costStatuses: {
      printCosts: acc.printCosts.status(),
      fees: acc.fees.status(),
      postage: acc.postage.status(),
      otherExpenses: acc.otherExpenses.status(),
      royalties: acc.royalties.status(),
    },
    taxCollected,
    taxPaid,
    netTax,
    outstandingReceivables: acc.outstandingReceivables.value(),
    outstandingPayables: acc.outstandingPayables.value(),
    authorHeldPublisherCut: acc.authorHeldPublisherCut.value(),
    stripeGross,
    stripeFees,
    stripeRefunds,
    stripePayouts,
    stripeInTransit,
    stripeVariance,
    sources,
    sourceMap,
    missingEvidence: acc.missingEvidence,
  };
}

/** Everything in another currency, turned into the shop's own. */
export function convertToBase({ fxRates, reportingBase, currencies, pushMissing, fxItemsToCheck }) {
  const fxConverted = [];
  const fxUnconverted = [];
  const fxMissing = [];
  for (const item of fxItemsToCheck) {
    const hit = lookupHistoricalFxRate(fxRates, item.date, item.from, reportingBase);
    if (hit) {
      fxConverted.push({
        ...item,
        to: reportingBase,
        rate: hit.rate,
        rateSource: hit.source,
        convertedAmount: roundCents(item.amount * hit.rate),
        status: 'converted',
      });
    } else {
      fxUnconverted.push({
        ...item,
        to: reportingBase,
        rate: null,
        convertedAmount: null,
        status: 'missing-fx-rate',
      });
      const miss = evidenceItem(
        `missing-fx:${item.sourceId}`,
        'fx',
        `No historical ${item.from}->${reportingBase} rate for ${item.date || 'unknown date'} (${item.sourceId}). Currency kept separate.`,
        { severity: 'warning', sourceId: item.sourceId, currency: item.from },
      );
      pushMissing(fxMissing, miss);
    }
  }
  const hasAnyUnconverted = fxUnconverted.length > 0;
  const consolidatedBaseTotal = hasAnyUnconverted
    ? null
    : roundCents(
      (currencies.get(reportingBase)?.grossSales.value() || 0) +
      fxConverted.filter((x) => x.kind === 'sale').reduce((n, x) => n + x.convertedAmount, 0),
    );
  return { fxConverted, fxUnconverted, fxMissing, hasAnyUnconverted, consolidatedBaseTotal };
}

/** The month's profit in each currency, with where each figure came from. */
export function traceByCurrency(currencies) {
  const profitTrace = {};
  const stripeByCurrency = {};
  const taxByCurrency = {};
  const outstandingByCurrency = {};
  for (const [cur, acc] of [...currencies.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const trace = finalizeProfitTrace(acc);
    profitTrace[cur] = trace;
    stripeByCurrency[cur] = {
      currency: cur,
      gross: trace.stripeGross,
      fees: trace.stripeFees,
      refunds: trace.stripeRefunds,
      payouts: trace.stripePayouts,
      inTransit: trace.stripeInTransit,
      variance: trace.stripeVariance,
      sources: trace.sourceMap.stripe,
      missingEvidence: trace.missingEvidence.filter((m) => m.area === 'stripe'),
    };
    taxByCurrency[cur] = {
      currency: cur,
      collected: trace.taxCollected,
      paid: trace.taxPaid,
      net: trace.netTax,
      sources: uniqueStrings([...trace.sourceMap.taxCollected, ...trace.sourceMap.taxPaid]),
      missingEvidence: trace.missingEvidence.filter((m) => m.area === 'tax' || m.area === 'receipts'),
    };
    outstandingByCurrency[cur] = {
      currency: cur,
      receivables: trace.outstandingReceivables,
      payables: trace.outstandingPayables,
      authorHeldPublisherCut: trace.authorHeldPublisherCut,
      sources: uniqueStrings([...trace.sourceMap.outstandingReceivables, ...trace.sourceMap.outstandingPayables]),
      missingEvidence: trace.missingEvidence.filter((m) => m.area === 'stores' || m.area === 'authors'),
    };
  }
  return { profitTrace, stripeByCurrency, taxByCurrency };
}

/**
 * Operational metrics tracker for Phase Two Step 5 verification: records
 * completed work, corrections, duplicates prevented, unresolved tasks,
 * provider usage, and measured time saved.
 */
export function createMetricsTracker() {
  const completed = [];
  const completedIds = new Set();
  const corrections = [];
  const duplicatesPrevented = [];
  const duplicateIds = new Set();
  const unresolved = new Map();
  const providerCalls = [];
  const timeEntries = [];

  return {
    recordCompleted({ id = '', area = 'overview', label = '', sourceIds = [], at = new Date().toISOString() } = {}) {
      const key = String(id || '').trim();
      if (key && completedIds.has(key)) return false;
      if (key) completedIds.add(key);
      completed.push({ id: key, area: String(area), label: String(label), sourceIds: uniqueStrings(sourceIds), at });
      if (key && unresolved.has(key)) unresolved.delete(key);
      return true;
    },
    recordCorrection({ id = '', area = 'overview', field = '', reason = '', before = null, after = null, at = new Date().toISOString() } = {}) {
      corrections.push({ id: String(id), area: String(area), field: String(field), reason: String(reason), before, after, at });
    },
    recordDuplicatePrevented({ id = '', area = 'overview', kind = '', sourceId = '', at = new Date().toISOString() } = {}) {
      const key = String(id || '').trim();
      if (key && duplicateIds.has(key)) return false;
      if (key) duplicateIds.add(key);
      duplicatesPrevented.push({ id: key, area: String(area), kind: String(kind), sourceId: String(sourceId), at });
      return true;
    },
    recordUnresolved(/** @type {{ id?: any, area?: string, reason?: string, blocking?: boolean, at?: any }} */ { id, area = 'overview', reason = '', blocking = false, at = new Date().toISOString() } = {}) {
      const key = String(id || `task-${unresolved.size + 1}`);
      unresolved.set(key, { id: key, area: String(area), reason: String(reason), blocking: !!blocking, at });
      return key;
    },
    resolveTask(id, { area = 'overview', label = '', sourceIds = [] } = {}) {
      const key = String(id || '');
      if (!unresolved.has(key)) return false;
      unresolved.delete(key);
      if (key && !completedIds.has(key)) {
        completedIds.add(key);
        completed.push({ id: key, area: String(area), label: String(label), sourceIds: uniqueStrings(sourceIds), at: new Date().toISOString() });
      }
      return true;
    },
    recordProviderUsage({
      provider = 'local',
      model = '',
      mode = 'provider',
      inputTokens = 0,
      outputTokens = 0,
      costUsd = 0,
      fallback = false,
      at = new Date().toISOString(),
    } = {}) {
      providerCalls.push({
        provider: String(provider),
        model: String(model),
        mode: mode === 'local' ? 'local' : 'provider',
        inputTokens: Math.max(0, Number(inputTokens) || 0),
        outputTokens: Math.max(0, Number(outputTokens) || 0),
        costUsd: Math.max(0, roundCents(Number(costUsd) || 0)),
        fallback: !!fallback,
        at,
      });
    },
    recordTimeSaved({
      taskId = '',
      area = 'overview',
      baselineMinutes = 0,
      actualMinutes = 0,
      measurementSource = 'timed',
      at = new Date().toISOString(),
    } = {}) {
      const baseline = Math.max(0, roundCents(Number(baselineMinutes) || 0));
      const actual = Math.max(0, roundCents(Number(actualMinutes) || 0));
      const savedMinutes = roundCents(baseline - actual);
      timeEntries.push({
        taskId: String(taskId),
        area: String(area),
        baselineMinutes: baseline,
        actualMinutes: actual,
        savedMinutes,
        measurementSource: String(measurementSource),
        at,
      });
      return savedMinutes;
    },
    snapshot() {
      const byProvider = {};
      let localFallbackCalls = 0;
      let inputTokens = 0;
      let outputTokens = 0;
      let estimatedCostUsd = 0;
      for (const c of providerCalls) {
        if (c.fallback || c.mode === 'local') localFallbackCalls += 1;
        inputTokens += c.inputTokens;
        outputTokens += c.outputTokens;
        estimatedCostUsd = roundCents(estimatedCostUsd + c.costUsd);
        if (!byProvider[c.provider]) {
          byProvider[c.provider] = { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
        }
        byProvider[c.provider].calls += 1;
        byProvider[c.provider].inputTokens += c.inputTokens;
        byProvider[c.provider].outputTokens += c.outputTokens;
        byProvider[c.provider].costUsd = roundCents(byProvider[c.provider].costUsd + c.costUsd);
      }

      const totalBaselineMinutes = timeEntries.reduce((n, t) => roundCents(n + t.baselineMinutes), 0);
      const totalActualMinutes = timeEntries.reduce((n, t) => roundCents(n + t.actualMinutes), 0);
      const totalMinutesSaved = roundCents(totalBaselineMinutes - totalActualMinutes);

      return {
        completedCount: completed.length,
        completed: completed.map((x) => ({ ...x })),
        correctionCount: corrections.length,
        corrections: corrections.map((x) => ({ ...x })),
        duplicatesPreventedCount: duplicatesPrevented.length,
        duplicatesPrevented: duplicatesPrevented.map((x) => ({ ...x })),
        unresolvedCount: unresolved.size,
        unresolved: [...unresolved.values()].map((x) => ({ ...x })),
        providerUsage: {
          calls: providerCalls.length,
          localFallbackCalls,
          inputTokens,
          outputTokens,
          estimatedCostUsd,
          byProvider,
        },
        timeSaved: {
          entries: timeEntries.map((x) => ({ ...x })),
          totalBaselineMinutes,
          totalActualMinutes,
          totalMinutesSaved,
        },
      };
    },
  };
}
