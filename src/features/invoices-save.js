// Saving an invoice in the book it belongs to, and taking one out.
import { changeBook, sendRow } from '../actions/change-book.js';
import { applyInvoicePaid, deactivateStripePaymentLink } from '../actions/invoice-paid.js';
import { getInvoiceSettings, invoiceHome, invoiceOwnerBook, locateInvoice } from '../core/invoice-records.js';
import { screens } from '../core/screens.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { ledgerById } from '../core/store-ledger.js';
import { activeBook, BOOK_LIST, BOOKS, getBook, getState, states } from '../core/store.js';
import { today } from '../lib/calendar-day.js';
import { consignmentSyncPayload, stampLedgerInvoiceLink } from '../lib/consignment.js';
import { $ } from '../lib/dom.js';
import { isZeroDecimalCurrency } from '../lib/invoice-payments.js';
import { BILL_TO_PERSON, billToPayload, clampPercent, deriveInvoiceBookIds, findInvoiceAcrossBooks, invoiceNumberPrefix } from '../lib/invoices.js';
import { closeM, confirmDialog, fieldError } from '../lib/modal.js';
import { fmt, getBookCurrencyCode, getSym } from '../lib/money.js';
import { createStripePriceAndLink } from '../lib/stripe-payment-link.js';
import { showToast } from '../lib/toast.js';
import { buildWebsiteInvoice, followWebsiteInvoice, websiteInvoiceId } from '../lib/website-invoice.js';
import { currentInvoiceBillToMode, readInvoicePersonForm } from './invoices-form.js';
import { recalcInvoiceTotals } from './invoices-lines.js';
import { allInvoicesEverywhere, getInvoiceCurrency, nextInvoiceNumber } from './invoices-numbers.js';
import { openInvoiceTemplateSettings } from './invoices-settings.js';
import { openInvoice } from './invoices-state.js';

// ── STRIPE DYNAMIC PAYMENT LINK (exact-amount Checkout per invoice) ─────
// The zero-decimal currency list lives in lib/invoice-payments.js — this file
// held two byte-identical copies of it and the payment judge needed a third.
// Getting it wrong is a factor of a hundred, not a rounding error.

export async function createStripePaymentLinkForInvoice(invoice) {
  const settings = getInvoiceSettings();
  const key = (settings.stripeKey || '').trim();
  if (!key) throw new Error('Stripe key not set — open Invoice Settings to add one');
  if (!/^(rk|sk)_/.test(key)) throw new Error("That doesn't look like a Stripe restricted/secret key (expected rk_… or sk_…)");

  const book = invoiceOwnerBook(invoice);
  // prefer the stored ISO code; fall back to symbol→code lookup
  const curCode = (invoice.currencyCode || getBookCurrencyCode({ currency: invoice.currency || book.currency }) || 'EUR').toLowerCase();
  const isZeroDec = isZeroDecimalCurrency(curCode);
  const total = Number(invoice.total || 0);
  const amount = isZeroDec ? Math.round(total) : Math.round(total * 100);
  if (amount < 50 && !isZeroDec) throw new Error('Amount too small for Stripe (minimum 0.50)');
  if (amount < 1) throw new Error('Amount must be greater than zero');

  const description = `${invoice.num} — ${invoice.storeName || 'Consignment store'} (${book.title || 'Book'})`;

  // 1. Create a Price (with inline product_data — Stripe creates the product on the fly)
  const priceParams = new URLSearchParams();
  priceParams.set('unit_amount', String(amount));
  priceParams.set('currency', curCode);
  priceParams.set('product_data[name]', description.slice(0, 250));
  priceParams.set('nickname', invoice.num);
  // attach metadata to the price so it shows up in the Stripe dashboard
  priceParams.set('metadata[invoice_num]', invoice.num || '');
  priceParams.set('metadata[store_name]', invoice.storeName || '');
  priceParams.set('metadata[book_id]', book.id || '');

  // 2. Create the Payment Link
  const linkParams = new URLSearchParams();
  linkParams.set('line_items[0][quantity]', '1');
  linkParams.set('metadata[invoice_num]', invoice.num || '');
  linkParams.set('metadata[store_id]', String(invoice.storeId || ''));
  linkParams.set('metadata[store_name]', invoice.storeName || '');
  linkParams.set('metadata[book_id]', book.id || '');
  linkParams.set('payment_intent_data[description]', description.slice(0, 350));
  linkParams.set('payment_intent_data[metadata][invoice_num]', invoice.num || '');
  linkParams.set('payment_intent_data[metadata][store_name]', invoice.storeName || '');
  linkParams.set('payment_intent_data[statement_descriptor_suffix]', (invoice.num || 'Invoice').replace(/[^A-Za-z0-9\- ]/g, '').slice(0, 22));
  linkParams.set('allow_promotion_codes', 'false');
  linkParams.set('billing_address_collection', 'auto');

  const { price, link } = await createStripePriceAndLink(key, priceParams, linkParams);

  return {
    url: link.url,
    paymentLinkId: link.id,
    priceId: price.id,
    amount, currency: curCode,
    livemode: !!link.livemode,
    createdAt: Date.now(),
  };
}

