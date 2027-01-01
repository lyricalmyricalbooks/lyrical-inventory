// A website order as this app reads it: its number, its books and its money.
import { toCents } from './cents.js';
import { stableStringify } from './merge-state.js';
import { normalizeCurrencyCode, roundCents } from './money.js';
import { normalizeShippingOrderNumber } from './shipping-reconciliation.js';

/** The `web` shape this build understands. */
export const WEB_ORDER_VERSION = 1;
/** Orders handled per run, so a big backfill can't freeze the screen. */
export const WEBSITE_IMPORT_BATCH = 50;
/** How far apart two dates can be and still look like the same sale. */
export const WEAK_MATCH_DAYS = 3;
/** Website fulfilment states that mean the parcel has left (or been collected). */
export const WEBSITE_SHIPPED_STATES = new Set(['shipped', 'out_for_delivery', 'delivered', 'collected']);
/**
 * Payment states the website pushes. Anything else is held for a person.
 * 'invoiced' is a bookshop's order still to be paid: its copies have left, so it
 * is a sale from the day it was placed. 'cancelled' is one called off before it was paid.
 */
export const PAYMENT_STATES = new Set(['paid', 'refund_pending', 'refunded', 'invoiced', 'cancelled']);
/** Where a label can come from, as the website expects it. */
export const LABEL_SOURCES = new Set(['canadapost', 'chitchats', 'shippo', 'hand']);

