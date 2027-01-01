// The payments made to an author: saving one, taking one out, and asking for one.
import { changeBook } from '../actions/change-book.js';
import { screens } from '../core/screens.js';
import { makeEventId } from '../core/sheet-queue.js';
import { BOOKS, states } from '../core/store.js';
import { today } from '../lib/calendar-day.js';
import { bookCurrencyCode } from '../lib/currency-migration.js';
import { sumNonCashCredit } from '../lib/earnings.js';
import { confirmDialog } from '../lib/modal.js';
import { buildPaymentMeta, fmt, roundCents } from '../lib/money.js';
import { showToast } from '../lib/toast.js';
import { _editingPayout, findArtistPayout, netPlanForForm, readArtistPayoutForm, resetArtistPayoutForm } from './dashboard-payout-form.js';
import { settlePayoutRequests } from './dashboard-payout-list.js';
import { undoRecordedArtistSettlement } from './dashboard-settle.js';
import { calculateArtistEarnings } from './profit-settings.js';
import { notifyPublisherSubmission } from './sheets-bridge.js';

// Write the form back to the ledger — as a new payout, or over the one being
// edited. `amount` is always stored in the book's own currency (that is what the
// balance and every downstream total are denominated in); when the money moved
// in another currency the cash that actually changed hands is kept alongside it
// in `payment`, exactly as a foreign sale records it.
// A double tap on Save used to record the payout twice: the second tap read the
// still-filled form while the first was awaiting its save.
const artistPayoutSaving = new Set();

export async function saveArtistPayout(bookId) {
  if (artistPayoutSaving.has(bookId)) return;
  artistPayoutSaving.add(bookId);
  try { return await saveArtistPayoutNow(bookId); }
  finally { artistPayoutSaving.delete(bookId); }
}

/** A payout as it is kept. @param {any} book @param {{ date: string, method: string, notes: string, nativeAmount: number, code: string, amount: number, rate: number, fx: boolean, plan?: any }} given */
function payoutFields(book, { date, method, notes, nativeAmount, code, amount, rate, fx, plan }) {
  return {
    date: date || today(),
    // Rounded before it is stored: the preview and every total downstream work
    // in whole cents, so a raw 33.333 here would make the ledger disagree with
    // the figure the publisher was shown when they saved it.
    amount: roundCents(nativeAmount),
    method: (method || '').trim(),
    notes: (notes || '').trim(),
    cur: bookCurrencyCode(book),
    payment: buildPaymentMeta({ book, qty: 1, unitPrice: roundCents(nativeAmount), fxEnabled: fx, fxCur: code, fxAmt: amount, fxRate: rate }),
    // Debts cleared by this payment. Stored on the payout (not on the debt) so
    // deleting the payout reopens them automatically.
    ...(plan ? { offsets: plan.applied } : {}),
  };
}

/** Write down a payment to the artist, in the book's own money. Its id. @param {string} bookId @param {{ date: string, method: string, notes: string, amount: number }} given */
export async function keepArtistPayout(bookId, { date, method, notes, amount }) {
  const book = BOOKS[bookId], id = makeEventId(), code = bookCurrencyCode(book);
  await changeBook(bookId, 'Payout recorded', (s) => {
    (s.artistPayouts ||= []).push({ id, ...payoutFields(book, { date, method, notes, nativeAmount: amount, code, amount, rate: 1, fx: false }) });
    settlePayoutRequests(bookId);
  }).saved;
  screens.renderProfitSharingBreakdown(bookId);
  return id;
}
/** Take a payout's record away. @param {string} bookId @param {any} payoutId */
export async function dropArtistPayout(bookId, payoutId) {
  await changeBook(bookId, 'Payout deleted', (s) => {
    s.artistPayouts = (s.artistPayouts || []).filter((/** @type {any} */ p) => String(p.id) !== String(payoutId));
    // Removing a payout can put a request back into the red, so re-evaluate
    // before the write rather than leaving a settled flag that no longer holds.
    settlePayoutRequests(bookId);
  }).saved;
}

