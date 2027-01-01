// The Payments page: which Stripe payments have not yet made it into the books.
// Payments the app can place wait for one Confirm; the rest wait for a book.
// What a payment is, and writing its sale, is in stripe-payments.js.
import { BOOKS, BOOK_LIST, activeBook, states } from '../core/store.js';
import { moneyLinkHtml } from './money-links.js';
import { voidSale } from '../actions/sales-ledger.js';
import { recordReadyStripeSales, renderStripePaidNotifyToggle, stripeSaleAutoEnabled } from './stripe-auto-sales.js';
import { _stripeFmtMoney } from './stripe-fees.js';
import {
  _reconAlreadyRecorded, _reconApplyPaymentToBook, _reconChargeOfRow, _reconFillSaleFees, _reconLiveChargeIds, _reconLoggedPayments,
  _reconMarkRecorded, _reconRecordedChargeIds, classifyStripePayment, fetchStripePaymentsForReconcile, resolveStripeRate,
} from './stripe-payments.js';
import { taxCentre } from './taxcentre-door.js';
import { applyOne } from './website-orders.js';
import { bookCoverHtml, bookPickHtml, everyBookPicked } from './bento.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { confirmDialog } from '../lib/modal.js';
import { findSaleForCharge } from '../lib/money-trail.js';
import { fmt, fmtD, getBookCurrencyCode, normalizeCurrencyCode, roundCents } from '../lib/money.js';
import { booksInDescription, saleCodes } from '../lib/sale-codes.js';
import { STRIPE_BOOK_PICKS_KEY, rememberedBook, withPick } from '../lib/stripe-book-picks.js';
import { booksFittingAmount, paidUnitPrice, suggestedBook, wholeCopies } from '../lib/stripe-sale-autorecord.js';
import { stripeOrderNumber } from '../lib/stripe-sale-defaults.js';
import { on } from '../lib/actions.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { renderAll, switchBook, switchTab } from '../core/navigation.js';
import { isAuthor } from '../core/session.js';
import { showToast } from '../lib/toast.js';
import { getReconMemory, saveReconMemory } from '../core/stripe-memory.js';
import { getInvoiceSettings } from '../core/invoice-records.js';
import { screens } from '../core/screens.js';

async function reconcileSync() {
  const btn = document.getElementById('recon-sync-btn');
  const statusEl = document.getElementById('recon-status');
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>Syncing…'; }
  if (statusEl) statusEl.textContent = 'Fetching payments from Stripe…';
  try {
    const payments = await fetchStripePaymentsForReconcile();
    window._reconPayments = payments;
    await _reconFillSaleFees(payments);
    const mem = getReconMemory();
    mem.lastSync = new Date().toISOString();
    saveReconMemory(mem);
    _reconSession = { logged: 0, dismissed: 0 };
    _reconConfirmedNow.clear();
    const krow = document.getElementById('recon-keyrow'); if (krow) delete krow.dataset.editing;
    if (statusEl && stripeSaleAutoEnabled()) statusEl.textContent = 'Recording the sales that are ready…';
    const auto = await recordReadyStripeSales(payments);
    _reconSession.logged += auto.length;
    const autoNote = !auto.length ? ''
      : auto.length === 1
        ? ` Recorded automatically: ${auto[0].qty} × ${escapeHtml(auto[0].bookTitle)}.`
        : ` Recorded ${auto.length} sales automatically.`;
    if (statusEl) draw(statusEl, `<span style="color:var(--os-text-good);">✓ Pulled ${payments.length} payment${payments.length === 1 ? '' : 's'} from Stripe.${autoNote}</span>`);
    renderReconcile();
  } catch (e) {
    const msg = String(e.message || e);
    let hint = '';
    if (/permission|rak_charge_read|rak_payment_intent_read/i.test(msg)) {
      hint = `<br><span style="font-size:12.5px;line-height:1.6;display:inline-block;margin-top:4px;">
        Your restricted key is missing a read scope. In
        <a href="https://dashboard.stripe.com/apikeys" target="_blank" rel="noopener" style="color:var(--os-ink);">Stripe → API keys</a>,
        edit the key (or create a new one) and grant <strong>Read</strong> on
        <strong>Charges</strong> and <strong>PaymentIntents</strong> (keep <strong>Balance transactions</strong> for the fees tool).
        A full <code>sk_live_…</code> secret key also works. Then paste it above and sync again.</span>`;
    } else if (/Failed to fetch|NetworkError|CORS/i.test(msg)) {
      hint = '<br><span style="font-size:12.5px;">Your browser may be blocking the direct Stripe call (CORS). Try again, or use a restricted key.</span>';
    }
    if (statusEl) draw(statusEl, `<span style="color:var(--os-text-bad);">Error: ${escapeHtml(msg)}</span>${hint}`);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '↻ Sync from Stripe'; }
  }
}

// Worklist view state — kept on the module (not rebuilt each render) so the
// search box keeps focus and the active chip/sort stay put while you work down
// a long list. Session counters reset on every fresh sync.
let _reconFilter = { q: '' };
let _reconSession = { logged: 0, dismissed: 0 };

// Copies a payment covers at the price the app knows in the paid currency —
// the price on its own payment link, or the book's — else 1 for her to set.
function _reconDefaultQty(p, bookId) {
  const book = bookId ? BOOKS[bookId] : null;
  if (!p || !book) return 1;
  const unit = paidUnitPrice(p, book, normalizeCurrencyCode(getBookCurrencyCode(book), 'CAD'));
  return (unit && wholeCopies(p.amount, unit.price)) || 1;
}

