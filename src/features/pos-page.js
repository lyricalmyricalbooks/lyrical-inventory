// The register: drawing the page: the books, the cart and the total.
import { isAuthor } from '../core/session.js';
import { activeBook } from '../core/store.js';
import { on } from '../lib/actions.js';
import { bareIsbn } from '../lib/app-search.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { bookCoverHtml } from './bento.js';
import { posOversellSummary, posStockView } from '../lib/pos-stock.js';
import { buildPOSCartRows, posBaseUnit, posOnHandFor, posRenderOversellNote, posStockLines } from './pos-cart.js';
import { renderFairMode } from './pos-fair.js';
import {
  _getPosDefaultCurrency, codeToSymbol, convertCurrency, currencyToCode, fairCurrencyChoice, getPOSCurrencies,
  posCurrencyChosenOnDevice, posFormat,
} from './pos-money.js';
import { fairHere, isPosOnlyBook, posBooksMap, till } from './pos-state.js';

// ── POS cart presentation ─────────────────────────────────────────────
// Both checkout actions already refuse an empty cart (posCheckout and
// posGenerateSaleQR toast and bail), but at a fair the wasted tap costs a beat
// with a customer standing there. Showing the refusal in the control itself is
// cheaper than explaining it afterwards; the guards stay as the real safety
// net. The existing :disabled styling carries the look — never a custom one.
function posSyncCheckoutAvailability(hasItems) {
  for (const id of ['pos-checkout-btn', 'pos-sale-qr-btn']) {
    const btn = $(id);
    if (!btn) continue;
    btn.disabled = !hasItems;
    if (hasItems) btn.removeAttribute('title');
    else btn.setAttribute('title', 'Add a book to the cart first');
  }
}

// Split out of renderPOS so the checkout column is coverable on its own: it is
// the screen under the most time pressure in the app (a customer waiting at a
// fair table), and a mis-tap here removes a line or charges the wrong amount.
// buildPOSCartRows still does all the money work — these only format it.

// The three per-line controls used to be identical 11px pills roughly 20px
// tall, one of which deleted the line. That is a mis-tap waiting to happen on a
// phone. They are now real targets, and the destructive one is a separated
// icon so it cannot be confused with Adjust at a glance.
function posCartRowHtml(row, txnCurrency) {
  const title = escapeHtml(row?.book?.title ?? 'Untitled');
  const qty = row?.qty ?? 0;
  const unitLabel = row.overridden
    ? `<span class="pos-line-was">${posFormat(row.listUnit, row.sourceCode)}</span> <span class="pos-line-now">${posFormat(row.sourceUnit, row.sourceCode)}</span> <span class="pos-line-adj">Adj</span>`
    : posFormat(row.sourceUnit, row.sourceCode);
  const lineTotal = row.convertedLine === null
    ? posFormat(row.sourceLine, row.sourceCode)
    : posFormat(row.convertedLine, txnCurrency);
  return `
      <div class="pos-line">
        <div class="pos-line-id">
          <div class="pos-line-title">${title}</div>
          <div class="pos-line-meta"><span class="mono-num">${qty}</span> × ${unitLabel}</div>
        </div>
        <div class="pos-line-total mono-num">${lineTotal}</div>
        <div class="pos-line-actions">
          <button type="button" class="pos-line-btn" ${on.click('openPosPriceModal', String(row?.book?.id ?? ''))} title="Adjust the price of this line">Adjust</button>
          <button type="button" class="pos-line-btn" ${on.click('posGenerateLineQR', String(row?.book?.id ?? ''))} title="Payment QR for this line">QR</button>
          <button type="button" class="pos-line-btn danger" ${on.click('posRemoveItem', String(row?.book?.id ?? ''))} title="Remove ${title} from the cart" aria-label="Remove ${title} from the cart">✕</button>
        </div>
      </div>
    `;
}

// An empty till is the normal state between customers, not an error — so this
// says what to do next rather than just reporting that nothing is there.
function posCartEmptyHtml() {
  return `<div class="empty-state pos-cart-empty">
      <div class="e-icon" aria-hidden="true">🛒</div>
      Nothing in the cart yet.
      <span>Tap <strong>+</strong> on a book to start a sale, or press <kbd>/</kbd> to search.</span>
    </div>`;
}

