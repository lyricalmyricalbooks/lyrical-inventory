// Card sales whose money went back: refunds and disputes read from Stripe,
// raised once each, and the publisher's one-tap reversal with its Undo. The
// background check (stripe-watch.js) finds them; nothing is reversed by itself.
import { BOOKS, states, withActiveBook } from '../core/store.js';
import { unvoidHistEntry, voidHistEntry } from '../actions/sales-ledger.js';
import { dismissAppAlert, pushAppAlert } from '../lib/app-alert.js';
import { localDay } from '../lib/calendar-day.js';
import { fmtD } from '../lib/money.js';
import { STORE_REVERSAL_PENDING_KEY } from '../lib/store-reversals.js';
import { readStoredList } from '../lib/stored-list.js';
import { describeDisputes, describeRefunds, disputesToRaise, refundsToRaise } from '../lib/stripe-sale-autorecord.js';
import { SYNC_TONES } from '../lib/sync-status.js';
import { saveState } from '../core/book-saves.js';
import { showToast } from '../lib/toast.js';
import { getReconStripeKey } from '../core/stripe-memory.js';
import { _stripeMinorToMajor } from '../lib/invoice-payments.js';
import { screens } from '../core/screens.js';

/**
 * Every Stripe object of one kind (refunds, disputes) made since `since`,
 * newest first, following Stripe's pages. After a long break there can be
 * more than one page, and a refund past the first hundred used to go unseen.
 */
