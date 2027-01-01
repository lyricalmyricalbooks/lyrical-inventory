// The month on screen: what is left to answer, what was done by itself, and the check against the statement.
import { autoMode } from '../lib/auto-done.js';
import { doneForYou, judgeAll, trialResult, whatWasDone } from '../lib/bank-auto.js';
import { planReview } from '../lib/bank-brain.js';
import { accountsHeld, monthsHeld } from '../lib/bank-combine.js';
import { renderDepositsView } from '../lib/bank-enterprise-view.js';
import { bankCopies } from '../lib/bank-ledger.js';
import {
  calm, monthSteps, renderChoice, renderGlance, renderReceipts, renderStatements, renderStripeAsk, renderSure,
  renderTellPreview, renderYes,
} from '../lib/bank-month-view.js';
import { firstStep, firstTaxMonth, monthsOfLines, monthTitle, monthToOpen, planMonth, stepCount } from '../lib/bank-month.js';
import { prettyShop } from '../lib/bank-names.js';
import { latestLockedReconciliation, reconciledLineMap } from '../lib/bank-reconcile.js';
import { recipientLabel } from '../lib/bank-sort.js';
import { localDay } from '../lib/calendar-day.js';
import { escapeHtml as esc } from '../lib/html.js';
import { monthClosed, monthGlance, monthNeeds } from '../lib/month-close.js';
import { renderReview } from './bank-check-piles.js';
import { askAbove, brain, computeDeposits, extraMatches, sorted } from './bank-check-sorting.js';
import { bank, baseCurrency, enterpriseContext, money, shortDay, unticked, withEveryDate } from './bank-check-state.js';

/** Keeps the month on screen while it still has lines; otherwise picks the newest one with something left. */
export function openMonth() {
  if (bank.shownMonth && monthsOfLines(bank.data.lines).includes(bank.shownMonth)) return;
  const open = withEveryDate(() => {
    const charges = sorted(), deposits = computeDeposits(charges); // every date, so one sort does for both
    return new Set([...charges.review, ...charges.confirm, ...deposits.ready.filter(r => !r.ans), ...deposits.review].map(x => x.line.id));
  });
  bank.shownMonth = monthToOpen(bank.data.lines, open);
  bank.step = '';
  unticked.clear();
}

export function monthPlan(charges = sorted(), deposits = computeDeposits(), reconMap = reconciledLineMap(bank.data.reconciliations), copies = new Set(bankCopies(bank.data.lines, { answers: bank.data.answers, links: bank.data.links }).keys())) {
  const rest = charges.review.filter(item => !item.bill);
  const extra = extraMatches(charges, rest);
  const plan = planReview(rest.filter(item => !extra.usedLines.has(item.line.id)), { history: brain().history, askAbove: askAbove() });
  return planMonth({
    month: bank.shownMonth, lines: bank.data.lines, charges, deposits, plan, extra, copies,
    depositAnswers: bank.data.depositAnswers, noReceipt: bank.data.noReceipt, locked: new Set(reconMap.keys()),
    matchedThrough: account => String(latestLockedReconciliation(bank.data.reconciliations, account)?.statementDate || ''),
    auto: autoNow() === 'off' ? null : { verdicts: verdicts(), done: doneByItself() },
  });
}

/** 'off' until there is something to try it on. */
export function autoNow() {
  const { mode } = autoMode(bank.data.prefs?.auto);
  return mode === 'new' ? 'off' : mode;
}
export const booksReady = () => !bank.deps?.ledgerReady || bank.deps.ledgerReady();

