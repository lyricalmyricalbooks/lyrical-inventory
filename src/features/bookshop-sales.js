// What a bookshop sells, sends back and pays, and keeping its ledger rows, the
// order history and its invoices saying the same thing. The shops themselves
// are in bookshops.js; the ledger table is in bookshop-ledger.js.
import { activeBook, BOOKS, getBook, getState } from '../core/store.js';
import { moveHtml } from './bento.js';
import { renderLedger } from './bookshop-ledger.js';
import { renderStores, storeById } from './bookshops.js';
import { recordStoreReturn, recordStoreSale } from './consignment-moves.js';
import { updateDash } from './dashboard.js';
import {
  applyInvoicePaid, deactivateStripePaymentLink, invoiceHome, invoicesVisibleHere, openCreateInvoice, renderInvoices,
  viewInvoice,
} from './invoices.js';
import { syncToSheets } from './sheets-bridge.js';
import { hasBackend } from '../lib/cloud-api.js';
import { consignmentSyncPayload, histMirrorForLedger } from '../lib/consignment.js';
import {
  consignmentPaymentRecord, consignmentSaleAmounts, expectedConsignmentPayment, splitConsignmentPayment, storeSaleCurrency,
} from '../lib/consignment-fx.js';
import { escapeHtml } from '../lib/html.js';
import { closeM, modalFieldsChanged, openM, rebaselineModal, refreshUnsavedMarkers, validateFields } from '../lib/modal.js';
import { PICKER_CURRENCIES, fmt, getBookCurrencyCode, getSym, normalizeCurrencyCode, roundCents, setSelectCurrency } from '../lib/money.js';
import { plural } from '../lib/plural.js';
import { today } from '../lib/calendar-day.js';
import { fetchHistoricalRate, fetchLiveRate } from '../core/exchange-rates.js';
import { $ } from '../lib/dom.js';
import { saveState } from '../core/book-saves.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { showToast } from '../lib/toast.js';
import { renderHist } from './history-page.js';

// The shop whose Record sale or Return pop-up is open.
let activeId = null;

// ── Consignment in another currency ─────────────────────────────────────
// A shop abroad sells at its own price and may pay in its own money. The ledger
// still keeps one book-currency figure per sale (every total adds those up);
// the foreign side rides along on the row. See lib/consignment-fx.js.
function fillConsignCurrencySelect(sel, bookCode, selected) {
  if (!sel) return;
  const codes = [bookCode, ...PICKER_CURRENCIES.filter(c => c !== bookCode)];
  sel.innerHTML = codes.map(c => `<option value="${c}">${c} ${escapeHtml(getSym(c))}${c === bookCode ? ' · book' : ''}</option>`).join('');
  setSelectCurrency(sel, selected || bookCode);
}

// The rate for `date` (falling back to today's) as "1 from = rate to", or 0.
async function lookupConsignRate(from, to, date) {
  if (from === to) return 1;
  try {
    if (/^\d{4}-\d{2}-\d{2}$/.test(date || '') && date <= today()) {
      const dated = await fetchHistoricalRate(from, to, date);
      if (dated && dated.rate) return dated.rate;
    }
    const live = await fetchLiveRate(from, to);
    return (live && live.rate) || 0;
  } catch (e) { return 0; }
}

