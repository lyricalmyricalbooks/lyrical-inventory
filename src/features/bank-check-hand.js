// The bank check's own answers, pressed from somewhere else: the Money page (money-sorting.js) and the phone's Bank screen
// (src/app/phone/bank.js). The page doesn't have to be open, and what is written is exactly what its own buttons write.
import { toCents } from '../lib/cents.js';
import { autoMode } from '../lib/auto-done.js';
import { yesWords } from '../lib/bank-month-view.js';
import { monthsOfLines, monthTitle } from '../lib/bank-month.js';
import { ANSWER_CLICKS } from './bank-check-answer-clicks.js';
import { checkPeriodLock, commit, recordUndoSnapshot, undoLast } from './bank-check-answers.js';
import { addFound, notThis, sayYes, setAuto, undoByItself } from './bank-check-by-itself.js';
import { DEPOSIT_CLICKS } from './bank-check-details.js';
import { bankDesk } from './bank-check-helper.js';
import { bankJobsDone, bankJobState, couldDo, inMonth, noteJob, setBankJob, undoBankJob } from './bank-check-jobs.js';
import { leaveCostOut, lostCosts, lostIsThisCost, putCostBack } from './bank-check-lost.js';
import { doneByItself, monthPlan, openMonth } from './bank-check-month.js';
import { askAbove, computeDeposits, ledgerCosts, readyItems, sorted } from './bank-check-sorting.js';
import { bank, lineById, save, setLink, unticked, withEveryDate } from './bank-check-state.js';

const NOWHERE = { closest: () => null };
const press = async (/** @type {any[]} */ clicks, /** @type {Record<string, string>} */ ds) => {
  const act = clicks.find(([when]) => when(/** @type {any} */ (ds)));
  if (act) await withEveryDate(() => act[1](/** @type {any} */ (ds), /** @type {any} */ (NOWHERE)));
  return bank.message;
};

const isCost = (/** @type {any} */ link) => !!link && link !== 'none' && link !== 'nomatch';

/**
 * Every cost a charge stands for, however it came to: a match the app made by itself (which is never written down), one made by
 * hand, a cost the bank filed, several costs paid together, or one cost paid in parts.
 * @returns {Map<string, { lines: Set<string>, maybe: Set<string>, shared: boolean }>} by the cost's id. `maybe` still waits for a
 *   yes; `shared` is a charge with more than this one cost, or a cost with more than one charge.
 */
