// Closing a finished month by itself: when only a statement's closing balance is
// left, that number is checked against the lines, and a match closes the month.
// Uses bank-reconcile.js for the sums and the lock. Pure.

import { missingReceipts, monthBounds } from './bank-month.js';
import { depositAmount } from './bank-deposits.js';
import { toCents } from './cents.js';
import { accountKindOf, autoSelectStatementLines, computeReconciliation, diagnoseReconDifference, latestLockedReconciliation, lockReconciliation, reconcilableLines } from './bank-reconcile.js';

/** What still keeps a month open, in the order it is dealt with. */
export function monthNeeds(plan) {
  if (!plan.ended) return 'time';
  if (plan.yes.length || plan.tell.count || plan.waiting.length) return 'answers';
  if (plan.receipts.length) return 'receipts';
  return plan.accountsOpen ? 'balance' : 'nothing';
}

/** Money as typed: "1,234.56", "$1,234.56", "-20". NaN when it isn't a number. */
export function typedBalance(value) {
  if (typeof value === 'number') return value;
  const text = String(value ?? '').replace(/[$,\s]/g, '').replace(/−/g, '-');
  return /^-?\d+(\.\d{1,2})?$/.test(text) ? Number(text) : NaN;
}

/**
 * Checks one account's closing balance, and locks its lines when it matches.
 * The first statement of an account needs its opening balance too.
 * @param {object} o
 * @param {string} o.month  "2026-11"
 * @param {string} o.account
 * @param {any[]} o.lines
 * @param {any} o.closing
 * @param {any} [o.opening]
 * @param {Record<string, any>} [o.reconciliations]
 * @param {Record<string, any>} [o.accountMeta]
 * @param {Set<string>} [o.copies]
 * @param {number} [o.now]
 * @returns {{ status: 'closed', recon: any } | { status: 'off', differenceCents: number, hints: any[] } | { status: 'opening' | 'unreadable' | 'already' | 'earlier' }}
 */
export function checkBalance({ month, account, lines, closing, opening, reconciliations = {}, accountMeta = {}, copies = new Set(), now = Date.now() }) {
  const { from, to } = monthBounds(month);
  const last = latestLockedReconciliation(reconciliations, account);
  if (last && String(last.statementDate) >= to) return { status: 'already' };
  const ending = typedBalance(closing);
  if (!Number.isFinite(ending)) return { status: 'unreadable' };
  const start = last ? Number(last.endingBalance) : typedBalance(opening);
  if (!Number.isFinite(start)) return { status: 'opening' };
  let rows = reconcilableLines(lines, account, to, reconciliations, { copyIds: copies });
  if (!last) rows = rows.filter(r => r.line.date >= from);   // the opening balance already holds what came before
  else if (rows.some(r => r.line.date < from && r.line.date > String(last.statementDate))) return { status: 'earlier' };   // an earlier month is still open
  const clearedIds = autoSelectStatementLines(rows);
  const summary = computeReconciliation({ rows, clearedIds, openingBalance: start, endingBalance: ending, accountKind: accountKindOf(account, accountMeta) });
  if (!summary.isBalanced) return { status: 'off', differenceCents: summary.differenceCents, hints: diagnoseReconDifference(summary.differenceCents, rows, clearedIds) };
  const { recon, error } = lockReconciliation({ account, statementDate: to }, summary, { now, by: 'app' });
  return error || !recon ? { status: 'unreadable' } : { status: 'closed', recon };
}

/** The lines of the month that could explain the difference: worth exactly it, or half of it (counted the wrong way round). */
export function linesToCheck({ month, account, lines, differenceCents, accountOf }) {
  const { from, to } = monthBounds(month), off = Math.abs(differenceCents);
  const rows = (lines || []).filter(l => l && l.date >= from && l.date <= to && accountOf(l).name === account);
  const worth = (cents, why) => rows.filter(l => Math.abs(toCents(l.amount)) === cents).map(line => ({ line, why }));
  return [...worth(off, 'Exactly the difference. Is it on the statement?'), ...(off % 2 ? [] : worth(off / 2, 'Half the difference. Did it go the other way?'))].slice(0, 4);
}

/** Who matched the month's last account, and when. Null while anything is still open. */
export function monthClosed(plan, reconciliations = {}) {
  if (!plan.accounts.length || monthNeeds(plan) !== 'nothing') return null;
  const last = plan.accounts.map(a => latestLockedReconciliation(reconciliations, a.name)).filter(Boolean)
    .sort((a, b) => (Number(b.lockedAt) || 0) - (Number(a.lockedAt) || 0))[0];
  return last ? { at: Number(last.lockedAt) || 0, byItself: last.lockedBy === 'app' } : null;
}

/** The statements that reopening the month would unlock: those that end with it and have no later one on top. */
export const monthLocks = (plan, reconciliations = {}) => plan.accounts
  .map(a => latestLockedReconciliation(reconciliations, a.name)).filter(r => r && String(r.statementDate) === plan.to);

/** The closed month in four figures. */
export function monthGlance(plan, charges, deposits) {
  const costs = (charges.done || []).filter(i => ['business', 'receipt', 'subscription'].includes(i.as));
  const paidIn = [...deposits.matched, ...deposits.filedIncome].filter(r => r.ans !== 'refund' && !r.refundChargeId);
  return {
    inCents: paidIn.reduce((n, r) => n + toCents(depositAmount(r.line)), 0),
    costCents: costs.reduce((n, i) => n + Math.abs(toCents(i.amount ?? i.line.amount)), 0),
    costs: costs.length, receipts: costs.length - missingReceipts(costs).length, statements: plan.accounts.length,
  };
}
