// The ledger rows a website order should have, and what to change in the ones already there.
import { countryName } from './countries.js';
import { stableStringify } from './merge-state.js';
import { normalizeCurrencyCode, roundCents } from './money.js';
import { normalizeShippingOrderNumber } from './shipping-reconciliation.js';
import {
  cents, clean, dayMs, dayOf, fingerprint, fromCents, httpUrl, money_, orderedBookIds, REPLY_REASON_MAX, same,
  shippingMethodOf, WEAK_MATCH_DAYS, webRowUid, WEBSITE_SHIPPED_STATES, websiteBookMoney, websiteOrderNumber,
  websiteTrackingSeen, wholeCopies,
} from './website-link-order.js';

// Order-level money, carried on the first book's row only.
const ORDER_MONEY = ['subtotal', 'discountAmount', 'discountCode', 'discountSource', 'shippingPaid', 'taxPaid', 'totalPaid', 'giftCardPaid', 'webRefundCAD'];
// Everything about what a row is worth. A hand-entered sale keeps its own when
// it is linked, and a price the owner edits stays until the website's money
// for that book changes (`webMoney` is the fingerprint of the website's).
const MONEY_KEYS = new Set(['price', 'cur', 'merchandisePaid', 'payment', 'cadRate', 'date', ...ORDER_MONEY]);

/**
 * The `hist` row each book on a website order should have, built from `web`
 * alone.
 *
 * - One row per book (inventory book id), `qty` = copies that left the shelf
 *   and stayed gone (`net`).
 * - The price is what was paid per copy after the order discount and any
 *   partial refund (websiteBookMoney); `merchandisePaid` holds the exact total.
 *   CAD books are priced in CAD. A book priced in another currency is converted
 *   with the dated rate `cadRateFor(currency, day)` returns (CAD per one unit of
 *   that currency), and the rate is stamped on the row. With no rate the book
 *   goes to `needsRate` instead of being guessed.
 * - Refunded with every copy back on the shelf (`net` 0): the row is voided.
 *   Refunded in full with copies still gone: the row stays, `gratuity:true`,
 *   price 0 and no money at all — the copies are gone and no money stayed.
 * - The order's shipping, tax, discount and totals — and the customer's
 *   address and the website's answer about postage — ride on the first book's
 *   row only, so a two-book order is not counted twice and its rows stay small.
 * - Tracking and the shipped flag come from `web.fulfillment`, except a label
 *   this app sent the website itself (`labelSource: 'inventory-app'`).
 *
 * @returns {{ rows: Array<{bookId: string, row: Record<string, any>}>, needsRate: Array<{bookId, currency, day}>, refundUnknown: boolean }}
 */
