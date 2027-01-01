// The month-end review: everything a month needs before it can be closed, worked out from the records and never guessed.
//
// The multi-currency month-end review, reconciliation
// against manual shop reports, publisher-only access guard, and operational
// metrics tracker.
//
// Pure and DOM-/Firebase-free: reuses money.js, earnings.js,
// invoice-payments.js, and receipt-storage.js directly.
//
// Accounting invariants:
//   - Currencies stay strictly separate unless an exact historical FX rate for
//     that ISO date and currency pair is explicitly supplied in `fxRates`.
//   - Unknown costs, fees, postage, taxes, or unconfigured royalties stay
//     `null` / `'unknown'` and are NEVER coerced to `0`.
//   - Every material number links back to source record IDs (`sources`).
//   - Missing evidence sits directly beside every section conclusion and
//     currency profit trace.
//   - Store shelf discrepancies and unmatched payment/order feeds are surfaced
//     as conflicts/gaps — never invented as sales or double-counted.
import { normalizeCurrencyCode, roundCents } from '../lib/money.js';
import { readBooks, readBusinessCosts } from './month-end-books.js';
import {
  auditChannelFeed, checkBackups, checkCustomers, checkOpenCall, checkStripe, checkSubmissions, checkSubscriptions,
  checkSync,
} from './month-end-checks.js';
import { convertToBase, ensureCurrency, traceByCurrency } from './month-end-money.js';
import { counted, ISO_MONTH_RE, monthBounds, uniqueStrings } from './month-end-words.js';

export { lookupHistoricalFxRate, createMetricsTracker } from './month-end-money.js';
export { buildSampleShopFixture } from './month-end-sample.js';
export { reconcileMonthEndToManual } from './month-end-compare.js';

/**
 * Publisher-only access guard for reading month-end reviews.
 * Blocks signed-out sessions, author view, non-publisher roles, and account
 * switches away from `expectedPublisherUid`.
 */
export function requirePublisherReviewAccess(session = null, expectedPublisherUid = '') {
  if (!session || typeof session !== 'object' || !session.signedIn || !String(session.uid || '').trim()) {
    return {
      allowed: false,
      reason: 'signed-out',
      message: 'Sign in as the publisher to read the month-end review.',
      uid: null,
    };
  }
  if (session.isAuthor === true || session.authorView === true || session.role === 'author') {
    return {
      allowed: false,
      reason: 'author-view',
      message: 'Month-end reviews are restricted to publisher view.',
      uid: null,
    };
  }
  if (session.isPublisher === false || (session.role && session.role !== 'publisher')) {
    return {
      allowed: false,
      reason: 'not-publisher',
      message: 'Only the publisher account can open this month-end review.',
      uid: null,
    };
  }
  const uid = String(session.uid).trim();
  const expected = String(expectedPublisherUid || session.publisherUid || '').trim();
  if (session.switchingAccount === true || (expected && uid !== expected)) {
    return {
      allowed: false,
      reason: 'account-switched',
      message: 'Signed-in account changed. Reload as the original publisher to read this review.',
      uid: null,
    };
  }
  if (session.expectedEpoch != null && session.sessionEpoch != null && session.sessionEpoch !== session.expectedEpoch) {
    return {
      allowed: false,
      reason: 'account-switched',
      message: 'Publisher session changed. Reopen the month-end review in the current session.',
      uid: null,
    };
  }
  return { allowed: true, reason: null, message: '', uid };
}

/**
 * Runs a complete multi-currency month-end review across sales/POS, fairs,
 * Stripe, website, Big Cartel, subscriptions, customers, authors/royalties,
 * stores/invoices, tax records, submissions, Open Call, backups, and sync health.
 */