// Bump the book's own counter only for a number issued under that book's
// prefix. A neutral, multi-title number belongs to the shared sequence, and
// folding it in here would burn numbers out of this book's run.
export function bumpInvoiceSeq(s, book, num) {
  const mt = /-(\d+)$/.exec(num);
  if (mt && invoiceNumberPrefix(num) === ((book.id || 'BOOK').slice(0, 6).toUpperCase())) {
    s.invoiceSeq = Math.max(s.invoiceSeq || 0, parseInt(mt[1], 10));
  }
}

// Stamp ledger ↔ invoice back-links (covers create AND edit re-pointing).
export function linkInvoiceSales(s, book, payload, oldLedgerIds = []) {
  // Clear links for ledger ids that were dropped from this invoice on edit…
  const newLedgerIds = (payload.items || []).map(it => it._ledgerId).filter(Boolean);
  for (const oldId of oldLedgerIds) {
    if (!newLedgerIds.includes(oldId)) stampLedgerInvoiceLink(s, oldId, null);
  }
  // …then point each current line item's ledger sale at this invoice. Decision #3:
  // if a sale is already on a DIFFERENT live invoice, warn but proceed (last writer
  // wins — the ledger tracks the most-recent invoice link).
  const ledger = ledgerById(s);
  for (const id of newLedgerIds) {
    const le = ledger.get(id);
    if (le && le.invoiceId && le.invoiceId !== payload.id) {
      const other = (s.invoices || []).find(i => i.id === le.invoiceId);
      if (other && other.status !== 'cancelled')
        showToast(`⚠ A sale was already on invoice ${other.num} — re-billing on ${payload.num}`, 'warn', 4000);
    }
    stampLedgerInvoiceLink(s, id, payload);
  }
  syncInvoiceLinksToSheet(book, ledger, new Set([...oldLedgerIds, ...newLedgerIds]));
}

// Push the now-current invoice number onto every consignment row that was touched
// (newly linked, re-numbered, or just unlinked) so the Google Sheet's Invoice
// column tracks the change. The mirror is canonicalised in the ledger, so one
// upsert per affected ledger Sale keeps the sheet honest.
export function syncInvoiceLinksToSheet(book, ledger, ids) {
  if (!sheetsUrl) return;
  for (const id of ids) {
    const le = ledger.get(id);
    if (le && le.sheetsId && !le.voided) sendRow(() => consignmentSyncPayload(book, le));
  }
}

// Take an invoice off the books: its sales are free to bill again and its Stripe
// link stops taking money. Part of a change (changeBook); the caller repaints.
export function dropInvoice(s, book, inv) {
  const ledger = ledgerById(s);
  const freed = [];
  for (const it of (inv.items || [])) {
    const le = it._ledgerId && ledger.get(it._ledgerId);
    if (le && (!le.invoiceId || le.invoiceId === inv.id)) {
      stampLedgerInvoiceLink(s, it._ledgerId, null);
      freed.push(it._ledgerId);
    }
  }
  s.invoices = (s.invoices || []).filter(i => i.id !== inv.id);
  if (inv.status !== 'paid' && inv.stripe?.paymentLinkId) deactivateStripePaymentLink(inv.stripe.paymentLinkId);
  syncInvoiceLinksToSheet(book, ledger, freed);
}

export function wantsStripeLink(inv) {
  const settings = getInvoiceSettings();
  return inv.status === 'sent' && settings.stripeAuto !== false && !!settings.stripeKey && !inv.stripe && !inv.hidePayLink;
}

// Also set as the primary payment link, so the QR code and the rest use it.
function putStripeLinkOn(inv, bookId, stripe) {
  return changeBook(bookId, 'Payment link put on an invoice', () => {
    inv.stripe = stripe;
    inv.paymentLink = stripe.url;
  }).saved;
}

