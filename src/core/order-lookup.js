// Finding an order without knowing which book it is in.
import { states } from './store.js';
import { findOrderInAnyBook } from '../lib/ship-queue.js';
import { normalizeShippingOrderNumber } from '../lib/shipping-reconciliation.js';

/** The order history entry for an order number, in whichever book it was sold. */
export function findOrderAcrossBooks(orderNumber) {
  const wanted = normalizeShippingOrderNumber(orderNumber);
  if (!wanted) return null;
  // A live copy of the order wins over a voided one, so a label, refund or
  // void lands on the sale that still counts. A voided copy is the fallback.
  const live = findOrderInAnyBook(states, wanted, normalizeShippingOrderNumber);
  if (live) return live;
  for (const [bookId, state] of Object.entries(states)) {
    const entry = (state?.hist || []).find(h => normalizeShippingOrderNumber(h?.num) === wanted);
    if (entry) return { bookId, entry };
  }
  return null;
}

export function allOrderHistory() {
  return Object.values(states).flatMap(state => (Array.isArray(state?.hist) ? state.hist : []));
}
