// What an author sends in for approval, a sale or an expense: approve it into the book, or turn it down.
import { changeBook } from '../actions/change-book.js';
import { renderCurrent, switchTab, updateAllOverview } from '../core/navigation.js';
import { activeBook, getState, states, withActiveBook } from '../core/store.js';
import { mintArtistTransferBundleLink, mintArtistTransferPayLink } from './author-links.js';
import { recordOrder, recordOrderPendingTransfer } from '../actions/sales-ledger.js';
import { exposeToPage } from '../lib/actions.js';
import { $ } from '../lib/dom.js';
import { applyReceiptAddition, isReceiptAddition, receiptAdditionApplied } from '../lib/expense-receipts.js';
import { confirmDialog } from '../lib/modal.js';
import { isDirectToArtistSale } from '../lib/money.js';
import { showToast } from '../lib/toast.js';
import { screens } from '../core/screens.js';
import { cloud } from '../data/cloud.js';

// Guard against double-taps: a second click on Approve/Reject while the first
// is still awaiting the Firestore delete would record the same sale/expense
// twice (inventory off, revenue double-counted). Keys are `${type}:${subKey}`.
const _submissionsInFlight = new Set();

// Submissions already written to the ledger whose queue entry could not be removed;
// refuse to approve them a second time this session.
const _approvedSubmissionKeys = new Set();

// The ledger row an approved submission became carries its queue key, so
// "already approved" survives a reload even when clearing the queue entry failed.
const submissionRef = (type, subKey) => `${type}:${subKey}`;

export function isSubmissionApproved(s, type, subKey) {
  const ref = submissionRef(type, subKey);
  const rows = type === 'expenses' ? (s.expenses || []) : (s.hist || []);
  return rows.some(r => r && r.fromSubmission === ref) || (type === 'expenses' && receiptAdditionApplied(rows, ref));
}

