// Pure inventory math — no DOM, no Firestore — so on-hand reconciliation can be
// imported anywhere and unit-tested in isolation.

import { roundCents } from './money.js';
import { channelStats } from './channel-mix.js';
import { localDay } from './calendar-day.js';

/** @typedef {import('../types/ledger').BookState} BookState */
/** @typedef {import('../types/ledger').Book} Book */
/** @typedef {import('../types/ledger').StockTransfer} StockTransfer */
/**
 * A History row (`h`, at index `i`) or a consignment ledger row (`e`), with
 * its insertion order and the on-hand count right after it.
 * @typedef {{ type: 'hist' | 'consign', h?: import('../types/ledger').HistRow, i?: number,
 *   e?: import('../types/ledger').LedgerRow, _ord?: number, _after?: number }} TimelineRow
 */

// A stored count or price as a number. Rows saved from a form, an import or a
// Sheet can hold "2" rather than 2; `total += "2"` would turn a running count
// into text ("02"), so every sum below goes through this. Blank or garbled
// values count as 0, as `|| 0` already treated them.
const num = (v) => Number(v) || 0;

// Derive on-hand stock purely from a book's records: everything ever printed,
// minus direct sales, minus books currently out on consignment, plus any good
// returns that came back. Consignment SALES are excluded — those copies already
// left inventory as a Shipment, so counting them again would double-subtract.
// (There is no "restock" action in the app, so maxPrint is the only baseline.)
/** @param {BookState} s @param {Book} book @returns {number} */
export function deriveOnHand(s, book) {
  if (!book || !Number.isFinite(book.maxPrint)) {
    return (s && s.stock) || 0;
  }
  return Math.max(0, deriveOnHandRaw(s, book));
}

// One number for "books on hand": the stored count is only ever a copy of what
// the records add up to. Every load, live update and merge already set it this
// way (recomputeAfters); saveState does too, so the count a screen reads right
// after a sale, the register's and the website's can never disagree. A book
// with no print run has no baseline, so its stored count is the only count.
/** @param {BookState} s @param {Book} book */
export function syncStoredStock(s, book) {
  if (s && book && Number.isFinite(book.maxPrint)) s.stock = deriveOnHand(s, book);
}

// The same walk without the floor at zero. A count below zero is a records
// problem rather than a shelf, so the screens never show it — but the website
// link sends this number, because the website subtracts its own sales from it
// and a floor here would hide copies it has already counted.
/** @param {BookState} s @param {Book} book @returns {number} */
export function deriveOnHandRaw(s, book) {
  if (!book || !Number.isFinite(book.maxPrint)) {
    return (s && s.stock) || 0;
  }
  let stock = book.maxPrint;
  for (const h of ((s && s.hist) || [])) {
    if (h.voided || h.consignmentLink) continue;
    stock -= num(h.qty);
  }
  for (const e of ((s && s.ledger) || [])) {
    if (e.voided) continue;
    if (e.type === 'Shipment') stock -= num(e.qty);
    else if (e.type === 'Return' && e.status === 'restocked') stock += num(e.qty);
    else if (e.type === 'Inventory Disposal') stock -= num(e.qty);
  }
  return stock;
}