export function runMonthEndReview(/** @type {{ month?: any, books?: Record<string, any>, states?: Record<string, import('../types/ledger').BookState>, taxCenter?: Record<string, any>, stripe?: any, website?: any, bigCartel?: any, subscriptions?: any, customers?: any, submissions?: any, openCall?: any, sync?: any, backups?: any, fxRates?: any[], baseCurrency?: string, session?: any, expectedPublisherUid?: string }} */ {
  month,
  books = {},
  states = {},
  taxCenter = {},
  stripe = null,
  website = null,
  bigCartel = null,
  subscriptions = null,
  customers = null,
  submissions = null,
  openCall = null,
  sync = null,
  backups = null,
  fxRates = [],
  baseCurrency = 'CAD',
  session,
  expectedPublisherUid = '',
} = {}) {
  requirePublisher(session, expectedPublisherUid);
  if (!ISO_MONTH_RE.test(String(month || ''))) {
    throw new Error('Supply a valid review month in YYYY-MM format.');
  }

  const { start: monthStart, end: monthEnd } = monthBounds(month);
  const reportingBase = normalizeCurrencyCode(baseCurrency, 'CAD');
  const currencies = new Map();
  const globalMissingEvidence = [];
  const conflicts = [];

  const pushMissing = (bucketEvidence, item) => {
    if (bucketEvidence && bucketEvidence !== globalMissingEvidence) bucketEvidence.push(item);
    globalMissingEvidence.push(item);
    if (item.currency && item.currency !== 'UNKNOWN') {
      ensureCurrency(currencies, item.currency).missingEvidence.push(item);
    }
  };

  // Indexes for cross-feed matching without double-counting.
  const ledgerOrderNums = new Map(); // normalized order num -> sale record metadata
  const postedOrderExpenses = new Set(); // normalized order num already expensed for postage
  const expensedStripeCharges = new Set();

  // Section accumulators
  const salesRecords = [];
  const posRecords = [];
  const fairEvents = new Map();
  const missingReceiptItems = [];
  const authorAccounts = [];
  const storeDiscrepancies = [];
  const openInvoices = [];
  const buyerOrders = new Map(); // email -> Set(orderKey)
  const monthTaxItems = [];
  const fxItemsToCheck = [];

  // 1. Walk books, history (sales, POS, fairs, returns), expenses, authors, stores, invoices.
  readBooks({ month, books, states, monthStart, monthEnd, reportingBase, currencies, globalMissingEvidence, conflicts, pushMissing, ledgerOrderNums, postedOrderExpenses, expensedStripeCharges, salesRecords, posRecords, fairEvents, missingReceiptItems, authorAccounts, storeDiscrepancies, openInvoices, buyerOrders, monthTaxItems, fxItemsToCheck });

  // 2. General business expenses in taxCenter.
  const subChargeCounts = new Map();
  readBusinessCosts({ month, taxCenter, reportingBase, currencies, pushMissing, missingReceiptItems, monthTaxItems, fxItemsToCheck, subChargeCounts });

  // 3. Stripe gross vs fees vs refunds vs payouts.
  const { stripeMissing, stripeSources } = checkStripe({ month, stripe, currencies, globalMissingEvidence, conflicts, pushMissing, ledgerOrderNums, expensedStripeCharges });

  // 4. Website & Big Cartel order feeds (reconciled against ledger; never double-counted).
  const known = { month, currencies, globalMissingEvidence, conflicts, pushMissing, ledgerOrderNums, postedOrderExpenses, salesRecords };
  const websiteSummary = auditChannelFeed(website, 'website', 'Website', known);
  const bigCartelSummary = auditChannelFeed(bigCartel, 'bigCartel', 'Big Cartel', known);

  // 5. Subscriptions & recurring expenses.
  const { subMissing, subSources, duplicateSubscriptions, missingSubscriptions } = checkSubscriptions({ month, subscriptions, globalMissingEvidence, conflicts, pushMissing, subChargeCounts });

  // 6. Customers summary.
  const { customerMissing, customerSources, openFollowUps } = checkCustomers(customers, globalMissingEvidence);
  const uniqueBuyers = buyerOrders.size;
  const repeatBuyers = [...buyerOrders.values()].filter((set) => set.size > 1).length;

  // 7. Submissions & Open Call.
  const { submissionsMissing, submissionCounts, submissionSources } = checkSubmissions(submissions, globalMissingEvidence);

  const { openCallMissing, openCallSources, activeRounds, openCallWaiting } = checkOpenCall(openCall, globalMissingEvidence);

  // 8. Backups health.
  const { backupsMissing, backupSources, backupHealthy, backupAgeDays } = checkBackups(backups, monthEnd, globalMissingEvidence);

  // 9. Sync health.
  const { syncMissing, syncHealthy } = checkSync(sync, globalMissingEvidence);

  // 10. Strict historical FX audit (never mixes currencies without exact date/pair rate).
  const { fxConverted, fxUnconverted, fxMissing, hasAnyUnconverted, consolidatedBaseTotal } = convertToBase({ fxRates, reportingBase, currencies, pushMissing, fxItemsToCheck });

  // 11. Finalize per-currency profit traces (strictly separated by ISO currency).
  const { profitTrace, stripeByCurrency, taxByCurrency } = traceByCurrency(currencies);

  const fairsList = [...fairEvents.values()].map((ev) => ({
    ...ev,
    net: roundCents(ev.gross - ev.discounts - ev.boothFees),
    sources: uniqueStrings(ev.sources),
  }));

  const allSources = uniqueStrings([
    ...Object.values(profitTrace).flatMap((t) => t.sources),
    ...stripeSources,
    ...websiteSummary.sources,
    ...bigCartelSummary.sources,
    ...subSources,
    ...customerSources,
    ...submissionSources,
    ...openCallSources,
    ...backupSources,
  ]);

  const sections = sectionsOf({ month, stripe, subscriptions, sync, backups, globalMissingEvidence, salesRecords, posRecords, missingReceiptItems, authorAccounts, storeDiscrepancies, openInvoices, monthTaxItems, stripeMissing, stripeSources, websiteSummary, bigCartelSummary, subMissing, subSources, duplicateSubscriptions, missingSubscriptions, customerMissing, customerSources, openFollowUps, uniqueBuyers, repeatBuyers, submissionsMissing, submissionCounts, submissionSources, openCallMissing, openCallSources, activeRounds, openCallWaiting, backupsMissing, backupSources, backupHealthy, backupAgeDays, syncMissing, syncHealthy, profitTrace, stripeByCurrency, taxByCurrency, fairsList });

  return {
    month,
    baseCurrency: reportingBase,
    currenciesSeparated: true,
    profitTrace,
    fx: {
      baseCurrency: reportingBase,
      converted: fxConverted,
      unconverted: fxUnconverted,
      consolidatedBaseTotal,
      status: hasAnyUnconverted ? 'incomplete-missing-rates' : 'complete',
      missingEvidence: fxMissing,
    },
    sections,
    conflicts,
    missingEvidence: globalMissingEvidence,
    sources: allSources,
    conclusion: `${counted(Object.keys(profitTrace).length, 'currency', 'currencies')} checked for ${month}. ${conflicts.length ? `${counted(conflicts.length, 'thing disagrees', 'things disagree')}, and ` : ''}${globalMissingEvidence.length ? `${counted(globalMissingEvidence.length, 'record is', 'records are')} missing or could not be checked.` : 'nothing is missing.'}`,
  };
}