// Shows the rate row for a foreign currency and fills it from the lookup.
// `token` guards against a slow answer for an earlier choice landing late.
const _consignFxToken = { sale: 0, cp: 0 };
async function refreshConsignRate(prefix, cur, bookCode, date, onDone) {
  const row = $(`${prefix}-fx-row`), input = $(`${prefix}-fx-rate`), note = $(`${prefix}-fx-note`);
  const modalId = prefix === 'sale' ? 'record-sale' : 'consign-payment';
  const token = ++_consignFxToken[prefix === 'sale' ? 'sale' : 'cp'];
  if (!row || !input) return;
  if (cur === bookCode) { row.hidden = true; input.value = ''; input.dataset.cur = ''; onDone(); return; }
  row.hidden = false;
  $(`${prefix}-fx-from`).textContent = `1 ${cur} =`;
  $(`${prefix}-fx-to`).textContent = bookCode;
  // A rate belongs to one currency: switching currency drops the old one.
  if (input.dataset.cur !== cur) { input.value = ''; input.dataset.cur = cur; }
  if (note) { note.textContent = 'Looking up the exchange rate…'; note.classList.remove('warn'); }
  // A rate typed before the lookup answers is the user's: keep it.
  const typedBefore = input.value;
  onDone();
  const rate = await lookupConsignRate(cur, bookCode, date);
  if (token !== _consignFxToken[prefix === 'sale' ? 'sale' : 'cp']) return;
  if (rate) {
    const wasClean = !modalFieldsChanged(modalId);
    if (input.value === typedBefore) input.value = Number(rate).toFixed(4);
    rebaselineModal(modalId, wasClean);
    refreshUnsavedMarkers();
    if (note) note.textContent = prefix === 'sale'
      ? 'Looked up for the sale date. Change it if your bank used a different rate.'
      : 'Looked up for the date received. Change it to match your bank statement.';
  } else if (note) {
    note.textContent = 'Couldn’t look up a rate (offline?). Type the rate from your bank statement.';
    note.classList.add('warn');
    if (!input.value) input.focus();
  }
  onDone();
}

