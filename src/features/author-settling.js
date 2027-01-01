// What happens when an author's money arrives: the sales they collected are marked received and counted as revenue, by hand or
// from their Stripe payment, including the two ways an author may keep part or all of a sale.
import { BOOKS, activeBook, states } from '../core/store.js';
import { authorSettlementDue } from './author-links.js';
import { settlePayoutRequests, syncArtistSettlementSales } from './dashboard.js';
import { makeEventId } from '../core/sheet-queue.js';
import { changeBook, sendRow } from '../actions/change-book.js';
import { pushAppAlert } from '../lib/app-alert.js';
import { applyArtistSettlement, planSettlementForPayment, pricedExpensesFromTag } from '../lib/artist-settlement.js';
import { bookCurrencyCode } from '../lib/currency-migration.js';
import { notifyDevice } from '../lib/device-notify.js';
import { heldSaleShare } from '../lib/earnings.js';
import { escapeHtml } from '../lib/html.js';
import { confirmDialog } from '../lib/modal.js';
import {
  cadEquivalentForSale, fmt, getBookCurrencyCode, heldSaleForTransfer, normalizeCurrencyCode, roundCents, transferAmount,
} from '../lib/money.js';
import { today } from '../lib/calendar-day.js';
import { showToast } from '../lib/toast.js';
import { screens } from '../core/screens.js';

// An author paid the settlement link. Records the same settlement the Settle up
// panel would — only when the money is exactly what is due now, in the book's
// currency. If the balances moved after the link was made (a new sale, a
// payout), nothing is guessed: the publisher is asked to record it by hand.
function settleArtistSettlementFromStripe(payment, bookId) {
  const s = states[bookId], book = BOOKS[bookId];
  if (!s || !book) return null;
  // Already recorded from this charge on this or another device.
  if ((s.artistPayouts || []).some(p => p.settlement && p.chargeId === payment.id)) return null;
  const bookCur = normalizeCurrencyCode(getBookCurrencyCode(book), 'CAD');
  if (String(payment.currency || '').toUpperCase() !== bookCur) return { bookId, settled: 0, problem: 'currency' };
  const paid = roundCents(Number(payment.amount) || 0);
  const asked = roundCents(Number(payment.metadata?.settlement_amount) || 0);
  if (asked > 0 && paid + 0.005 < asked) return { bookId, settled: 0, problem: 'short' };
  // Exactly what is due now records as-is. What an older link asked, after new
  // sales raised the earnings owed, still clears the author's side in full and
  // offsets fewer earnings — the rest stays owed to them (see
  // planSettlementForPayment). Anything else is left for a person.
  const due = authorSettlementDue(bookId);
  const plan = due ? planSettlementForPayment(due.plan, paid, { pricedExpenseIds: pricedExpensesFromTag(payment.metadata?.settlement_expenses) }) : null;
  if (!plan) return { bookId, settled: 0, problem: 'changed' };
  const date = /^\d{4}-\d{2}-\d{2}$/.test(payment.date || '') ? payment.date : today();
  const outcome = changeBook(bookId, 'Author settled through Stripe', () => {
    const done = applyArtistSettlement(book, s, plan, { date, method: 'Stripe', notes: `Paid by the author through Stripe (${payment.id})` });
    if (!done.ok) return done;
    done.record.chargeId = payment.id;
    settlePayoutRequests(bookId);
    noteTransferReceipt(s, { amount: paid, count: plan.heldSales.length, chargeId: payment.id });
    return done;
  }).result;
  if (!outcome.ok) return { bookId, settled: 0, problem: 'changed' };
  syncArtistSettlementSales(bookId, outcome.record);
  if (bookId === activeBook) { screens.renderHist(); screens.updateDash(); screens.renderArtistTransfers(); screens.renderProfitSharingBreakdown(bookId); }
  return {
    bookId, settled: Math.max(1, plan.heldSales.length), total: paid, extra: 0, currency: book.currency,
    settlement: true, carried: plan.balance.royaltiesCarried || 0,
  };
}

