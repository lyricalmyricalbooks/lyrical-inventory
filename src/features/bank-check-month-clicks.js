// The buttons of the month: moving between months, yes to all, balances and the statement check.
import { accountOf, monthCheck, monthsHeld } from '../lib/bank-combine.js';
import { bankCopies } from '../lib/bank-ledger.js';
import { yesLabel } from '../lib/bank-month-view.js';
import { monthBounds, monthTitle } from '../lib/bank-month.js';
import { prettyShop } from '../lib/bank-names.js';
import { reopenReconciliation, summarizeAccounts } from '../lib/bank-reconcile.js';
import { addBankRule, changeBankRule, cleanBankData, cleanBankRules } from '../lib/bank-sort.js';
import { fromCents } from '../lib/cents.js';
import { checkBalance, linesToCheck, monthLocks, monthNeeds } from '../lib/month-close.js';
import { commit, recordUndoSnapshot, undoLast } from './bank-check-answers.js';
import { addFound, askAiForLeftovers, findAllReceipts, notThis, notThisReceipt, sayYes, setAuto, undoByItself } from './bank-check-by-itself.js';
import { monthPlan, readMonthInputs } from './bank-check-month.js';
import { ensureReconDraft, sorted } from './bank-check-sorting.js';
import { ANSWER_WORD, audit, bank, baseCurrency, lineById, MAX_LINES, money, save, unticked } from './bank-check-state.js';
import { render } from './bank-check-view.js';

/**
 * What each field on the page does when it changes, tried from the top.
 * @type {Array<[(t: any, event: any) => any, (t: any, event: any) => any]>}
 */
export const YES_CHANGES = [
  // What a yes to all leaves out. Only the button's words change, so the tick keeps its place.
  [(t) => t.matches?.('[data-bank-yes-pick]'), (t) => {
    if (t.checked) unticked.delete(t.dataset.bankYesPick); else unticked.add(t.dataset.bankYesPick);
    const card = t.closest('.bm-card') || bank.host;
    const on = card.querySelectorAll('[data-bank-yes-pick]:checked').length;
    const button = card.querySelector('[data-bank-yes-all], [data-bank-sure-all]');
    if (button) { button.textContent = yesLabel(on); button.disabled = !on; }
  }],
];

export const MONTH_CHANGES = [
  [(t) => t.matches?.('[data-bank-month-account], [data-bank-month-month], [data-bank-month-kind]'), (t) => {
    const accountChanged = t.matches('[data-bank-month-account]');
    readMonthInputs();
    if (accountChanged) { const ms = monthsHeld(bank.data.lines, bank.month.account); if (!ms.includes(bank.month.month)) bank.month.month = ms[0] || bank.month.month; }
    const saved = bank.data.recon[`${bank.month.account}|${bank.month.month}`];
    if (!t.matches('[data-bank-month-kind]')) { bank.month.start = saved?.start ?? ''; bank.month.end = saved?.end ?? ''; if (saved) bank.month.card = !!saved.card; }
    bank.month.result = null;
    render();
  }],
];

export function showMonth(month) {
  bank.shownMonth = month;
  bank.step = ''; bank.message = ''; bank.offer = null; bank.madeSub = ''; bank.undoEntry = null; bank.activeLineId = ''; bank.typing = {};
  unticked.clear(); bank.selectedIds.clear();
  render();
  bank.aiTried = false;
  askAiForLeftovers();
}

export async function checkMonthBalance(account) {
  const view = monthPlan();
  if (monthNeeds(view) !== 'balance') { render(); return; }
  const t = bank.typing[account] = { ...bank.typing[account], say: '', wrong: '', lines: [], compare: false };
  const copies = new Set(bankCopies(bank.data.lines, { answers: bank.data.answers, links: bank.data.links }).keys());
  const out = checkBalance({ month: bank.shownMonth, account, lines: bank.data.lines, closing: t.closing, opening: t.opening, reconciliations: bank.data.reconciliations, accountMeta: bank.data.accountMeta, copies });
  if (out.status === 'closed') {
    const { recon } = out;
    bank.data.reconciliations[recon.id] = recon;
    audit('recon_lock', `Locked ${recon.account} reconciliation through ${recon.statementDate} (${money(recon.endingBalance, baseCurrency())})`, { account, reconId: recon.id });
    delete bank.typing[account];
    bank.offer = null; bank.undoEntry = null; bank.step = '';
    bank.judged = null;
    await save();
    const left = monthPlan().accountsOpen;
    bank.message = left ? `${account} matches. ${left === 1 ? 'One more number' : `${left} more numbers`} to go.` : '';
    render();
    return;
  }
  if (out.status === 'off') {
    t.say = `The app has ${money(Math.abs(fromCents(out.differenceCents)), baseCurrency())} ${out.differenceCents > 0 ? 'less' : 'more'} than the statement.`;
    t.lines = linesToCheck({ month: bank.shownMonth, account, lines: bank.data.lines, differenceCents: out.differenceCents, accountOf })
      .map(l => ({ ...l, name: prettyShop(l.line.description) || l.line.description }));
    if (!t.lines.length) t.say += ' Look for a line on the statement that isn’t in the app.';
    t.compare = true;
  } else if (out.status === 'opening') {
    t.wrong = 'opening';
    t.first = true;
    t.say = 'This account hasn’t been checked before, so the app needs the balance it started the month with too.';
  } else if (out.status === 'earlier') {
    t.say = 'An earlier month of this account isn’t matched yet. Close that one first.';
  } else if (out.status === 'unreadable') {
    t.wrong = 'closing';
    t.say = 'Type the balance as a number, like 642.18.';
  }
  render();
  bank.host.querySelector('[data-bank-balance][aria-invalid="true"]')?.focus();
}

