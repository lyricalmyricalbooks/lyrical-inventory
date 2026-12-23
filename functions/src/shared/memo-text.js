// Remembering what a piece of text worked out to.
//
// The Bank check compares every charge with every receipt. The same few
// thousand shop names and dates come round millions of times, so each is
// worked out once. Only for pure functions of one string: the answer is shared,
// so callers must not change it. When the store is full it starts again.

/**
 * @template T
 * @param {(text: string) => T} work
 * @param {number} [max] how many answers to hold
 * @returns {(text: unknown) => T}
 */
export function memoText(work, max = 20000) {
  /** @type {Map<string, T>} */
  const held = new Map();
  return (text) => {
    const key = String(text || '');
    const known = held.get(key);
    if (known !== undefined) return known;
    const value = work(key);
    if (held.size >= max) held.clear();
    held.set(key, value);
    return value;
  };
}

/** "2026-12-08…" → that day's UTC midnight in ms, or NaN. */
export const dayMs = memoText(text => Date.parse(`${text.slice(0, 10)}T00:00:00Z`));

/** Whole days from a to b (b − a), or null when either is not a date. */
export function wholeDays(a, b) {
  const x = dayMs(a), y = dayMs(b);
  return Number.isFinite(x) && Number.isFinite(y) ? Math.round((y - x) / 86400000) : null;
}