/** Only the publisher may read the month. */
function requirePublisher(session, expectedPublisherUid) {
  if (session !== undefined || expectedPublisherUid) {
    const access = requirePublisherReviewAccess(session, expectedPublisherUid);
    if (!access.allowed) {
      const err = new Error(access.message);
      err.code = access.reason;
      throw err;
    }
  }
}

/** The review, one section for each part of the shop. */
function sectionsOf({ month, stripe, subscriptions, sync, backups, globalMissingEvidence, salesRecords, posRecords, missingReceiptItems, authorAccounts, storeDiscrepancies, openInvoices, monthTaxItems, stripeMissing, stripeSources, websiteSummary, bigCartelSummary, subMissing, subSources, duplicateSubscriptions, missingSubscriptions, customerMissing, customerSources, openFollowUps, uniqueBuyers, repeatBuyers, submissionsMissing, submissionCounts, submissionSources, openCallMissing, openCallSources, activeRounds, openCallWaiting, backupsMissing, backupSources, backupHealthy, backupAgeDays, syncMissing, syncHealthy, profitTrace, stripeByCurrency, taxByCurrency, fairsList }) {
  const sections = {
    sales: {
      count: salesRecords.length,
      records: salesRecords,
      sources: uniqueStrings(salesRecords.map((r) => r.id)),
      missingEvidence: globalMissingEvidence.filter((m) => m.area === 'sales'),
      conclusion: `${salesRecords.length} sale/return record(s) reviewed across ${Object.keys(profitTrace).length} separated currenc${Object.keys(profitTrace).length === 1 ? 'y' : 'ies'}.`,
    },
    pos: {
      count: posRecords.length,
      records: posRecords,
      sources: uniqueStrings(posRecords.map((r) => r.id)),
      missingEvidence: [],
      conclusion: `${posRecords.length} in-person POS sale(s) recorded in ${month}.`,
    },
    fairs: {
      events: fairsList,
      sources: uniqueStrings(fairsList.flatMap((e) => e.sources)),
      missingEvidence: fairsList.flatMap((e) => e.missingEvidence),
      conclusion: `${fairsList.length} fair event(s) summarized with booth fees deducted separately.`,
    },
    stripe: {
      byCurrency: stripeByCurrency,
      sources: uniqueStrings(stripeSources),
      missingEvidence: stripeMissing,
      conclusion: stripe ? `Stripe reconciled per currency across ${Object.keys(stripeByCurrency).length} currencies.` : 'Stripe data missing.',
    },
    website: websiteSummary,
    bigCartel: bigCartelSummary,
    subscriptions: {
      activeCount: Array.isArray(subscriptions) ? subscriptions.filter((s) => s?.status === 'active').length : 0,
      duplicateSubscriptions,
      missingSubscriptions,
      sources: uniqueStrings(subSources),
      missingEvidence: subMissing,
      conclusion: `${duplicateSubscriptions.length} duplicate charge(s) and ${missingSubscriptions.length} missing charge(s) detected.`,
    },
    customers: {
      uniqueBuyers,
      repeatBuyers,
      openFollowUps,
      sources: uniqueStrings(customerSources),
      missingEvidence: customerMissing,
      conclusion: `${uniqueBuyers} unique buyer(s), ${repeatBuyers} repeat buyer(s), ${openFollowUps.length} open follow-up(s).`,
    },
    authors: {
      accounts: authorAccounts,
      sources: uniqueStrings(authorAccounts.flatMap((a) => a.sources)),
      missingEvidence: globalMissingEvidence.filter((m) => m.area === 'authors'),
      conclusion: `${authorAccounts.length} author book account(s) traced through tier rules.`,
    },
    stores: {
      discrepancies: storeDiscrepancies,
      openInvoices,
      sources: uniqueStrings([
        ...storeDiscrepancies.flatMap((d) => d.sources),
        ...openInvoices.map((i) => i.id),
      ]),
      missingEvidence: globalMissingEvidence.filter((m) => m.area === 'stores'),
      conclusion: `${openInvoices.length} open invoice(s); ${storeDiscrepancies.length} shelf discrepancy case(s) (never inferred as sales).`,
    },
    tax: {
      byCurrency: taxByCurrency,
      missingReceipts: missingReceiptItems,
      itemCount: monthTaxItems.length,
      sources: uniqueStrings([...monthTaxItems.map((t) => t.sourceId), ...missingReceiptItems.map((r) => r.sourceId)]),
      missingEvidence: globalMissingEvidence.filter((m) => m.area === 'tax' || m.area === 'receipts'),
      conclusion: `${missingReceiptItems.length} non-exempt expense(s) missing receipts across ${Object.keys(taxByCurrency).length} currencies.`,
    },
    submissions: {
      counts: submissionCounts,
      sources: uniqueStrings(submissionSources),
      missingEvidence: submissionsMissing,
      conclusion: `${submissionCounts.total} submission(s), ${submissionCounts.awaitingReply} awaiting reply.`,
    },
    openCall: {
      roundCount: activeRounds ? activeRounds.length : 0,
      waiting: openCallWaiting,
      sources: uniqueStrings(openCallSources),
      missingEvidence: openCallMissing,
      conclusion: `${openCallWaiting} Open Call submission(s) waiting for review.`,
    },
    backups: {
      healthy: backupHealthy,
      latest: backups?.latest || null,
      ageDays: backupAgeDays,
      sources: uniqueStrings(backupSources),
      missingEvidence: backupsMissing,
      conclusion: backupHealthy ? `Latest backup verified (${backupAgeDays} day(s) before month end).` : 'Backup requires attention.',
    },
    sync: {
      healthy: syncHealthy,
      pendingCount: Number(sync?.pendingCount) || 0,
      failedCount: Number(sync?.failedCount) || 0,
      conflictCount: Number(sync?.conflictCount) || 0,
      lastSuccessAt: sync?.lastSuccessAt || null,
      sources: [],
      missingEvidence: syncMissing,
      conclusion: syncHealthy ? 'Sync is online and healthy.' : 'Sync has gaps or conflicts requiring review.',
    },
  };
  return sections;
}