// Update the existing fields rather than rebuilding the card: preserve edits,
// focus, and ignore responses for a book/currency selection that has changed.
async function reconUpdateDefaults(id, grouped = false, reset = false, retry = false) {
  const prefix = grouped ? 'recon-g' : 'recon-';
  const input = document.getElementById(`${prefix}rate-${id}`);
  const status = document.getElementById(`${prefix}fx-${id}`);
  const button = document.getElementById(`${prefix}rec-${id}`);
  const bookId = document.getElementById(`${prefix}book-${id}`)?.value;
  const p = _reconFindPayment(id);
  if (!input || !status || !button || !p) return;
  const request = String(Number(input.dataset.request || 0) + 1);
  input.dataset.request = request;
  if (reset) { input.value = ''; delete input.dataset.manual; }
  // "Choose a book to record this sale" stays visible until a book is picked.
  const hint = document.getElementById(`${prefix}hint-${id}`);
  if (hint) hint.hidden = !!(bookId && BOOKS[bookId]);
  if (!bookId || !BOOKS[bookId]) {
    button.disabled = true;
    // The "Choose a book to record this sale" hint already says what is missing.
    status.textContent = '';
    return;
  }
  // A different book has a different price, so the copy count follows it
  // unless she has typed one herself.
  const currency = normalizeCurrencyCode(document.getElementById(`${prefix}currency-${id}`)?.value, '');
  const qtyInput = document.getElementById(`${prefix}qty-${id}`);
  if (reset && qtyInput && qtyInput.dataset.manual !== '1') qtyInput.value = String(_reconDefaultQty({ ...p, currency }, bookId));
  const bookCurrency = normalizeCurrencyCode(getBookCurrencyCode(BOOKS[bookId]), 'CAD');
  const pair = `${currency}:${bookCurrency}:${p.date}`;
  if (input.dataset.pair && input.dataset.pair !== pair) {
    input.value = '';
    delete input.dataset.manual;
  }
  input.dataset.pair = pair;
  input.disabled = currency === bookCurrency;
  const manual = input.dataset.manual === '1' && Number(input.value) > 0;
  button.disabled = !manual && currency !== bookCurrency;
  status.textContent = currency === bookCurrency ? 'No conversion needed.' : 'Fetching the payment-date exchange rate…';
  const result = manual ? { rate: Number(input.value), source: 'manual' }
    : await resolveStripeRate({ ...p, currency }, bookCurrency, { retry });
  if (!input.isConnected || input.dataset.request !== request) return;
  const overridden = input.dataset.manual === '1';
  if (!overridden) input.value = result.rate ? String(result.rate) : '';
  input.dataset.source = overridden ? 'manual' : (result.source || '');
  input.dataset.rateDate = overridden ? '' : (result.date || '');
  const rate = Number(input.value);
  const amount = Number(document.getElementById(`${prefix}amount-${id}`)?.value);
  button.disabled = false; // Invalid/missing values are explained on Record.
  if (!(rate > 0) || !Number.isFinite(rate)) {
    status.textContent = `Couldn’t get the exchange rate for ${p.date}. Check your connection and retry, or type a rate in the field above. `;
    const again = document.createElement('button');
    again.type = 'button';
    again.className = 'btn tag sm';
    again.textContent = 'Retry rate';
    again.addEventListener('click', () => reconUpdateDefaults(id, grouped, false, true));
    status.appendChild(again);
    return;
  }
  const total = Number.isFinite(amount) && amount > 0 ? _stripeFmtMoney(roundCents(amount * rate), bookCurrency) : 'Enter the paid amount';
  const source = currency === bookCurrency ? 'No conversion needed'
    : overridden ? 'Your exchange rate' : `Reference rate${result.date ? ` · ${result.date}` : ` for ${p.date}`}`;
  status.textContent = `${source} · ${total}${grouped ? ' per payment' : ''}`;
}

function _reconBookOptions(selectedId, includeBlank, fits = []) {
  // includeBlank seeds a "— Choose book —" first option so an unmatched payment
  // can't be logged against the first book by a stray click. Selected when no
  // book is suggested, which also leaves the Record button disabled.
  const blank = includeBlank ? `<option value=""${selectedId ? '' : ' selected'}>— Choose book —</option>` : '';
  const option = b =>
    `<option value="${escapeHtml(b.id)}"${b.id === selectedId ? ' selected' : ''}>${escapeHtml(b.title)} · ${b.currency}${b.listPrice}</option>`;
  // Several books at the paid price: those go first, so the right one is
  // near the top instead of somewhere in the whole catalogue.
  const fitting = new Set(Array.isArray(fits) ? fits : []);
  if (fitting.size > 1) {
    const first = BOOK_LIST.filter(b => fitting.has(b.id));
    const rest = BOOK_LIST.filter(b => !fitting.has(b.id));
    return blank
      + `<optgroup label="Priced to match this payment">${first.map(option).join('')}</optgroup>`
      + (rest.length ? `<optgroup label="Other books">${rest.map(option).join('')}</optgroup>` : '');
  }
  return blank + BOOK_LIST.map(option).join('');
}

// The book the worklist picks in advance for a payment, so recording it is one
// tap: the book its link was tagged with, the one title typed on the card
// reader, or the only book whose price the amount fits. The rules and their
// order are in lib/stripe-sale-autorecord.js. `fits` also orders the book list.
function _reconSuggestion(p, c) {
  if (c.bookId) return { pick: { bookId: c.bookId, why: 'tag' }, fits: [] };
  if (c.kind !== 'direct') return { pick: null, fits: [] };
  const fits = booksFittingAmount(p, BOOKS, book => normalizeCurrencyCode(getBookCurrencyCode(book), 'CAD'));
  const named = p.cardPresent ? booksInDescription(p.description, BOOKS) : [];
  const pick = suggestedBook({ named, fits });
  if (pick?.why === 'named') return { pick, fits };
  // The book she picked last time for a payment like this one beats a guess
  // from the price alone.
  const remembered = rememberedBook(TAX_CENTER?.[STRIPE_BOOK_PICKS_KEY], p);
  if (remembered && BOOKS[remembered]) return { pick: { bookId: remembered, why: 'remembered' }, fits };
  return { pick, fits };
}

// After she records payments by hand, remember the book for each payment the
// app could not place by its link, so the next one like it is filled in.
// Kept in the Tax Centre document, so every device she uses learns it.
function _reconRememberPicks(pairs) {
  if (!TAX_CENTER || isAuthor()) return;
  const before = Array.isArray(TAX_CENTER[STRIPE_BOOK_PICKS_KEY]) ? TAX_CENTER[STRIPE_BOOK_PICKS_KEY] : [];
  let list = before;
  pairs.forEach(({ p, bookId }) => {
    if (p?.metadata?.book_id || !BOOKS[bookId]) return;
    list = withPick(list, p, bookId);
  });
  if (list === before) return;
  TAX_CENTER[STRIPE_BOOK_PICKS_KEY] = list;
  saveTaxCenter();
}

const _RECON_SUGGEST_WHY = {
  tag: 'paid through its own link',
  named: 'its title was typed on the card reader',
  written: 'the buyer wrote its title',
  remembered: 'you picked it for a payment like this before',
  price: 'it is the only book at this price',
};
function _reconSuggestPill(pick) {
  if (!pick || !BOOKS[pick.bookId]) return '';
  return `<div class="recon-suggest">Picked ${escapeHtml(BOOKS[pick.bookId].title)}: ${_RECON_SUGGEST_WHY[pick.why] || 'suggested'}.</div>`;
}

