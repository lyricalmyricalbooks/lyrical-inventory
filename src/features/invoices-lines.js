// The lines of the invoice being written, its discount, and what it adds up to.
import { activeBook, BOOK_LIST, BOOKS, getBook } from '../core/store.js';
import { isTestBookId } from '../core/test-books.js';
import { now, on } from '../lib/actions.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import {
  clampPercent, computeInvoiceTotals, deriveInvoiceBookIds, invoiceLineAmount, invoiceLineGross, lineItemBookId,
  parseDiscountEntry,
} from '../lib/invoices.js';
import { fmt, getBookCurrencyCode, getSym } from '../lib/money.js';
import { isTestBook } from '../lib/test-book.js';
import { showToast } from '../lib/toast.js';
import { getInvoiceCurrency, refreshAutoInvoiceNumber } from './invoices-numbers.js';
import { openInvoice } from './invoices-state.js';

export function addInvoiceItem(description = '', qty = 1, unitPrice = 0) {
  // A new line bills the book issuing the invoice until the publisher says
  // otherwise, which is the common case and keeps the picker from starting blank.
  openInvoice.writing.items.push({ description, qty, unitPrice, discountPct: 0, bookId: openInvoice.writing.ownerBookId || activeBook });
  renderInvoiceItems();
  recalcInvoiceTotals();
}

export function removeInvoiceItem(idx) {
  openInvoice.writing.items.splice(idx, 1);
  renderInvoiceItems();
  recalcInvoiceTotals();
}

export function updateInvoiceItem(idx, field, value) {
  const it = openInvoice.writing.items[idx]; if (!it) return;
  if (field === 'description') it.description = value;
  else if (field === 'bookId') {
    it.bookId = value || null;
    // Picking a title on a line that has no price yet fills in that book's
    // list price (and its name, if the line is blank) — as long as the book is
    // priced in the invoice's currency, so a CA$ price never lands on a € bill.
    if (fillInvoiceLineFromBook(it)) { renderInvoiceItems(); recalcInvoiceTotals(); refreshAutoInvoiceNumber(); return; }
  }
  else if (field === 'discountPct') it.discountPct = clampPercent(value);
  // A negative quantity or price would quietly turn the invoice into a credit.
  else it[field] = Math.max(0, parseFloat(value) || 0);
  // Re-render only the amount cell for performance
  const row = document.querySelector(`#inv-items-body [data-i="${idx}"]`);
  const amtEl = row && row.querySelector('.inv-item-amt');
  if (amtEl) amtEl.textContent = fmt(invoiceLineAmount(it), getSym(getInvoiceCurrency()));
  const wasEl = row && row.querySelector('.inv-item-was');
  if (wasEl) wasEl.textContent = clampPercent(it.discountPct) > 0 ? fmt(invoiceLineGross(it), getSym(getInvoiceCurrency())) : '';
  // Which titles the invoice covers follows the picker and the descriptions, so
  // keep the "filed under" line — and the invoice number — honest as they change.
  if (field === 'description' || field === 'bookId') {
    renderInvoiceBooksHint();
    refreshAutoInvoiceNumber();
  }
  recalcInvoiceTotals();
}

function fillInvoiceLineFromBook(it) {
  if (!it || !it.bookId || (Number(it.unitPrice) || 0) > 0) return false;
  const book = BOOKS[it.bookId];
  const price = Number(book && book.listPrice) || 0;
  if (!book || price <= 0) return false;
  if (getBookCurrencyCode(book) !== getInvoiceCurrency()) return false;
  it.unitPrice = price;
  if (!String(it.description || '').trim()) it.description = book.title || '';
  showToast(`Filled in the list price of ${book.title || 'that title'}`, 'ok', 1800);
  return true;
}

// The titles a line item can be billed against. Test books never appear — an
// invoice is a real document going to a real shop.
export function invoiceBookOptions() {
  return BOOK_LIST.filter(b => b && b.id && !isTestBook(b) && !isTestBookId(b.id));
}

