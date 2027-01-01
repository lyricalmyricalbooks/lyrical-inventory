// After an order is recorded: orders still waiting to be posted, and whether what
// customers pay for shipping covers what it costs.
import { BOOKS, states } from '../core/store.js';
import { postageExpenses } from './shipping-orders.js';
import { dismissAppAlert, pushAppAlert } from '../lib/app-alert.js';
import { shipmentRegion } from '../lib/countries.js';
import { escapeHtml } from '../lib/html.js';
import { _prefersReducedMotion } from '../lib/modal.js';
import { getBookCurrencyCode, roundCents } from '../lib/money.js';
import {
  describePostageReport, describeUnshipped, destinationLabel, postageReport, previousMonth, unshippedOrders,
} from '../lib/order-followups.js';
import { isPostageExpense } from '../lib/postage-matching.js';
import {
  describePostageLosses, describeRatesAgainstPaid, describeShippingPriceCheck, newPostageLosses, rateAgainstPaid,
  shippingPriceCheck,
} from '../lib/shipping-price-check.js';
import { linkedShippingSummary, normalizeShippingOrderNumber, writeShippingLink } from '../lib/shipping-reconciliation.js';
import { SYNC_TONES } from '../lib/sync-status.js';
import { startWatch } from '../lib/watch-schedule.js';
import { today } from '../lib/calendar-day.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { switchTab } from '../core/navigation.js';
import { $ } from '../lib/dom.js';
import { isAuthor } from '../core/session.js';

// ── After an order is recorded ────────────────────────────────────────────
//
// Two follow-ups the automatic recording made worth having: a paid order that
// has sat unsent for days, and a month where postage cost more than
// customers paid for it. Rules in lib/order-followups.js.

const UNSHIPPED_ALERT_DAY_KEY = 'lm-unshipped-alert-day';
const POSTAGE_REPORT_MONTH_KEY = 'lm-postage-report-month';
const ORDER_FOLLOWUP_INTERVAL_MS = 60 * 60 * 1000;
let _orderFollowupsStarted = false;

function websiteLedgerRows() {
  const rows = [];
  Object.entries(states).forEach(([bookId, state]) => {
    (state?.hist || []).forEach(entry => {
      if (entry && entry.chan === 'Website') rows.push({ bookId, entry, bookTitle: BOOKS[bookId]?.title || '' });
    });
  });
  return rows;
}

function readStamp(key) {
  try { return localStorage.getItem(key) || ''; } catch (_) { return ''; }
}

function writeStamp(key, value) {
  try { localStorage.setItem(key, value); } catch (_) { /* storage blocked */ }
}

/** Once a day: the paid orders still waiting to go out. */
function remindUnshippedOrders() {
  const day = today();
  if (readStamp(UNSHIPPED_ALERT_DAY_KEY) === day) return null;
  const expenses = postageExpenses();
  const rows = websiteLedgerRows();
  // An order with a label matched to it has been sent, whatever its flag says.
  const labelled = new Set(rows
    .filter(({ entry }) => linkedShippingSummary(entry, expenses, 1).linkedCount > 0)
    .map(({ entry }) => entry.num));
  const waiting = unshippedOrders(rows, { labelled });
  writeStamp(UNSHIPPED_ALERT_DAY_KEY, day);
  const said = describeUnshipped(waiting);
  if (!said.count) { dismissAppAlert('unshipped-orders'); return waiting; }
  pushAppAlert({
    id: 'unshipped-orders',
    icon: '📦',
    title: said.title,
    detail: said.detail,
    tone: SYNC_TONES.PENDING,
    actionLabel: 'Open Shipping',
    action: [['$stop'], ['openShippingFromUnshippedAlert']],
  });
  return waiting;
}

function openShippingFromUnshippedAlert(event) {
  if (event) event.stopPropagation();
  dismissAppAlert('unshipped-orders');
  switchTab('shipping');
}

