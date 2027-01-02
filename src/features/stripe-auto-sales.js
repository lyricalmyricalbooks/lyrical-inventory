// Card payments that record themselves: which ones may, writing them, the
// switch that turns it off, and the card-reader payments still to match. Used
// by the background check (stripe-watch.js) and by Sync on the Payments page.
import { BOOKS, states } from '../core/store.js';
import {
  _reconApplyPaymentToBook, _reconApplySaleToBook, _reconLikelyAlreadyLogged, _reconRecordedChargeIds, classifyStripePayment,
  resolveStripeRate,
} from './stripe-payments.js';
import { dismissAppAlert, pushAppAlert } from '../lib/app-alert.js';
import { notifyDevice, renderDeviceNotifySwitches, toggleDeviceNotify } from '../lib/device-notify.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { getBookCurrencyCode, normalizeCurrencyCode } from '../lib/money.js';
import { readJson, readStoredList, storageRead, storageSet, writeJson } from '../data/device.js';
import { booksInDescription, saleCodes, splitSalePlan } from '../lib/sale-codes.js';
import { describeCardSales, stripeSalePlan } from '../lib/stripe-sale-autorecord.js';
import { STRIPE_BOOK_PICKS_KEY, sureBook } from '../lib/stripe-book-picks.js';
import { stripeOrderNumber } from '../lib/stripe-sale-defaults.js';
import { splitFee, withSaleFee } from '../lib/stripe-sale-fee.js';
import { SYNC_TONES } from '../lib/sync-status.js';
import { switchTab } from '../core/navigation.js';
import { isAuthor } from '../core/session.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { showToast } from '../lib/toast.js';
import { getReconMemory, getReconStripeKey, saveReconMemory } from '../core/stripe-memory.js';
import { screens } from '../core/screens.js';

/**
 * Reflect the saved preference (and whatever the browser's permission actually
 * is right now — she may have revoked it outside the app) on the checkbox.
 * Called on boot and whenever the Payments tab renders, so the switch never
 * shows "on" when a notification could not actually reach her.
 */
function renderStripePaidNotifyToggle() {
  renderStripeSaleAutoToggle();
  renderDeviceNotifySwitches();
}

/** The switch in the Payments tab that turns the device notification on/off. */
function toggleStripePaidNotify() {
  const cb = document.getElementById('stripe-paid-notify-cb');
  if (cb) return toggleDeviceNotify('payments', cb.checked, showToast);
}

/** The panel's "Send a test" button, so the owner can see one arrive. */
async function sendTestDeviceNotification() {
  const sent = await notifyDevice({
    title: 'Notifications are working',
    body: 'This is how news from Lyrical Inventory will look on this device.',
    tag: 'lm-test',
    force: true,
  });
  showToast(sent ? '✓ Test sent — look for it on this device' : 'Could not send one — check that notifications are allowed for this app', sent ? 'ok' : 'warn');
}

// The notifications panel's copies of the two switches, and its test button.
const deviceNewsActions = {
  'notify.switch': (el) => toggleDeviceNotify(el.dataset.deviceNotify, el.checked, showToast),
  'notify.test': () => sendTestDeviceNotification(),
};

// ── Card payments that record themselves ────────────────────────────────────
//
// A customer who pays by scanning a book's QR code pays through a Stripe link
// the app made and tagged with that book. The background check already sees every
// such payment; this turns the unambiguous ones into sales, through the same
// write the Stripe worklist's Record button uses, and leaves the rest in that
// worklist with a reason.

const STRIPE_SALE_AUTO_KEY = 'lm-stripe-sale-auto';
const STRIPE_SALE_AUTO_SINCE_KEY = 'lm-stripe-sale-auto-since';
// Charges the sweep already raised for review, so a payment waiting on the
// publisher is mentioned once rather than on every five-minute poll.
const STRIPE_SALE_RAISED_KEY = 'lm-stripe-sale-raised';

function stripeSaleAutoEnabled() {
  return storageRead(STRIPE_SALE_AUTO_KEY) !== '0';
}