// Collapse the key field to a tidy "saved" chip once a key exists anywhere; the
// publisher only ever pastes it once (Tax Centre / Invoices / here all share it).
function _reconSavedKey() {
  return (TAX_CENTER?.settings?.stripeKey || getInvoiceSettings().stripeKey || '').trim();
}
function reconRenderKeyRow(forceEdit) {
  const row = document.getElementById('recon-keyrow');
  if (!row) return;
  const saved = _reconSavedKey();
  const editing = forceEdit || !!row.dataset.editing;
  if (saved) {
    // "Stripe key saved · ••••HFG2" with Change; Change opens a field for a
    // new key under it and turns into Cancel.
    if (row.dataset.drawn === (editing ? 'edit' : 'saved') + saved.slice(-4)) return;
    row.dataset.drawn = (editing ? 'edit' : 'saved') + saved.slice(-4);
    draw(row, `<div class="sp-key-line"><span class="recon-key-saved">Stripe key saved · <span class="recon-key-mask">••••${escapeHtml(saved.slice(-4))}</span></span>
      <button type="button" class="btn sp-secondary" ${on.click(editing ? 'reconCancelKey' : 'reconEditKey')}>${editing ? 'Cancel' : 'Change'}</button></div>
      ${editing ? '<input type="password" id="recon-key" class="sp-key-input" placeholder="rk_live_… paste a new restricted key, then Sync" autocomplete="off">' : ''}`);
  } else if (row.dataset.drawn !== 'empty') {
    row.dataset.drawn = 'empty';
    draw(row, `<input type="password" id="recon-key" class="sp-key-input" placeholder="rk_live_… or sk_live_… paste your Stripe key, then Sync" autocomplete="off">`);
  }
}

// On a wide screen both blocks sit open under the list as plain cards; on a
// phone they fold into rows so the payments come first. The Stripe settings
// start open on a phone only while no key is saved, so first-time setup is
// never hidden. The data flag keeps the user's own toggling from being reset
// by the next render.
function _reconWide() {
  return typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 769px)').matches;
}
function _reconInitFolds() {
  const wide = _reconWide();
  /** @type {Array<[string, boolean]>} */ ([['pm-settings', wide]]).forEach(([id, open]) => {
    const el = document.getElementById(id);
    if (!el || el.dataset.foldInit) return;
    el.dataset.foldInit = '1';
    el.open = open;
  });
}
function reconEditKey() {
  const row = document.getElementById('recon-keyrow');
  if (row) row.dataset.editing = '1';
  reconRenderKeyRow(true);
  document.getElementById('recon-key')?.focus();
}
function reconCancelKey() {
  const row = document.getElementById('recon-keyrow');
  if (row) delete row.dataset.editing;
  reconRenderKeyRow();
}

// ── Filter / sort plumbing
function reconOnFilter() {
  _reconFilter.q = (document.getElementById('recon-search')?.value || '').trim().toLowerCase();
  renderReconcile();
}
function reconClearFilters() {
  _reconFilter.q = '';
  const s = document.getElementById('recon-search'); if (s) s.value = '';
  renderReconcile();
}
// "Pickable" = needs a book picked & logged (vs. open-invoice / apply-order).
function _reconIsPickable(c) {
  return !(c.kind === 'invoice') && !(c.kind === 'bigcartel' && c.scanned);
}
function _reconMatchesFilter(p, c) {
  if (_reconFilter.q) {
    const hay = [p.customer, p.email, p.description, p.currency, String(p.amount),
    _stripeFmtMoney(p.amount, p.currency), c.ref || ''].join(' ').toLowerCase();
    if (!hay.includes(_reconFilter.q)) return false;
  }
  return true;
}
// Newest first; payments of the same amount on the same day sit together, so
// a run of identical fair taps reads as one block.
function _reconByDate(a, b) {
  return String(b.p.date).localeCompare(String(a.p.date))
    || b.p.amount - a.p.amount
    || b.p.created - a.p.created;
}

