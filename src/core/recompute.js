// Everything about a book that is worked out from its records: copies on hand, money taken, each channel's and each shop's
// totals, and the running count beside every line. Run on every load, after every merge and before every save, so no figure
// can drift from the records it comes from.
import { getBook } from './store.js';
import { reconcileConsignmentMirrors } from '../lib/consignment.js';
import {
  buildOrderTimeline, deduplicateDirectConsignmentSales, recalculateBookStatsFromHistory, syncStoredStock,
} from '../lib/inventory.js';

// Keep the "Consignment" line in Sales by channel honest by deriving it from
// the consignment ledger — the canonical record of each sale — instead of
// trusting the running chStats counter. That counter can drift out of sync
// with the per-store tallies (older entries, partial updates, a sale recorded
// before this channel was tracked), which is exactly how a store can show
// "Sold 6" while the channel still reads 0. Rebuilding from the ledger makes
// the figure self-healing on every load and after any void/unvoid.
function reconcileConsignmentChannel(s) {
  if (!Array.isArray(s?.hist)) return;
  let txns = 0, units = 0, revenue = 0;
  for (const h of s.hist) {
    if (!h.consignmentLink || h.voided) continue;
    txns++;
    units += (h.qty || 0);
    revenue += (h.qty || 0) * (h.price || 0);
  }
  if (txns > 0) {
    s.chStats = s.chStats || {};
    s.chStats['Consignment'] = { txns, units, revenue };
  } else if (s.chStats && s.chStats['Consignment']) {
    // No live consignment sales on record — drop a stale all-zero line so it
    // doesn't linger as a confusing "Consignment  0  0  $0.00" row. A non-zero
    // legacy figure is left alone.
    const c = s.chStats['Consignment'];
    if (!(c.txns || c.units || c.revenue)) delete s.chStats['Consignment'];
  }
}

// The ledger is the source of truth for consignment movement. Each store's
// running counters (sent/sold/returned/outstanding) are nudged per action,
// so they can drift out of sync after an offline merge, an interrupted save,
// or a void/unvoid that touched one counter but not another. The classic
// symptom is a phantom "outstanding" that doesn't match sent − sold − returned
// (e.g. 6 sent, 6 sold, but 1 outstanding). Rebuild the unit counters from the
// non-voided ledger so they always reconcile. amountOwed is left untouched —
// payments are settled separately, not purely from these ledger rows.
const STORE_COUNTER = { Shipment: 'sent', Sale: 'sold', Return: 'returned' };
function reconcileStores(s) {
  if (!Array.isArray(s?.stores) || !Array.isArray(s.ledger)) return;
  const tally = new Map();
  const voidedOnly = new Set();
  for (const e of s.ledger) {
    if (e.storeId == null) continue;
    if (e.voided) { voidedOnly.add(e.storeId); continue; }
    let t = tally.get(e.storeId);
    if (!t) { t = { sent: 0, sold: 0, returned: 0 }; tally.set(e.storeId, t); }
    if (Object.hasOwn(STORE_COUNTER, e.type)) t[STORE_COUNTER[e.type]] += e.qty || 0;
  }
  for (const st of s.stores) {
    const t = tally.get(st.id);
    // Skip stores with no ledger history (e.g. legacy data) so we never wipe
    // counters we can't rebuild from events.
    if (t) Object.assign(st, t, { outstanding: Math.max(0, t.sent - t.sold - t.returned) });
    // Every row voided: the order they were voided in can leave copies at the shop that never went there.
    else if (voidedOnly.has(st.id)) st.outstanding = Math.max(0, (st.sent || 0) - (st.sold || 0) - (st.returned || 0));
  }
}

/** @param {any} s the book's records @param {any} [book] the book; the open one when left out */
export function recomputeAfters(s, book) {
  const bk = book || getBook();
  deduplicateDirectConsignmentSales(s);
  // Re-derive consignment mirrors from their canonical ledger rows BEFORE the
  // stats are rebuilt below — recalculateBookStatsFromHistory reads s.hist, so
  // a mirror still carrying a sale's pre-edit amount would book that stale
  // figure as revenue (and the Tax Center would report it) even though the
  // ledger, the store card and the Google Sheet all show the corrected one.
  reconcileConsignmentMirrors(s);
  recalculateBookStatsFromHistory(s);
  syncStoredStock(s, bk);
  reconcileConsignmentChannel(s);
  reconcileStores(s);
  // Stock After mirrors the History view: a single running balance over the
  // full timeline (direct sales + consignment movements) from the print run
  // down to the records-true on-hand. Computing it here too keeps each entry's
  // stored `after` — the value synced to the Google Sheet — agreeing with the
  // app instead of anchoring to a header count that may have drifted.
  for (const r of buildOrderTimeline(s, bk)) {
    if (r.type === 'hist') r.h.after = r._after;
  }
}