// A short, synced receipt list so the author's screen can say "your
// publisher received it" once the sales drop off their list.
function noteTransferReceipt(s, receipt) {
  s.transferReceipts = [{ at: Date.now(), ...receipt }, ...(Array.isArray(s.transferReceipts) ? s.transferReceipts : [])].slice(0, 10);
}

// The sale's row in the Google Sheet once its money is settled. The row is the
// sale, so it keeps the sale's date. It used to move to the day the transfer
// arrived — shifting the sale into another month on the sheet until the next
// Sync all data moved it back.
function syncSettledSale(book, s, t, h, outcome) {
  const nativeCur = normalizeCurrencyCode(getBookCurrencyCode(book), 'CAD');
  sendRow(() => ({
    type: 'order', book: book.title, date: (h && h.date) || t.date || today(), num: t.num, chan: t.chan, qty: t.qty, price: t.price, total: t.total, stockAfter: s.stock, notes: `${t.notes || ''} [${outcome}]`,
    sheetsId: t.sheetsId || (h && h.sheetsId) || '',
    currency: nativeCur,
    paymentCurrency: normalizeCurrencyCode(t.payment?.currency || nativeCur, 'CAD'),
    paymentAmount: t.payment?.amount ?? t.total,
    paymentRate: t.payment?.rate ?? '',
    convertedTotal: cadEquivalentForSale({ nativeCurrency: nativeCur, totalNative: t.total, payment: t.payment }),
  }));
}

// The sale stops waiting on the author and its transfer leaves the list; the
// revenue it now counts for is worked out from the history when the change is saved.
function countHeldSale(s, book, t, h, note, outcome) {
  t.total = transferAmount(t);
  if (h) { h.artistPending = false; h.notes = (h.notes ? h.notes + ' · ' : '') + note; }
  s.artistTransfers = s.artistTransfers.filter(x => x.id !== t.id);
  syncSettledSale(book, s, t, h, outcome);
}

function redrawSettled(bookId) {
  if (bookId === activeBook) { screens.renderHist(); screens.updateDash(); screens.renderArtistTransfers(); }
}

export function markArtistTransferReceived(transferId, bookId = activeBook, { chargeId = '', quiet = false } = {}) {
  const s = states[bookId], book = BOOKS[bookId];
  if (!s || !book) return false;
  const t = (s.artistTransfers || []).find(x => x.id === transferId);
  if (!t) return false;
  if (transferAmount(t) == null) {
    if (!quiet) showToast('This sale has no amount saved, so it can’t be settled yet. Check the order and re-enter it.', 'err', 5000);
    return false;
  }
  changeBook(bookId, 'Author transfer received', () =>
    countHeldSale(s, book, t, heldSaleForTransfer(s.hist, t), chargeId ? `Transfer received via Stripe (${chargeId})` : 'Transfer received', 'ARTIST TRANSFER RECEIVED'));
  if (quiet) return true;
  redrawSettled(bookId);
  showToast(`✓ Transfer received — ${fmt(t.total, book.currency)} added to revenue`);
  return true;
}

// Tell the publisher an author's Stripe payment just settled their sales: a
// card that stays until dismissed, plus a device notification when she has
// switched those on (the same "notify me when paid" switch as invoices).
export function notifyAuthorPaid(r, payment) {
  const book = BOOKS[r.bookId];
  const who = book.author || 'An author';
  const title = `${who} paid you ${fmt(r.total, r.currency)}`;
  const detail = (r.settlement
    ? `${book.title}: both sides settled automatically — they kept their share, the earnings you owed came off, and the sales they held are now in your revenue.` +
      (r.carried > 0 ? ` New sales since their link was made earned them ${fmt(r.carried, r.currency)} more — that is still owed to them; record it as a payout when you pay it.` : '')
    : `${book.title}: ${r.settled} ${r.settled === 1 ? 'sale' : 'sales'} marked received automatically and added to revenue.`) +
    (r.extra ? ` They paid ${fmt(r.extra, r.currency)} more than was due — check whether to refund it.` : '');
  pushAppAlert({
    id: `author-paid-${payment.id}`,
    icon: '💸',
    title,
    detail,
    tone: 'green',
    actionLabel: 'Open book',
    action: [['switchBook', r.bookId], ['switchTab', 'dashboard']],
  });
  notifyDevice({
    kind: 'payments',
    title,
    body: detail,
    tag: `lm-author-paid-${payment.id}`,
    open: { to: 'book', book: r.bookId, tab: 'dashboard' },
  });
}