export function desiredWebsiteRows(web = {}, /** @type {{ bookCurrencyOf?: (...args: any[]) => any, cadRateFor?: (...args: any[]) => any, shipmentReply?: any }} */ { bookCurrencyOf = () => 'CAD', cadRateFor = () => null, shipmentReply = null } = {}) {
  const out = { rows: [], needsRate: [], refundUnknown: false };
  const orderId = clean(web && web.orderId);
  if (!orderId) return out;
  const books = web.books && typeof web.books === 'object' ? web.books : {};
  const ids = orderedBookIds(web);
  const first = ids[0];
  const num = websiteOrderNumber(web);
  const day = dayOf(web.paidDay) || dayOf(web.paidAt);
  const ff = web.fulfillment && typeof web.fulfillment === 'object' ? web.fulfillment : {};
  const customer = web.customer && typeof web.customer === 'object' ? web.customer : {};
  const address = customer.address && typeof customer.address === 'object' ? customer.address : {};
  const totals = web.totals && typeof web.totals === 'object' ? web.totals : {};
  const refundedFull = web.refundState === 'full' || web.paymentStatus === 'refunded';
  const websiteTracking = ff.labelSource !== 'inventory-app' ? clean(ff.trackingNumber) : '';
  const shipped = WEBSITE_SHIPPED_STATES.has(ff.status);
  const voidedAt = Date.parse(web.sourceUpdatedAt || '') || Date.parse(web.paidAt || '') || 0;
  const reply = shipmentReply && typeof shipmentReply === 'object' && clean(shipmentReply.hash)
    ? { hash: clean(shipmentReply.hash), result: clean(shipmentReply.result), reason: clean(shipmentReply.reason).slice(0, REPLY_REASON_MAX), at: clean(shipmentReply.at) }
    : null;
  const money = websiteBookMoney(web, ids);
  out.refundUnknown = money.refundUnknown;

  for (const bookId of ids) {
    const b = books[bookId] || {};
    const sold = wholeCopies(b.sold);
    const net = Number.isFinite(Number(b.net)) ? wholeCopies(b.net) : Math.max(0, sold - wholeCopies(b.restocked));
    const voided = net <= 0;
    const gratuity = !voided && refundedFull;
    const cur = normalizeCurrencyCode(bookCurrencyOf(bookId), 'CAD');
    const keptCents = gratuity ? 0 : money.books[bookId].kept;
    // Per copy, precise enough that copies × price adds back to the exact total.
    const unitCAD = voided
      ? money.books[bookId].unitNet / 100
      : (net ? keptCents / net / 100 : 0);
    const qty = voided ? Math.max(1, sold) : net;

    let price = 0;
    let payment;
    let cadRate;
    if (!gratuity) {
      if (cur === 'CAD') {
        price = Math.round(unitCAD * 1e6) / 1e6;
      } else {
        const rate = Number(cadRateFor(cur, day));
        if (rate > 0 && Number.isFinite(rate)) {
          cadRate = rate;
          price = Math.round((unitCAD / rate) * 1e6) / 1e6;
          payment = {
            currency: 'CAD',
            amount: fromCents(voided ? Math.round(qty * unitCAD * 100) : keptCents),
            rate: Math.round((1 / rate) * 1e6) / 1e6,
            convertedTotal: roundCents(qty * price),
            rateSource: 'dated',
            rateDate: day,
          };
        } else if (!voided) {
          // A live sale can't be priced without the day's rate. A voided row
          // moves nothing, so it is recorded at 0 rather than held up.
          out.needsRate.push({ bookId, currency: cur, day });
          continue;
        }
      }
    }

    const isFirst = bookId === first;
    // A fully refunded order kept no money at all: none of it is income.
    const orderMoney = isFirst && !refundedFull;
    const uid = webRowUid(orderId, bookId);
    const row = {
      uid,
      sheetsId: uid,
      webOrderId: orderId,
      webHash: clean(web.hash),
      webSourceUpdatedAt: clean(web.sourceUpdatedAt),
      chan: 'Website',
      num,
      date: day,
      qty,
      price,
      cur,
      notes: `Website${clean(web.paymentMethod) ? ` · ${clean(web.paymentMethod)}` : ''}`,
      fulfilledOnWebsite: true,
      voided,
      gratuity,
      webRefunded: refundedFull,
      webRefundState: clean(web.refundState) || 'none',
      webPaymentStatus: clean(web.paymentStatus),
      webFulfillmentStatus: clean(ff.status),
      webTracking: websiteTracking,
      shippingMethod: shippingMethodOf(clean(ff.method)),
      merchandisePaid: fromCents(keptCents),
      subtotal: orderMoney ? money_(totals.subtotal) : 0,
      discountAmount: orderMoney ? money_(totals.discount) : 0,
      discountCode: orderMoney ? clean(totals.discountCode) : '',
      discountSource: orderMoney && money_(totals.discount) > 0 ? 'website' : '',
      shippingPaid: orderMoney ? money_(totals.shipping) : 0,
      taxPaid: orderMoney ? money_(totals.tax) : 0,
      totalPaid: orderMoney ? fromCents(Math.max(0, cents(totals.total) - money.refundCAD)) : 0,
      giftCardPaid: orderMoney ? money_(totals.giftCard) : 0,
      webRefundCAD: orderMoney ? fromCents(money.refundCAD) : 0,
    };
    if (isFirst) {
      Object.assign(row, {
        shipName: clean(customer.name),
        shipEmail: clean(customer.email),
        shipPhone: clean(customer.phone),
        shipAddr1: clean(address.street),
        shipAddr2: clean(address.unit),
        shipCity: clean(address.city),
        shipProvince: clean(address.state),
        shipPostal: clean(address.zip),
        shipCountry: clean(address.country) ? countryName(address.country) : '',
      });
      if (reply) row.webShipment = reply;
    }
    // Every value comes from `web`, so two devices bringing in the same order
    // write the same row and the merge sees one sale, not a clash.
    if (clean(web.paidAt)) row.recordedAt = clean(web.paidAt);
    if (voided && voidedAt) row.voidedAt = voidedAt;
    if (cadRate) row.cadRate = cadRate;
    if (payment) row.payment = payment;
    if (b.preorder) row.preorder = true;
    if (websiteTracking) {
      row.webTrackingSeen = [websiteTracking];
      row.trackingNumber = websiteTracking;
      row.trackingSource = 'website';
      if (clean(ff.trackingCarrier)) row.trackingCarrier = clean(ff.trackingCarrier);
      if (httpUrl(ff.trackingUrl)) row.trackingUrl = httpUrl(ff.trackingUrl);
    }
    if (shipped) {
      row.shipped = true;
      row.shippedDate = dayOf(ff.shippedDay) || day;
    }
    row.webMoney = fingerprint(Object.fromEntries([...MONEY_KEYS].map(k => [k, row[k] ?? null]).concat([['gratuity', gratuity]])));
    out.rows.push({ bookId, row });
  }
  return out;
}

