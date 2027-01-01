// Matching the way QuickBooks' newer matcher does, past one charge = one receipt:
//
//   - combos:  one charge that paid several receipts (an online order sent in
//              two boxes, two invoices paid together);
//   - parts:   one receipt paid in several charges (a printer's deposit and
//              balance, an order charged as it shipped);
//   - refunds: money back from a shop, paired with the charge it reverses;
//   - month check: does what the bank holds add up to the statement's
//              opening and closing balance, and if not, what is the likely cause.
//
// Every match here is only offered, never made: the screen asks first. Exact
// amounts only (to the cent), the shop's name must agree, and each receipt or
// charge is offered once. Pure.

import { shopWords } from './bank-match.js';
import { textSimilarity } from './receipt-match.js';

const cents = value => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 100) : null);
const day = iso => {
  const t = Date.parse(`${String(iso || '').slice(0, 10)}T12:00:00Z`);
  return Number.isFinite(t) ? Math.round(t / 86400000) : null;
};
const gap = (from, to) => (day(from) === null || day(to) === null ? null : day(to) - day(from));
const shopOfExpense = e => shopWords([e?.vendor, e?.desc].filter(Boolean).join(' '));
const shopOfLine = l => shopWords([l?.description, l?.bankText].filter(Boolean).join(' '));
const sameShop = (a, b) => !!a && !!b && textSimilarity(a, b) >= 0.5;
const expenseCents = (e, currency) => ((!e.currency || e.currency === currency) ? cents(Number(e.amount)) : null);

export const COMBO_DAYS = 5;       // receipts dated up to this many days either side of the charge
export const PART_DAYS = 60;       // a deposit and its balance can be weeks apart
export const REFUND_DAYS = 90;
const MAX_RECEIPTS = 3;

/**
 * Charges that equal two or three receipts from the same shop, added up.
 * @param {Record<string, any>[]} lines  charges still needing an answer
 * @param {Record<string, any>[]} pool   receipts no charge has claimed
 * @returns {{line:Record<string, any>, expenses:Record<string, any>[]}[]}
 */
export function comboMatches(lines, pool) {
  const free = (pool || []).filter(e => e && e.id != null && !e.deleted && !e.voided && !e.recurringId && cents(Number(e.amount)) > 0);
  const used = new Set();
  const out = [];
  for (const line of lines || []) {
    if (!line || !(line.amount > 0)) continue;
    const want = cents(line.amount);
    const shop = shopOfLine(line);
    const near = free.filter(e => !used.has(String(e.id)) && sameShop(shop, shopOfExpense(e))
      && Math.abs(gap(line.bought || line.date, e.date) ?? 99) <= COMBO_DAYS && (expenseCents(e, line.currency || 'CAD') ?? 0) > 0
      && expenseCents(e, line.currency || 'CAD') < want);
    if (near.length < 2) continue;
    const found = subsetSum(near, want, e => expenseCents(e, line.currency || 'CAD'));
    if (!found) continue;
    found.forEach(e => used.add(String(e.id)));
    out.push({ line, expenses: found });
  }
  return out;
}

/** Two or three items (fewest first) whose amounts add up exactly to `want`, or null. */
function subsetSum(items, want, amountOf) {
  const list = items.slice(0, 12);
  for (let size = 2; size <= MAX_RECEIPTS; size++) {
    const pick = [];
    const walk = (start, left) => {
      if (pick.length === size) return left === 0;
      for (let i = start; i < list.length; i++) {
        const a = amountOf(list[i]);
        if (a > left) continue;
        pick.push(list[i]);
        if (walk(i + 1, left - a)) return true;
        pick.pop();
      }
      return false;
    };
    if (walk(0, want)) return [...pick];
  }
  return null;
}

/**
 * A receipt paid in two or three charges from the same shop.
 * @param {Record<string, any>[]} lines  charges still needing an answer
 * @param {Record<string, any>[]} pool   receipts no charge has claimed
 * @returns {{expense:Record<string, any>, lines:Record<string, any>[]}[]}
 */
export function partMatches(lines, pool) {
  const charges = (lines || []).filter(l => l && l.amount > 0);
  const usedLine = new Set();
  const out = [];
  for (const expense of (pool || []).filter(e => e && e.id != null && !e.deleted && !e.voided && !e.recurringId)) {
    const shop = shopOfExpense(expense);
    const near = charges.filter(l => {
      if (usedLine.has(l.id) || !sameShop(shop, shopOfLine(l))) return false;
      const g = gap(expense.date, l.bought || l.date);
      const amount = expenseCents(expense, l.currency || 'CAD');
      return g !== null && g >= -COMBO_DAYS && g <= PART_DAYS && amount !== null && cents(l.amount) < amount;
    });
    if (near.length < 2) continue;
    const want = expenseCents(expense, near[0].currency || 'CAD');
    const found = subsetSum(near.filter(l => (l.currency || 'CAD') === (near[0].currency || 'CAD')), want, l => cents(l.amount));
    if (!found) continue;
    found.forEach(l => usedLine.add(l.id));
    out.push({ expense, lines: found });
  }
  return out;
}

/**
 * Money back from a shop, paired with the charge it reverses: same shop, the
 * very same amount, the charge first and no more than 90 days before.
 * @param {Record<string, any>[]} lines  every line held (money in has a negative amount)
 * @param {Set<string>|string[]} claimable  charge ids whose cost is in the books
 *   (filed as business, or matched to a receipt) and could be taken out again
 * @param {Record<string, any>} refunds  answers already given: {chargeId: {by, at} | {no, at}}
 * @returns {{refund:Record<string, any>, charge:Record<string, any>}[]}
 */
