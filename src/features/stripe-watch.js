// The background Stripe check, every five minutes while the app is open: it
// settles invoices that were paid, hands card payments to stripe-auto-sales.js,
// refunds and disputes to stripe-reversals.js, and sums up the last market day.
import { BOOKS, states } from '../core/store.js';
import { ensureSettlementLink } from './author-links.js';
import { notifyAuthorPaid, settleArtistTransfersFromStripe } from './author-settling.js';
import {
  autoRecordStripeSale, noteRaisedStripeSale, noteReaderPaymentForDay, readRaisedStripeSales, readReaderPaymentsByDay,
  readUnmatchedReaderPayments, showCardSaleAlert,
} from './stripe-auto-sales.js';
import { _reconFillSaleFees, _reconRecordedChargeIds, classifyStripePayment, fetchStripePaymentsForReconcile } from './stripe-payments.js';
import {
  fetchStripeDisputesSince, fetchStripeRefundsSince, raiseDisputedStripeSales, raiseRefundedStripeSales,
} from './stripe-reversals.js';
import { pushAppAlert } from '../lib/app-alert.js';
import { notifyDevice } from '../lib/device-notify.js';
import { integrationBackoffMs, noteIntegrationFailure, noteIntegrationSuccess } from '../lib/integration-watch.js';
import {
  buildPartPaymentNote, describeInvoicePaymentReversal, describeInvoicePaymentSweep, invoicePaymentRef, judgeInvoicePayment,
  minorToMajor, partPaymentAlreadyNoted, verdictNeedsAttention, verdictSettles,
} from '../lib/invoice-payments.js';
import { checkMarketCards, describeMarketCards } from '../lib/market-card-check.js';
import { describeMarketDay, latestMarketDay, summariseMarketDay } from '../lib/market-day.js';
import { fmt, getSym } from '../lib/money.js';
import { storageGet, storageRead, storageSet } from '../data/device.js';
import { stripeOrderNumber } from '../lib/stripe-sale-defaults.js';
import { SYNC_TONES } from '../lib/sync-status.js';
import { browserWatchState, dueForCheck, effectiveInterval, startWatch } from '../lib/watch-schedule.js';
import { today } from '../lib/calendar-day.js';
import { switchBook, switchTab } from '../core/navigation.js';
import { isAuthor } from '../core/session.js';
import { changeBook } from '../actions/change-book.js';
import { showToast } from '../lib/toast.js';
import { getReconMemory, getReconStripeKey, saveReconMemory } from '../core/stripe-memory.js';
import { invoiceHome } from '../core/invoice-records.js';
import { applyInvoicePaid } from '../actions/invoice-paid.js';
import { screens } from '../core/screens.js';

// ─── Consignment invoices that settle themselves ──────────────────────────
//
// The Payments page is the manual worklist: the publisher opens the tab, the app
// fetches charges, matches the ones naming an INV-… number, and reconcileOpenInvoice
// walks her to the invoice so she can click "Mark paid". Every piece of that
// works. What it never did was act — so an invoice a store paid on Monday sat
// reading "sent" (and "overdue" by Friday), its linked sales stayed pending, and
// the store's balance still claimed money it had already handed over.
//
// This closes that gap and nothing wider. Only charges that name an invoice are
// considered; the other kinds the worklist handles write new sales rather than
// settling a record that already exists, which is a different risk and stays
// manual. A charge settles an invoice only when it names it AND the figures
// agree to the cent in the same currency AND the money has not been pulled back
// — lib/invoice-payments.js holds that judgement and this only carries it out.

const STRIPE_INVOICE_WATCH_INTERVAL_MS = 5 * 60 * 1000;
const STRIPE_INVOICE_COLD_START_DAYS = 30;
const STRIPE_INVOICE_LAST_KEY = 'lm-stripe-invoice-sweep-last';

let _stripeInvoiceWatchStarted = false;
let _stripeInvoiceSweeping = false;

/**
 * Put the same news the in-app card shows onto the device itself.
 *
 * Best-effort and silent on failure: a browser that blocks or does not support
 * `Notification` must not interrupt the sweep that pays for itself in the
 * ledger regardless of whether anyone is watching.
 */
function notifyDeviceInvoicePayment(said, firstInvoiceId) {
  if (!said) return;
  notifyDevice({
    kind: 'payments',
    title: said.title,
    body: said.detail,
    tag: 'lm-stripe-invoice-payments',
    open: firstInvoiceId ? { to: 'invoice', id: firstInvoiceId } : { to: 'tab', tab: 'consignment' },
  });
}

