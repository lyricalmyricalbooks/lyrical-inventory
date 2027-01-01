// Settling up with an author: the agreed amount, sharing it, and writing it down.
import { changeBook, sendRow } from '../actions/change-book.js';
import { screens } from '../core/screens.js';
import { isAuthor, isPublisherSession } from '../core/session.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { activeBook, BOOKS, states } from '../core/store.js';
import { bookIsWaiting, syncQueue } from '../core/waiting-changes.js';
import {
  applyArtistSettlement, artistSettlementIssues, artistSettlementStatement, planArtistSettlement, undoArtistSettlement,
} from '../lib/artist-settlement.js';
import { today } from '../lib/calendar-day.js';
import { rowsByKey } from '../lib/merge-state.js';
import { confirmDialog } from '../lib/modal.js';
import { cadEquivalentForSale, fmt, getBookCurrencyCode, normalizeCurrencyCode, roundCents, salePayment } from '../lib/money.js';
import { settleUpHtml, settleUpModel } from '../lib/settle-up-view.js';
import { showToast } from '../lib/toast.js';
import { settlementPayState } from './author-money.js';
import { findArtistPayout } from './dashboard-payout-form.js';
import { settlePayoutRequests } from './dashboard-payout-list.js';

export const artistSettlementPreviews = new Map();
const artistSettlementBusy = new Set();

// The Settle up panel, built fresh on every render so it can never show a
// stale figure: when a sale or payment syncs in, the panel redraws with it.
// Only for an account running both ways (needsSettleUp) — an ordinary payout
// covers the rest. `extra` is what the money card adds: { actions, notice, more }.
export function getSettleUpHtml(bookId, plan, extra = {}) {
  const book = BOOKS[bookId];
  artistSettlementPreviews.set(bookId, plan);
  const author = isAuthor();
  const model = settleUpModel(plan.balance, { author });
  const html = settleUpHtml(model, {
    bookId, cur: book.currency, date: today(),
    payLinkReady: !!settlementPayState(states[bookId], { payable: plan.hasWork && plan.balance.direction === 'to-publisher', balance: plan.balance }).link,
    canRecord: !author && isPublisherSession(),
    hasWork: plan.hasWork, reviewError: !!plan.error,
    pendingSync: syncQueue.filter(q => q.bookId === bookId).length,
    statement: artistSettlementStatement(book, plan.balance, today()),
    transfers: plan.transfers,
    ...extra,
  });
  return html;
}

// Phones get the system share sheet (Messages, Mail, WhatsApp…); everything
// else, or a share sheet that isn't there, falls back to the clipboard.
export async function shareArtistSettlement(bookId) {
  const plan = artistSettlementPreviews.get(bookId);
  const book = BOOKS[bookId];
  if (!plan || !book) return;
  const text = artistSettlementStatement(book, plan.balance, today());
  if (!isAuthor() && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title: `Author settlement — ${book.title}`, text });
      return;
    } catch (e) {
      if (e?.name === 'AbortError') return; // they closed the sheet on purpose
    }
  }
  return copyArtistSettlement(bookId);
}

export function toggleArtistSettlementForm(bookId) {
  if (!isPublisherSession() || isAuthor()) return;
  const form = document.getElementById(`artist-settlement-form-${bookId}`);
  if (!form) return;
  form.hidden = !form.hidden;
  document.getElementById(`artist-settlement-record-button-${bookId}`)?.setAttribute('aria-expanded', String(!form.hidden));
  if (!form.hidden) document.getElementById(`as-date-${bookId}`)?.focus();
  else document.getElementById(`artist-settlement-record-button-${bookId}`)?.focus();
}

export async function copyArtistSettlement(bookId, payoutId = '') {
  const record = payoutId ? findArtistPayout(bookId, payoutId) : null;
  const plan = artistSettlementPreviews.get(bookId);
  const text = record?.settlement?.statement || (plan && artistSettlementStatement(BOOKS[bookId], plan.balance, today()));
  if (!text) return;
  try {
    if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
    await navigator.clipboard.writeText(text);
    showToast('Explanation copied — ready to share with the author');
  } catch (_) {
    const field = document.getElementById(payoutId ? `artist-settlement-receipt-${bookId}-${payoutId}` : `artist-settlement-text-${bookId}`);
    if (field) {
      field.closest('details').open = true;
      field.focus(); field.select();
    }
    showToast('Clipboard access was blocked. Select and copy the explanation shown.', 'warn');
  }
}

/** Write a settle-up down as it was shown. Its record, or null when the figures have moved since. @param {string} bookId @param {any} plan @param {{ date: string, method: string, notes: string }} how */
export async function keepArtistSettlement(bookId, plan, how) {
  const { result: outcome, saved } = changeBook(bookId, 'Author settlement recorded', (s, now) => {
    const done = applyArtistSettlement(now, s, plan, how);
    if (done.ok) settlePayoutRequests(bookId);
    return done;
  });
  if (!outcome.ok) return null;
  await saved;
  syncArtistSettlementSales(bookId, outcome.record);
  if (bookId === activeBook) { screens.renderHist(); screens.updateDash(); screens.renderArtistTransfers(); }
  screens.renderProfitSharingBreakdown(bookId);
  return outcome.record;
}