// Full accounting of a print run: where every copy is right now. By identity
// printed === onHand + directSold + consignSold + onConsignment + writtenOff, so
// `unaccounted` is normally 0 — a non-zero value flags drift the records can't
// explain (e.g. maxPrint was edited after sales began).
/** @param {BookState} s @param {Book} book */
export function inventoryBreakdown(s, book) {
  const printed = (book && Number.isFinite(book.maxPrint)) ? book.maxPrint : ((s && s.stock) || 0);
  let directSold = 0, consignSold = 0, gratuities = 0;
  for (const h of ((s && s.hist) || [])) {
    if (h.voided) continue;
    if (h.gratuity) gratuities += num(h.qty);
    else if (h.consignmentLink) consignSold += num(h.qty); // sold through a store
    else directSold += num(h.qty);                    // website / manual / etc.
  }
  let shipped = 0, restocked = 0, writtenOff = 0, returnedOut = 0;
  for (const e of ((s && s.ledger) || [])) {
    if (e.voided) continue;
    if (e.type === 'Shipment') shipped += num(e.qty);
    else if (e.type === 'Inventory Disposal') writtenOff += num(e.qty);
    else if (e.type === 'Return') {
      if (e.status === 'restocked') restocked += num(e.qty);
      else { writtenOff += num(e.qty); returnedOut += num(e.qty); }
    }
  }
  // Publisher-side disposals never sat on consignment, so only unrestocked
  // returns (copies that came back from a store) leave the consignment count.
  const onConsignment = Math.max(0, shipped - consignSold - restocked - returnedOut);
  const onHand = deriveOnHand(s, book);
  const accounted = onHand + directSold + consignSold + gratuities + onConsignment + writtenOff;
  return { printed, onHand, directSold, consignSold, gratuities, onConsignment, writtenOff, unaccounted: printed - accounted };
}

/** Record copies permanently removed from publisher-held inventory. */
export function recordInventoryDisposal(s, disposal) {
  if (!s || !disposal) return null;
  const qty = Number(disposal.qty);
  if (!Number.isInteger(qty) || qty <= 0) return null;
  if (!Array.isArray(s.ledger)) s.ledger = [];
  const entry = {
    id: disposal.id,
    type: 'Inventory Disposal',
    date: disposal.date,
    qty,
    reason: String(disposal.reason || '').trim(),
    notes: String(disposal.notes || '').trim(),
    status: 'written off',
  };
  // Lets the Google Sheet row for the write-off be matched later.
  if (disposal.sheetsId) entry.sheetsId = String(disposal.sheetsId);
  // Which fair it went missing at, so the fair's count back knows about it.
  if (disposal.fair) entry.fair = String(disposal.fair);
  s.ledger.unshift(entry);
  return entry;
}

// On-hand after copies are written off. A book with a print run re-derives
// its count from the records (which now include the disposal); one without
// has no baseline to derive from, so the copies come straight off the stored
// count, never below zero.
/** @param {BookState} s @param {Book} book @param {number} qty @returns {number} */
export function stockAfterDisposal(s, book, qty) {
  if (book && Number.isFinite(book.maxPrint)) return deriveOnHand(s, book);
  return Math.max(0, num(s && s.stock) - num(qty));
}

// Stock change a single timeline row applies to on-hand. Negative = books left
// (a direct sale or a consignment shipment); positive = a good return came back.
// Voided rows and consignment SALES are no-ops: the latter's copies already left
// as a Shipment, so the sale itself doesn't move your on-hand again.
/** @param {TimelineRow} r @returns {number} */
function rowStockDelta(r) {
  if (r.type === 'consign') {
    const e = r.e;
    if (e.voided) return 0;
    if (e.type === 'Shipment') return -num(e.qty);
    if (e.type === 'Return' && e.status === 'restocked') return num(e.qty);
    return 0;
  }
  const h = r.h;
  if (h.voided || h.consignmentLink) return 0;
  return -num(h.qty);
}

// How long a voided row stays visible in the History list before it's swept
// out of the default view to cut clutter. Voided rows already contribute zero
// to every stock/revenue calculation above — this only controls when the row
// itself stops being shown; the underlying record is never touched.
export const VOID_HIDE_AFTER_MS = 60 * 60 * 1000; // ~1 hour

// Whether a voided entry is old enough to disappear from the default History
// view. `now` is injectable (mirrors isLabelUrlExpired in shippo-invoices.js)
// so this stays a pure, easily-testable function. An entry voided before this
// field existed has no `voidedAt` at all — treated as stale immediately,
// since there's no way to know how long ago it happened and it's safe to
// assume it wasn't just now.
export function isVoidStale(entry, now = Date.now()) {
  if (!entry || !entry.voided) return false;
  if (!entry.voidedAt) return true;
  return now - entry.voidedAt > VOID_HIDE_AFTER_MS;
}