// ── The two kinds of row on the Stripe page (2026-12-03 design)
// "Worked out by the app": one line per payment whose book the app could tell,
// with a Confirm button. "Needs a book": a card per payment, with the book,
// copies, paid amount, currency and rate in one row, then Record sale and
// Dismiss. The field ids stay recon-<field>-<id>: recording reads them.
function _reconShortDate(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || ''));
  if (!m) return String(d || '');
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
// "Nov 24 · Marta Rossi · order #A-2291", "2026-11-17 · card reader · “thing for Giulia”".
function _reconMetaLine(p, { short = false } = {}) {
  const order = stripeOrderNumber(p);
  const parts = [short ? _reconShortDate(p.date) : _reconWide() ? fmtD(p.date) : p.date];
  if (p.customer) parts.push(p.customer);
  else if (p.cardPresent) parts.push('card reader');
  if (p.email && (!short || !p.customer)) parts.push(p.email);
  if (p.description && p.description !== p.customer) parts.push(`“${p.description}”`);
  if (order && !/^STRIPE-/.test(order)) parts.push(`order ${order}`);
  return parts.filter(Boolean).join(' · ');
}
// How the app knew the book, as a short green pill.
function _reconHowLabel(p, why, bookId) {
  if (why === 'named') {
    const code = String(saleCodes(BOOKS)[bookId] || '').toLowerCase();
    const words = String(p.description || '').toLowerCase().split(/[^a-z0-9]+/);
    return code && words.includes(code) ? 'Short code' : 'Reader title';
  }
  return { tag: 'Payment link', remembered: 'Picked before', price: 'Price match', yours: 'Your pick' }[why] || '';
}
function _reconDismissBtn(idSafe) {
  return `<button type="button" class="btn sp-secondary" data-action="recon.notSale" data-id="${idSafe}" title="A donation, a test charge or anything else that isn’t a copy sold">Dismiss</button>`;
}
function _reconNeedCard(p, c) {
  const idSafe = p.id.replace(/[^A-Za-z0-9_]/g, '');
  const money = _stripeFmtMoney(p.amount, p.currency);
  const flags = (p.disputed ? '<span class="sp-pill is-red">Disputed</span>' : '')
    + (p.refunded ? '<span class="sp-pill is-gray">Part refunded</span>' : '');
  const head = (kindPill, metaExtra = '') => `<div class="sp-need-head">
      <div class="sp-need-top"><span class="sp-amt sp-amt-lg">${money}</span>${kindPill}${flags}</div>
      <div class="sp-meta">${escapeHtml(_reconMetaLine(p) + metaExtra)}</div>
    </div>`;

  // Invoice not yet marked paid → send her to the proper invoice flow.
  if (c.kind === 'invoice') {
    const found = !!c.bookId;
    const go = found
      ? `<button type="button" class="btn sp-primary" ${on.click('reconcileOpenInvoice', String(idSafe))}>Open invoice ${escapeHtml(c.ref)}</button>`
      : '';
    return `<div class="sp-need" data-recon-id="${idSafe}">
      ${head('<span class="sp-pill is-blue">Invoice</span>', found ? ` · invoice ${escapeHtml(c.ref)} isn’t marked paid` : ` · invoice ${escapeHtml(c.ref)} isn’t in this app`)}
      <div class="sp-need-actions">${go}${_reconDismissBtn(idSafe)}</div>
    </div>`;
  }

  // An order the email scan found but that is not in the books yet → one-click apply.
  if (c.kind === 'bigcartel' && c.scanned) {
    return `<div class="sp-need" data-recon-id="${idSafe}">
      ${head(`<span class="sp-pill is-green">Big Cartel ${escapeHtml(c.ref)}</span>`)}
      <div class="sp-need-actions"><button type="button" class="btn sp-primary" ${on.click('reconcileApplyOrder', String(idSafe))}>Apply order</button>${_reconDismissBtn(idSafe)}</div>
    </div>`;
  }

  // Direct sale (bare pi_…) or Big Cartel order we never scanned → pick a book.
  const kindPill = c.kind === 'bigcartel'
    ? `<span class="sp-pill is-green">Big Cartel ${escapeHtml(c.ref)}</span>`
    : '<span class="sp-pill is-amber">Direct sale</span>';
  const found = _reconSuggestion(p, c);
  // A title in the buyer's own words only points at the cover: someone still presses Record.
  const written = _reconWide() && !found.pick && c.kind === 'direct' ? booksInDescription(p.description, BOOKS) : [];
  const pick = written.length === 1 ? { bookId: written[0].bookId, why: 'written' } : found.pick;
  const { fits } = found;
  const pickId = pick && BOOKS[pick.bookId] ? pick.bookId : '';
  const suggest = _reconSuggestPill(pick);
  return `<div class="sp-need" data-recon-id="${idSafe}">
    ${head(kindPill)}
    <div class="sp-fields">
      <div class="sp-field sp-f-book">
        <label for="recon-book-${idSafe}">Book</label>
        <select id="recon-book-${idSafe}"${everyBookPicked() ? ' class="bn-pick-all"' : ''} ${on.change('reconUpdateDefaults', String(idSafe), false, true)}>${_reconBookOptions(pickId, !c.bookId, fits)}</select>
        ${bookPickHtml(`recon-book-${idSafe}`, pickId, fits)}
      </div>
      <div class="sp-field sp-f-qty">
        <label for="recon-qty-${idSafe}">Qty</label>
        <input type="number" inputmode="numeric" id="recon-qty-${idSafe}" value="${_reconDefaultQty(p, pickId)}" min="1" ${on.input('$mark', 'manual')}>
      </div>
      <div class="sp-field sp-f-paid">
        <label for="recon-amount-${idSafe}">Paid</label>
        <input type="number" id="recon-amount-${idSafe}" value="${Number(p.amount).toFixed(2)}" min="0.01" step="0.01" inputmode="decimal" ${on.input('reconUpdateDefaults', String(idSafe))}>
      </div>
      <div class="sp-field sp-f-cur">
        <label for="recon-currency-${idSafe}">Currency</label>
        <input type="text" id="recon-currency-${idSafe}" value="${escapeHtml(p.currency)}" maxlength="3" pattern="[A-Za-z]{3}" autocapitalize="characters" autocomplete="off" ${on.change('reconUpdateDefaults', String(idSafe), false, true)}>
      </div>
      <div class="sp-field sp-f-rate">
        <label for="recon-rate-${idSafe}">Rate</label>
        <input type="number" id="recon-rate-${idSafe}" data-recon-default="${idSafe}" min="0.000001" step="any" inputmode="decimal" placeholder="—" ${on.input(['$mark', 'manual'], ['reconUpdateDefaults', idSafe])} aria-describedby="recon-fx-${idSafe}">
      </div>
    </div>
    ${suggest}
    <div class="sp-fx" id="recon-hint-${idSafe}"${pickId ? ' hidden' : ''}>Choose a book to calculate the converted total.</div>
    <div id="recon-fx-${idSafe}" class="sp-fx recon-fx" role="status" aria-live="polite">${pickId ? 'Preparing the exchange rate…' : ''}</div>
    <div class="sp-need-foot">
      <details class="sp-order">
        <summary>Order number</summary>
        <input type="text" id="recon-num-${idSafe}" maxlength="80" value="${escapeHtml(stripeOrderNumber(p))}" autocomplete="off" aria-label="Order number">
      </details>
      <div class="sp-need-actions">
        <button type="button" class="btn sp-primary recon-rec" id="recon-rec-${idSafe}"${pickId ? '' : ' disabled'} aria-describedby="recon-hint-${idSafe}" ${on.click('reconcileRecordSale', String(idSafe))}>Record sale</button>
        ${_reconDismissBtn(idSafe)}
      </div>
    </div>
  </div>`;
}

// One line of "Worked out by the app". The line opens into the full card, so a
// wrong book can still be changed before confirming.
function _reconAutoRow(p, c) {
  const idSafe = p.id.replace(/[^A-Za-z0-9_]/g, '');
  const { pick } = _reconSuggestion(p, c);
  const bookId = pick?.bookId || '';
  const qty = _reconDefaultQty(p, bookId);
  const how = _reconHowLabel(p, pick?.why, bookId);
  return `<details class="sp-auto-row" data-recon-id="${idSafe}">
    <summary>
      <span class="sp-amt">${_stripeFmtMoney(p.amount, p.currency)}</span>
      ${bookCoverHtml(bookId, 'small')}
      <span class="sp-auto-info"><span class="sp-auto-book">${escapeHtml(BOOKS[bookId]?.title || '')}${qty > 1 ? ` × ${qty}` : ''}</span><span class="sp-meta">${escapeHtml(_reconMetaLine(p, { short: true }))}</span></span>
      ${how ? `<span class="sp-pill is-green">${how}</span>` : ''}
      <button type="button" class="sp-confirm" data-action="recon.confirmOne" data-id="${idSafe}">Confirm</button>
    </summary>
    <div class="sp-auto-edit">${_reconNeedCard(p, c)}</div>
  </details>`;
}
// A payment confirmed from the list stays in it, faded, until the next sync.
function _reconConfirmedRow(p, done) {
  const book = BOOKS[done.bookId]?.title || '';
  const how = _reconHowLabel(p, done.why, done.bookId);
  return `<div class="sp-auto-row is-done">
    <div class="sp-auto-line">
      <span class="sp-amt">${_stripeFmtMoney(p.amount, p.currency)}</span>
      ${bookCoverHtml(done.bookId, 'small')}
      <span class="sp-auto-info"><span class="sp-auto-book">${escapeHtml(book)}${done.qty > 1 ? ` × ${done.qty}` : ''}</span><span class="sp-meta">${escapeHtml(_reconMetaLine(p, { short: true }))}</span></span>
      ${how ? `<span class="sp-pill is-green">${how}</span>` : ''}
      <span class="sp-confirm is-done">✓ Confirmed</span>
    </div>
  </div>`;
}
let activeStripeSubTab = 'payments';

