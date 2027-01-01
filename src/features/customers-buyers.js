// Customers: everyone who has bought, once each, put together from the books, waiting website orders and Stripe.
//
// Aggregates every buyer we can identify into one de-duplicated contact list
// keyed by email. Local order history + scanned-but-unapplied website orders
// work fully offline; a one-tap Stripe pull enriches the list with card buyers
// who may never have been reconciled by hand. Spend is best-effort (kept per
// currency, never mixed) — the Tax Centre remains the source of truth for money.
import { getAllAppliedIds } from '../core/applied-orders.js';
import { orders } from '../core/scanned-orders.js';
import { BOOKS, states } from '../core/store.js';
import { storageGet, writeJson } from '../data/device.js';
import { getBookCurrencyCode, normalizeCurrencyCode, salePayment } from '../lib/money.js';
import { _custEmailKey } from './customers-unsubscribed.js';
import { codeToSymbol } from './pos.js';

const CUSTOMER_STRIPE_KEY = 'lm-customer-stripe';

// ⚡ Bolt Optimization: buildCustomerList() reads this on every buyer-table
// render (each debounced search keystroke and filter change), and a full pull
// is up to 500 payments of JSON. Re-parse only when the stored text changed —
// comparing against the last raw string still picks up a pull saved from
// another tab. Each call gets its own shallow copy of the array, as before.
let _custStripeRaw = null;
let _custStripeRows = [];
export function _loadCustomerStripeCache() {
  try {
    const raw = storageGet(CUSTOMER_STRIPE_KEY, '[]');
    if (raw !== _custStripeRaw) {
      const parsed = JSON.parse(raw);
      _custStripeRows = Array.isArray(parsed) ? parsed : [];
      _custStripeRaw = raw;
    }
    return _custStripeRows.slice();
  }
  catch (_) { return []; }
}
export function _saveCustomerStripeCache(rows) {
  writeJson(CUSTOMER_STRIPE_KEY, rows || []);
}

export function _custUpsert(map, email, name) {
  const key = _custEmailKey(email);
  if (!key) return null;
  let rec = map.get(key);
  if (!rec) {
    rec = {
      email: String(email).trim(), name: '', orders: 0, units: 0,
      books: new Set(), bookIds: new Set(), channels: new Set(), sources: new Set(),
      spend: {}, first: '', last: ''
    };
    map.set(key, rec);
  }
  const nm = String(name || '').trim();
  if (nm && nm.length > rec.name.length) rec.name = nm; // keep the fullest name seen
  return rec;
}
export function _custAddSpend(rec, cur, amt) {
  const c = normalizeCurrencyCode(cur || '', '') || String(cur || '').toUpperCase();
  const n = Number(amt);
  if (!c || !isFinite(n) || n === 0) return;
  rec.spend[c] = (rec.spend[c] || 0) + n;
}
export function _custTouchDate(rec, date) {
  const d = String(date || '').slice(0, 10);
  if (!d) return;
  if (!rec.first || d < rec.first) rec.first = d;
  if (!rec.last || d > rec.last) rec.last = d;
}

// A checkout of several books writes one history row per book, all sharing
// the order number, so "orders" counts distinct order numbers — otherwise a
// one-time buyer of two titles passed the "Repeat buyers" filter and got the
// repeat-customer campaign. A row with no order number counts on its own.
function _custCountOrder(rec, key) {
  if (key == null) { rec.orders++; return; }
  if (!rec.orderKeys) rec.orderKeys = new Set();
  if (rec.orderKeys.has(key)) return;
  rec.orderKeys.add(key);
  rec.orders++;
}