// Fields a person may have edited by hand and the website does not own.
const APP_OWNED = new Set(['notes', 'after', 'recordedAt', 'enteredBy']);
// Fields that only follow the website while the row has no tracking of its own.
const TRACKING_KEYS = new Set(['trackingNumber', 'trackingCarrier', 'trackingUrl', 'trackingSource', 'shipped', 'shippedDate']);

/** True when a newer copy of the order is already on the row than `web` is. */
export function rowIsNewer(existing, web) {
  const had = clean(existing && existing.webSourceUpdatedAt);
  const now = clean(web && web.sourceUpdatedAt);
  return !!had && !!now && had > now;
}

/**
 * What has to change on `existing` to make it the website's row. `null` when
 * nothing does.
 *
 * - A row never goes back to an older copy of the order than it holds
 *   (`webSourceUpdatedAt`): a cached, out-of-date snapshot can't undo a refund.
 * - A linked row keeps its own `sheetsId`, so its Google Sheet row and the
 *   Stripe "already recorded" check stay attached to it.
 * - Notes and who entered it stay as the owner left them.
 * - Money: a hand-entered sale keeps its own price, date and totals when it is
 *   linked (only its link, copies and refund state follow the website); after
 *   that, the website's money is applied only when it changes, so a price the
 *   owner corrected by hand is not put back on every push.
 * - Tracking set in this app is never overwritten by the website's. Tracking
 *   the website sent is replaced — or cleared, when the website drops its
 *   label — and is never mistaken for a label bought here.
 * - A row linked with a tracking number already on it remembers that number
 *   (`webBaselineTracking`) when the website already shipped the order or the
 *   parcel went before the link was switched on, so an old parcel is never
 *   sent as new postage. Otherwise it is a label for this order and is sent.
 *
 * `opts.consentDay` is the day the owner switched the link on (YYYY-MM-DD).
 */
export function rowPatch(existing = {}, desired = {}, { consentDay = '' } = {}) {
  const ex = existing || {};
  if (rowIsNewer(ex, { sourceUpdatedAt: desired.webSourceUpdatedAt })) return null;
  const patch = {};
  const adopting = !ex.webOrderId;
  const seen = [...new Set([...websiteTrackingSeen(ex), clean(desired.webTracking)].filter(Boolean))];
  const tracking = clean(ex.trackingNumber);
  const fromWebsite = !!tracking && seen.includes(tracking);
  const ownTracking = !!tracking && !fromWebsite && tracking !== clean(ex.webBaselineTracking);
  if (adopting && ownTracking && !ex.webBaselineTracking) {
    const websiteShipped = WEBSITE_SHIPPED_STATES.has(desired.webFulfillmentStatus);
    const sent = dayOf(ex.shippedDate) || dayOf(ex.date);
    if (websiteShipped || !consentDay || !sent || sent < consentDay) patch.webBaselineTracking = tracking;
  }
  const keepTracking = !!tracking && !fromWebsite;
  if (seen.length && !same(seen, Array.isArray(ex.webTrackingSeen) ? ex.webTrackingSeen : [])) patch.webTrackingSeen = seen;

  // A hand sale keeps its own money when linked (unless the order was refunded
  // in full, which takes every cent of it away); a website row takes the
  // website's only when the website's changed.
  const moneyFollows = adopting ? !!desired.gratuity : !same(ex.webMoney, desired.webMoney);

  for (const [key, value] of Object.entries(desired || {})) {
    if (value === undefined || APP_OWNED.has(key)) continue;
    if (key === 'sheetsId' && clean(ex.sheetsId)) continue;
    if (key === 'webTrackingSeen') continue; // merged above, never replaced
    if (MONEY_KEYS.has(key) && !moneyFollows) continue;
    if (TRACKING_KEYS.has(key)) {
      if (keepTracking) continue;
      if (key === 'shipped' && ex.shipped && !value) continue;
    }
    if (!same(ex[key], value)) patch[key] = value;
  }
  // The website dropped the label it had sent (a voided label): clear it here
  // too, or it would later read as a label bought in this app.
  if (fromWebsite && !clean(desired.trackingNumber)) {
    ['trackingNumber', 'trackingCarrier', 'trackingUrl', 'trackingSource'].forEach(k => {
      if (clean(ex[k])) patch[k] = '';
    });
  }
  return Object.keys(patch).length ? patch : null;
}