function readStripeInvoiceStamp() {
  return Number(storageRead(STRIPE_INVOICE_LAST_KEY)) || 0;
}

function writeStripeInvoiceStamp(at) {
  storageSet(STRIPE_INVOICE_LAST_KEY, String(at));
}

/**
 * The window to ask Stripe about, with a day of overlap.
 *
 * A charge can land between one sweep starting and finishing, and a duplicate
 * costs nothing — the charge id is stamped on the invoice, so the second sighting
 * is recognised and ignored — whereas a payment missed in the gap is silent.
 */
function stripeInvoiceSweepSince() {
  const last = readStripeInvoiceStamp();
  return last
    ? last - 86400000
    : Date.now() - STRIPE_INVOICE_COLD_START_DAYS * 86400000;
}

/**
 * Find the invoice that says this Stripe charge settled it.
 *
 * Needed because classifyStripePayment answers `recorded` for any charge this
 * device has already handled, and answers it *before* it looks for an invoice
 * number — so a charge the sweep settled last week comes back classified as
 * handled, not as an invoice payment. That is right for the settle path (it is
 * how the same charge stops being settled twice) and wrong for a refund, which
 * would otherwise be skipped before anyone checked whether the money left.
 * The stamp on the invoice is the durable record, so it is what gets searched.
 */
function _findInvoiceByCharge(chargeId) {
  const id = String(chargeId || '').trim();
  if (!id) return null;
  for (const bookId of Object.keys(states)) {
    const inv = (states[bookId].invoices || []).find(i => i && i.stripeChargeId === id);
    if (inv) return { bookId, inv };
  }
  return null;
}

// Marks a card part payment on an unpaid invoice as refunded (once), so it
// stops counting towards what the store has paid.
function markRefundedPartPayment(chargeId) {
  const id = String(chargeId || '').trim();
  if (!id) return;
  for (const bookId of Object.keys(states)) {
    const parts = (states[bookId].invoices || []).flatMap(inv => (Array.isArray(inv?.stripePartPayments) ? inv.stripePartPayments : []))
      .filter(p => p && String(p.chargeId || '').trim() === id && !p.refunded);
    if (parts.length) changeBook(bookId, 'Part payment refunded', () => { parts.forEach(p => { p.refunded = true; }); });
  }
}

/** Announce a payment that was pulled back after its invoice was settled. */
function showInvoiceReversalAlert(payment, inv) {
  const said = describeInvoicePaymentReversal({
    invoiceNum: inv?.num || '', storeName: inv?.storeName || '',
  });
  pushAppAlert({
    // Keyed per charge, so it cannot be overwritten by a later ordinary sweep
    // and reads as the different kind of news it is.
    id: invoicePaymentRef(payment.id) || 'stripe-invoice-reversal',
    icon: '↩️',
    title: said.title,
    detail: said.detail,
    tone: SYNC_TONES.FAILED,
    actionLabel: 'Open invoice',
    action: ['openInvoiceFromAlert', String(inv?.id || '')],
  });
}

/**
 * The card for invoices that marked themselves paid.
 *
 * `totals` maps a currency code to the settled sum in minor units. A figure is
 * only shown when every invoice settled shares one currency — adding euros to
 * dollars to reach a single headline number would be inventing a rate.
 */
function showInvoicePaymentAlert({ settled, attention, first, totals }) {
  const codes = [...(totals?.keys() || [])];
  const amountLabel = codes.length === 1
    ? fmt(minorToMajor(totals.get(codes[0]), codes[0]), getSym(codes[0]))
    : '';
  const said = describeInvoicePaymentSweep({ settled, attention, amountLabel });
  if (!said) return;
  pushAppAlert({
    id: 'stripe-invoice-payments',
    icon: '💰',
    title: said.title,
    detail: said.detail,
    tone: settled ? '' : SYNC_TONES.PENDING,
    actionLabel: first ? 'Review' : '',
    action: first ? ['openInvoiceFromAlert', String(first)] : '',
  });
  notifyDeviceInvoicePayment(said, first);
}