// Build the full stock timeline for the History view: every direct sale (from
// history) plus every consignment shipment/return (from the ledger), sorted
// newest→oldest, each tagged with a running `_after` = on-hand immediately after
// that event. The walk starts at the print run (maxPrint) and ends at the
// records-true on-hand, so the column always reconciles the whole journey from
// the full print run down to now — no book silently disappears between them.
// Returned rows are descriptors: { type:'hist', h, i } or { type:'consign', e }.
/** @param {BookState} s @param {Book} book */
export function buildOrderTimeline(s, book) {
  const rowDate = r => r.type === 'consign' ? (r.e.date || '') : (r.h.date || '');
  /** @type {TimelineRow[]} */
  const timeline = ((s && s.hist) || []).map((h, i) => ({ type: 'hist', h, i }));
  for (const e of ((s && s.ledger) || [])) {
    if (e.type === 'Shipment' || e.type === 'Return') timeline.push({ type: 'consign', e });
  }
  // Keep insertion order as a stable tiebreaker so same-day rows don't shuffle.
  timeline.forEach((r, idx) => { r._ord = idx; });
  timeline.sort((a, b) => {
    const da = rowDate(a), db = rowDate(b);
    if (da !== db) return db < da ? -1 : 1;
    return a._ord - b._ord;
  });
  let running = (book && Number.isFinite(book.maxPrint)) ? book.maxPrint : ((s && s.stock) || 0);
  // Write-offs have no row of their own here, but they do reduce on-hand, so
  // fold each one into the walk at its date (any dated after the newest row go
  // into that row) and the newest Stock After agrees with deriveOnHand.
  const disposals = ((s && s.ledger) || [])
    .filter(e => e && e.type === 'Inventory Disposal' && !e.voided)
    .sort((a, b) => ((a.date || '') < (b.date || '') ? -1 : (a.date || '') > (b.date || '') ? 1 : 0));
  let di = 0;
  for (let k = timeline.length - 1; k >= 0; k--) {
    const d = rowDate(timeline[k]);
    while (di < disposals.length && (k === 0 || (disposals[di].date || '') <= d)) {
      running -= num(disposals[di].qty);
      di++;
    }
    running += rowStockDelta(timeline[k]);
    timeline[k]._after = running;
  }
  return timeline;
}

