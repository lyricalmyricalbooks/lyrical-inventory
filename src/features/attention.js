// What needs doing, worked out from the books: the one answer behind the To-do tab, the landing page, the badges and the
// assistant. Deliberately one engine (lib/attention-signals.js), because two scans would drift and contradict each other.
//
// Nothing here is stored. A signal lives exactly as long as the thing it describes is true, so restocking a book is what
// clears its low-stock warning. The one thing layered on top is dismissal: "not relevant to me", never "done", kept on this
// device alone.
import { syncQueue } from '../core/waiting-changes.js';
import { BOOKS, BOOK_LIST, states } from '../core/store.js';
import { bigCartelOrdersToReview } from './bigcartel.js';
import { ledgerCheckSummary } from './ledger-checks.js';
import { moneyWorkWaiting } from './money-links.js';
import { reviewQueueSnapshot } from './review-inbox.js';
import { ordersWithLabels } from './shipping-orders.js';
import { readRaisedStripeSales } from './stripe-auto-sales.js';
import { _reconRecordedChargeIds } from './stripe-payments.js';
import { findStripeSaleRow, readPendingRefundReversals } from './stripe-reversals.js';
import { _tcGetTripsSummaryAll } from './tax-records.js';
import { websiteLinkTodo } from './website-link.js';
import { SIGNAL_GROUPS, buildAttentionSignals, isUrgent } from '../lib/attention-signals.js';
import { OC_STAGES } from '../lib/opencall.js';
import { unshippedOrders } from '../lib/order-followups.js';
import { storageRead } from '../lib/safe-storage.js';
import { readStoredList } from '../lib/stored-list.js';
import { STORE_REVERSAL_PENDING_KEY } from '../lib/store-reversals.js';
import { isTestBook } from '../lib/test-book.js';
import { today } from '../lib/calendar-day.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { EXPECTED_SCRIPT_VERSION, _sheetsDeployedVersion, sheetsUrl } from '../core/sheet-address.js';
import { shopBoxes, taxDatesFeature } from '../core/lazy-screens.js';
import { getReconMemory } from '../core/stripe-memory.js';
import { screens } from '../core/screens.js';

// ── Once the books are in

// Set once every book's records have arrived. Until then the to-do list is
// judging half-loaded books, and what it finds is not news.
let _booksReady = false;
export function noteBooksReady() { _booksReady = true; }
export const booksReady = () => _booksReady;

/** Resolves once every book's records have arrived (or after a while regardless). */
export function whenBooksLoaded(limitMs = 20000) {
  if (_booksReady) return Promise.resolve(true);
  return new Promise(resolve => {
    const started = Date.now();
    const tick = setInterval(() => {
      if (_booksReady || Date.now() - started > limitMs) { clearInterval(tick); resolve(_booksReady); }
    }, 250);
  });
}

// ── What the engine is told

/** The books the publisher actually publishes — test books report nothing. */
export function attentionBooks() {
  return BOOK_LIST.filter(b => !isTestBook(b));
}

/**
 * Everything the pure signal engine cannot work out for itself: the live
 * connections, the sync queue, and the author-submission inbox.
 */
export function attentionInput() {
  const submissions = Object.keys(window.authorSubmissions || {}).map(bookId => {
    const subs = window.authorSubmissions[bookId] || {};
    return {
      bookId,
      bookTitle: BOOKS[bookId]?.title || bookId,
      sales: Object.keys(subs.sales || {}).length,
      expenses: Object.keys(subs.expenses || {}).length,
    };
  });

  const openCall = Object.keys(states || {}).map(bookId => {
    const list = states[bookId]?.openCall;
    if (!Array.isArray(list) || !list.length) return null;
    const waiting = list.filter(c => OC_STAGES.some(st => !c[st.key])).length;
    return waiting > 0 ? { bookId, bookTitle: BOOKS[bookId]?.title || bookId, waiting } : null;
  }).filter(Boolean);

  return {
    books: attentionBooks(),
    states,
    sheets: {
      connected: !!sheetsUrl,
      deployedVersion: _sheetsDeployedVersion,
      expectedVersion: EXPECTED_SCRIPT_VERSION,
    },
    sync: {
      online: typeof navigator === 'undefined' || navigator.onLine !== false,
      pending: syncQueue.length,
      failed: false,
    },
    submissions,
    openCall,
    taxCenter: TAX_CENTER,
    tripsSummary: (() => { try { return _tcGetTripsSummaryAll() || {}; } catch (_) { return {}; } })(),
    automation: automationTodoInput(),
    today: today(),
  };
}

/**
 * What the automations have set aside for the publisher, as plain counts for
 * the signal engine. Each part is guarded on its own: one feature failing to
 * answer must not empty the whole to-do list.
 */
