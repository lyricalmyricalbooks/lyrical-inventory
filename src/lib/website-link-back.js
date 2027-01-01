// What this app tells the website: its stock, and where a parcel is.
import { refundState } from './carriers/label-refunds.js';
import { deriveOnHandRaw, deriveStockBreakdown } from './inventory.js';
import { roundCents } from './money.js';
import { isPostageExpense, isPostageLinked } from './postage-matching.js';
import { normalizeShippingOrderNumber } from './shipping-reconciliation.js';
import {
  clean, dayOf, hasAppTracking, httpUrl, LABEL_SOURCES, webBookIdsWithRows, WEBSITE_SHIPPED_STATES, wholeCopies,
} from './website-link-order.js';
import { markRefusal } from './website-link-plan.js';

/**
 * The numbers the website sets its stock from, for one book.
 *
 *   onHand    copies on hand now — the ON HAND number the app shows,
 *             including copies held by the author — never below 0
 *   webCopies copies on this book's non-voided website rows
 *   base      unfloored on-hand + webCopies. Importing a
 *             website order lowers on-hand and raises webCopies by the same
 *             amount, so base doesn't move: the website's figure is right
 *             whether or not the order has been brought in yet.
 *   derived   false when the book has no print run, so the count is only
 *             whatever was last typed in and the website should not trust it
 */
export function websiteStockFeed(state = {}, book = {}) {
  const s = /** @type {import('../types/ledger').BookState} */ (state && typeof state === 'object' ? state : {});
  const bk = /** @type {import('../types/ledger').Book} */ (book && typeof book === 'object' ? book : {});
  const raw = deriveOnHandRaw(s, bk);
  // ON HAND as the app shows it: every copy, including those with the author.
  const { totalOnHand } = deriveStockBreakdown(s, bk);
  let webCopies = 0;
  for (const h of (Array.isArray(s.hist) ? s.hist : [])) {
    if (h && h.webOrderId && !h.voided && !h.consignmentLink) webCopies += wholeCopies(h.qty);
  }
  return {
    bookId: clean(bk.id),
    title: clean(bk.title),
    onHand: Math.max(0, Math.floor(Number(totalOnHand) || 0)),
    webCopies,
    // `|| 0` turns a -0 into 0: Firestore stores -0 as a double, and the
    // security rules require whole numbers here.
    base: Math.floor((Number(raw) || 0) + webCopies) || 0,
    derived: Number.isFinite(bk.maxPrint),
  };
}

const CARRIER_NAMES = {
  canadapost: 'Canada Post',
  chitchats: 'Chit Chats',
  usps: 'USPS',
  ups: 'UPS',
  fedex: 'FedEx',
  dhl: 'DHL',
  dhlexpress: 'DHL Express',
  purolator: 'Purolator',
};

/** "canadapost" → "Canada Post"; anything unknown passes through as written. */
export function carrierLabel(value) {
  const text = clean(value);
  if (!text) return '';
  return CARRIER_NAMES[text.toLowerCase().replace(/[\s_-]+/g, '')] || text;
}

/**
 * The postage linked to an order in the Tax Centre, summed: what the website
 * shows as the label's cost. Refunded and test-mode labels don't count.
 * `costCAD` is null when any label's CAD value isn't known yet.
 */