/** A stable handle on a row for a decision made about it later. */
export function rowKey(row) {
  if (!row || typeof row !== 'object') return '';
  if (clean(row.uid)) return `uid:${clean(row.uid)}`;
  if (clean(row.sheetsId)) return `sid:${clean(row.sheetsId)}`;
  return `c:${stableStringify({ num: row.num ?? null, date: row.date ?? null, qty: row.qty ?? null, price: row.price ?? null, chan: row.chan ?? null })}`;
}

function indexesWhere(list, test) {
  const out = [];
  (list || []).forEach((row, i) => { if (test(row, i)) out.push(i); });
  return out;
}

/**
 * Finds what is already in the books for each book on a website order.
 *
 * Per book, one of:
 *   own    — the row this link wrote (same uid, or tagged with this order)
 *   adopt  — a sale entered by hand that is plainly this order: same order
 *            number, the `bc-` id the Gmail import gives it, or a Stripe sale
 *            whose payment belongs to the order's PaymentIntent — and the same
 *            number of copies. It is tagged, never counted twice.
 *   new    — nothing like it; add a row
 *   review — something like it that a person should look at: a strong match
 *            with a different number of copies or void state, several strong
 *            matches, or a sale within three days with the same copies and the
 *            same email or amount.
 * Plus `replace` for a hand sale under a book the website did not sell, once
 * the owner has said it is the same sale (it is voided; the website's row is
 * added in the right book).
 *
 * `decisions[bookId]` holds what the owner chose in the review list:
 * `{ choice: 'same', key }` or `{ choice: 'different' }`.
 */
