// Sorting the lines: what each charge and deposit looks like, and which ones the filters leave on screen.
import { ASK_ABOVE_DEFAULT, guessCharge, planReview, publishingWordCategory, shopHistory } from '../lib/bank-brain.js';
import { accountOf, comboMatches, partMatches, refundPairs } from '../lib/bank-combine.js';
import { storeNames } from '../lib/bank-deposit-hints.js';
import { buildDepositMatchPool, detectProcessorPayout, isMoneyInLine, sortDeposits } from '../lib/bank-deposits.js';
import { appCostSource, bankCopies } from '../lib/bank-ledger.js';
import { hasReceipt } from '../lib/bank-month.js';
import { prettyShop } from '../lib/bank-names.js';
import { accountKindOf, latestLockedReconciliation } from '../lib/bank-reconcile.js';
import { findBankRule, sortCharges, transferPairMap } from '../lib/bank-sort.js';
import { assignPayouts } from '../lib/bank-stripe-payouts.js';
import { localDay } from '../lib/calendar-day.js';
import { memoText } from '../lib/memo-text.js';
import { ANSWER_WORD, bank, categories, enterpriseContext, lineById, memoTextOf, money, range } from './bank-check-state.js';

/** How each shop is usually filed: the ledger read once, each shop worked out once. */
function habitLookup() {
  const read = bank.deps.habitReader?.() || bank.deps.habitCategory;
  return memoText(description => { try { return read?.(description) || ''; } catch { return ''; } });
}

function buildBrain() {
  const copies = bankCopies(bank.data.lines, { answers: bank.data.answers, links: bank.data.links });
  bank.brainCache = { history: shopHistory({ lines: bank.data.lines, answers: bank.data.answers, links: bank.data.links, expenses: ledgerCosts(), skip: new Set(copies.keys()) }), habit: habitLookup() };
  return bank.brainCache;
}
export const brain = () => bank.brainCache || buildBrain();

export function guessFor(line, rule = null) {
  const allowed = categories().length ? categories() : null;
  const safe = fn => l => { try { return fn(l) || ''; } catch { return ''; } };
  return guessCharge(line, {
    history: brain().history,
    rule,
    allowed,
    sortingRule: safe(l => bank.deps.ruleCategory?.(l.description, l.bankText)),
    habit: l => brain().habit(l.description),
    words: safe(l => publishingWordCategory(l, allowed)),
    ai: bank.data.ai[line.id],
  });
}

export function categoryFor(line) {
  const g = line ? guessFor(line) : null;
  if (g?.as === 'business' && g.category) return g.category;
  try { return bank.deps.ruleCategory?.(line.description, line.bankText) || brain().habit(line.description); } catch { return ''; }
}

export function askAbove() {
  const n = Number(bank.data.prefs?.main?.askAbove);
  return Number.isFinite(n) && n >= 0 ? n : ASK_ABOVE_DEFAULT;
}

export function subscriptions() {
  try { return bank.deps.subscriptions?.() || []; } catch { return []; }
}

export function ledgerCosts() {
  let books = [];
  try { books = bank.deps.bookCosts?.() || []; } catch { books = []; }
  return [...(bank.deps?.expenses?.() || []), ...books];
}

export function sortInput() {
  buildBrain();
  return {
    lines: bank.data.lines,
    expenses: ledgerCosts(),
    links: bank.data.links,
    answers: bank.data.answers,
    who: bank.data.who,
    rules: bank.data.rules,
    subscriptions: subscriptions(),
    splits: bank.data.splits,
    category: categoryFor,
    guess: guessFor,
    combos: bank.data.combos,
    parts: bank.data.parts,
    refunds: bank.data.refunds,
  };
}

export function sorted() {
  return sortCharges({ ...sortInput(), ...range() });
}

function linesInPeriod() {
  const { from, to } = range();
  return (bank.data.lines || []).filter(l => l && (!from || l.date >= from) && (!to || l.date <= to));
}