export function linkedPostageFor(orderNumber, expenses = []) {
  const wanted = normalizeShippingOrderNumber(orderNumber);
  if (!wanted) return null;
  const list = Array.isArray(expenses) ? expenses : [];
  const labels = list.filter(e => e && !e.simulated && isPostageExpense(e) && isPostageLinked(e)
    && refundState(e, list) === 'none'
    && normalizeShippingOrderNumber(e.shippingOrderNumber) === wanted);
  if (!labels.length) return null;
  let cost = 0;
  let known = true;
  for (const e of labels) {
    const cad = e.baseAmount != null && !e.fxMissing
      ? Number(e.baseAmount)
      : (String(e.currency || '').toUpperCase() === 'CAD' ? Number(e.amount) : NaN);
    if (Number.isFinite(cad)) cost += cad; else known = false;
  }
  const latest = labels.reduce((a, b) => (String(b.date || '') > String(a.date || '') ? b : a));
  const ref = String(latest.ref || '');
  const source = ref.startsWith('shippo:') ? 'shippo'
    : ref.startsWith('canadapost:') ? 'canadapost'
      : ref.startsWith('chitchats:') ? 'chitchats'
        : 'hand';
  return {
    costCAD: known ? roundCents(cost) : null,
    source,
    carrier: clean(latest.trackingCarrier || latest.carrier),
    service: clean(latest.serviceName || latest.service),
    boughtAt: dayOf(latest.date) || null,
    trackingNumber: clean(latest.trackingNumber),
  };
}

/** The deterministic hash the website echoes: tracking number | carrier | shipped date. */
export function shipmentHash(shipment = {}) {
  return `${clean(shipment.trackingNumber)}|${clean(shipment.carrier)}|${clean(shipment.shippedAt)}`;
}

/**
 * The label to send the website for one order, or null.
 *
 * Read off the order's rows, so every way this app puts tracking on an order
 * (Canada Post, Chit Chats, Shippo, a hand-linked receipt) is covered without
 * a hook in each. Null when no row carries tracking this app set — and never
 * an echo of tracking that came from the website itself.
 *
 * `linkedPostage` (linkedPostageFor) adds the cost, the service and when the
 * label was bought; it is not part of the hash, so a cost arriving later
 * doesn't send the same parcel twice.
 */
export function appShipmentFor(rows = [], linkedPostage = null, web = null) {
  const live = (Array.isArray(rows) ? rows : []).filter(r => r && r.webOrderId && !r.voided);
  const r = live.find(hasAppTracking);
  if (!r) return null;
  const trackingNumber = clean(r.trackingNumber);
  const ff = web && web.fulfillment && typeof web.fulfillment === 'object' ? web.fulfillment : {};
  if (clean(ff.trackingNumber) === trackingNumber && ff.labelSource !== 'inventory-app') return null;
  const lp = linkedPostage && typeof linkedPostage === 'object' ? linkedPostage : {};
  const code = clean(r.carrier).toLowerCase();
  const labelSource = code === 'canadapost' || code === 'chitchats'
    ? code
    : (LABEL_SOURCES.has(lp.source) ? lp.source : 'hand');
  const shipment = {
    carrier: carrierLabel(r.trackingCarrier || r.carrier || lp.carrier),
    service: clean(lp.service),
    trackingNumber,
    trackingUrl: httpUrl(r.trackingUrl),
    labelCostCAD: Number.isFinite(lp.costCAD) ? roundCents(lp.costCAD) : null,
    labelSource,
    boughtAt: lp.boughtAt || null,
    shippedAt: r.shipped ? (dayOf(r.shippedDate) || lp.boughtAt || null) : null,
  };
  shipment.hash = shipmentHash(shipment);
  return shipment;
}

/**
 * What to say about a website order's parcel, in plain words. `shipment` is
 * appShipmentFor for the order; `sentHash` the last one this device sent.
 * @returns {{ tone: 'positive'|'active'|'critical'|'neutral', text: string, next?: string } | null}
 */