// `asked`: agreed on the assistant's own button. The book may not be the one on
// screen, and the screen stays where it is.
async function approveSubmission(type, subKey, { bookId = activeBook, asked = false } = {}) {
  const queue = window.authorSubmissions[bookId]?.[type] || {};
  if (!queue[subKey]) return;
  const flightKey = `${bookId}:${type}:${subKey}`;
  if (_submissionsInFlight.has(flightKey)) return;
  const repaint = () => (asked ? renderCurrent() : screens.updateDash());
  // Normally the ledger row itself proves a prior approval (handled below, which also
  // retries clearing the queue entry); this is only the fallback for a row we can't see.
  if (_approvedSubmissionKeys.has(flightKey) && !isSubmissionApproved(states[bookId] || getState(), type, subKey)) { showToast('⚠ Already added to the ledger - it just could not be cleared from the queue. Reload and reject it.', 'warn'); return; }
  _submissionsInFlight.add(flightKey);
  try {
    const raw = JSON.parse(queue[subKey].data);
    const s = states[bookId] || getState();

    if (isSubmissionApproved(s, type, subKey)) {
      // Recorded on an earlier approval whose queue entry could not be removed.
      // Never record it again; just try to clear the leftover entry.
      _approvedSubmissionKeys.add(flightKey);
      const cleared = await cloud.deleteSubmission(bookId, type, subKey) !== false;
      showToast(cleared
        ? '\u2713 Already in the ledger - removed the leftover from the pending list'
        : '\u26a0 Already in the ledger, but it could not be cleared from the pending list. Do not approve it again.', cleared ? 'ok' : 'warn');
      repaint();
      return;
    }

    if (type === 'expenses' && isReceiptAddition(raw)) {
      // An artist's forgotten receipt: it joins the expense it names rather
      // than becoming an expense of its own.
      const done = changeBook(bookId, 'Receipts added to an expense', (now) => applyReceiptAddition(now.expenses, raw, submissionRef(type, subKey))).result;
      if (!done.ok) {
        showToast(done.reason === 'missing'
          ? '⚠ The expense these receipts belong to is no longer in the ledger. Reject the request instead.'
          : '⚠ This request has no receipts in it. Reject it instead.', 'warn', 6000);
        return;
      }
      if (await cloud.deleteSubmission(bookId, type, subKey) === false) {
        _approvedSubmissionKeys.add(flightKey);
        showToast('⚠ Receipts added, but the request could not be cleared from the pending list. Do not approve it again.', 'warn');
      } else showToast(`✓ ${done.added} receipt${done.added === 1 ? '' : 's'} added to "${done.expense.desc}"`);
      repaint();
      if (!asked) screens.renderExpenses();
    } else if (type === 'expenses') {
      raw.fromSubmission = submissionRef(type, subKey);
      changeBook(bookId, 'Author expense approved', (now) => { (now.expenses ||= []).unshift(raw); });
      if (await cloud.deleteSubmission(bookId, type, subKey) === false) {
        _approvedSubmissionKeys.add(flightKey);
        showToast('⚠ Expense added, but it could not be cleared from the pending list. Do not approve it again.', 'warn');
      } else showToast('✓ Expense approved and added to ledger');
      repaint();
      if (asked) return;
      switchTab('dashboard');
      setTimeout(() => {
        const expBanner = $('d-expenses-sect');
        if (expBanner) expBanner.scrollIntoView({ behavior: 'smooth' });
      }, 100);
    } else if (type === 'sales') {
      let pendingTransfer = false;
      if (isDirectToArtistSale(raw)) {
        withActiveBook(bookId, () => recordOrderPendingTransfer(raw.num, raw.chan, raw.qty, raw.price, raw.notes, raw.payment, raw.date, submissionRef(type, subKey)));
        pendingTransfer = true;
        const newest = s.artistTransfers.at(-1);
        if (newest) mintArtistTransferPayLink(bookId, newest.id, { quiet: true }).then(() => mintArtistTransferBundleLink(bookId));
      } else {
        withActiveBook(bookId, () => recordOrder(raw.num, raw.chan, raw.qty, raw.price, raw.notes, raw.payment, { date: raw.date, enteredBy: 'Artist', extra: { fromSubmission: submissionRef(type, subKey) } }));
      }
      if (await cloud.deleteSubmission(bookId, type, subKey) === false) {
        _approvedSubmissionKeys.add(flightKey);
        showToast('⚠ Sale added, but it could not be cleared from the pending list. Do not approve it again.', 'warn');
      } else showToast('✓ Sale approved and added to ledger');
      repaint();
      if (asked) return;
      if (pendingTransfer) {
        switchTab('dashboard');
        setTimeout(() => {
          const transSect = $('artist-transfers-sect');
          if (transSect) transSect.scrollIntoView({ behavior: 'smooth' });
        }, 100);
      } else {
        screens.renderHist();
      }
    }
  } finally {
    _submissionsInFlight.delete(flightKey);
  }
}

/** True when the entry is gone from the author's waiting list. `asked` as above. */
async function rejectSubmission(type, subKey, { bookId = activeBook, asked = false } = {}) {
  const flightKey = `${bookId}:${type}:${subKey}`;
  if (_submissionsInFlight.has(flightKey)) return false;
  if (!asked && !(await confirmDialog('Reject this submission from the author?', { okLabel: 'Reject', danger: true }))) return false;
  _submissionsInFlight.add(flightKey);
  try {
    if (await cloud.deleteSubmission(bookId, type, subKey) === false) {
      showToast('⚠ Could not remove it. Check your connection and try again.', 'warn');
      return false;
    }
    showToast('Submission removed', 'warn');
    if (asked) renderCurrent();
    else if (activeBook === 'all') updateAllOverview();
    else { screens.updateDash(); screens.renderHist(); screens.renderExpenses(); }
    return true;
  } finally {
    _submissionsInFlight.delete(flightKey);
  }
}

/** Let the page's buttons reach this. */
export function startAuthorApprovals() {
  exposeToPage({ approveSubmission, rejectSubmission });
}