export function renderInvoiceItems() {
  const body = $('inv-items-body'), code = getInvoiceCurrency(), cur = getSym(code);
  renderInvoiceAddBookChips();
  if (!openInvoice.writing.items.length) {
    draw(body, `<div class="inv-lines-empty">Nothing on this invoice yet — tap one of your books below, or <strong>+ Add a blank line</strong>.</div>`);
    renderInvoiceBooksHint();
    return;
  }
  const ownerBookId = openInvoice.writing.ownerBookId || activeBook;
  const books = invoiceBookOptions();
  draw(body, openInvoice.writing.items.map((it, i) => {
    // Show what the line is actually billed against, whether that was picked
    // outright or read from the description, so the row and the invoice's
    // filing always agree. A line pointing at a title that is no longer on the
    // shelf falls back to the issuing book — and is rewritten to match, so the
    // dropdown can never display one title while the invoice files under another.
    let selected = lineItemBookId(it, ownerBookId, books);
    if (!books.some(b => b.id === selected)) { selected = ownerBookId; it.bookId = ownerBookId; }
    const opts = books.map(b => `<option value="${escapeHtml(b.id)}"${b.id === selected ? ' selected' : ''}>${escapeHtml(b.title)}</option>`).join('');
    const pct = clampPercent(it.discountPct);
    return `<div class="inv-item-row" data-i="${i}" ${on.keydown('onInvoiceLineKey', now('event'), i)}>
    <div class="inv-item-top">
      <span class="inv-item-num" aria-hidden="true">${i + 1}</span>
      <label class="inv-item-field"><span class="inv-item-lbl">Book</span><select class="inv-item-book" data-f="bookId" title="Which title this line bills for" ${on.change('updateInvoiceItem', i, 'bookId', now('value'))}>${opts}</select></label>
      <button type="button" class="inv-item-remove" ${on.click('removeInvoiceItem', i)} title="Remove this line" aria-label="Remove line ${i + 1}">×</button>
    </div>
    <label class="inv-item-field inv-item-desc"><span class="inv-item-lbl">Description (printed on the invoice)</span><input type="text" data-f="description" value="${escapeHtml(it.description || '')}" placeholder="e.g. ${escapeHtml(getBook().title || '')} — consignment sale, Sept 2026" ${on.input('updateInvoiceItem', i, 'description', now('value'))}></label>
    <div class="inv-item-nums">
      <label class="inv-item-field"><span class="inv-item-lbl">Copies</span><input class="num" type="number" data-f="qty" min="0" step="1" inputmode="numeric" value="${Number(it.qty) || 0}" ${on.focus('$select')} ${on.input('updateInvoiceItem', i, 'qty', now('value'))}></label>
      <label class="inv-item-field"><span class="inv-item-lbl">Price each</span><span class="inv-item-prefix"><i>${escapeHtml(cur)}</i><input class="num" type="number" data-f="unitPrice" min="0" step="0.01" inputmode="decimal" value="${(Number(it.unitPrice) || 0).toFixed(2)}" ${on.focus('$select')} ${on.input('updateInvoiceItem', i, 'unitPrice', now('value'))}></span></label>
      <label class="inv-item-field" title="A percentage off this one line — e.g. 40 for a trade discount"><span class="inv-item-lbl">Discount</span><span class="inv-item-suffix"><input class="num inv-item-disc" type="text" data-f="discountPct" inputmode="decimal" autocomplete="off" placeholder="0" value="${pct > 0 ? pct : ''}" ${on.focus('$select')} ${on.input('updateInvoiceItem', i, 'discountPct', now('value'))}><i>%</i></span></label>
      <div class="inv-item-field inv-item-total"><span class="inv-item-lbl">Line total</span><span class="inv-item-amt">${escapeHtml(fmt(invoiceLineAmount(it), cur))}</span><span class="inv-item-was" aria-label="Before the line discount">${pct > 0 ? escapeHtml(fmt(invoiceLineGross(it), cur)) : ''}</span></div>
    </div>
  </div>`;
  }).join(''));
  renderInvoiceBooksHint();
}

// One button per book: tap it and a line for that title appears with its
// list price already filled in (when the book is priced in this invoice's
// currency), ready for the number of copies.
function renderInvoiceAddBookChips() {
  const wrap = $('inv-add-book-chips');
  if (!wrap) return;
  const books = invoiceBookOptions();
  if (!books.length) { wrap.innerHTML = ''; return; }
  draw(wrap, `<span class="inv-chip-row-label">Add a book</span>` + books.map(b =>
    `<button type="button" class="preset-chip-btn inv-chip" ${on.click('addInvoiceBookLine', String(b.id))}>+ ${escapeHtml(b.title)}</button>`).join(''));
}