// Build the de-duplicated buyer list from every available source.
export function buildCustomerList() {
  const map = new Map();
  let noEmail = 0;

  // 1) Order history across every book (authoritative, works offline).
  Object.keys(states).forEach(bid => {
    const bk = BOOKS[bid];
    const bookCur = bk ? normalizeCurrencyCode(getBookCurrencyCode(bk), 'CAD') : 'CAD';
    const bookTitle = bk?.title || bid;
    (states[bid].hist || []).forEach(h => {
      if (h.voided || h.gratuity || h.chan === 'Gratuity') return;
      const email = h.shipEmail || h.email || '';
      if (!_custEmailKey(email)) { noEmail++; return; }
      const rec = _custUpsert(map, email, h.shipName || h.customer || '');
      _custCountOrder(rec, h.num ? `${h.chan || ''}|${h.num}` : null);
      rec.units += Number(h.qty) || 0;
      rec.books.add(bookTitle);
      rec.bookIds.add(bid);
      if (h.chan) rec.channels.add(h.chan);
      const isStripe = typeof h.sheetsId === 'string' && h.sheetsId.startsWith('stripe-');
      rec.sources.add(isStripe ? 'Stripe' : (h.chan === 'Website' ? 'Website' : (h.chan || 'Order')));
      const payCur = h.payment?.currency ? normalizeCurrencyCode(h.payment.currency, bookCur) : bookCur;
      const payAmt = h.payment?.amount != null ? salePayment(h).amount : (Number(h.qty) || 0) * (Number(h.price) || 0);
      _custAddSpend(rec, payCur, payAmt);
      _custTouchDate(rec, h.date);
    });
  });

  // 2) Scanned website orders not yet applied — still real buyers. Skip any
  //    whose order number is already in history to avoid double-counting.
  const applied = (typeof getAllAppliedIds === 'function') ? getAllAppliedIds() : new Set();
  (typeof orders !== 'undefined' ? orders : []).forEach(o => {
    if (!_custEmailKey(o.email)) return;
    if (applied.has(o.orderNum) || applied.has(o.id)) return;
    const rec = _custUpsert(map, o.email, o.customer || o.shipName || '');
    _custCountOrder(rec, o.orderNum ? `Website|${o.orderNum}` : null);
    rec.units += Number(o.qty) || 0;
    const bk = o.bookId && BOOKS[o.bookId] ? BOOKS[o.bookId] : null;
    if (bk) {
      rec.books.add(bk.title);
      rec.bookIds.add(o.bookId);
      _custAddSpend(rec, normalizeCurrencyCode(getBookCurrencyCode(bk), 'CAD'), (Number(o.qty) || 0) * (Number(o.price) || bk.listPrice || 0));
    }
    rec.channels.add('Website');
    rec.sources.add('Website');
    _custTouchDate(rec, o.date);
  });

  // 3) Stripe pull cache — discover/enrich card buyers. Only add counts + spend
  //    for buyers we don't already know locally, so payments already reconciled
  //    into history aren't double-counted.
  const knownBeforeStripe = new Set(map.keys());
  _loadCustomerStripeCache().forEach(p => {
    if (p.refunded || !_custEmailKey(p.email)) return;
    const existed = knownBeforeStripe.has(_custEmailKey(p.email));
    const rec = _custUpsert(map, p.email, p.customer || '');
    rec.sources.add('Stripe');
    _custTouchDate(rec, p.date);
    if (!existed) {
      rec.orders++;
      _custAddSpend(rec, p.currency, p.amount);
    }
  });

  /** @type {any[] & { _noEmail?: number }} */
  const list = Array.from(map.values());
  // ⚡ Bolt Optimization: Use string comparison instead of localeCompare for sorting ISO "YYYY-MM-DD" dates
  list.sort((a, b) => {
    const dA = a.last || '';
    const dB = b.last || '';
    return dA > dB ? -1 : (dA < dB ? 1 : 0);
  }); // most recent first
  list._noEmail = noEmail;
  return list;
}

export function _custSpendStr(spend) {
  return Object.keys(spend).sort().map(c => {
    const sym = (typeof codeToSymbol === 'function' ? codeToSymbol(c) : '') || (c + ' ');
    return `${sym}${spend[c].toFixed(2)}`;
  }).join(' · ');
}