// The shop's last price in its own currency, from its latest sale recorded in
// that currency — a Rome shop's €20 is the useful default, not the book's
// CA$40 relabelled as euros. 0 when it has none.
function lastStoreSalePrice(s, storeId, code) {
  for (let i = (s.ledger || []).length - 1; i >= 0; i--) {
    const e = s.ledger[i];
    if (e.type === 'Sale' && !e.voided && e.storeId === storeId && e.sale && e.sale.currency === code && Number(e.sale.unitPrice) > 0) return Number(e.sale.unitPrice);
  }
  return 0;
}
function openSale(id) {
  activeId = id; const s = getState(), book = getBook(), bookCode = getBookCurrencyCode(book), st = storeById(id);
  // Each store remembers the currency it sells in (set the last time a sale
  // was recorded for it, or on Edit store), so a shop abroad opens in euros.
  const saleCode = storeSaleCurrency(st, bookCode, [bookCode, ...PICKER_CURRENCIES]);
  fillConsignCurrencySelect($('sale-cur'), bookCode, saleCode);
  $('sale-fx-row').hidden = true; $('sale-fx-rate').value = ''; $('sale-fx-rate').dataset.cur = '';
  const lastPrice = saleCode === bookCode ? book.listPrice : lastStoreSalePrice(s, id, saleCode);
  $('sale-price').value = lastPrice ? Number(lastPrice).toFixed(2) : '';
  $('sale-sname').textContent = st.name;
  // The "draft an invoice after saving" shortcut only makes sense where the
  // Invoices panel is available (publisher, single-book view).
  const invRow = $('sale-invoice-row');
  if (invRow) invRow.style.display = invoicesVisibleHere() ? '' : 'none';
  if ($('sale-makeinvoice')) $('sale-makeinvoice').checked = false;
  openM('record-sale');
  if (saleCode !== bookCode) onConsignSaleCurrencyChange();
  else updateConsignSalePreview();
}
function onConsignSaleCurrencyChange() {
  const bookCode = getBookCurrencyCode(getBook());
  refreshConsignRate('sale', $('sale-cur').value, bookCode, $('sale-date').value, updateConsignSalePreview);
}
function consignSaleFormAmounts() {
  const book = getBook(), st = storeById(activeId);
  if (!st) return null;
  return consignmentSaleAmounts({
    qty: parseInt($('sale-qty').value) || 0,
    unitPrice: parseFloat($('sale-price').value) || 0,
    commission: st.rate,
    saleCur: $('sale-cur').value,
    bookCur: getBookCurrencyCode(book),
    fxRate: parseFloat($('sale-fx-rate').value),
  });
}
function updateConsignSalePreview() {
  const el = $('sale-preview'); if (!el) return;
  const st = storeById(activeId), bookCode = getBookCurrencyCode(getBook());
  const a = consignSaleFormAmounts();
  if (!st || !a) { el.textContent = $('sale-cur').value !== bookCode ? 'Add an exchange rate to see what this is worth in ' + bookCode + '.' : ''; return; }
  if (!a.gross) { el.textContent = ''; return; }
  const qty = parseInt($('sale-qty').value) || 0;
  el.innerHTML = moveHtml([
    ...(qty > 0 && qty <= st.outstanding ? [{ label: 'On their shelf', from: st.outstanding, to: st.outstanding - qty, tone: 'sky' }] : []),
    { label: `You’re owed, after their ${st.rate}%`, text: a.sale ? `${fmt(a.sale.due, a.sale.currency)} ≈ ${fmt(a.due, bookCode)}` : fmt(a.due, bookCode), tone: 'mint' },
  ]);
}
function confirmSale() {
  const book = getBook(), cur = book.currency, st = storeById(activeId);
  const bookCode = getBookCurrencyCode(book), saleCur = $('sale-cur').value || bookCode;
  if (!validateFields([
    { id: 'sale-qty', test: v => (parseInt(v) || 0) > 0, msg: 'Enter a quantity greater than 0' },
    { id: 'sale-qty', test: v => (parseInt(v) || 0) <= st.outstanding, msg: `Only ${st.outstanding} outstanding` },
    { id: 'sale-price', test: v => (parseFloat(v) || 0) > 0, msg: 'Enter a price greater than 0' },
    ...(saleCur !== bookCode ? [{ id: 'sale-fx-rate', test: v => (parseFloat(v) || 0) > 0, msg: `Enter how many ${bookCode} one ${saleCur} is worth` }] : []),
  ])) return;
  const qty = parseInt($('sale-qty').value) || 0, date = $('sale-date').value, paid = $('sale-paid').value, notes = $('sale-notes').value.trim();
  const amounts = consignSaleFormAmounts();
  if (!amounts) return;
  // Capture before closeM clears modal state: open a prefilled invoice afterward?
  const makeInvoice = invoicesVisibleHere() && $('sale-makeinvoice') && $('sale-makeinvoice').checked;
  const invoiceStoreId = st.id;
  const pub = amounts.due;
  // Remember the store's currency for its next sale (cleared back to the
  // book's when a sale is recorded in the book's own currency).
  if (saleCur !== bookCode) st.currency = saleCur; else delete st.currency;
  // Marked paid on the spot: the money came in the currency the shop sold in.
  let payment = null;
  if (paid === 'paid') {
    const exp = expectedConsignmentPayment({ amountDue: pub, ...(amounts.sale ? { sale: amounts.sale } : {}) }, bookCode);
    const rec = consignmentPaymentRecord({ amountDue: pub, bookCur: bookCode, payCur: exp.currency, payAmount: exp.amount, fxRate: amounts.sale ? amounts.sale.rate : 1, date });
    if (rec && rec.currency !== bookCode) payment = rec;
  }
  recordStoreSale(activeBook, st.id, { qty, amountDue: pub, paid, date, notes, sale: amounts.sale || null, payment });
  closeM('record-sale'); renderStores(); renderLedger(); renderHist(); updateDash();
  showToast(amounts.sale
    ? `✓ Sale recorded — ${fmt(amounts.sale.due, amounts.sale.currency)} (≈ ${fmt(pub, cur)}) due to you`
    : `✓ Sale recorded — ${fmt(pub, cur)} due to you`);
  // Hand straight off to the invoice editor, prefilled from this store's
  // unpaid sales (which now includes the one just recorded).
  if (makeInvoice) setTimeout(() => openCreateInvoice(invoiceStoreId), 160);
}
function openRet(id) { activeId = id; $('ret-sname').textContent = storeById(id).name; openM('return'); updateReturnPreview(); }
function updateReturnPreview() {
  const el = $('ret-preview'), st = storeById(activeId), qty = parseInt($('ret-qty').value) || 0;
  if (!el || !st || qty <= 0) { if (el) el.textContent = ''; return; }
  if (qty > st.outstanding) { el.textContent = `Only ${st.outstanding} on their shelf`; return; }
  const { stock } = getState();
  el.innerHTML = moveHtml([{ label: 'On their shelf', from: st.outstanding, to: st.outstanding - qty, tone: 'sky' },
    $('ret-cond').value.startsWith('Good') ? { label: 'With you', from: stock, to: stock + qty, tone: 'mint' } : { label: 'Written off', text: `${qty} ${plural(qty, 'copy', 'copies')}`, tone: 'apricot' }]);
}
function confirmReturn() {
  const st = storeById(activeId);
  if (!validateFields([
    { id: 'ret-qty', test: v => (parseInt(v) || 0) > 0, msg: 'Enter a quantity greater than 0' },
    { id: 'ret-qty', test: v => (parseInt(v) || 0) <= st.outstanding, msg: `Only ${st.outstanding} outstanding` },
  ])) return;
  const qty = parseInt($('ret-qty').value) || 0, date = $('ret-date').value, cond = $('ret-cond').value, notes = $('ret-notes').value.trim();
  const { good } = recordStoreReturn(activeBook, st.id, { qty, date, cond, notes });
  closeM('return'); renderStores(); renderLedger(); updateDash();
  showToast(good ? `✓ ${qty} books returned to stock` : `✓ ${qty} books written off`);
}

