// What to do with each website order: add it, change it, or ask the owner.
import { clean, dayOf, PAYMENT_STATES, WEB_ORDER_VERSION, webBookIdsWithRows, websiteOrderNumber, wholeCopies } from './website-link-order.js';
import { desiredWebsiteRows, matchExistingRows, plannedEffect, rowIsNewer, rowPatch, sameEffect, webOrderEffect } from './website-link-rows.js';

/**
 * Everything one pending website order needs, decided in one place.
 *
 * `ctx`:
 *   histByBook       { bookId: hist[] } — this device's books
 *   knowsBook(id)    the book is in the catalogue
 *   canWrite(id)     the book is loaded and on Firestore (an old-storage book
 *                    can't be checked inside the publish transaction)
 *   bookCurrencyOf, cadRateFor, piOfCharge — see the functions above
 *   decisions        this order's review choices
 *
 * status:
 *   ready   — `actions` (possibly none) make the books match; `effect` is
 *             what the marking transaction will check on the server
 *   review  — `reasons` say what a person has to decide
 *   blocked — `blocked` lists books that must move to the new storage first
 *   test    — a website rehearsal order; `preview` says what it would do
 *   stale   — this device already holds a newer copy of the order; skip it
 *
 * `ctx.consentAt` (when the owner switched the link on) decides whether
 * tracking already on a hand-entered sale is an old parcel or a new label.
 */
export function planWebsiteOrder(doc = {}, ctx = {}) {
  const web = doc && doc.web && typeof doc.web === 'object' ? doc.web : {};
  const orderId = clean(web.orderId) || clean(doc && doc.id);
  const reply = doc && doc.shipmentReply && typeof doc.shipmentReply === 'object' ? doc.shipmentReply : null;
  const unlinked = (Array.isArray(web.unlinked) ? web.unlinked : [])
    .map(u => ({ title: clean(u && u.title), qty: wholeCopies(u && u.qty) }))
    .filter(u => u.qty > 0);
  const base = {
    orderId,
    hash: clean(web.hash),
    num: websiteOrderNumber({ ...web, orderId }),
    day: dayOf(web.paidDay) || dayOf(web.paidAt),
    customer: clean(web.customer && web.customer.name),
    unlinked,
    replyAt: reply ? clean(reply.at) : '',
    replyHash: reply ? clean(reply.hash) : '',
    actions: [],
    reasons: [],
    blocked: [],
    effect: {},
    decisions: ctx.decisions || {},
  };
  if (!orderId || !doc || !doc.web) return { ...base, status: 'review', reasons: [{ reason: 'empty' }] };
  if (Number(web.v) !== WEB_ORDER_VERSION) return { ...base, status: 'review', reasons: [{ reason: 'version' }] };

  const desired = desiredWebsiteRows({ ...web, orderId }, {
    bookCurrencyOf: ctx.bookCurrencyOf, cadRateFor: ctx.cadRateFor, shipmentReply: reply,
  });

  if (web.test === true) {
    const rate = desired.needsRate.map(n => ({ bookId: n.bookId, copies: wholeCopies((web.books || {})[n.bookId]?.net) }));
    return {
      ...base,
      status: 'test',
      preview: [...desired.rows.map((/** @type {{ bookId?: string, row?: any }} */ { bookId, row }) => ({ bookId, copies: row.voided ? 0 : row.qty })), ...rate],
    };
  }
  if (!PAYMENT_STATES.has(web.paymentStatus)) return { ...base, status: 'review', reasons: [{ reason: 'status' }] };

  const involved = webBookIdsWithRows(web);
  const knowsBook = typeof ctx.knowsBook === 'function' ? ctx.knowsBook : () => true;
  const canWrite = typeof ctx.canWrite === 'function' ? ctx.canWrite : () => true;
  const unknown = involved.filter(id => !knowsBook(id));
  if (unknown.length) return { ...base, status: 'review', reasons: unknown.map(bookId => ({ bookId, reason: 'unknown-book' })) };
  const blocked = involved.filter(id => !canWrite(id));
  if (blocked.length) return { ...base, status: 'blocked', blocked };
  if (desired.needsRate.length) {
    return { ...base, status: 'review', reasons: desired.needsRate.map(n => ({ bookId: n.bookId, reason: 'rate', currency: n.currency, day: n.day })) };
  }
  if (desired.refundUnknown) return { ...base, status: 'review', reasons: [{ reason: 'refund-currency', currency: clean(web.refund && web.refund.currency) }] };

  const histByBook = ctx.histByBook || {};
  const match = matchExistingRows({ ...web, orderId }, desired.rows, histByBook, {
    piOfCharge: ctx.piOfCharge, decisions: ctx.decisions, bookCurrencyOf: ctx.bookCurrencyOf,
  });
  if (match.review.length) return { ...base, status: 'review', reasons: match.review };

  const desiredBy = new Map(desired.rows.map(r => [r.bookId, r.row]));
  // This device already holds a newer copy of the order (the inbox handed over
  // an out-of-date one): leave it, and don't mark it done either.
  if (match.results.some(r => (r.kind === 'own') && rowIsNewer((histByBook[r.bookId] || [])[r.index], web))) {
    return { ...base, status: 'stale' };
  }
  const actions = [];
  for (const r of match.results) {
    if (r.kind === 'new') { actions.push({ kind: 'new', bookId: r.bookId, row: desiredBy.get(r.bookId) }); continue; }
    if (r.kind === 'replace') { actions.push({ kind: 'replace', bookId: r.bookId, key: r.key, replacedBy: orderId }); continue; }
    const existing = (histByBook[r.bookId] || [])[r.index];
    const patch = rowPatch(existing, desiredBy.get(r.bookId), { consentDay: dayOf(ctx.consentAt) });
    actions.push({ kind: r.kind, bookId: r.bookId, key: r.key, uid: desiredBy.get(r.bookId).uid, patch });
  }
  return { ...base, status: 'ready', actions, effect: plannedEffect(desired.rows) };
}

