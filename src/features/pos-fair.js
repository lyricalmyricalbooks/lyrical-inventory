// The register at a book fair: the tiles, the amount to take, and the day so far.
import { on } from '../lib/actions.js';
import { today } from '../lib/calendar-day.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { countLabel, FAIR_SEARCH_OVER, fairTileHtml, readLastMethod, registerSalesForDay } from '../lib/fair-mode.js';
import { fairPhase } from '../lib/fair-plan.js';
import { escapeHtml } from '../lib/html.js';
import { closeM } from '../lib/modal.js';
import { posOversellSummary, posStockView } from '../lib/pos-stock.js';
import { fairTableLeft, posBaseUnit, posOnHandFor, posRenderOversellNote, posStockLines, registerBooks } from './pos-cart.js';
import { convertCurrency, currencyToCode, getPOSCurrencies, posFormat } from './pos-money.js';
import { fairHere, till } from './pos-state.js';
import { renderFairSyncPill } from './sync-status.js';
import { noneHtml } from '../lib/parts.js';

// ── FAIR MODE (phones) ────────────────────────────────────────────────────
// The register as a stall tool: big tiles, one pinned Charge button, and a
// sheet where tapping how they paid records the sale — with a short Undo in
// place of the desktop's confirm dialog. Money still comes from
// buildPOSCartRows()/renderPOS(); the sale still goes through posConfirmSale().
export function renderFairMode(booksArr, titleCount, cartRows, totalText) {
  const tiles = $('fm-tiles');
  if (!tiles) return;
  // A short list is faster to tap than to search.
  document.querySelector('#pos-subpanel-register .pos-layout')?.classList.toggle('fm-searchable', titleCount > FAIR_SEARCH_OVER);
  const here = fairHere();
  const table = fairTableLeft(here);
  draw(tiles, booksArr.map((book) => {
    const qty = till.cart[book.id] || 0;
    const sourceCode = currencyToCode(book.currency);
    const base = posBaseUnit(book, here);
    const converted = base.exact ?? convertCurrency(base.unit, sourceCode, till.currency);
    const priceText = converted === null ? posFormat(base.unit, sourceCode) : posFormat(converted, till.currency);
    const stock = posStockView({ onHand: posOnHandFor(book.id), inCart: qty });
    return fairTileHtml({ id: book.id, title: book.title || 'Untitled', priceText, qty, stock, accent: book.accent, atTable: table && book.id in table ? Math.max(0, table[book.id] - qty) : null });
  }).join('') || noneHtml({ title: 'No books to sell yet', line: 'Add one to your catalogue, or for the table on a larger screen.' }));
  // Currency switch: same list and state as the full checkout's selector.
  const ccy = $('fm-currency');
  if (ccy) {
    const codes = getPOSCurrencies();
    if (ccy.dataset.codes !== codes.join()) {
      draw(ccy, codes.map((code) => `<option value="${escapeHtml(code)}">${escapeHtml(code)}</option>`).join(''));
      ccy.dataset.codes = codes.join();
    }
    ccy.value = till.currency;
  }
  // A book with no rate into this currency shows its own price; say so.
  const missingRate = booksArr.some((book) => convertCurrency(book.listPrice || 0, currencyToCode(book.currency), till.currency) === null);
  const ratesBtn = $('fm-ccy-rates');
  if (ratesBtn) ratesBtn.hidden = !missingRate;
  const count = cartRows.reduce((n, row) => n + row.qty, 0);
  const bar = $('fm-bar');
  if (bar) bar.hidden = count === 0;
  const countEl = $('fm-bar-count');
  if (countEl) countEl.textContent = countLabel(count);
  const totalEl = $('fm-bar-total');
  if (totalEl) totalEl.textContent = totalText;
  const charge = $('fm-charge-btn');
  if (charge) {
    charge.textContent = `Charge ${totalText}`;
    charge.setAttribute('aria-label', `Charge ${totalText} for ${countLabel(count)}`);
  }
  renderFairToday();
  renderFairSyncPill();
  renderFairName();
  // The sheet stays live while open: − on a line repaints it in place.
  if ($('m-fair-charge')?.style.display === 'flex') {
    if (!count) closeM('fair-charge');
    else fairPaintCharge(cartRows, totalText);
  }
}

