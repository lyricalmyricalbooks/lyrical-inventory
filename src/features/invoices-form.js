// Writing an invoice: who it is for, its number, its dates and its discount.
import { getInvoiceSettings, locateInvoice } from '../core/invoice-records.js';
import { activeBook, BOOKS, getBook, getState, states } from '../core/store.js';
import { localDayPlus, today } from '../lib/calendar-day.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { consignmentSaleLine } from '../lib/invoice-actions.js';
import {
  BILL_TO_PERSON, BILL_TO_STORE, billToPersonFrom, daysBetween, dueDateFromTerms, duplicateInvoiceContent,
  invoiceBillToMode, lineItemBookId,
} from '../lib/invoices.js';
import { closeM, openM, refreshUnsavedMarkers } from '../lib/modal.js';
import { getBookCurrencyCode, getSym, normalizeCurrencyCode, putCurrencyFirst, setSelectCurrency } from '../lib/money.js';
import { showToast } from '../lib/toast.js';
import { addInvoiceItem, invoiceBookOptions, recalcInvoiceTotals, renderInvoiceItems, setInvoiceDiscountUI } from './invoices-lines.js';
import { getInvoiceCurrency, nextInvoiceNumber, refreshAutoInvoiceNumber } from './invoices-numbers.js';
import { renderInvoiceFromCard, setInvoiceShowPay } from './invoices-settings.js';
import { openInvoice } from './invoices-state.js';

export function openCreateInvoice(storeId, editingId, { copyFrom = null } = {}) {
  // Edit the invoice where it lives. Opening a shared invoice from a title that
  // doesn't own it must still edit the one stored copy — including its store
  // list and currency, which belong to the owning book, not the one on screen.
  const hit = editingId ? locateInvoice(editingId) : null;
  if (editingId && !hit) { showToast('Invoice not found', 'err'); return; }
  // A copy is written into the same book as its original, so the store it
  // bills is on that book's store list and the copy files beside it.
  const source = !editingId && copyFrom ? locateInvoice(copyFrom) : null;
  const ownerBookId = hit ? hit.ownerBookId : (source ? source.ownerBookId : activeBook);
  const s = states[ownerBookId] || getState(), book = BOOKS[ownerBookId] || getBook();
  // Populate store dropdown
  const sel = $('inv-store');
  draw(sel, '<option value="">— Select store —</option>' + (s.stores || []).map(st => `<option value="${st.id}">${escapeHtml(st.name)}${st.city ? ' · ' + escapeHtml(st.city) : ''}</option>`).join(''));

  // set currency dropdown — default to book currency
  const bookCurCode = getBookCurrencyCode(book);
  if ($('inv-currency')) {
    putCurrencyFirst($('inv-currency'), bookCurCode);
    setSelectCurrency($('inv-currency'), bookCurCode);
  }
  $('inv-discount-sym').textContent = getSym(bookCurCode);

  if (editingId) {
    const inv = hit.inv;
    const items = JSON.parse(JSON.stringify(inv.items || []));
    // Settle each line's title before the pickers render, so an invoice written
    // before the picker existed opens showing the title it is actually billed
    // against rather than defaulting every line to the issuing book.
    for (const it of items) it.bookId = lineItemBookId(it, ownerBookId, invoiceBookOptions());
    openInvoice.writing = { editingId, ownerBookId, items };
    $('inv-edit-title').textContent = `Edit ${inv.num}`;
    // Reopen the invoice on the side it was written on: a bill addressed to a
    // person by hand must come back as those typed-in details, not as an empty
    // store picker that silently drops the recipient on the next save.
    const mode = invoiceBillToMode(inv);
    fillInvoicePersonForm(mode === BILL_TO_PERSON ? billToPersonFrom(inv) : null);
    setInvoiceBillToMode(mode, { silent: true });
    sel.value = mode === BILL_TO_PERSON ? '' : (inv.storeId || '');
    $('inv-num').value = inv.num || '';
    $('inv-date').value = inv.date || today();
    $('inv-due').value = inv.dueDate || '';
    if (inv.discountType === 'percent') setInvoiceDiscountUI('percent', inv.discountRate || 0);
    else setInvoiceDiscountUI('flat', inv.discount || 0);
    $('inv-tax').value = inv.taxRate ? String(inv.taxRate) : '';
    $('inv-paylink').value = inv.paymentLink || '';
    setInvoiceShowPay(!inv.hidePayLink);
    $('inv-notes').value = inv.notes || '';
    $('inv-terms').value = inv.terms || '';
    $('inv-delete-btn').style.display = '';
    // A draft can stay a draft; anything already sent, paid or cancelled can't
    // be quietly pulled back to one from here.
    openInvoice.writing.originalStatus = inv.status || 'draft';
    $('inv-save-draft-btn').style.display = openInvoice.writing.originalStatus === 'draft' ? '' : 'none';
    // restore invoice's own currency
    const invCurCode = normalizeCurrencyCode(inv.currency || bookCurCode, bookCurCode);
    if ($('inv-currency')) setSelectCurrency($('inv-currency'), invCurCode);
    $('inv-discount-sym').textContent = getSym(invCurCode);
  } else {
    openInvoice.writing = { editingId: null, ownerBookId, items: [] };
    $('inv-edit-title').textContent = 'New invoice';
    // A fresh invoice starts on the common case — billing a store — with the
    // hand-typed fields wiped so nothing carries over from the last one.
    fillInvoicePersonForm(null);
    setInvoiceBillToMode(BILL_TO_STORE, { silent: true });
    sel.value = storeId ? String(storeId) : '';
    // Starts on this book's own numbering; refreshAutoInvoiceNumber moves it to
    // the neutral prefix if a second title is added before the invoice is saved.
    openInvoice.writing.autoNum = nextInvoiceNumber([ownerBookId]);
    $('inv-num').value = openInvoice.writing.autoNum;
    $('inv-date').value = today();
    // default due date = 30 days from today
    $('inv-due').value = localDayPlus(30);
    // Percent first: it is the discount publishers reach for most (a store's
    // trade discount), so the box is ready for "40" without a mode change.
    setInvoiceDiscountUI('percent', 0);
    $('inv-tax').value = '';
    $('inv-paylink').value = '';
    setInvoiceShowPay(true);
    const settings = getInvoiceSettings();
    $('inv-notes').value = '';
    $('inv-terms').value = settings.terms || 'Net 30. Payment via Stripe, PayPal, or bank transfer.';
    $('inv-delete-btn').style.display = 'none';
    $('inv-save-draft-btn').style.display = '';
    if (source) fillInvoiceEditorFromCopy(source.inv, sel);
    else if (storeId) prefillFromPendingSales(storeId);
    else addInvoiceItem();
  }
  syncInvoiceDueChips();
  renderInvoiceFromCard();
  renderInvoiceItems();
  recalcInvoiceTotals();
  openM('invoice-edit');
}