// Create the exact-amount link and put it on the stored invoice.
export async function attachStripeLink(invoiceId) {
  const before = locateInvoice(invoiceId);
  if (!before) return null;
  const stripe = await createStripePaymentLinkForInvoice(before.inv);
  // Re-resolve by id: the publisher may have switched titles while the link was
  // being created, and the invoice lives in its owning book either way.
  const hit = locateInvoice(invoiceId);
  // Undone meanwhile: a link for an invoice that no longer exists must not take money.
  if (!hit) { deactivateStripePaymentLink(stripe.paymentLinkId); return null; }
  putStripeLinkOn(hit.inv, hit.ownerBookId, stripe);
  screens.renderInvoices();
  return hit.inv;
}

export function saveInvoice(status) {
  // Write to the book that HOLDS this invoice, not whichever title is open. A
  // multi-title invoice is reachable from every book it bills, so editing one
  // from a book that doesn't own it must still update the single stored copy
  // instead of pushing a duplicate into the book being viewed.
  const ownerBookId = (openInvoice.writing && openInvoice.writing.ownerBookId) || activeBook;
  const s = states[ownerBookId] || getState(), book = BOOKS[ownerBookId] || getBook();
  // Either a store off the shop list or a recipient typed in by hand — both end
  // up in the same recipient fields, so only the check differs.
  const billToMode = currentInvoiceBillToMode();
  let store = null, person = null;
  if (billToMode === BILL_TO_PERSON) {
    person = readInvoicePersonForm();
    if (!String(person.name || '').trim()) {
      showToast('Enter the name this invoice is billed to', 'err');
      fieldError('inv-person-name', 'Who is this bill for?');
      return;
    }
  } else {
    const storeId = Number($('inv-store').value);
    if (!storeId) { showToast('Choose a store to bill', 'err'); return; }
    store = (s.stores || []).find(st => st.id === storeId);
    if (!store) { showToast('Store not found', 'err'); return; }
  }
  if (!openInvoice.writing.items.length) { showToast('Add at least one line item', 'err'); return; }

  const totals = recalcInvoiceTotals();
  if (totals.total <= 0) { showToast('Invoice total must be greater than zero', 'err'); return; }

  // The titles this invoice bills, needed before the number so a multi-title
  // invoice is numbered after the business rather than after one of its books.
  const coveredBookIds = deriveInvoiceBookIds({ items: openInvoice.writing.items }, ownerBookId, BOOK_LIST);
  const num = ($('inv-num').value || '').trim() || nextInvoiceNumber(coveredBookIds);
  const date = $('inv-date').value || today();
  const dueDate = $('inv-due').value || '';
  // Use the currency selected in the editor (ISO code → symbol for storage, consistent with book.currency pattern)
  const invoiceCurCode = getInvoiceCurrency();
  const invoiceCurSym = getSym(invoiceCurCode); // e.g. "US$", "€"

  /** @type {import('../types/ledger').Invoice} */
  const payload = {
    id: openInvoice.writing.editingId || ('inv-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7)),
    num,
    ...billToPayload(billToMode, { store, person }),
    date, dueDate,
    items: openInvoice.writing.items.map(it => {
      const line = { description: it.description || '', qty: parseFloat(it.qty) || 0, unitPrice: parseFloat(it.unitPrice) || 0, _ledgerId: it._ledgerId || null, bookId: it.bookId || null };
      const pct = clampPercent(it.discountPct);
      if (pct > 0) line.discountPct = pct;
      return line;
    }),
    subtotal: totals.subtotal,
    discount: totals.discount,
    discountType: totals.discountType || 'flat',
    discountRate: totals.discountRate || 0,
    taxRate: totals.taxRate,
    tax: totals.tax,
    total: totals.total,
    currency: invoiceCurSym,  // stored as symbol (€, CA$, US$…) consistent with book.currency
    currencyCode: invoiceCurCode, // ISO code stored alongside for Stripe
    paymentLink: $('inv-paylink').value.trim() || '',
    // Off for the invoices that shouldn't ask to be paid online (settled in
    // person, a pro-forma, a bank-transfer-only customer). Absent on older
    // invoices, which all showed the box.
    hidePayLink: !!($('inv-show-pay') && !$('inv-show-pay').checked),
    notes: $('inv-notes').value.trim(),
    terms: $('inv-terms').value.trim(),
    status,
    createdAt: openInvoice.writing.editingId ? ((s.invoices || []).find(i => i.id === openInvoice.writing.editingId)?.createdAt || Date.now()) : Date.now(),
    updatedAt: Date.now(),
  };
  // Record every title this invoice bills, so it appears under each of them —
  // the owning book plus any title a line item is stamped with or names in its
  // description. Stamped here rather than only derived on read so a later title
  // rename can't quietly drop a book off an invoice already sent.
  payload.bookIds = deriveInvoiceBookIds(payload, ownerBookId, BOOK_LIST);

  let oldStripeLinkId = null;
  changeBook(ownerBookId, 'Invoice saved', () => {
    // Capture the ledger ids this invoice billed BEFORE we overwrite it, so we can
    // clear back-links that were dropped from the line items during an edit.
    let oldLedgerIds = [];
    if (openInvoice.writing.editingId) {
      const idx = s.invoices.findIndex(i => i.id === openInvoice.writing.editingId);
      ({ oldStripeLinkId, oldLedgerIds } = changeSavedInvoice({ s, payload, oldStripeLinkId, oldLedgerIds, idx }));
    } else {
      s.invoices = s.invoices || [];
      s.invoices.push(payload);
      bumpInvoiceSeq(s, book, num);
    }

    linkInvoiceSales(s, book, payload, oldLedgerIds);
  });
  closeM('invoice-edit');
  screens.renderInvoices();
  screens.renderLedger();
  screens.renderHist();
  showToast(payload.status === 'draft' ? '✓ Draft saved' : '✓ Invoice saved');

  // Stripe Payment Link: auto-create on finalize (or regenerate after edit).
  // Never for a draft, and never for an invoice that is already paid or cancelled.
  if (oldStripeLinkId) deactivateStripePaymentLink(oldStripeLinkId);

  if (wantsStripeLink(payload)) {
    showToast('Creating Stripe Payment Link…', 'ok', 1800);
    attachStripeLink(payload.id).then(inv => {
      if (!inv) return;
      setTimeout(() => screens.viewInvoice(payload.id), 60);
      showToast(`✓ Stripe link ready — ${fmt(payload.total, payload.currency)} owed`);
    }).catch(err => {
      console.error('Stripe link creation failed:', err);
      showToast('Stripe link failed: ' + err.message, 'err', 5000);
      setTimeout(() => screens.viewInvoice(payload.id), 60);
    });
  } else {
    setTimeout(() => screens.viewInvoice(payload.id), 80);
  }
}

/** Changes an invoice that was saved before. */
function changeSavedInvoice({ s, payload, oldStripeLinkId, oldLedgerIds, idx }) {
  if (idx >= 0) {
    // preserve paid metadata if existing
    const old = s.invoices[idx];
    oldLedgerIds = (old.items || []).map(it => it._ledgerId).filter(Boolean);
    // Fixing a typo on a paid (or cancelled) invoice must not reopen it as
    // money owed — that would put it back on the chase list.
    if (old.status === 'paid' || old.status === 'cancelled') payload.status = old.status;
    payload.paidAt = old.paidAt || null;
    payload.paidMethod = old.paidMethod || null;
    // The website order it bills: without it a payment or cancellation there
    // could never reach this invoice. The form has no box for the contact.
    if (old.webOrderId) {
      payload.webOrderId = old.webOrderId;
      if (payload.billTo === BILL_TO_PERSON) payload.storeContact = old.storeContact || '';
    }
    if (old.emailedAt) payload.emailedAt = old.emailedAt;
    if (old.payment) payload.payment = old.payment;
    // What was already said to this customer, and any date they promised to
    // pay by. Editing an invoice must not wipe the chase history — losing it
    // would let the same bill be chased a second time as if for the first.
    if (Array.isArray(old.reminders) && old.reminders.length) payload.reminders = old.reminders;
    if (old.remindAfter) payload.remindAfter = old.remindAfter;
    // Stripe settlement stamps: without them a later refund/chargeback can't be matched
    // to this invoice, and the sweep would re-note a short payment it already recorded.
    if (old.stripeChargeId) payload.stripeChargeId = old.stripeChargeId;
    if (Array.isArray(old.stripePartPayments) && old.stripePartPayments.length) payload.stripePartPayments = old.stripePartPayments;
    // preserve Stripe link only if amount/currency unchanged
    const amountChanged = (Number(old.total || 0).toFixed(2) !== Number(payload.total || 0).toFixed(2))
      || (old.currency !== payload.currency);
    if (old.stripe && !amountChanged) {
      payload.stripe = old.stripe;
    } else if (old.stripe) {
      // amount changed → invalidate old link (will deactivate below)
      oldStripeLinkId = old.stripe.paymentLinkId;
      // The edit form was prefilled with the old Stripe URL; don't keep printing the dead link.
      if (payload.paymentLink && payload.paymentLink === (old.stripe.url || old.paymentLink)) payload.paymentLink = '';
    }
    s.invoices[idx] = payload;
  } else {
    s.invoices.push(payload);
  }
  return { oldStripeLinkId, oldLedgerIds };
}

/** A fresh Stripe link for what this invoice is worth now; the one before it is switched off. Throws when Stripe says no. */
export async function renewInvoiceStripeLink(inv, bookId) {
  const oldId = inv.stripe?.paymentLinkId;
  const stripe = await createStripePaymentLinkForInvoice(inv);
  if (oldId) deactivateStripePaymentLink(oldId);
  await putStripeLinkOn(inv, bookId, stripe);
  screens.renderInvoices();
  return stripe.url;
}

export async function regenerateStripeLinkFromView() {
  if (!openInvoice.viewId) return;
  const { inv, bookId } = invoiceHome(openInvoice.viewId);
  if (!inv) return;
  const settings = getInvoiceSettings();
  if (!settings.stripeKey) {
    if (await confirmDialog('Invoices need a Stripe key before they can carry a pay link. You add it once, in Invoice settings.', { title: 'Connect Stripe first', okLabel: 'Open settings' })) {
      closeM('invoice-view');
      setTimeout(openInvoiceTemplateSettings, 80);
    }
    return;
  }
  const btn = $('inv-stripe-btn');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Creating…'; }
  try {
    await renewInvoiceStripeLink(inv, bookId);
    screens.viewInvoice(openInvoice.viewId);
    showToast(`✓ Stripe link ready — ${fmt(inv.total, inv.currency)} owed`);
  } catch (e) {
    console.error(e);
    showToast('Stripe: ' + e.message, 'err', 5500);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '💳 Stripe link'; }
  }
}