// One book tile in the POS grid. Pulled out of renderPOS() so that function
// stays an orchestrator, matching posCartRowHtml/posCartEmptyHtml's split for
// the cart panel.
function posBookCardHtml(book) {
  const qty = till.cart[book.id] || 0;
  const sourceCode = currencyToCode(book.currency);
  const base = posBaseUnit(book);
  const converted = base.exact ?? convertCurrency(base.unit, sourceCode, till.currency);
  const listPrice = posFormat(base.unit, sourceCode);
  const priceLabel = converted === null
    ? `${listPrice} · No FX rate`
    : sourceCode === till.currency
      ? listPrice
      : `${listPrice} → ${posFormat(converted, till.currency)} ${till.currency}`;
  const posOnly = isPosOnlyBook(book.id);
  const badge = posOnly
    ? `<span style="display:inline-block;font-size:12.5px;font-weight:700;color:var(--os-ink);background:var(--os-inset);border:1px solid var(--os-line);border-radius:var(--os-r-field);padding:2px 6px;margin-bottom:6px;">Fairs only</span>`
    : '';
  const soldNote = (posOnly && book.sold)
    ? `<div style="font-size:12.5px;color:var(--os-text-good);margin-top:3px;">${book.sold} sold${book.revenue ? ' · ' + posFormat(book.revenue, sourceCode) : ''}</div>`
    : '';
  // How many are still in the box, counting down as the cart fills. The
  // pill is the only place on this screen that has ever said so.
  const stockView = posStockView({ onHand: posOnHandFor(book.id), inCart: qty });
  const stockPill = stockView.tracked
    ? `<div class="pos-card-stock"><span class="pill ${stockView.pill} pos-stock-pill" title="${escapeHtml(stockView.srText)}">${stockView.glyph ? escapeHtml(stockView.glyph) + ' ' : ''}${escapeHtml(stockView.label)}</span></div>`
    : '';
  const editControls = posOnly
    ? `<div class="pos-card-actions">
           <button class="btn sm pos-card-btn" ${on.click('openPosBookModal', String(book.id))} aria-label="Edit or view QR">✎ Edit / QR</button>
           <button class="btn sm danger-btn pos-card-btn pos-card-btn-danger" ${on.click('removePosBook', String(book.id))} title="Remove this book" aria-label="Remove this book">✕</button>
         </div>`
    : '';
  const isActiveClass = `${qty > 0 ? ' is-active' : ''}${stockView.pill === 'red' ? ' is-out' : ''}`;
  return `
      <div class="card pos-card${isActiveClass}" style="display:flex; flex-direction:column; justify-content:space-between; padding:1.2rem;${posOnly ? 'border:1.5px solid var(--os-line);' : ''}">
        <div>
          ${badge}
          <div class="pos-card-top">${bookCoverHtml(book.id, 'mid')}<div>
            <div class="pos-card-title">${escapeHtml(book.title)}</div>
            <div class="pos-card-sub">${priceLabel}</div>
            ${stockPill}
            ${soldNote}
          </div></div>
        </div>
        <div>
          <div class="pos-qty-wrapper">
            <button class="pos-qty-btn" aria-label="Decrease quantity" ${on.click('posUpdateQty', String(book.id), -1)}>−</button>
            <span class="pos-qty-val"${qty > 0 ? ' style="color:var(--os-ink);"' : ''}>${qty}</span>
            <button class="pos-qty-btn" aria-label="Increase quantity" ${on.click('posUpdateQty', String(book.id), 1)}>+</button>
          </div>
          ${editControls}
        </div>
      </div>
    `;
}