// Deduplicate direct/unnamed sales that are actually duplicates of consignment sales.
// The manual mirror of a consignment sale is often logged on a DIFFERENT date than the
// consignment sale itself, so qty+price is the reliable signal for a duplicate and the
// exact date is only a first-pass preference. We run two passes so existing same-date
// behavior is unchanged: pass 1 prefers an exact same-date match, and pass 2 falls back
// to a qty+price match on any date for consignment sales still without a partner. Each
// consignment sale consumes at most one direct duplicate across both passes.
/** @param {BookState} s */
export function deduplicateDirectConsignmentSales(s) {
  if (!s || !Array.isArray(s.hist)) return;

  // Sync consignmentLink with the selected channel name
  s.hist.forEach(h => {
    if (h.chan === 'Consignment') {
      h.consignmentLink = true;
    } else if (h.consignmentLink) {
      delete h.consignmentLink;
    }
  });

  const consignmentSales = s.hist.filter(h => h.consignmentLink && !h.voided);
  if (consignmentSales.length === 0) return;

  const toRemove = new Set();

  // ⚡ Bolt Optimization: findDuplicate used to re-scan the ENTIRE history array
  // for every consignment sale (twice — once per pass), an O(hist × consignments)
  // walk that grows quadratically as a book's order history piles up over its
  // lifetime. Every eligible Direct-sale candidate matches on `qty` exactly, so
  // indexing candidates by qty (and by qty+date for pass 1) up front turns each
  // lookup into a scan of just the entries sharing that qty, instead of the whole
  // history. Both index passes preserve the original array order, so the "first
  // match wins" tie-break — and every match condition (qty/price epsilon/date) —
  // is untouched; only the search space per lookup shrinks.
  const byQty = new Map(); // qty -> [idx in ascending order]
  const byQtyDate = new Map(); // qty -> Map(date -> [idx in ascending order])
  s.hist.forEach((h, idx) => {
    if (h.consignmentLink || h.gratuity || h.voided) return;
    const chan = (h.chan && h.chan.trim()) ? h.chan : 'Direct';
    if (chan !== 'Direct') return;
    let qtyList = byQty.get(h.qty);
    if (!qtyList) { qtyList = []; byQty.set(h.qty, qtyList); }
    qtyList.push(idx);
    let dateMap = byQtyDate.get(h.qty);
    if (!dateMap) { dateMap = new Map(); byQtyDate.set(h.qty, dateMap); }
    let dateList = dateMap.get(h.date);
    if (!dateList) { dateList = []; dateMap.set(h.date, dateList); }
    dateList.push(idx);
  });

  // Returns the index of a not-yet-removed unlabeled/Direct duplicate of consignment
  // sale `c`, matching qty AND price. When `requireDate` is true, the date must also
  // match exactly.
  const findDuplicate = (c, requireDate) => {
    const candidates = requireDate
      ? (byQtyDate.get(c.qty)?.get(c.date) || [])
      : (byQty.get(c.qty) || []);
    for (const idx of candidates) {
      if (toRemove.has(idx)) continue;
      if (Math.abs(Number(s.hist[idx].price || 0) - Number(c.price || 0)) < 0.01) return idx;
    }
    return -1;
  };

  // Pass 1: prefer an exact same-date duplicate (unchanged behavior).
  const unmatched = [];
  for (const c of consignmentSales) {
    const dIdx = findDuplicate(c, true);
    if (dIdx !== -1) {
      toRemove.add(dIdx);
    } else {
      unmatched.push(c);
    }
  }

  // Pass 2: for consignment sales still without a partner, fall back to a qty+price
  // match on any date — the manual mirror is frequently logged on a different day.
  for (const c of unmatched) {
    const dIdx = findDuplicate(c, false);
    if (dIdx !== -1) {
      toRemove.add(dIdx);
    }
  }

  if (toRemove.size > 0) {
    s.hist = s.hist.filter((_, idx) => !toRemove.has(idx));
  }
}

// Recalculate book stats (sold, revenue, chStats) purely from the current s.hist.
/** @param {BookState} s */
export function recalculateBookStatsFromHistory(s) {
  s.sold = 0;
  s.revenue = 0;
  s.chStats = {};

  (s.hist || []).forEach(h => {
    if (h.voided) return;
    
    // A free copy is counted as a gift wherever it was handed over: a comp
    // given at a fair table must not show up as a Book Fair sale in the
    // channel figures (it carries chan 'Book Fair' and gratuity: true).
    const chan = h.gratuity ? 'Gratuity' : (h.chan || 'Manual');
    const cs = channelStats(s, chan);
    cs.txns++;
    cs.units += num(h.qty);
    if (!h.artistPending) cs.revenue = roundCents(cs.revenue + num(h.qty) * num(h.price));

    if (h.gratuity) return;
    s.sold += num(h.qty);
    if (!h.artistPending) s.revenue = roundCents(s.revenue + num(h.qty) * num(h.price));
  });
}