// "Duplicate": a new invoice carrying the original's customer, lines, discount,
// tax, currency, notes and terms — with today's date, a fresh number and no
// payment link (a Stripe link is for the old invoice's exact amount). Lines
// that were consignment sales lose their link to those sales, since the
// original invoice is still the one billing them.
function fillInvoiceEditorFromCopy(srcInv, sel) {
  const copy = duplicateInvoiceContent(srcInv);
  openInvoice.writing.items = copy.items;
  openInvoice.writing.copiedFrom = srcInv.num || '';
  $('inv-edit-title').textContent = srcInv.num ? `New invoice (copy of ${srcInv.num})` : 'New invoice (copy)';
  if (copy.billTo === BILL_TO_PERSON) {
    fillInvoicePersonForm(copy.person);
    setInvoiceBillToMode(BILL_TO_PERSON, { silent: true });
  } else {
    setInvoiceBillToMode(BILL_TO_STORE, { silent: true });
    sel.value = copy.storeId != null ? String(copy.storeId) : '';
    onInvoiceStoreChange();
  }
  setInvoiceDiscountUI(copy.discountType, copy.discountValue);
  $('inv-tax').value = copy.taxRate ? String(copy.taxRate) : '';
  $('inv-notes').value = copy.notes;
  if (copy.terms) $('inv-terms').value = copy.terms;
  setInvoiceShowPay(!srcInv.hidePayLink);
  if (copy.currencyCode && $('inv-currency')) {
    setSelectCurrency($('inv-currency'), copy.currencyCode);
    $('inv-discount-sym').textContent = getSym(getInvoiceCurrency());
  }
  // Keep the original's gap between issue and due date ("Net 15" stays Net 15).
  const gap = daysBetween(srcInv.date, srcInv.dueDate);
  if (gap != null && gap >= 0) $('inv-due').value = dueDateFromTerms($('inv-date').value, gap);
  refreshAutoInvoiceNumber();
  if (copy.linkedSalesDropped) {
    showToast(`Copied ${copy.items.length} line${copy.items.length === 1 ? '' : 's'} — they are no longer tied to the consignment sales on ${srcInv.num || 'the original'}`, 'ok', 4500);
  }
}

export function duplicateInvoiceFromView() {
  if (!openInvoice.viewId) return;
  const id = openInvoice.viewId;
  const hit = locateInvoice(id);
  if (!hit) { showToast('Invoice not found', 'err'); return; }
  closeM('invoice-view');
  setTimeout(() => openCreateInvoice(null, null, { copyFrom: id }), 60);
}