// ── Invoice ↔ Ledger ↔ History consistency helpers ───────────────────────
// Single source of truth for keeping the three views cross-referenced. All
// operate on an in-book state `s = getState()`, so multi-book is automatic.
// invoiceId/paidState/ledgerDivergedAt stay LOCAL-ONLY. invoiceNum is the one
// exception: it is mirrored to the Google Sheet's "Invoice" column on every
// consignment row sync (see consignmentSyncPayload) so the sheet tracks renames.
// histMirrorForLedger / stampLedgerInvoiceLink / reconcileConsignmentMirrors /
// syncHistMirrorFromLedger / ledgerSaleIndexForHistMirror / consignmentSyncPayload
// are pure and live in lib/consignment.js (tested there).

// Looks ledger rows up by id in one pass, so walking an invoice's lines costs
// one scan of the ledger instead of one scan per line. Keeps the first row for
// a repeated id, exactly like the `.find` it replaces.
function ledgerById(s) {
  const map = new Map();
  for (const x of (s.ledger || [])) if (x && !map.has(x.id)) map.set(x.id, x);
  return map;
}

// Canonical "mark this sale paid": guards pending/non-voided, reduces the store's
// owed, flips ledger + hist mirror state. Returns true if it actually changed.
function settleLedgerSalePaid(s, e) {
  if (!e || e.status !== 'pending' || e.voided) return false;
  const st = (s.stores || []).find(x => x.id === e.storeId);
  if (st) st.amountOwed = roundCents(Math.max(0, (st.amountOwed || 0) - (e.amountDue || 0)));
  e.status = 'paid'; e.paid = 'paid';
  const h = histMirrorForLedger(s, e);
  if (h) h.paidState = 'paid';
  return true;
}

// Decision #1: when the last unpaid linked sale of an invoice becomes paid via
// the ledger, auto-flip the invoice to PAID. Only flips draft/sent invoices; skips
// cancelled/already-paid and invoices with zero resolvable (non-voided) sales.
function maybeAutoPayInvoiceForLedger(s, e) {
  if (!e || !e.invoiceId) return;
  const inv = (s.invoices || []).find(i => i.id === e.invoiceId);
  if (!inv || (inv.status !== 'draft' && inv.status !== 'sent')) return;
  // ⚡ Bolt Optimization: Loop fusion - Combine map, filter, and some into a single loop
  // to avoid intermediate array allocations and multiple passes over the ledger.
  let hasLinked = false;
  let allPaid = true;
  const ledger = ledgerById(s);
  for (const it of (inv.items || [])) {
    if (it._ledgerId) {
      const e = ledger.get(it._ledgerId);
      if (e && !e.voided) {
        hasLinked = true;
        if (e.status !== 'paid') {
          allPaid = false;
          break; // Early exit once an unpaid linked sale is found
        }
      }
    }
  }

  if (!hasLinked || !allPaid) return;
  inv.status = 'paid'; inv.paidAt = Date.now(); inv.paidMethod = 'Ledger';
  // Paid now, so its Stripe link must stop taking money (as applyInvoicePaid does).
  if (inv.stripe?.paymentLinkId) deactivateStripePaymentLink(inv.stripe.paymentLinkId);
}