// Presentational preview of what the order currently sitting in the Manual
// entry form would do to stock, worked out BEFORE anything is saved.
//
// This exists because recordOrder() writes `Math.max(0, stock - qty)`: logging
// five copies when three are on hand silently lands on zero and the two extra
// units disappear from the count with no warning anywhere. The publisher only
// discovers it later, via the on-hand drift banner. Surfacing the shortfall
// while the form is still open is the cheapest place to catch it.
//
// Pure numbers in, description out — it reads nothing and writes nothing, so
// the ledger keeps sole ownership of stock.
export function orderStockPreview(onHand, qty, threshold) {
  const before = Number.isFinite(onHand) && onHand > 0 ? Math.floor(onHand) : 0;
  const units = Number.isFinite(qty) && qty > 0 ? Math.floor(qty) : 0;
  const limit = Number.isFinite(threshold) && threshold > 0 ? Math.floor(threshold) : 0;
  const after = before - units;

  // `after` keeps the true (possibly negative) arithmetic so the shortfall is
  // reportable; `displayAfter` is what a stock count is allowed to read as.
  const base = { before, qty: units, after, displayAfter: Math.max(0, after), shortBy: Math.max(0, -after) };

  if (units === 0) return { ...base, level: 'idle', label: '—' };
  if (after < 0) return { ...base, level: 'short', label: 'Not enough stock' };
  if (after === 0) return { ...base, level: 'out', label: 'Last copies' };
  if (after <= limit) return { ...base, level: 'low', label: 'Low stock' };
  return { ...base, level: 'ok', label: 'In stock' };
}

// Maps a preview level onto the app's pill vocabulary (UX_PATTERNS.md: amber =
// needs attention, green = good, red = error, gray = inert) plus the sentence
// shown underneath it.
export function orderStockPreviewCopy(preview, threshold) {
  const limit = Number.isFinite(threshold) && threshold > 0 ? Math.floor(threshold) : 0;
  switch (preview && preview.level) {
    case 'short':
      return {
        pill: 'red',
        glyph: '✕',
        note: `${preview.shortBy} more ${preview.shortBy === 1 ? 'copy' : 'copies'} than you have on hand — on-hand will stop at 0 and won't match your records.`,
      };
    case 'out':
      return { pill: 'amber', glyph: '●', note: 'This clears the shelf — nothing left on hand after it.' };
    case 'low':
      return { pill: 'amber', glyph: '●', note: `Leaves you at or below your ${limit}-unit alert level.` };
    case 'ok':
      return { pill: 'green', glyph: '✓', note: '' };
    default:
      return { pill: 'gray', glyph: '', note: '' };
  }
}

// ── CLASSIFIED INVENTORY (Publisher vs. Author Held Stock) ──────────────────

/**
 * Derive the full breakdown of on-hand stock into Publisher-held and Author-held copies.
 * Invariant: totalOnHand === publisherOnHand + authorHeld.
 * Author-held stock is bounded within [0, totalOnHand].
 *
 * @param {BookState} s - Book state
 * @param {Book} book - Book catalog definition
 * @returns {{ totalOnHand: number, publisherOnHand: number, authorHeld: number, pctPublisher: number, pctAuthor: number }}
 */
export function deriveStockBreakdown(s, book) {
  const totalOnHand = deriveOnHand(s, book);
  const rawAuthorStock = Number.isFinite(s && s.authorStock) ? Math.floor(s.authorStock) : 0;
  const authorHeld = Math.max(0, Math.min(totalOnHand, rawAuthorStock));
  const publisherOnHand = Math.max(0, totalOnHand - authorHeld);

  const pctPublisher = totalOnHand > 0 ? (publisherOnHand / totalOnHand) * 100 : 0;
  const pctAuthor = totalOnHand > 0 ? (authorHeld / totalOnHand) * 100 : 0;

  return {
    totalOnHand,
    publisherOnHand,
    authorHeld,
    pctPublisher,
    pctAuthor,
  };
}

/**
 * Transfer physical copies between the Publisher and Author.
 *
 * @param {BookState} s - Book state
 * @param {Book} book - Book catalog definition
 * @param {number} delta - Positive = hand off to author; Negative = return from author
 * @param {string} [note] - Optional reason/memo for the transfer
 * @param {string} [isoDate] - Optional ISO date string (defaults to today)
 * @returns {{ breakdown: ReturnType<typeof deriveStockBreakdown>, transfer: StockTransfer | null }}
 */