/** Take the publisher to an invoice from a notification, wherever she is. */
function openInvoiceFromAlert(invoiceId) {
  if (!invoiceId) return;
  const found = invoiceHome(invoiceId);
  if (!found?.inv) { showToast('That invoice is no longer here', 'warn'); return; }
  if (found.bookId) switchBook(found.bookId);
  switchTab('consignment');
  setTimeout(() => { try { screens.viewInvoice(invoiceId); } catch (_) { } }, 60);
}

/**
 * Ask Stripe whether any open invoice has been paid, and settle the ones that have.
 *
 * Returns a count of what happened, so the caller can say it once rather than
 * per invoice.
 */
async function sweepStripeInvoicePayments({ force = false } = {}) {
  // Publisher only. An author cannot read the Stripe key (the tax settings doc
  // is publisher-only in the security rules) and must never trigger a global
  // financial mutation, so for them this would fail on every poll and raise a
  // health warning about a service they have no way to use.
  if (!window.IS_PUBLISHER || isAuthor()) return null;

  const configured = !!getReconStripeKey();
  const { online, visible } = browserWatchState();
  const due = force
    ? configured && online && !_stripeInvoiceSweeping
    : dueForCheck({
      lastCheckedAt: readStripeInvoiceStamp(),
      now: Date.now(),
      intervalMs: effectiveInterval(
        STRIPE_INVOICE_WATCH_INTERVAL_MS,
        integrationBackoffMs('stripe', STRIPE_INVOICE_WATCH_INTERVAL_MS),
      ),
      online, configured, visible, busy: _stripeInvoiceSweeping,
    });
  if (!due) return null;

  _stripeInvoiceSweeping = true;
  try {
    // A few pages behind a date filter: in the steady state this returns one tiny page.
    const payments = await fetchStripePaymentsForReconcile(10, { since: stripeInvoiceSweepSince() });
    await _reconFillSaleFees(payments);

    let settled = 0;
    let attention = 0;
    let first = '';
    const touchedBooks = new Set();
    const totals = new Map();
    const recorded = [];
    const cardSales = [];
    const refundSignals = [];
    const disputeSignals = [];

    for (const payment of payments) {
      // Money that came back is checked first, and without asking the
      // classifier — it reports a charge this device already handled as
      // `recorded` before it ever looks for an invoice number, so a refund of a
      // charge the sweep settled would be skipped here and never mentioned.
      if (payment.refunded || payment.disputed) {
        if (payment.disputed) disputeSignals.push({ id: '', chargeId: payment.id });
        if (payment.refunded) {
          refundSignals.push({
            chargeId: payment.id,
            amount: payment.amountRefunded,
            chargeRefundedTotal: payment.amountRefunded,
            fullyRefunded: payment.fullyRefunded,
          });
        }
        // A refunded part payment no longer counts towards its invoice, so
        // the store's next payment is judged against the real balance.
        if (payment.refunded) markRefundedPartPayment(payment.id);
        const cited = _findInvoiceByCharge(payment.id);
        // Only news if this is the charge an invoice says settled it. A refunded
        // charge that never settled anything is not this feature's business.
        if (cited?.inv) showInvoiceReversalAlert(payment, cited.inv);
        continue;
      }

      // Otherwise the existing classifier owns the matching: the INV-… number in
      // the intent description, the invoice_num metadata, and its own memory of
      // charges already handled on this device.
      if (payment.cardPresent) noteReaderPaymentForDay(payment);
      const c = classifyStripePayment(payment);

      // A payment for one book — its QR code, its payment link — becomes a sale
      // on its own. The rules for when it may are in lib/stripe-sale-autorecord.js.
      if (await recordOwnKind({ touchedBooks, recorded, cardSales, payment, c })) continue;

      if (c.kind !== 'invoice' || !c.inv || !c.bookId) continue;

      const inv = c.inv;
      const judged = judgeInvoicePayment({ payment, invoice: inv });

      if (verdictNeedsAttention(judged.verdict)) {
        // Deliberately NOT settled: a store that paid short still owes the
        // difference, and an invoice marked paid is the app saying it does not.
        // But the money did arrive, so it is written onto the invoice — both
        // because the publisher asked for it to be recorded, and because
        // without a record the next poll would rediscover it and re-raise a card
        // she had just dismissed, every five minutes, forever.
        if (partPaymentAlreadyNoted(inv, payment.id)) continue;
        changeBook(c.bookId, 'Part payment noted on an invoice', () => {
          if (!Array.isArray(inv.stripePartPayments)) inv.stripePartPayments = [];
          inv.stripePartPayments.push(buildPartPaymentNote({ payment, judged }));
        });
        touchedBooks.add(c.bookId);
        attention++;
        if (!first) first = inv.id;
        continue;
      }

      if (!verdictSettles(judged.verdict)) continue;

      const s = states[c.bookId];
      if (!s) continue;
      applyInvoicePaid(inv, c.bookId, s, {
        method: 'Stripe Checkout',
        chargeId: payment.id,
        paidAt: payment.created || Date.now(),
      });
      touchedBooks.add(c.bookId);
      settled++;
      if (!first) first = inv.id;
      totals.set(judged.currency, (totals.get(judged.currency) || 0) + judged.paidMinor);
      recorded.push({ chargeId: payment.id, bookId: c.bookId, num: inv.num });
    }

    // Remembered the way the manual worklist remembers, so a charge the app
    // settled does not sit in her review list looking unhandled. Written once
    // for the sweep rather than per invoice: it is one whole blob in browser
    // storage, and re-reading and re-writing it inside the loop earns nothing.
    await afterSweep({ payments, settled, attention, first, totals, recorded, cardSales, refundSignals, disputeSignals });
    return { settled, attention, books: touchedBooks.size };
  } catch (error) {
    console.warn('Stripe invoice payment sweep failed', error);
    noteIntegrationFailure('stripe', error, { online, configured });
    return null;
  } finally {
    _stripeInvoiceSweeping = false;
  }
}

