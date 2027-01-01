// What the app answers by itself, and saying yes to the rest of the month at once.
import { autoMode } from '../lib/auto-done.js';
import { AI_BATCH, aiExamples, bankAiPrompt, bankAiSchema, readBankAi, shopKey } from '../lib/bank-brain.js';
import { isMoneyInLine, matchedIds } from '../lib/bank-deposits.js';
import { shopWords } from '../lib/bank-match.js';
import { yesWords } from '../lib/bank-month-view.js';
import { missingReceipts, monthTitle } from '../lib/bank-month.js';
import { prettyShop } from '../lib/bank-names.js';
import { localDay } from '../lib/calendar-day.js';
import { checkPeriodLock, commit, recordUndoSnapshot } from './bank-check-answers.js';
import { explainPayouts, noteOpenDeposits, readPayouts, syncLedger, syncShopSales } from './bank-check-ledger.js';
import { autoNow, booksReady, costOf, foundFor, monthPlan, noteTrial, verdicts } from './bank-check-month.js';
import { brain, sorted } from './bank-check-sorting.js';
import { audit, bank, categories, lineById, load, save, unticked, withEveryDate } from './bank-check-state.js';
import { render } from './bank-check-view.js';

/** After new lines or a fresh look: does what it may, or notes what it would have done. */
export async function keepUp() {
  if (!bank.data.lines.length || !booksReady()) return;
  const { mode } = autoMode(bank.data.prefs?.auto);
  if (mode === 'off') return;
  if (mode === 'on') { await doForYou(); return; }
  if (mode === 'new') bank.data.prefs.auto = { startedOn: localDay(), at: Date.now() };
  if (noteTrial() || mode === 'new') await save();
  render();
}

/** Files and marks what it is sure of. A payment that could not be marked goes back to the questions. */
async function doForYou() {
  if (bank.working || bank.filing || autoNow() !== 'on' || !booksReady()) return;
  const list = [...verdicts().values()].filter(v => v.auto);
  if (!list.length) return;
  bank.working = true;
  try {
    const at = Date.now();
    for (const y of list) {
      const { id } = y;
      const [what] = yesWords(y);
      writeYes(y, at);
      bank.data.auto[id] = {
        done: true, code: y.code, what, name: y.name || (y.kind === 'match' ? y.row.payee : prettyShop(y.line.description)) || 'Charge',
        why: y.kind === 'match' && y.row.bestMatch.answer === 'consignment' ? 'Marked paid' : y.why, at,
      };
    }
    audit('by_itself', `Did ${list.length} line(s) by itself`);
    render();
    await save();
    noteOpenDeposits();
    await syncShopSales();
    for (const { id, kind, row } of list) {
      const marks = kind === 'author' || row?.bestMatch.kind === 'invoice';
      if (marks && bank.deps.payShopSales && !bank.data.shopPaid[id]?.rows?.length) putBack(id);
    }
    await syncLedger().catch(error => console.warn('[bank-check] ledger filing', error));
    await addReceiptsFor(list.filter(y => y.kind === 'charge').map(y => y.id));
    await save();
  } finally { bank.working = false; }
  render();
}

/** The emailed receipt of a cost it filed goes with it. */
async function addReceiptsFor(ids) {
  if (!ids.length || !bank.deps.addFoundReceipt) return;
  const rows = missingReceipts(withEveryDate(sorted).done, bank.data.noReceipt).filter(r => ids.includes(r.id));
  for (const [id, found] of foundFor(rows)) {
    const where = costOf(rows.find(r => r.id === id));
    const refs = await bank.deps.addFoundReceipt(found.id, where).catch(() => null);
    if (refs && bank.data.auto[id]) bank.data.auto[id] = { ...bank.data.auto[id], receipt: { id: found.id, where, refs }, at: Date.now() };
  }
}

/** Unanswered again, and never done by itself again. */
function putBack(id) {
  const at = Date.now();
  if (isMoneyInLine(lineById(id))) {
    bank.data.depositAnswers[id] = { value: '', at };
    bank.data.depositLinks[id] = { id: '', at };
  } else bank.data.answers[id] = { as: 'review', at };
  bank.data.auto[id] = { undone: true, at };
}

