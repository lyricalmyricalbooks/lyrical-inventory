// The register: the Point of Sale tab and Fair Mode on a phone. The cart and
// its per-line price overrides, the currency it charges in and the exchange
// rates behind that, the payment QR for the exact amount owed, checkout and
// the receipt, and Fair Mode's one-tap charge, undo, today's sales and the
// end-of-day summary.
//
// posCart is exported as a live binding for pos-books.js; only this module
// reassigns it.
import { posExtraBooks, saveCatalogWithDeletions } from '../core/catalogue.js';
import { updateHeader } from '../core/navigation.js';
import { screens } from '../core/screens.js';
import { storageSet, writeJson } from '../data/device.js';
import { registerActions } from '../lib/actions.js';
import { bareIsbn } from '../lib/app-search.js';
import { bookForCode, cameraScanSupported, openCameraScanner } from '../lib/barcode-scan.js';
import { $ } from '../lib/dom.js';
import { FAIR_UNDO_MS, keepScreenAwake, rememberMethod, removeRegisterSale, soldLabel, undoOpen } from '../lib/fair-mode.js';
import { closeM, openM } from '../lib/modal.js';
import { roundCents } from '../lib/money.js';
import { showToast } from '../lib/toast.js';
import { buildPOSCartRows } from './pos-cart.js';
import { voidRegisterSale } from './pos-fair-day.js';
import { fairPaintCharge } from './pos-fair.js';
import { _getPosDefaultCurrency, FAIR_CURRENCY_KEY, loadPosExchangeRates, POS_CURRENCY_KEY } from './pos-money.js';
import { posSyncPaymentSeg, renderPOS } from './pos-page.js';
import { _posPriceModalKeys } from './pos-price.js';
import { posPreparePendingSale } from './pos-sale.js';
import { fairHere, posBooksMap, till } from './pos-state.js';

export {
  figuresReady, recordRegisterLine, repaintAfterSale, _posItemToManualPayload, posPreparePendingSale, posCheckout,
  posConfirmSale, posPrintReceipt,
} from './pos-sale.js';
export { fairHere, posBooksMap, posResolveBook, isPosOnlyBook, till } from './pos-state.js';
export { registerBooks, buildPOSCartRows, posBaseUnit, posOnHandFor, posStockLines } from './pos-cart.js';
export {
  posCadRate, currencyToCode, convertCurrency, _getPosDefaultCurrency, codeToSymbol, getPOSCurrencies,
  loadPosExchangeRates, posFormat, savePosExchangeRates,
} from './pos-money.js';
export { renderPOS, posSyncPaymentSeg } from './pos-page.js';
export { _showPosQR, copyPosQRLink, downloadPosQR, posGenerateSaleQR, posGenerateLineQR, posSaleLink } from './pos-codes.js';
export { fairTodaySales, fairTotalsText } from './pos-fair.js';
export { renderPOSFxStatus, openPosPriceModal, posPriceQuick, posPricePreview, savePosPrice, posResetPrice, posSetLinePrice, posConfigureRates } from './pos-price.js';
export { fairOpenToday, fairVoidSale, fairSetName, fairTileNoneLeft, fairOpenSummary, fairShareSummary, fairSummaryData } from './pos-fair-day.js';

export function posSearchFilter(val) {
  till.search = (val || '').toLowerCase().trim();
  renderPOS();
}

// A scanned or typed barcode: the book whose ISBN it is goes into the sale
// (one copy), and the search clears for the next scan. Returns the book, or
// null when no single book has that ISBN.
export function posAddByCode(code) {
  const book = bookForCode(code, posBooksMap());
  const searchEl = $('pos-search-input');
  if (!book) {
    if (searchEl) searchEl.value = String(code || '');
    posSearchFilter(code);
    showToast(`No book has the ISBN ${bareIsbn(code)}. Add it to the book's details to scan it next time.`, 'warn', 6000);
    return null;
  }
  if (searchEl) searchEl.value = '';
  till.search = '';
  posUpdateQty(book.id, 1);
  showToast(`Added ${book.title || 'the book'} (${till.cart[book.id]} in this sale)`, 'ok', 2500);
  return book;
}

// A barcode scanner plugged into the device types the code and presses
// Enter in the search box.
function _posSearchEnter(e) {
  if (e.key !== 'Enter' || e.ctrlKey || e.metaKey || e.target?.id !== 'pos-search-input') return;
  const code = bareIsbn(e.target.value);
  if (code.length < 8 || !bookForCode(code, posBooksMap())) return;
  e.preventDefault();
  posAddByCode(code);
}

function posScanBarcode() {
  openCameraScanner({
    title: 'Scan a book into the sale',
    onCode: posAddByCode,
    onError: msg => showToast(msg, 'warn', 6000),
  });
}