export function automationTodoInput() {
  const safe = (fn, fallback) => { try { return fn(); } catch (_) { return fallback; } };
  const recorded = safe(() => _reconRecordedChargeIds(), new Set());
  const mem = safe(() => getReconMemory(), { recorded: {}, dismissed: {} });
  const cardPaymentsToMatch = safe(() => readRaisedStripeSales()
    .filter(id => !recorded.has(id) && !mem.recorded?.[id] && !mem.dismissed?.[id]).length, 0);
  const stillCounted = (item) => {
    const row = findStripeSaleRow(item.bookId, item.sheetsId);
    return !!row && !row.voided;
  };
  const refundsToReverse = safe(() => readPendingRefundReversals().filter(stillCounted).length, 0);
  const storeReversals = safe(() => readStoredList(STORE_REVERSAL_PENDING_KEY).filter(item => item.full && stillCounted(item)).length, 0);
  // Only the orders that would otherwise be flagged are checked for labels.
  const labelledOrderNums = safe(() => {
    const rows = [];
    Object.entries(states).forEach(([bookId, st]) => (st?.hist || []).forEach(entry => rows.push({ bookId, entry })));
    return ordersWithLabels(unshippedOrders(rows).map(o => o.num));
  }, []);
  // The same list the review inbox shows, so a count here and the inbox itself
  // can never disagree about what is waiting.
  const review = safe(() => reviewQueueSnapshot().summary, { receipts: 0, labels: 0, ready: 0 });
  const moneyWork = safe(() => moneyWorkWaiting(TAX_CENTER.businessExpenses || [], { states, books: BOOKS, subscriptions: TAX_CENTER.recurring || [] }), { bankToSort: 0, bankMonths: [], feeYears: [] });
  return {
    bankChargesToSort: moneyWork.bankToSort, bankMonths: moneyWork.bankMonths,
    ledgerChecks: safe(() => ledgerCheckSummary(), { total: 0, high: 0 }),
    stripeFeeYearsToFile: moneyWork.feeYears,
    websiteOrdersToReview: safe(() => bigCartelOrdersToReview(), 0),
    labelledOrderNums,
    cardPaymentsToMatch,
    refundsToReverse,
    storeReversals,
    receiptsWaiting: review.receipts,
    receiptsReady: safe(() => reviewQueueSnapshot().items.filter(i => i.kind === 'receipt' && i.state === 'ready').length, 0),
    labelsToMatch: review.labels,
    syncConflicts: safe(() => screens.openSyncClashes().length, 0),
    websiteLink: safe(() => websiteLinkTodo(), null),
    shopBoxes: safe(() => shopBoxes.module()?.boxesWaiting() || [], []),
    taxDates: safe(() => taxDatesFeature.module()?.remindersNow() || [], []),
  };
}

// ── What the publisher said is not relevant
//
// Some signals genuinely never apply to a given shop — a chapbook that will
// never carry an ISBN, a title only ever sold in person that has no need of a
// QR payment link. Forcing those to sit at the top of the list forever is how
// a to-do list teaches people to stop reading it. Stored by the signal's own id
// so it survives a rescan; it says nothing about whether the thing changed.
const TODO_DISMISSED_KEY = 'lm-dismissed-todo-signals';

/** @returns {Record<string, boolean>} */
function getDismissedTodoSignals() {
  try {
    return JSON.parse(storageRead(TODO_DISMISSED_KEY) || '{}');
  } catch (_) {
    return {};
  }
}

/** @param {string} id */
export function rememberDismissedSignal(id) {
  localStorage.setItem(TODO_DISMISSED_KEY, JSON.stringify({ ...getDismissedTodoSignals(), [id]: true }));
}
export function forgetDismissedSignals() {
  localStorage.removeItem(TODO_DISMISSED_KEY);
}
export const hiddenTodoCount = () => Object.keys(getDismissedTodoSignals()).length;

/**
 * What the engine sees minus what the publisher has said is not relevant to
 * them. Every surface reads this rather than the raw engine output: two
 * different-looking counts on the same screen teach people to trust neither.
 */
export function visibleAttentionResult() {
  const raw = buildAttentionSignals(attentionInput());
  const dismissed = getDismissedTodoSignals();
  const signals = raw.signals.filter(s => !dismissed[s.id]);
  const hiddenCount = raw.signals.length - signals.length;
  if (!hiddenCount) return { ...raw, hiddenCount };
  return {
    signals,
    byGroup: Object.fromEntries(SIGNAL_GROUPS.map(group => [group, signals.filter(s => s.group === group)])),
    total: signals.length,
    urgent: signals.filter(isUrgent).length,
    hiddenCount,
  };
}
