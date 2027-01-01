// A Stripe payment and the sale it becomes: reading payments from Stripe,
// telling what each one is for, what was already recorded or set aside, and
// writing the sale to the right book. The Payments page (payments-list.js) and
// the background check both use this.
import { BOOKS, states } from '../core/store.js';
import { getInvoiceSettings } from './invoices.js';
import { writeOrderToLedger } from './sales-ledger.js';
import { _stripeMinorToMajor } from './stripe-fees.js';
import { websiteLinkActive } from './website-link.js';
import { getAllAppliedIds, orders } from './website-orders.js';
import { localDay, today } from '../lib/calendar-day.js';
import { stripeChargeOfRow } from '../lib/money-trail.js';
import { getBookCurrencyCode, normalizeCurrencyCode, roundCents, salePayment } from '../lib/money.js';
import { storageRead, storageSet } from '../lib/safe-storage.js';
import { STRIPE_DISMISSALS_KEY, mergeDismissedMap, withDismissals } from '../lib/stripe-dismissals.js';
import { createStripeRateResolver, stripeOrderNumber } from '../lib/stripe-sale-defaults.js';
import { backfillSaleFees, feeFromBalanceTransaction, withSaleFee } from '../lib/stripe-sale-fee.js';
import { STRIPE_CHARGE_PI_KEY, rememberChargeIntents } from '../lib/website-link.js';
import { fetchHistoricalRate } from '../core/exchange-rates.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { isAuthor } from '../core/session.js';
import { saveState } from '../core/book-saves.js';

const RECON_MEMORY_KEY = 'lm-stripe-reconcile';
// Dismissals are shared with the publisher's other devices through the Tax
// Centre document (lib/stripe-dismissals.js); the rest of this memory is a
// per-device convenience, since recorded sales are found in the ledger itself.
function _sharedStripeDismissals() {
  const list = TAX_CENTER?.[STRIPE_DISMISSALS_KEY];
  return Array.isArray(list) ? list : [];
}

function getReconMemory() {
  let m;
  try { m = JSON.parse(storageRead(RECON_MEMORY_KEY) || '{}') || {}; } catch (_) { m = {}; }
  m.recorded = m.recorded || {};   // chargeId -> { bookId, num, at }
  // chargeId -> true: its sale was undone from the Payments list, so it is
  // back in the list to record against the right book.
  m.reopened = m.reopened || {};
  m.dismissed = mergeDismissedMap(m.dismissed || {}, _sharedStripeDismissals());  // chargeId -> true
  // What was dismissed when this copy was read, so saving can tell an Undo
  // (gone since) from a payment this device never knew was set aside.
  Object.defineProperty(m, '_dismissedAtRead', { value: new Set(Object.keys(m.dismissed)), enumerable: false });
  return m;
}

function saveReconMemory(m) {
  storageSet(RECON_MEMORY_KEY, JSON.stringify(m || {}));
  // Authors never see the worklist and can't write the Tax Centre.
  if (!m || isAuthor() || !TAX_CENTER) return;
  const before = m._dismissedAtRead || new Set();
  const now = Object.keys(m.dismissed || {}).filter(id => m.dismissed[id]);
  const changes = [
    // Every dismissal this device holds, including ones made before sharing existed.
    ...now.map(id => ({ id, dismissed: true })),
    ...[...before].filter(id => !m.dismissed?.[id]).map(id => ({ id, dismissed: false })),
  ];
  const list = _sharedStripeDismissals();
  const next = withDismissals(list, changes);
  if (next === list) return;
  TAX_CENTER[STRIPE_DISMISSALS_KEY] = next;
  // Merged with the other devices' copy and kept to send later when offline.
  saveTaxCenter();
}

// Resolve a usable Stripe key: prefer the Tax Center key (where the fees tool
// stores it), then the Invoice Settings key, then whatever is in the field.
function getReconStripeKey() {
  const field = document.getElementById('recon-key');
  const typed = (field?.value || '').trim();
  if (typed) return typed;
  return (TAX_CENTER?.settings?.stripeKey
    || getInvoiceSettings().stripeKey
    || (field && field.value)
    || '').trim();
}

