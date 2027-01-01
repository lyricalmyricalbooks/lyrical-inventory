// Did a save that was on its way when the app closed reach the cloud? Nobody heard the answer, so the cloud's copy is asked.
import { COUNTER_METADATA_KEYS, DERIVED_METADATA_KEYS, UNION_METADATA_KEYS, groupRows, same } from './merge-state.js';

// Worked out again on every device, so what they say proves nothing either way.
const WORKED_OUT = new Set(['after', 'sent', 'sold', 'returned', 'outstanding']);

/**
 * A book save is written whole or not at all. So it arrived when everything it added is there and nothing it changed
 * still reads as it did before. What another device changed afterwards (a void, a payment) doesn't count against it.
 * Unsure means no: the changes are then sent as new ones, and nothing this device recorded is left out.
 * @param {Record<string, any>} before the book the change was made on @param {Record<string, any>} sent
 * @param {Record<string, any>} cloud as it is now. All three by part (splitState)
 */
export function saveArrived(before, sent, cloud) {
  let seen = false;
  /** @param {any} was @param {any} now @param {any} there */
  const fields = (was, now, there) => Object.keys({ ...was, ...now }).every((f) => {
    if (WORKED_OUT.has(f) || same(was[f], now[f])) return true;
    if (same(there[f], now[f])) { seen = true; return true; }
    // What a store owes can come back to the same figure: sold here, then paid there.
    return f === 'amountOwed' || !same(there[f], was[f]);
  });
  /** @param {string} part @param {any[]} was @param {any[]} now @param {any[]} there */
  const rows = (part, was, now, there) => {
    const [b, s, r] = [was, now, there].map((list) => groupRows(part, list));
    return [...new Set([...b.keys(), ...s.keys()])].every((key) => {
      const [old, mine, theirs] = [b, s, r].map((side) => side.get(key) || []);
      if (mine.length !== old.length) {
        const there = mine.length > old.length ? theirs.length >= mine.length : theirs.length <= mine.length;
        if (there) seen = true;
        return there;
      }
      return mine.every((/** @type {any} */ row, /** @type {number} */ i) => same(old[i], row) || (!!theirs[i] && fields(old[i], row, theirs[i])));
    });
  };
  /** @param {any} was @param {any} now @param {any} there */
  const details = (was, now, there) => Object.keys({ ...was, ...now }).every((key) => {
    if (DERIVED_METADATA_KEYS.has(key) || COUNTER_METADATA_KEYS.has(key) || UNION_METADATA_KEYS.has(key) || same(was[key], now[key])) return true;
    const list = [was[key] || [], now[key] || [], there[key] || []];
    if (list.every((l) => Array.isArray(l) && l.every((x) => x?.id != null))) return rows('ledger', list[0], list[1], list[2]);
    return fields({ [key]: was[key] }, { [key]: now[key] }, there);
  });
  return Object.keys(sent).every((part) => (part === 'metadata'
    ? details(before[part] || {}, sent[part], cloud[part] || {})
    : rows(part, before[part] || [], sent[part], cloud[part] || []))) && seen;
}
