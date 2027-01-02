// The jobs the Money page may hand to the bank check: putting an emailed receipt on the cost it fits, and setting aside the
// lines that are surely not business. Each waits for one yes (lib/money-jobs.js), keeps what its Undo needs, and never
// repeats something that was undone.
import { isMoneyInLine } from '../lib/bank-deposits.js';
import { yesWords } from '../lib/bank-month-view.js';
import { missingReceipts, monthsOfLines } from '../lib/bank-month.js';
import { prettyShop } from '../lib/bank-names.js';
import { jobDealtWith, jobKey, jobOn, jobPref, jobState, jobsDone, jobsToForget } from '../lib/money-jobs.js';
import { checkPeriodLock, commit } from './bank-check-answers.js';
import { booksReady, costOf, didNow, foundFor, monthPlan } from './bank-check-month.js';
import { sorted } from './bank-check-sorting.js';
import { audit, bank, lineById, save, withEveryDate } from './bank-check-state.js';
import { render } from './bank-check-view.js';
import { writeYes } from './bank-check-yes.js';

/** Look at the lines as the page shows one month, then put the page back as it was. @template T @param {string} month @param {() => T} look @returns {T} */
export function inMonth(month, look) {
  const was = { shownMonth: bank.shownMonth, pile: bank.pile };
  bank.shownMonth = month; bank.pile = 'month';
  try { return look(); } finally { Object.assign(bank, was); }
}

/** The costs with no receipt that one email fits. @returns {{ row: any, found: any }[]} */
function receiptsThatFit() {
  if (!bank.deps?.addFoundReceipt) return [];
  const rows = missingReceipts(withEveryDate(sorted).done, bank.data.noReceipt);
  return [...foundFor(rows)].filter(([id]) => !jobDealtWith(bank.data.auto, 'receipts', id)).map(([id, found]) => ({ row: rows.find((r) => r.id === id), found })).filter((x) => x.row);
}

/** The lines it is sure are personal, a refund, interest or a move between accounts. */
function linesToSetAside() {
  const seen = new Set();
  return monthsOfLines(bank.data.lines).flatMap((month) => inMonth(month, () => { const plan = monthPlan(); return [...plan.yes, ...plan.tell.sure]; }))
    .filter((y) => ['charge', 'refund', 'hint'].includes(y.kind) && !(y.kind === 'charge' && y.item.suggest.as === 'business')
      && !jobDealtWith(bank.data.auto, 'aside', y.id) && !seen.has(y.id) && seen.add(y.id));
}

/** How many things each job could do now, for the offer. Nothing is written. */
export const couldDo = () => (bank.data.lines.length && booksReady() ? { receipts: receiptsThatFit().length, aside: linesToSetAside().length } : { receipts: 0, aside: 0 });

/** Write a job's work down in the log every device shares. */
export function noteJob(job, thing, entry) {
  bank.data.auto[jobKey(job, thing)] = { job, ...entry, at: Date.now() };
  // An old one keeps only that it was done and when, so the log stays small and it is never done twice.
  for (const key of jobsToForget(bank.data.auto)) { const { job: was, at: did } = bank.data.auto[key]; bank.data.auto[key] = { job: was, past: true, did, at: Date.now() }; }
}

async function putReceiptsOn() {
  let done = 0;
  for (const { row, found } of receiptsThatFit()) {
    const where = costOf(row);
    const refs = await bank.deps.addFoundReceipt(found.id, where).catch(() => null);
    if (!refs) continue;
    noteJob('receipts', row.id, { name: row.name, what: 'Receipt added', why: `From ${found.vendor}`, sum: Number(row.line.amount), currency: row.line.currency, line: row.id, found: { id: found.id, where, refs, email: bank.deps.foundReceiptEmail?.(found.id) || null } });
    done++;
  }
  return done;
}

function setAside() {
  const list = linesToSetAside(), at = Date.now();
  for (const y of list) writeYes(y, at);
  const did = list.length ? didNow() : {};
  for (const y of list) {
    const [what, why] = yesWords(y);
    noteJob('aside', y.id, { name: y.name || prettyShop(y.line.description) || 'Bank line', what, why, sum: Number(y.line.amount), currency: y.line.currency, line: y.id, kind: y.kind, charge: y.charge?.id || y.row?.hint?.chargeId || '', code: did[y.id] || '' });
  }
  return list.length;
}

/** @type {Promise<number> | null} */
let running = null;
/** Does what it was told it may. Safe to call any number of times; returns how many things it did. */
export function doBankJobs() {
  running ||= (async () => {
    const may = (/** @type {import('../lib/money-jobs.js').Job} */ id) => jobOn(bank.data.prefs, id);
    if (bank.working || bank.filing || !booksReady() || !bank.data.lines.length || !(may('receipts') || may('aside'))) return 0;
    let done = 0;
    bank.working = true;
    try {
      const aside = may('aside') ? setAside() : 0;
      if (aside) { audit('by_itself', `Set ${aside} line(s) aside by itself`); await commit(); }
      await bank.deps.restoreFoundReceipts?.();
      const added = may('receipts') ? await putReceiptsOn() : 0;
      if (added) { audit('by_itself', `Put ${added} emailed receipt(s) on their costs by itself`); await save(); }
      done = aside + added;
    } finally { bank.working = false; }
    if (done) { bank.judged = null; render(); }
    return done;
  })().catch((error) => { console.warn('[bank-check] jobs', error); return 0; }).finally(() => { running = null; });
  return running;
}

/** Yes or no to one job, for every device. */
export async function setBankJob(id, choice) {
  if (choice !== 'on' && choice !== 'off') return;
  bank.data.prefs[jobPref(id)] = { choice, at: Date.now() };
  await save();
  if (choice === 'on') await doBankJobs();
}
export const bankJobState = (/** @type {import('../lib/money-jobs.js').Job} */ id) => jobState(bank.data.prefs, id);
export const bankJobsDone = () => jobsDone(bank.data.auto);

/** Take one of these back. Returns what to tell the owner when it can't be, or ''. @param {string} key */
export async function undoBankJob(key) {
  const a = bank.data.auto[key];
  if (!a || a.undone || a.past) return 'That one was already taken back.';
  const at = Date.now(), id = a.line;
  if (a.job === 'receipts') {
    if (!(await Promise.resolve(bank.deps.dropFoundReceipt?.(a.found.id, a.found.where, a.found.refs, a.found.email)).catch(() => false))) return 'Could not take the receipt off that cost. Try again when you are connected.';
    bank.data.noReceipt[id] = { ...bank.data.noReceipt[id], not: [...(bank.data.noReceipt[id]?.not || []), a.found.id].slice(-20), at };
  } else {
    const line = lineById(id);
    if (!line) return 'That bank line isn’t here any more.';
    if (checkPeriodLock(id)) return bank.message;
    const stands = a.kind === 'refund' ? bank.data.refunds[a.charge]?.by === id : (didNow()[id] || '') === a.code;
    if (!stands) return 'You changed this one since, so it was left as it is.';
    if (isMoneyInLine(line)) bank.data.depositAnswers[id] = { value: '', at };
    else bank.data.answers[id] = { as: 'review', at };
    if (a.charge) bank.data.refunds[a.charge] = { no: id, at };
  }
  bank.data.auto[key] = { job: a.job, undone: true, at };
  audit('undo', `Undid what the app did: ${a.name}`, { lineId: id });
  await commit();
  return '';
}