export function verdicts() {
  if (bank.judged) return bank.judged;
  bank.judged = withEveryDate(() => {
    const charges = sorted();
    const rest = charges.review.filter(item => !item.bill);
    const extra = extraMatches(charges, rest);
    const { books, states } = enterpriseContext();
    return judgeAll({
      charges, deposits: computeDeposits(charges), history: brain().history, limit: askAbove(), lines: bank.data.lines, books, states,
      plan: planReview(rest.filter(item => !extra.usedLines.has(item.line.id)), { history: brain().history, askAbove: askAbove() }),
      depositAnswers: bank.data.depositAnswers, locked: new Set(reconciledLineMap(bank.data.reconciliations).keys()), from: firstTaxMonth(),
    });
  });
  // One it did before and the owner changed is never done again.
  for (const [id, v] of bank.judged) if (v.auto && (bank.data.auto[id]?.done || bank.data.auto[id]?.undone)) bank.judged.set(id, { ...v, auto: false, why: 'You changed this one' });
  return bank.judged;
}

/** What stands for each line now, in short codes. */
export const didNow = () => whatWasDone({ charges: withEveryDate(sorted), answers: bank.data.answers, depositAnswers: bank.data.depositAnswers, depositLinks: bank.data.depositLinks });
export const doneByItself = () => (Object.values(bank.data.auto).some(a => a?.done) ? doneForYou(bank.data.auto, didNow(), bank.data.lines) : []);

/** Notes what it would have done, before the owner answers, so the two weeks can be scored. */
export function noteTrial(ids) {
  let noted = 0;
  for (const [id, v] of verdicts()) {
    if (!v.auto || bank.data.auto[id]?.said || (ids && !ids.includes(id))) continue;
    bank.data.auto[id] = { said: v.code, at: Date.now() };
    noted++;
  }
  return noted;
}

export function renderMonthView(view, { charges, deposits, reconMap }) {
  view.closed = monthClosed(view, bank.data.reconciliations);
  // A step picked by hand gives way to the next one once it is finished.
  if (bank.step && bank.step === bank.doneAt.step && bank.doneAt.count > 0 && !stepCount(view, bank.step)) bank.step = '';
  const active = bank.step || firstStep(view);
  bank.doneAt = { step: active, count: stepCount(view, active) };
  const mode = autoNow();
  const currency = baseCurrency();
  if (view.closed && !bank.step) return renderGlance(view, monthGlance(view, charges, deposits), { name: monthTitle(bank.shownMonth), currency, canOpen: Boolean(bank.deps.openTaxes) });
  const canFind = Boolean(bank.deps.findBankReceipt);
  const found = foundFor(view.receipts);
  let body;
  if (active === 'yes') {
    const side = [renderTellPreview(named(view)), renderReceipts(view, { canFind, currency, found, adding: bank.adding })].filter(Boolean);
    body = `${renderYes(view, unticked, mode)}${side.length ? `<div class="bm-two">${side.join('')}</div>` : ''}`;
  } else if (active === 'tell') body = renderTell(view, charges, deposits, reconMap);
  else if (active === 'receipts') body = renderReceipts(view, { all: true, canFind, currency, found, adding: bank.adding });
  else body = renderStatements(view, monthNeeds(view) === 'balance' ? bank.typing : null);
  const stuck = bank.stripeProblem === 'permission' && deposits.all.some(r => r.proc?.processor === 'stripe' && !r.ans);
  const choice = mode === 'choose' ? renderChoice(trialResult(bank.data.auto, didNow())) : '';
  return `${monthSteps(view, active, currency, mode)}${choice}${body}${stuck ? renderStripeAsk() : ''}`;
}

/** The questions with the shop's name said properly. */
function named(view) {
  const name = x => ({ ...x, name: x.recipient ? recipientLabel(x.recipient) : prettyShop((x.line || x.lines[0]).description) || 'Charge' });
  const { ask, bills, confirm, combos, parts } = view.tell;
  return { ...view, tell: { ...view.tell, ask: ask.map(name), bills: bills.map(name), confirm: confirm.map(name), combos: combos.map(name), parts: parts.map(name) } };
}

