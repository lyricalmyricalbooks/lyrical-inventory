// The receipts in the window, and the facts about one: its book, its currency, whether it is already filed.
import { isAuthor } from '../core/session.js';
import { activeBook, getBook, getState } from '../core/store.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { storageRead } from '../data/device.js';
import { today } from '../lib/calendar-day.js';
import { getBookCurrencyCode, PICKER_CURRENCIES } from '../lib/money.js';
import { EXPENSE_CATEGORIES } from './book-expenses.js';
import { _findDuplicateExpense } from './receipt-duplicates.js';
import { TC_CATEGORIES } from './tax-entries.js';

/** The receipts in the window. Every file of it reads and changes them here. */
export const batch = {
  // ── BATCH EXPENSE ENTRY
  // One-at-a-time is the right shape for a single subscription charge. It is the
  // wrong shape for coming home from a book fair with fourteen receipts in a
  // pocket: fourteen trips through the form, fourteen scans, fourteen chances to
  // lose one. Everything below is that same pile handled as one queue — drop them
  // all in, scan them together, fix the few the reader got wrong, post once.
  
  // Rows currently staged in the batch sheet. Addressed by `uid`, never by index:
  // a scan finishing while the owner deletes a row would otherwise write the
  // scanned values into whichever row slid up into that slot.
  rows: [],
  // 'business' = the Tax Centre operating ledger, 'project' = the active book's.
  dest: 'business',
  uid: 0,
  // In-flight batch scan, so the button can cancel the whole run.
  scanAbort: null,
  // True while scanning or logging — blocks a second run over the same rows.
  busy: false,
};

/** Where a batch can currently be posted, in the order they're offered. */
export function batchExpenseDestinations() {
  const out = [];
  // The Tax Centre ledger is publisher-only: saveTaxCenter() no-ops for an
  // author, so offering it would silently drop the whole batch.
  if (!isAuthor()) out.push({ id: 'business', label: 'Business ledger', sub: 'Tax Centre operating costs' });
  if (activeBook && getBook()) {
    out.push({ id: 'project', label: getBook().title || 'This book', sub: "This project's expense ledger" });
  }
  return out;
}

/** The currency a fresh row starts in for the current destination. */
export function _batchExpenseDefaultCurrency() {
  if (batch.dest === 'project') {
    const book = getBook();
    if (book) return getBookCurrencyCode(book);
  }
  return (TAX_CENTER.settings?.baseCurrency || 'CAD').toUpperCase();
}

/**
 * The categories the batch offers for the current destination.
 *
 * The business side is deliberately the union of both lists. The Tax Centre's
 * own picker and TC_CATEGORIES have never quite agreed — the picker offers
 * "Sales Processing Fees", TC_CATEGORIES offers "Artist Royalties" — and the
 * AI reads receipts against EXPENSE_CATEGORIES. Offering only one of the three
 * means a correctly-read category silently lands in the row as blank.
 */
export function _batchExpenseCategories() {
  if (batch.dest === 'project') return EXPENSE_CATEGORIES;
  return TC_CATEGORIES.concat(EXPENSE_CATEGORIES.filter(c => !TC_CATEGORIES.includes(c)));
}

/**
 * The currencies a row can be held in.
 *
 * The destination's own currency is always included: a book priced in a
 * currency outside the standard list would otherwise have no option to select,
 * and a <select> silently ignores a value it has no option for — so the row
 * would show, and log, whatever happened to be first in the list instead.
 */
export function _batchExpenseCurrencies() {
  const own = _batchExpenseDefaultCurrency();
  return [own, ...PICKER_CURRENCIES.filter((c) => c !== own)];
}

export function _batchExpenseNewRow(file) {
  return {
    uid: `bx${++batch.uid}`,
    file: file || null,
    fileName: file ? file.name : '',
    include: true,
    // ready → scanning → scanned | failed. 'manual' is a row typed by hand,
    // which has nothing to scan and must never be reported as a scan failure.
    status: file ? 'ready' : 'manual',
    error: '',
    confidence: null,
    vendor: '',
    description: '',
    date: today(),
    amount: '',
    currency: _batchExpenseDefaultCurrency(),
    // Only if it's still one of this ledger's categories — a remembered value
    // the dropdown has no option for would show blank and log as itself.
    category: _batchExpenseCategories().includes(storageRead('lastExpenseCategory'))
      ? storageRead('lastExpenseCategory')
      : '',
    reference: ''
  };
}

export function _batchExpenseRow(uid) {
  return batch.rows.find(r => r.uid === uid) || null;
}

/**
 * The single description line a row will be logged under.
 * When the description already names the vendor ("Lulu print run") that string
 * is the more useful of the two, so it wins — repeating the vendor in front of
 * it only pads the ledger, and dropping it loses what was actually bought.
 */
export function _batchExpenseDescription(row) {
  const vendor = String(row.vendor || '').trim();
  const desc = String(row.description || '').trim();
  if (vendor && desc && !desc.toLowerCase().includes(vendor.toLowerCase())) return `${vendor} — ${desc}`;
  return desc || vendor;
}

/**
 * Why a row looks like something already recorded, or ''.
 * 'ledger' — matches an expense already in the destination ledger.
 * 'batch'  — matches an earlier row in this same pile, which is what dropping
 *            the same photo in twice looks like.
 * Matched on date + amount + currency, the same test the email import uses.
 */
export function _batchExpenseDuplicate(row, ledgerIndex) {
  const amount = Number(row.amount) || 0;
  if (!amount || !row.date) return '';
  const cur = String(row.currency || '').toUpperCase();

  const twin = batch.rows.find(r =>
    r !== row && r.include !== false &&
    r.date === row.date &&
    Math.abs((Number(r.amount) || 0) - amount) < 0.005 &&
    String(r.currency || '').toUpperCase() === cur
  );
  // Only the later of a matched pair is flagged, so a genuine pair of
  // identical charges doesn't light up both rows and read as four.
  if (twin && batch.rows.indexOf(twin) < batch.rows.indexOf(row)) return 'batch';

  if (batch.dest === 'business') {
    // ⚡ Bolt Optimization: accept the caller's precomputed ledger index
    // (see _buildDuplicateExpenseIndex) instead of always falling through to
    // _findDuplicateExpense's linear scan of every business expense on file.
    // A render/repaint pass calls this once per staged row, so without an
    // index a 30-row batch against a 1,000-row expense history was doing
    // ~30,000 comparisons per pass instead of ~1,000.
    return _findDuplicateExpense({ date: row.date, amount, currency: cur }, ledgerIndex) ? 'ledger' : '';
  }
  const hit = (getState().expenses || []).some(e =>
    e.date === row.date &&
    Math.abs(((e.origAmount ?? e.amount) || 0) - amount) < 0.005 &&
    String(e.origCurrency || e.currency || '').toUpperCase() === cur
  );
  return hit ? 'ledger' : '';
}