export async function undoByItself(id) {
  const a = bank.data.auto[id];
  if (!a?.done || checkPeriodLock(id)) return;
  if (a.receipt && !(await Promise.resolve(bank.deps.dropFoundReceipt?.(a.receipt.id, a.receipt.where, a.receipt.refs)).catch(() => false))) {
    bank.message = 'Could not take the receipt off that cost. Try again when you are connected.';
    render();
    return;
  }
  putBack(id);
  audit('undo', `Undid what the app did: ${a.name}`, { lineId: id });
  bank.message = `${a.name} is under Tell me now.`; bank.offer = null; bank.undoEntry = null;
  await commit();
}

export async function setAuto(choice) {
  if (choice !== 'on' && choice !== 'off') return;
  bank.data.prefs.auto = { ...bank.data.prefs.auto, choice, at: Date.now() };
  bank.message = choice === 'on' ? 'The app does these for you from now on. Each one has an Undo.' : 'The app asks you about every line.';
  bank.offer = null; bank.undoEntry = null; bank.step = '';
  await save();
  render();
  await doForYou();
}

/** New bank lines came in while another page is open. Nothing is drawn. */
export async function doForYouQuietly(dependencies) {
  bank.deps ||= dependencies;
  if (!bank.deps.publisher?.()) return;
  await load();
  bank.payouts = readPayouts();
  await explainPayouts();
  await keepUp();
}

/** Everything ticked in step one, written down together so one Undo takes it all back. */
export async function sayYes(which = 'yes') {
  const now = Date.now();
  const view = monthPlan();
  const list = (which === 'sure' ? view.tell.sure : view.yes).filter(y => !unticked.has(y.id));
  if (!list.length) return;
  if (which === 'yes' && autoNow() !== 'off') noteTrial(list.map(y => y.id));
  recordUndoSnapshot(list.flatMap(y => [y.id, y.charge?.id, y.row?.hint?.chargeId]).filter(Boolean), `yes to ${list.length}`);
  for (const y of list) writeYes(y, now);
  audit('yes_all', `Said yes to ${list.length} line(s) in ${monthTitle(bank.shownMonth)}`);
  bank.message = `${list.length} line${list.length === 1 ? '' : 's'} sorted.`; bank.offer = null; bank.madeSub = '';
  await commit();
}

/** What a yes to this line means, written down. */
function writeYes(y, now) {
  const { id } = y;
  if (y.kind === 'author') bank.data.answers[id] = { as: 'author', books: y.books, at: now };
  else if (y.kind === 'refund') bank.data.refunds[y.charge.id] = { by: id, at: now };
  else if (y.kind === 'charge') {
    const { as, category } = y.item.suggest;
    bank.data.answers[id] = as === 'business' && category ? { as, cat: category, at: now } : { as, at: now };
  } else if (y.kind === 'match') {
    const m = y.row.bestMatch;
    bank.data.depositAnswers[id] = { value: m.answer || 'payout', at: now };
    bank.data.depositLinks[id] = { id: m.id, ids: matchedIds(m), label: m.label, pay: true, inv: true, at: now };
  } else {
    const { answer: value, cat, chargeId } = y.row.hint;
    bank.data.depositAnswers[id] = { value, at: now };
    if (value === 'other_income') bank.data.depositCats[id] = { value: cat || 'Other Business Income', at: now };
    if (chargeId) bank.data.refunds[chargeId] = { by: id, at: now };
  }
}

/** Out of the sure list, and asked about in step two. */
export async function notThis(id) {
  if (checkPeriodLock(id)) return;
  const view = monthPlan();
  const y = [...view.yes, ...view.tell.sure].find(x => x.id === id);
  if (!y) return;
  if (autoNow() !== 'off') noteTrial([id]);
  const at = Date.now();
  recordUndoSnapshot([id, y.charge?.id].filter(Boolean), y.name);
  if (y.kind === 'charge' || y.kind === 'author') bank.data.answers[id] = { as: 'review', at };
  else {
    if (y.kind === 'refund') bank.data.refunds[y.charge.id] = { no: id, at };
    bank.data.depositAnswers[id] = { value: '', at };
  }
  unticked.delete(id);
  bank.message = `${y.name} is under Tell me now.`; bank.offer = null;
  await commit();
}

