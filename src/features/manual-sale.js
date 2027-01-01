// Record a sale by hand: what the form offers, its price in the book's currency, and saving it (or sending an author's for approval).
import { _fxRateCache, fetchLiveRate } from '../core/exchange-rates.js';
import { isAuthor } from '../core/session.js';
import { activeBook, getBook, getState } from '../core/store.js';
import { bookLineHtml } from './bento.js';
import { syncPhoneSegs } from './phone-forms.js';
import { recordOrder, recordOrderPendingTransfer } from '../actions/sales-ledger.js';
import { notifyPublisherSubmission } from './sheets-bridge.js';
import { exposeToPage } from '../lib/actions.js';
import { addLog, withButtonLoading } from '../lib/busy-button.js';
import { today } from '../lib/calendar-day.js';
import { reportClientError } from '../lib/client-errors.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { orderStockPreview, orderStockPreviewCopy } from '../lib/inventory.js';
import { fieldError } from '../lib/modal.js';
import { PAYMENT_TYPE_DIRECT_TO_ARTIST, buildPaymentMeta, fmt, getBookCurrencyCode, roundCents } from '../lib/money.js';
import { isPermissionDenied } from '../lib/permission-denied.js';
import { showToast } from '../lib/toast.js';
import { screens } from '../core/screens.js';
import { cloud } from '../data/cloud.js';

let _manualFxRate = null;

export async function onManualCurrencyChange() {
  const resultSpan = $('m-fx-inline-result');
  const manualRateRow = $('m-manual-rate-row');
  const cur = $('m-price-cur').value;
  const book = getBook();
  const native = getBookCurrencyCode(book);

  if (cur === 'BOOK' || cur === native) {
    if (resultSpan) resultSpan.style.display = 'none';
    if (manualRateRow) manualRateRow.style.display = 'none';
    _manualFxRate = null;
    phint();
    return;
  }

  // Publisher only live conversion
  if (resultSpan) {
    resultSpan.style.display = 'inline';
    resultSpan.textContent = '(fetching rate...)';
    resultSpan.style.color = 'var(--os-muted)';
  }
  if (manualRateRow) manualRateRow.style.display = 'none';

  const key = `${cur}_${native}`;
  let rate = _fxRateCache[key];

  if (!rate) {
    try {
      const res = await fetchLiveRate(cur, native);
      if (res.rate) {
        rate = res.rate;
      }
    } catch (e) { }
  }

  if (rate) {
    _manualFxRate = rate;
    calcFx();
    if (manualRateRow) manualRateRow.style.display = 'none';
  } else {
    if (resultSpan) {
      resultSpan.textContent = '(rate unavailable — enter below)';
      resultSpan.style.color = 'var(--os-text-bad)';
    }
    _manualFxRate = null;
    // Show manual rate input
    if (manualRateRow) {
      manualRateRow.style.display = 'block';
      const lbl = $('m-manual-rate-label');
      const bookCurSpan = $('m-manual-rate-book-cur');
      if (lbl) lbl.textContent = `1 ${cur} =`;
      if (bookCurSpan) bookCurSpan.textContent = native;
      if ($('m-manual-rate')) { $('m-manual-rate').value = ''; $('m-manual-rate').focus(); }
    }
  }
  phint();
}

export function calcFx() {
  const resultSpan = $('m-fx-inline-result');
  if (!resultSpan || !_manualFxRate) return;

  const amt = parseFloat($('m-price').value) || 0;
  const book = getBook();
  const converted = amt * _manualFxRate;

  resultSpan.textContent = `≈ ${fmt(converted, book.currency)}`;
  resultSpan.style.color = 'var(--os-ink)';
}

export function calcManualFxRate() {
  const rateVal = parseFloat($('m-manual-rate').value);
  const resultSpan = $('m-fx-inline-result');
  if (!rateVal || rateVal <= 0) {
    _manualFxRate = null;
    if (resultSpan) { resultSpan.style.display = 'none'; }
    return;
  }
  _manualFxRate = rateVal;
  if (resultSpan) resultSpan.style.display = 'inline';
  calcFx();
  phint();
}

export function updateManualForm() {
  const book = getBook();
  if (!book) return;
  // Pre-fill price with the book's actual list price
  const priceEl = $('m-price');
  if (priceEl && priceEl.dataset.phoneBook !== activeBook) {
    priceEl.value = book.listPrice.toFixed(2);
    priceEl.dataset.phoneBook = activeBook;
  }
  // Update book context bar
  const ctxTitle = $('bc-title-man');
  if (ctxTitle) ctxTitle.textContent = book.title;

  const gExpWrap = $('g-expense-wrap');
  if (gExpWrap) gExpWrap.style.display = isAuthor() ? 'none' : 'flex';

  phint();
  if (typeof window.updateGratuitySourceHint === 'function') window.updateGratuitySourceHint();
}