/**
 * One line per plan for the first-run summary:
 * "X new · Y already in your books (will be linked) · Z need you".
 */
export function summarizePlans(plans = []) {
  let fresh = 0, linked = 0, needYou = 0, blocked = 0, tests = 0, upToDate = 0;
  for (const p of plans || []) {
    if (!p) continue;
    if (p.status === 'review') needYou++;
    else if (p.status === 'blocked') blocked++;
    else if (p.status === 'test') tests++;
    else if (p.status === 'ready') {
      if (p.actions.some(a => a.kind === 'adopt' || a.kind === 'replace')) linked++;
      else if (p.actions.some(a => a.kind === 'new')) fresh++;
      else upToDate++;
    }
  }
  return { fresh, linked, needYou, blocked, tests, upToDate };
}

/**
 * Why the server copy can't be marked done yet, or '' when it can. The
 * transaction only marks an order imported once the server's saved rows show
 * the planned copies and carry this exact version of the order.
 */
export function markRefusal(mark = {}, doc = null, books = {}) {
  if (!doc || !doc.web) return 'gone';
  if (clean(doc.web.hash) !== clean(mark.hash)) return 'changed';
  const reply = doc.shipmentReply && typeof doc.shipmentReply === 'object' ? doc.shipmentReply : null;
  if (clean(reply && reply.at) !== clean(mark.replyAt)) return 'changed';
  // A rehearsal order is never recorded, so there are no rows to check: the
  // owner clearing it from the list is enough. A real order can never be
  // cleared this way, and a rehearsal can never be marked as brought in.
  if (doc.web.test === true || mark.test === true) {
    return doc.web.test === true && mark.test === true && !Object.keys(mark.effect || {}).length ? '' : 'test';
  }
  const withRows = webBookIdsWithRows(doc.web);
  const ids = new Set([...withRows, ...Object.keys(mark.effect || {})]);
  const hist = {};
  for (const id of ids) {
    if (!books[id]) return 'book-unavailable';
    hist[id] = Array.isArray(books[id].hist) ? books[id].hist : [];
  }
  if (!sameEffect(webOrderEffect(hist, mark.orderId), mark.effect || {})) return 'not-saved';
  for (const id of withRows) {
    if (!hist[id].some(h => h && h.webOrderId === mark.orderId && clean(h.webHash) === clean(mark.hash))) return 'not-saved';
  }
  if (reply && clean(reply.hash) && withRows.length) {
    const rows = withRows.flatMap(id => hist[id].filter(h => h && h.webOrderId === mark.orderId));
    if (!rows.some(h => h.webShipment && clean(h.webShipment.hash) === clean(reply.hash) && clean(h.webShipment.at) === clean(reply.at))) return 'not-saved';
  }
  return '';
}