/** `charges` is every charge sorted, whatever its date, when the caller already has it. */
export function computeDeposits(charges = sortCharges(sortInput())) {
  const ent = enterpriseContext();
  const pairs = transferPairMap(bank.data.lines);
  const copies = new Set(bankCopies(bank.data.lines, { answers: bank.data.answers, links: bank.data.links }).keys());
  /** @type {(list: any[], ok?: (x: any) => boolean) => Set<any>} */
  const idsOf = (list, ok = () => true) => new Set(list.filter(ok).map(x => x.line.id));
  const refunds = new Map();
  for (const r of refundPairs(bank.data.lines, idsOf(charges.done, x => x.as === 'business' || x.as === 'receipt'), bank.data.refunds)) refunds.set(r.refund.id, r.charge.id);
  for (const [chargeId, entry] of Object.entries(bank.data.refunds || {})) if (entry?.by) refunds.set(entry.by, chargeId);
  // A refund of a charge that has no answer yet, or that was personal, is offered and never settled by itself.
  const refundHints = new Map();
  const personal = idsOf(charges.aside, x => x.as === 'personal');
  for (const { refund, charge } of refundPairs(bank.data.lines, new Set([...idsOf([...charges.review, ...charges.confirm]), ...personal]), bank.data.refunds)) {
    refundHints.set(refund.id, { charge, name: prettyShop(charge.description) || charge.description || 'the shop', personal: personal.has(charge.id) });
  }
  const pool = depositPool();
  const incomeFiledIds = new Set((ent.businessIncome || []).filter(r => r && !r.voided && r.bankLine).map(r => r.bankLine));
  return sortDeposits(linesInPeriod(), {
    depositAnswers: bank.data.depositAnswers,
    depositLinks: bank.data.depositLinks,
    incomeFiledIds,
    copyIds: copies,
    transferInMap: pairs.inToOut,
    refundMap: refunds,
    refundHints,
    stores: storeNames(ent.states),
    rules: bank.data.rules,
    pool,
    payouts: assignPayouts(stripeDeposits(), bank.payouts),
  });
}

export function depositPool() {
  const { books, states } = enterpriseContext();
  return buildDepositMatchPool({ books, states, expenses: bank.deps?.expenses?.() || [], bookCosts: bank.deps?.bookCosts?.() || [] });
}

/** The charge a deposit was said to be the refund of, or ''. */
export const refundedBy = depositId => Object.keys(bank.data.refunds || {}).find(chargeId => bank.data.refunds[chargeId]?.by === depositId) || '';

/** A deposit moved back is no longer a refund, so the charge it cleared is a cost again. */
export function releaseRefund(depositId, at) {
  const chargeId = refundedBy(depositId);
  if (chargeId) bank.data.refunds[chargeId] = { no: depositId, at };
}

function lineMatchesFilters(line, meta = {}) {
  if (!line) return false;
  if (bank.selectedAccount && accountOf(line).name !== bank.selectedAccount) return false;
  const dir = isMoneyInLine(line) ? 'in' : 'out';
  if (bank.filters.dir && bank.filters.dir !== 'all' && bank.filters.dir !== dir) return false;

  const absAmt = Math.abs(Number(line.amount) || 0);
  if (bank.filters.minAmt !== '' && Number.isFinite(Number(bank.filters.minAmt)) && absAmt < Number(bank.filters.minAmt)) return false;
  if (bank.filters.maxAmt !== '' && Number.isFinite(Number(bank.filters.maxAmt)) && absAmt > Number(bank.filters.maxAmt)) return false;

  const q = String(bank.filters.search || '').trim().toLowerCase();
  if (q) {
    const hay = [
      prettyShop(line.description),
      line.description,
      line.bankText,
      accountOf(line).name,
      memoTextOf(line.id),
      meta.category,
      meta.bookTitle,
      absAmt.toFixed(2),
    ].filter(Boolean).join(' ').toLowerCase();
    if (!hay.includes(q)) return false;
  }

  const st = bank.filters.status || 'all';
  if (st !== 'all') {
    const isRec = meta.reconMap?.has(String(line.id));
    if (st === 'reconciled' && !isRec) return false;
    if (st === 'unreconciled' && isRec) return false;
    if (st === 'unreviewed' && !meta.unreviewed) return false;
    if (st === 'matched' && meta.unreviewed) return false;
    if (st === 'missing-receipt' && !meta.missingReceipt) return false;
  }

  return true;
}