/** Payments with the same words as one placed by hand before go on the same book. 'new' until the owner says yes or no. */
const STRIPE_SALE_PICKED_KEY = 'lm-stripe-sale-picked';
const placedBeforeState = () => ({ 1: 'on', 0: 'off' })[storageRead(STRIPE_SALE_PICKED_KEY)] || 'new';
const setPlacedBefore = (choice) => storageSet(STRIPE_SALE_PICKED_KEY, choice === 'on' ? '1' : '0');

/**
 * When automatic recording began on this device. Set the first time it is
 * asked, so a payment from before then — one the publisher may long since have
 * entered by hand — is never recorded a second time.
 */
function stripeSaleAutoSince() {
  const stored = Number(storageRead(STRIPE_SALE_AUTO_SINCE_KEY));
  if (stored > 0) return stored;
  const now = Date.now();
  // Storage blocked or full: no safe "since", so nothing is recorded automatically.
  return storageSet(STRIPE_SALE_AUTO_SINCE_KEY, String(now)) ? now : Number.POSITIVE_INFINITY;
}

// When this version's counting rules first ran on this device (see
// autoRecordStripeSale). Set once, like the switch's own start time.
const STRIPE_SALE_RULES_SINCE_KEY = 'lm-stripe-sale-rules-v2-since';

function stripeSaleRulesSince() {
  const stored = Number(storageRead(STRIPE_SALE_RULES_SINCE_KEY));
  if (stored > 0) return stored;
  const now = Date.now();
  // The same when it cannot be kept.
  return storageSet(STRIPE_SALE_RULES_SINCE_KEY, String(now)) ? now : Number.POSITIVE_INFINITY;
}

/** Which of these would record themselves by what was picked before, for the offer. Only what needs no exchange rate is counted. @param {any[]} payments */
export function placedBeforeReady(payments) {
  const autoSince = Math.max(stripeSaleAutoSince(), stripeSaleRulesSince()), reopened = getReconMemory().reopened || {};
  return payments.filter((p) => {
    const c = classifyStripePayment(p), book = !c.bookId && c.kind === 'direct' && !reopened[p.id] ? BOOKS[sureBook(TAX_CENTER?.[STRIPE_BOOK_PICKS_KEY], p)] : null;
    return !!book && stripeSalePlan(p, { classification: { ...c, bookId: book.id }, book, bookCurrency: normalizeCurrencyCode(getBookCurrencyCode(book), 'CAD'), likelyLogged: _reconLikelyAlreadyLogged(p, { near: true, bookIds: [book.id] }), autoSince }).action === 'record';
  });
}

function readRaisedStripeSales() {
  return readStoredList(STRIPE_SALE_RAISED_KEY);
}

function noteRaisedStripeSale(chargeId) {
  const list = readRaisedStripeSales();
  if (list.includes(chargeId)) return;
  list.push(chargeId);
  writeJson(STRIPE_SALE_RAISED_KEY, list.slice(-300));
}

/**
 * Record one Stripe payment as a sale if it is safe to, and say what happened.
 * Returns null when there is nothing worth telling the publisher about.
 * @returns {Promise<Record<string, any> | null>}
 */
