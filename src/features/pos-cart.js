// The register: what is in the cart, what each line costs, and what is left on the table.
import { posExtraBooks } from '../core/catalogue.js';
import { BOOKS, states } from '../core/store.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { registerLogAsHist } from '../lib/fair-mode.js';
import { fairSales } from '../lib/fair-plan.js';
import { escapeHtml } from '../lib/html.js';
import { getBookCurrencyCode, roundCents } from '../lib/money.js';
import { convertCurrency, currencyToCode } from './pos-money.js';
import { fairHere, isPosOnlyBook, posResolveBook, till } from './pos-state.js';

// What one copy costs before any hand-set price: the fair's door price, else
// the list price. `unit` is in the book's own currency, which is what the
// ledger keeps; `exact` is the door price itself when the sale is charged in
// the fair's currency, so CA$20 on the sign is never rung up as CA$19.99.
export function posBaseUnit(book, here = fairHere()) {
  const list = book.listPrice || 0;
  const plan = here?.plan;
  const door = plan?.books[book.id]?.price;
  if (!door) return { unit: list, exact: null };
  const native = convertCurrency(door, plan.currency, currencyToCode(book.currency));
  if (native === null) return { unit: list, exact: null };
  return { unit: roundCents(native), exact: plan.currency === till.currency ? door : null };
}

// Copies of each packed book still at the table: packed, less what the
// register has sold since the fair opened. Null when no fair is on.
export function fairTableLeft(here = fairHere()) {
  const plan = here?.plan;
  if (!plan) return null;
  const sold = fairSales(registerBooks(), plan.start, plan.end).byBook;
  const left = {};
  for (const [id, row] of Object.entries(plan.books)) if (row.qty) left[id] = row.qty - (sold[id] || 0);
  return left;
}

export function buildPOSCartRows() {
  const items = [];
  const here = fairHere();
  for (const [bookId, qty] of Object.entries(till.cart)) {
    if (!qty) continue;
    const book = posResolveBook(bookId);
    if (!book) continue;
    const sourceCode = currencyToCode(book.currency);
    const listUnit = book.listPrice || 0;
    const hasOverride = Object.prototype.hasOwnProperty.call(till.prices, bookId);
    const base = posBaseUnit(book, here);
    const unit = hasOverride ? till.prices[bookId] : base.unit;
    // Whole cents per copy and per line, so each copy costs what the screen
    // shows, the lines add up to the total charged, and the ledger stores
    // what the customer actually paid.
    const rawConverted = !hasOverride && base.exact !== null ? base.exact : convertCurrency(unit, sourceCode, till.currency);
    const convertedUnit = rawConverted === null ? null : roundCents(rawConverted);
    items.push({
      book,
      qty,
      sourceCode,
      sourceUnit: unit,
      listUnit,
      overridden: hasOverride && unit !== base.unit,
      sourceLine: roundCents(unit * qty),
      convertedUnit,
      convertedLine: convertedUnit === null ? null : roundCents(convertedUnit * qty)
    });
  }
  return items;
}

// On-hand for one POS card, read from the same per-book state every other
// screen reads (`s.stock`). The register REPORTS stock, it never recomputes it —
// keeping the ledger the single owner of the number. A POS-only guest title has
// no catalog state at all and returns null, which posStockView() reads as "not
// stock-tracked" and renders as nothing rather than a misleading zero.
export function posOnHandFor(bookId) {
  if (isPosOnlyBook(bookId)) return null;
  const s = states[bookId];
  return s && Number.isFinite(s.stock) ? s.stock : null;
}

// The cart in the shape posOversellSummary() wants. Built straight off posCart
// rather than buildPOSCartRows() so the stock warning stays entirely clear of
// the money/FX pipeline.
export function posStockLines() {
  return Object.entries(till.cart)
    .filter(([, qty]) => qty > 0)
    .map(([bookId, qty]) => {
      const book = posResolveBook(bookId);
      return { title: (book && book.title) || 'Untitled', onHand: posOnHandFor(bookId), inCart: qty };
    });
}

// Paint (or hide) the "this sells more copies than you have" banner. Used in two
// places on purpose: above Complete Sale, where the seller is looking while they
// build the cart, and again in the confirm dialog, which is the last moment
// before the stock actually moves.
export function posRenderOversellNote(hostId, summary) {
  const host = $(hostId);
  if (!host) return;
  if (!summary) {
    host.hidden = true;
    host.innerHTML = '';
    return;
  }
  host.hidden = false;
  draw(host, `<span class="pos-oversell-ico" aria-hidden="true">⚠</span><span><strong>More copies than you have on hand.</strong> ${escapeHtml(summary.message)} ${escapeHtml(summary.note)}</span>`);
}

// ── Today at the register ────────────────────────────────────────────────
export function registerBooks() {
  const books = Object.keys(BOOKS).map((id) => ({ id, title: BOOKS[id]?.title, currency: getBookCurrencyCode(BOOKS[id]), hist: states[id]?.hist }));
  // Guest and consignment titles keep their own register log (see posConfirmSale).
  for (const id of Object.keys(posExtraBooks)) {
    if (!isPosOnlyBook(id)) continue;
    const pb = posExtraBooks[id];
    books.push({ id, title: pb?.title, currency: getBookCurrencyCode(pb), hist: registerLogAsHist(pb?.registerLog) });
  }
  return books;
}