function switchStripeSubTab(subTabName) {
  const subTabs = ['payments', 'fees'];
  activeStripeSubTab = subTabs.includes(subTabName) ? subTabName : 'payments';
  subTabs.forEach(tab => {
    const btn = document.getElementById('btn-stripetab-' + tab);
    const sec = document.getElementById('stripe-sec-' + tab);
    if (btn && sec) {
      if (tab === activeStripeSubTab) {
        btn.classList.add('active');
        btn.setAttribute('aria-selected', 'true');
        btn.setAttribute('tabindex', '0');
        sec.style.display = '';
      } else {
        btn.classList.remove('active');
        btn.setAttribute('aria-selected', 'false');
        btn.setAttribute('tabindex', '-1');
        sec.style.display = 'none';
      }
    }
  });
  if (activeStripeSubTab === 'fees') {
    taxCentre.call('_tcRenderStatusHeaders');
  }
}

function stripeSubNavKeydown(e) {
  const subTabs = ['payments', 'fees'];
  const currentIdx = subTabs.indexOf(activeStripeSubTab);
  if (currentIdx === -1) return;

  let nextIdx = -1;
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
    nextIdx = (currentIdx + 1) % subTabs.length;
  } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
    nextIdx = (currentIdx - 1 + subTabs.length) % subTabs.length;
  } else if (e.key === 'Home') {
    nextIdx = 0;
  } else if (e.key === 'End') {
    nextIdx = subTabs.length - 1;
  }

  if (nextIdx !== -1) {
    e.preventDefault();
    const nextTab = subTabs[nextIdx];
    switchStripeSubTab(nextTab);
    const targetBtn = document.getElementById('btn-stripetab-' + nextTab);
    if (targetBtn) targetBtn.focus();
  }
}

// Payments confirmed from "Worked out by the app" since the last sync:
// payment id → { bookId, qty, why }. They stay in that list as "✓ Confirmed".
const _reconConfirmedNow = new Map();