async function autoRecordStripeSale(payment, rawClassification, { raise = true } = {}) {
  // Two switches: sales through a book's own link, and ones placed by hand before. Each does only its own.
  const byLink = stripeSaleAutoEnabled(), byPick = placedBeforeState() === 'on';
  const allowed = () => (rawClassification.bookId || lines.length ? stripeSaleAutoEnabled() : placedBeforeState() === 'on');
  if (!byLink && !byPick) return null;
  // She undid this sale from the Payments list: it waits for her to pick the
  // right book, and is never recorded again by itself.
  if (getReconMemory().reopened?.[payment.id]) return null;
  // A card-reader tap carries no book tag, but the seller may have typed the
  // title into its description in the Stripe app. One title named there is
  // as good as the tag a QR-code payment carries.
  const lines = !rawClassification.bookId && payment.cardPresent
    ? booksInDescription(payment.description, BOOKS) : [];
  if (!byLink && (rawClassification.bookId || lines.length)) return null;
  // Several books, or a count written in: the description has to add up to
  // the money, and each book becomes its own ledger row.
  if (lines.length > 1 || (lines.length === 1 && lines[0].stated)) {
    return recordReaderSplitSale(payment, lines);
  }
  const describedId = lines.length === 1 ? lines[0].bookId
    : !rawClassification.bookId && rawClassification.kind === 'direct' && byPick ? sureBook(TAX_CENTER?.[STRIPE_BOOK_PICKS_KEY], payment) : '';
  const classification = describedId ? { ...rawClassification, bookId: describedId } : rawClassification;
  const book = classification.bookId ? BOOKS[classification.bookId] : null;
  const options = {
    classification,
    book,
    bookCurrency: book ? normalizeCurrencyCode(getBookCurrencyCode(book), 'CAD') : '',
    likelyLogged: _reconLikelyAlreadyLogged(payment, { near: true, bookIds: [classification.bookId] }),
    // Payments from before this version first ran were judged by the old
    // rules, under which a euro or door-price sale never recorded — she may
    // well have typed those in by hand since. They are never recorded now.
    autoSince: Math.max(stripeSaleAutoSince(), stripeSaleRulesSince()),
  };
  let plan = stripeSalePlan(payment, options);
  let conversion = null;
  if (plan.action === 'review' && plan.reason === 'currency') {
    conversion = await resolveStripeRate(payment, options.bookCurrency);
    // A publisher may have recorded this payment while the rate was loading.
    if (!allowed() || _reconRecordedChargeIds().has(payment.id)) return null;
    if (classifyStripePayment(payment).kind !== 'direct') return null;
    const currentBook = BOOKS[classification.bookId];
    if (!currentBook || normalizeCurrencyCode(getBookCurrencyCode(currentBook), 'CAD') !== options.bookCurrency) return null;
    plan = stripeSalePlan(payment, { ...options, book: currentBook,
      likelyLogged: _reconLikelyAlreadyLogged(payment, { near: true, bookIds: [classification.bookId] }), conversionRate: conversion.rate,
    });
  }
  if (plan.action === 'skip') return null;

  if (plan.action === 'review') {
    // Sync shows these in the list itself, so it leaves the one-time alert
    // for the background check to raise.
    if (!raise) return { ...plan, chargeId: payment.id };
    if (readRaisedStripeSales().includes(payment.id)) return null;
    noteRaisedStripeSale(payment.id);
    if (payment.cardPresent) noteUnmatchedReaderPayment(payment);
    return { ...plan, chargeId: payment.id };
  }

  if (!states[plan.bookId]) return null;
  try {
    // A tap on a reader happened in person, so it is filed with the other
    // in-person sales rather than as a website order.
    _reconApplyPaymentToBook(payment, plan.bookId, plan.qty, {
      auto: true, num: stripeOrderNumber(payment), rate: conversion?.rate,
      rateSource: conversion?.source, rateDate: conversion?.date,
      ...(payment.cardPresent ? { chan: 'Book Fair', notes: 'Card reader' } : {}),
    });
  } catch (error) {
    console.error('Automatic record of a Stripe payment failed', error);
    noteRaisedStripeSale(payment.id);
    return { action: 'review', reason: 'failed', chargeId: payment.id };
  }
  return {
    ...plan,
    chargeId: payment.id,
    bookTitle: BOOKS[plan.bookId]?.title || 'a book',
    stockLeft: Number(states[plan.bookId]?.stock) || 0,
  };
}

// Pressing Sync records what the background check would record by itself —
// a payment through one of the app's own links that adds up to whole copies —
// so the list left behind is only the payments that need her. Same rules,
// same write as the background check: nothing is recorded here that it
// wouldn't record, and nothing at all when she has switched it off.
const RECON_AUTO_BUDGET_MS = 15000;