export function transferAuthorStock(s, book, delta, note = '', isoDate = '') {
  if (!s) return { breakdown: deriveStockBreakdown(s, book), transfer: null };
  const d = Number.isFinite(delta) ? Math.floor(delta) : 0;
  if (d === 0) return { breakdown: deriveStockBreakdown(s, book), transfer: null };

  const currentBreakdown = deriveStockBreakdown(s, book);
  let newAuthorStock = currentBreakdown.authorHeld;

  if (d > 0) {
    // Hand off to author: limited by what the publisher currently holds
    const actualDelta = Math.min(d, currentBreakdown.publisherOnHand);
    newAuthorStock += actualDelta;
  } else {
    // Return from author: limited by what the author currently holds
    const actualDelta = Math.min(Math.abs(d), currentBreakdown.authorHeld);
    newAuthorStock -= actualDelta;
  }

  s.authorStock = Math.max(0, Math.min(currentBreakdown.totalOnHand, newAuthorStock));
  const newBreakdown = deriveStockBreakdown(s, book);
  const moved = newBreakdown.authorHeld - currentBreakdown.authorHeld;

  /** @type {StockTransfer} */
  const transfer = {
    id: 'st_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
    date: (isoDate && isoDate.slice(0, 10)) || localDay(),
    delta: moved,
    direction: d > 0 ? 'to_author' : 'from_author',
    qty: Math.abs(moved),
    note: (note || '').trim(),
    publisherOnHand: newBreakdown.publisherOnHand,
    authorHeld: newBreakdown.authorHeld,
  };

  if (!Array.isArray(s.stockTransfers)) {
    s.stockTransfers = [];
  }
  s.stockTransfers.push(transfer);

  return { breakdown: newBreakdown, transfer };
}

/**
 * Automatically adjust author-held inventory when a sale is fulfilled directly by the author.
 *
 * @param {BookState} s - Book state
 * @param {number} qty - Units sold
 * @param {boolean} isAuthorSale - True if this transaction was submitted/fulfilled by the author
 */
export function deductSaleFromStockBreakdown(s, qty, isAuthorSale) {
  if (!s || !isAuthorSale) return 0;
  const units = Number.isFinite(qty) && qty > 0 ? Math.floor(qty) : 0;
  if (units <= 0) return 0;

  const currentAuthorStock = Number.isFinite(s.authorStock) ? s.authorStock : 0;
  s.authorStock = Math.max(0, currentAuthorStock - units);
  // How many copies actually came out of the author's pile (never more than
  // they held), so a void can give back exactly that.
  return Math.min(units, Math.max(0, currentAuthorStock));
}

/**
 * Take a sale's copies off the publisher's shelf. Stock never goes below
 * zero, so a sale for more copies than are on hand only takes what was
 * there; the row then records that smaller number as `stockTaken`, and
 * `stockToReturn` gives back exactly that on a void. (A book with a print
 * run re-derives its stock from the records afterwards anyway.)
 * @returns {number} copies taken
 */
export function takeSaleStock(s, h, qty) {
  const units = num(qty);
  const onHand = num(s.stock);
  const taken = Math.max(0, Math.min(units, onHand));
  s.stock = Math.max(0, onHand - units);
  if (taken < units) h.stockTaken = taken; else delete h.stockTaken;
  return taken;
}

/** Copies a voided sale puts back on the shelf. Rows from before
 *  `stockTaken` existed give back their full quantity, as they always did. */
export function stockToReturn(h) {
  return Number.isFinite(h?.stockTaken) ? h.stockTaken : num(h?.qty);
}

/** Record on a sale row how many copies came out of the author's pile, when
 *  that is fewer than the row's quantity. */
export function noteAuthorTaken(h, taken) {
  if (taken < num(h.qty)) h.authorTaken = taken; else delete h.authorTaken;
}

/** Copies a voided author-fulfilled sale gives back to the author's pile. */
export function authorStockToReturn(h) {
  return Number.isFinite(h?.authorTaken) ? h.authorTaken : num(h?.qty);
}