function renderTell(view, charges, deposits, reconMap) {
  if (!view.tell.count && !view.waiting.length) return calm('Nothing to tell', 'Every line this month has an answer.');
  const settled = new Set([...view.yes, ...view.tell.sure].flatMap(y => [y.row?.hint?.chargeId, y.id]).filter(Boolean));
  const left = { ...charges, review: charges.review.filter(x => !settled.has(x.line.id) || x.hold), confirm: charges.confirm.filter(x => !settled.has(x.line.id)) };
  const asked = new Set(view.tell.deposits.map(r => r.line.id));
  const ready = deposits.ready.filter(r => asked.has(r.line.id)), review = deposits.review.filter(r => asked.has(r.line.id));
  const none = { matched: [], filedIncome: [], transferIn: [], ownerContrib: [], skipped: [] };
  const money = asked.size ? renderDepositsView({
    deposits: { ...none, ready, review, all: [...ready, ...review] }, currency: baseCurrency(), memos: bank.data.memos, depositCats: bank.data.depositCats,
    reconciledMap: reconMap, selectedIds: bank.selectedIds, openMenuId: bank.openMenuId, activeLineId: bank.activeLineId,
  }) : '';
  const why = new Map(view.tell.ask.filter(x => x.why).map(x => [x.line.id, x.why]));
  return `${renderSure(view.tell.sure, unticked)}${money}${renderReview(left, { inMonth: true, why })}`;
}

export const foundFor = rows => bank.deps.foundReceiptsFor?.(rows, id => bank.data.noReceipt[id]?.not || []) || new Map();
export const costOf = row => ({ expenseId: String(row.expense.rawId ?? row.expense.id), bookId: row.expense.bookId || '', bankLine: row.id });

function monthForm() {
  const accounts = accountsHeld(bank.data.lines);
  if (!accounts.length) return null;
  if (!bank.month || !accounts.some(a => a.key === bank.month.account)) {
    const first = accounts[0];
    const months = monthsHeld(bank.data.lines, first.key);
    const thisMonth = localDay().slice(0, 7);
    const pick = months.find(m => m < thisMonth) || months[0] || thisMonth;
    const saved = bank.data.recon[`${first.key}|${pick}`];
    bank.month = { account: first.key, month: pick, card: saved ? !!saved.card : first.card, start: saved?.start ?? '', end: saved?.end ?? '', result: null };
  }
  return { accounts, months: monthsHeld(bank.data.lines, bank.month.account) };
}

const monthName = ym => {
  const t = new Date(`${ym}-15T12:00:00`);
  return Number.isNaN(t.getTime()) ? ym : t.toLocaleDateString('en-CA', { month: 'long', year: 'numeric' });
};

export function readMonthInputs() {
  if (!bank.month || !bank.host) return;
  const val = sel => bank.host.querySelector(sel)?.value;
  const acct = val('[data-bank-month-account]'); if (acct) bank.month.account = acct;
  const ym = val('[data-bank-month-month]'); if (ym) bank.month.month = ym;
  const kind = val('[data-bank-month-kind]'); if (kind) bank.month.card = kind === 'card';
  bank.month.start = val('[data-bank-month-start]') ?? bank.month.start;
  bank.month.end = val('[data-bank-month-end]') ?? bank.month.end;
}