async function recordReadyStripeSales(payments, { budgetMs = RECON_AUTO_BUDGET_MS } = {}) {
  if (!window.IS_PUBLISHER || isAuthor() || !(stripeSaleAutoEnabled() || placedBeforeState() === 'on')) return [];
  const stopAt = Date.now() + budgetMs;
  const recorded = [];
  for (const payment of payments || []) {
    // A slow rate lookup must not hold the list back; whatever is left stays in
    // it for her, and the background check tries again.
    const left = stopAt - Date.now();
    if (left <= 0) break;
    if (payment.refunded || payment.disputed) continue;
    const c = classifyStripePayment(payment);
    if (c.kind !== 'direct') continue;
    // Stop waiting once time is up; a lookup still running finishes in the
    // background and the background check picks the payment up later.
    const outcome = await Promise.race([
      autoRecordStripeSale(payment, c, { raise: false }),
      new Promise(done => setTimeout(() => done(null), left)),
    ]);
    if (outcome?.action === 'record') recorded.push({ ...outcome, num: stripeOrderNumber(payment) });
  }
  if (recorded.length) {
    const mem = getReconMemory();
    const at = Date.now();
    recorded.forEach(r => { mem.recorded[r.chargeId] = { bookId: r.bookId, num: r.num, at }; });
    saveReconMemory(mem);
    screens.renderHist();
    screens.updateDash();
    if (typeof window.renderAllOverview === 'function') window.renderAllOverview();
  }
  return recorded;
}

/**
 * A card-reader payment whose description names several books, or counts.
 * Recorded only when the books' prices add up to what was paid, one ledger
 * row per book. The first row carries the charge's own id and the rest a
 * numbered one, so the worklist still recognises the payment as recorded and
 * a later refund still finds every row.
 */
function recordReaderSplitSale(payment, lines) {
  if (payment.refunded || payment.disputed) return null;
  if (!(Number(payment.created) >= stripeSaleAutoSince())) return null;
  const raise = (reason) => {
    if (readRaisedStripeSales().includes(payment.id)) return null;
    noteRaisedStripeSale(payment.id);
    noteUnmatchedReaderPayment(payment);
    return { action: 'review', reason, chargeId: payment.id };
  };
  if (_reconLikelyAlreadyLogged(payment, { bookIds: lines.map(line => line.bookId) })) return raise('maybe-rung-up');
  const plan = splitSalePlan(payment, lines, BOOKS, {
    bookCurrency: (book) => normalizeCurrencyCode(getBookCurrencyCode(book), 'CAD'),
  });
  if (plan.action !== 'record') return raise(plan.reason);
  // Every book must be writable before the first line is: a half-written
  // split sale marks the charge recorded, and the rest could never be added.
  if (plan.lines.some(line => !states[line.bookId] || !BOOKS[line.bookId])) return null;

  const feeShares = splitFee(payment.fee, plan.lines.map(line => line.qty * line.price));
  try {
    plan.lines.forEach((line, i) => {
      _reconApplySaleToBook(line.bookId, line.qty, line.price,
        withSaleFee({ currency: payment.currency, amount: line.qty * line.price, ref: payment.id }, payment, payment.feeCurrency ? feeShares[i] : undefined),
        i === 0 ? payment.id : `${payment.id}-${i + 1}`,
        'Card reader',
        { date: payment.date, email: payment.email, chan: 'Book Fair', auto: true, num: stripeOrderNumber(payment) });
    });
  } catch (error) {
    console.error('Recording a split card-reader sale failed', error);
    return raise('failed');
  }
  return {
    action: 'record',
    bookId: plan.lines[0].bookId,
    qty: plan.lines.reduce((sum, line) => sum + line.qty, 0),
    books: plan.lines.length,
    bookTitle: plan.lines.map(line => BOOKS[line.bookId]?.title || 'a book').join(' and '),
    stockLeft: Number(states[plan.lines[0].bookId]?.stock) || 0,
    chargeId: payment.id,
  };
}

// Every card-reader payment, by day, so the morning-after summary can compare
// the reader with the register. Kept small: id, amount, currency.
const READER_DAY_KEY = 'lm-reader-payments-by-day';

function readReaderPaymentsByDay() {
  return readJson(READER_DAY_KEY, {});
}