export async function recordArtistSettlement(bookId) {
  if (!isPublisherSession() || isAuthor() || artistSettlementBusy.has(bookId)) return;
  const plan = artistSettlementPreviews.get(bookId);
  const book = BOOKS[bookId];
  const current = book && states[bookId] && planArtistSettlement(book, states[bookId]);
  if (!plan || !current || plan.signature !== current.signature) { screens.renderProfitSharingBreakdown(bookId); showToast('The balances changed — the figures above are now up to date. Check them, then record again.', 'warn'); return; }
  const value = name => document.getElementById(`as-${name}-${bookId}`)?.value || '';
  const date = value('date'), method = value('method').trim(), notes = value('notes').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { showToast('Choose a payment date.', 'warn'); return; }
  artistSettlementBusy.add(bookId);
  try {
    const direction = plan.balance.direction;
    const cash = fmt(plan.balance.amount, book.currency);
    const message = direction === 'to-publisher' ? `Confirm the author has paid you ${cash}.`
      : direction === 'to-artist' ? `Confirm you have paid the author ${cash}.` : 'Confirm both balances should be offset without a cash payment.';
    if (!(await confirmDialog(`${message}\n\nThis clears the held sales and both outstanding balances in this calculation. The settlement stays in the payment history and can be undone.`, { title: 'Record author settlement', okLabel: 'Record settlement' }))) return;
    if (!(await keepArtistSettlement(bookId, plan, { date, method, notes }))) { screens.renderProfitSharingBreakdown(bookId); showToast('The balances changed — the figures above are now up to date. Check them, then record again.', 'warn'); return; }
    showToast(artistSettlementIssues(states[bookId]).size ? 'Settlement recorded — overlapping settlements need review in payment history'
      : bookIsWaiting(bookId) ? 'Settlement recorded on this device — waiting to synchronize' : 'Settlement recorded — both balances cleared');
  } finally { artistSettlementBusy.delete(bookId); }
}

export async function undoRecordedArtistSettlement(bookId, payoutId, { asked = false } = {}) {
  if (!isPublisherSession() || isAuthor() || artistSettlementBusy.has(bookId)) return;
  const record = findArtistPayout(bookId, payoutId);
  if (!record?.settlement || record.voided) return;
  artistSettlementBusy.add(bookId);
  try {
    if (!asked && !(await confirmDialog('Undo this author settlement?\n\nThis removes its effect from the balances and restores any sales it settled. It changes the records only; it does not return any money.', { title: 'Undo settlement', okLabel: 'Undo settlement', danger: true }))) return;
    const { result: outcome, saved } = changeBook(bookId, 'Author settlement undone', (s) => {
      const done = undoArtistSettlement(s, payoutId);
      if (done.ok) settlePayoutRequests(bookId);
      return done;
    });
    if (!outcome.ok) { showToast('A linked sale changed. Review it before undoing this settlement.', 'warn'); return; }
    await saved;
    syncArtistSettlementSales(bookId, record);
    if (bookId === activeBook) { screens.renderHist(); screens.updateDash(); screens.renderArtistTransfers(); }
    screens.renderProfitSharingBreakdown(bookId);
    showToast('Settlement undone — balances recalculated');
  } finally { artistSettlementBusy.delete(bookId); }
}

export function syncArtistSettlementSales(bookId, record) {
  if (!sheetsUrl) return;
  const state = states[bookId], book = BOOKS[bookId];
  const byKey = rowsByKey('hist', state.hist || []);
  for (const link of record.settlement.heldSales) {
    const h = byKey.get(link.key);
    if (!h || h.consignmentLink) continue;
    const nativeCur = getBookCurrencyCode(book);
    const totalNative = roundCents(h.qty * h.price);
    const marker = h.artistPending ? '[PENDING ARTIST TRANSFER — NET SETTLEMENT UNDONE]' : '[AUTHOR NET SETTLEMENT RECORDED]';
    sendRow(() => ({
      type: 'order', book: book.title, date: h.date, num: h.num, chan: h.chan,
      qty: h.qty, price: h.price, total: totalNative, stockAfter: h.after ?? state.stock,
      notes: `${h.notes || ''} ${marker}`, sheetsId: h.sheetsId || '', currency: nativeCur,
      paymentCurrency: normalizeCurrencyCode(h.payment?.currency || nativeCur, 'CAD'),
      paymentAmount: salePayment(h)?.amount ?? totalNative, paymentRate: h.payment?.rate ?? '',
      convertedTotal: cadEquivalentForSale({ nativeCurrency: nativeCur, totalNative, payment: salePayment(h) }),
    }));
  }
}