// ── #2: POS keyboard shortcuts ─────────────────────────────────────────
// /         → focus POS search input
// Escape    → clear and blur POS search
// Ctrl+Enter → trigger checkout
function _posKeyboardShortcuts(e) {
  // Only apply shortcuts when on the POS tab
  const posPanel = $('tab-pos');
  if (!posPanel || posPanel.style.display === 'none') return;
  // Don't intercept when focused inside a modal or form input
  const tag = (document.activeElement || {}).tagName || '';
  const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  const inModal = document.activeElement && document.activeElement.closest('.modal, .overlay');

  const searchEl = $('pos-search-input');

  // / → focus search (only when not already in an input)
  if (e.key === '/' && !inInput && !inModal) {
    e.preventDefault();
    if (searchEl) { searchEl.focus(); searchEl.select(); }
    return;
  }

  // Escape → clear search (only when search box is focused or has a query)
  if (e.key === 'Escape' && !inModal) {
    if (searchEl && (document.activeElement === searchEl || till.search)) {
      e.preventDefault();
      searchEl.value = '';
      till.search = '';
      searchEl.blur();
      renderPOS();
    }
    return;
  }

  // Ctrl+Enter / Cmd+Enter → checkout
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !inModal) {
    e.preventDefault();
    if (typeof window.posCheckout === 'function') window.posCheckout();
    return;
  }
}

export function fairOpenCharge() {
  const rows = buildPOSCartRows();
  if (!rows.length) return;
  const printed = $('fm-qr-offline');
  if (printed) printed.hidden = true;
  fairPaintCharge(rows, $('pos-total')?.textContent || '');
  openM('fair-charge');
}

// Online only: show the Stripe code, and let the seller record the sale from
// that same screen once the customer's phone says paid.
export async function fairShowQR() {
  // No signal: a payment link can't be made, so point to the printed code.
  if (navigator.onLine === false) { fairShowPrintedQr(); return; }
  closeM('fair-charge');
  const paid = $('pos-qr-record');
  if (paid) paid.hidden = false;
  await window.posGenerateSaleQR();
  // One bar of signal can still fail to reach Stripe: fall back the same way.
  if ($('m-pos-qr')?.style.display !== 'flex') {
    if (paid) paid.hidden = true;
    window.fairOpenCharge();
    fairShowPrintedQr();
  }
}