export function describeWebShipment(row, shipment, { sentHash = '' } = {}) {
  if (!row || !row.webOrderId || row.voided) return null;
  if (!shipment) {
    if (WEBSITE_SHIPPED_STATES.has(row.webFulfillmentStatus)) {
      return { tone: 'positive', text: row.webFulfillmentStatus === 'collected' ? 'Collected — the website recorded it' : 'Shipped by the website' };
    }
    if (row.fulfilledOnWebsite !== false) return { tone: 'neutral', text: 'Packed on the website' };
    return null;
  }
  const reply = row.webShipment;
  if (reply && clean(reply.hash) === shipment.hash) {
    if (reply.result === 'dispatched') return { tone: 'positive', text: 'Website dispatched it — customer emailed' };
    if (reply.result === 'attached') {
      return {
        tone: 'active',
        text: 'Label is on the website order',
        next: 'Mark the parcel shipped here when it goes out, and the website emails the customer.',
      };
    }
    if (reply.result === 'refused') {
      return {
        tone: 'critical',
        text: `Website couldn’t dispatch: ${clean(reply.reason) || 'no reason given'}`,
        next: 'Sort it out in the website’s Orders screen, then dispatch it there. Nothing was changed on the order.',
      };
    }
    if (reply.result === 'checked') return { tone: 'neutral', text: `Rehearsal: ${clean(reply.reason) || 'checked'}` };
  }
  if (sentHash && sentHash === shipment.hash) return { tone: 'active', text: 'Label sent to the website — waiting for its answer' };
  return { tone: 'active', text: 'Label going to the website' };
}

/**
 * The publish transaction's decisions, from the SERVER's data.
 *
 *   books        { bookId: { hist, ledger, metadata } } as stored
 *   catalog      the stored catalogue ({ bookId: book })
 *   orderDocs    { orderId: websiteOrders doc data | null }
 *   marks        [{ orderId, hash, effect, decisions, replyAt }] — orders this
 *                device believes are in its saved books
 *   shipments    [{ orderId, linkedPostage }] — orders whose label may need
 *                sending; computed here from the saved rows, never the screen
 *   testShipments[{ orderId, shipment }] — a postage rehearsal, test orders only
 *
 * Returns the feed documents to write, the order updates (dotted field paths,
 * only `imported`, `pending` and `app.*`), which marks were accepted, and
 * which labels were sent (`sent`) or were already there (`current`).
 */