function paidFor() {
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

/** A charge still pointing at a cost that was deleted since would count as filed with nothing in the books. @param {string} id */
function dropDeadLink(id) {
  const link = bank.data.links[id];
  if (!isCost(link) || checkPeriodLock(id) || bank.deps.ledgerReady?.() === false) return;
  const held = new Set(ledgerCosts().flatMap((c) => [String(c.id), String(c.rawId ?? c.id)]));
  if (!String(link).split(',').some((cost) => held.has(cost))) setLink(id, undefined);
}

/** The charges matched to these costs by a link that was written down. @param {string[]} costIds */
const linesOn = (costIds) => Object.entries(bank.data.links).filter(([, cost]) => costIds.includes(String(cost))).map(([id]) => id);

/** Write an answer down and save it. One that didn't hold is put back as it was. @param {string} id @param {() => void} write @returns {Promise<string>} why it didn't hold, or '' */
async function fileOrPutBack(id, write) {
  if (checkPeriodLock(id)) return bank.message;
  dropDeadLink(id);
  const kept = bankDesk.keep(id);
  recordUndoSnapshot([id], lineById(id)?.description || 'charge');
  write();
  await bankDesk.commit();
  if (!['waiting', 'maybe'].includes(bankDesk.lines().find((l) => l.id === id)?.place || '')) return '';
  bankDesk.restore(kept.snapshot);
  await bankDesk.commit();
  return 'That line couldn’t be filed that way. Open it in Bank check.';
}

export const bankHand = {
  lines: () => bankDesk.lines(),
  /** The charges the app is sure of, which one press files. */
  ready: () => withEveryDate(() => readyItems()).length,
  /** One of the page's own buttons, by what it carries. @param {Record<string, string>} ds @returns {Promise<string>} what the page says about it */
  press(ds) {
    if (ds.bankFileCat) dropDeadLink(ds.bankFileCat);
    return press(ds.bankDepAnswer || ds.bankDepYes ? DEPOSIT_CLICKS : ANSWER_CLICKS, ds);
  },
  /** What the last answer can be taken back as, or nothing. */
  undoName: () => bank.undoEntry?.label || '',
  /** The last thing that can be undone, to tell whether a press just made it. */
  undoMark: () => bank.undoEntry,
  /** Take back the last answer, or the one a mark stands for. @param {any} [mark] */
  async undo(mark) { if (mark) bank.undoEntry = mark; await undoLast(); return bank.message; },

  /** Yes to what a deposit looks like. @param {string} id */
  async acceptDeposit(id) {
    const row = withEveryDate(() => computeDeposits()).ready.find((/** @type {any} */ r) => r.line.id === id);
    if (!row?.bestMatch) return 'That match isn’t there any more. Open it in Bank check.';
    return press(DEPOSIT_CLICKS, { bankDepAccept: id, matchId: String(row.bestMatch.id), matchAnswer: row.bestMatch.answer || 'payout' });
  },
  /** A charge filed as a cost of one book. @param {string} id @param {string} cat @param {string} bookId @returns {Promise<string>} why it didn't hold, or '' */
  fileOnBook: (id, cat, bookId) => fileOrPutBack(id, () => bankDesk.file(id, { as: 'business', cat, bookId })),

  /**
   * A charge shared between books, each part a cost of its own. @param {string} id @param {string} cat
   * @param {{ bookId: string, amount: number }[]} parts '' is the press @returns {Promise<string>} why it didn't hold, or ''
   */
  fileSplit(id, cat, parts) {
    const whole = Math.abs(toCents(lineById(id)?.amount));
    if (parts.length < 2 || parts.some((p) => toCents(p.amount) <= 0) || parts.reduce((n, p) => n + toCents(p.amount), 0) !== whole) return Promise.resolve('Those amounts don’t add up to the charge.');
    return fileOrPutBack(id, () => {
      const at = Date.now();
      bankDesk.file(id, { as: 'business' });
      bank.data.answers[id] = { as: 'business', multiSplit: true, at };
      bank.data.splits[id] = { rows: parts.map((p) => ({ cat, bookId: p.bookId, tripId: '', memo: '', amount: p.amount })), at };
    });
  },

  /** The books a shared charge went on, '' for the press; none when it is one cost. @param {string} id @returns {string[]} */
  sharedWith: (id) => (bank.data.splits[id]?.rows || []).map((/** @type {any} */ r) => r.bookId || ''),

  paidFor, lostCosts, putCostBack, leaveCostOut, lostIsThisCost,
  /** These charges paid for the other copy of a cost. @param {string[]} lines @param {string} costId @returns {Promise<() => Promise<void>>} how to point them back */
  async relink(lines, costId) {
    const was = lines.map((id) => [id, bank.data.links[id]]);
    for (const id of lines) setLink(id, costId);
    if (lines.length) await commit();
    return async () => {
      for (const [id, link] of was) setLink(id, link);
      if (was.length) await commit();
    };
  },
  /** Why these costs have to stay: a charge matched to one is in a finished month. @param {string[]} costIds @returns {string} */
  lockedOn(costIds) {
    const paid = paidFor();
    return costIds.some((cost) => [...paid.get(cost)?.lines || []].some((id) => checkPeriodLock(id))) ? bank.message : '';
  },
  /** These costs are gone: a charge that was matched to one is filed by itself again. @param {string[]} costIds */
  async unlink(costIds) {
    const lines = linesOn(costIds);
    for (const id of lines) setLink(id, undefined);
    if (lines.length) await commit();
  },

  /** The emailed receipt that fits a cost just filed goes on it. @param {string} month @param {string} id @returns {Promise<boolean>} */
  async addReceipt(month, id) {
    const before = bank.undoEntry;
    await bank.deps.restoreFoundReceipts?.();
    await inMonth(month, () => addFound(id));
    return bank.undoEntry !== before && !!bank.undoEntry?.receipt;
  },

  months: () => monthsOfLines(bank.data.lines),
  /** One month, for the tiles: how far it is, and what the app is sure of. With no month, the newest with something left. */
  month(month = '') {
    if (!bank.data.lines.length) return null;
    const was = bank.shownMonth;
    if (!month) { bank.shownMonth = ''; openMonth(); month = bank.shownMonth; bank.shownMonth = was; }
    return inMonth(month, () => {
      const plan = monthPlan();
      return {
        month, name: monthTitle(month), total: plan.total, answered: plan.answered, left: plan.toGo, ended: plan.ended,
        sure: plan.yes.filter((y) => !unticked.has(y.id)).map((y) => { const [what, why] = yesWords(y); return { id: y.id, name: y.name || y.line.description, what, why, amount: Math.abs(Number(y.line.amount) || 0), currency: y.line.currency || 'CAD', into: y.line.amount < 0 }; }),
      };
    });
  },
  yesToAll: (/** @type {string} */ month) => inMonth(month, () => sayYes()).then(() => bank.message),
  notThis: (/** @type {string} */ month, /** @type {string} */ id) => inMonth(month, () => notThis(id)).then(() => bank.message),

  /** What the app does by itself: the switches, what each could do now, and what it did. */
  jobs: {
    everyday: () => autoMode(bank.data.prefs?.auto),
    setEveryday: setAuto,
    limit: () => askAbove(),
    state: bankJobState, set: setBankJob, could: couldDo,
    /** Everything done without asking, newest first. */
    done: () => [
      ...doneByItself().map((d) => ({ key: d.id, job: 'everyday', name: d.name, what: d.what, why: d.why, at: d.at, sum: Number(d.line.amount), currency: d.line.currency || 'CAD' })),
      ...bankJobsDone(),
    ].sort((a, b) => (b.at || 0) - (a.at || 0)),
    log: () => bank.data.auto,
    note: async (/** @type {any} */ job, /** @type {string} */ thing, /** @type {any} */ entry) => { noteJob(job, thing, entry); return save(); },
    /** @param {string} key @returns {Promise<string>} why it couldn't be, or '' */
    async undo(key) {
      if (key.startsWith('job:')) return undoBankJob(key);
      bank.message = '';
      await undoByItself(key);
      return bank.data.auto[key]?.undone ? '' : bank.message || 'That one couldn’t be taken back.';
    },
    /** A job outside the bank took one of its own back. @param {string} key */
    async forget(key) { bank.data.auto[key] = { job: bank.data.auto[key]?.job, undone: true, at: Date.now() }; await save(); },
  },
  commit,
};