function sortComparator(a, b) {
  const la = a.line || a;
  const lb = b.line || b;
  const mul = bank.sortState.dir === 'asc' ? 1 : -1;
  if (bank.sortState.col === 'amount') {
    const diff = (Math.abs(Number(la.amount) || 0) - Math.abs(Number(lb.amount) || 0)) * mul;
    if (diff !== 0) return diff;
  } else if (bank.sortState.col === 'payee') {
    const pa = (a.payee || prettyShop(la.description) || la.description || '').toLowerCase();
    const pb = (b.payee || prettyShop(lb.description) || lb.description || '').toLowerCase();
    const diff = pa.localeCompare(pb) * mul;
    if (diff !== 0) return diff;
  } else if (bank.sortState.col === 'account') {
    const aa = (a.account || accountOf(la).name || '').toLowerCase();
    const ab = (b.account || accountOf(lb).name || '').toLowerCase();
    const diff = aa.localeCompare(ab) * mul;
    if (diff !== 0) return diff;
  }
  const dc = String(la.date || '').localeCompare(String(lb.date || ''));
  return (dc !== 0 ? dc : String(la.id || '').localeCompare(String(lb.id || ''))) * (bank.sortState.col === 'date' ? mul : -1);
}

export function filterChargesResult(result, reconMap) {
  const filterList = (list, unreviewed, isDone = false) => list
    .filter(item => {
      const missingReceipt = isDone && item.as === 'business' && !hasReceipt(item.expense);
      return lineMatchesFilters(item.line, {
        reconMap,
        unreviewed,
        missingReceipt,
        category: item.category || item.expense?.cat || '',
      });
    })
    .slice()
    .sort(sortComparator);

  return {
    ...result,
    review: filterList(result.review, true, false),
    confirm: filterList(result.confirm, true, false),
    done: filterList(result.done, false, true),
    aside: filterList(result.aside, false, false),
  };
}

export function filterDepositsResult(depResult, reconMap) {
  const filterDepList = (list, unreviewed) => list
    .filter(row => lineMatchesFilters(row.line, { reconMap, unreviewed, category: row.ans || '' }))
    .slice()
    .sort(sortComparator);

  const ready = filterDepList(depResult.ready, true);
  const review = filterDepList(depResult.review, true);
  const matched = filterDepList(depResult.matched, false);
  const filedIncome = filterDepList(depResult.filedIncome, false);
  const transferIn = filterDepList(depResult.transferIn, false);
  const ownerContrib = filterDepList(depResult.ownerContrib, false);
  const skipped = filterDepList(depResult.skipped, false);
  return {
    ready, review, matched, filedIncome, transferIn, ownerContrib, skipped,
    all: [...ready, ...review, ...matched, ...filedIncome, ...transferIn, ...ownerContrib, ...skipped].sort(sortComparator),
  };
}