// "Mark paid" asks what actually arrived: a shop abroad may pay in its own
// currency (or the bank may convert it), so the amount, currency and rate are
// recorded on the row and the store's owed balance clears either way.
// One form, two callers: a single ledger sale ("Mark paid" on the row) or a
// whole invoice ("✓ Mark paid" in the invoice view), whose payment is shared
// across the sales it bills.
//   { kind: 'sale', lid }            — a ledger Sale row in the current book
//   { kind: 'invoice', id, bookId }  — an invoice and the book that holds it
let _cpCtx = null;

// Everything the form needs about what is being paid, resolved fresh each
// time so a sync landing while the form is open can't leave it stale.
function consignPaymentTarget() {
  if (!_cpCtx) return null;
  if (_cpCtx.kind === 'sale') {
    const s = getState(), book = getBook(), e = s.ledger.find(x => x.id === _cpCtx.lid);
    if (!e) return null;
    const bookCode = getBookCurrencyCode(book);
    return { s, book, bookCode, rows: [e], baseDue: e.amountDue, expected: expectedConsignmentPayment(e, bookCode), name: e.storeName || '' };
  }
  const { inv, bookId, s } = invoiceHome(_cpCtx.id);
  if (!inv) return null;
  const book = BOOKS[bookId] || getBook(), bookCode = getBookCurrencyCode(book);
  const invCode = normalizeCurrencyCode(inv.currencyCode || getBookCurrencyCode({ currency: inv.currency || book.currency }), bookCode);

  // ⚡ Bolt Optimization: Loop fusion - Combine map, filter, and reduce into a single loop
  // to avoid intermediate array allocations and multiple passes over the items.
  const rows = [];
  let sumAmountDue = 0;
  const ledger = ledgerById(s);
  for (const it of (inv.items || [])) {
    if (it._ledgerId) {
      const e = ledger.get(it._ledgerId);
      if (e && e.status === 'pending' && !e.voided) {
        rows.push(e);
        sumAmountDue += (Number(e.amountDue) || 0);
      }
    }
  }

  // What the ledger expects in the book's currency: the linked sales it will
  // clear, or — with none linked — the invoice total when it's already in
  // the book's currency. Otherwise there's nothing to measure a shortfall by.
  const baseDue = rows.length ? roundCents(sumAmountDue)
    : (invCode === bookCode ? Number(inv.total) || 0 : null);
  return { s, book, bookId, bookCode, inv, rows, baseDue, expected: { currency: invCode, amount: roundCents(Number(inv.total) || 0) }, name: inv.num || '' };
}

function openConsignPayment(ctx) {
  _cpCtx = ctx;
  const t = consignPaymentTarget();
  if (!t) { _cpCtx = null; return; }
  const { bookCode, expected } = t;
  $('cp-sname').textContent = t.name;
  if (ctx.kind === 'invoice') {
    const n = t.rows.length;
    $('cp-expected').textContent = `Invoice total: ${fmt(expected.amount, expected.currency)}.` +
      (n ? ` Marks its ${n} linked sale${n === 1 ? '' : 's'} paid (${fmt(t.baseDue, bookCode)} in the ledger).` : '');
  } else {
    $('cp-expected').textContent = expected.currency !== bookCode
      ? `Owed for this sale: ${fmt(expected.amount, expected.currency)} (recorded as ${fmt(t.baseDue, bookCode)}).`
      : `Owed for this sale: ${fmt(t.baseDue, bookCode)}.`;
  }
  fillConsignCurrencySelect($('cp-cur'), bookCode, expected.currency);
  $('cp-amount').value = expected.amount.toFixed(2);
  $('cp-date').value = today();
  $('cp-fx-row').hidden = true; $('cp-fx-rate').value = ''; $('cp-fx-rate').dataset.cur = '';
  openM('consign-payment');
  onConsignPaymentCurrencyChange();
}