// ── due-date shortcuts ──────────────────────────────────────────────────
// "30 days" sets the due date from the issue date, and moves with it if the
// issue date changes afterwards. Typing a due date by hand lights up whichever
// shortcut it happens to match, or none.
const INV_TERMS_PHRASE = /^(?:net\s*\d+|due\s+on\s+receipt)\b\.?/i;

function invoiceDueTermPhrase(days) {
  return days === 0 ? 'Due on receipt.' : `Net ${days}.`;
}

function syncInvoiceDueChips() {
  const days = daysBetween($('inv-date')?.value, $('inv-due')?.value);
  if (openInvoice.writing) openInvoice.writing.dueTermDays = days;
  document.querySelectorAll('#m-invoice-edit [data-due-days]').forEach(btn => {
    btn.setAttribute('aria-pressed', String(days != null && Number(btn.dataset.dueDays) === days));
  });
}

export function applyInvoiceDueTerm(days) {
  const issue = $('inv-date').value || today();
  if (!$('inv-date').value) $('inv-date').value = issue;
  $('inv-due').value = dueDateFromTerms(issue, days);
  // Keep the written terms saying the same thing as the date — a bill that is
  // due in 15 days must not still print "Net 30" underneath.
  const termsEl = $('inv-terms');
  if (termsEl) {
    const t = termsEl.value.trim();
    if (!t) termsEl.value = invoiceDueTermPhrase(days);
    else if (INV_TERMS_PHRASE.test(t)) termsEl.value = t.replace(INV_TERMS_PHRASE, invoiceDueTermPhrase(days));
  }
  syncInvoiceDueChips();
}

export function onInvoiceIssueDateChange() {
  const days = openInvoice.writing ? openInvoice.writing.dueTermDays : null;
  if (days != null && days >= 0 && $('inv-date').value) $('inv-due').value = dueDateFromTerms($('inv-date').value, days);
  syncInvoiceDueChips();
}

export function onInvoiceDueDateChange() {
  syncInvoiceDueChips();
}

// ── who the invoice bills ───────────────────────────────────────────────
// The editor addresses a bill either to a consignment store already on the
// shop list, or to a person typed in by hand. Both write the same recipient
// fields, so everything downstream — the invoice list, the printed page, the
// emailed copy, the PDF — is unchanged by which side was used.
const INV_PERSON_FIELDS = ['name', 'email', 'phone', 'address', 'city', 'region', 'postal', 'country'];

export function currentInvoiceBillToMode() {
  const el = $('inv-billto-mode');
  return invoiceBillToMode({ billTo: el ? el.value : BILL_TO_STORE });
}

// Read the hand-typed recipient out of the form.
export function readInvoicePersonForm() {
  const out = {};
  for (const f of INV_PERSON_FIELDS) {
    const el = $('inv-person-' + f);
    out[f] = el ? el.value : '';
  }
  return out;
}

// Put a recipient back into the form — on reopening a hand-typed invoice, and
// with a blank one when a new invoice starts.
function fillInvoicePersonForm(person) {
  const p = person || {};
  for (const f of INV_PERSON_FIELDS) {
    const el = $('inv-person-' + f);
    if (el) el.value = p[f] || '';
  }
}

export function setInvoiceBillToMode(mode, { silent = false } = {}) {
  const next = invoiceBillToMode({ billTo: mode });
  const hidden = $('inv-billto-mode');
  if (hidden) hidden.value = next;
  const person = next === BILL_TO_PERSON;

  const storeGroup = $('inv-billto-store-group');
  const personGroup = $('inv-billto-person-group');
  const personDetails = $('inv-person-details');
  if (storeGroup) storeGroup.hidden = person;
  if (personGroup) personGroup.hidden = !person;
  if (personDetails) personDetails.hidden = !person;

  for (const [id, on] of /** @type {Array<[string, boolean]>} */ ([['inv-billto-tab-store', !person], ['inv-billto-tab-person', person]])) {
    const btn = $(id);
    if (!btn) continue;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
  }

  const hint = $('inv-billto-hint');
  if (hint) {
    hint.textContent = person
      ? 'Type the buyer\u2019s details by hand — nothing is added to your store list.'
      : 'Pick a consignment store you already work with.';
  }

  // Importing unpaid consignment sales only means anything for a store: a
  // hand-typed buyer has no ledger of shipments and sales behind them.
  const importBtn = $('inv-import-pending-btn');
  if (importBtn) {
    importBtn.disabled = person;
    importBtn.title = person
      ? 'Only for consignment stores — a hand-typed buyer has no pending sales to pull.'
      : 'Pull all unpaid consignment sales for the selected store';
  }

  // Leaving store mode clears the store selection and its details card, so a
  // half-chosen store can't quietly end up on a bill addressed to a person.
  if (person) {
    const sel = $('inv-store');
    if (sel) sel.value = '';
    const preview = $('inv-store-preview');
    if (preview) { preview.style.display = 'none'; preview.innerHTML = ''; }
  }

  if (!silent) {
    const focusEl = person ? $('inv-person-name') : $('inv-store');
    if (focusEl) { try { focusEl.focus(); } catch { /* focus is a nicety, never a blocker */ } }
    refreshUnsavedMarkers();
  }
}