export function buildRegisterRows(outResult, depResult, reconMap) {
  const ent = enterpriseContext();
  const books = ent.books || {};
  const copies = bankCopies(bank.data.lines, { answers: bank.data.answers, links: bank.data.links });
  const byId = new Map();

  const addOut = (item, status, unreviewed) => {
    const l = item.line;
    const bookId = item.splitRows?.[0]?.bookId || item.expense?.bookId || bank.data.answers?.[l.id]?.bookId || '';
    const bookTitle = bookId && books[bookId]?.title ? books[bookId].title : '';
    const exp = item.expense;
    const hasRec = Boolean(exp && (exp.receipt || (Array.isArray(exp.receipts) && exp.receipts.length) || appCostSource(exp) || item.as === 'receipt'));
    byId.set(l.id, {
      line: l,
      direction: 'out',
      account: accountOf(l).name,
      payee: prettyShop(l.description) || l.description || 'Charge',
      rawBankText: l.bankText || l.description || '',
      memo: memoTextOf(l.id),
      status,
      category: item.category || item.suggest?.category || exp?.cat || '',
      bookTitle,
      receiptStatus: hasRec ? (appCostSource(exp) ? 'App label' : 'Matched') : '',
      reconciled: reconMap.has(String(l.id)),
      unreviewed,
      missingReceipt: !unreviewed && item.as === 'business' && !hasRec,
    });
  };

  for (const item of outResult.review) addOut(item, 'To review', true);
  for (const item of outResult.confirm) addOut(item, 'Confirm match', true);
  for (const item of outResult.done) addOut(item, item.as === 'receipt' ? 'Receipt match' : item.as === 'subscription' ? 'Subscription' : 'Filed business', false);
  for (const item of outResult.aside) addOut(item, ANSWER_WORD[item.as] || item.as || 'Set aside', false);

  for (const row of depResult.all) {
    const l = row.line;
    if (copies.has(l.id) || l.isCopy) continue;
    const unreviewed = !row.ans && !row.linked && !row.transferOutId && !row.refundChargeId;
    const status = row.isFiledIncome
      ? 'Other income'
      : row.ans === 'payout' ? 'Sales payout'
        : row.ans === 'consignment' ? 'Consignment'
          : row.ans === 'debt_repayment' ? 'Author debt'
            : row.ans === 'owner_contrib' ? 'Owner funds'
              : row.ans === 'transfer_in' || row.transferOutId ? 'Transfer in'
                : row.ans === 'skip' ? 'Ignored'
                  : (row.bestMatch || row.hint ? 'Suggested match' : 'Deposit to review');
    byId.set(l.id, {
      line: l,
      direction: 'in',
      account: row.account || accountOf(l).name,
      payee: row.payee || prettyShop(l.description) || l.description || 'Deposit',
      rawBankText: l.bankText || l.description || '',
      memo: memoTextOf(l.id),
      status,
      category: row.linkedLabel || row.bestMatch?.label || row.hint?.label || '',
      bookTitle: row.linked?.bookId && books[row.linked.bookId]?.title ? books[row.linked.bookId].title : '',
      receiptStatus: row.linked || row.isFiledIncome ? 'Matched' : '',
      reconciled: reconMap.has(String(l.id)),
      unreviewed,
      missingReceipt: false,
    });
  }

  return [...byId.values()]
    .filter(r => {
      if (bank.hidePersonal && r.direction === 'out' && r.status === 'Personal') return false;
      if (bank.hidePersonal && r.direction === 'in' && r.status === 'Ignored') return false;
      return lineMatchesFilters(r.line, {
        reconMap,
        unreviewed: r.unreviewed,
        missingReceipt: r.missingReceipt,
        category: r.category,
        bookTitle: r.bookTitle,
      });
    })
    .sort(sortComparator);
}

export function visibleRowIdsForCurrentTab(filteredOut, filteredDep, registerRows) {
  if (bank.pile === 'review') return [...filteredOut.review, ...filteredOut.confirm].map(x => x.line.id);
  if (bank.pile === 'done') return filteredOut.done.map(x => x.line.id);
  if (bank.pile === 'aside') return filteredOut.aside.map(x => x.line.id);
  if (bank.pile === 'deposits') return filteredDep.all.map(x => x.line.id);
  if (bank.pile === 'register') return registerRows.map(x => x.line.id);
  return [];
}