function fairShowPrintedQr() {
  const box = $('fm-qr-offline');
  if (!box) return;
  box.hidden = false;
  box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

let _fairSaving = false;

export async function fairCharge(method, { printedQr = false } = {}) {
  if (_fairSaving) return;
  if (!buildPOSCartRows().length) return;
  _fairSaving = true;
  try {
    const select = $('pos-payment-method');
    if (select) select.value = method;
    posSyncPaymentSeg();
    rememberMethod(method);
    if (!posPreparePendingSale()) return;
    // Paid on the printed code with no signal: nothing links it to a Stripe
    // payment yet, so the sale says to check it arrived.
    if (printedQr) till.pending.method = 'Stripe QR (printed code, check it arrived in Stripe)';
    // Name the fair on every sale row, so History and the sheet say where.
    const fair = fairHere();
    if (fair) till.pending.method = `${till.pending.method} · ${fair.name}`;
    const totalText = till.pending.comp ? 'no charge' : till.pending.totalCharged;
    const count = till.pending.rows.reduce((n, row) => n + row.qty, 0);
    closeM('fair-charge');
    if ($('m-pos-qr')?.style.display === 'flex') closeM('pos-qr');
    const paid = $('pos-qr-record');
    if (paid) paid.hidden = true;
    const printed = $('fm-qr-offline');
    if (printed) printed.hidden = true;
    // posConfirmSale takes the pending sale, clears the cart and frees its own
    // guard before its first await, so the next customer can be charged now.
    // Holding this guard over the guest-title cloud save (which can hang on a
    // dropped connection) left the payment buttons dead.
    const recorded = window.posConfirmSale();
    _fairSaving = false;
    fairShowUndo(soldLabel(count, totalText));
    await recorded;
  } finally {
    _fairSaving = false;
  }
}

function fairShowUndo(text) {
  const bar = $('fm-undo');
  if (!bar) return;
  $('fm-undo-text').textContent = text;
  const btn = $('fm-undo-btn');
  if (btn) btn.disabled = false;
  bar.hidden = false;
  clearTimeout(bar._t);
  bar._t = setTimeout(() => { bar.hidden = true; }, FAIR_UNDO_MS);
}

export async function fairUndoLastSale() {
  const sale = till.lastSale;
  const bar = $('fm-undo');
  if (!sale || !undoOpen(sale.at)) { if (bar) bar.hidden = true; return; }
  till.lastSale = null;
  const btn = $('fm-undo-btn');
  if (btn) btn.disabled = true;
  const undone = voidRegisterSale(sale.saleNum, sale.bookIds, 'Undone at the register');
  if (sale.posOnly.length) {
    // The POS-only tally is written after the sale; take it back only once
    // that write has landed, so the two can't cross.
    try { await sale.tail; } catch (_) { /* tally never landed */ }
    if (sale.tallied) {
      for (const line of sale.posOnly) {
        const pb = posExtraBooks[line.id];
        if (!pb) continue;
        // A sale logged for Today comes out with its log entry; one tallied
        // before the log existed is taken back from the counts alone.
        if (!removeRegisterSale(pb, sale.saleNum)) {
          pb.sold = Math.max(0, (pb.sold || 0) - line.qty);
          pb.revenue = Math.max(0, roundCents((pb.revenue || 0) - line.qty * line.unit));
        }
      }
      try { await saveCatalogWithDeletions(); } catch (e) { console.warn('POS-only undo save failed', e); }
    }
  }
  if (bar) bar.hidden = true;
  renderPOS();
  screens.renderHist();
  screens.updateDash();
  if (typeof window.renderAllOverview === 'function') window.renderAllOverview();
  updateHeader();
  showToast(undone || sale.posOnly.length ? '↩ Sale undone — books back in stock' : 'That sale was already undone', undone || sale.posOnly.length ? 'ok' : 'warn');
}

// Screen stays on while the register is open on a phone.
// var: tab switches can run before this line is reached during start-up.
var _fairReleaseWake = null;

export function fairSetAwake(on) {
  if (on && !_fairReleaseWake && window.matchMedia?.('(max-width: 768px)').matches) _fairReleaseWake = keepScreenAwake();
  if (!on && _fairReleaseWake) { _fairReleaseWake(); _fairReleaseWake = null; }
}

// Phone: big payment buttons that drive the existing <select>, which stays the
// single source of truth read by posCheckout().
export function posPickPayment(value) {
  const select = $('pos-payment-method');
  if (!select) return;
  select.value = value;
  posSyncPaymentSeg();
}

export function posMobileView(view, scroll = true) {
  if (view !== 'books' && view !== 'checkout') return;
  const layout = document.querySelector('#pos-subpanel-register .pos-layout');
  if (!layout) return;
  layout.dataset.mobileView = view;
  ['books', 'checkout'].forEach((step) => {
    const tab = $(`pos-mobile-${step}-tab`);
    if (!tab) return;
    const selected = step === view;
    tab.classList.toggle('active', selected);
    tab.setAttribute('aria-pressed', String(selected));
  });
  if (scroll && window.matchMedia('(max-width: 768px)').matches) {
    document.querySelector('.pos-mobile-steps')?.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }
}

export function posUpdateQty(bookId, delta) {
  till.cart[bookId] = Math.max(0, (till.cart[bookId] || 0) + delta);
  if (till.cart[bookId] === 0) { delete till.cart[bookId]; delete till.prices[bookId]; }
  renderPOS();
}

export function posRemoveItem(bookId) {
  delete till.cart[bookId];
  delete till.prices[bookId];
  renderPOS();
}

export function posSetCurrency(code) {
  till.currency = code || till.currency;
  const plan = fairHere()?.plan;
  if (plan) writeJson(FAIR_CURRENCY_KEY, { fair: plan.id, plan: plan.currency, code: till.currency });
  else storageSet(POS_CURRENCY_KEY, till.currency);
  renderPOS();
}

export function fairSetCurrency(code) {
  window.posSetCurrency(code);
  showToast(`Prices now shown and charged in ${till.currency}`, 'ok');
}
;

// Called once at start-up: loads this device's saved exchange rates and installs the register's
// keyboard shortcuts.
export function initPos() {
  till.currency = _getPosDefaultCurrency();
  till.rates = loadPosExchangeRates();
  document.addEventListener('keydown', _posKeyboardShortcuts);
  document.addEventListener('keydown', _posPriceModalKeys);
  document.addEventListener('keydown', _posSearchEnter);
  registerActions({ 'pos.scan': () => posScanBarcode() });
  // The camera button shows only where the phone can read barcodes itself.
  const scanBtn = $('pos-scan-btn');
  const canScan = cameraScanSupported(window);
  if (scanBtn) scanBtn.hidden = !canScan;
  // On a phone the search row is folded away for a short list of books; keep
  // it when the camera can scan, so the scan button is there.
  document.querySelector('#pos-subpanel-register .pos-layout')?.classList.toggle('fm-scannable', canScan);
}