export function fairPaintCharge(cartRows, totalText) {
  $('fm-charge-total').textContent = totalText;
  draw($('fm-charge-lines'), cartRows.map((row) => {
    const id = String(row.book.id);
    const line = row.convertedLine === null ? posFormat(row.sourceLine, row.sourceCode) : posFormat(row.convertedLine, till.currency);
    return `<li class="fm-line"><span class="fm-line-title">${escapeHtml(row.book.title)}</span><span class="fm-line-qty tnum">×${row.qty}</span><span class="fm-line-amt tnum">${line}</span><button type="button" class="fm-line-minus" ${on.click('posUpdateQty', id, -1)} aria-label="Remove one: ${escapeHtml(row.book.title)}">−</button></li>`;
  }).join(''));
  posRenderOversellNote('fm-charge-oversell', posOversellSummary(posStockLines()));
  const last = readLastMethod();
  document.querySelectorAll('#m-fair-charge .fm-pay-btn').forEach((btn) => {
    btn.classList.toggle('is-last', btn.dataset.fmMethod === last);
  });
  const other = document.querySelector('#m-fair-charge .fm-pay-other');
  if (other) other.open = ['Bank Transfer', 'Cash', 'Comp/Gift'].includes(last);
}

export function fairTodaySales() {
  return registerSalesForDay(registerBooks(), today());
}

export function fairTotalsText(totals) {
  const parts = Object.entries(totals).map(([cur, amt]) => posFormat(amt, currencyToCode(cur)));
  return parts.join(' + ');
}

// Date.toLocaleTimeString with options builds a fresh Intl.DateTimeFormat on
// every call (~200× slower than reusing one), and the today list formats one
// time per register sale, re-rendered after every sale and void on a busy
// fair day, so build the formatter once.
const _FAIR_SALE_TIME_FMT = new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' });

export function renderFairToday() {
  const sum = $('fm-today-sum');
  if (!sum) return;
  const day = fairTodaySales();
  const n = day.sales.length;
  sum.textContent = n ? `${n} ${n === 1 ? 'sale' : 'sales'} · ${fairTotalsText(day.totals)}` : 'No sales yet';
  if ($('m-fair-today')?.style.display !== 'flex') return;
  $('fm-today-total').textContent = n
    ? `${day.units} ${day.units === 1 ? 'book' : 'books'} in ${n} ${n === 1 ? 'sale' : 'sales'} · ${fairTotalsText(day.totals)}`
    : 'No register sales yet today.';
  draw($('fm-today-list'), day.sales.map((sale) => {
    const lines = sale.lines.map((l) => `${escapeHtml(l.title)}${l.qty > 1 ? ` ×${l.qty}` : ''}`).join(', ');
    const time = sale.at ? _FAIR_SALE_TIME_FMT.format(new Date(sale.at)) : '';
    const num = String(sale.num);
    return `<li class="fm-today-sale"><div class="fm-today-main"><span class="fm-today-lines">${lines}</span><span class="fm-today-meta">${escapeHtml(time)}</span></div><span class="fm-today-amt tnum">${escapeHtml(fairTotalsText(sale.totals))}</span><button type="button" class="fm-today-void" ${on.click('fairVoidSale', num)} aria-label="Void this sale: ${lines}">Void</button></li>`;
  }).join(''));
}

// ── The fair you're at, sold-out books, end of day ──────────────────────
function renderFairName() {
  const el = $('fm-fair-name');
  if (!el) return;
  const fair = fairHere();
  const on = fair?.plan ? fairPhase(fair.plan, today()) : null;
  el.textContent = fair ? `${fair.name}${on?.of > 1 ? ` · day ${on.dayNo} of ${on.of}` : ''}` : "Name today's fair";
  $('fm-fair-btn')?.classList.toggle('is-set', !!fair);
  const where = $('pos-where');
  if (where) where.textContent = fair?.plan ? `Selling at ${el.textContent}. Every sale is labelled with it.` : 'Tap the books, then take the payment.';
}