// An author paid through one of the app's own transfer links (single sale or
// "Pay all"). Settles exactly the transfers the link named — never more — and
// only when the money covers them in the book's currency. Returns a short
// report for the sweep, or null when there was nothing (left) to settle.
export function settleArtistTransfersFromStripe(payment) {
  const meta = payment.metadata || {};
  const bookId = meta.transfer_book;
  if (meta.settlement) return settleArtistSettlementFromStripe(payment, bookId);
  const s = states[bookId], book = BOOKS[bookId];
  if (!s || !book) return null;
  const ids = String(meta.transfer_ids || meta.transfer_id || '').split(',').map(x => x.trim()).filter(Boolean);
  const idSet = new Set(ids);
  const open = (s.artistTransfers || []).filter(t => idSet.has(String(t.id)) && transferAmount(t) > 0);
  if (!open.length) return null;
  const due = roundCents(open.reduce((sum, t) => sum + transferAmount(t), 0));
  const bookCur = normalizeCurrencyCode(getBookCurrencyCode(book), 'CAD');
  if (String(payment.currency || '').toUpperCase() !== bookCur) return { bookId, settled: 0, problem: 'currency' };
  if (Number(payment.amount) + 0.005 < due) return { bookId, settled: 0, problem: 'short' };
  const settled = changeBook(bookId, 'Author transfers received through Stripe', () => {
    const count = open.filter(t => markArtistTransferReceived(t.id, bookId, { chargeId: payment.id, quiet: true })).length;
    if (s.transferBundle && s.transferBundle.ids.some(id => ids.includes(String(id)))) delete s.transferBundle;
    if (count) noteTransferReceipt(s, { amount: due, count, chargeId: payment.id });
    return count;
  }).result;
  redrawSettled(bookId);
  // Money for sales that were already settled (e.g. paid twice) is worth a look.
  const extra = roundCents(Number(payment.amount) - due);
  return { bookId, settled, total: due, extra: extra > 0.009 ? extra : 0, currency: book.currency };
}

// A held transfer, its sale and the author's share of it; or null, with the reason on screen, when it can't be settled yet.
function heldTransferToSettle(transferId, bookId) {
  const s = states[bookId], book = BOOKS[bookId];
  const t = s.artistTransfers.find(x => x.id === transferId);
  if (!t) return null;
  if (transferAmount(t) == null) {
    showToast('This sale has no amount saved, so it can’t be settled yet. Check the order and re-enter it.', 'err', 5000);
    return null;
  }
  const total = transferAmount(t);
  const h = heldSaleForTransfer(s.hist, t);
  if (!h) {
    showToast('The sale for this transfer isn’t in the history, so its share can’t be worked out. Check the order first.', 'err', 5000);
    return null;
  }
  return { s, book, t, h, total, share: heldSaleShare(book, s, h, total) };
}

