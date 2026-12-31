// One month of the bank check, in the order it gets closed: say yes to what the
// app is sure of, answer what only the owner knows, find the receipts that are
// missing, then check the statement. Pure and tested: it only sorts what
// bank-sort.js, bank-deposits.js and bank-brain.js already worked out.

import { localDay } from './calendar-day.js';
import { accountOf } from './bank-combine.js';
import { appCostSource } from './bank-ledger.js';
import { prettyShop } from './bank-names.js';
import { latestLockedReconciliation } from './bank-reconcile.js';
import { toCents } from './cents.js';
import { receiptRefsOf } from './receipt-storage.js';

const isMonth = m => /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
export const monthOfLine = line => String(line?.date || '').slice(0, 7);

/** The first and last day of "2026-12". */
export function monthBounds(month) {
  const [y, m] = month.split('-').map(Number);
  return { from: `${month}-01`, to: new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) };
}

/** "December", or "December 2025" when it isn't this year. */
export function monthTitle(month, now = new Date()) {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString('en-CA', { month: 'long', ...(y === now.getFullYear() ? {} : { year: 'numeric' }) });
}

/** Every month that holds a line, oldest first. */
export function monthsOfLines(lines) {
  return [...new Set((lines || []).map(monthOfLine).filter(isMonth))].sort();
}

/** The month to open on: the newest one with an answer still to give, or the newest. */
export function monthToOpen(lines, openIds) {
  const months = monthsOfLines(lines);
  const open = monthsOfLines((lines || []).filter(l => l && openIds.has(l.id)));
  return open.at(-1) || months.at(-1) || '';
}

/** Whether a cost has something to show for it: a file, or a label the app bought and keeps itself. */
export function hasReceipt(expense) {
  return Boolean(expense && (receiptRefsOf(expense).length || (Array.isArray(expense.receipts) && expense.receipts.length) || appCostSource(expense)));
}

/** A match that adds up to the cent from money the app knows, never one with a worked-out fee in it. */
const sureMatch = m => Boolean(m && Array.isArray(m.items) && m.score >= 98 && m.diffCents <= 1 && m.complete !== false);

/** The business costs among answered charges with nothing to show for them. */
export function missingReceipts(done, noReceipt = {}) {
  return (done || []).filter(item => ['business', 'receipt', 'subscription'].includes(item.as) && item.expense && !noReceipt[item.line.id]?.none
    && ![item.expense, ...(item.rows || [])].some(hasReceipt)).map(item => ({
    id: item.line.id, line: item.line, expense: item.expense, name: prettyShop(item.line.description) || 'Charge',
    cat: item.expense.cat || item.category || 'Other', cents: Math.abs(toCents(item.amount ?? item.line.amount)),
  }));
}

/**
 * @param {object} o
 * @param {string} o.month  "2026-12"
 * @param {any[]} o.lines  every line held
 * @param {any} o.charges  sortCharges() for the month
 * @param {any} o.deposits  sortDeposits() for the month
 * @param {{ ready: any[], waiting: any[], ask: any[] }} o.plan  planReview() of the charges nothing below claims
 * @param {{ combos: any[], parts: any[], refunds: any[] }} o.extra
 * @param {Record<string, any>} [o.depositAnswers]
 * @param {Record<string, any>} [o.noReceipt]
 * @param {Set<string>} [o.locked]  lines in a locked statement
 * @param {Set<string>} [o.copies]
 * @param {(account: string) => string} [o.matchedThrough]  the last statement date matched for an account
 * @param {{ verdicts: Map<string, { auto: boolean, why: string }>, done: any[] } | null} [o.auto]
 *   What the app may do by itself (lib/bank-auto.js). With it, `yes` holds only
 *   those, the rest it is sure of go to `tell.sure`, and each question says why.
 * @param {string} [o.today]
 */