/** Once a month: whether last month's shipping paid for itself. */
function reportPostageLosses() {
  const month = previousMonth(today());
  if (!month || readStamp(POSTAGE_REPORT_MONTH_KEY) === month) return null;
  const expenses = postageExpenses();
  // An order for two books is two ledger rows sharing one order number. It is
  // one parcel, so it is one item: the postage is already summed per order, and
  // the customer's shipping charge is the largest on any row, never the sum.
  const orders = new Map();
  websiteLedgerRows().forEach(({ bookId, entry }) => {
    if (entry.voided || entry.excludeFromShipping || String(entry.date || '').slice(0, 7) !== month) return;
    // Compared in dollars only: mixing a euro-priced book's shipping into a
    // Canadian-dollar postage total would invent a loss or hide one.
    if (getBookCurrencyCode(BOOKS[bookId]) !== 'CAD') return;
    const key = normalizeShippingOrderNumber(entry.num) || `row:${bookId}:${orders.size}`;
    const order = orders.get(key);
    if (!order) {
      orders.set(key, { entry, shippingPaid: Number(entry.shippingPaid) || 0 });
    } else {
      order.shippingPaid = Math.max(order.shippingPaid, Number(entry.shippingPaid) || 0);
    }
  });
  const items = [];
  orders.forEach(({ entry, shippingPaid }) => {
    const summary = linkedShippingSummary({ ...entry, shippingPaid }, expenses, 1);
    if (summary.postageBase == null || summary.customerBase == null) return;
    items.push({
      date: entry.date,
      num: entry.num,
      destination: destinationLabel(entry),
      paid: summary.customerBase,
      postage: summary.postageBase,
    });
  });
  const report = postageReport(items, month);
  writeStamp(POSTAGE_REPORT_MONTH_KEY, month);
  const said = describePostageReport(report);
  if (said.count) {
    pushAppAlert({
      id: 'postage-report',
      icon: '📮',
      title: said.title,
      detail: said.detail,
      tone: SYNC_TONES.PENDING,
    });
  }
  return report;
}

// ─── Is shipping paying for itself? ────────────────────────────────────────

const POSTAGE_LOSS_SEEN_KEY = 'lm-postage-loss-seen';
const SHIP_PRICE_CHECK_MONTH_KEY = 'lm-ship-price-check-month';

/**
 * Whether a ledger row ships to Ontario. Rows store the province as
 * `shipProvince` (label modal, Big Cartel, manual orders); `shipState` is the
 * older spelling and is still honoured so neither shape lands in the wrong bucket.
 */
function isOntarioOrder(entry = {}) {
  const province = String(entry.shipProvince || entry.shipState || '').trim().toUpperCase();
  return province === 'ON' || province === 'ONTARIO';
}

/** The pricing region an order's address falls in, the same four the Shipping page recommends for. */
function pricingRegion(entry = {}) {
  const bucket = shipmentRegion(entry.shipCountry);
  if (bucket === 'CA') {
    return isOntarioOrder(entry) ? 'ON' : 'CA';
  }
  return bucket === 'US' ? 'US' : 'intl';
}

/**
 * Website orders as one row per order, in Canadian dollars, with what the
 * customer paid for shipping and what the postage cost.
 *
 * An order for two books is two ledger rows sharing one order number, and
 * the shipping charge can sit on either or both — so the charge is the
 * largest on any row, never the sum, and the quantities add up.
 */