function renderReconcile() {
  switchStripeSubTab(activeStripeSubTab);
  taxCentre.call('_tcRenderStatusHeaders');
  const needsEl = document.getElementById('recon-needs');
  const matchedEl = document.getElementById('recon-matched');
  const toolbarEl = document.getElementById('recon-toolbar');
  if (!needsEl) return;

  reconRenderKeyRow();
  _reconInitFolds();
  screens.renderPaymentConfig();
  renderStripePaidNotifyToggle();

  const mem = getReconMemory();
  const lastSyncEl = document.getElementById('recon-last-sync');
  if (lastSyncEl) lastSyncEl.textContent = mem.lastSync ? `Last synced ${new Date(mem.lastSync).toLocaleString()}` : 'Not synced yet';

  const payments = window._reconPayments || [];
  if (!payments.length) {
    draw(needsEl, '<div class="sp-empty"><span class="sp-empty-card" aria-hidden="true"></span><span>Press <b>Sync from Stripe</b> to pull your payments and see which ones still need logging.</span></div>');
    matchedEl.innerHTML = '';
    if (toolbarEl) toolbarEl.style.display = 'none';
    return;
  }

  const needs = [];
  const matched = [];
  const confirmedNow = [];
  // Nothing is recorded while the list is drawn, so one scan serves every row.
  const classifyCtx = { mem, recordedIds: _reconRecordedChargeIds(), logged: _reconLoggedPayments() };
  for (const p of payments) {
    const c = classifyStripePayment(p, classifyCtx);
    if (c.kind === 'recorded' && _reconConfirmedNow.has(p.id)) confirmedNow.push({ p, done: _reconConfirmedNow.get(p.id) });
    if (c.kind === 'dismissed') { matched.push({ p, c, label: 'Not a book sale', tone: 'gray', note: 'You set it aside.' }); continue; }
    if (c.kind === 'recorded') { matched.push({ p, c, label: p.disputed ? 'Disputed' : 'Recorded', tone: p.disputed ? 'red' : 'green', note: (c.bookId && BOOKS[c.bookId] ? `Recorded against ${BOOKS[c.bookId].title}.` : 'Recorded in inventory.')
      + (p.disputed ? ' The customer disputed this payment: answer it in Stripe, and if you lose, undo this sale.' : '') }); continue; }
    if (c.kind === 'artist_transfer') { matched.push({ p, c, label: 'Author transfer', tone: 'green', note: `An author sent you money for sale ${c.ref || ''} they collected. Mark it received on that book's dashboard — it is not a new sale.`.replace(/\s+/g, ' ') }); continue; }
    if (c.kind === 'likely') { matched.push({ p, c, label: 'Likely logged', tone: 'gray', note: 'Matches a sale you already recorded (same amount & date).' }); continue; }
    if (c.kind === 'website') { matched.push({ p, c, label: 'Website', tone: 'green', note: 'Comes in from your website — it reaches your books by itself (see “From your website” on the Orders tab), so there is nothing to record here.' }); continue; }
    if (p.refunded && p.fullyRefunded !== false) { matched.push({ p, c, label: 'Refunded', tone: 'gray', note: 'Refunded in Stripe — no stock to deduct.' }); continue; }
    if (c.kind === 'invoice' && c.inv && c.inv.status === 'paid') { matched.push({ p, c, label: 'Invoice paid', tone: 'green', note: `${c.ref} already marked paid.` }); continue; }
    if (c.kind === 'bigcartel' && c.applied) { matched.push({ p, c, label: 'Big Cartel', tone: 'green', note: `Order ${c.ref} already applied to stock.` }); continue; }
    needs.push({ p, c });
  }

  // Search is the only filter: it finds one payment, the sections do the rest.
  // Blank, not 'flex': the stylesheet owns the toolbar's layout.
  if (toolbarEl) toolbarEl.style.display = payments.length > 6 ? '' : 'none';
  const shown = needs.filter(({ p, c }) => _reconMatchesFilter(p, c)).sort(_reconByDate);
  window._reconShownIds = shown.map(({ p }) => p.id);

  // Two piles: payments whose book the app could tell ("Worked out by the
  // app", one tap each) and the ones that need a book. A refunded or disputed
  // payment always waits for her, whatever the app guessed.
  const ready = [];
  const needYou = [];
  shown.forEach(it => {
    const { pick } = _reconIsPickable(it.c) ? _reconSuggestion(it.p, it.c) : { pick: null };
    if (pick && BOOKS[pick.bookId] && !it.p.refunded && !it.p.disputed) ready.push(it);
    else needYou.push(it);
  });
  window._reconReadyIds = ready.map(({ p }) => p.id);

  let html = '';
  if (needs.length && !shown.length) {
    html = `<div class="sp-empty sp-empty-short"><span>No payments match your search.</span><button type="button" class="btn sp-secondary" ${on.click('reconClearFilters')}>Clear search</button></div>`;
  } else {
    if (ready.length || confirmedNow.length) {
      html += `<section class="sp-sec" aria-labelledby="recon-sec-ready">
        <div class="sp-sec-head">
          <h2 class="sp-sec-title" id="recon-sec-ready">Worked out by the app <span class="sp-sec-count">· ${ready.length} to confirm</span></h2>
          ${ready.length > 1 ? `<button type="button" class="sp-link" data-action="recon.confirmReady">Confirm all ${ready.length}</button>` : ''}
        </div>
        <div class="sp-list">${ready.map(({ p, c }) => _reconAutoRow(p, c)).join('')}${confirmedNow.map(({ p, done }) => _reconConfirmedRow(p, done)).join('')}</div>
      </section>`;
    }
    if (needYou.length) {
      html += `<section class="sp-sec" aria-labelledby="recon-sec-need">
        <div class="sp-sec-head"><h2 class="sp-sec-title" id="recon-sec-need">Needs a book <span class="sp-sec-count">· ${needYou.length} waiting</span></h2></div>
        ${needYou.map(({ p, c }) => _reconNeedCard(p, c)).join('')}
      </section>`;
    }
    if (!ready.length && !needYou.length) html += '<div class="sp-caught-up">All caught up — every payment is sorted.</div>';
  }
  draw(needsEl, html);

  needsEl.querySelectorAll('[data-recon-default]').forEach(input => {
    void reconUpdateDefaults(input.dataset.reconDefault, input.dataset.grouped === '1');
  });

  // ── Done: everything recorded or set aside, each with Undo where it can be undone.
  if (!matched.length) { matchedEl.innerHTML = ''; return; }
  const mem2 = getReconMemory();
  const rows = matched.map(({ p, c, label, tone, note }) => {
    const idSafe = p.id.replace(/[^A-Za-z0-9_]/g, '');
    const canUndo = mem2.dismissed[p.id] || (c.kind === 'recorded' && _reconLiveChargeIds().has(p.id));
    // A recorded payment opens the sale it became, wherever that book is.
    const saleLink = c.kind === 'recorded' && findSaleForCharge(states, p.id, c.bookId)
      ? ` ${moneyLinkHtml({ to: 'sale', charge: p.id, book: c.bookId || '' }, 'Open the sale')}` : '';
    return `<tr data-recon-id="${idSafe}">
    <td class="recon-nowrap">${escapeHtml(p.date)}</td>
    <td class="r money-cell recon-nowrap">${_stripeFmtMoney(p.amount, p.currency)}</td>
    <td>${escapeHtml([p.customer, p.email].filter(Boolean).join(' · ') || p.description || '—')}</td>
    <td><span class="pill ${tone} recon-pill">${label}</span> <span class="recon-status-note">${escapeHtml(note)}${saleLink}</span>${c.kind === 'recorded' && p.feeCurrency && p.fee > 0 ? ` <span class="recon-fee-note">Stripe kept ${escapeHtml(fmt(p.fee, p.feeCurrency))}</span>` : ''}</td>
    <td class="r">${canUndo ? `<button class="btn tag sm" data-action="recon.undo" data-id="${idSafe}">Undo</button>` : ''}</td>
  </tr>`;
  }).join('');
  const wasOpen = !!matchedEl.querySelector('details[open]');
  draw(matchedEl, `<details class="recon-fold recon-done"${wasOpen ? ' open' : ''}>
    <summary>Done · ${matched.length}<span class="recon-fold-sub">recorded or set aside, with Undo</span></summary>
    <div class="recon-fold-body">
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Date</th><th class="r">Amount</th><th>Customer</th><th>Status</th><th></th></tr></thead><tbody id="recon-matched-body">${rows}</tbody></table></div>
    </div>
  </details>`);
}
function _reconFindPayment(idSafe) {
  return (window._reconPayments || []).find(p => p.id.replace(/[^A-Za-z0-9_]/g, '') === idSafe);
}

function _reconReadSaleInputs(idSafe, bookId, grouped = false) {
  const prefix = grouped ? 'recon-g' : 'recon-';
  const amount = Number(document.getElementById(`${prefix}amount-${idSafe}`)?.value);
  const currencyRaw = document.getElementById(`${prefix}currency-${idSafe}`)?.value || '';
  const currency = normalizeCurrencyCode(currencyRaw, '');
  const rateRaw = document.getElementById(`${prefix}rate-${idSafe}`)?.value;
  const rate = rateRaw === '' || rateRaw == null ? null : Number(rateRaw);
  const num = grouped ? '' : String(document.getElementById(`${prefix}num-${idSafe}`)?.value || '').trim();
  if (!Number.isFinite(amount) || amount <= 0) {
    showToast('Enter the amount that was paid in Stripe', 'warn');
    return null;
  }
  if (!/^[A-Z]{3}$/.test(currency)) {
    showToast('Enter the payment currency as a three-letter code, such as EUR or CAD', 'warn');
    return null;
  }
  const bookCurrency = normalizeCurrencyCode(getBookCurrencyCode(BOOKS[bookId]), 'CAD');
  if (currency !== bookCurrency && (!(rate > 0) || !Number.isFinite(rate))) {
    showToast(`Enter how much ${bookCurrency} equals 1 ${currency}`, 'warn');
    return null;
  }
  if (rate != null && (!(rate > 0) || !Number.isFinite(rate))) {
    showToast('Enter a valid conversion rate greater than zero', 'warn');
    return null;
  }
  const rateInput = document.getElementById(`${prefix}rate-${idSafe}`);
  return { amount: roundCents(amount), currency, rate, num,
    rateSource: rateInput?.dataset.manual === '1' ? 'manual' : rateInput?.dataset.source || 'manual',
    rateDate: rateInput?.dataset.rateDate || '',
  };
}