async function _stripeListSince(resource, since, maxPages = 10, expand = []) {
  const key = getReconStripeKey();
  if (!key) return [];
  const out = [];
  let startingAfter = '';
  for (let page = 0; page < maxPages; page++) {
    const params = new URLSearchParams({ limit: '100' });
    expand.forEach(field => params.append('expand[]', field));
    if (since > 0) params.set('created[gte]', String(Math.floor(since / 1000)));
    if (startingAfter) params.set('starting_after', startingAfter);
    const resp = await fetch(`https://api.stripe.com/v1/${resource}?${params.toString()}`, {
      headers: { 'Authorization': 'Bearer ' + key },
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      throw new Error(err?.error?.message || `HTTP ${resp.status}`);
    }
    const json = await resp.json();
    const data = json.data || [];
    out.push(...data);
    if (!json.has_more || !data.length) break;
    startingAfter = data[data.length - 1].id;
  }
  return out;
}

/** Disputes (chargebacks) opened since `since`, newest first. */
async function fetchStripeDisputesSince(since) {
  return (await _stripeListSince('disputes', since)).map(d => ({
    id: d.id,
    chargeId: typeof d.charge === 'string' ? d.charge : (d.charge?.id || ''),
    status: d.status,
    dueBy: (Number(d.evidence_details?.due_by) || 0) * 1000,
  })).filter(d => d.chargeId);
}

/** Refunds issued since `since`, newest first. */
async function fetchStripeRefundsSince(since) {
  // With the charge attached, each refund carries the charge's running refund
  // total, so a later refund that completes an earlier partial one is judged
  // on what has really come back, not on a sum that may count one twice.
  return (await _stripeListSince('refunds', since, 10, ['data.charge'])).map(r => {
    const cur = String(r.currency || '').toUpperCase();
    const charge = r.charge && typeof r.charge === 'object' ? r.charge : null;
    return {
      id: r.id,
      chargeId: typeof r.charge === 'string' ? r.charge : (r.charge?.id || ''),
      amount: _stripeMinorToMajor(r.amount || 0, cur),
      status: r.status,
      ...(charge && Number.isFinite(Number(charge.amount_refunded)) ? {
        chargeRefundedTotal: _stripeMinorToMajor(Number(charge.amount_refunded), String(charge.currency || cur).toUpperCase()),
        fullyRefunded: charge.refunded === true,
      } : {}),
    };
  }).filter(r => r.chargeId);
}

// ── A recorded card sale whose money went back ──────────────────────────────
//
// A sale recorded from a Stripe payment stayed a sale when the payment was
// refunded, so the copies stayed "sold" and the money stayed in the earnings.
// The sweep now notices and offers to reverse it — offered, not done, because
// whether the book actually came back is something only the publisher knows.

const STRIPE_REFUND_PENDING_KEY = 'lm-stripe-refund-pending';

function readPendingRefundReversals() {
  return readStoredList(STRIPE_REFUND_PENDING_KEY);
}

function writePendingRefundReversals(list) {
  try { localStorage.setItem(STRIPE_REFUND_PENDING_KEY, JSON.stringify(list || [])); } catch (_) { /* storage full */ }
}

/** Every ledger row recorded from a Stripe payment, with its charge. */
function stripeRecordedSales() {
  const sales = [];
  Object.entries(states).forEach(([bookId, st]) => {
    (st?.hist || []).forEach(h => {
      if (typeof h?.sheetsId !== 'string' || !h.sheetsId.startsWith('stripe-')) return;
      // Linked to a website order: the website sends its refunds and restocks,
      // so offering to void it here as well would reverse the sale twice.
      if (h.webOrderId) return;
      sales.push({
        bookId,
        sheetsId: h.sheetsId,
        // A split reader sale's later rows carry "-2", "-3"; they belong to the same charge.
        chargeId: h.sheetsId.slice('stripe-'.length).replace(/-\d+$/, ''),
        qty: Number(h.qty) || 0,
        bookTitle: BOOKS[bookId]?.title || 'a book',
        paidAmount: Number(h.payment?.amount) || (Number(h.qty) || 0) * (Number(h.price) || 0),
        voided: !!h.voided,
        refundNoted: h.refundNoted || '',
        refundPartial: !!h.refundPartial,
        refundedSoFar: Number(h.refundedSoFar) || 0,
        disputeNoted: h.disputeNoted || '',
      });
    });
  });
  return sales;
}

function findStripeSaleRow(bookId, sheetsId) {
  // An empty id would match every row that never had one.
  if (!sheetsId) return null;
  return (states[bookId]?.hist || []).find(h => h?.sheetsId === sheetsId) || null;
}

// A recorded card sale the customer disputed with their bank (a chargeback).
// Raised once per dispute, marked on the row so every device stays quiet
// after it. Nothing is reversed: Stripe only holds the money while the
// dispute runs, and the publisher can still win it by replying in Stripe.
function raiseDisputedStripeSales(signals) {
  const found = disputesToRaise(signals, stripeRecordedSales());
  if (!found.length) return;
  const touched = new Set();
  found.forEach(item => {
    const row = findStripeSaleRow(item.bookId, item.sheetsId);
    if (row) { row.disputeNoted = item.disputeId || 'disputed'; touched.add(item.bookId); }
  });
  touched.forEach(bookId => saveState(bookId));
  const said = describeDisputes(found, ms => fmtD(localDay(ms)));
  if (!said.count) return;
  pushAppAlert({
    id: 'stripe-disputes',
    icon: '⚠️',
    title: said.title,
    detail: said.detail,
    tone: SYNC_TONES.PENDING,
    actionLabel: 'Open disputes in Stripe',
    action: ['openWebPage', 'https://dashboard.stripe.com/disputes'],
  });
}

function raiseRefundedStripeSales(signals) {
  const found = refundsToRaise(signals, stripeRecordedSales());
  if (!found.length) return;
  const touched = new Set();
  found.forEach(item => {
    const row = findStripeSaleRow(item.bookId, item.sheetsId);
    // Marked on the row itself, so it is raised once — on this device and on
    // any other that syncs the book — rather than on every five-minute poll.
    if (row) {
      row.refundNoted = item.refundId || 'refunded';
      // A partial refund is remembered so a later one that completes it can still be raised.
      if (item.full) { delete row.refundPartial; delete row.refundedSoFar; } else { row.refundPartial = true; row.refundedSoFar = Number(item.refunded) || 0; }
      touched.add(item.bookId);
    }
  });
  touched.forEach(bookId => saveState(bookId));

  const pending = readPendingRefundReversals();
  found.filter(item => item.full).forEach(item => {
    if (!pending.some(p => p.sheetsId === item.sheetsId)) pending.push(item);
  });
  writePendingRefundReversals(pending);
  showRefundAlert([...pending, ...found.filter(item => !item.full)]);
}

function showRefundAlert(items) {
  const said = describeRefunds(items);
  if (!said.count) return;
  pushAppAlert({
    id: 'stripe-refunds',
    icon: '↩️',
    title: said.title,
    detail: said.detail,
    tone: SYNC_TONES.PENDING,
    actionLabel: 'Review refunds',
    action: ['switchTab', 'todo'],
  });
}

/** Void every fully refunded card sale still waiting, the same way the Void button does. */
function reverseRefundedSalesFromAlert(event) {
  if (event) event.stopPropagation();
  dismissAppAlert('stripe-refunds');
  const pending = readPendingRefundReversals();
  writePendingRefundReversals([]);
  reverseSalesWithUndo(pending, 'Refunded in Stripe');
}

// The rows the last reversal voided, so its Undo knows exactly what to restore.
let _lastReversal = [];

/**
 * Void these sales the way the Void button does, then offer an Undo.
 *
 * Shared by the Stripe refund alert and the storefront one. The Undo is the
 * safety net for a mis-tap on a small screen: it restores exactly the rows
 * this reversal voided and nothing else.
 */
function reverseSalesWithUndo(items, reason) {
  let reversed = 0;
  let copies = 0;
  const touched = new Set();
  const done = [];
  (items || []).forEach(item => {
    const st = states[item.bookId];
    const book = BOOKS[item.bookId];
    const row = findStripeSaleRow(item.bookId, item.sheetsId);
    if (!st || !book || !row || row.voided) return;
    withActiveBook(item.bookId, () => voidHistEntry(st, book, row));
    row.voidedReason = reason;
    reversed++;
    copies += Number(row.qty) || 0;
    touched.add(item.bookId);
    done.push({ bookId: item.bookId, sheetsId: item.sheetsId });
  });
  touched.forEach(bookId => saveState(bookId));
  if (!reversed) { showToast('Those sales were already reversed', 'warn'); return; }
  _lastReversal = done;
  screens.renderHist();
  screens.updateDash();
  if (typeof window.renderAllOverview === 'function') window.renderAllOverview();
  pushAppAlert({
    id: 'sale-reversal-undo',
    icon: '↩️',
    title: `Reversed ${reversed} sale${reversed === 1 ? '' : 's'}`,
    detail: `${copies} cop${copies === 1 ? 'y is' : 'ies are'} back in stock and the sale${reversed === 1 ? ' is' : 's are'} out of your earnings. The sale${reversed === 1 ? ' stays' : 's stay'} in your history, marked as voided.`,
    actionLabel: 'Undo',
    action: [['$stop'], ['undoLastReversalFromAlert']],
  });
}

function undoLastReversalFromAlert(event) {
  if (event) event.stopPropagation();
  dismissAppAlert('sale-reversal-undo');
  const rows = _lastReversal;
  _lastReversal = [];
  let restored = 0;
  const touched = new Set();
  rows.forEach(item => {
    const st = states[item.bookId];
    const book = BOOKS[item.bookId];
    const row = findStripeSaleRow(item.bookId, item.sheetsId);
    if (!st || !book || !row || !row.voided) return;
    withActiveBook(item.bookId, () => unvoidHistEntry(st, book, row));
    restored++;
    touched.add(item.bookId);
  });
  touched.forEach(bookId => saveState(bookId));
  if (!restored) { showToast('Nothing to undo', 'warn'); return; }
  screens.renderHist();
  screens.updateDash();
  if (typeof window.renderAllOverview === 'function') window.renderAllOverview();
  showToast(`✓ Undone — ${restored} sale${restored === 1 ? '' : 's'} restored`);
}

// ── Website orders the store reversed ──────────────────────────────────────
// The storefront check (features/bigcartel.js) finds them and keeps the list;
// the reversal happens here because voiding a sale is the ledger's job.

function reverseStoreOrdersFromAlert(event) {
  if (event) event.stopPropagation();
  dismissAppAlert('store-reversals');
  const pending = readStoredList(STORE_REVERSAL_PENDING_KEY);
  try { localStorage.setItem(STORE_REVERSAL_PENDING_KEY, '[]'); } catch (_) { /* storage blocked */ }
  reverseSalesWithUndo(pending.filter(item => item.full), 'Refunded or cancelled on the store');
}

export {
  fetchStripeDisputesSince,
  fetchStripeRefundsSince,
  findStripeSaleRow,
  raiseDisputedStripeSales,
  raiseRefundedStripeSales,
  readPendingRefundReversals,
  reverseRefundedSalesFromAlert,
  reverseSalesWithUndo,
  reverseStoreOrdersFromAlert,
  undoLastReversalFromAlert,
  writePendingRefundReversals,
};