async function reopenMonth() {
  const locks = monthLocks(monthPlan(), bank.data.reconciliations);
  const name = monthTitle(bank.shownMonth);
  if (!locks.length || (bank.deps.confirm && !await bank.deps.confirm(`Its lines can be changed again. You type the closing balance${locks.length === 1 ? '' : 's'} once more to close it.`, { title: `Reopen ${name}?`, okText: `Reopen ${name}` }))) return;
  for (const rec of locks) {
    bank.data.reconciliations[rec.id] = reopenReconciliation(rec, 'Owner reopened');
    audit('recon_reopen', `Reopened reconciliation ${rec.account} (${rec.statementDate})`, { account: rec.account, reconId: rec.id });
  }
  bank.step = ''; bank.offer = null; bank.undoEntry = null; bank.judged = null;
  bank.message = `${name} is open again.`;
  await save();
  render();
}

function matchStatement(account) {
  bank.selectedAccount = account;
  bank.reconDraft = null;
  bank.pile = 'reconcile';
  bank.message = '';
  const { to } = monthBounds(bank.shownMonth);
  const draft = ensureReconDraft(summarizeAccounts(bank.data.lines, bank.data.reconciliations, bank.data.accountMeta));
  if (draft && !draft.id) draft.statementDate = to;
  render();
}

async function runMonthCheck() {
  readMonthInputs();
  if (!bank.month) return;
  const start = Number(String(bank.month.start).replace(/[$,\s]/g, ''));
  const end = Number(String(bank.month.end).replace(/[$,\s]/g, ''));
  if (String(bank.month.start).trim() === '' || String(bank.month.end).trim() === '' || !Number.isFinite(start) || !Number.isFinite(end)) {
    bank.month.result = { problem: 'Type the opening and closing balance from your statement.' };
    render(); return;
  }
  const result = sorted();
  const open = new Set([...result.review, ...result.confirm].map(item => item.line.id));
  const copies = bankCopies(bank.data.lines, { answers: bank.data.answers, links: bank.data.links });
  bank.month.result = monthCheck(bank.data.lines, { account: bank.month.account, month: bank.month.month, start, end, card: bank.month.card }, { copies, open });
  bank.data.recon[`${bank.month.account}|${bank.month.month}`] = { start, end, card: bank.month.card, adds: bank.month.result.adds, at: Date.now() };
  bank.monthOpen = true;
  await save();
  render();
}

/**
 * What each button on the page does: whether it is this one, and what to do. Tried from the top.
 * @type {Array<[(ds: any, target: any, event: any) => any, (ds: any, target: any, event: any) => any]>}
 */