export function ensureReconDraft(accountSummaries) {
  const defaultAccount = (bank.selectedAccount && accountSummaries.some(a => a.account === bank.selectedAccount))
    ? bank.selectedAccount
    : (bank.reconDraft?.account && accountSummaries.some(a => a.account === bank.reconDraft.account))
      ? bank.reconDraft.account
      : (accountSummaries[0]?.account || '');

  if (!bank.reconDraft || (bank.selectedAccount && bank.selectedAccount !== bank.reconDraft.account && bank.reconDraft._autoSwitched !== bank.selectedAccount)) {
    const acc = defaultAccount;
    const openRec = Object.values(bank.data.reconciliations || {}).find(r => r && r.status === 'open' && r.account === acc);
    const lastLocked = latestLockedReconciliation(bank.data.reconciliations, acc);
    const accLines = (bank.data.lines || []).filter(l => l && !l.isCopy && accountOf(l).name === acc);
    const latestDate = accLines.reduce((m, l) => (String(l.date || '') > m ? String(l.date).slice(0, 10) : m), '') || localDay();

    if (openRec) {
      bank.reconDraft = {
        ...openRec,
        clearedIds: Array.isArray(openRec.clearedIds) ? openRec.clearedIds.slice() : [],
        _autoSwitched: bank.selectedAccount || '',
      };
    } else {
      const opening = lastLocked
        ? Number(lastLocked.endingBalance || 0)
        : Number(bank.data.accountMeta?.[acc]?.openingBalance || 0);
      bank.reconDraft = {
        id: '',
        account: acc,
        accountKind: accountKindOf(acc, bank.data.accountMeta),
        statementDate: latestDate,
        openingBalance: opening,
        endingBalance: opening,
        clearedIds: [],
        _autoSwitched: bank.selectedAccount || '',
      };
    }
  }
  return bank.reconDraft;
}

export function totalOf(lines) {
  const sums = {};
  for (const line of lines) sums[line.currency || 'CAD'] = (sums[line.currency || 'CAD'] || 0) + Math.round(line.amount * 100);
  return Object.entries(sums).map(([currency, sum]) => money(sum / 100, currency)).join(' + ');
}

export function extraMatches(result, rest) {
  const pool = result.unmatched.filter(e => !e.recurringId);
  const lines = rest.map(item => item.line);
  const combos = comboMatches(lines.filter(l => !bank.data.combos[l.id]?.no), pool);
  const usedIds = new Set(combos.flatMap(c => c.expenses.map(e => String(e.id))));
  const usedLines = new Set(combos.map(c => c.line.id));
  const parts = partMatches(lines.filter(l => !usedLines.has(l.id)), pool.filter(e => !usedIds.has(String(e.id))))
    .filter(p => !p.lines.some(l => String(bank.data.parts[l.id]?.no || '') === String(p.expense.id)));
  for (const p of parts) p.lines.forEach(l => usedLines.add(l.id));
  const claimable = new Set(result.done.filter(item => item.as === 'business' || item.as === 'receipt').map(item => item.line.id));
  const refunds = refundPairs(bank.data.lines, claimable, bank.data.refunds);
  return { combos, parts, refunds, usedLines };
}

export const findRuleFor = line => findBankRule(bank.data.rules, line);

export function billFor(id) {
  return sorted().review.find(item => item.line.id === id)?.bill || null;
}

export function readyItems() {
  const result = sorted();
  const rest = result.review.filter(item => !item.bill);
  const extra = extraMatches(result, rest);
  return planReview(rest.filter(item => !extra.usedLines.has(item.line.id)), { history: brain().history, askAbove: askAbove() }).ready;
}
export const stripeDeposits = () => bank.data.lines.filter(l => isMoneyInLine(l) && detectProcessorPayout(l)?.processor === 'stripe');

export function pileOf(result, id) {
  const has = list => list.some(item => item.line?.id === id);
  if (has(result.review) || has(result.confirm)) return 'review';
  if (has(result.done)) return 'done';
  if (has(result.aside)) return 'aside';
  return isMoneyInLine(lineById(id)) ? 'deposits' : '';
}