export function onInvoiceStoreChange() {
  // No automatic refill — user might be editing. Just keep selection.
  // ── #9: Autocomplete billing details preview ────────────────────────────
  const storeId = Number($('inv-store').value);
  const preview = $('inv-store-preview');
  if (!preview) return;
  if (!storeId) { preview.style.display = 'none'; preview.innerHTML = ''; return; }
  const st = (getState().stores || []).find(s => s.id === storeId);
  if (!st) { preview.style.display = 'none'; return; }

  // Auto-populate Terms if empty
  const termsEl = $('inv-terms');
  if (termsEl && !termsEl.value.trim() && st.terms) {
    termsEl.value = st.terms;
  }

  // Build preview lines
  const lines = [
    st.contact ? `<strong>Contact:</strong> ${escapeHtml(st.contact)}` : '',
    st.email ? `<strong>Email:</strong> ${escapeHtml(st.email)}` : '',
    st.phone ? `<strong>Phone:</strong> ${escapeHtml(st.phone)}` : '',
    st.address ? `<strong>Address:</strong> ${escapeHtml(st.address)}` : '',
    [st.city, st.region, st.postal].filter(Boolean).length
      ? `<strong>City:</strong> ${escapeHtml([st.city, st.region, st.postal].filter(Boolean).join(', '))}` : '',
    st.country ? `<strong>Country:</strong> ${escapeHtml(st.country)}` : '',
    typeof st.rate === 'number' ? `<strong>Commission rate:</strong> ${st.rate}%` : '',
    st.terms ? `<strong>Default terms:</strong> ${escapeHtml(st.terms)}` : '',
  ].filter(Boolean);

  if (lines.length) {
    draw(preview, lines.join('<br>'));
    preview.style.display = 'block';
  } else {
    preview.style.display = 'none';
  }
}

export function onInvoiceCurrencyChange() {
  const code = getInvoiceCurrency();
  $('inv-discount-sym').textContent = getSym(code);
  renderInvoiceItems();
  recalcInvoiceTotals();
}

export function prefillFromPendingSales(forceStoreId) {
  // Pull from the book that owns the invoice being edited — for a shared invoice
  // opened from another title, its store and ledger both live in the owner.
  const ownerBookId = (openInvoice.writing && openInvoice.writing.ownerBookId) || activeBook;
  const s = states[ownerBookId] || getState(), book = BOOKS[ownerBookId] || getBook();
  // Pending sales come out of a store's consignment ledger, so there is nothing
  // to pull for a bill addressed to a person typed in by hand.
  if (currentInvoiceBillToMode() === BILL_TO_PERSON) {
    showToast('Pending sales only apply to consignment stores', 'warn');
    return;
  }
  const storeId = forceStoreId ? Number(forceStoreId) : Number($('inv-store').value);
  if (!storeId) { showToast('Pick a store first', 'warn'); return; }
  $('inv-store').value = String(storeId);
  const store = (s.stores || []).find(st => st.id === storeId);
  if (!store) return;
  // pull all unpaid, un-voided Sale ledger entries for that store
  const unpaid = (s.ledger || []).filter(e => e.storeId === storeId && e.type === 'Sale' && !e.voided && e.status !== 'paid');
  // A new invoice opened for a shop starts from the sales no other invoice asks for yet, so nobody is billed twice.
  // The import button still offers every unpaid sale, with a warning when it is saved.
  const live = new Set((s.invoices || []).filter(i => i.status !== 'cancelled').map(i => i.id));
  const fresh = unpaid.filter(e => !e.invoiceId || !live.has(e.invoiceId));
  const pending = forceStoreId && fresh.length ? fresh : unpaid;
  if (!pending.length) {
    showToast('No unpaid consignment sales for this store', 'warn');
    if (!openInvoice.writing.items.length) addInvoiceItem();
    return;
  }
  // group by month
  openInvoice.writing.items = pending.map(e => consignmentSaleLine(e, book, ownerBookId));
  renderInvoiceItems();
  recalcInvoiceTotals();
  showToast(`✓ Imported ${pending.length} pending sale${pending.length > 1 ? 's' : ''}`);
}