export function planMonth({ month, lines, charges, deposits, plan, extra, depositAnswers = {}, noReceipt = {}, locked = new Set(), copies = new Set(), matchedThrough = () => '', auto = null, today = localDay() }) {
  const { from, to } = monthBounds(month);
  const inMonth = l => l && l.date >= from && l.date <= to;
  const yes = [], depositsToTell = [];
  const waitingDeposits = [...deposits.ready.filter(r => !r.ans), ...deposits.review];
  for (const row of waitingDeposits) {
    const { id } = row.line;
    const putBack = Boolean(depositAnswers[id] && typeof depositAnswers[id] === 'object' && !depositAnswers[id].undone);
    const kind = sureMatch(row.bestMatch) ? 'match' : !row.bestMatch && row.hint?.sure ? 'hint' : '';
    if (kind && !putBack && !locked.has(id)) yes.push({ id, kind, line: row.line, name: row.payee || 'Deposit', row });
    else depositsToTell.push(row);
  }
  for (const pair of extra.refunds) {
    if (!inMonth(pair.refund) || locked.has(pair.charge.id) || locked.has(pair.refund.id)) continue;
    yes.push({ id: pair.refund.id, kind: 'refund', line: pair.refund, name: prettyShop(pair.charge.description) || 'Refund', charge: pair.charge });
  }
  // A charge a refund on offer pays back is settled with it, so it isn't asked about twice.
  const paidBack = new Set(yes.map(y => y.row?.hint?.chargeId).filter(Boolean));
  const open = item => !paidBack.has(item.line.id);
  let toAsk = plan.ask.filter(open);
  for (const item of plan.ready.filter(open)) {
    if (locked.has(item.line.id)) toAsk.push(item);
    else yes.push({ id: item.line.id, kind: 'charge', line: item.line, name: prettyShop(item.line.description) || 'Charge', item });
  }
  let sure = [], toTell = depositsToTell;
  if (auto) {
    const judged = id => (locked.has(id) ? null : auto.verdicts.get(id));
    const may = [], rest = [];
    for (const y of yes) {
      const v = judged(y.id);
      if (v?.auto) may.push({ ...y, why: v.why });
      // Only the everyday costs and the payments wait for the app's own yes. A
      // match it isn't allowed to make is a question; so is an unusual cost.
      else if (y.kind === 'match' && v) toTell.push({ ...y.row, why: v.why });
      else if (y.kind === 'charge' && y.item.suggest.as === 'business') toAsk.push({ ...y.item, why: v?.why || '' });
      else rest.push(y);
    }
    toTell = toTell.filter(row => {
      const v = judged(row.line.id);
      if (!v?.auto) { row.why ||= row.bestMatch ? v?.why || '' : ''; return true; }
      if (!may.some(y => y.id === row.line.id)) may.push({ id: row.line.id, kind: 'match', line: row.line, name: row.payee || 'Deposit', row, why: v.why });
      return false;
    });
    toAsk = toAsk.filter(item => {
      const v = judged(item.line.id);
      if (!v?.auto) { item.why ||= v?.why || ''; return true; }
      may.push({ id: item.line.id, kind: v.author ? 'author' : 'charge', line: item.line, name: v.author || prettyShop(item.line.description) || 'Charge', item, why: v.why, books: v.books });
      return false;
    });
    yes.length = 0;
    yes.push(...may);
    sure = rest;
  }
  const newest = (a, b) => String(b.line.date).localeCompare(String(a.line.date));
  yes.sort(newest);
  sure.sort(newest);

  const bills = charges.review.filter(item => item.bill && open(item));
  const confirm = charges.confirm.filter(open);
  const waiting = plan.waiting.filter(open);
  const tellCount = toAsk.length + bills.length + confirm.length + extra.combos.length + extra.parts.length + toTell.length + sure.length;

  const receipts = missingReceipts(charges.done, noReceipt);
  const held = (lines || []).filter(l => inMonth(l) && !copies.has(l.id));
  const byAccount = new Map();
  for (const line of held) {
    const { name } = accountOf(line);
    byAccount.set(name, (byAccount.get(name) || 0) + 1);
  }
  const accounts = [...byAccount].map(([name, count]) => ({ name, count, through: matchedThrough(name), matched: matchedThrough(name) >= to })).sort((a, b) => a.name.localeCompare(b.name));
  const unanswered = new Set([...[...yes, ...sure].map(y => y.id), ...[...toAsk, ...bills, ...confirm, ...waiting, ...extra.combos, ...toTell].map(x => x.line.id), ...extra.parts.flatMap(p => p.lines.map(l => l.id))]);
  const answered = held.filter(l => !unanswered.has(l.id)).length;
  return {
    month, from, to, ended: today > to,
    yes, done: (auto?.done || []).filter(d => inMonth(d.line)).sort(newest),
    tell: { sure, ask: toAsk, bills, confirm, combos: extra.combos, parts: extra.parts, deposits: toTell, count: tellCount },
    waiting, receipts, receiptCents: receipts.reduce((sum, r) => sum + r.cents, 0),
    accounts, accountsOpen: accounts.filter(a => !a.matched).length,
    total: held.length, answered, toGo: yes.length + tellCount,
  };
}

/** The step to show when none was picked: the first with something left. */
export function firstStep(plan) {
  if (plan.done?.length && (plan.toGo || plan.receipts.length)) return 'yes';
  if (plan.yes.length) return 'yes';
  if (plan.tell.count) return 'tell';
  if (plan.receipts.length) return 'receipts';
  return 'statement';
}