function monthResult(r, currency = 'CAD') {
  if (!r) return '';
  if (r.problem) return `<p class="bank-month-result bank-month-result--warn" role="status">${esc(r.problem)}</p>`;
  const name = monthName(bank.month.month);
  if (r.adds) {
    const left = r.open ? `<span>${r.open} charge${r.open === 1 ? '' : 's'} in ${esc(name)} still need${r.open === 1 ? 's' : ''} an answer.</span> <button type="button" class="btn sm" data-bank-month-review="1">Answer ${r.open === 1 ? 'it' : 'them'}</button>` : `<span>Every charge in ${esc(name)} has an answer.</span>`;
    return `<div class="bank-month-result bank-month-result--${r.open ? 'warn' : 'ok'}" role="status"><strong><span class="chip-status ${r.open ? 'gold' : 'emerald'} sm">${r.open ? 'Adds up' : '✓ Checked'}</span> ${esc(name)} adds up to your statement.</strong> ${left}</div>`;
  }
  const off = money(Math.abs(r.difference), currency);
  const lines = [];
  for (const [i, cause] of r.causes.entries()) {
    const l = r.suspects[i];
    if (cause === 'extra' && l) lines.push(`The ${l.description || 'charge'} on ${shortDay(l.date)} (${money(Math.abs(l.amount), l.currency)}) may not be on this statement, or the app holds it twice.`);
    else if (cause === 'date' && l) lines.push(`The ${l.description || 'charge'} on ${shortDay(l.date)} (${money(Math.abs(l.amount), l.currency)}) is just outside ${name}. Your statement may count it in this month.`);
    else if (cause === 'missing') lines.push(`Your statement shows ${off} more going out than the app holds. A charge may be missing: press Get new charges, or add this month’s statement file.`);
    else lines.push(`The app holds ${off} more going out than your statement. Look for money in that is missing here, such as a refund or a deposit, or a charge in the wrong month.`);
  }
  return `<div class="bank-month-result bank-month-result--warn" role="status"><strong><span class="chip-status amber sm">Off by ${esc(off)}</span> ${esc(name)} does not add up yet.</strong>
    <span class="bank-meta">Statement: ${esc(money(r.expected, currency))} out · held here: ${esc(money(r.held, currency))} out, ${r.count} line${r.count === 1 ? '' : 's'}.</span>
    <ul class="bank-month-causes">${lines.map(t => `<li>${esc(t)}</li>`).join('')}</ul></div>`;
}

export function renderMonth() {
  const form = monthForm();
  if (!form) return '';
  const { accounts, months } = form;
  const checked = Object.entries(bank.data.recon).filter(([, v]) => v && v.adds).map(([k]) => k);
  const acctName = key => accounts.find(a => a.key === key)?.name || 'Account';
  const done = checked.slice(-6).reverse().map(k => { const [a, m] = [k.slice(0, k.lastIndexOf('|')), k.slice(k.lastIndexOf('|') + 1)]; return `${monthName(m)} · ${acctName(a)}`; });
  return `<details class="finder-failures bank-list bank-month" ${bank.monthOpen ? 'open' : ''}>
    <summary><span class="finder-failures-sum">Month check</span><span class="finder-failures-hint">${done.length ? `✓ ${esc(done[0])}${done.length > 1 ? ` and ${done.length - 1} more` : ''}` : 'Does each month add up to your statement?'}</span></summary>
    <div class="bank-month-body">
      <p class="finder-note">Type the opening and closing balance from your statement. The app checks the charges it holds add up to the same change, and points at what is off.</p>
      <div class="bank-month-form">
        <label class="bank-rule-field"><span>Account</span><select data-bank-month-account>${accounts.map(a => `<option value="${esc(a.key)}"${a.key === bank.month.account ? ' selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>
        <label class="bank-rule-field"><span>Month</span><select data-bank-month-month>${months.map(m => `<option value="${esc(m)}"${m === bank.month.month ? ' selected' : ''}>${esc(monthName(m))}</option>`).join('')}</select></label>
        <label class="bank-rule-field"><span>Kind</span><select data-bank-month-kind><option value="bank"${bank.month.card ? '' : ' selected'}>Bank account</option><option value="card"${bank.month.card ? ' selected' : ''}>Credit card</option></select></label>
        <label class="bank-rule-field"><span>${bank.month.card ? 'Owing at the start' : 'Opening balance'}</span><input type="text" inputmode="decimal" data-bank-month-start value="${esc(String(bank.month.start ?? ''))}" placeholder="0.00" autocomplete="off"></label>
        <label class="bank-rule-field"><span>${bank.month.card ? 'Owing at the end' : 'Closing balance'}</span><input type="text" inputmode="decimal" data-bank-month-end value="${esc(String(bank.month.end ?? ''))}" placeholder="0.00" autocomplete="off"></label>
        <button type="button" class="btn gold" data-bank-month-check>Check ${esc(monthName(bank.month.month).split(' ')[0])}</button>
      </div>
      ${monthResult(bank.month.result)}
      <p class="finder-note">Charges still pending at the bank are counted once they post.</p>
    </div>
  </details>`;
}
