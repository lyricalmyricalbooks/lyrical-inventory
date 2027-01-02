// Which bank charges paid for which costs. Most matches are made by the app and never written down, so the saved links alone
// don't tell: anything that asks if a cost is still free asks here.
import { ledgerCosts, sorted } from './bank-check-sorting.js';
import { bank, withEveryDate } from './bank-check-state.js';

export const isCost = (/** @type {any} */ link) => !!link && link !== 'none' && link !== 'nomatch';

/**
 * Every cost a charge stands for, however it came to: a match the app made by itself (which is never written down), one made by
 * hand, a cost the bank filed, several costs paid together, or one cost paid in parts.
 * @returns {Map<string, { lines: Set<string>, maybe: Set<string>, shared: boolean }>} by the cost's id. `maybe` still waits for a
 *   yes; `shared` is a charge with more than this one cost, or a cost with more than one charge.
 */
export function paidFor() {
  /** @type {Map<string, { lines: Set<string>, maybe: Set<string>, shared: boolean }>} */
  const all = new Map(), costs = ledgerCosts(), known = new Set(costs.map((c) => String(c.id)));
  const at = (/** @type {any} */ id) => { const k = String(id); let t = all.get(k); if (!t) all.set(k, t = { lines: new Set(), maybe: new Set(), shared: false }); return t; };
  const tie = (/** @type {string} */ line, /** @type {any[]} */ ids, shared = ids.length > 1) => {
    for (const id of ids) { const t = at(id); t.lines.add(String(line)); if (shared) t.shared = true; }
  };
  const { done, confirm } = withEveryDate(() => sorted());
  for (const x of done) tie(x.line.id, x.expenses?.length ? x.expenses.map((/** @type {any} */ e) => e.id) : x.expense ? [x.expense.id] : []);
  for (const x of confirm) at(x.expense.id).maybe.add(String(x.line.id));
  for (const c of costs) if (c.bankLine) tie(c.bankLine, [c.id], !!c.bankSplitId);
  for (const [line, link] of Object.entries(bank.data.links)) {
    if (!isCost(link)) continue;
    // A cost the bank filed on a book is kept by its own number, without the book in front.
    tie(line, String(link).split(',').map((id) => (known.has(id) ? id : costs.find((c) => String(c.rawId) === id && c.bankLine === line)?.id ?? id)));
  }
  for (const [line, c] of Object.entries(bank.data.combos)) if (c?.ids) tie(line, c.ids, true);
  for (const [line, p] of Object.entries(bank.data.parts)) if (p?.of != null) tie(line, [p.of], true);
  return all;
}