export function renderPOS() {
  const grid = $('pos-grid');
  if (!grid) return;

  const cartRows = buildPOSCartRows();
  const mobileCartCount = $('pos-mobile-cart-count');
  if (mobileCartCount) mobileCartCount.textContent = String(cartRows.reduce((count, row) => count + row.qty, 0));
  const cartItemsEl = $('pos-cart-items');
  const subtotalEl = $('pos-subtotal-lines');
  const totalEl = $('pos-total');
  const totalNoteEl = $('pos-total-note');
  const selectorEl = $('pos-currency');
  // The default was picked when the app started, before the books loaded, so
  // a device that never chose a currency was left on the EUR fallback. Until
  // one is chosen here, follow the books (only with an empty sale, so a sale
  // in progress never changes currency under the seller).
  // A fair set up in the fair kit brings its own currency for its days.
  if (!cartRows.length) {
    const plan = fairHere()?.plan;
    if (plan) { till.currency = fairCurrencyChoice(plan); till.followsFair = true; }
    else if (till.followsFair || !posCurrencyChosenOnDevice()) { till.currency = _getPosDefaultCurrency(); till.followsFair = false; }
  }
  const currencyOptions = getPOSCurrencies();
  if (!currencyOptions.includes(till.currency)) till.currency = currencyOptions[0] || 'EUR';

  if (selectorEl) {
    draw(selectorEl, currencyOptions.map((code) => `<option value="${code}">${code}</option>`).join(''));
    selectorEl.value = till.currency;
  }

  let convertedTotal = 0;
  let hasMissingFx = false;
  const mixedTotals = {};
  cartRows.forEach((row) => {
    mixedTotals[row.sourceCode] = (mixedTotals[row.sourceCode] || 0) + row.sourceLine;
    if (row.convertedLine === null) hasMissingFx = true;
    else convertedTotal += row.convertedLine;
  });

  const booksToRender = posBooksMap();
  const allowPosOnly = !(isAuthor() && activeBook !== 'all');
  // ── #2: Filter books by search query ───────────────────────────────────
  const booksArr = Object.values(booksToRender).filter(b =>
    !till.search ||
    (b.title || '').toLowerCase().includes(till.search) ||
    (b.author || '').toLowerCase().includes(till.search) ||
    (bareIsbn(till.search).length >= 4 && bareIsbn(b.isbn).includes(bareIsbn(till.search)))
  );
  if (!booksArr.length && till.search) {
    draw(grid, `<div class="pos-search-empty">No books match <strong>&ldquo;${escapeHtml(till.search)}&rdquo;</strong>.<span class="pos-search-empty-hint">Clear the search to see every book.</span></div>`);
  } else {
    draw(grid, booksArr.map(posBookCardHtml).join('') + (allowPosOnly && !till.search ? `
      <button type="button" class="card pos-card pos-add-tile" ${on.click('openPosBookModal')} aria-label="Add a book for the table">
        <div class="pos-add-tile-icon" aria-hidden="true">＋</div>
        <div class="pos-add-tile-title">Add a book for the table</div>
        <div class="pos-add-tile-sub">For a guest author or a one-off. It stays out of your books and stock.</div>
      </button>
    ` : ''));
  } // end search-filter else

  if (cartItemsEl) {
    draw(cartItemsEl, cartRows.length
      ? cartRows.map((row) => posCartRowHtml(row, till.currency)).join('')
      : posCartEmptyHtml());
  }

  posSyncCheckoutAvailability(cartRows.length > 0);
  posRenderOversellNote('pos-oversell-note', posOversellSummary(posStockLines()));

  if (subtotalEl) {
    const subtotalRows = Object.entries(mixedTotals).map(([code, amount]) => `<div>${code}: ${posFormat(amount, code)}</div>`).join('');
    draw(subtotalEl, subtotalRows || '<div>—</div>');
  }

  if (totalEl) {
    totalEl.textContent = hasMissingFx
      ? Object.entries(mixedTotals).map(([code, amount]) => `${codeToSymbol(code)}${amount.toFixed(2)}`).join(' + ')
      : posFormat(convertedTotal, till.currency);
  }
  posSyncReviewBar(cartRows.reduce((count, row) => count + row.qty, 0), totalEl?.textContent || '');
  renderFairMode(booksArr, Object.keys(booksToRender).length, cartRows, totalEl?.textContent || '');
  posSyncPaymentSeg();
  if (totalNoteEl) {
    totalNoteEl.textContent = hasMissingFx
      ? 'Two currencies in one sale. Press Rates to add them up.'
      : '';
  }
}

// Phone: the floating "Review sale" bar mirrors the cart count and the total
// the checkout already computed — it never recomputes money itself.
function posSyncReviewBar(count, totalText) {
  const bar = $('pos-review-bar');
  if (!bar) return;
  bar.hidden = count === 0;
  const countEl = $('pos-review-count');
  if (countEl) countEl.textContent = String(count);
  const totalEl = $('pos-review-total');
  if (totalEl) totalEl.textContent = totalText;
  bar.setAttribute('aria-label', `Review sale: ${count} ${count === 1 ? 'book' : 'books'}, ${totalText}`);
}

export function posSyncPaymentSeg() {
  const value = $('pos-payment-method')?.value;
  document.querySelectorAll('.pos-pay-opt').forEach((b) => {
    b.setAttribute('aria-checked', String(b.dataset.pay === value));
  });
}
