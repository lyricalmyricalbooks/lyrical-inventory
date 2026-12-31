// Finding the rows near a day without reading all of them.
//
// The Bank check compares charges with receipts, and only a receipt from about
// the same week can match. Sorting the receipts into days once means each
// charge looks at that week's handful instead of at every receipt ever filed.
// Pure.

import { dayMs } from './memo-text.js';

const DAY = 86400000;

/**
 * The places in `rows` of the rows dated from `before` days before to `after`
 * days after any of `days` (UTC midnights in ms, as dayMs gives), in the
 * order the rows were given and each once. A row with no readable date is
 * near nothing.
 * @param {{ date?: unknown }[]} rows
 */
export function dayIndex(rows) {
  /** @type {Map<number, number[]>} */
  const byDay = new Map();
  rows.forEach((row, i) => {
    const day = dayMs(row?.date);
    if (!Number.isFinite(day)) return;
    const list = byDay.get(day);
    if (list) list.push(i);
    else byDay.set(day, [i]);
  });
  /** @param {number[]} days @param {number} before @param {number} after @returns {number[]} */
  return function near(days, before, after) {
    const wanted = new Set();
    for (const day of days) for (let d = -before; d <= after; d++) wanted.add(day + d * DAY);
    const found = [];
    for (const day of wanted) for (const i of byDay.get(day) || []) found.push(i);
    return found.sort((a, b) => a - b);
  };
}
