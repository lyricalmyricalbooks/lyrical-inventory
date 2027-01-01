// Finding an invoice in the books, and the invoice settings kept on this device.
// ═══════════════════════════════════════════════════════════════════════
//  INVOICES (publisher-only, lives inside Consignment tab)
// ═══════════════════════════════════════════════════════════════════════
import { BOOKS, activeBook, getBook, getState, states } from './store.js';
import { findInvoiceAcrossBooks } from '../lib/invoices.js';
import { storageSet } from '../lib/safe-storage.js';
import { isAuthor } from './session.js';

const INVOICE_SETTINGS_KEY = 'lm-invoice-settings';

export function getInvoiceSettings() {
  try { return JSON.parse(localStorage.getItem(INVOICE_SETTINGS_KEY) || '{}'); }
  catch (e) { return {}; }
}

export function saveInvoiceSettingsObj(o) { return storageSet(INVOICE_SETTINGS_KEY, JSON.stringify(o || {})); }

export function invoicesVisibleHere() {
  // Publisher only, single-book view only (invoice numbering is per-book)
  return !!window.IS_PUBLISHER && !isAuthor() && activeBook && activeBook !== 'all';
}

// ── Invoices span books ──────────────────────────────────────────────────
// One invoice can bill several titles, but it is stored in a single book's
// state. These two resolve an invoice by id wherever it actually lives, so
// viewing, editing, paying or deleting it works identically from any title it
// covers — and so the save lands on the book that holds it, not on whichever
// book happens to be open. See ./lib/invoices.js for the matching rules.
export function locateInvoice(id) {
  return findInvoiceAcrossBooks(states, id, activeBook);
}

// The state object holding `id`, plus the book id to persist. Falls back to the
// active book so callers can stay a single code path when the id is unknown.
export function invoiceHome(id) {
  const hit = locateInvoice(id);
  if (!hit) return { inv: null, bookId: activeBook, s: getState() };
  return { inv: hit.inv, bookId: hit.ownerBookId, s: states[hit.ownerBookId] || getState() };
}

// The book an invoice belongs to, which is not always the one on screen: a
// multi-title invoice is viewable from every title it bills, but its payment
// links and branding come from the book that issued it.
export function invoiceOwnerBook(inv) {
  const hit = inv && inv.id ? locateInvoice(inv.id) : null;
  return (hit && BOOKS[hit.ownerBookId]) || BOOKS[activeBook] || getBook();
}