function reconcileRecordSale(idSafe) {
  const p = _reconFindPayment(idSafe);
  if (!p) return;
  // The background sweep may have recorded this charge since the list was
  // painted, without repainting it. Recording it again would count the sale twice.
  if (_reconAlreadyRecorded(p.id)) {
    showToast('This payment is already in your order history', 'warn');
    renderReconcile();
    return;
  }
  const bookId = document.getElementById('recon-book-' + idSafe)?.value;
  const qty = Math.max(1, parseInt(document.getElementById('recon-qty-' + idSafe)?.value, 10) || 1);
  if (!bookId || !BOOKS[bookId]) { showToast('Pick a book first', 'warn'); return; }
  const saleInputs = _reconReadSaleInputs(idSafe, bookId);
  if (!saleInputs) return;
  saleInputs.num ||= stripeOrderNumber(p);
  try {
    _reconApplyPaymentToBook(p, bookId, qty, saleInputs);
  } catch (e) { showToast('Could not record: ' + (e.message || e), 'err'); return; }
  const mem = getReconMemory();
  _reconMarkRecorded(mem, p.id, bookId, saleInputs.num);
  saveReconMemory(mem);
  _reconRememberPicks([{ p, bookId }]);
  _reconSession.logged++;
  if (bookId === activeBook) screens.updateDash();
  showToast(`✓ Logged ${qty}× ${BOOKS[bookId].title}${saleInputs.num ? ` · ${saleInputs.num}` : ''} → stock ${states[bookId].stock}`);
  renderReconcile();
}

function reconcileOpenInvoice(idSafe) {
  const p = _reconFindPayment(idSafe);
  if (!p) return;
  const c = classifyStripePayment(p);
  if (!c.bookId) { showToast('Invoice not found in this app', 'warn'); return; }
  switchBook(c.bookId);
  switchTab('consignment');
  setTimeout(() => { try { if (c.inv) screens.viewInvoice(c.inv.id); } catch (_) { } }, 60);
}

function reconcileDismiss(idSafe) {
  const p = _reconFindPayment(idSafe);
  if (!p) return;
  const mem = getReconMemory();
  mem.dismissed[p.id] = true;
  saveReconMemory(mem);
  _reconSession.dismissed++;
  renderReconcile();
}

// ── Confirm all ready ───────────────────────────────────────────────────────
// Records every row of the Ready section with the book and copies its row
// shows now (she may have changed one). Worked out again at the press, so a
// payment recorded meanwhile (by the background check, or on another device)
// is not recorded twice. A payment in another currency is converted at the
// row's rate, or the payment day's rate when the row has none yet.
function _reconRowPick(id) {
  const idSafe = id.replace(/[^A-Za-z0-9_]/g, '');
  const val = (f) => document.getElementById(`recon-${f}-${idSafe}`)?.value;
  const rateInput = document.getElementById(`recon-rate-${idSafe}`);
  const rate = Number(rateInput?.value);
  return {
    bookId: val('book') || '',
    qty: Math.max(1, parseInt(val('qty'), 10) || 1),
    num: String(val('num') || '').trim(),
    amount: Number(val('amount')),
    currency: normalizeCurrencyCode(val('currency') || '', ''),
    rate: rate > 0 && Number.isFinite(rate) ? rate : null,
    rateSource: rateInput?.dataset.manual === '1' ? 'manual' : rateInput?.dataset.source || '',
    rateDate: rateInput?.dataset.rateDate || '',
  };
}

// The rows of these payments that can be recorded now, with the book and
// copies each row shows (she may have changed one), and how the book was known.
function _reconPicksFor(ids) {
  const mem = getReconMemory();
  const recordedIds = _reconRecordedChargeIds();
  const picks = [];
  let unpicked = 0;
  ids.forEach(id => {
    const p = (window._reconPayments || []).find(x => x.id === id);
    if (!p || p.refunded || p.disputed) return;
    const c = classifyStripePayment(p, { mem, recordedIds });
    if ((c.kind !== 'direct' && c.kind !== 'bigcartel') || !_reconIsPickable(c)) return;
    const row = _reconRowPick(id);
    if (!row.bookId || !BOOKS[row.bookId]) { unpicked++; return; }
    const { pick } = _reconSuggestion(p, c);
    picks.push({ p, ...row, why: pick?.bookId === row.bookId ? pick.why : 'yours' });
  });
  return { picks, unpicked };
}

// Records the picked rows. Worked out again at the press, so a payment
// recorded meanwhile (by the background check, or on another device) is not
// recorded twice. A payment in another currency is converted at the row's
// rate, or the payment day's rate when the row has none yet.
async function _reconRecordPicks(picks) {
  const mem = getReconMemory();
  const done = [];
  let noRate = 0;
  const touched = new Set();
  for (const row of picks) {
    const { p, bookId, qty } = row;
    if (_reconAlreadyRecorded(p.id)) continue;
    const amount = row.amount > 0 && Number.isFinite(row.amount) ? roundCents(row.amount) : p.amount;
    const currency = /^[A-Z]{3}$/.test(row.currency) ? row.currency : normalizeCurrencyCode(p.currency, '');
    const bookCur = normalizeCurrencyCode(getBookCurrencyCode(BOOKS[bookId]), 'CAD');
    let conversion = null;
    if (currency !== bookCur) {
      conversion = row.rate ? { rate: row.rate, source: row.rateSource || 'manual', date: row.rateDate }
        : await resolveStripeRate(p, bookCur);
      if (!(conversion?.rate > 0)) { noRate++; continue; }
    }
    const num = row.num || stripeOrderNumber(p);
    try {
      _reconApplyPaymentToBook(p, bookId, qty, {
        num, amount, currency, rate: conversion?.rate, rateSource: conversion?.source, rateDate: conversion?.date,
        ...(p.cardPresent ? { chan: 'Book Fair', notes: 'Card reader' } : {}),
      });
      _reconMarkRecorded(mem, p.id, bookId, num);
      _reconConfirmedNow.set(p.id, { bookId, qty, why: row.why });
      done.push({ p, bookId, qty });
      _reconSession.logged++;
      touched.add(bookId);
    } catch (e) { console.warn('Recording a Stripe sale from the list failed', e); }
  }
  saveReconMemory(mem);
  _reconRememberPicks(done);
  if (touched.has(activeBook)) screens.updateDash();
  if (typeof window.renderAllOverview === 'function') window.renderAllOverview();
  return { done, noRate };
}