export function refundPairs(lines, claimable, refunds = {}) {
  const can = claimable instanceof Set ? claimable : new Set(claimable || []);
  const all = (lines || []).filter(Boolean);
  const answered = new Set();
  for (const [chargeId, entry] of Object.entries(refunds || {})) {
    // Only a confirmed pairing settles the charge: a "no" turns down that one refund.
    if (entry?.by) { answered.add(String(entry.by)); answered.add(chargeId); }
  }
  const turnedDown = new Set(Object.values(refunds || {}).filter(e => e?.no).map(e => `${e.no}`));
  const out = [];
  const used = new Set();
  // Only a charge for the very same money can be the one taken back.
  const charges = new Map();
  for (const c of all) {
    if (!(c.amount > 0) || !can.has(c.id)) continue;
    const list = charges.get(cents(c.amount));
    if (list) list.push(c);
    else charges.set(cents(c.amount), [c]);
  }
  for (const refund of all.filter(l => l.amount < 0).sort((a, b) => (a.date < b.date ? -1 : 1))) {
    if (answered.has(refund.id)) continue;
    const want = -cents(refund.amount);
    const shop = shopOfLine(refund);
    const charge = (charges.get(want) || []).find(c => !used.has(c.id) && !answered.has(c.id)
      && !(turnedDown.has(refund.id) && refunds?.[c.id]?.no === refund.id)
      && (c.currency || 'CAD') === (refund.currency || 'CAD')
      && (() => { const g = gap(c.date, refund.date); return g !== null && g >= 0 && g <= REFUND_DAYS; })()
      && sameShop(shop, shopOfLine(c)));
    if (!charge) continue;
    used.add(charge.id);
    out.push({ refund, charge });
  }
  return out;
}

// ── Month check ─────────────────────────────────────────────────────────────
/** The account a line belongs to, as a stable key and a name to show. */
export function accountOf(line) {
  if (line?.accountId) return { key: `acct:${line.accountId}`, name: line.account || 'Connected account' };
  if (line?.account) return { key: `name:${line.account}`, name: line.account };
  const source = String(line?.source || '');
  if (source.startsWith('file')) return { key: source, name: source.replace(/^file:?/, '') || 'Statement file' };
  return { key: source || 'bank', name: source.replace(/^bank:/, '') || 'Bank' };
}

/** Every account with lines, newest activity first, and whether it looks like a credit card. */
export function accountsHeld(lines) {
  const map = new Map();
  for (const line of lines || []) {
    if (!line) continue;
    const { key, name } = accountOf(line);
    const held = map.get(key) || { key, name, card: /visa|master ?card|amex|american express|credit|card/i.test(name), last: '' };
    if (String(line.date) > held.last) held.last = String(line.date);
    map.set(key, held);
  }
  return [...map.values()].sort((a, b) => (a.last < b.last ? 1 : -1));
}

/** "2026-11" months that hold lines for an account, newest first. */
export function monthsHeld(lines, accountKey) {
  const set = new Set((lines || []).filter(l => l && accountOf(l).key === accountKey).map(l => String(l.date).slice(0, 7)).filter(m => /^\d{4}-\d{2}$/.test(m)));
  return [...set].sort().reverse();
}

/**
 * Does the bank's activity add up to the statement? For a bank account the
 * money that left (charges minus money in) equals opening minus closing; for a
 * credit card it equals closing minus opening (what is owed went up).
 *
 * @param {Record<string, any>[]} lines every line held
 * @param {{account:string, month:string, start:number, end:number, card:boolean}} statement
 * @param {{copies?: Map<string,string>, open?: Set<string>}} [o] copies (counted once) and charges still to answer
 * @returns {{ok:boolean, adds:boolean, held:number, expected:number, difference:number, count:number, open:number, causes:string[], suspects:Record<string, any>[]}}
 *   Amounts in dollars. `suspects` are lines that may explain the difference.
 */
export function monthCheck(lines, statement, { copies = new Map(), open = new Set() } = {}) {
  const inAccount = (lines || []).filter(l => l && accountOf(l).key === statement.account && !copies.has(l.id));
  const inMonth = inAccount.filter(l => String(l.date).slice(0, 7) === statement.month);
  const heldCents = inMonth.reduce((sum, l) => sum + cents(l.amount), 0);
  const start = cents(Number(statement.start)), end = cents(Number(statement.end));
  const expectedCents = statement.card ? end - start : start - end;
  const diff = expectedCents - heldCents;
  const openCount = inMonth.filter(l => l.amount > 0 && open.has(l.id)).length;
  const causes = [], suspects = [];
  if (diff !== 0) {
    // A line held here that the statement does not have (taking it away makes
    // it add up), or one just outside the month that the statement counts in it.
    const [y, m] = statement.month.split('-').map(Number);
    const first = `${statement.month}-01`;
    const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    const edge = inAccount.filter(l => {
      const toFirst = gap(l.date, first), toLast = gap(last, l.date);
      return (toFirst !== null && toFirst > 0 && toFirst <= 4) || (toLast !== null && toLast > 0 && toLast <= 4);
    });
    const extra = inMonth.find(l => cents(l.amount) === -diff);
    if (extra) { suspects.push(extra); causes.push('extra'); }
    const moved = edge.find(l => cents(l.amount) === diff);
    if (moved) { suspects.push(moved); causes.push('date'); }
    if (!suspects.length) causes.push(diff > 0 ? 'missing' : 'unknown');
  }
  return {
    ok: diff === 0 && openCount === 0,
    adds: diff === 0,
    held: heldCents / 100, expected: expectedCents / 100, difference: diff / 100,
    count: inMonth.length, open: openCount, causes, suspects,
  };
}