export const clean = (value) => String(value ?? '').trim();
export const wholeCopies = (value) => {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 ? n : 0;
};
export const money_ = (value) => roundCents(Number(value) || 0);
export const dayOf = (value) => (/^\d{4}-\d{2}-\d{2}/.test(String(value || '')) ? String(value).slice(0, 10) : '');
export const same = (a, b) => stableStringify(a) === stableStringify(b);
export const httpUrl = (value) => (/^https?:\/\//i.test(clean(value)) ? clean(value) : '');
export const dayMs = (day) => Date.parse(`${day}T12:00:00Z`);
export const cents = toCents;
export const fromCents = (n) => roundCents(n / 100);

/** Short stable fingerprint of a value (FNV-1a), to tell "the website's money changed". */
export function fingerprint(value) {
  const text = stableStringify(value);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}
/** Longest a website reason is kept on a row (the row lives in a size-limited document). */
export const REPLY_REASON_MAX = 200;

/**
 * Splits `total` cents over `weights` in proportion, by largest remainder, so
 * the parts are whole cents and add back to exactly `total`.
 */
export function splitCents(total, weights = []) {
  const w = weights.map(x => Math.max(0, Number(x) || 0));
  const sum = w.reduce((a, b) => a + b, 0);
  const t = Math.max(0, Math.round(Number(total) || 0));
  if (!t || !sum) return w.map(() => 0);
  const exact = w.map(x => (t * x) / sum);
  const parts = exact.map(Math.floor);
  let left = t - parts.reduce((a, b) => a + b, 0);
  const order = exact.map((e, i) => ({ i, r: e - parts[i] })).sort((a, b) => b.r - a.r || a.i - b.i);
  for (let k = 0; left > 0 && k < order.length; k++, left--) parts[order[k].i]++;
  return parts;
}

/** The tracking numbers the website has ever sent for a row (never app tracking). */
export function websiteTrackingSeen(row) {
  const list = Array.isArray(row && row.webTrackingSeen) ? row.webTrackingSeen : [];
  return [...new Set([...list, row && row.webTracking].map(clean).filter(Boolean))];
}

/**
 * Device storage for "this Stripe charge belongs to that PaymentIntent", kept
 * from every Stripe pull. A sale recorded from Stripe Reconcile is keyed by its
 * charge (`stripe-<chargeId>`) while the website names the PaymentIntent, so
 * this is how such a sale is recognised as a website order after a reload.
 */
export const STRIPE_CHARGE_PI_KEY = 'lm-stripe-charge-pi';
const CHARGE_PI_LIMIT = 800;

/** Adds `{ id, piId }` payments to the charge → PaymentIntent map, newest kept. */
export function rememberChargeIntents(map = {}, payments = [], limit = CHARGE_PI_LIMIT) {
  const out = { ...(map && typeof map === 'object' ? map : {}) };
  for (const p of payments || []) {
    const charge = clean(p && p.id);
    const pi = clean(p && p.piId);
    if (!charge || !pi) continue;
    delete out[charge]; // re-insert so it counts as the newest
    out[charge] = pi;
  }
  const keys = Object.keys(out);
  if (keys.length > limit) keys.slice(0, keys.length - limit).forEach(k => { delete out[k]; });
  return out;
}

/** A Shippo test-mode key: its labels are rehearsals and never ship anything. */
export function isShippoTestKey(key) {
  return /^shippo_test_/i.test(clean(key));
}

/** The deterministic row id for one order and one book, the same on every device. */
export function webRowUid(orderId, bookId) {
  return `web-${clean(orderId)}-${clean(bookId)}`;
}

/**
 * The order number the app files the sale under. The website sends
 * `#ABCD-123456-WXYZ` (or `#WEB-<24 hex>` for manual payments); the app's order
 * matching needs a hyphen, so an id without one is given the WEB- prefix.
 */
export function websiteOrderNumber(web = {}) {
  const sent = normalizeShippingOrderNumber(web && web.number);
  if (sent) return sent;
  const id = clean(web && web.orderId).toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (!id) return '';
  return id.includes('-') ? normalizeShippingOrderNumber(id) || `#${id}` : `#WEB-${id}`;
}

/** True for a row the website link wrote or adopted. */
export function isWebsiteRow(row) {
  return !!(row && row.webOrderId);
}

/**
 * True when the row carries a tracking number this app set — a label bought
 * here, or one linked by hand — rather than one the website sent over or one
 * the row already had when it was linked. A test-mode label never counts: its
 * number never scans and must never reach a customer.
 */
export function hasAppTracking(row) {
  const tracking = clean(row && row.trackingNumber);
  if (!tracking || (row && row.trackingSimulated)) return false;
  // Not trackingSource: the app's label flows overwrite the number but leave
  // that tag alone, so only the numbers the website actually sent count.
  return !websiteTrackingSeen(row).includes(tracking) && tracking !== clean(row.webBaselineTracking);
}

/**
 * Whether a website order is the website's to pack. True while the website is
 * handling it and once it has shipped it; false as soon as the owner buys or
 * links a label for it here, so it can be followed like any other parcel.
 */
export function isWebsiteFulfilled(row) {
  if (!row || !row.webOrderId || row.fulfilledOnWebsite === false) return false;
  return !hasAppTracking(row);
}

/** Books on the order that should end up with a row (any copy sold). */
export function webBookIdsWithRows(web = {}) {
  const books = web && web.books && typeof web.books === 'object' ? web.books : {};
  return Object.keys(books).filter(id => {
    const b = books[id] || {};
    return wholeCopies(b.sold) > 0 || wholeCopies(b.net) > 0;
  });
}

export function orderedBookIds(web) {
  const ids = webBookIdsWithRows(web);
  const first = ids.includes(web.firstBook) ? web.firstBook : [...ids].sort()[0];
  return ids.sort((a, b) => {
    if (a === first) return -1;
    if (b === first) return 1;
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

export function shippingMethodOf(method) {
  if (method === 'pickup') return 'Pickup';
  if (method === 'local_delivery') return 'Local delivery';
  return method ? 'Shipping' : '';
}

/**
 * What each book on the order actually brought in, in whole CAD cents, after
 * the order discount and any partial refund — so revenue and the author's
 * share are what the customer really paid.
 *
 * - The discount is shared over the order's lines by their value
 *   (`merchCAD` against the order subtotal, which also holds unlinked copies),
 *   largest remainder, so the cents add back up. A free gift line is simply a
 *   line the discount covered.
 * - A partial refund (in CAD, or converted at the order's own CAD/charged
 *   ratio) first pays for the copies that came back; anything over that comes
 *   off the copies kept, shared the same way. Refunds of shipping or tax beyond
 *   the merchandise are not taken out of the books' sales.
 *
 * @returns {{ books: Record<string, { kept: number, unitNet: number }>, refundCAD: number, refundUnknown: boolean }}
 */
export function websiteBookMoney(web = {}, ids = webBookIdsWithRows(web)) {
  const books = web.books && typeof web.books === 'object' ? web.books : {};
  const totals = web.totals && typeof web.totals === 'object' ? web.totals : {};
  const merch = ids.map(id => Math.max(0, cents((books[id] || {}).merchCAD)));
  const sumMerch = merch.reduce((a, b) => a + b, 0);
  const subtotal = Math.max(cents(totals.subtotal), sumMerch);
  const discount = Math.max(0, cents(totals.discount));
  const linkedDiscount = subtotal > 0 ? Math.min(sumMerch, Math.round((discount * sumMerch) / subtotal)) : 0;
  const shares = splitCents(linkedDiscount, merch);
  const unitNet = ids.map((id, i) => {
    const sold = wholeCopies((books[id] || {}).sold);
    return sold ? (merch[i] - shares[i]) / sold : 0;
  });
  const netOf = id => {
    const b = books[id] || {};
    return Number.isFinite(Number(b.net)) ? wholeCopies(b.net) : Math.max(0, wholeCopies(b.sold) - wholeCopies(b.restocked));
  };
  const keptValue = ids.map((id, i) => {
    const b = books[id] || {};
    const net = netOf(id);
    // All copies kept: exactly what was paid for them, no rounding drift.
    return net === wholeCopies(b.sold) ? merch[i] - shares[i] : Math.round(net * unitNet[i]);
  });

  let refundCAD = 0;
  let refundUnknown = false;
  if (web.refundState === 'partial' && web.refund && typeof web.refund === 'object') {
    const amount = Math.max(0, Math.round(Number(web.refund.amountMinor) || 0));
    const cur = normalizeCurrencyCode(web.refund.currency, '');
    const charged = web.charged && typeof web.charged === 'object' ? web.charged : {};
    if (cur === 'CAD') refundCAD = amount;
    else if (cur && normalizeCurrencyCode(charged.currency, '') === cur && Number(charged.amountMinor) > 0 && cents(totals.total) > 0) {
      refundCAD = Math.round((amount * cents(totals.total)) / Number(charged.amountMinor));
    } else if (amount > 0) refundUnknown = true;
  }
  const restockedValue = ids.reduce((sum, id, i) => sum + Math.round(wholeCopies((books[id] || {}).restocked) * unitNet[i]), 0);
  const extra = Math.max(0, refundCAD - restockedValue);
  const extraShares = splitCents(Math.min(extra, keptValue.reduce((a, b) => a + b, 0)), keptValue);
  const out = {};
  ids.forEach((id, i) => { out[id] = { kept: Math.max(0, keptValue[i] - extraShares[i]), unitNet: unitNet[i] }; });
  return { books: out, refundCAD, refundUnknown };
}
