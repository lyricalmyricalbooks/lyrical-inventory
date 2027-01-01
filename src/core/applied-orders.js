// The order numbers already in the books, so an order is never recorded twice. Worked out once and forgotten when a sale changes.
// Build a cross-book set of all order IDs already applied across any session.
// Cached until explicitly invalidated — rebuilt at most once per render cycle.
import { states } from './store.js';

let _appliedIdsCache = null;

export function getAllAppliedIds() {
  if (_appliedIdsCache) return _appliedIdsCache;
  const ids = new Set();
  Object.values(states).forEach(s => {
    (s.doneIds || []).forEach(id => ids.add(id));
    (s.hist || []).forEach(h => { if (h.num) ids.add(h.num); });
  });
  _appliedIdsCache = ids;
  return ids;
}

// Forget the cached set after a sale, a dismissal or a restore changes it.
// Feature modules call this; they can't reassign the cache themselves.
export function invalidateAppliedIds() { _appliedIdsCache = null; }