// Settle a held transfer where the artist KEEPS their share and only forwards
// the publisher's cut (the common real-world case). Unlike "mark received" — which
// assumes the artist forwards the full gross — this credits the sale to revenue,
// records the artist's share as already-paid (they kept the cash), and treats the
// publisher cut as already received — nothing is left owing on this sale.
// `asked` (here and below): the owner already said yes, on the assistant's own button.
export async function settleArtistTransferKeepShare(transferId, { bookId = activeBook, asked = false } = {}) {
  const held = heldTransferToSettle(transferId, bookId);
  if (!held) return;
  const { s, book, t, h, total, share } = held;
  const publisherCut = +(total - share).toFixed(2);

  if (!asked && !(await confirmDialog(
    `Settle ${escapeHtml(t.num)} — artist keeps their ${fmt(share, book.currency)} share?\n\n` +
    `The full ${fmt(total, book.currency)} sale is booked to revenue. The artist's ` +
    `${fmt(share, book.currency)} share is recorded as paid (they kept the cash), and your ` +
    `${fmt(publisherCut, book.currency)} cut is recorded as received from them. Nothing is left owing on this sale.`,
    { okLabel: 'Settle' }
  ))) return;

  const { saved } = changeBook(bookId, 'Author kept their share', () => {
    countHeldSale(s, book, t, h, 'Artist kept their share', 'ARTIST KEPT SHARE');
    // Record the artist's share as a payout — they already hold that cash.
    if (!s.artistPayouts) s.artistPayouts = [];
    if (share > 0) {
      s.artistPayouts.push({
        id: makeEventId(),
        date: today(),
        amount: roundCents(share),
        method: 'Kept from direct sale',
        notes: `${t.num} — artist retained their share`,
        cur: bookCurrencyCode(book),
        // Names the sale this was derived from, so editing it warns first.
        sourceNum: t.num
      });
    }
  });
  redrawSettled(bookId);
  await saved;
  showToast(`✓ Settled — artist kept ${fmt(share, book.currency)}; your ${fmt(publisherCut, book.currency)} cut received`);
  return true;
}

// Settle a held transfer where the artist keeps the FULL gross — the publisher
// forgives their cut entirely. The full sale is booked to revenue and the full
// gross is recorded as a payout to the artist (they owe nothing further).
export async function settleArtistTransferKeepAll(transferId, { bookId = activeBook, asked = false } = {}) {
  const held = heldTransferToSettle(transferId, bookId);
  if (!held) return;
  // Only the artist's own share is a payment to them. The forgiven cut is the
  // publisher giving up money, not royalties paid in advance: counted as a
  // payout, it showed the artist as overpaid by that cut and took it back out
  // of their next royalties.
  const { s, book, t, h, total, share } = held;
  const forgivenCut = roundCents(Math.max(0, total - share));

  if (!asked && !(await confirmDialog(
    `Settle ${escapeHtml(t.num)} — artist keeps everything?\n\n` +
    `The full ${fmt(total, book.currency)} sale is booked to revenue. The artist's ` +
    `${fmt(share, book.currency)} share is recorded as paid, and your ${fmt(forgivenCut, book.currency)} ` +
    `cut is forgiven — the artist owes nothing further.`,
    { okLabel: 'Settle — forgive publisher cut' }
  ))) return;

  const { saved } = changeBook(bookId, 'Author kept the whole sale', () => {
    countHeldSale(s, book, t, h, 'Artist kept full amount (publisher cut forgiven)', 'ARTIST KEPT ALL — PUBLISHER CUT FORGIVEN');
    // Record the artist's share as a payout (they hold it), with the forgiven
    // cut alongside so the sale can still be turned back into a full transfer.
    if (!s.artistPayouts) s.artistPayouts = [];
    s.artistPayouts.push({
      id: makeEventId(),
      date: today(),
      amount: roundCents(share),
      forgivenCut,
      method: 'Kept from direct sale (full)',
      notes: `${t.num} — artist retained full gross; publisher cut forgiven`,
      cur: bookCurrencyCode(book),
      // Names the sale this was derived from, so editing it warns first.
      sourceNum: t.num
    });
  });
  redrawSettled(bookId);
  await saved;
  showToast(`✓ Settled — artist keeps full ${fmt(total, book.currency)}; your ${fmt(forgivenCut, book.currency)} cut forgiven`);
  return true;
}