export const stepCount = (plan, step) => ({ yes: plan.yes.length + (plan.done?.length || 0), tell: plan.tell.count, receipts: plan.receipts.length, statement: plan.accountsOpen })[step];

/** What the top of the page says about the month. */
export function monthWords(plan, now = new Date()) {
  const name = monthTitle(plan.month, now);
  const n = (count, one, many) => `${count} ${count === 1 ? one : many}`;
  const wait = plan.waiting.length ? ` ${n(plan.waiting.length, 'charge is', 'charges are')} still waiting for a receipt to arrive.` : '';
  const did = plan.done?.length ? `${plan.done.length} ${plan.done.length === 1 ? 'was' : 'were'} done for you this month.` : '';
  if (plan.toGo) return { title: `${name}: ${n(plan.toGo, 'line', 'lines')} to go`, sub: `${did || 'Four short steps, then the month is closed.'}${wait}`, clear: false };
  if (plan.receipts.length) return { title: `${name}: ${n(plan.receipts.length, 'receipt', 'receipts')} to find`, sub: `Every line has an answer.${wait}`, clear: false };
  if (!plan.ended) return { title: `${name} is up to date`, sub: `Check it against the bank’s statement once the month ends.${wait}`, clear: true };
  if (plan.accountsOpen && wait) return { title: `${name}: ${n(plan.accountsOpen, 'statement', 'statements')} to check`, sub: wait.trim(), clear: false };
  if (plan.accountsOpen) return { title: `${name}: ${plan.accountsOpen === 1 ? 'one number' : `${plan.accountsOpen} numbers`} left`, sub: `Type ${plan.accountsOpen === 1 ? 'it' : 'them'} in and the month closes by itself.`, clear: false };
  const day = plan.closed?.byItself && plan.closed.at ? new Date(plan.closed.at).toLocaleDateString('en-CA', { month: 'long', day: 'numeric' }) : '';
  return { title: `${name} is closed`, sub: day ? `It closed by itself on ${day}.` : `Every line has an answer and the statement matches.${wait}`, clear: !plan.waiting.length };
}

/** Where the bank check keeps how many deposits each month still has open, so the To-do list needn't work them out. */
export const OPEN_DEPOSITS_KEY = 'lyrical-bank-open-deposits-v1';

/** The first month that still matters for tax: last January until July, then this one. */
export const firstTaxMonth = (today = new Date()) => `${today.getFullYear() - (today.getMonth() < 6 ? 1 : 0)}-01`;

/**
 * Months that ended and still have something left, newest first, for the To-do
 * list. A statement counts only for an account that has been matched before, so
 * nobody who never does that is asked to.
 * @param {object} o
 * @param {any[]} o.lines
 * @param {any} o.charges  sortCharges() over every month asked about
 * @param {Record<string, number>} [o.openDeposits]  month → deposits with no answer
 * @param {Record<string, any>} [o.noReceipt]
 * @param {Record<string, any>} [o.reconciliations]
 * @param {Date} [o.now]
 */
export function unfinishedMonths({ lines, charges, openDeposits = {}, noReceipt = {}, reconciliations = {}, now = new Date() }) {
  const running = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const months = monthsOfLines(lines).filter(m => m >= firstTaxMonth(now) && m < running);
  const inMonth = (rows, m) => rows.filter(r => monthOfLine(r.line) === m).length;
  const open = [...charges.review, ...charges.confirm], missing = missingReceipts(charges.done, noReceipt);
  const through = new Map();
  for (const line of lines || []) {
    const { name } = accountOf(line);
    if (!through.has(name)) through.set(name, String(latestLockedReconciliation(reconciliations, name)?.statementDate || ''));
  }
  return months.map(month => {
    const { to } = monthBounds(month);
    const accounts = new Set((lines || []).filter(l => monthOfLine(l) === month).map(l => accountOf(l).name));
    return {
      month, charges: inMonth(open, month), deposits: Number(openDeposits[month]) || 0, receipts: inMonth(missing, month),
      statements: [...accounts].filter(a => through.get(a) && through.get(a) < to).length,
    };
  }).filter(m => m.charges + m.deposits + m.receipts + m.statements > 0).reverse();
}

/** "3 lines to answer, 2 receipts to find and 1 statement to check". */
export function leftInMonth(m) {
  const say = (n, one, many) => (n ? [`${n} ${n === 1 ? one : many}`] : []);
  if (m.statements && !(m.charges + m.deposits + m.receipts)) return `only the closing balance${m.statements === 1 ? ' is' : 's are'} left to type in`;
  const parts = [...say(m.charges + m.deposits, 'line to answer', 'lines to answer'), ...say(m.receipts, 'receipt to find', 'receipts to find'), ...say(m.statements, 'statement to check', 'statements to check')];
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0] || '';
}
