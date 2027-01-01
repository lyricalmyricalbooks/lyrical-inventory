// The register: changing the price of one line, and the exchange rates.
import { _fxRateCache, fetchLiveRate } from '../core/exchange-rates.js';
import { storageRead, storageSet } from '../data/device.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { closeM, openM } from '../lib/modal.js';
import { showToast } from '../lib/toast.js';
import { posBaseUnit } from './pos-cart.js';
import { codeToSymbol, currencyToCode, getPOSCurrencies, POS_FX_FETCHED_AT_KEY, posFormat, savePosExchangeRates } from './pos-money.js';
import { renderPOS } from './pos-page.js';
import { fairHere, posResolveBook, till } from './pos-state.js';

// ── PER-LINE PRICE / DISCOUNT OVERRIDE ──
// Opens a compact editor for one cart line so the seller can hand-price a book
// or apply a quick discount. Prices are edited in the book's native currency
// (what flows into revenue/ledger); the cart converts to the txn currency.
export function openPosPriceModal(bookId) {
  const book = posResolveBook(bookId);
  if (!book) return;
  till.pricing = bookId;
  const code = currencyToCode(book.currency);
  const list = book.listPrice || 0;
  const current = Object.prototype.hasOwnProperty.call(till.prices, bookId)
    ? till.prices[bookId]
    : posBaseUnit(book).unit;
  $('pp-title').textContent = book.title;
  $('pp-list').textContent = posFormat(list, code);
  $('pp-cur-sym').textContent = codeToSymbol(code);
  const input = $('pp-price');
  input.value = (current || 0).toFixed(2);
  $('pp-reset-btn').style.display = (current !== posBaseUnit(book).unit) ? '' : 'none';
  window.posPricePreview();
  openM('pos-price');
  // Select the field so a one-handed edit is immediate.
  setTimeout(() => { input.focus(); input.select(); }, 60);
}

// Quick discount buttons: set the field to a percentage off the list price.
export function posPriceQuick(pct) {
  const book = posResolveBook(till.pricing);
  if (!book) return;
  const list = book.listPrice || 0;
  const val = Math.max(0, list * (1 - (pct / 100)));
  $('pp-price').value = val.toFixed(2);
  window.posPricePreview();
}

export function posPricePreview() {
  const book = posResolveBook(till.pricing);
  if (!book) return;
  const list = book.listPrice || 0;
  const code = currencyToCode(book.currency);
  let val = parseFloat($('pp-price').value);
  const note = $('pp-preview');
  if (!(val >= 0) || isNaN(val)) { note.textContent = ''; return; }
  if (list > 0 && val < list) {
    const off = Math.round((1 - val / list) * 100);
    draw(note, `New price <strong>${posFormat(val, code)}</strong> · <span style="color:var(--os-ink);">${off}% off</span>`);
  } else if (list > 0 && val > list) {
    draw(note, `New price <strong>${posFormat(val, code)}</strong> · markup`);
  } else {
    draw(note, `New price <strong>${posFormat(val, code)}</strong>`);
  }
}

/** One line's own price, in the book's own currency. False when it isn't a price. */
export function posSetLinePrice(bookId, val) {
  const book = posResolveBook(bookId);
  if (!book || !(val >= 0)) return false;
  // Make sure the line is actually in the cart (Adjust implies selling one).
  if (!till.cart[bookId]) till.cart[bookId] = 1;
  if (val === posBaseUnit(book).unit) delete till.prices[bookId];
  else till.prices[bookId] = Math.round(val * 100) / 100;
  return true;
}

export function savePosPrice() {
  const book = posResolveBook(till.pricing);
  if (!book) return;
  const val = parseFloat($('pp-price').value);
  if (!posSetLinePrice(till.pricing, val)) { showToast('Enter a valid price (0 or more)', 'warn'); return; }
  closeM('pos-price');
  till.pricing = null;
  renderPOS();
  showToast('✓ Price updated');
}

export function posResetPrice() {
  if (till.pricing) delete till.prices[till.pricing];
  closeM('pos-price');
  till.pricing = null;
  renderPOS();
  showToast(fairHere()?.plan ? 'Back to the fair’s price' : 'Reset to list price');
}