export function addInvoiceBookLine(bookId) {
  if (!openInvoice.writing) return;
  const book = BOOKS[bookId];
  const it = { description: (book && book.title) || '', qty: 1, unitPrice: 0, discountPct: 0, bookId };
  const price = Number(book && book.listPrice) || 0;
  if (book && price > 0 && getBookCurrencyCode(book) === getInvoiceCurrency()) it.unitPrice = price;
  // A single untouched blank line (the one a new invoice starts with) is
  // replaced rather than left sitting empty above the book that was picked.
  const only = openInvoice.writing.items.length === 1 ? openInvoice.writing.items[0] : null;
  if (only && !String(only.description || '').trim() && !(Number(only.unitPrice) > 0) && !only._ledgerId) openInvoice.writing.items = [];
  openInvoice.writing.items.push(it);
  renderInvoiceItems();
  recalcInvoiceTotals();
  refreshAutoInvoiceNumber();
  focusLastInvoiceLine(it.unitPrice > 0 ? 'qty' : 'unitPrice');
}

export function focusLastInvoiceLine(field) {
  const rows = document.querySelectorAll('#inv-items-body .inv-item-row');
  const el = rows.length && rows[rows.length - 1].querySelector(`[data-f="${field}"]`);
  if (el) { try { el.focus(); el.scrollIntoView({ block: 'nearest' }); } catch { /* focus is a nicety */ } }
}

// Enter in a line's last box starts the next line, so a run of titles can be
// typed without reaching for the mouse.
export function onInvoiceLineKey(ev, idx) {
  if (ev.key !== 'Enter' || ev.target.tagName !== 'INPUT') return;
  ev.preventDefault();
  if (idx === openInvoice.writing.items.length - 1) { addInvoiceItem(); focusLastInvoiceLine('description'); return; }
  const next = document.querySelector(`#inv-items-body [data-i="${idx + 1}"] [data-f="description"]`);
  if (next) next.focus();
}

// Say out loud which titles this invoice will be filed under. A line item is
// matched to a title either because it was imported from that book's sales or
// because its description names the book — so if a hand-typed line spells a
// title differently, the publisher sees the omission here rather than
// discovering later that the invoice is missing from one of its books.
function renderInvoiceBooksHint() {
  const el = $('inv-books-hint');
  if (!el || !openInvoice.writing) return;
  const ownerBookId = openInvoice.writing.ownerBookId || activeBook;
  const ids = deriveInvoiceBookIds({ items: openInvoice.writing.items }, ownerBookId, BOOK_LIST);
  const titles = ids.map(id => (BOOKS[id] || {}).title).filter(Boolean);
  if (titles.length <= 1) {
    draw(el, `Filed under <strong>${escapeHtml(titles[0] || (getBook().title || 'this title'))}</strong>. Set a line's <em>Title</em> to bill another book on this same invoice.`);
    return;
  }
  draw(el, `Filed under <strong>${titles.map(escapeHtml).join('</strong>, <strong>')}</strong> — this invoice appears in each of those titles' Invoices lists, and is numbered for the business rather than one title.`);
}

// ── the invoice-wide discount ───────────────────────────────────────────
// One box and a %/amount toggle. Switching the toggle keeps the number that
// was typed and reads it the other way — someone who typed 15 with the toggle
// on € almost always meant 15%, not "convert €15 into a percentage".
function getInvoiceDiscountType() {
  return $('inv-discount-type')?.value === 'flat' ? 'flat' : 'percent';
}

export function setInvoiceDiscountUI(type, value) {
  const t = type === 'flat' ? 'flat' : 'percent';
  $('inv-discount-type').value = t;
  const n = Number(value) || 0;
  $('inv-discount-input').value = n > 0 ? String(parseFloat(n.toFixed(2))) : '';
  syncInvoiceDiscountControls();
}