function markPaid(lid) {
  const e = getState().ledger.find(x => x.id === lid);
  if (!e || e.status !== 'pending' || e.voided) return;
  openConsignPayment({ kind: 'sale', lid });
}
function onConsignPaymentCurrencyChange() {
  const t = consignPaymentTarget(); if (!t) return;
  refreshConsignRate('cp', $('cp-cur').value, t.bookCode, $('cp-date').value, updateConsignPaymentPreview);
}
function consignPaymentFormRecord(t = consignPaymentTarget()) {
  if (!t) return null;
  return consignmentPaymentRecord({
    amountDue: t.baseDue == null ? 0 : t.baseDue,
    bookCur: t.bookCode,
    payCur: $('cp-cur').value,
    payAmount: parseFloat($('cp-amount').value) || 0,
    fxRate: parseFloat($('cp-fx-rate').value),
    date: $('cp-date').value,
  });
}
// With nothing to measure against (a foreign invoice with no linked sales),
// a payment can't be "short" — record it as exactly what arrived.
function withoutDifferenceIfUnmeasured(rec, t) {
  if (rec && t && t.baseDue == null) rec.difference = 0;
  return rec;
}
// "Harbour Lights owes $40.00 → $0.00": what marking these sales paid takes off
// the store's Owed figure. Only when they all belong to one store.
function consignPaymentOwedLine(t) {
  const drop = new Map();
  for (const e of t.rows) if (e.status === 'pending' && !e.voided) drop.set(e.storeId, (drop.get(e.storeId) || 0) + (Number(e.amountDue) || 0));
  if (drop.size !== 1) return '';
  const [[id, amount]] = drop;
  const st = (t.s.stores || []).find(x => x.id === id);
  if (!st) return '';
  const before = roundCents(st.amountOwed || 0);
  return `${st.name} owes ${fmt(before, t.bookCode)} → ${fmt(roundCents(Math.max(0, before - amount)), t.bookCode)}.`;
}
function updateConsignPaymentPreview() {
  const el = $('cp-preview'); if (!el) return;
  const t = consignPaymentTarget(); if (!t) return;
  const owed = consignPaymentOwedLine(t);
  const show = (text, warn = false) => { el.textContent = [owed, text].filter(Boolean).join(' '); el.classList.toggle('warn', warn); };
  const bookCode = t.bookCode;
  const rec = withoutDifferenceIfUnmeasured(consignPaymentFormRecord(t), t);
  if (!rec) { show($('cp-cur').value !== bookCode ? `Add an exchange rate to see what this is worth in ${bookCode}.` : ''); return; }
  if (!rec.amount) { show(''); return; }
  const worth = rec.currency !== bookCode ? `Worth ${fmt(rec.convertedTotal, bookCode)}. ` : '';
  // Paid in the invoice's own currency: compare with the invoice total
  // directly, so a partial payment shows in the number the shop was billed.
  if (t.inv && rec.currency === t.expected.currency) {
    const gap = roundCents(rec.amount - t.expected.amount);
    if (gap < 0) { show(`${worth}That’s ${fmt(-gap, rec.currency)} less than the invoice total. It still counts as paid in full.`, true); return; }
    if (gap > 0) { show(`${worth}That’s ${fmt(gap, rec.currency)} more than the invoice total.`); return; }
    show(`${worth}Matches the invoice total.`); return;
  }
  if (t.baseDue == null || Math.abs(rec.difference) < 0.01) { show(`${worth}${t.baseDue == null ? '' : 'Matches what’s owed.'}`.trim()); return; }
  show(rec.difference < 0
    ? `${worth}That’s ${fmt(-rec.difference, bookCode)} less than recorded — usually the exchange rate or a bank fee. It still counts as paid.`
    : `${worth}That’s ${fmt(rec.difference, bookCode)} more than recorded.`, rec.difference < 0);
}
function confirmConsignPayment() {
  const t = consignPaymentTarget();
  if (!t) { closeM('consign-payment'); return; }
  const { s, bookCode } = t, payCur = $('cp-cur').value || bookCode;
  if (!validateFields([
    { id: 'cp-amount', test: v => (parseFloat(v) || 0) > 0, msg: 'Enter the amount you received' },
    ...(payCur !== bookCode ? [{ id: 'cp-fx-rate', test: v => (parseFloat(v) || 0) > 0, msg: `Enter how many ${bookCode} one ${payCur} is worth` }] : []),
  ])) return;
  const rec = withoutDifferenceIfUnmeasured(consignPaymentFormRecord(t), t);
  if (!rec) return;
  // Only stamp a payment that tells you something the row doesn't already:
  // another currency, or a different amount than was owed.
  const worthStamping = r => r.currency !== bookCode || Math.abs(r.difference) >= 0.01;
  if (t.inv) {
    // Share it across the linked sales BEFORE settling (settling is what
    // takes them off the pending list), then settle through the one writer.
    const parts = splitConsignmentPayment(rec, t.rows);
    t.rows.forEach((e, i) => { if (worthStamping(parts[i])) e.payment = parts[i]; });
    if (rec.currency !== bookCode || Math.abs(rec.amount - t.expected.amount) >= 0.01 || rec.currency !== t.expected.currency) t.inv.payment = rec;
    applyInvoicePaid(t.inv, t.bookId, s);
    for (const e of t.rows) if (hasBackend('sheets', sheetsUrl) && e.sheetsId) {
      try { syncToSheets(consignmentSyncPayload(t.book, e)); } catch (err) { console.error(err); }
    }
    const after = _cpCtx && _cpCtx.after;
    closeM('consign-payment');
    renderInvoices(); renderStores(); renderLedger(); renderHist(); updateDash();
    // Opened from the invoice view → refresh it; from elsewhere → let that
    // screen repaint itself instead of popping the invoice open.
    if (after) after(); else viewInvoice(t.inv.id);
    showToast(rec.currency !== bookCode
      ? `✓ ${t.inv.num} paid — ${fmt(rec.amount, rec.currency)} (≈ ${fmt(rec.convertedTotal, bookCode)})`
      : `✓ ${t.inv.num} marked paid`);
    return;
  }
  const e = t.rows[0];
  // Canonical settle (reduces owed, flips ledger + hist mirror); then auto-flip
  // the invoice to paid if this was its last unpaid linked sale (decision #1).
  if (!settleLedgerSalePaid(s, e)) { closeM('consign-payment'); return; }
  if (worthStamping(rec)) e.payment = rec;
  maybeAutoPayInvoiceForLedger(s, e);
  if (hasBackend('sheets', sheetsUrl) && e.sheetsId) {
    try { syncToSheets(consignmentSyncPayload(t.book, e)); } catch (err) { console.error(err); }
  }
  closeM('consign-payment');
  renderLedger(); renderStores(); renderInvoices(); renderHist(); updateDash(); saveState(activeBook);
  showToast(rec.currency !== bookCode
    ? `✓ ${fmt(rec.amount, rec.currency)} received (≈ ${fmt(rec.convertedTotal, bookCode)}) — sale marked paid`
    : `✓ Payment of ${fmt(rec.amount, bookCode)} marked as received`);
}