export async function addFound(id) {
  const row = monthPlan().receipts.find(r => r.id === id);
  const found = row && foundFor([row]).get(id);
  if (!found || bank.adding) return;
  bank.adding = id; bank.message = ''; bank.offer = null; bank.undoEntry = null;
  render();
  const where = costOf(row);
  let refs = null, problem = '';
  try { refs = await bank.deps.addFoundReceipt(found.id, where); } catch (error) { problem = error.message; }
  bank.adding = '';
  if (refs) {
    bank.message = `The receipt from ${found.vendor} is on that cost.`;
    bank.undoEntry = { label: 'receipt added', receipt: { id: found.id, where, refs } };
    audit('receipt_attach', `Attached the emailed receipt to ${row.name}`, { lineId: id });
    await save();
  } else bank.message = problem || 'Could not add that receipt. Check your connection and try again.';
  render();
}

export async function notThisReceipt(id) {
  const row = monthPlan().receipts.find(r => r.id === id);
  const found = row && foundFor([row]).get(id);
  if (!found) return;
  recordUndoSnapshot([id], 'not that receipt');
  bank.data.noReceipt[id] = { not: [...(bank.data.noReceipt[id]?.not || []), found.id].slice(-20), at: Date.now() };
  bank.message = 'That email won’t be offered for this cost again.'; bank.offer = null;
  await commit();
}

export async function findAllReceipts() {
  const { receipts: missing, from, to } = monthPlan();
  const found = foundFor(missing);
  const receipts = missing.filter(r => !found.has(r.id));
  const shops = [...new Set(receipts.map(r => (shopWords(r.line.description) || r.name).split(' ').slice(0, 2).join(' ')).filter(Boolean))].slice(0, 20);
  const near = (iso, days) => new Date(Date.parse(`${iso}T12:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
  const opened = await bank.deps.findBankReceipt({ query: `{${shops.map(s => `"${s.replace(/["{}]/g, '')}"`).join(' ')}}`, from: near(from, -5), to: near(to, 3) });
  if (!opened) { bank.message = 'Could not open the Gmail finder. Open the Gmail Finder tab and search for the shop there.'; render(); }
}

export async function askAiForLeftovers(force = false) {
  if (bank.aiBusy || (bank.aiTried && !force) || !bank.deps?.readAi || !bank.deps.hasAppAi?.() || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
  const list = categories();
  if (!list.length || !bank.data.lines.length) return;
  const result = sorted();
  const shops = new Map();
  for (const item of result.review) {
    if (item.bill || item.cash || item.recipient || bank.data.ai[item.line.id]) continue;
    if (item.suggest && !(item.suggest.level === 'guess' && item.suggest.by === 'words')) continue;
    const key = shopKey(item.line) || item.line.id;
    if (!shops.has(key)) shops.set(key, []);
    shops.get(key).push(item.line);
  }
  if (!shops.size) { if (force) { bank.aiNote = 'Every charge already has a guess.'; render(); } return; }
  bank.aiTried = true; bank.aiBusy = true; render();
  const groups = [...shops.values()].slice(0, AI_BATCH);
  const asked = groups.map(g => g[0]);
  try {
    const out = await bank.deps.readAi([{ text: bankAiPrompt(asked, { categories: list, examples: aiExamples(brain().history) }) }], { schema: bankAiSchema(list), maxOutputTokens: 4096 });
    const found = readBankAi(out?.text ?? out, asked, list);
    const now = Date.now();
    let n = 0;
    for (const group of groups) {
      const g = found[group[0].id];
      if (!g) continue;
      for (const line of group) { bank.data.ai[line.id] = { ...g, at: now }; n++; }
    }
    bank.aiNote = n ? `AI guessed ${n} charge${n === 1 ? '' : 's'}. They are marked “A guess”: check each one before you answer.` : 'The AI had no guess for these charges.';
    await save();
  } catch (error) {
    console.warn('[bank-check] AI guess', error);
    bank.aiNote = `The AI could not guess right now${error?.message ? ` (${String(error.message).slice(0, 120)})` : ''}. Your rules and past answers still work.`;
  } finally {
    bank.aiBusy = false;
    render();
  }
}