export function matchExistingRows(web = {}, desired = [], histByBook = {}, /** @type {{ piOfCharge?: (...args: any[]) => any, decisions?: Record<string, any>, bookCurrencyOf?: (...args: any[]) => any }} */ {
  piOfCharge = () => '',
  decisions = {},
  bookCurrencyOf = () => 'CAD',
} = {}) {
  const orderId = clean(web.orderId);
  const num = websiteOrderNumber(web);
  const bcId = num ? `BC-${num.replace(/^#/, '')}` : '';
  const pi = clean(web.stripePaymentIntentId);
  const day = dayOf(web.paidDay) || dayOf(web.paidAt);
  const email = clean(web.customer && web.customer.email).toLowerCase();
  const charged = web.charged && typeof web.charged === 'object' ? web.charged : {};
  const chargedCur = normalizeCurrencyCode(charged.currency, '');
  const chargedAmount = Number(charged.amountMinor) / 100;
  const books = web.books && typeof web.books === 'object' ? web.books : {};
  const totals = web.totals && typeof web.totals === 'object' ? web.totals : {};
  const decided = decisions && typeof decisions === 'object' ? decisions : {};

  const isStrong = (h) => {
    if (!h || typeof h !== 'object' || h.consignmentLink) return false;
    if (h.webOrderId && h.webOrderId !== orderId) return false;
    if (h.webReplacedBy) return false;
    if (num && normalizeShippingOrderNumber(h.num) === num) return true;
    const sid = clean(h.sheetsId);
    if (bcId && sid.toUpperCase() === bcId) return true;
    // A split reader sale's later rows carry "-2", "-3"; they share the charge.
    if (pi && sid.startsWith('stripe-') && clean(piOfCharge(sid.slice('stripe-'.length).replace(/-\d+$/, ''))) === pi) return true;
    return false;
  };

  const sameAmount = (h, bookId) => {
    const qty = Number(h.qty) || 0;
    const total = qty * (Number(h.price) || 0);
    const pay = h.payment;
    if (pay && chargedCur && normalizeCurrencyCode(pay.currency, '') === chargedCur
      && Number.isFinite(chargedAmount) && Math.abs((Number(pay.amount) || 0) - chargedAmount) < 0.005) return true;
    if (normalizeCurrencyCode(bookCurrencyOf(bookId), 'CAD') !== 'CAD') return false;
    const b = books[bookId] || {};
    return Math.abs(total - (Number(b.merchCAD) || 0)) < 0.005 || Math.abs(total - (Number(totals.total) || 0)) < 0.005;
  };

  // What makes a sale look like this order: within three days, the same
  // copies, and the same customer email or the same amount. Null when not.
  const weakMatch = (h, bookId) => {
    if (!h || typeof h !== 'object' || h.webOrderId || h.voided || h.consignmentLink || h.gratuity || h.webReplacedBy) return null;
    const a = dayMs(dayOf(h.date));
    const b = dayMs(day);
    if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a - b) > WEAK_MATCH_DAYS * 86400000) return null;
    if (Number(h.qty) !== wholeCopies((books[bookId] || {}).sold)) return null;
    const viaEmail = !!email && clean(h.shipEmail).toLowerCase() === email;
    const viaAmount = sameAmount(h, bookId);
    return viaEmail || viaAmount ? { sameEmail: viaEmail, sameAmount: viaAmount } : null;
  };

  const results = [];
  const review = [];
  const desiredIds = new Set();
  for (const { bookId, row: d } of desired || []) {
    desiredIds.add(bookId);
    const hist = Array.isArray(histByBook[bookId]) ? histByBook[bookId] : [];
    const own = hist.findIndex(h => h && (h.uid === d.uid || h.webOrderId === orderId));
    if (own !== -1) { results.push({ bookId, kind: 'own', index: own, key: rowKey(hist[own]) }); continue; }

    const decision = decided[bookId] || null;
    if (decision && decision.choice === 'different') { results.push({ bookId, kind: 'new' }); continue; }
    if (decision && decision.choice === 'same' && decision.key) {
      const chosen = hist.findIndex(h => rowKey(h) === decision.key);
      if (chosen !== -1) { results.push({ bookId, kind: 'adopt', index: chosen, key: decision.key, decided: true }); continue; }
    }

    const strong = indexesWhere(hist, isStrong);
    if (strong.length > 1) {
      review.push({ bookId, reason: 'several', candidates: strong.map(i => ({ index: i, key: rowKey(hist[i]), row: hist[i] })) });
      continue;
    }
    if (strong.length === 1) {
      const i = strong[0];
      const h = hist[i];
      const qtyOk = Number(h.qty) === wholeCopies((books[bookId] || {}).sold) || Number(h.qty) === d.qty;
      const voidOk = !!h.voided === !!d.voided;
      if (qtyOk && voidOk) { results.push({ bookId, kind: 'adopt', index: i, key: rowKey(h) }); continue; }
      review.push({ bookId, reason: qtyOk ? 'voided' : 'qty', candidates: [{ index: i, key: rowKey(h), row: h }] });
      continue;
    }
    const weak = indexesWhere(hist, h => !!weakMatch(h, bookId));
    if (weak.length) {
      review.push({ bookId, reason: 'weak', candidates: weak.map(i => ({ index: i, key: rowKey(hist[i]), row: hist[i], ...weakMatch(hist[i], bookId) })) });
      continue;
    }
    results.push({ bookId, kind: 'new' });
  }

  // The same order recorded under a book the website didn't sell.
  for (const [bookId, histRaw] of Object.entries(histByBook || {})) {
    if (desiredIds.has(bookId)) continue;
    const hist = Array.isArray(histRaw) ? histRaw : [];
    const strong = indexesWhere(hist, h => isStrong(h) && !h.voided && !h.webOrderId);
    if (!strong.length) continue;
    const decision = decided[bookId] || null;
    if (decision && decision.choice === 'different') continue;
    if (decision && decision.choice === 'same' && decision.key) {
      const chosen = hist.findIndex(h => rowKey(h) === decision.key);
      if (chosen !== -1) { results.push({ bookId, kind: 'replace', index: chosen, key: decision.key, decided: true }); continue; }
    }
    review.push({ bookId, reason: 'book', candidates: strong.map(i => ({ index: i, key: rowKey(hist[i]), row: hist[i] })) });
  }

  return { results, review };
}

/**
 * Copies on the server per book for one order: the non-voided rows tagged
 * with it. What the website's own `net` should equal once the order is in.
 */
export function webOrderEffect(histByBook = {}, orderId) {
  const out = {};
  for (const [bookId, hist] of Object.entries(histByBook || {})) {
    for (const h of (Array.isArray(hist) ? hist : [])) {
      if (!h || h.webOrderId !== orderId) continue;
      out[bookId] = (out[bookId] || 0) + (h.voided ? 0 : wholeCopies(h.qty));
    }
  }
  return out;
}

/** The effect a set of desired rows will have once saved. */
export function plannedEffect(rows = []) {
  const out = {};
  for (const { bookId, row } of rows || []) out[bookId] = (out[bookId] || 0) + (row.voided ? 0 : wholeCopies(row.qty));
  return out;
}

/** Two effects agree when every book has the same copies (a missing book is 0). */
export function sameEffect(a = {}, b = {}) {
  const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
  for (const k of keys) if ((Number((a || {})[k]) || 0) !== (Number((b || {})[k]) || 0)) return false;
  return true;
}
