// The Payments page: which Stripe payments have not yet made it into the books.
// Payments the app can place wait for one Confirm; the rest wait for a book.
// What a payment is, and writing its sale, is in stripe-payments.js.
import { BOOKS, activeBook, states } from '../core/store.js';
import { voidSale } from '../actions/sales-ledger.js';
import { placedBeforeState, recordReadyStripeSales, renderStripePaidNotifyToggle, stripeSaleAutoEnabled } from './stripe-auto-sales.js';
import { _stripeFmtMoney } from './stripe-fees.js';
import {
  _reconAlreadyRecorded, _reconApplyPaymentToBook, _reconChargeOfRow, _reconFillSaleFees, _reconLiveChargeIds, _reconLoggedPayments,
  _reconMarkRecorded, _reconRecordedChargeIds, classifyStripePayment, fetchStripePaymentsForReconcile, resolveStripeRate,
} from './stripe-payments.js';
import { _reconConfirmedNow, _reconDefaultQty, _reconIsPickable, _reconSuggestion, paymentPiles, splitByBook } from './payments-piles.js';
import { taxCentre } from './taxcentre-door.js';
import { applyOne } from './website-orders.js';
import { doneTileHtml, needTilesHtml, readyTileHtml } from './payments-cards.js';
import { renderStripeKept } from './stripe-kept.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { moreIconHtml } from '../lib/more-icons.js';
import { describeAge } from '../lib/stripe-fees-report.js';
import { confirmDialog } from '../lib/modal.js';
import { getBookCurrencyCode, normalizeCurrencyCode, roundCents } from '../lib/money.js';
import { STRIPE_BOOK_PICKS_KEY, withPick } from '../lib/stripe-book-picks.js';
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
    if (statusEl && (stripeSaleAutoEnabled() || placedBeforeState() === 'on')) statusEl.textContent = 'Recording the sales that are ready…';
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
    if (btn) { btn.disabled = false; draw(btn, `${moreIconHtml('rotate')}Sync`); }
  }
}

// Worklist view state — kept on the module (not rebuilt each render) so the
// search box keeps focus and the active chip/sort stay put while you work down
// a long list. Session counters reset on every fresh sync.
let _reconFilter = { q: '' };
let _reconSession = { logged: 0, dismissed: 0 };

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
  status.textContent = currency === bookCurrency ? '' : 'Fetching the payment-date exchange rate…';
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
    status.textContent = `Couldn’t get the exchange rate for ${p.date}. Check your connection and retry, or type one under “Rate and order number”. `;
    /** @type {HTMLDetailsElement | null} */ (input.closest('details.sp-order'))?.toggleAttribute('open', true);
    const again = document.createElement('button');
    again.type = 'button';
    again.className = 'btn tag sm';
    again.textContent = 'Retry rate';
    again.addEventListener('click', () => reconUpdateDefaults(id, grouped, false, true));
    status.appendChild(again);
    return;
  }
  const total = Number.isFinite(amount) && amount > 0 ? _stripeFmtMoney(roundCents(amount * rate), bookCurrency) : 'Enter the paid amount';
  const source = overridden ? 'Your exchange rate' : `Reference rate${result.date ? ` · ${result.date}` : ` for ${p.date}`}`;
  status.textContent = currency === bookCurrency ? '' : `${source} · ${total}${grouped ? ' per payment' : ''}`;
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

/** The key's fold opens by itself once, while there is no key: setting Stripe up is never hidden. */
function _reconInitFolds() {
  const el = /** @type {HTMLDetailsElement | null} */ (document.getElementById('recon-keyfold'));
  if (!el || el.dataset.foldInit) return;
  el.dataset.foldInit = '1';
  el.open = !_reconSavedKey();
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

let activeStripeSubTab = 'payments';

/** The payments, or every year of Stripe's fees. @param {string} subTabName */
function switchStripeSubTab(subTabName) {
  activeStripeSubTab = subTabName === 'fees' ? 'fees' : 'payments';
  ['payments', 'fees'].forEach((tab) => {
    const sec = document.getElementById('stripe-sec-' + tab);
    if (sec) sec.style.display = tab === activeStripeSubTab ? '' : 'none';
  });
  if (activeStripeSubTab === 'fees') taxCentre.call('_tcRenderStatusHeaders');
  else renderStripeKept();
}

/** Whether Stripe is connected, and when it was last asked. */
function _reconDrawConnection(lastSync) {
  const has = !!_reconSavedKey(), tile = document.getElementById('recon-connection');
  const title = document.getElementById('recon-conn-title'), line = document.getElementById('recon-last-sync');
  tile?.classList.toggle('is-mint', has);
  tile?.classList.toggle('is-apricot', !has);
  if (title) title.textContent = has ? 'Connected to Stripe' : 'Connect Stripe';
  if (line) line.textContent = lastSync ? `Checked ${describeAge(Date.parse(lastSync))}` : has ? 'Not checked yet' : 'Paste your key in Settings, then sync';
}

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
  _reconDrawConnection(mem.lastSync);

  const payments = window._reconPayments || [];
  if (!payments.length) {
    draw(needsEl, '<div class="sp-empty"><span class="sp-empty-card" aria-hidden="true"></span><span>Press <b>Sync from Stripe</b> to pull your payments and see which ones still need logging.</span></div>');
    matchedEl.innerHTML = '';
    if (toolbarEl) toolbarEl.style.display = 'none';
    return;
  }

  const { needs, matched, confirmedNow } = paymentPiles(payments);

  // Search is the only filter: it finds one payment, the sections do the rest.
  // Blank, not 'flex': the stylesheet owns the toolbar's layout.
  if (toolbarEl) toolbarEl.style.display = payments.length > 6 ? '' : 'none';
  const shown = needs.filter(({ p, c }) => _reconMatchesFilter(p, c)).sort(_reconByDate);
  window._reconShownIds = shown.map(({ p }) => p.id);

  const { ready, needYou } = splitByBook(shown);
  window._reconReadyIds = ready.map(({ p }) => p.id);

  let html = '';
  if (needs.length && !shown.length) {
    html = `<div class="sp-empty sp-empty-short"><span>No payments match your search.</span><button type="button" class="btn sp-secondary" ${on.click('reconClearFilters')}>Clear search</button></div>`;
  } else {
    if (needYou.length) html += needTilesHtml(needYou);
    if (ready.length || confirmedNow.length) html += readyTileHtml(ready, confirmedNow);
    if (!ready.length && !needYou.length) html += '<section class="mp-tile is-mint"><p class="mp-mid">All caught up</p><p>Every payment is sorted.</p></section>';
  }
  draw(needsEl, html);

  needsEl.querySelectorAll('[data-recon-default]').forEach(input => {
    void reconUpdateDefaults(input.dataset.reconDefault, input.dataset.grouped === '1');
  });

  // ── Done: everything recorded or set aside, each with Undo where it can be undone.
  const found = matched.filter(({ p, c }) => _reconMatchesFilter(p, c));
  const wasOpen = !!matchedEl.querySelector('details[open]');
  draw(matchedEl, found.length ? doneTileHtml(found, { dismissed: getReconMemory().dismissed, live: _reconLiveChargeIds(), open: wasOpen }) : '');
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
/** @param {any[]} picks @returns {Promise<{ done: any[], noRate: number }>} */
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
  _reconRecordPicks,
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
  switchStripeSubTab,
};