function syncInvoiceDiscountControls() {
  const t = getInvoiceDiscountType();
  for (const [id, on] of /** @type {Array<[string, boolean]>} */ ([['inv-disc-mode-percent', t === 'percent'], ['inv-disc-mode-flat', t === 'flat']])) {
    const btn = $(id);
    if (!btn) continue;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-checked', on ? 'true' : 'false');
  }
  const input = $('inv-discount-input');
  if (input) {
    input.placeholder = t === 'percent' ? 'e.g. 15' : 'e.g. 10.00';
    input.setAttribute('aria-label', t === 'percent' ? 'Discount, in percent' : 'Discount, as an amount');
  }
  const { value } = parseDiscountEntry(input ? input.value : '', t);
  document.querySelectorAll('#m-invoice-edit [data-disc-pct]').forEach(btn => {
    const pct = Number(btn.dataset.discPct);
    const on = pct === 0 ? !(value > 0) : (t === 'percent' && value === pct);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

export function onDiscountTypeChange(type) {
  const next = type === 'flat' || type === 'percent' ? type : (getInvoiceDiscountType() === 'flat' ? 'percent' : 'flat');
  $('inv-discount-type').value = next;
  const input = $('inv-discount-input');
  // Strip a symbol the other mode left behind ("15%" → "15") so the box shows
  // a plain number in the mode that is now selected.
  if (input && input.value.trim()) {
    const { value } = parseDiscountEntry(input.value, next);
    input.value = value > 0 ? String(value) : '';
  }
  syncInvoiceDiscountControls();
  recalcInvoiceTotals();
}

export function onDiscountInput() {
  const input = $('inv-discount-input');
  const parsed = parseDiscountEntry(input.value, getInvoiceDiscountType());
  // "15%" or "€10" typed into the box flips the toggle to match.
  if (parsed.explicit && parsed.type !== getInvoiceDiscountType()) $('inv-discount-type').value = parsed.type;
  syncInvoiceDiscountControls();
  recalcInvoiceTotals();
}

export function applyDiscountPreset(pct) {
  setInvoiceDiscountUI('percent', pct);
  recalcInvoiceTotals();
}

// Say in money what the discount takes off, so a percentage is never a guess.
function renderInvoiceDiscountReadout(totals, cur) {
  const el = $('inv-disc-readout');
  if (!el) return;
  const input = $('inv-discount-input');
  const entered = parseDiscountEntry(input ? input.value : '', totals.discountType).value;
  el.classList.remove('is-warn');
  if (!(entered > 0)) { el.textContent = ''; return; }
  if (totals.subtotal <= 0) {
    el.textContent = 'Add a line with a price and the discount will be worked out here.';
    return;
  }
  if (totals.discountType === 'percent') {
    const capped = entered > 100 ? ' (a discount can go up to 100%)' : '';
    draw(el, `${escapeHtml(String(totals.discountRate))}% off ${escapeHtml(fmt(totals.subtotal, cur))} takes off <strong>${escapeHtml(fmt(totals.discount, cur))}</strong> — leaving ${escapeHtml(fmt(totals.subtotal - totals.discount, cur))} before tax${escapeHtml(capped)}.`);
    if (capped) el.classList.add('is-warn');
    return;
  }
  const pct = totals.subtotal > 0 ? (totals.discount / totals.subtotal) * 100 : 0;
  if (entered > totals.subtotal) {
    draw(el, `That's more than the ${escapeHtml(fmt(totals.subtotal, cur))} being billed, so it's held at <strong>${escapeHtml(fmt(totals.discount, cur))}</strong> (100% off).`);
    el.classList.add('is-warn');
    return;
  }
  draw(el, `Takes off <strong>${escapeHtml(fmt(totals.discount, cur))}</strong> — about ${escapeHtml(String(parseFloat(pct.toFixed(1))))}% of ${escapeHtml(fmt(totals.subtotal, cur))}.`);
}

export function recalcInvoiceTotals() {
  const cur = getSym(getInvoiceCurrency());
  const type = getInvoiceDiscountType();
  const entry = parseDiscountEntry($('inv-discount-input') ? $('inv-discount-input').value : '', type);
  const totals = computeInvoiceTotals({
    items: openInvoice.writing.items,
    discountType: entry.type,
    discountValue: entry.value,
    taxRate: $('inv-tax').value,
  });

  $('inv-sub-val').textContent = fmt(totals.subtotal, cur);
  $('inv-disc-val').textContent = totals.discount ? '−' + fmt(totals.discount, cur) : fmt(0, cur);
  $('inv-tax-val').textContent = fmt(totals.tax, cur);
  $('inv-total-val').textContent = fmt(totals.total, cur);
  renderInvoiceDiscountReadout(totals, cur);

  return totals;
}
