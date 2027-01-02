// The jobs the Money page can do on its own. Each one is off until the owner says yes to it once, every thing it does is
// written down with what an Undo needs, and something undone is never done again. Pure: the work itself is in
// features/bank-check-jobs.js, features/receipt-jobs.js and features/stripe-auto-sales.js.
import { toCents } from './cents.js';
import { daysBetween } from './fair-plan.js';
import { sameShop } from './money-sort.js';

/** @typedef {'receipts' | 'file' | 'aside' | 'sales'} Job */

/** In the order they are offered. `offer` is asked once, when there is something it could have done. */
export const JOBS = /** @type {{ id: Job, name: string, does: string, offer: (n: number) => string, did: (n: number) => string }[]} */ ([
  { id: 'receipts', name: 'Put receipts on their costs', does: 'When an email receipt fits a cost to the cent, it goes on that cost.', offer: (n) => `${n === 1 ? 'A receipt in your email fits a cost' : `${n} receipts in your email fit costs`} you already have.`, did: (n) => `${n} ${n === 1 ? 'receipt' : 'receipts'} put on a cost` },
  { id: 'file', name: 'File complete receipts', does: 'A receipt from a shop you have filed the same way three times files itself, under your limit.', offer: (n) => `${n === 1 ? 'A receipt is' : `${n} receipts are`} complete, from ${n === 1 ? 'a shop' : 'shops'} you always file the same way.`, did: (n) => `${n} ${n === 1 ? 'receipt' : 'receipts'} filed` },
  { id: 'aside', name: 'Set aside what isn’t business', does: 'Personal charges, refunds and bank interest it is sure of leave your list.', offer: (n) => `${n === 1 ? 'A bank line is' : `${n} bank lines are`} personal, a refund or interest, and the app is sure.`, did: (n) => `${n} bank ${n === 1 ? 'line' : 'lines'} set aside` },
  { id: 'sales', name: 'Record card sales you placed before', does: 'A payment with the same amount and the same words as one you placed goes on the same book.', offer: (n) => `${n === 1 ? 'A card payment has' : `${n} card payments have`} a book you picked before.`, did: (n) => `${n} card ${n === 1 ? 'sale' : 'sales'} recorded` },
]);

const PREFIX = 'job:';
export const jobPref = (/** @type {Job} */ id) => `jobs_${id}`;
export const jobKey = (/** @type {Job} */ id, /** @type {string} */ thing) => `${PREFIX}${id}:${thing}`;

/** 'on', 'off', or 'new' while nobody has said. Only 'on' may act. @param {Record<string, any> | null | undefined} prefs @param {Job} id */
export function jobState(prefs, id) {
  const choice = prefs?.[jobPref(id)]?.choice;
  return choice === 'on' || choice === 'off' ? choice : 'new';
}
export const jobOn = (/** @type {any} */ prefs, /** @type {Job} */ id) => jobState(prefs, id) === 'on';
export const anyJobOn = (/** @type {any} */ prefs) => prefs?.auto?.choice === 'on' || JOBS.some((j) => jobOn(prefs, j.id));

/** Whether a job already did this one, or was told not to. @param {Record<string, any>} log */
export const jobDealtWith = (log, /** @type {Job} */ id, /** @type {string} */ thing) => !!log?.[jobKey(id, thing)];

/** What the jobs did and nobody took back, newest first. @param {Record<string, any>} log */
export const jobsDone = (log) => Object.entries(log || {}).filter(([k, v]) => k.startsWith(PREFIX) && v?.job && !v.undone && !v.past)
  .map(([key, v]) => ({ ...v, key, id: key })).sort((a, b) => (b.at || 0) - (a.at || 0));

/**
 * How many things each job did in a month and nobody took back. One that lost what its Undo needed still counts.
 * @param {Record<string, any>} log @param {(at: number) => boolean} inMonth @returns {Partial<Record<Job, number>>}
 */
export function didInMonth(log, inMonth) {
  /** @type {Partial<Record<Job, number>>} */
  const out = {};
  for (const [key, v] of Object.entries(log || {})) {
    const at = v?.past ? v.did : v?.at;
    if (key.startsWith(PREFIX) && v?.job && !v.undone && at && inMonth(at)) out[/** @type {Job} */ (v.job)] = (out[/** @type {Job} */ (v.job)] || 0) + 1;
  }
  return out;
}

/** The first job to offer: one nobody has said yes or no to, with something it could do now. @param {any} prefs @param {Partial<Record<Job, number>>} could */
export const jobToOffer = (prefs, could) => JOBS.find((j) => jobState(prefs, j.id) === 'new' && (could[j.id] || 0) > 0) || null;

/** How many old entries are kept: an Undo is for what was done lately. */
const KEEP = 60;
/** The finished entries past the newest KEEP, which can lose what their Undo needed. @param {Record<string, any>} log @returns {string[]} */
export const jobsToForget = (log) => jobsDone(log).slice(KEEP).map((j) => j.key);

const shopOf = (/** @type {any} */ e) => String(e.vendor || e.desc || e.description || '');
/**
 * Whether only the owner can say if this receipt is a new cost of the press: the same money went to the same shop within a
 * week (a bank charge already filed, an order and then its receipt, another one waiting), or that shop's costs are a book's.
 * @param {any} draft @param {any[]} costs every cost, the press's and the books' @param {any[]} waiting the other receipts that wait
 */
export function mayBeInBooks(draft, costs, waiting) {
  const cents = toCents(Number(draft.amount) || 0), code = (/** @type {any} */ x) => String(x.currency || 'CAD').toUpperCase();
  const near = (/** @type {any} */ e) => toCents(Number(e.amount) || 0) === cents && code(e) === code(draft) && e.date && Math.abs(daysBetween(e.date, draft.date)) <= 7;
  return costs.some((e) => sameShop(shopOf(e), draft.vendor) && (e._bookId || near(e))) || waiting.some((d) => near(d) && sameShop(shopOf(d), draft.vendor));
}

/**
 * Whether a receipt may file itself: complete, from a shop filed the same way at least three times, under the limit, and with
 * nothing left to ask.
 * @param {{ state: string, duplicate?: boolean, subscription?: any, shippo?: any }} item @param {any} draft
 * @param {{ category: string, count: number, of: number } | null} habit @param {number} limit in the receipt's own dollars
 */
export function mayFileItself(item, draft, habit, limit) {
  if (item.state !== 'ready' || item.duplicate || item.subscription || item.shippo) return false;
  const amount = Number(draft?.amount) || 0;
  return amount > 0 && !draft.amountUnknown && amount <= limit && !!habit && habit.count >= 3 && habit.of === habit.count && habit.category === draft.category;
}