// Keeps the live order-preview strip under the Manual entry form in step with
// what's typed: the order's total, what it leaves on hand, and a status pill
// when that lands low or short. The total no longer needs restating in the
// hint line — it has its own labelled figure — so the hint carries only the
// things worth reading: a discount, and the stock consequence.
export function phint() {
  const book = getBook(), h = $('m-hint');
  if (!book || !h) return;
  const p = parseFloat($('m-price').value) || 0, q = parseInt($('m-qty').value) || 1;
  let t = p * q;
  const notes = [];

  if (_manualFxRate) {
    calcFx(); // Update the inline converted value
    t = (p * _manualFxRate) * q;
  } else if (p > 0 && p < book.listPrice) {
    notes.push(`Discounted from ${book.currency}${book.listPrice}`);
  }

  const totalEl = $('m-prev-total');
  if (totalEl) totalEl.textContent = t > 0 ? fmt(t, book.currency) : '—';

  // Stock impact. Read-only: the ledger still owns stock, this only reports
  // what the order in the form would do to it.
  const s = getState();
  const preview = orderStockPreview(s ? s.stock : 0, q, book.threshold);
  const copy = orderStockPreviewCopy(preview, book.threshold);
  const line = $('man-book');
  if (line) draw(line, bookLineHtml(book, { sub: fmt(book.listPrice, book.currency), stock: preview.before, low: preview.before <= (book.threshold || 0) }));
  const beforeEl = $('m-prev-before'), afterEl = $('m-prev-after'), pillEl = $('m-prev-pill');
  if (beforeEl) beforeEl.textContent = preview.before;
  if (afterEl) afterEl.textContent = preview.displayAfter;
  if (pillEl) {
    pillEl.className = `pill ${copy.pill}`;
    pillEl.textContent = preview.level === 'idle' ? '—' : `${copy.glyph} ${preview.label}`.trim();
  }
  if (copy.note) notes.push(copy.note);

  // Amber only for the discount case — the strip itself tints for the stock
  // states, so doubling that up on the hint just adds noise.
  h.className = 'hint-text' + (notes.length && !copy.note ? ' amber' : '');
  h.textContent = notes.join(' · ');
}

// Resolves the price/fx-note/payment-meta for a manual sale in one place.
// Returns null when the price is in a foreign currency but no exchange rate
// has been entered yet — the caller treats that as a validation failure.
function resolveManualSalePricing(book, qty, rawPrice, cur) {
  const native = getBookCurrencyCode(book);
  const isForeignCurrency = cur !== 'BOOK' && cur !== native;
  if (!isForeignCurrency) {
    return { price: rawPrice, fxNote: '', payment: buildPaymentMeta({ book, qty, unitPrice: rawPrice }) };
  }
  if (!_manualFxRate) return null;
  const price = rawPrice * _manualFxRate;
  const fxNote = `Paid ${cur} ${rawPrice.toFixed(2)} @ ${_manualFxRate.toFixed(4)}`;
  const payment = buildPaymentMeta({ book, qty, unitPrice: price, fxEnabled: true, fxCur: cur, fxAmt: roundCents(rawPrice * qty), fxRate: _manualFxRate });
  return { price, fxNote, payment };
}

// Author queue route for submitManual(): submits the sale for publisher
// approval instead of recording it directly.
async function submitManualAuthorRoute(entryPayload, directToArtist, book, num, qty, price, paymentType) {
  try {
    await cloud.submitActivity(activeBook, 'sales', entryPayload);
    addLog('log-manual', `${num}: -${qty} @ ${fmt(price, book.currency)} — (Submitted)`, 'warn');
    const isArtistPayment = directToArtist;
    const notifyKind = isArtistPayment ? 'Artist Payment Approval' : 'Sale';
    const baseSummary = `${num}: -${qty} @ ${fmt(price, book.currency)}${paymentType ? ' · ' + paymentType : ''}`;
    const notifySummary = isArtistPayment
      ? `ACTION REQUIRED — artist payment of ${fmt(qty * price, book.currency)} awaiting your approval. ${baseSummary}`
      : baseSummary;
    notifyPublisherSubmission(notifyKind, entryPayload, notifySummary);

    if (isArtistPayment) {
      showToast('⏳ Order submitted — you will owe a transfer to the publisher upon approval', 'warn');
    } else {
      showToast('✓ Order submitted for approval');
    }

    // Update UI so the "Amount Owed" banner updates immediately
    screens.updateDash();

  } catch (e) {
    console.error("Submission error:", e);
    reportClientError('submit-sale-failed', e && e.message, { stack: e && e.stack });
    showToast(isPermissionDenied(e)
      ? '⚠ Permission denied — this book is not linked to your account. Nothing was submitted.'
      : '⚠ Could not submit the order — nothing was recorded. Check your connection and try again.', 'err', 6000);
  }
}