async function markHistoryConsignmentPaid(num) {
  const s = getState();
  const h = s.hist.find(x => x.num === num);
  if (!h) return;
  let e = null;
  if (h.sheetsId) {
    e = s.ledger.find(x => x.type === 'Sale' && x.sheetsId === h.sheetsId);
  }
  if (!e) {
    e = s.ledger.find(x =>
      x.type === 'Sale' &&
      x.storeName === h.notes &&
      x.date === h.date &&
      (x.qty || 0) === (h.qty || 0) &&
      Math.abs((x.amountDue || 0) - (h.price * h.qty)) < 0.01
    );
  }
  if (!e) {
    showToast('Could not find corresponding consignment entry in ledger', 'err');
    return;
  }
  // markPaid opens the payment form, which is its own confirmation.
  markPaid(e.id);
}

export {
  confirmConsignPayment,
  confirmReturn,
  confirmSale,
  fillConsignCurrencySelect,
  ledgerById,
  markHistoryConsignmentPaid,
  markPaid,
  maybeAutoPayInvoiceForLedger,
  onConsignPaymentCurrencyChange,
  onConsignSaleCurrencyChange,
  openConsignPayment,
  openRet,
  openSale,
  settleLedgerSalePaid,
  updateConsignPaymentPreview,
  updateConsignSalePreview,
  updateReturnPreview,
};