function websiteOrdersForPricing() {
  const expenses = (TAX_CENTER.businessExpenses || []).filter(isPostageExpense);
  const postageByOrder = new Map();
  expenses.forEach(e => {
    if (e.shippingMatchStatus !== 'matched') return;
    const num = normalizeShippingOrderNumber(e.shippingOrderNumber);
    if (!num) return;
    postageByOrder.set(num, roundCents((postageByOrder.get(num) || 0) + (Number(e.baseAmount) || Number(e.amount) || 0)));
  });
  const orders = new Map();
  websiteLedgerRows().forEach(({ bookId, entry }) => {
    if (entry.voided || entry.excludeFromShipping) return;
    if (getBookCurrencyCode(BOOKS[bookId]) !== 'CAD') return;
    const num = normalizeShippingOrderNumber(entry.num);
    if (!num) return;
    const order = orders.get(num) || {
      num, date: entry.date, region: pricingRegion(entry), destination: destinationLabel(entry),
      qty: 0, paid: 0, manualPostage: 0,
    };
    order.qty += Math.max(1, Number(entry.qty) || 1);
    order.paid = Math.max(order.paid, Number(entry.shippingPaid) || 0);
    if (entry.manualPostagePaid) order.manualPostage = Math.max(order.manualPostage, Number(entry.postagePaid) || 0);
    orders.set(num, order);
  });
  return [...orders.values()].map(o => ({
    ...o,
    postage: postageByOrder.has(o.num) ? postageByOrder.get(o.num) : (o.manualPostage || 0),
  }));
}

/** What the customer paid for shipping on the order the Shipping form is filled in for, if known. */
function selectedOrderShippingPaid() {
  const num = normalizeShippingOrderNumber($('ship-prefill-dest')?.dataset.orderNumber);
  if (!num) return 0;
  let paid = 0;
  let foreign = false;
  websiteLedgerRows().forEach(({ bookId, entry }) => {
    if (normalizeShippingOrderNumber(entry.num) !== num) return;
    if (getBookCurrencyCode(BOOKS[bookId]) !== 'CAD') foreign = true;
    paid = Math.max(paid, Number(entry.shippingPaid) || 0);
  });
  return foreign ? 0 : paid;
}

/** The small tag beside one rate, saying whether the customer's shipping charge covers it. */
function rateCoverageTagHtml(price, paid, currency = 'CAD') {
  if (String(currency || 'CAD').toUpperCase() !== 'CAD') return '';
  const verdict = rateAgainstPaid(price, paid);
  if (!verdict) return '';
  return `<span class="pill ${verdict.losing ? 'red' : 'green'} sm rate-coverage-tag">${verdict.losing ? '▲ ' : '✓ '}${escapeHtml(verdict.text)}</span>`;
}

/** The line above a list of rates, or nothing when there is no order to compare with. */
function rateCoverageNoteHtml(prices, paid) {
  const text = describeRatesAgainstPaid(prices, paid);
  return text ? `<div class="rate-coverage-note" role="note">${escapeHtml(text)}</div>` : '';
}

/**
 * Orders whose postage has come in over what the customer paid, said once
 * each. `justBought` covers a label bought in the app a moment ago, which may
 * not be linked to its order yet: `{ num, postage }`.
 */
function checkNewPostageLosses({ justBought = null } = {}) {
  if (isAuthor()) return null;
  let orders = websiteOrdersForPricing();
  if (justBought && justBought.num) {
    const num = normalizeShippingOrderNumber(justBought.num);
    const known = orders.find(o => o.num === num);
    if (known) known.postage = Math.max(Number(known.postage) || 0, Number(justBought.postage) || 0);
  }
  let seen = null;
  try { const raw = JSON.parse(localStorage.getItem(POSTAGE_LOSS_SEEN_KEY) || 'null'); seen = Array.isArray(raw) ? raw : null; } catch (_) { seen = null; }
  // A label bought in the app is news even on a device that has never
  // checked before — that is exactly the moment worth speaking up — but the
  // older losers it would find alongside it are not.
  if (!seen && justBought) {
    const num = normalizeShippingOrderNumber(justBought.num);
    seen = newPostageLosses(orders, null, { today: today() }).remember.filter(id => id !== num);
  }
  const { fresh, remember } = newPostageLosses(orders, seen, { today: today() });
  try { localStorage.setItem(POSTAGE_LOSS_SEEN_KEY, JSON.stringify(remember)); } catch (_) { /* storage blocked */ }
  const said = describePostageLosses(fresh);
  if (said.count) {
    pushAppAlert({
      id: 'postage-loss',
      icon: '📮',
      title: said.title,
      detail: said.detail,
      tone: SYNC_TONES.PENDING,
      actionLabel: 'See suggested prices',
      action: [['$stop'], ['openShippingPricesFromAlert']],
    });
  }
  return fresh;
}