/** A payment that is for one book, or to an author, is recorded on its own. True when it was. */
async function recordOwnKind({ touchedBooks, recorded, cardSales, payment, c }) {
  if (c.kind === 'artist_transfer') {
    const r = settleArtistTransfersFromStripe(payment);
    if (r && r.settled) {
      touchedBooks.add(r.bookId);
      notifyAuthorPaid(r, payment);
    } else if (r && r.problem && !readRaisedStripeSales().includes(payment.id)) {
      // Raised once per charge — the sweep sees the same charge every 5 minutes.
      noteRaisedStripeSale(payment.id);
      const book = BOOKS[r.bookId];
      pushAppAlert({
        id: `author-paid-problem-${payment.id}`,
        icon: '⚠️',
        title: `${book.author || 'An author'} sent a payment that doesn't match`,
        detail: r.problem === 'changed'
          ? `${book.title}: they paid ${fmt(Number(payment.amount) || 0, book.currency)} for settle-up, but the account no longer matches it — it may already have been settled by hand, or they now owe more after another sale they collected — so nothing was recorded. Check it in Stripe: refund it if it was paid twice, or settle the difference with them before recording it by hand.`
          : `${book.title}: it came in ${r.problem === 'short' ? 'for less than' : 'in a different currency from'} what they owed, so nothing was marked received. Check it in Stripe and settle it by hand.`,
        actionLabel: 'Open book',
        action: [['switchBook', r.bookId], ['switchTab', 'dashboard']],
      });
    }
    return true;
  }

  if (c.kind === 'direct') {
    const outcome = await autoRecordStripeSale(payment, c);
    if (outcome) {
      cardSales.push(outcome);
      if (outcome.action === 'record') {
        touchedBooks.add(outcome.bookId);
        recorded.push({ chargeId: payment.id, bookId: outcome.bookId, num: stripeOrderNumber(payment) });
      }
    }
    return true;
  }
  return false;
}