function noteReaderPaymentForDay(payment) {
  const day = String(payment.date || '').slice(0, 10);
  if (!day || payment.refunded) return;
  const all = readReaderPaymentsByDay();
  const list = Array.isArray(all[day]) ? all[day] : [];
  if (list.some(p => p.id === payment.id)) return;
  list.push({ id: payment.id, amount: payment.amount, currency: payment.currency });
  all[day] = list;
  Object.keys(all).sort().slice(0, -14).forEach(key => { delete all[key]; });
  writeJson(READER_DAY_KEY, all);
}

// Reader payments the app could not match to a book, by the day they were
// taken, so the morning-after summary can say how many are still waiting.
const READER_UNMATCHED_KEY = 'lm-reader-unmatched';

function readUnmatchedReaderPayments() {
  return readJson(READER_UNMATCHED_KEY, {});
}

function noteUnmatchedReaderPayment(payment) {
  const all = readUnmatchedReaderPayments();
  const day = String(payment.date || '').slice(0, 10);
  if (!day) return;
  const ids = Array.isArray(all[day]) ? all[day] : [];
  if (!ids.includes(payment.id)) ids.push(payment.id);
  all[day] = ids;
  // Only the last couple of weeks matter to a morning-after summary.
  Object.keys(all).sort().slice(0, -14).forEach(key => { delete all[key]; });
  writeJson(READER_UNMATCHED_KEY, all);
}

function showCardSaleAlert(outcomes) {
  const said = describeCardSales(outcomes);
  if (!said.count) return;
  pushAppAlert({
    id: 'stripe-card-sales',
    icon: '💳',
    title: said.title,
    detail: said.detail,
    tone: said.needsYou ? SYNC_TONES.PENDING : '',
    actionLabel: said.needsYou ? 'Review' : '',
    action: said.needsYou ? [['$stop'], ['openStripeWorklistFromAlert']] : '',
  });
}

function openStripeWorklistFromAlert(event) {
  if (event) event.stopPropagation();
  dismissAppAlert('stripe-card-sales');
  switchTab('reconcile');
  if (getReconStripeKey()) screens.reconcileSync();
}

function renderStripeSaleAutoToggle() {
  const cb = document.getElementById('stripe-sale-auto-cb');
  if (cb) cb.checked = stripeSaleAutoEnabled();
  // The short codes a card-reader description can use instead of a title.
  const list = document.getElementById('stripe-sale-codes');
  if (list) {
    const codes = saleCodes(BOOKS);
    const rows = Object.entries(codes)
      .map(([id, code]) => ({ code, title: BOOKS[id]?.title || id }))
      .sort((a, b) => a.title.localeCompare(b.title));
    draw(list, rows.length
      ? rows.map(r => `<li><span class="sale-code">${escapeHtml(r.code)}</span><span>${escapeHtml(r.title)}</span></li>`).join('')
      : '<li class="sale-codes-empty">Add a book to your catalogue to get its code.</li>');
  }
}

/** Recording by itself, on or off. @param {boolean} isOn */
function setStripeSaleAuto(isOn) {
  storageSet(STRIPE_SALE_AUTO_KEY, isOn ? '1' : '0');
  renderStripeSaleAutoToggle();
}

function toggleStripeSaleAuto() {
  const cb = document.getElementById('stripe-sale-auto-cb');
  if (!cb) return;
  storageSet(STRIPE_SALE_AUTO_KEY, cb.checked ? '1' : '0');
  showToast(cb.checked
    ? '✓ Card payments for a book will be recorded as sales automatically'
    : 'Card payments will wait for you in this list');
}

export {
  autoRecordStripeSale,
  deviceNewsActions,
  noteRaisedStripeSale,
  noteReaderPaymentForDay,
  openStripeWorklistFromAlert,
  placedBeforeState,
  readRaisedStripeSales,
  readReaderPaymentsByDay,
  readUnmatchedReaderPayments,
  recordReadyStripeSales,
  renderStripePaidNotifyToggle,
  setPlacedBefore,
  setStripeSaleAuto,
  showCardSaleAlert,
  stripeSaleAutoEnabled,
  toggleStripePaidNotify,
  toggleStripeSaleAuto,
};