export const MONTH_CLICKS = [
  [(ds) => 'bankUndoLast' in ds, async () => { await undoLast(); }],
  [(ds) => 'bankFiltersToggle' in ds, () => { bank.filtersOpen = !bank.filtersOpen; render(); }],
  [(ds) => 'bankGroupToggle' in ds, () => { bank.groupShops = !bank.groupShops; render(); }],
  [(ds) => 'bankReadyToggle' in ds, () => { bank.readyExpanded = !bank.readyExpanded; render(); }],
  [(ds) => ds.bankPeriod, (ds) => { bank.period = ds.bankPeriod; bank.selectedIds.clear(); bank.openMenuId = ''; render(); }],
  [(ds) => ds.bankStep, (ds) => { bank.step = ds.bankStep; render(); }],
  [(ds) => ds.bankShowMonth, (ds) => { showMonth(ds.bankShowMonth); }],
  [(ds) => 'bankYesAll' in ds, async () => { await sayYes(); }],
  [(ds) => 'bankSureAll' in ds, async () => { await sayYes('sure'); }],
  [(ds) => ds.bankAutoUndo, async (ds) => { await undoByItself(ds.bankAutoUndo); }],
  [(ds) => ds.bankAutoSet, async (ds) => { await setAuto(ds.bankAutoSet); }],
  [(ds) => ds.bankYesNo, async (ds) => { await notThis(ds.bankYesNo); }],
  [(ds) => ds.bankFoundYes, async (ds) => { await addFound(ds.bankFoundYes); }],
  [(ds) => ds.bankFoundNo, async (ds) => { await notThisReceipt(ds.bankFoundNo); }],
  [(ds) => ds.bankNoReceipt, async (ds) => {
    const id = ds.bankNoReceipt;
    recordUndoSnapshot([id], 'no receipt');
    bank.data.noReceipt[id] = { ...bank.data.noReceipt[id], none: true, at: Date.now() };
    bank.message = `${prettyShop(lineById(id)?.description) || 'That cost'} is off the list. It stays in your books without a receipt.`;
    bank.offer = null;
    await commit();
  }],
  [(ds) => 'bankFindAll' in ds, async () => { await findAllReceipts(); }],
  [(ds) => ds.bankMonthMatch, (ds) => { matchStatement(ds.bankMonthMatch); }],
  [(ds) => ds.bankBalanceCheck, async (ds) => { await checkMonthBalance(ds.bankBalanceCheck); }],
  [(ds) => 'bankReopenMonth' in ds, async () => { await reopenMonth(); }],
  [(ds) => 'bankTaxes' in ds, () => { bank.deps.openTaxes(); }],
  [(ds) => ds.bankPile, (ds) => { bank.selectedIds.clear(); bank.pile = ds.bankPile; bank.message = ''; bank.offer = null; bank.madeSub = ''; bank.undoEntry = null; bank.openMenuId = ''; bank.activeLineId = ''; render(); }],
];

export const CHECK_CLICKS = [
  [(ds) => 'bankMonthCheck' in ds, async () => { await runMonthCheck(); }],
  [(ds) => ds.bankMonthReview, () => { bank.pile = 'review'; bank.period = 'all'; render(); bank.host.querySelector('.bank-toolbar')?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }); }],
  [(ds) => 'bankRule' in ds && bank.offer, async () => {
    const added = addBankRule(bank.data.rules, { match: bank.offer.match, as: bank.offer.as, cat: bank.offer.cat, auto: true });
    if (added.error) bank.message = added.error;
    else { bank.data.rules = added.rules; audit('rule_add', `Added quick rule for "${added.rule.match}"`); bank.message = `Rule added: charges with “${added.rule.match}” are filed as ${added.rule.cat ? `business, under ${added.rule.cat},` : ANSWER_WORD[added.rule.as].toLowerCase()} by themselves. Your rules are listed under the charges.`; }
    bank.offer = null; await commit();
  }],
  [(ds) => 'bankRuleAdd' in ds, async () => {
    const match = bank.host.querySelector('[data-bank-rule-match]')?.value || '';
    const as = bank.host.querySelector('[data-bank-rule-as]')?.value || '';
    const added = addBankRule(bank.data.rules, { match, as, auto: true });
    bank.offer = null;
    if (added.error) { bank.message = added.error; render(); return; }
    bank.data.rules = added.rules;
    audit('rule_add', `Added quick rule for "${added.rule.match}"`);
    bank.message = `Rule added: charges with “${added.rule.match}” are filed as ${ANSWER_WORD[added.rule.as].toLowerCase()} by themselves.`;
    await commit();
  }],
  [(ds) => ds.bankRuleAuto, async (ds) => {
    const rule = cleanBankRules(bank.data.rules).find(r => String(r.id) === ds.bankRuleAuto);
    if (rule) bank.data.rules = changeBankRule(bank.data.rules, rule.id, { auto: !rule.auto });
    bank.message = ''; bank.offer = null; await commit();
  }],
  [(ds) => ds.bankRuleRemove, async (ds) => {
    const rule = cleanBankRules(bank.data.rules).find(r => String(r.id) === ds.bankRuleRemove);
    if (rule) bank.data.rules = changeBankRule(bank.data.rules, rule.id, { removed: true });
    bank.offer = null; bank.message = rule ? `Rule for “${rule.match}” removed. Charges it filed are back in Needs an answer.` : ''; await commit();
  }],
  [(ds) => 'bankClear' in ds, async () => {
    if (bank.deps.confirm && !(await bank.deps.confirm('Remove every statement line? Your receipts are not touched, your bank rules stay, and connected banks can send their charges again.'))) return;
    bank.data = cleanBankData({ rules: bank.data.rules, who: bank.data.who, accountMeta: bank.data.accountMeta, reconciliations: bank.data.reconciliations, shopPaid: bank.data.shopPaid, prefs: bank.data.prefs, auto: bank.data.auto }, { maxLines: MAX_LINES });
    audit('clear_lines', 'Removed statement lines');
    bank.offer = null;
    if (await save({ replace: true })) bank.message = 'Statement lines removed.';
    render();
  }],
];