/** Saves what was found, looks for refunds of older charges, and says what was recorded. */
async function afterSweep({ payments, settled, attention, first, totals, recorded, cardSales, refundSignals, disputeSignals }) {
  if (recorded.length) {
    const mem = getReconMemory();
    const at = Date.now();
    recorded.forEach(r => { mem.recorded[r.chargeId] = { bookId: r.bookId, num: r.num, at }; });
    saveReconMemory(mem);
  }

  // Only move the checkpoint when the whole window was read; otherwise the
  // charges that were cut off would fall out of the next window unseen.
  if (!payments.truncated) writeStripeInvoiceStamp(Date.now());
  noteIntegrationSuccess('stripe');
  showMarketDaySummaryIfDue();

  // Refunds of older charges, which the payment list above cannot see: it
  // is filtered by when a charge was made, and a refund can come weeks later.
  try {
    // Listed before the charge flags, as disputes are, so a refund seen in
    // both is noted under its own id and not counted twice later.
    refundSignals.unshift(...await fetchStripeRefundsSince(stripeInvoiceSweepSince()));
  } catch (error) {
    // A restricted key without refund access still gets the recent ones above.
    console.warn('Stripe refund check skipped', error);
  }
  raiseRefundedStripeSales(refundSignals);

  // Disputes come weeks after the sale, like refunds, so they are asked for
  // by when they were opened. Listed before the charge flags so a dispute
  // seen in both is raised with its id and reply deadline.
  try {
    disputeSignals.unshift(...await fetchStripeDisputesSince(stripeInvoiceSweepSince()));
  } catch (error) {
    // A restricted key without dispute access still gets the flags above.
    console.warn('Stripe dispute check skipped', error);
  }
  raiseDisputedStripeSales(disputeSignals);

  // A sale recorded in the background (a card payment above, another
  // device) changes what an author owes on a book nobody has open. Re-make
  // any settle-up pay link whose amount went stale, so the author's Pay
  // button doesn't wait for the publisher to open that book.
  for (const id of Object.keys(states)) {
    if (BOOKS[id]?.profitTiers?.length) ensureSettlementLink(id);
  }

  if (cardSales.length) {
    screens.renderHist();
    screens.updateDash();
    if (typeof window.renderAllOverview === 'function') window.renderAllOverview();
    showCardSaleAlert(cardSales);
  }

  if (settled || attention) {
    // Repainted once for the whole sweep, not once per invoice.
    screens.renderInvoices();
    screens.renderStores();
    screens.renderLedger();
    screens.renderHist();
    screens.updateDash();
    showInvoicePaymentAlert({ settled, attention, first, totals });
  }
}

// ── The morning after a market day ─────────────────────────────────────────

const MARKET_DAY_SHOWN_KEY = 'lm-market-day-shown';

function showMarketDaySummaryIfDue() {
  if (!window.IS_PUBLISHER || isAuthor()) return;
  const rows = [];
  Object.entries(states).forEach(([bookId, st]) => (st?.hist || []).forEach(entry => rows.push({ bookId, entry })));
  let shownFor = '';
  shownFor = storageGet(MARKET_DAY_SHOWN_KEY);
  const day = latestMarketDay(rows, { today: today(), shownFor });
  if (!day) return;
  // Scanning every book's history for recorded charges is the costly part, so
  // build that set at most once here instead of once per unmatched payment.
  let recordedIds = null;
  const recordedCharges = () => (recordedIds ||= _reconRecordedChargeIds());
  const unmatched = (readUnmatchedReaderPayments()[day] || [])
    .filter(id => !recordedCharges().has(id)).length;
  const summary = summariseMarketDay(rows, day, {
    books: BOOKS,
    stockOf: (bookId) => (states[bookId] ? Number(states[bookId].stock) : null),
    unmatched,
  });
  const said = describeMarketDay(summary);
  storageSet(MARKET_DAY_SHOWN_KEY, day);
  if (!said.count) return;
  // Register and reader side by side. Only when Stripe is connected: without
  // it every card sale would look like one with no payment behind it.
  let cardNote = '';
  if (getReconStripeKey()) {
    const recorded = recordedCharges();
    const reader = (readReaderPaymentsByDay()[day] || []).map(p => ({ ...p, recorded: recorded.has(p.id) }));
    cardNote = describeMarketCards(checkMarketCards(rows, day, reader));
  }
  pushAppAlert({
    id: 'market-day',
    icon: '🧾',
    title: said.title,
    detail: cardNote ? `${said.detail} ${cardNote}` : said.detail,
    tone: (said.needsYou || cardNote) ? SYNC_TONES.PENDING : '',
    actionLabel: said.needsYou ? 'Match them' : '',
    action: said.needsYou ? [['$stop'], ['openStripeWorklistFromAlert']] : '',
  });
}

function startStripeInvoiceWatch() {
  if (_stripeInvoiceWatchStarted || typeof window === 'undefined') return;
  _stripeInvoiceWatchStarted = true;
  startWatch(() => { sweepStripeInvoicePayments(); }, { intervalMs: STRIPE_INVOICE_WATCH_INTERVAL_MS });
}

export {
  openInvoiceFromAlert,
  showMarketDaySummaryIfDue,
  startStripeInvoiceWatch,
  sweepStripeInvoicePayments,
};