// Persist a freshly-entered key back to the same place the fees tool reads it,
// so the user only ever pastes it once anywhere in the app.
async function _reconPersistKey(key) {
  try {
    if (!TAX_CENTER.settings) TAX_CENTER.settings = {};
    if (TAX_CENTER.settings.stripeKey !== key) {
      TAX_CENTER.settings.stripeKey = key;
      await saveTaxCenter();
    }
  } catch (e) { console.warn('Stripe key persist failed:', e); }
}

// Pull recent charges and normalize them. We expand the PaymentIntent so we can
// read link metadata (book_id/sku) and the richer description that payment
// links attach to the intent rather than the charge.
async function fetchStripePaymentsForReconcile(maxPages = 3, { since = 0 } = {}) {
  const key = getReconStripeKey();
  if (!key) throw new Error('No Stripe key — paste a restricted/secret key first.');
  if (!/^(rk|sk)_/.test(key)) throw new Error("That doesn't look like a Stripe key (expected rk_… or sk_…).");
  await _reconPersistKey(key);

  const out = [];
  let starting_after = null;
  for (let page = 0; page < maxPages; page++) {
    const params = new URLSearchParams({ limit: '100' });
    params.append('expand[]', 'data.payment_intent');
    // The balance transaction carries the fee Stripe kept on the charge.
    params.append('expand[]', 'data.balance_transaction');
    // `since` narrows the window at Stripe's end rather than ours. The manual
    // worklist wants everything recent and passes nothing; a background poll
    // running every few minutes would otherwise drag hundreds of charges across
    // the wire to discover that nothing happened.
    if (since > 0) params.set('created[gte]', String(Math.floor(since / 1000)));
    if (starting_after) params.set('starting_after', starting_after);
    const resp = await fetch(`https://api.stripe.com/v1/charges?${params.toString()}`, {
      headers: { 'Authorization': 'Bearer ' + key },
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      throw new Error(err?.error?.message || `HTTP ${resp.status}`);
    }
    const json = await resp.json();
    for (const ch of (json.data || [])) {
      // Only successful, captured money movements are interesting here.
      if (ch.status !== 'succeeded' || ch.paid === false) continue;
      const pi = (ch.payment_intent && typeof ch.payment_intent === 'object') ? ch.payment_intent : null;
      const metadata = Object.assign({}, pi?.metadata || {}, ch.metadata || {});
      const cur = (ch.currency || '').toUpperCase();
      const fee = feeFromBalanceTransaction(ch.balance_transaction);
      out.push({
        ...(fee || {}),
        id: ch.id,
        piId: pi?.id || (typeof ch.payment_intent === 'string' ? ch.payment_intent : ''),
        amount: _stripeMinorToMajor(ch.amount, cur),
        currency: cur,
        created: (ch.created || 0) * 1000,
        date: localDay((ch.created || 0) * 1000),
        description: (ch.description || pi?.description || '').trim(),
        email: ch.billing_details?.email || ch.receipt_email || '',
        customer: ch.billing_details?.name || '',
        receiptNumber: ch.receipt_number || '',
        refunded: !!ch.refunded || (ch.amount_refunded > 0),
        fullyRefunded: !!ch.refunded,
        amountRefunded: _stripeMinorToMajor(ch.amount_refunded || 0, cur),
        disputed: !!ch.disputed,
        // Tapped or dipped on a card reader, as opposed to typed into a web page.
        cardPresent: /_present$/.test(String(ch.payment_method_details?.type || '')),
        metadata,
      });
    }
    if (!json.has_more || !json.data.length) break;
    starting_after = json.data[json.data.length - 1].id;
    if (page === maxPages - 1) out.truncated = true; // older charges in the window were not read
  }
  // Remember which PaymentIntent each charge belongs to, so a sale recorded
  // from Stripe can be recognised later as a website order (website-link.js).
  try {
    const known = JSON.parse(storageRead(STRIPE_CHARGE_PI_KEY) || '{}');
    localStorage.setItem(STRIPE_CHARGE_PI_KEY, JSON.stringify(rememberChargeIntents(known, out)));
  } catch (_) { /* storage full or blocked: only the link's matching is less sure */ }
  return out;
}

// Build the set of "stripe-<chargeId>" sheetsIds already present in history so a
// payment we previously logged is recognized even on a fresh device / new memory.
// The charge a history row was recorded from. A card-reader sale split across
// books adds "-2", "-3"; a sale recorded again after an Undo adds "-r1", "-r2".
function _reconChargeOfRow(h) {
  return stripeChargeOfRow(h);
}

// Every charge with a sale in history, voided or not, so a sale that was
// refunded and voided is never recorded again by the background check.
function _reconRecordedChargeIds() {
  const ids = new Set();
  Object.values(states).forEach(s => (s.hist || []).forEach(h => {
    const id = _reconChargeOfRow(h);
    if (id) ids.add(id);
  }));
  return ids;
}

// Charges with a sale that still counts (not voided).
function _reconLiveChargeIds() {
  const ids = new Set();
  Object.values(states).forEach(s => (s.hist || []).forEach(h => {
    const id = _reconChargeOfRow(h);
    if (id && !h.voided) ids.add(id);
  }));
  return ids;
}

// Undone from the Payments list and not recorded again since.
function _reconIsReopened(id, mem = getReconMemory()) {
  return !!mem.reopened?.[id] && !mem.recorded[id] && !_reconLiveChargeIds().has(id);
}

// Already in history, so recording it would count the sale twice.
function _reconAlreadyRecorded(id, mem = getReconMemory()) {
  return _reconRecordedChargeIds().has(id) && !_reconIsReopened(id, mem);
}

// Find an invoice (across every book) by its INV-… number.
function _reconFindInvoice(num) {
  for (const bookId of Object.keys(states)) {
    const inv = (states[bookId].invoices || []).find(i => i.num === num);
    if (inv) return { bookId, inv };
  }
  return null;
}

// Soft heuristic: did the publisher likely already log this payment by hand?
// Matches a non-void history entry with the same paid amount+currency within a
// few days. Used only to keep already-handled payments out of the urgent list.
// `near` widens "same amount" to within 10%: before recording on its own, a
// register row in euros holds a live-converted figure (€37.42 for a €40 copy),
// so an exact match would miss the very sale it is guarding against.
// `bookIds`, when the payment says which book(s) it paid for, limits the
// comparison to sales of those books: at a fair most books cost the same, and
// a $20 sale of one title is no reason to hold a $20 tap for another.
// A caller checking a whole list without recording anything in between may
// pass `logged` from _reconLoggedPayments(), so each payment doesn't re-walk
// every book's history (and re-parse every row's date).
function _reconLikelyAlreadyLogged(p, { near = false, logged = _reconLoggedPayments(), bookIds = null } = {}) {
  const target = Math.round(p.amount * 100);
  const slack = near ? target * 0.1 : 0;
  const only = Array.isArray(bookIds) && bookIds.filter(Boolean).length ? new Set(bookIds) : null;
  for (const { cents, time, bookId } of logged.get(p.currency) || []) {
    if (only && !only.has(bookId)) continue;
    if (Math.abs(cents - target) > slack) continue;
    if (Math.abs((time - p.created) / 86400000) <= 3) return true;
  }
  return false;
}

// The paid history rows _reconLikelyAlreadyLogged compares against, read in
// one pass: per currency, each row's amount in cents, its sale day's time and
// its book. A row recorded from a Stripe payment is left out: it belongs to a
// different charge (this one would already read as recorded), so it can't be
// a hand-typed copy of this one. Counting it held every later card sale at the
// same price for three days, so at a fair the second $20 tap waited behind the
// first, and the third behind the second.
function _reconLoggedPayments() {
  const byCurrency = new Map();
  for (const [bookId, s] of Object.entries(states)) {
    for (const h of (s?.hist || [])) {
      if (h.voided || h.gratuity) continue;
      if (typeof h.sheetsId === 'string' && h.sheetsId.startsWith('stripe-')) continue;
      const pay = salePayment(h);
      if (!pay || !pay.amount) continue;
      const cur = normalizeCurrencyCode(pay.currency || '', '');
      if (!byCurrency.has(cur)) byCurrency.set(cur, []);
      byCurrency.get(cur).push({ cents: Math.round(pay.amount * 100), time: new Date(h.date).getTime(), bookId });
    }
  }
  return byCurrency;
}

/** A website order with this id is already in some book's history. */
function websiteOrderInBooks(orderId) {
  const id = String(orderId || '');
  return !!id && Object.values(states).some(s => (s?.hist || []).some(h => h && h.webOrderId === id));
}

// Classify a payment into one of the matchable channels. A caller classifying
// a whole list without recording anything in between may pass the memory and
// recorded-charge set (and logged payments) it built once, so each payment
// doesn't re-read storage and re-scan every book's history.
function classifyStripePayment(p, { mem = getReconMemory(), recordedIds = _reconRecordedChargeIds(), logged } = {}) {

  if (mem.dismissed[p.id]) return { kind: 'dismissed' };
  if ((mem.recorded[p.id] || recordedIds.has(p.id)) && !_reconIsReopened(p.id, mem)) {
    return { kind: 'recorded', bookId: mem.recorded[p.id]?.bookId };
  }

  // A payment taken by the shop's website. Once the website link is running
  // the website sends the order itself, with its books and copies, so the
  // payment is never recorded here by hand (or automatically) as well.
  // The "link is running" mark is per device, so a sale already brought in
  // from the website on another device counts too.
  if (p.metadata?.order_id && (websiteLinkActive() || websiteOrderInBooks(p.metadata.order_id))) {
    return { kind: 'website', ref: String(p.metadata.order_id) };
  }

  // An author forwarding cash they collected for an already-recorded sale.
  // Never a new book sale — it only settles an artistTransfers row.
  if (p.metadata?.kind === 'artist_transfer') {
    return { kind: 'artist_transfer', bookId: p.metadata.transfer_book || null, ref: p.metadata.transfer_num || '' };
  }

  // Our own SKU-tagged links (book payment links / invoices) carry book_id.
  const metaBookId = p.metadata?.book_id && BOOKS[p.metadata.book_id] ? p.metadata.book_id : null;

  // Invoice payment (INV-2026-222 …)
  const invMatch = /\b(INV-\d{4}-\d+)\b/i.exec(p.description) || (p.metadata?.invoice_num ? [null, p.metadata.invoice_num] : null);
  if (invMatch) {
    const found = _reconFindInvoice(invMatch[1]);
    return { kind: 'invoice', ref: invMatch[1], bookId: found?.bookId || metaBookId, inv: found?.inv || null };
  }

  // Big Cartel order (Payment for Big Cartel order #ABCD-123456 …)
  const bcMatch = /Big Cartel order\s*#?\s*([A-Za-z0-9-]+)/i.exec(p.description);
  if (bcMatch) {
    const orderNum = '#' + bcMatch[1].replace(/^#/, '');
    const applied = getAllAppliedIds();
    const isApplied = applied.has(orderNum) || applied.has(bcMatch[1]);
    const scanned = (typeof orders !== 'undefined' ? orders : []).find(o => o.orderNum === orderNum || o.orderNum === bcMatch[1]);
    return { kind: 'bigcartel', ref: orderNum, applied: isApplied, scanned: scanned || null, bookId: scanned?.bookId || metaBookId };
  }

  // A direct charge we can identify by metadata still needs a confirm-click.
  if (metaBookId) return { kind: 'direct', bookId: metaBookId };

  if (_reconLikelyAlreadyLogged(p, { logged })) return { kind: 'likely' };

  return { kind: 'direct', bookId: null };
}

// Apply a sale to a SPECIFIC book (the reconcile worklist records against the
// book the user picks, not necessarily the active one), keyed by a
// deterministic stripe sheetsId. It goes through the same ledger write as a
// sale typed into the order form, so a Stripe sale and a hand-entered one are
// the same kind of row apart from where the money came from.
function _reconApplySaleToBook(bookId, qty, price, payment, chargeId, notes, extra = {}) {
  const row = { shipEmail: extra.email || '' };
  if (extra.auto) row.autoRecorded = true;
  writeOrderToLedger(bookId, {
    num: extra.num || '',
    chan: extra.chan || 'Website',
    qty, price, payment,
    notes: notes || 'Stripe',
    enteredBy: 'Publisher',
    date: extra.date || today(),
    sheetsId: 'stripe-' + chargeId,
    extra: row,
  });
}

// Sales recorded from Stripe before fees were kept get their fee filled in
// from the payments just fetched. The yearly fee filing is untouched: this
// only says which sale each fee came from.
async function _reconFillSaleFees(payments) {
  if (!window.IS_PUBLISHER || isAuthor()) return;
  try {
    const changed = backfillSaleFees(states, payments);
    for (const bookId of changed) await saveState(bookId);
  } catch (e) { console.warn('Filling in Stripe fees on sales failed:', e); }
}

let _rateResolver = null;
/** The exchange rate on the day a payment was made (remembered on this device). */
function resolveStripeRate(payment, bookCurrency, options) {
  _rateResolver ||= createStripeRateResolver({
    fetchRate: fetchHistoricalRate,
    storage: {
      getItem: key => storageRead(key),
      setItem: (key, value) => localStorage.setItem(key, value),
    },
  });
  return _rateResolver(payment, bookCurrency, options);
}

// Shared price/payment derivation so the single + bulk record paths stay in lockstep.
function _reconApplyPaymentToBook(p, bookId, qty, { chan = '', notes = 'Stripe direct', auto = false, num = '', amount, currency, rate, rateSource = '', rateDate = '' } = {}) {
  const bk = BOOKS[bookId];
  if (!bk) throw new Error('Unknown book');
  const bookCur = normalizeCurrencyCode(getBookCurrencyCode(bk), 'CAD');
  const paidCurrency = normalizeCurrencyCode(currency || p.currency, '');
  const paidAmount = Number(amount ?? p.amount);
  if (!/^[A-Z]{3}$/.test(paidCurrency) || !(paidAmount > 0) || !Number.isFinite(paidAmount)) {
    throw new Error('Enter a valid paid amount and three-letter currency code');
  }
  const fxRate = paidCurrency === bookCur ? 1 : Number(rate);
  if (!(fxRate > 0) || !Number.isFinite(fxRate)) throw new Error(`Enter the rate from ${paidCurrency} to ${bookCur}`);
  const convertedTotal = roundCents(paidAmount * fxRate);
  // Keep the per-copy figure precise enough that a quantity greater than one
  // still adds back to the actual converted payment when the total is rounded.
  const price = convertedTotal / qty;
  const payment = withSaleFee({
    currency: paidCurrency,
    amount: roundCents(paidAmount),
    rate: paidCurrency === bookCur ? null : fxRate,
    convertedTotal,
    ref: p.id,
  }, p);
  if (paidCurrency !== bookCur) {
    payment.rateSource = rateSource || 'manual';
    // A looked-up rate keeps the day it is actually from (blank when unknown);
    // only a hand-typed rate is taken as the payment date's.
    payment.rateDate = payment.rateSource === 'manual' ? (rateDate || p.date) : rateDate;
    payment.rateRequestedDate = p.date;
  }
  _reconApplySaleToBook(bookId, qty, price, payment, _reconSaleKey(p.id), notes, {
    date: p.date, email: p.email, chan: chan || (p.cardPresent ? 'In Person' : 'Website'), auto, num: num || stripeOrderNumber(p),
  });
}

// The id a new sale for this charge is filed under. A charge recorded again
// after an Undo takes "-r1", "-r2", so the sync never folds the new sale into
// the voided one it replaces.
function _reconSaleKey(id) {
  let undone = 0;
  Object.values(states).forEach(s => (s.hist || []).forEach(h => {
    if (h.voided && _reconChargeOfRow(h) === id) undone++;
  }));
  return undone ? `${id}-r${undone}` : id;
}

// A charge just recorded by hand: remembered, and no longer reopened.
function _reconMarkRecorded(mem, id, bookId, num) {
  mem.recorded[id] = { bookId, num, at: Date.now() };
  delete mem.reopened[id];
}

export {
  _reconAlreadyRecorded,
  _reconApplyPaymentToBook,
  _reconApplySaleToBook,
  _reconChargeOfRow,
  _reconFillSaleFees,
  _reconLikelyAlreadyLogged,
  _reconLiveChargeIds,
  _reconLoggedPayments,
  _reconMarkRecorded,
  _reconRecordedChargeIds,
  classifyStripePayment,
  fetchStripePaymentsForReconcile,
  getReconMemory,
  getReconStripeKey,
  resolveStripeRate,
  saveReconMemory,
};