/** Once a month: whether the website's shipping prices still cover postage, per destination. */
function checkShippingPrices() {
  if (isAuthor()) return null;
  const month = String(today()).slice(0, 7);
  if (!month || readStamp(SHIP_PRICE_CHECK_MONTH_KEY) === month) return null;
  const results = shippingPriceCheck(websiteOrdersForPricing(), { today: today() });
  writeStamp(SHIP_PRICE_CHECK_MONTH_KEY, month);
  const said = describeShippingPriceCheck(results);
  if (said.count) {
    pushAppAlert({
      id: 'shipping-price-check',
      icon: '🏷️',
      title: said.title,
      detail: said.detail,
      tone: SYNC_TONES.PENDING,
      actionLabel: 'See suggested prices',
      action: [['$stop'], ['openShippingPricesFromAlert']],
    });
  }
  return results;
}

/** Open the Shipping page at its price recommendations. */
function openShippingPricesFromAlert(event) {
  if (event) event.stopPropagation();
  dismissAppAlert('postage-loss');
  dismissAppAlert('shipping-price-check');
  switchTab('shipping');
  setTimeout(() => {
    const details = document.querySelector('.shipping-pnl-insights');
    if (details) details.open = true;
    const target = document.querySelector('.shipping-reco-container') || details;
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: _prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
    }
  }, 120);
}

/**
 * Canada Post labels bought in the app before the fix above: give them the
 * postage category and dollar amount every reader looks for, and tie each to
 * the order that carries its tracking number. Practice labels are left alone.
 * Returns how many were repaired; safe to run any number of times.
 */
function repairInAppCanadaPostExpenses() {
  const expenses = TAX_CENTER.businessExpenses || [];
  const targets = expenses.filter(e => e && String(e.ref || '').startsWith('canadapost:')
    && !e.cat && e.category === 'Shipping & Postage' && !e.simulated);
  if (!targets.length) return 0;
  const orderByPin = new Map();
  websiteLedgerRows().forEach(({ entry }) => {
    const pin = String(entry.trackingNumber || '').replace(/\s+/g, '');
    if (pin && entry.num) orderByPin.set(pin, entry.num);
  });
  targets.forEach(e => {
    e.cat = 'Shipping & Postage';
    if (e.baseAmount == null && String(e.currency || 'CAD').toUpperCase() === 'CAD') {
      e.baseAmount = roundCents(Number(e.amount) || 0);
      e.fxRate = 1;
      e.fxMissing = false;
    }
    const pin = String(e.trackingPin || '').replace(/\s+/g, '');
    if (e.shippingMatchStatus !== 'matched' && pin && orderByPin.has(pin)) {
      writeShippingLink(e, orderByPin.get(pin), 'label');
    }
  });
  saveTaxCenter().catch(() => { /* retried by the next save */ });
  return targets.length;
}

function startOrderFollowups() {
  if (_orderFollowupsStarted || typeof window === 'undefined' || isAuthor()) return;
  _orderFollowupsStarted = true;
  try { repairInAppCanadaPostExpenses(); } catch (_) { /* never block the checks */ }
  // Hourly, so an app left open overnight still says it on the new day; each
  // check itself runs at most once a day (orders) or once a month (postage
  // and prices). Losing labels are said as soon as they are linked.
  startWatch(() => {
    remindUnshippedOrders();
    reportPostageLosses();
    checkNewPostageLosses();
    checkShippingPrices();
  }, { intervalMs: ORDER_FOLLOWUP_INTERVAL_MS });
}

export {
  checkNewPostageLosses,
  openShippingFromUnshippedAlert,
  openShippingPricesFromAlert,
  rateCoverageNoteHtml,
  rateCoverageTagHtml,
  repairInAppCanadaPostExpenses,
  selectedOrderShippingPaid,
  startOrderFollowups,
  websiteLedgerRows,
  websiteOrdersForPricing,
};