// Quick keyboard shortcuts for POS price override modal:
// '1' -> 10%, '2' -> 20%, '3' -> 25%, '5' -> 50%, '0' -> Free (100%), 'Enter' -> Save
export function _posPriceModalKeys(e) {
  const modal = $('m-pos-price');
  if (!modal || modal.style.display === 'none') return;
  if (e.key === 'Enter') {
    e.preventDefault();
    window.savePosPrice();
  } else if (e.target.tagName !== 'INPUT') {
    if (e.key === '1') { e.preventDefault(); window.posPriceQuick(10); }
    else if (e.key === '2') { e.preventDefault(); window.posPriceQuick(20); }
    else if (e.key === '3') { e.preventDefault(); window.posPriceQuick(25); }
    else if (e.key === '5') { e.preventDefault(); window.posPriceQuick(50); }
    else if (e.key === '0') { e.preventDefault(); window.posPriceQuick(100); }
  }
}

// Fetch live rates for all POS currencies (CAD-pivot) and populate both
// posExchangeRates and _fxRateCache so Tax Center conversions stay correct.
// `silent` is set for the automatic fetch on app load (boot(), below) so a
// closed stall with no signal doesn't get a toast on every open — manual
// clicks on the "Rates" button (no args, so silent defaults false) keep
// their existing success/warning feedback.
export async function posConfigureRates({ silent = false } = {}) {
  const currencies = getPOSCurrencies().filter(c => c !== 'CAD');
  const btn = document.querySelector(`[data-action='["posConfigureRates"]']`);
  if (btn) { btn.disabled = true; btn.textContent = 'Fetching…'; }

  let fetched = 0, failed = [];
  // ⚡ Bolt Optimization: Parallelize Asynchronous I/O
  // Replaced sequential `for...of` loops with `Promise.all` to fetch FX rates concurrently.
  await Promise.all(currencies.map(async (code) => {
    // Rate: how many CAD per 1 unit of `code` (e.g. 1 EUR → 1.47 CAD)
    const result = await fetchLiveRate(code, 'CAD');
    if (result.rate) {
      till.rates[code] = result.rate;
      _fxRateCache[`${code}_CAD`] = result.rate;
      fetched++;
    } else {
      failed.push(code);
    }
    // Also cache the inverse (CAD→code) for book-currency→txn-currency conversion
    if (result.rate) {
      _fxRateCache[`CAD_${code}`] = 1 / result.rate;
    }
    // For non-CAD book currencies vs non-CAD txn currencies, cache cross-pairs too
    await Promise.all(currencies.map(async (other) => {
      if (other === code) return;
      const crossResult = await fetchLiveRate(code, other);
      if (crossResult.rate) _fxRateCache[`${code}_${other}`] = crossResult.rate;
    }));
  }));
  till.rates.CAD = 1;
  _fxRateCache['CAD_CAD'] = 1;
  savePosExchangeRates();
  storageSet(POS_FX_FETCHED_AT_KEY, new Date().toISOString());

  renderPOS();
  renderPOSFxStatus();

  if (btn) { btn.disabled = false; btn.textContent = '↻ Rates'; }
  if (silent) return { fetched, failed };
  if (failed.length) {
    showToast(`Rates updated (${fetched} live · ${failed.join(', ')} unavailable — using cached)`, 'warn');
  } else {
    showToast(`✓ Live FX rates updated for ${fetched} currencies`, 'ok');
  }
  return { fetched, failed };
}

// Render a small status line below the FX button showing rate freshness
export function renderPOSFxStatus() {
  const el = document.getElementById('pos-fx-status');
  if (!el) return;
  const ts = storageRead(POS_FX_FETCHED_AT_KEY);
  if (!ts) {
    el.textContent = 'Using saved rates. Press Rates to refresh them.';
    el.style.color = 'var(--os-text-warn)';
  } else {
    const mins = Math.round((Date.now() - new Date(ts).getTime()) / 60000);
    const label = mins < 2 ? 'just now' : mins < 60 ? `${mins}m ago` : `${Math.floor(mins / 60)}h ago`;
    el.textContent = `Live rates fetched ${label}`;
    el.style.color = 'var(--os-text-good)';
  }
};