export function planWebsitePublish({
  bookIds = [], books = {}, catalog = {}, orderDocs = {}, marks = [], shipments = [], testShipments = [],
  heldOrders = [], now = new Date().toISOString(), build = '', device = '',
} = {}) {
  const feeds = [];
  // Marks are decided first: a held order this transaction marks done no
  // longer holds its books' count.
  const accepted = [];
  const refused = [];
  for (const mark of marks || []) {
    if (!mark || !clean(mark.orderId)) continue;
    const reason = markRefusal(mark, orderDocs[mark.orderId], books);
    if (reason) refused.push({ orderId: mark.orderId, reason });
    else accepted.push(mark);
  }
  const acceptedIds = new Set(accepted.map(m => m.orderId));
  // A website order still waiting here (for a decision, the first go-ahead,
  // or a move to the new storage) may be a sale already typed in by hand: the
  // count would then be short by it, so those books are sent as not to be
  // trusted until it is in.
  const held = new Set();
  for (const h of heldOrders || []) {
    if (!h || acceptedIds.has(h.orderId)) continue;
    (h.books || []).forEach(id => held.add(String(id)));
  }
  for (const id of [...new Set(bookIds || [])]) {
    const parts = books[id];
    const book = catalog && typeof catalog[id] === 'object' && catalog[id] ? catalog[id] : null;
    if (!parts || !book) continue;
    const meta = parts.metadata && typeof parts.metadata === 'object' ? parts.metadata : {};
    const feed = websiteStockFeed(
      { hist: parts.hist || [], ledger: parts.ledger || [], stock: meta.stock, authorStock: meta.authorStock },
      { ...book, id },
    );
    if (held.has(id)) feed.derived = false;
    feeds.push({ bookId: id, doc: { ...feed, bookId: id, at: now, build: clean(build) } });
  }

  const updates = new Map();
  const update = (orderId) => {
    if (!updates.has(orderId)) updates.set(orderId, {});
    return updates.get(orderId);
  };
  const sent = [];
  const current = []; // labels the website already has: nothing to write

  for (const mark of accepted) {
    Object.assign(update(mark.orderId), {
      imported: {
        hash: clean(mark.hash),
        at: now,
        device: clean(device),
        effect: { ...(mark.effect || {}) },
        decisions: { ...(mark.decisions || {}) },
      },
      pending: false,
    });
  }

  const already = (doc) => clean(doc && doc.app && doc.app.shipment && doc.app.shipment.hash);
  for (const item of shipments || []) {
    const doc = orderDocs[item && item.orderId];
    if (!doc || !doc.web || doc.web.test === true) continue;
    const ids = webBookIdsWithRows(doc.web);
    if (!ids.length || ids.some(id => !books[id])) continue; // can't see every row of the order
    const rows = ids.flatMap(id => (books[id].hist || []).filter(h => h && h.webOrderId === item.orderId));
    const shipment = appShipmentFor(rows, item.linkedPostage, doc.web);
    if (!shipment) continue;
    if (shipment.hash === already(doc)) { current.push({ orderId: item.orderId, hash: shipment.hash }); continue; }
    Object.assign(update(item.orderId), { 'app.shipment': shipment, 'app.shipmentWaiting': true });
    sent.push({ orderId: item.orderId, hash: shipment.hash });
  }

  for (const item of testShipments || []) {
    const doc = orderDocs[item && item.orderId];
    if (!doc || !doc.web || doc.web.test !== true || !item.shipment) continue;
    const s = item.shipment;
    const shipment = {
      carrier: carrierLabel(s.carrier),
      service: clean(s.service),
      trackingNumber: clean(s.trackingNumber),
      trackingUrl: httpUrl(s.trackingUrl),
      labelCostCAD: Number.isFinite(s.labelCostCAD) ? roundCents(s.labelCostCAD) : null,
      labelSource: LABEL_SOURCES.has(s.labelSource) ? s.labelSource : 'hand',
      boughtAt: s.boughtAt || null,
      shippedAt: s.shippedAt || null,
    };
    if (!shipment.trackingNumber) continue;
    shipment.hash = shipmentHash(shipment);
    if (shipment.hash === already(doc)) continue;
    Object.assign(update(item.orderId), { 'app.shipment': shipment, 'app.shipmentWaiting': true });
    sent.push({ orderId: item.orderId, hash: shipment.hash });
  }

  return {
    feeds,
    orderUpdates: [...updates.entries()].map(([orderId, data]) => ({ orderId, data })),
    accepted: [...acceptedIds],
    held: [...held],
    refused,
    sent,
    current,
  };
}

// ── The link going quiet ──────────────────────────────────────────────────

// The website checks in every five minutes while the link is on. An hour of
// silence means its link job stopped (a failed deploy, a revoked permission),
// so new website orders and stock updates aren't moving.
export const WEBSITE_QUIET_MS = 60 * 60 * 1000;

/**
 * When the website last checked in, if that was too long ago: the time as an
 * ISO string, else ''. A website that never checked in isn't "quiet" — the
 * link was never switched on — and nothing is said while this device is offline.
 */
export function websiteQuietSince(heartbeatAt, { now = Date.now(), online = true } = {}) {
  if (!online) return '';
  const at = Date.parse(String(heartbeatAt || ''));
  if (!Number.isFinite(at)) return '';
  return now - at > WEBSITE_QUIET_MS ? new Date(at).toISOString() : '';
}

// ── Pre-orders promised ───────────────────────────────────────────────────

/**
 * Copies of a book pre-ordered on the website and not sent yet: they're
 * already taken off on hand, and are copies of the print run that are spoken
 * for. Voided, refunded and given-away rows don't count.
 */
export function promisedPreorders(hist = []) {
  let copies = 0;
  let orders = 0;
  for (const h of hist || []) {
    if (!h || h.preorder !== true || h.voided || h.gratuity || h.webRefunded || h.shipped) continue;
    const qty = Math.max(0, Math.floor(Number(h.qty) || 0));
    if (!qty) continue;
    copies += qty;
    orders += 1;
  }
  return { copies, orders };
}
