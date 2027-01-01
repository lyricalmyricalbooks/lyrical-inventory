// The next invoice number, and the currency an invoice is in.
import { getInvoiceSettings } from '../core/invoice-records.js';
import { activeBook, BOOK_LIST, BOOKS, getBook, getState, states } from '../core/store.js';
import { isTestBookId } from '../core/test-books.js';
import { $ } from '../lib/dom.js';
import { buildInvoiceNumber, deriveInvoiceBookIds, neutralInvoicePrefix, nextInvoiceSeq } from '../lib/invoices.js';
import { getBookCurrencyCode } from '../lib/money.js';
import { openInvoice } from './invoices-state.js';

// Every invoice on record, across all books. A neutral-prefixed number is
// shared between titles, so its sequence has to be counted over the whole set
// rather than one book's list.
export function allInvoicesEverywhere() {
  const out = [];
  for (const bid of Object.keys(states || {})) {
    if (isTestBookId(bid)) continue;
    for (const inv of ((states[bid] || {}).invoices || [])) out.push(inv);
  }
  return out;
}

// The number prefix for an invoice covering `bookIds`. One title keeps that
// title's own code; more than one gets the business's initials instead, because
// a bill charging for two books should not be numbered after just one of them.
function invoicePrefixForBooks(bookIds) {
  if (Array.isArray(bookIds) && bookIds.length > 1) {
    return neutralInvoicePrefix(getInvoiceSettings().name || 'Lyricalmyrical Books');
  }
  const bid = (bookIds && bookIds[0]) || activeBook;
  const book = BOOKS[bid] || getBook();
  return (book.id || 'BOOK').slice(0, 6).toUpperCase();
}

export function nextInvoiceNumber(bookIds) {
  const ownerId = bookIds?.length === 1 ? bookIds[0] : activeBook;
  const owner = BOOKS[ownerId] || getBook();
  const s = states[ownerId] || getState();
  const year = new Date().getFullYear();
  const prefix = invoicePrefixForBooks(bookIds);
  // The per-book counter is a floor for that book's own prefix only; a shared
  // prefix is counted purely from the numbers already issued under it.
  const seqFloor = prefix === ((owner.id || 'BOOK').slice(0, 6).toUpperCase()) ? (s.invoiceSeq || 0) : 0;
  const seq = Math.max(seqFloor + 1, nextInvoiceSeq(allInvoicesEverywhere(), prefix, year));
  return buildInvoiceNumber(prefix, year, seq);
}

// Keep an unsaved invoice's number in step with the titles it covers: adding a
// second title to a draft should move it off the first title's numbering. Only
// ever touches a number this function itself put there — the moment the
// publisher types their own, it is left alone, and a saved invoice never gets
// renumbered behind a shop that already has the old number.
export function refreshAutoInvoiceNumber() {
  if (!openInvoice.writing || openInvoice.writing.editingId) return;
  const el = $('inv-num');
  if (!el || (openInvoice.writing.autoNum && el.value.trim() !== openInvoice.writing.autoNum)) return;
  const ownerBookId = openInvoice.writing.ownerBookId || activeBook;
  const ids = deriveInvoiceBookIds({ items: openInvoice.writing.items }, ownerBookId, BOOK_LIST);
  const next = nextInvoiceNumber(ids);
  if (next === el.value.trim()) return;
  el.value = next;
  openInvoice.writing.autoNum = next;
}

export function getInvoiceCurrency() {
  const sel = $('inv-currency');
  if (sel && sel.value) return sel.value;
  return getBookCurrencyCode(getBook());
}
