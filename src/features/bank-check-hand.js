// The bank check's own answers, pressed from somewhere else: the Money page (money-sorting.js) and the phone's Bank screen
// (src/app/phone/bank.js). The page doesn't have to be open, and what is written is exactly what its own buttons write.
import { autoMode } from '../lib/auto-done.js';
import { yesWords } from '../lib/bank-month-view.js';
import { monthsOfLines, monthTitle } from '../lib/bank-month.js';
import { ANSWER_CLICKS } from './bank-check-answer-clicks.js';
import { checkPeriodLock, commit, recordUndoSnapshot, undoLast } from './bank-check-answers.js';
import { addFound, notThis, sayYes, setAuto, undoByItself } from './bank-check-by-itself.js';
import { DEPOSIT_CLICKS } from './bank-check-details.js';
import { bankDesk } from './bank-check-helper.js';
import { bankJobsDone, bankJobState, couldDo, inMonth, noteJob, setBankJob, undoBankJob } from './bank-check-jobs.js';
import { doneByItself, monthPlan, openMonth } from './bank-check-month.js';
import { askAbove, computeDeposits, readyItems } from './bank-check-sorting.js';
import { bank, lineById, save, setLink, unticked, withEveryDate } from './bank-check-state.js';

const NOWHERE = { closest: () => null };
const press = async (/** @type {any[]} */ clicks, /** @type {Record<string, string>} */ ds) => {
  const act = clicks.find(([when]) => when(/** @type {any} */ (ds)));
  if (act) await withEveryDate(() => act[1](/** @type {any} */ (ds), /** @type {any} */ (NOWHERE)));
  return bank.message;
};

/** The charges matched to these costs. @param {string[]} costIds */
const linesOn = (costIds) => Object.entries(bank.data.links).filter(([, cost]) => costIds.includes(String(cost))).map(([id]) => id);

export const bankHand = {
  lines: () => bankDesk.lines(),
  /** The charges the app is sure of, which one press files. */
  ready: () => withEveryDate(() => readyItems()).length,
  /** One of the page's own buttons, by what it carries. @param {Record<string, string>} ds @returns {Promise<string>} what the page says about it */
  press: (ds) => press(ds.bankDepAnswer || ds.bankDepYes ? DEPOSIT_CLICKS : ANSWER_CLICKS, ds),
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
  async fileOnBook(id, cat, bookId) {
    if (checkPeriodLock(id)) return bank.message;
    const kept = bankDesk.keep(id);
    recordUndoSnapshot([id], lineById(id)?.description || 'charge');
    bankDesk.file(id, { as: 'business', cat, bookId });
    await bankDesk.commit();
    if (!['waiting', 'maybe'].includes(bankDesk.lines().find((l) => l.id === id)?.place || '')) return '';
    bankDesk.restore(kept.snapshot);
    await bankDesk.commit();
    return 'That line couldn’t be filed that way. Open it in Bank check.';
  },

  /** Why these costs have to stay: a charge matched to one is in a finished month. @param {string[]} costIds @returns {string} */
  lockedOn: (costIds) => (linesOn(costIds).some((id) => checkPeriodLock(id)) ? bank.message : ''),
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