/** `asked`: the owner has already said yes to this one, on the assistant's own button. */
export async function deleteInvoice(id = openInvoice.writing?.editingId, { asked = false } = {}) {
  if (!id) return;
  // Delete from the book that holds it — filtering the active book's list would
  // leave a shared invoice in place while appearing to remove it.
  const { inv, bookId, s } = invoiceHome(id);
  if (!inv) return;
  if (!asked && !(await confirmDialog(`Delete invoice ${inv.num}? This cannot be undone.`, { okLabel: 'Delete invoice', danger: true }))) return;
  await changeBook(bookId, 'Invoice deleted', () => dropInvoice(s, BOOKS[bookId] || getBook(), inv)).saved;
  if (openInvoice.writing?.editingId === id) closeM('invoice-edit');
  screens.renderInvoices();
  screens.renderLedger();
  screens.renderHist();
  showToast('✓ Invoice deleted');
}

// ── Invoices for bookshops' website orders ──────────────────────────────
// Written by the website link in the same save as the order's sale. The caller
// saves the book and repaints.

/** Draft the invoice for an order, held by `bookId`. Returns the book, or '' when there was nothing to add. */
export function addWebsiteInvoice(web, bookId) {
  const s = states[bookId];
  if (!s || findInvoiceAcrossBooks(states, websiteInvoiceId(web.orderId), bookId)) return '';
  const inv = buildWebsiteInvoice(web, { allInvoices: allInvoicesEverywhere() });
  if (!inv) return '';
  // Same rule as a hand-written invoice: list it under every title it bills.
  const bookIds = deriveInvoiceBookIds({ items: inv.items.filter(it => it.bookId) }, bookId, BOOK_LIST);
  s.invoices = [...(s.invoices || []), { ...inv, bookIds }];
  return bookId;
}

/** Settle or withdraw an order's invoice when the website says so. Returns the book it lives in, or ''. */
export function updateWebsiteInvoice(web) {
  const hit = findInvoiceAcrossBooks(states, websiteInvoiceId(web.orderId), activeBook);
  const next = hit ? followWebsiteInvoice(hit.inv, web) : '';
  if (!next) return '';
  if (next === 'paid') {
    applyInvoicePaid(hit.inv, hit.ownerBookId, states[hit.ownerBookId], { method: 'Marked paid on the website', paidAt: Date.parse(web.sourceUpdatedAt || '') || Date.now() });
  } else {
    changeBook(hit.ownerBookId, 'Invoice withdrawn by the website', () => {
      hit.inv.status = 'cancelled';
      hit.inv.updatedAt = Date.now();
    });
    if (hit.inv.stripe?.paymentLinkId) deactivateStripePaymentLink(hit.inv.stripe.paymentLinkId);
  }
  return hit.ownerBookId;
}