async function saveArtistPayoutNow(bookId) {
  const book = BOOKS[bookId];
  const s = states[bookId];
  if (!book || !s) return;

  const dateEl = document.getElementById(`ap-date-${bookId}`);
  const methodEl = document.getElementById(`ap-method-${bookId}`);
  const notesEl = document.getElementById(`ap-notes-${bookId}`);
  // The panel can re-render between the click and this handler; bail rather
  // than throwing on a field that is no longer in the document.
  if (!dateEl || !methodEl || !notesEl) return;

  const editingNow = _editingPayout && _editingPayout.bookId === bookId;
  const plan = editingNow ? null : netPlanForForm(bookId, calculateArtistEarnings(bookId) || { owedToArtist: 0 });
  const form = readArtistPayoutForm(bookId);
  // A fully-netted payment sends no cash at all: an empty amount is then valid
  // and records a zero-cash payout that carries only the offsets.
  const amountBox = document.getElementById(`ap-amount-${bookId}`);
  const cashFree = !!plan && !(amountBox && amountBox.value.trim() !== '');
  const { code, isFx, rate } = form;
  const amount = cashFree ? 0 : form.amount;
  const nativeAmount = cashFree ? 0 : form.nativeAmount;
  if (!cashFree) {
    if (!Number.isFinite(amount) || amount <= 0) { showToast('⚠ Enter a valid amount', 'warn'); return; }
    if (isFx && !(rate > 0)) { showToast('⚠ Enter a conversion rate', 'warn'); return; }
    if (!Number.isFinite(nativeAmount) || nativeAmount <= 0) { showToast('⚠ Enter a valid amount', 'warn'); return; }
  }

  const fields = payoutFields(book, { date: dateEl.value, method: methodEl.value, notes: notesEl.value, nativeAmount, code, amount, rate, fx: isFx && !cashFree, plan });

  const editingId = _editingPayout && _editingPayout.bookId === bookId ? _editingPayout.id : null;
  const existing = editingId ? findArtistPayout(bookId, editingId) : null;
  if (editingId && !existing) {
    // The row went away under us (deleted here, or a sync landed) — don't
    // silently resurrect it as a new payout.
    showToast('⚠ That payout no longer exists', 'err');
    resetArtistPayoutForm(bookId);
    screens.renderProfitSharingBreakdown(bookId);
    return;
  }

  if (existing?.settlement) { showToast('Undo the combined settlement before recording a correction.', 'warn'); return; }
  await changeBook(bookId, existing ? 'Payout corrected' : 'Payout recorded', () => {
    if (existing) Object.assign(existing, fields, { editedAt: new Date().toISOString() });
    else (s.artistPayouts ||= []).push({ id: makeEventId(), ...fields });
    settlePayoutRequests(bookId);
  }).saved;
  showToast(plan
    ? `✓ Recorded ${fmt(fields.amount, book.currency)} payout, netting ${fmt(plan.offset, book.currency)} owed to you`
    : `✓ ${existing ? 'Updated' : 'Recorded'} payout of ${fmt(fields.amount, book.currency)}`);
  resetArtistPayoutForm(bookId);
  const formEl = document.getElementById(`artist-payout-form-${bookId}`);
  if (formEl) formEl.hidden = true;
  screens.renderProfitSharingBreakdown(bookId);
}

// Artist asks the publisher for the profit they're owed. The request is stored
// on the book's state (so it survives a reload and shows on the publisher's own
// breakdown) and emailed through the same notifyPublisher path every other
// author submission uses. The state write happens first so an offline artist
// still has the request queued locally rather than losing it outright.
export async function requestArtistPayout(bookId) {
  const book = BOOKS[bookId];
  const stats = calculateArtistEarnings(bookId);
  if (!book || !stats) return;
  const cur = book.currency;
  const owed = stats.owedToArtist;
  if (!(owed > 0.01)) { showToast('⚠ Nothing is currently available to request', 'warn'); return; }

  const s = states[bookId];
  if (!s) return;
  const btn = document.getElementById(`request-payout-btn-${bookId}`);
  const oldText = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }

  const req = {
    id: makeEventId(),
    requestedAt: new Date().toISOString(),
    amount: roundCents(owed),
    currency: cur,
    // The lifetime paid-to-artist total as it stands right now. Everything paid
    // beyond this counts toward covering this request, which is what lets the
    // request close itself without depending on payout dates.
    paidAtRequest: roundCents((stats.totalPaidToArtist || 0) + (stats.totalOffset || 0)),
    // The part of that which only stands in for cash the artist already held
    // (see payoutRequestCovered), so later such credits can be told apart.
    keptAtRequest: sumNonCashCredit(stats.payouts),
  };
  try {
    await changeBook(bookId, 'Payout asked for', () => { (s.payoutRequests ||= []).push(req); }).saved;
    await notifyPublisherSubmission(
      'Payout Request',
      { ...req, bookTitle: book.title, lifetimeEarned: stats.totalArtistEarned, alreadyPaid: stats.totalPaidToArtist },
      `The artist requested a payout of ${fmt(owed, cur)} — their unpaid share of profit to date.`
    );
    showToast(`✓ Requested a payout of ${fmt(owed, cur)}`);
  } catch (e) {
    console.error('payout request failed', e);
    showToast('⚠ Could not send the payout request', 'err');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = oldText; }
    screens.renderProfitSharingBreakdown(bookId);
  }
}

export async function deleteArtistPayout(bookId, payoutId) {
  if (findArtistPayout(bookId, payoutId)?.settlement) return undoRecordedArtistSettlement(bookId, payoutId);
  if (!(await confirmDialog('Delete this payout record?', { danger: true, okLabel: 'Delete' }))) return;
  const s = states[bookId];
  if (!s || !s.artistPayouts) return;
  // String-compared because ids are now minted by makeEventId, while rows
  // written before that carry the numeric Date.now() ids.
  const gone = s.artistPayouts.find(p => String(p.id) === String(payoutId));
  const reopened = !!(gone && Array.isArray(gone.offsets) && gone.offsets.length);
  // Awaited so the toast and the repaint follow a confirmed write, matching
  // every other change in this panel.
  await dropArtistPayout(bookId, payoutId);
  if (_editingPayout && _editingPayout.bookId === bookId && String(_editingPayout.id) === String(payoutId)) {
    resetArtistPayoutForm(bookId);
  }
  showToast(reopened ? '✓ Payout deleted — the debt it netted is owed again' : '✓ Payout deleted');
  screens.renderProfitSharingBreakdown(bookId);
}