// Publisher direct route for submitManual(): records the sale straight into
// the ledger (or the artist-transfer queue) instead of going through approval.
function submitManualPublisherRoute(directToArtist, num, chan, qty, price, book, fullNotes, fxNote, payment) {
  if (directToArtist) {
    recordOrderPendingTransfer(num, chan, qty, price, fullNotes, payment);
    addLog('log-manual', `${num}: -${qty} @ ${fmt(price, book.currency)} — ⏳ awaiting artist transfer`, 'warn');
    showToast('⏳ Order logged — awaiting artist transfer to publisher');
  } else {
    recordOrder(num, chan, qty, price, fullNotes, payment);
    addLog('log-manual', `${num}: -${qty} @ ${fmt(price, book.currency)}${fxNote ? ' (' + fxNote + ')' : ''} → ${getState().stock} remaining`, 'ok');
    if (getState().stock <= book.threshold) addLog('log-manual', '⚠ Below threshold!', 'warn');
    showToast('✓ Order saved · syncing to Sheets…');
  }
}

export async function submitManual(ev) {
  return withButtonLoading(ev, 'Saving…', async () => {
    const book = getBook(), qty = parseInt($('m-qty').value) || 1;
    const typedPrice = parseFloat($('m-price').value);
    const rawPrice = Number.isFinite(typedPrice) ? typedPrice : book.listPrice;
    if (qty < 1 || rawPrice < 0) {
      showToast('⚠ Quantity must be at least 1 and price cannot be negative', 'warn');
      return;
    }
    const num = $('m-num').value.trim() || 'MAN-' + Date.now(), chan = $('m-chan').value, notes = $('m-notes').value.trim();
    const paymentType = $('m-payment-type').value;
    if (!paymentType) {
      // The error goes under the field, where a phone shows tap buttons in place
      // of the (hidden) dropdown — reddening the dropdown alone showed nothing there.
      const select = $('m-payment-type');
      fieldError('m-payment-type', 'Pick who got the money');
      const target = select.offsetParent ? select : select.nextElementSibling?.querySelector?.('.phone-seg-opt');
      (target || select).focus();
      showToast('⚠ Please select a payment type', 'warn');
      return;
    }

    const cur = $('m-price-cur').value;
    const pricing = resolveManualSalePricing(book, qty, rawPrice, cur);
    if (!pricing) {
      showToast('⚠ Enter an exchange rate to convert this currency', 'warn');
      if ($('m-manual-rate')) $('m-manual-rate').focus();
      return;
    }
    const { price, fxNote, payment } = pricing;

    const fullNotes = [notes, fxNote, paymentType].filter(Boolean).join(' · ');

    // Create standard entry payload. `directToArtist` is the structured flag used
    // for detection (isDirectToArtistSale); paymentType is kept for display/back-compat.
    const directToArtist = paymentType === PAYMENT_TYPE_DIRECT_TO_ARTIST;
    const entryPayload = { num, chan, qty, price, notes: fullNotes, payment, paymentType, directToArtist, date: today(), id: Date.now() };

    if (isAuthor()) {
      await submitManualAuthorRoute(entryPayload, directToArtist, book, num, qty, price, paymentType);
    } else {
      submitManualPublisherRoute(directToArtist, num, chan, qty, price, book, fullNotes, fxNote, payment);
    }

    $('m-num').value = ''; $('m-qty').value = '1';
    $('m-price').value = book.listPrice.toFixed(2);
    $('m-notes').value = ''; $('m-payment-type').value = ''; $('m-hint').textContent = ''; syncPhoneSegs();
    $('m-price-cur').value = 'BOOK';
    onManualCurrencyChange(); // reset fx logic
  });
}

/** Let the page's buttons reach this. */
export function startManualSale() {
  exposeToPage({ onManualCurrencyChange, calcFx, calcManualFxRate, submitManual });
}