async function reconConfirmReady() {
  const { picks, unpicked } = _reconPicksFor(window._reconReadyIds || []);
  if (!picks.length) {
    showToast(unpicked ? 'Pick a book for at least one payment first' : 'These payments are already recorded', 'warn');
    if (!unpicked) renderReconcile();
    return;
  }
  const left = unpicked ? ` ${unpicked} without a book stay${unpicked === 1 ? 's' : ''} in the list.` : '';
  const ok = await confirmDialog(`Each one takes its copies off stock and adds to your earnings. You can undo any of them from Done.${left}`, {
    title: `Record ${picks.length} sale${picks.length === 1 ? '' : 's'}?`,
    okLabel: `Record ${picks.length}`,
    details: picks.map(r => [`${r.p.date} · ${_stripeFmtMoney(r.p.amount, r.p.currency)}`, `${r.qty} × ${BOOKS[r.bookId].title}`]),
  });
  if (!ok) return;
  const { done, noRate } = await _reconRecordPicks(picks);
  const n = done.length;
  const rateNote = noRate ? ` ${noRate} in another currency wait${noRate === 1 ? 's' : ''} for the day’s exchange rate. Try again shortly.` : '';
  showToast(n ? `✓ Recorded ${n} sale${n === 1 ? '' : 's'}.${rateNote}` : `Nothing was recorded.${rateNote}`, n && !noRate ? 'ok' : 'warn', rateNote ? 6000 : undefined);
  renderReconcile();
}

// Confirm on one line of "Worked out by the app": records that payment as
// the line shows it, with no extra question (the line is the question).
async function reconConfirmOne(idSafe) {
  const p = _reconFindPayment(idSafe);
  if (!p) return;
  const { picks, unpicked } = _reconPicksFor([p.id]);
  if (!picks.length) {
    showToast(unpicked ? 'Pick a book first' : 'This payment is already recorded', 'warn');
    if (!unpicked) renderReconcile();
    return;
  }
  const { done, noRate } = await _reconRecordPicks(picks);
  if (done.length) {
    const { bookId, qty } = done[0];
    showToast(`✓ Logged ${qty}× ${BOOKS[bookId].title} → stock ${states[bookId]?.stock ?? '—'}`);
  } else {
    showToast(noRate ? 'Waiting for the day’s exchange rate. Try again shortly.' : 'Nothing was recorded.', 'warn');
  }
  renderReconcile();
}

// Undo from Done. A payment set aside comes back to the list. A recorded sale
// is voided, the way the Void button in History does it (copies back on the
// shelf, the money out of earnings), and the payment comes back to the list
// to be recorded against the right book. It is never recorded again by itself.
async function reconcileUndo(idSafe) {
  const p = _reconFindPayment(idSafe);
  if (!p) return;
  const mem = getReconMemory();
  if (mem.dismissed[p.id]) {
    delete mem.dismissed[p.id];
    saveReconMemory(mem);
    _reconSession.dismissed = Math.max(0, _reconSession.dismissed - 1);
    renderReconcile();
    return;
  }
  const rows = [];
  Object.entries(states).forEach(([bookId, s]) => (s.hist || []).forEach(h => {
    if (!h.voided && _reconChargeOfRow(h) === p.id) rows.push({ bookId, h });
  }));
  if (!rows.length) { renderReconcile(); return; }
  if (rows.some(({ h }) => h.artistSettlementId)) {
    showToast('Undo the author settlement before undoing this sale.', 'warn', 5000);
    return;
  }
  const ok = await confirmDialog('The copies go back on the shelf and the money comes off your earnings. The payment goes back to the list so you can record it against the right book.', {
    title: 'Undo this sale?',
    okLabel: 'Undo sale',
    details: rows.map(({ bookId, h }) => [`${h.qty} × ${BOOKS[bookId]?.title || 'a book'}`, _stripeFmtMoney(p.amount, p.currency)]),
  });
  if (!ok) return;
  const touched = new Set();
  rows.forEach(({ bookId, h }) => {
    if (!BOOKS[bookId]) return;
    voidSale(bookId, h);
    touched.add(bookId);
  });
  delete mem.recorded[p.id];
  _reconConfirmedNow.delete(p.id);
  mem.reopened[p.id] = true;
  saveReconMemory(mem);
  if (touched.has(activeBook)) { renderAll(); screens.updateDash(); }
  if (typeof window.renderAllOverview === 'function') window.renderAllOverview();
  showToast('Sale undone. The payment is back in the list.');
  renderReconcile();
}

/** A card payment for an order the email scan found: put that order in the books. */
function reconcileApplyOrder(idSafe) {
  const p = _reconFindPayment(idSafe);
  if (!p) return;
  const c = classifyStripePayment(p);
  if (c.scanned) {
    applyOne(c.scanned.id);
    const mem = getReconMemory();
    mem.recorded[p.id] = { bookId: c.scanned.bookId || '', num: c.ref, at: Date.now() };
    saveReconMemory(mem);
    _reconSession.logged++;
    renderReconcile();
  } else {
    showToast('Order not found in scan — record it manually below', 'warn');
  }
}

/** The buttons drawn with data-action; main.js registers them at start-up. */
const paymentsListActions = {
  'recon.confirmReady': () => reconConfirmReady(),
  // Inside a row's summary: the tap confirms, it doesn't open the row.
  'recon.confirmOne': (el, e) => { e?.preventDefault(); void reconConfirmOne(el.dataset.id); },
  'recon.notSale': (el) => reconcileDismiss(el.dataset.id),
  'recon.undo': (el) => reconcileUndo(el.dataset.id),
};

export {
  paymentsListActions,
  reconCancelKey,
  reconClearFilters,
  reconEditKey,
  reconOnFilter,
  reconUpdateDefaults,
  reconcileApplyOrder,
  reconcileDismiss,
  reconcileOpenInvoice,
  reconcileRecordSale,
  reconcileSync,
  reconcileUndo,
  renderReconcile,
  stripeSubNavKeydown,
  switchStripeSubTab,
};
