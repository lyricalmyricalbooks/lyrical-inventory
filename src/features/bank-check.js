// Bank check: QuickBooks-grade enterprise transaction feed, money-in/deposits
// matching, statement-cycle reconciliation with period lock, multi-condition
// priority rules, multi-category/book splits, manual Find Match, and audit trail.
// 100% client-side — uses Firebase chunked storage (lib/bank-store.js) and
// localStorage offline cache with zero Google Sheet script changes.

import { localDay, localDayPlus } from '../lib/calendar-day.js';
import { prettyShop, sameShopText } from '../lib/bank-names.js';
import { escapeHtml as esc } from '../lib/html.js';
import { moreIconHtml } from '../lib/more-icons.js';
import { letterHtml } from '../lib/letter-tile.js';
import { ringHtml } from './bento.js';
import { parseStatement, mergeLines, bankSourceName, shopWords, accountLabel, BANK_LOCAL_KEY } from '../lib/bank-match.js';
import { forgetGone, bankCopies, bankRowDoubles, appCostSource, artistPayoutsForBank, manualMatchCandidates } from '../lib/bank-ledger.js';
import { loadBankCloud, onBankDataWritten, persistBankData } from '../lib/bank-store.js';
import {
  sortCharges,
  chargesToFile,
  findBankRule,
  addBankRule,
  changeBankRule,
  cleanBankRules,
  answerOf,
  recipientLabel,
  etransferRecipient,
  isEtransferOut,
  cleanBankData,
  mergeBankData,
  groupReview,
  reviewGroupMeta,
  sortReviewGroups,
  receiptsForFiled,
  transferPairMap,
  splitChargeEntries,
  HAND_ANSWERS,
} from '../lib/bank-sort.js';
import {
  previewBankRule,
  addAdvancedBankRule,
  moveBankRule,
  setBankRuleEnabled,
  orderedBankRules,
} from '../lib/bank-rules.js';
import {
  buildDepositMatchPool,
  sortDeposits,
  depositsToFileIncome,
  isMoneyInLine,
  DEPOSIT_ANSWERS,
  OTHER_INCOME_CATEGORIES,
  matchedIds,
  detectProcessorPayout,
} from '../lib/bank-deposits.js';
import { memoText } from '../lib/memo-text.js';
import { storeNames } from '../lib/bank-deposit-hints.js';
import {
  reconciledLineMap,
  latestLockedReconciliation,
  summarizeAccounts,
  reconcilableLines,
  autoSelectStatementLines,
  computeReconciliation,
  diagnoseReconDifference,
  lockReconciliation,
  reopenReconciliation,
  appendAuditEntry,
  accountKindOf,
} from '../lib/bank-reconcile.js';
import {
  buildRegisterCsv,
  buildReconciliationCsv,
  buildReconciliationPrintHtml,
} from '../lib/bank-export.js';
import {
  bankWords,
  renderAccountCards,
  renderAccountChips,
  renderEnterpriseToolbar,
  renderBulkBar,
  renderDepositsView,
  renderRegisterView,
  renderReconcileView,
  renderEnterpriseRulesView,
  renderInspectorDrawer,
  renderAuditDrawer,
} from '../lib/bank-enterprise-view.js';
import { downloadBlob } from '../lib/download.js';
import { toCents, fromCents } from '../lib/cents.js';
import { plaidCall, syncBank, openPlaidLink } from '../lib/bank-link-client.js';
import { banksNeedingYou, bankNeedText, bankWantsLogin, bankHealthAlert } from '../lib/bank-health.js';
import { dismissAppAlert, pushAppAlert } from '../lib/app-alert.js';
import { repeatSeries, subscriptionFromSeries, cadenceWord, periodName } from '../lib/bank-recurring.js';
import { spotlight, findByData, trailHtml } from './money-links.js';
import { shopHistory, guessCharge, planReview, splitPersonalFirst, publishingWordCategory, shopKey, bankAiPrompt, bankAiSchema, readBankAi, aiExamples, AI_BATCH, ASK_ABOVE_DEFAULT, RECEIPT_WAIT_DAYS } from '../lib/bank-brain.js';
import { comboMatches, partMatches, refundPairs, accountsHeld, monthsHeld, monthCheck, accountOf } from '../lib/bank-combine.js';
import { bankDay } from '../lib/bank-day.js';
import { autoMode } from '../lib/auto-done.js';
import { doneForYou, judgeAll, trialResult, whatWasDone } from '../lib/bank-auto.js';
import { OPEN_DEPOSITS_KEY, firstStep, firstTaxMonth, hasReceipt, missingReceipts, monthBounds, monthOfLine, monthTitle, monthToOpen, monthWords, monthsOfLines, planMonth, stepCount } from '../lib/bank-month.js';
import { checkBalance, linesToCheck, monthClosed, monthGlance, monthLocks, monthNeeds } from '../lib/month-close.js';
import { calm, monthActions, monthSteps, renderAutoRules, renderChoice, renderGlance, renderReceipts, renderStatements, renderStripeAsk, renderSure, renderTellPreview, renderYes, yesLabel, yesWords } from '../lib/bank-month-view.js';
import { askStripe, assignPayouts } from '../lib/bank-stripe-payouts.js';
import '../styles/pages/bank-check.css';
import { cloud } from '../data/cloud.js';
import { readJson, writeJson } from '../data/device.js';

const LOCAL_KEY = BANK_LOCAL_KEY;
const APP_NAMES = { shippo: 'Shippo label', chitchats: 'Chit Chats label', canadapost: 'Canada Post label' };
const MAX_LINES = 3000;
const PERIODS = [['30', '30 days'], ['90', '3 months'], ['year', 'This year'], ['all', 'Everything']];
const PILES = [
  ['review', 'To review'],
  ['done', 'Done'],
  ['aside', 'Set aside'],
  ['deposits', 'Money in'],
  ['register', 'Register'],
  ['reconcile', 'Reconcile'],
  ['rules', 'Rules'],
];
// The four piles are the big tiles; the rest are tools beside the dates.
const PILE_ICON = { review: 'todo', done: 'check', aside: 'inbox', deposits: 'download' };

let deps = null, host = null;
let data = {
  lines: [], links: {}, linkTimes: {}, answers: {}, who: {}, rules: [], cursors: {},
  gone: {}, ai: {}, combos: {}, parts: {}, refunds: {}, recon: {}, prefs: {},
  splits: {}, memos: {}, depositAnswers: {}, depositLinks: {}, depositCats: {}, shopPaid: {}, noReceipt: {},
  reconciliations: {}, accountMeta: {}, auditLog: [], auto: {},
};

const READY_PREVIEW_COUNT = 5;

// The page opens on one month; the piles below are under its More menu.
let shownMonth = '';
let step = '';
let everyDate = false;
const unticked = new Set();
let payouts = [];
let stripeProblem = '';
let pile = 'month'; // 'month' | 'review' | 'done' | 'aside' | 'deposits' | 'register' | 'reconcile' | 'rules'
let splitOpen = '';
let offer = null;
let madeSub = '';
let filtersOpen = false;
let groupShops = true;
let hidePersonal = false;
let readyExpanded = false;
let openMenuId = '';
let activeLineId = '';
let undoEntry = null;
let inBatchAnswer = false;
const cannotKeep = new Set();
let loadedFor = '';
let plaid = null;
let period = '90';
let busy = '';
let message = '';
let aiBusy = false;
let aiTried = false;
let aiNote = '';
const pendingCat = new Map();
let catFor = '';
let monthOpen = false;
let month = null;

// Enterprise workspace state
let selectedAccount = '';
let openingEditFor = '';
let filters = { search: '', dir: 'all', status: 'all', minAmt: '', maxAmt: '' };
let sortState = { col: 'date', dir: 'desc' };
let selectedIds = new Set();
let showAudit = false;

// Inspector Drawer state
let inspectLineId = '';
let inspectTab = 'details'; // 'details' | 'split' | 'match'
let splitDraft = [];
let matchQuery = '';
let selectedMatchIds = new Set();

// Enterprise Rule Builder draft
let ruleDraft = {
  id: '',
  name: '',
  direction: 'out',
  logic: 'all',
  conditions: [{ field: 'description', op: 'contains', value: '' }],
  as: 'business',
  cat: '',
  bookId: '',
  payee: '',
  memo: '',
  auto: true,
  splitTemplate: [],
};
let rulePreview = null;

// Active Statement Reconciliation state
let reconDraft = null;
let reconFilters = { mode: 'all', search: '' };

function freshRuleDraft() {
  return {
    id: '',
    name: '',
    direction: 'out',
    logic: 'all',
    conditions: [{ field: 'description', op: 'contains', value: '' }],
    as: 'business',
    cat: '',
    bookId: '',
    payee: '',
    memo: '',
    auto: true,
    splitTemplate: [],
  };
}

const money = (amount, currency) => {
  try { return new Intl.NumberFormat('en-CA', { style: 'currency', currency: currency || 'CAD' }).format(amount); } catch { return `${currency || ''} ${Number(amount).toFixed(2)}`; }
};
const shortDay = iso => bankDay(iso);
const uidOf = () => deps?.user()?.uid || '';

function readLocal(uid) {
  return readJson(`${LOCAL_KEY}:${uid}`, null);
}
function writeLocal(uid) {
  writeJson(`${LOCAL_KEY}:${uid}`, data);
}
let savingSelf = false;
function onExternalBankData(uid, next) {
  if (!deps || savingSelf || uid !== uidOf()) return;
  data = cleanBankData(mergeBankData(cleanBankData(next, { maxLines: MAX_LINES }), data), { maxLines: MAX_LINES });
  judged = null;
  if (host && !filing) render();
}

function audit(action, summary, extra = {}) {
  data.auditLog = appendAuditEntry(data.auditLog, { action, summary, ...extra });
}

function enterpriseContext() {
  try {
    return deps?.bankEnterpriseData?.() || { books: {}, states: {}, baseCurrency: 'CAD', businessIncome: [], taxCategories: [] };
  } catch {
    return { books: {}, states: {}, baseCurrency: 'CAD', businessIncome: [], taxCategories: [] };
  }
}

function baseCurrency() {
  return enterpriseContext().baseCurrency || 'CAD';
}

function memoTextOf(lineId) {
  const m = data.memos?.[lineId];
  return typeof m === 'string' ? m : (m?.value || '');
}

function setMemoValue(lineId, text) {
  const trimmed = String(text || '').trim();
  data.memos[lineId] = { value: trimmed, at: Date.now() };
}

function checkPeriodLock(id) {
  const locked = reconciledLineMap(data.reconciliations).get(String(id));
  if (!locked) return null;
  message = `Locked by reconciliation (${locked.account} · ${shortDay(locked.statementDate)}). Reopen that period in Reconcile before making changes.`;
  offer = null;
  render();
  return locked;
}

async function load() {
  judged = null;
  const uid = uidOf();
  if (loadedFor === uid) {
    const local = readLocal(uid);
    if (local) data = cleanBankData(mergeBankData(cleanBankData(local, { maxLines: MAX_LINES }), data), { maxLines: MAX_LINES });
    return;
  }
  loadedFor = uid;
  data = cleanBankData(readLocal(uid), { maxLines: MAX_LINES });
  try {
    const saved = typeof cloud.loadSettings === 'function' ? await loadBankCloud(key => cloud.loadSettings(key)) : null;
    if (saved && uidOf() === uid) {
      data = cleanBankData(mergeBankData(cleanBankData(saved, { maxLines: MAX_LINES }), data), { maxLines: MAX_LINES });
      writeLocal(uid);
    }
  } catch { /* offline: the device copy is used */ }
}

async function save({ replace = false, dropCursor = '' } = {}) {
  judged = null;
  const uid = uidOf();
  data = cleanBankData(data, { maxLines: MAX_LINES });
  savingSelf = true;
  try {
    const res = await persistBankData({
      uid,
      localKey: LOCAL_KEY,
      data,
      loadSetting: typeof cloud.loadSettings === 'function' ? key => cloud.loadSettings(key) : null,
      saveSetting: typeof cloud.saveSettings === 'function' ? (key, value) => cloud.saveSettings(key, value) : null,
      replace,
      dropCursor,
      maxLines: MAX_LINES,
    });
    if (uidOf() === uid) data = cleanBankData(res.data, { maxLines: MAX_LINES });
    if (!res.ok) {
      message = 'Saved on this device, but cloud sync failed — your changes will retry on the next save.';
    }
    return res.ok;
  } finally {
    savingSelf = false;
  }
}

function range() {
  if (everyDate) return {};
  if (pile === 'month') return shownMonth ? monthBounds(shownMonth) : {};
  const today = new Date();
  if (period === 'all') return {};
  if (period === 'year') return { from: `${today.getFullYear()}-01-01` };
  return { from: localDayPlus(-Number(period), today) };
}

async function idToken() { return deps.user()?.getIdToken?.(); }

async function loadPlaid() {
  const endpoint = deps.service?.();
  if (!endpoint) { plaid = null; return; }
  try { plaid = await plaidCall({ endpoint, idToken: await idToken(), op: 'status' }); } catch { plaid = null; return; }
  if (plaid?.configured) {
    const card = bankHealthAlert(banksNeedingYou(plaid.items));
    if (card) pushAppAlert(card); else dismissAppAlert('bank-health');
  }
}

function markNeedsLogin(itemId) {
  if (!plaid?.items) return;
  plaid = { ...plaid, items: plaid.items.map(item => (item.itemId === itemId ? { ...item, needsLogin: true } : item)) };
}

function healedText(n) {
  return `${n} bank charge${n === 1 ? ' was' : 's were'} in your expense ledger twice. The extra ${n === 1 ? 'copy is' : 'copies are'} taken out, so each cost is counted once.`;
}

function labelsText(n) {
  return `${n} card charge${n === 1 ? '' : 's'} for shipping labels ${n === 1 ? 'is' : 'are'} now matched to the label${n === 1 ? '' : 's'} the app already recorded, so the postage is counted once (the card's foreign-transaction fee explains the few cents' difference).`;
}

async function mountBankCheck(element, dependencies) {
  deps = dependencies;
  onBankDataWritten(onExternalBankData);
  if (!deps.publisher?.()) { element.innerHTML = '<p class="finder-note">Only the publisher can check the bank.</p>'; return; }
  if (host !== element) {
    host = element;
    host.addEventListener('click', onClick);
    host.addEventListener('change', onChange);
    host.addEventListener('input', onInput);
    host.addEventListener('keydown', onKeydown);
  }
  await load();
  payouts = readPayouts();
  render();
  const explained = explainPayouts();
  syncLedger().then(done => {
    const parts = [];
    if (done?.healed) parts.push(healedText(done.healed));
    if (done?.labels) parts.push(labelsText(done.labels));
    if (done?.swapped) parts.push(`${done.swapped} receipt${done.swapped === 1 ? '' : 's'} you filed replaced the bank’s row in your expense ledger, so each cost is counted once.`);
    if (!parts.length) return;
    message = parts.join(' ');
    render();
  }).catch(error => console.warn('[bank-check] ledger filing', error)).then(() => explained).then(keepUp).catch(error => console.warn('[bank-check] by itself', error));
  loadPlaid().then(render);
  deps.restoreFoundReceipts?.().then(render, () => {});
  noteOpenDeposits();
  askAiForLeftovers();
}

const ANSWER_WORD = { business: 'Business', personal: 'Personal', transfer: 'Transfer', cash: 'Business cash', author: 'Author payment', split: 'Part business', subscription: 'Monthly bill', none: 'Not needed', refunded: 'Refunded' };
const LEVEL_WORD = { sure: 'Sure', likely: 'Likely', guess: 'A guess' };
const LEVEL_TONE = { sure: 'emerald', likely: 'gold', guess: 'amber' };

const categories = () => (Array.isArray(deps?.categories) ? deps.categories : (enterpriseContext().taxCategories || []));

/** How each shop is usually filed: the ledger read once, each shop worked out once. */
function habitLookup() {
  const read = deps.habitReader?.() || deps.habitCategory;
  return memoText(description => { try { return read?.(description) || ''; } catch { return ''; } });
}

let brainCache = null;
function buildBrain() {
  const copies = bankCopies(data.lines, { answers: data.answers, links: data.links });
  brainCache = { history: shopHistory({ lines: data.lines, answers: data.answers, links: data.links, expenses: ledgerCosts(), skip: new Set(copies.keys()) }), habit: habitLookup() };
  return brainCache;
}
const brain = () => brainCache || buildBrain();

function guessFor(line, rule = null) {
  const allowed = categories().length ? categories() : null;
  const safe = fn => l => { try { return fn(l) || ''; } catch { return ''; } };
  return guessCharge(line, {
    history: brain().history,
    rule,
    allowed,
    sortingRule: safe(l => deps.ruleCategory?.(l.description, l.bankText)),
    habit: l => brain().habit(l.description),
    words: safe(l => publishingWordCategory(l, allowed)),
    ai: data.ai[line.id],
  });
}

function categoryFor(line) {
  const g = line ? guessFor(line) : null;
  if (g?.as === 'business' && g.category) return g.category;
  try { return deps.ruleCategory?.(line.description, line.bankText) || brain().habit(line.description); } catch { return ''; }
}

function askAbove() {
  const n = Number(data.prefs?.main?.askAbove);
  return Number.isFinite(n) && n >= 0 ? n : ASK_ABOVE_DEFAULT;
}

function subscriptions() {
  try { return deps.subscriptions?.() || []; } catch { return []; }
}

function ledgerCosts() {
  let books = [];
  try { books = deps.bookCosts?.() || []; } catch { books = []; }
  return [...(deps?.expenses?.() || []), ...books];
}

function sortInput() {
  buildBrain();
  return {
    lines: data.lines,
    expenses: ledgerCosts(),
    links: data.links,
    answers: data.answers,
    who: data.who,
    rules: data.rules,
    subscriptions: subscriptions(),
    splits: data.splits,
    category: categoryFor,
    guess: guessFor,
    combos: data.combos,
    parts: data.parts,
    refunds: data.refunds,
  };
}

function sorted() {
  return sortCharges({ ...sortInput(), ...range() });
}

function linesInPeriod() {
  const { from, to } = range();
  return (data.lines || []).filter(l => l && (!from || l.date >= from) && (!to || l.date <= to));
}

/** `charges` is every charge sorted, whatever its date, when the caller already has it. */
function computeDeposits(charges = sortCharges(sortInput())) {
  const ent = enterpriseContext();
  const pairs = transferPairMap(data.lines);
  const copies = new Set(bankCopies(data.lines, { answers: data.answers, links: data.links }).keys());
  /** @type {(list: any[], ok?: (x: any) => boolean) => Set<any>} */
  const idsOf = (list, ok = () => true) => new Set(list.filter(ok).map(x => x.line.id));
  const refunds = new Map();
  for (const r of refundPairs(data.lines, idsOf(charges.done, x => x.as === 'business' || x.as === 'receipt'), data.refunds)) refunds.set(r.refund.id, r.charge.id);
  for (const [chargeId, entry] of Object.entries(data.refunds || {})) if (entry?.by) refunds.set(entry.by, chargeId);
  // A refund of a charge that has no answer yet, or that was personal, is offered and never settled by itself.
  const refundHints = new Map();
  const personal = idsOf(charges.aside, x => x.as === 'personal');
  for (const { refund, charge } of refundPairs(data.lines, new Set([...idsOf([...charges.review, ...charges.confirm]), ...personal]), data.refunds)) {
    refundHints.set(refund.id, { charge, name: prettyShop(charge.description) || charge.description || 'the shop', personal: personal.has(charge.id) });
  }
  const pool = depositPool();
  const incomeFiledIds = new Set((ent.businessIncome || []).filter(r => r && !r.voided && r.bankLine).map(r => r.bankLine));
  return sortDeposits(linesInPeriod(), {
    depositAnswers: data.depositAnswers,
    depositLinks: data.depositLinks,
    incomeFiledIds,
    copyIds: copies,
    transferInMap: pairs.inToOut,
    refundMap: refunds,
    refundHints,
    stores: storeNames(ent.states),
    rules: data.rules,
    pool,
    payouts: assignPayouts(stripeDeposits(), payouts),
  });
}

function depositPool() {
  const { books, states } = enterpriseContext();
  return buildDepositMatchPool({ books, states, expenses: deps?.expenses?.() || [], bookCosts: deps?.bookCosts?.() || [] });
}

/** The charge a deposit was said to be the refund of, or ''. */
const refundedBy = depositId => Object.keys(data.refunds || {}).find(chargeId => data.refunds[chargeId]?.by === depositId) || '';

/** A deposit moved back is no longer a refund, so the charge it cleared is a cost again. */
function releaseRefund(depositId, at) {
  const chargeId = refundedBy(depositId);
  if (chargeId) data.refunds[chargeId] = { no: depositId, at };
}

function lineMatchesFilters(line, meta = {}) {
  if (!line) return false;
  if (selectedAccount && accountOf(line).name !== selectedAccount) return false;
  const dir = isMoneyInLine(line) ? 'in' : 'out';
  if (filters.dir && filters.dir !== 'all' && filters.dir !== dir) return false;

  const absAmt = Math.abs(Number(line.amount) || 0);
  if (filters.minAmt !== '' && Number.isFinite(Number(filters.minAmt)) && absAmt < Number(filters.minAmt)) return false;
  if (filters.maxAmt !== '' && Number.isFinite(Number(filters.maxAmt)) && absAmt > Number(filters.maxAmt)) return false;

  const q = String(filters.search || '').trim().toLowerCase();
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

  const st = filters.status || 'all';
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
  const mul = sortState.dir === 'asc' ? 1 : -1;
  if (sortState.col === 'amount') {
    const diff = (Math.abs(Number(la.amount) || 0) - Math.abs(Number(lb.amount) || 0)) * mul;
    if (diff !== 0) return diff;
  } else if (sortState.col === 'payee') {
    const pa = (a.payee || prettyShop(la.description) || la.description || '').toLowerCase();
    const pb = (b.payee || prettyShop(lb.description) || lb.description || '').toLowerCase();
    const diff = pa.localeCompare(pb) * mul;
    if (diff !== 0) return diff;
  } else if (sortState.col === 'account') {
    const aa = (a.account || accountOf(la).name || '').toLowerCase();
    const ab = (b.account || accountOf(lb).name || '').toLowerCase();
    const diff = aa.localeCompare(ab) * mul;
    if (diff !== 0) return diff;
  }
  const dc = String(la.date || '').localeCompare(String(lb.date || ''));
  return (dc !== 0 ? dc : String(la.id || '').localeCompare(String(lb.id || ''))) * (sortState.col === 'date' ? mul : -1);
}

function filterChargesResult(result, reconMap) {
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

function filterDepositsResult(depResult, reconMap) {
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

function buildRegisterRows(outResult, depResult, reconMap) {
  const ent = enterpriseContext();
  const books = ent.books || {};
  const copies = bankCopies(data.lines, { answers: data.answers, links: data.links });
  const byId = new Map();

  const addOut = (item, status, unreviewed) => {
    const l = item.line;
    const bookId = item.splitRows?.[0]?.bookId || item.expense?.bookId || data.answers?.[l.id]?.bookId || '';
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
      if (hidePersonal && r.direction === 'out' && r.status === 'Personal') return false;
      if (hidePersonal && r.direction === 'in' && r.status === 'Ignored') return false;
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

function visibleRowIdsForCurrentTab(filteredOut, filteredDep, registerRows) {
  if (pile === 'review') return [...filteredOut.review, ...filteredOut.confirm].map(x => x.line.id);
  if (pile === 'done') return filteredOut.done.map(x => x.line.id);
  if (pile === 'aside') return filteredOut.aside.map(x => x.line.id);
  if (pile === 'deposits') return filteredDep.all.map(x => x.line.id);
  if (pile === 'register') return registerRows.map(x => x.line.id);
  return [];
}

function ensureReconDraft(accountSummaries) {
  const defaultAccount = (selectedAccount && accountSummaries.some(a => a.account === selectedAccount))
    ? selectedAccount
    : (reconDraft?.account && accountSummaries.some(a => a.account === reconDraft.account))
      ? reconDraft.account
      : (accountSummaries[0]?.account || '');

  if (!reconDraft || (selectedAccount && selectedAccount !== reconDraft.account && reconDraft._autoSwitched !== selectedAccount)) {
    const acc = defaultAccount;
    const openRec = Object.values(data.reconciliations || {}).find(r => r && r.status === 'open' && r.account === acc);
    const lastLocked = latestLockedReconciliation(data.reconciliations, acc);
    const accLines = (data.lines || []).filter(l => l && !l.isCopy && accountOf(l).name === acc);
    const latestDate = accLines.reduce((m, l) => (String(l.date || '') > m ? String(l.date).slice(0, 10) : m), '') || localDay();

    if (openRec) {
      reconDraft = {
        ...openRec,
        clearedIds: Array.isArray(openRec.clearedIds) ? openRec.clearedIds.slice() : [],
        _autoSwitched: selectedAccount || '',
      };
    } else {
      const opening = lastLocked
        ? Number(lastLocked.endingBalance || 0)
        : Number(data.accountMeta?.[acc]?.openingBalance || 0);
      reconDraft = {
        id: '',
        account: acc,
        accountKind: accountKindOf(acc, data.accountMeta),
        statementDate: latestDate,
        openingBalance: opening,
        endingBalance: opening,
        clearedIds: [],
        _autoSwitched: selectedAccount || '',
      };
    }
  }
  return reconDraft;
}

function totalOf(lines) {
  const sums = {};
  for (const line of lines) sums[line.currency || 'CAD'] = (sums[line.currency || 'CAD'] || 0) + Math.round(line.amount * 100);
  return Object.entries(sums).map(([currency, sum]) => money(sum / 100, currency)).join(' + ');
}

function render() {
  if (!host) return;
  const activeEl = document.activeElement;
  const restoreAttr = activeEl?.dataset?.bankSearch !== undefined ? '[data-bank-search]'
    : activeEl?.dataset?.bankReconSearch !== undefined ? '[data-bank-recon-search]'
      : activeEl?.dataset?.bankMatchQuery !== undefined ? '[data-bank-match-query]'
        : '';
  const selStart = restoreAttr ? activeEl.selectionStart : null;

  const banks = plaid?.items || [];
  if (!data.lines.length) {
    host.innerHTML = `<div class="bank-check">
      <section class="bank-hello">
        <span class="bank-hello-pic" aria-hidden="true"><i>${moreIconHtml('payments')}</i><i>${moreIconHtml('receipt-doc')}</i><i>${moreIconHtml('tax')}</i></span>
        <h3 class="bank-hello-title">Sort your bank charges and deposits</h3>
        <p>Business costs go into your books, and receipts match themselves.</p>
      </section>
      ${renderMessage()}
      ${renderSources(banks)}
    </div>`;
    return;
  }

  if (pile === 'month') openMonth();
  const outRaw = sorted();
  const depRaw = computeDeposits();
  const reconMap = reconciledLineMap(data.reconciliations);
  const copiesSet = new Set(bankCopies(data.lines, { answers: data.answers, links: data.links }).keys());

  const unreviewedOutIds = new Set([...outRaw.review, ...outRaw.confirm].map(x => x.line.id));
  const unreviewedInIds = new Set([...depRaw.ready, ...depRaw.review].map(x => x.line.id));
  const accounts = summarizeAccounts(data.lines, data.reconciliations, data.accountMeta, {
    unreviewedOutIds,
    unreviewedInIds,
    copyIds: copiesSet,
  });

  const filteredOut = filterChargesResult(outRaw, reconMap);
  const filteredDep = filterDepositsResult(depRaw, reconMap);
  const registerRows = buildRegisterRows(outRaw, depRaw, reconMap);

  const counts = {
    review: filteredOut.review.length + filteredOut.confirm.length,
    done: filteredOut.done.length,
    aside: filteredOut.aside.length,
    deposits: filteredDep.ready.length + filteredDep.review.length,
    register: registerRows.length,
    reconcile: Object.values(data.reconciliations || {}).filter(r => r && r.status === 'locked').length,
    rules: orderedBankRules(data.rules).length,
  };

  const totalOut = outRaw.review.length + outRaw.confirm.length + outRaw.done.length + outRaw.aside.length;
  const sortedOutCount = outRaw.done.length + outRaw.aside.length;
  const wanting = plaid?.configured ? banksNeedingYou(banks) : [];
  const pct = totalOut ? Math.round((sortedOutCount / totalOut) * 100) : 100;
  const waitingCount = outRaw.review.length + outRaw.confirm.length;
  const waitingIn = unreviewedInIds.size;
  const cur = baseCurrency();

  const activeSelTotalCents = [...selectedIds].reduce((s, id) => {
    const l = lineById(id);
    return s + (l ? Math.abs(toCents(l.amount)) : 0);
  }, 0);

  const { workspaceHtml, view } = workspaceHtmlFor({ outRaw, depRaw, reconMap, copiesSet, accounts, filteredOut, filteredDep, registerRows, cur });

  const inspectLine = inspectLineId ? lineById(inspectLineId) : null;
  const drawerHtml = drawerHtmlFor(reconMap, cur, inspectLine);

  const words = view ? monthWords(view) : null;
  const top = view ? `<section class="bank-head bm-top${words.clear ? ' is-clear' : ''}${view.closed ? ' is-closed' : ''}" aria-label="${esc(monthTitle(shownMonth))}">
        <div class="bm-ring">${ringHtml(view.total ? view.answered / view.total * 100 : 100, `${view.answered} of ${view.total} lines have an answer`)}<b aria-hidden="true">${view.answered} of ${view.total}</b></div>
        <div class="bank-tally"><p class="bank-tally-title">${esc(words.title)}</p><p class="bank-tally-sub">${esc(words.sub)}</p></div>
        <div class="bank-head-actions">${monthActions({ months: monthsOfLines(data.lines), month: shownMonth, name: monthTitle, canSync: banks.length > 0, busy, piles: PILES.map(([value, label]) => [value, label, PILE_NOTE[value]]), reopen: monthLocks(view, data.reconciliations).length > 0 })}</div>
      </section>
      ${renderMessage()}` : '';
  host.innerHTML = `
    <div class="bank-check${view ? ' is-month' : ''}">
      ${view ? top : `<section class="bank-head${waitingCount || waitingIn ? '' : ' is-clear'}" aria-label="Bank charges">
        ${ringHtml(pct, `${sortedOutCount} of ${totalOut} charges sorted`)}
        <div class="bank-tally">
          <p class="bank-tally-title">${waitingCount ? `${waitingCount} charge${waitingCount === 1 ? ' needs' : 's need'} an answer` : waitingIn ? `${waitingIn} deposit${waitingIn === 1 ? ' needs' : 's need'} an answer` : 'Everything has an answer'}</p>
          <p class="bank-tally-sub">${sortedOutCount} of ${totalOut} charges sorted in these dates${waitingCount && waitingIn ? ` · ${waitingIn} deposit${waitingIn === 1 ? '' : 's'} waiting in Money in` : ''}</p>
        </div>
        <div class="bank-head-actions">
          <button type="button" class="btn quiet" data-bank-pile="month">‹ Back to the month</button>
          ${banks.length ? `<button type="button" class="btn gold" data-bank-sync ${busy ? 'disabled' : ''}>${busy === 'sync' ? 'Getting charges…' : 'Get new charges'}</button>` : ''}
          <label class="btn ${banks.length ? 'quiet' : 'gold'} bank-file-btn"><input type="file" accept=".csv,text/csv,text/plain" data-bank-file hidden ${busy ? 'disabled' : ''}>Add a statement file</label>
        </div>
      </section>
      ${renderMessage()}
      <div class="bank-tiles" role="group" aria-label="Which charges to show">
        ${PILES.filter(([value]) => PILE_ICON[value]).map(([value, label]) => `<button type="button" class="bank-tile" data-bank-pile="${value}" aria-pressed="${pile === value}"><span class="bank-tile-ic" aria-hidden="true">${moreIconHtml(PILE_ICON[value])}</span><strong>${counts[value]}</strong><span>${label}</span></button>`).join('')}
      </div>
      <div class="bank-toolbar">
        <div class="bank-tools" role="group" aria-label="More bank views">
          ${PILES.filter(([value]) => !PILE_ICON[value]).map(([value, label]) => `<button type="button" class="finder-period-btn" data-bank-pile="${value}" aria-pressed="${pile === value}">${label}</button>`).join('')}
        </div>
        <div class="finder-period bank-periods" role="group" aria-label="Which dates to show">
          ${PERIODS.map(([value, label]) => `<button type="button" class="finder-period-btn" data-bank-period="${value}" aria-pressed="${period === value}">${label}</button>`).join('')}
        </div>
      </div>
      ${pile !== 'reconcile' && pile !== 'rules' ? renderEnterpriseToolbar({ accountChips: renderAccountChips({ accounts, selectedAccount }), filters, sort: sortState, auditCount: (data.auditLog || []).length, showAudit, filtersOpen, groupShops, showGroupToggle: pile === 'review', hidePersonal, showHidePersonal: pile === 'register' }) : ''}`}
      ${renderAuditDrawer({ auditLog: data.auditLog, open: showAudit })}
      ${renderBulkBar({ selectedIds, selectedTotal: fromCents(activeSelTotalCents), categories: categories(), currency: cur })}
      ${workspaceHtml}
      ${drawerHtml}
      <details class="finder-failures bank-list bank-more" ${wanting.length ? 'open' : ''}>
        <summary><span class="finder-failures-sum">Banks and statement files</span><span class="finder-failures-hint">${wanting.length ? `<span class="bank-more-need">${esc(wanting.length === 1 ? `${wanting[0].institution} needs you` : `${wanting.length} banks need you`)}</span> · ` : ''}${banks.length ? `${banks.length} bank${banks.length === 1 ? '' : 's'} connected` : 'Connect a bank so charges come in by themselves'} · ${data.lines.length} line${data.lines.length === 1 ? '' : 's'} kept</span></summary>
        <div class="bank-more-body">
          ${renderSources(banks)}
          <p class="bank-foot"><button type="button" class="btn sm quiet" data-bank-clear ${busy ? 'disabled' : ''}>Remove statement lines</button> <span class="finder-note">Connected banks stay connected. Charges still pending at the bank arrive once they post.</span></p>
        </div>
      </details>
    </div>`;

  afterDrawing(restoreAttr, selStart);
}

/** What fills the middle of the page: the month, the deposits, the statement check, the rules or the list of charges. */
function workspaceHtmlFor({ outRaw, depRaw, reconMap, copiesSet, accounts, filteredOut, filteredDep, registerRows, cur }) {
  let workspaceHtml = '';
  let view = null;
  if (pile === 'month') {
    view = monthPlan(outRaw, depRaw, reconMap, copiesSet);
    workspaceHtml = renderMonthView(view, { charges: outRaw, deposits: depRaw, reconMap });
  } else if (pile === 'review') workspaceHtml = renderReview(filteredOut);
  else if (pile === 'done') workspaceHtml = renderDone(filteredOut);
  else if (pile === 'aside') workspaceHtml = renderAside(filteredOut);
  else if (pile === 'deposits') {
    workspaceHtml = renderDepositsView({
      deposits: filteredDep,
      currency: cur,
      memos: data.memos,
      depositCats: data.depositCats,
      reconciledMap: reconMap,
      selectedIds,
      openMenuId,
      activeLineId,
    });
  } else if (pile === 'register') {
    workspaceHtml = renderRegisterView({
      rows: registerRows,
      sort: sortState,
      selectedIds,
      currency: cur,
    });
  } else if (pile === 'reconcile') {
    const active = ensureReconDraft(accounts);
    const rRows = reconcilableLines(data.lines, active.account, active.statementDate, data.reconciliations, {
      activeReconId: active.id,
      copyIds: copiesSet,
    });
    const rSummary = computeReconciliation({
      rows: rRows,
      clearedIds: active.clearedIds || [],
      openingBalance: active.openingBalance,
      endingBalance: active.endingBalance,
      accountKind: active.accountKind || accountKindOf(active.account, data.accountMeta),
    });
    const diags = diagnoseReconDifference(rSummary.differenceCents, rRows, active.clearedIds || []);
    const history = Object.values(data.reconciliations || {})
      .filter(r => r && r.account)
      .sort((a, b) => String(b.statementDate || '').localeCompare(String(a.statementDate || '')));
    const accountsPanel = accounts.length
      ? `<details class="finder-failures bank-list bank-accounts-panel" ${openingEditFor ? 'open' : ''}>
          <summary><span class="finder-failures-sum">Account balances &amp; opening balance <span class="bank-count">${accounts.length}</span></span><span class="finder-failures-hint">Edit starting balances or jump to an account</span></summary>
          <div class="bank-more-body">${renderAccountCards({ accounts, selectedAccount, openingEditFor, accountMeta: data.accountMeta, currency: cur })}</div>
        </details>`
      : '';
    workspaceHtml = `${accountsPanel}${renderReconcileView({
      accounts,
      activeRecon: active,
      reconRows: rRows,
      reconSummary: rSummary,
      diagnostics: diags,
      history,
      reconFilters,
      currency: cur,
    })}${renderMonth()}`;
  } else if (pile === 'rules') {
    const ent = enterpriseContext();
    workspaceHtml = renderAutoRules({ ...autoMode(data.prefs?.auto), limit: askAbove() }) + renderEnterpriseRulesView({
      rules: data.rules,
      draft: ruleDraft,
      preview: rulePreview,
      categories: categories(),
      books: ent.books,
      currency: cur,
    });
  }
  return { workspaceHtml, view };
}

/** The side panel with one line's details. */
function drawerHtmlFor(reconMap, cur, inspectLine) {
  let drawerHtml = '';
  if (inspectLine) {
    const ent = enterpriseContext();
    const lockRecon = reconMap.get(String(inspectLine.id)) || null;
    const isMoneyIn = isMoneyInLine(inspectLine);
    const ansObj = isMoneyIn ? data.depositAnswers?.[inspectLine.id] : data.answers?.[inspectLine.id];
    const pool = isMoneyIn
      ? depositPool()
      : [...ledgerCosts(), ...artistPayoutsForBank(ent.states, ent.books)];
    const candidates = manualMatchCandidates(inspectLine, pool, { query: matchQuery });

    drawerHtml = renderInspectorDrawer({
      line: inspectLine,
      tab: isMoneyIn && inspectTab === 'split' ? 'details' : inspectTab,
      isLocked: Boolean(lockRecon),
      lockRecon,
      details: {
        payee: prettyShop(inspectLine.description) || inspectLine.description,
        memo: memoTextOf(inspectLine.id),
        cat: (isMoneyIn ? data.depositCats?.[inspectLine.id]?.value : ansObj?.cat) || categoryFor(inspectLine) || '',
        bookId: ansObj?.bookId || '',
        trip: ansObj?.trip || '',
      },
      splitDraft,
      matchQuery,
      matchCandidates: candidates,
      selectedMatchIds,
      categories: categories(),
      books: ent.books,
      currency: cur,
      isMoneyIn,
    });
  }
  return drawerHtml;
}

/** Opens the side panel if there is one, and puts the cursor back in the search box. */
function afterDrawing(restoreAttr, selStart) {
  const dlg = host.querySelector('dialog.bank-drawer-backdrop');
  if (dlg) {
    if (typeof dlg.showModal === 'function' && !dlg.open) {
      try { dlg.showModal(); } catch { dlg.setAttribute('open', ''); }
    } else if (!dlg.hasAttribute('open')) {
      dlg.setAttribute('open', '');
    }
    dlg.addEventListener('cancel', e => {
      e.preventDefault();
      inspectLineId = '';
      render();
    }, { once: true });
  }

  if (restoreAttr) {
    const restored = host.querySelector(restoreAttr);
    if (restored) {
      restored.focus();
      if (selStart != null && typeof restored.setSelectionRange === 'function') {
        try { restored.setSelectionRange(selStart, selStart); } catch { /* ignore */ }
      }
    }
  }
}

function renderMessage() {
  if (!message && !offer && !undoEntry) return '<p class="sr-only" role="status"></p>';
  const see = madeSub && deps.openSubscription ? `<button type="button" class="btn sm" data-bank-open-sub="${esc(madeSub)}">Check it in the Tax Centre</button>` : '';
  const as = offer ? (offer.as === 'business' && offer.cat ? `business · ${offer.cat}` : (ANSWER_WORD[offer.as] || offer.as).toLowerCase()) : '';
  const undoBtn = undoEntry ? '<button type="button" class="btn sm" data-bank-undo-last>Undo</button>' : '';
  return `<div class="bank-message" role="status"><span>${esc(message)}</span>${undoBtn}${offer ? `<button type="button" class="btn sm" data-bank-rule>Always file “${esc(offer.match)}” as ${esc(as)}</button>` : ''}${see}</div>`;
}

function renderSources(banks) {
  return `<div class="bank-sources">
    <section class="bank-source" aria-labelledby="bank-plaid-title">
      <h4 id="bank-plaid-title">Connected banks and cards</h4>
      ${renderPlaid(banks)}
    </section>
    <section class="bank-source" aria-labelledby="bank-file-title">
      <h4 id="bank-file-title">Statement file</h4>
      <p class="finder-note">Download your account or card activity as a CSV file from your bank’s website. Works with any bank.</p>
      ${data.lines.length ? '' : `<label class="btn gold bank-file-btn"><input type="file" accept=".csv,text/csv,text/plain" data-bank-file hidden ${busy ? 'disabled' : ''}>Add a statement file</label>`}
    </section>
  </div>`;
}

function extraMatches(result, rest) {
  const pool = result.unmatched.filter(e => !e.recurringId);
  const lines = rest.map(item => item.line);
  const combos = comboMatches(lines.filter(l => !data.combos[l.id]?.no), pool);
  const usedIds = new Set(combos.flatMap(c => c.expenses.map(e => String(e.id))));
  const usedLines = new Set(combos.map(c => c.line.id));
  const parts = partMatches(lines.filter(l => !usedLines.has(l.id)), pool.filter(e => !usedIds.has(String(e.id))))
    .filter(p => !p.lines.some(l => String(data.parts[l.id]?.no || '') === String(p.expense.id)));
  for (const p of parts) p.lines.forEach(l => usedLines.add(l.id));
  const claimable = new Set(result.done.filter(item => item.as === 'business' || item.as === 'receipt').map(item => item.line.id));
  const refunds = refundPairs(data.lines, claimable, data.refunds);
  return { combos, parts, refunds, usedLines };
}

/** `inMonth`: the month's own step two, which has said yes to the sure ones already. */
function renderReview(result, { inMonth = false, why = new Map() } = {}) {
  const { review, confirm } = result;
  const bills = review.filter(item => item.bill);
  const rest0 = review.filter(item => !item.bill);
  const extra = extraMatches(result, rest0);
  const rest = rest0.filter(item => !extra.usedLines.has(item.line.id));
  const plan = planReview(rest, { history: brain().history, askAbove: askAbove() });
  const matches = confirm.length + extra.combos.length + extra.parts.length;
  if (!inMonth && !review.length && !confirm.length && !extra.refunds.length) return emptyPile('All caught up', 'Every charge in these dates has an answer. New charges show up here.');
  const series = repeatSeries(data.lines);
  // In the month, a sure one the app won't do by itself is asked about here, with the reason.
  const ask = [...plan.ask, ...(inMonth ? plan.ready.filter(item => why.has(item.line.id)) : [])].map(item => (why.has(item.line.id) ? { ...item, why: why.get(item.line.id) } : item));
  const { possibleBusiness, likelyPersonal } = splitPersonalFirst(ask);
  const renderAskRows = list => (groupShops
    ? sortReviewGroups(groupReview(list), sortState).map(group => (group.items.length > 1 ? groupRow(group, series) : reviewRow(group.items[0], series)))
    : list.map(item => reviewRow(item, series)));
  const kbHint = ask.length ? '<p class="bank-kb-hint">Shortcuts: J / K move · P / B / T sort · Enter details · U undo</p>' : '';
  const sweepBtn = likelyPersonal.length
    ? `<button type="button" class="btn sm" data-bank-sweep-personal>Mark ${likelyPersonal.length} as Personal</button>`
    : '';
  const bizRows = possibleBusiness.length ? [aiLine(ask), ...renderAskRows(possibleBusiness)].filter(Boolean) : [];
  const personalRows = likelyPersonal.length ? [...(possibleBusiness.length ? [] : [aiLine(ask)]), ...renderAskRows(likelyPersonal)].filter(Boolean) : [];
  return `${plan.ready.length && !inMonth ? readyCard(plan.ready) : ''}
    ${bills.length ? section('Is this your monthly bill?', 'Your subscription already counts this cost, so the charge is kept as its proof, not filed twice.', bills.map(billRow)) : ''}
    ${matches ? section('Is this the receipt?', 'This cost may already be in your books. Say yes and the charge is counted once; say no and it gets its own answer.', [...confirm.map(m => matchRow(m, true)), ...extra.combos.map(comboRow), ...extra.parts.map(partRow)]) : ''}
    ${extra.refunds.length && !inMonth ? section('Money back from a shop', 'A refund of a cost in your books. Say yes and the cost comes out of your expenses.', extra.refunds.map(refundRow)) : ''}
    ${bizRows.length ? section('Possible business', 'Look at these one at a time.', bizRows, possibleBusiness.length) : ''}
    ${personalRows.length ? sectionWithAction('Probably personal', 'Nothing here looks like a business cost.', personalRows, sweepBtn, likelyPersonal.length) : ''}
    ${ask.length ? kbHint : ''}
    ${plan.waiting.length ? waitingList(plan.waiting) : ''}`;
}

function guessWords(suggest) {
  if (!suggest) return '';
  if (suggest.as === 'business') return `Business${suggest.category ? ` · ${suggest.category}` : ''}`;
  return ANSWER_WORD[suggest.as] || suggest.as;
}

function guessNote(suggest, extra = '', { lineId = '', cash = false, compact = false } = {}) {
  if (!suggest) return extra ? `<span class="bank-note">${esc(extra)}</span>` : '';
  const level = suggest.level || (suggest.by === 'rule' ? 'sure' : 'likely');
  const why = suggest.why || (suggest.by === 'rule' ? `Your rule for “${suggest.rule?.match || suggest.rule?.name || ''}”` : 'Your Sorting rules');
  const tip = `${level === 'sure' ? 'Strong history: you answered this the same way before' : level === 'likely' ? 'Some history or your own rules' : 'Little history: check it'} — ${why}${suggest.alt ? ` · or ${suggest.alt}` : ''}`;
  const canPickCat = Boolean(lineId && !cash && suggest.as === 'business' && categories().length);
  const destHtml = canPickCat
    ? `<button type="button" class="bank-cat-trigger" data-bank-diff-cat="${esc(lineId)}" title="Change category">${esc(suggest.category || guessWords(suggest))} <span aria-hidden="true">▾</span></button>`
    : `<span class="bank-guess-as">→ ${esc(guessWords(suggest))}</span>`;
  return `<span class="bank-note bank-guess" title="${esc(tip)}"><span class="chip-status ${LEVEL_TONE[level]} sm">${esc(LEVEL_WORD[level])}</span>
    ${destHtml}${compact ? '' : `<span class="bank-why">${esc(why)}${suggest.alt ? ` · or ${esc(suggest.alt)}` : ''}</span>`}${extra ? `<span class="bank-why bank-why-extra">${esc(extra)}</span>` : ''}</span>`;
}

function catPick(id, suggest, group = '') {
  const list = categories();
  if (!list.length) return '';
  const chosen = pendingCat.get(group || id) || (suggest?.as === 'business' ? suggest.category : '') || '';
  const attr = group ? `data-bank-cat-group="${esc(group)}"` : `data-bank-cat="${esc(id)}"`;
  return `<label class="bank-cat"><span>Category</span><select ${attr} aria-label="Category if business">
      <option value="">${chosen ? 'Pick one' : 'Pick a category'}</option>
      ${list.map(cat => `<option value="${esc(cat)}"${cat === chosen ? ' selected' : ''}>${esc(cat)}</option>`).join('')}
    </select></label>`;
}

function readyCard(items) {
  const n = items.length;
  const hidden = !readyExpanded && n > READY_PREVIEW_COUNT ? n - READY_PREVIEW_COUNT : 0;
  const shown = hidden ? items.slice(0, READY_PREVIEW_COUNT) : items;
  const rows = shown.map(item => `<li class="bank-ready-row" data-bank-line="${esc(item.line.id)}">
      ${lineText(item.line)}
      ${guessNote(item.suggest, '', { compact: true })}
      <span class="bank-actions bank-actions-quiet"><button type="button" class="btn sm quiet" data-bank-ready-no="${esc(item.line.id)}">Not this</button></span>
    </li>`).join('');
  return `<section class="bank-section bank-ready-card" aria-labelledby="bank-ready-title">
    <header class="bank-section-head bank-ready-head">
      <div class="bank-ready-head-copy">
        <h4 id="bank-ready-title"><span class="chip-status emerald sm">Sure</span> Ready to file <span class="bank-count">${n}</span></h4>
        <p>You answered these shops the same way before.</p>
      </div>
      <button type="button" class="btn gold" data-bank-ready-all>File ${n === 1 ? 'it' : `all ${n}`}</button>
    </header>
    <ul class="bank-rows bank-ready-rows">${rows}</ul>
    <footer class="bank-ready-foot">
      <label class="bank-ask-above"><span>Always ask about charges over</span><span class="bank-ask-input"><span aria-hidden="true">$</span><input type="number" inputmode="decimal" min="0" step="1" value="${esc(String(askAbove()))}" data-bank-ask-above aria-label="Always ask about charges over this amount"></span></label>
      ${n > READY_PREVIEW_COUNT ? `<button type="button" class="btn sm quiet" data-bank-ready-toggle aria-expanded="${readyExpanded}">${hidden ? `Show all ${n} (+${hidden} more)` : 'Show fewer'}</button>` : ''}
    </footer>
  </section>`;
}

function waitingList(items) {
  const rows = items.map(item => `<li class="bank-row" data-bank-line="${esc(item.line.id)}">${lineText(item.line)}
      <span class="bank-note"><span class="chip-status gray sm">Waiting</span> This shop usually sends a receipt. ${item.waitDays ? `Asks again in ${item.waitDays} day${item.waitDays === 1 ? '' : 's'} if none comes.` : 'Asks again tomorrow if none comes.'}</span>
      <span class="bank-actions">${deps.findBankReceipt ? `<button type="button" class="btn sm" data-bank-find="${esc(item.line.id)}">Find the receipt</button>` : ''}
        <button type="button" class="btn sm quiet" data-bank-wait-file="${esc(item.line.id)}">File it now${item.suggest?.category ? ` as ${esc(item.suggest.category)}` : ''}</button></span></li>`);
  return renderList('Waiting for a receipt', `These shops usually send a receipt, so a new charge waits up to ${RECEIPT_WAIT_DAYS} days for it instead of being filed twice.`, rows, '', false);
}

function aiLine(ask) {
  const blank = ask.filter(item => !item.suggest && !item.cash && !item.recipient).length;
  let text = '', button = '';
  if (aiBusy) text = '<span class="spinner" aria-hidden="true"></span> Asking AI to guess the charges with no answer yet…';
  else if (aiNote) text = esc(aiNote);
  else if (blank && deps.hasAppAi?.()) { text = `${blank} charge${blank === 1 ? ' has' : 's have'} no guess yet.`; button = '<button type="button" class="btn sm" data-bank-ask-ai>Ask AI to guess</button>'; }
  else if (blank && deps.readAi) text = 'Add a free Google AI key in Settings › AI and receipts, and the app will guess these too.';
  return text ? `<li class="bank-ai-line" role="status"><span>${text}</span>${button}</li>` : '';
}

function comboRow({ line, expenses }) {
  const list = expenses.map(e => `${e.vendor || e.desc || 'Receipt'} · ${money(Number(e.amount), e.currency)} · ${shortDay(e.date)}`);
  return `<li class="bank-row" data-bank-line="${esc(line.id)}">${lineText(line)}
    <div class="bank-match"><span class="bank-match-receipt">${expenses.length} receipts add up to this charge</span>
      <ul class="bank-match-list">${list.map(t => `<li>${esc(t)}</li>`).join('')}</ul></div>
    <span class="bank-actions"><button type="button" class="btn sm gold" data-bank-combo="${esc(line.id)}" data-ids="${esc(expenses.map(e => String(e.id)).join(','))}">That’s it</button>
      <button type="button" class="btn sm quiet" data-bank-combo-no="${esc(line.id)}">Not these</button></span></li>`;
}

function partRow({ expense, lines }) {
  const receipt = `${expense.vendor || expense.desc || 'Receipt'} · ${money(Number(expense.amount), expense.currency)} · ${shortDay(expense.date)}`;
  return `<li class="bank-row">
    <span class="bank-line"><strong class="bank-shop">${esc(receipt)}</strong><span class="bank-meta">One receipt, paid in ${lines.length} charges</span></span>
    <span class="bank-amount">${esc(money(Number(expense.amount), expense.currency))}</span>
    <div class="bank-match"><ul class="bank-match-list">${lines.map(l => `<li>${esc(`${l.description || 'Charge'} · ${money(l.amount, l.currency)} · ${shortDay(l.date)}`)}</li>`).join('')}</ul></div>
    <span class="bank-actions"><button type="button" class="btn sm gold" data-bank-part="${esc(String(expense.id))}" data-lines="${esc(lines.map(l => l.id).join(','))}">That’s it</button>
      <button type="button" class="btn sm quiet" data-bank-part-no="${esc(String(expense.id))}" data-lines="${esc(lines.map(l => l.id).join(','))}">Not these</button></span></li>`;
}

function refundRow({ refund, charge }) {
  return `<li class="bank-row">
    <span class="bank-line"><strong class="bank-shop">${esc(refund.description || 'Money back')}</strong><span class="bank-meta">${esc(shortDay(refund.date))} · ${esc(where(refund))}</span></span>
    <span class="bank-amount bank-amount-in">+${esc(money(-refund.amount, refund.currency))}</span>
    <div class="bank-match"><span class="bank-match-receipt">Gives back the ${esc(shortDay(charge.date))} charge · ${esc(money(charge.amount, charge.currency))}</span></div>
    <span class="bank-actions"><button type="button" class="btn sm gold" data-bank-refund="${esc(charge.id)}" data-refund="${esc(refund.id)}">Yes, take the cost out</button>
      <button type="button" class="btn sm quiet" data-bank-refund-no="${esc(charge.id)}" data-refund="${esc(refund.id)}">Not a refund</button></span></li>`;
}

function renderDone({ done, unmatched }) {
  return `${done.length ? section('Done', 'In your books.', done.map(doneRow)) : emptyPile('Nothing done yet', 'Charges you answer as business, and charges that match a receipt, land here.')}
    ${unmatched.length ? renderList('Receipts with no charge', 'Paid in cash or with another card.', unmatched.slice(0, 50).map(unmatchedRow), '', false, unmatched.length) : ''}`;
}

function renderAside({ aside }) {
  if (!aside.length) return emptyPile('Nothing set aside', 'Transfers between your accounts, personal charges and business cash land here.');
  const cash = aside.filter(item => item.as === 'cash');
  return `${cash.length ? `<div class="bank-ready bank-cashbox" role="note"><p><span class="bank-cashbox-label">Cash box</span><strong>${esc(totalOf(cash.map(item => item.line)))}</strong> taken out for the business in these dates. Keep the receipts for what you buy with it.</p></div>` : ''}
    ${section('Set aside', 'These never need a receipt.', aside.map(asideRow))}`;
}

function section(title, hint, rows, count = rows.length) {
  return `<section class="bank-section">
    <header class="bank-section-head"><h4>${esc(title)} <span class="bank-count">${count}</span></h4>${hint ? `<p>${esc(hint)}</p>` : ''}</header>
    <ul class="bank-rows">${rows.join('')}</ul>
  </section>`;
}

function sectionWithAction(title, hint, rows, actionHtml = '', count = rows.length) {
  return `<section class="bank-section">
    <header class="bank-section-head bank-section-head-cta">
      <div class="bank-ready-head-copy"><h4>${esc(title)} <span class="bank-count">${count}</span></h4>${hint ? `<p>${esc(hint)}</p>` : ''}</div>
      ${actionHtml}
    </header>
    <ul class="bank-rows">${rows.join('')}</ul>
  </section>`;
}

function emptyPile(title, text) {
  return `<div class="bank-empty bank-empty-pile"><p class="bank-hello-title">${esc(title)}</p><p class="finder-note">${esc(text)}</p></div>`;
}

function renderPlaid(banks) {
  if (!deps.service?.()) return '<p class="finder-note">Connect Firebase Cloud in Settings › Cloud services (or your legacy Google Sheet script) first.</p>';
  if (plaid === null) return '<p class="finder-note">Checking bank connection service…</p>';
  if (!plaid.configured) {
    return `<p class="finder-note">Links your bank through Plaid so new charges come in by themselves. Plaid’s Trial plan is free for up to 10 bank connections.</p>
      <details class="bank-setup"><summary>How to set it up</summary><ol>
        <li>Sign up at plaid.com and choose the free Trial plan.</li>
        <li>In Plaid’s dashboard, request Production access for Transactions, then copy your client ID and Production secret.</li>
        <li>Save <code>PLAID_CLIENT_ID</code> and <code>PLAID_SECRET</code> in Google Cloud Secret Manager (or in your legacy script properties if rolled back).</li>
        <li>Come back here and press Connect a bank or card.</li></ol>
        <p class="finder-note">The keys stay on the backend, never in the browser.</p></details>`;
  }
  const needs = new Map(banksNeedingYou(banks).map(need => [need.itemId, need]));
  return `${banks.length ? `<ul class="bank-banks">${banks.map(item => bankRow(item, needs.get(item.itemId))).join('')}</ul>` : '<p class="finder-note">No bank or card connected yet.</p>'}
    <div class="bank-plaid-actions">
      <button type="button" class="btn ${banks.length ? '' : 'gold'}" data-bank-connect ${busy || banks.length >= 10 ? 'disabled' : ''}>Connect a bank or card</button>
      ${banks.length && !data.lines.length ? `<button type="button" class="btn gold" data-bank-sync ${busy ? 'disabled' : ''}>${busy === 'sync' ? 'Getting charges…' : 'Get new charges'}</button>` : ''}
    </div>
    ${plaid.env === 'sandbox' ? '<p class="finder-note">Test mode: these are Plaid’s sample banks, not real ones.</p>' : ''}`;
}

function bankRow(item, need) {
  const name = esc(item.institution || 'Your bank');
  const accountsText = Array.isArray(item.accounts) && item.accounts.length
    ? item.accounts.map(accountLabel).filter(Boolean).join(' · ')
    : '';
  const note = need
    ? `<span class="bank-bank-need bank-bank-need--${need.kind}" role="status">${esc(bankNeedText(need))}</span>`
    : item.added ? `<span class="finder-note">Connected ${esc(shortDay(item.added))}</span>` : '';
  const fix = need && need.kind !== 'problem' ? (need.kind === 'expiring' ? 'Renew' : 'Log in again') : need ? 'Reconnect' : '';
  return `<li class="${need ? 'bank-bank-wants' : ''}"><span class="bank-bank-text"><strong>${name}</strong>${accountsText ? `<span class="bank-bank-accounts">${esc(accountsText)}</span>` : ''}${note}</span>
      <span class="bank-bank-actions">
        ${fix ? `<button type="button" class="btn sm gold" data-bank-reconnect="${esc(item.itemId)}" ${busy ? 'disabled' : ''}>${busy === `reconnect:${item.itemId}` ? 'Opening…' : fix}</button>` : ''}
        <button type="button" class="btn sm" data-bank-accounts="${esc(item.itemId)}" ${busy ? 'disabled' : ''}>${busy === `accounts:${item.itemId}` ? 'Opening…' : 'Add or change accounts'}</button>
        <button type="button" class="btn sm quiet" data-bank-disconnect="${esc(item.itemId)}" ${busy ? 'disabled' : ''}>Disconnect</button>
      </span></li>`;
}

function renderList(title, hint, rows, empty, open, count = rows.length) {
  return `<details class="finder-failures bank-list" ${open ? 'open' : ''}>
    <summary><span class="finder-failures-sum">${esc(title)} <span class="bank-count">${count}</span></span>${hint ? `<span class="finder-failures-hint">${esc(hint)}</span>` : ''}</summary>
    ${rows.length ? `<ul class="bank-rows">${rows.join('')}</ul>` : `<p class="finder-note bank-list-note">${esc(empty)}</p>`}
  </details>`;
}

function where(line) {
  return line.account || (line.source.startsWith('bank:') ? line.source.slice(5) : 'Statement file');
}

function lineText(line, meta = '') {
  const raw = line.description || 'Charge';
  const pretty = prettyShop(raw) || raw;
  const bankText = sameShopText(raw, pretty) || !bankWords(raw, pretty) ? '' : ` · ${esc(raw)}`;
  const memo = memoTextOf(line.id);
  const memoBit = memo ? ` · Memo: ${esc(memo)}` : '';
  const locked = reconciledLineMap(data.reconciliations).get(String(line.id));
  const reconChip = locked ? '<span class="chip-status emerald sm bank-recon-badge" title="Locked in reconciliation">R</span>' : '';
  return `<span class="bank-line has-letter"><input type="checkbox" class="bank-row-chk" data-bank-select="${esc(line.id)}" aria-label="Select ${esc(pretty)}" ${selectedIds.has(line.id) ? 'checked' : ''}>${letterHtml(pretty)}
      <strong class="bank-shop" title="${esc(raw)}">
        <span class="bank-shop-text">${esc(pretty)}${reconChip ? ` ${reconChip}` : ''}</span>
      </strong>
      <span class="bank-meta">${meta || `${esc(shortDay(line.date))} · ${esc(where(line))}${bankText}${memoBit}`}</span>
    </span>
    <span class="bank-amount">${esc(money(line.amount, line.currency))}</span>`;
}

const choicesFor = cash => (cash ? ['cash', 'personal'] : ['personal', 'business', 'transfer']);

function answerButtons(line, pick = '', cash = false, { noReceipt = false, extra = '' } = {}) {
  const choices = choicesFor(cash);
  const name = esc(line.description || 'this charge');
  const menuOpen = openMenuId === line.id;
  const moreMenu = `<span class="bank-menu-wrap">
    <button type="button" class="btn sm quiet bank-menu-trigger" data-bank-menu-toggle="${esc(line.id)}" aria-expanded="${menuOpen}" aria-haspopup="menu" aria-label="More actions for ${name}">⋯</button>
    ${menuOpen ? `<div class="bank-more-menu" role="menu" aria-label="More actions">
      ${cash ? '' : `<button type="button" class="bank-menu-item" role="menuitem" data-bank-split="${esc(line.id)}">Split business / personal…</button>`}
      ${cash ? '' : `<button type="button" class="bank-menu-item" role="menuitem" data-bank-inspect="${esc(line.id)}" data-bank-open-split="1">Multi-category / Book split…</button>`}
      ${!cash && categories().length ? `<button type="button" class="bank-menu-item" role="menuitem" data-bank-diff-cat="${esc(line.id)}">Change category…</button>` : ''}
      ${noReceipt && deps.findBankReceipt ? `<button type="button" class="bank-menu-item" role="menuitem" data-bank-find="${esc(line.id)}">Find the receipt</button>` : ''}
      <button type="button" class="bank-menu-item bank-menu-sep" role="menuitem" data-bank-inspect="${esc(line.id)}">Details / Match…</button>
    </div>` : ''}
  </span>`;
  if (pick && choices.includes(pick)) {
    const others = choices.filter(as => as !== pick);
    return `<span class="bank-actions bank-actions-pick">
      <button type="button" class="btn sm gold bank-file-guess" data-bank-answer="${pick}" data-line="${esc(line.id)}">File as ${ANSWER_WORD[pick].toLowerCase()}</button>
      <span class="bank-answers bank-seg" role="group" aria-label="Or answer ${name} differently">
        ${others.map(as => `<button type="button" class="bank-seg-btn" data-bank-answer="${as}" data-line="${esc(line.id)}">${ANSWER_WORD[as]}</button>`).join('')}
      </span>${moreMenu}${extra}
    </span>`;
  }
  return `<span class="bank-actions">
    <span class="bank-answers bank-seg" role="group" aria-label="What is ${name}?">
      ${choices.map(as => `<button type="button" class="bank-seg-btn" data-bank-answer="${as}" data-line="${esc(line.id)}">${ANSWER_WORD[as]}</button>`).join('')}
    </span>${moreMenu}${extra}
  </span>`;
}

function categoryStrip(id, suggest) {
  if (catFor !== id) return '';
  const list = categories();
  const first = suggest?.category && list.includes(suggest.category) ? [suggest.category] : [];
  const top = [...first, ...usualCategories().filter(c => !first.includes(c))].slice(0, 5);
  const rest = list.filter(c => !top.includes(c));
  return `<span class="bank-catstrip" role="group" aria-label="File under which category?">
    <span class="bank-catstrip-label">File under</span>
    <span class="bank-catstrip-chips">${top.map(c => `<button type="button" class="bank-chip" data-bank-file-cat="${esc(id)}" data-cat="${esc(c)}">${esc(c)}</button>`).join('')}
      ${rest.length ? `<select class="bank-chip-select" data-bank-file-cat-select="${esc(id)}" aria-label="Another category"><option value="">Another…</option>${rest.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}</select>` : ''}
      <button type="button" class="bank-chip bank-chip-quiet" data-bank-file-cat="${esc(id)}" data-cat="">No category</button></span>
  </span>`;
}

function usualCategories() {
  const count = new Map();
  for (const e of ledgerCosts()) if (e?.cat) count.set(e.cat, (count.get(e.cat) || 0) + 1);
  const known = new Set(categories());
  return [...count.entries()].filter(([c]) => known.has(c) && c !== 'Other').sort((a, b) => b[1] - a[1]).map(([c]) => c);
}

function splitForm(line) {
  if (splitOpen !== line.id) return '';
  return `<span class="bank-split">
    <label class="bank-rule-field"><span>Business part of ${esc(money(line.amount, line.currency))}</span>
      <input type="number" inputmode="decimal" step="0.01" min="0.01" max="${esc((line.amount - 0.01).toFixed(2))}" data-bank-split-amount="${esc(line.id)}" placeholder="e.g. ${esc((line.amount / 2).toFixed(2))}"></label>
    <button type="button" class="btn sm gold" data-bank-split-save="${esc(line.id)}">File the business part</button>
    <button type="button" class="btn sm quiet" data-bank-inspect="${esc(line.id)}" data-bank-open-split="1">Multi-category / Book split…</button>
    <button type="button" class="btn sm quiet" data-bank-split-cancel>Cancel</button>
  </span>`;
}

function repeatNote(item, series) {
  const found = item && !item.cash && !item.recipient && deps.addSubscriptionFromBank ? series?.get(item.line.id) : null;
  if (!found) return '';
  const word = cadenceWord(found.cadence).toLowerCase();
  return `<span class="bank-repeat"><span class="bank-repeat-text"><span class="chip-status gold sm">↻ ${esc(cadenceWord(found.cadence))}</span> Looks like a ${esc(word === 'monthly' ? 'monthly' : 'regular')} bill: ${found.count} charge${found.count === 1 ? '' : 's'} since ${esc(shortDay(found.first))}.</span>
    <button type="button" class="btn sm" data-bank-make-sub="${esc(item.line.id)}">Make it a ${esc(word === 'monthly' ? 'monthly' : 'recurring')} bill</button></span>`;
}

function groupRow(group, series) {
  const { items, key } = group;
  const first = items[0];
  const label = first.recipient ? group.label : prettyShop(group.label) || group.label;
  const cash = items.every(item => item.cash);
  const picks = new Set(items.map(item => item.suggest?.as || ''));
  const pick = picks.size === 1 ? [...picks][0] : '';
  const gMeta = reviewGroupMeta(group);
  const dateSpan = gMeta.minDate && gMeta.maxDate && gMeta.minDate !== gMeta.maxDate
    ? `${esc(shortDay(gMeta.minDate))} – ${esc(shortDay(gMeta.maxDate))}`
    : esc(shortDay(gMeta.maxDate || first.line.date));
  const meta = `${dateSpan} · one answer files all ${items.length}`;
  const allSelected = items.every(item => selectedIds.has(item.line.id));
  const kbCls = items.some(item => item.line.id === activeLineId) ? ' is-kb-focus' : '';
  return `<li class="bank-row bank-group${kbCls}" data-bank-group="${esc(key)}">
    <span class="bank-line has-letter"><input type="checkbox" class="bank-row-chk" data-bank-select-group="${esc(key)}" aria-label="Select all ${items.length} charges from ${esc(label || 'this shop')}" ${allSelected ? 'checked' : ''}>${letterHtml(label || 'Charges')}
      <strong class="bank-shop">
        <span class="bank-shop-text">${esc(label || 'Charges')} <span class="chip-status gray sm">${items.length} charges</span></span>
      </strong>
      <span class="bank-meta">${meta}</span>
    </span>
    <span class="bank-amount">${esc(totalOf(items.map(item => item.line)))}</span>
    ${first.recipient ? `<span class="bank-note">E-transfers to ${esc(recipientLabel(first.recipient))}. Your answer is remembered for the next ones.</span>` : guessNote(first.suggest, '', { compact: true })}
    ${repeatNote(items.find(item => series?.has(item.line.id)), series)}
    ${cash || (first.suggest && first.suggest.as !== 'business') ? '' : catPick(first.line.id, first.suggest, key)}
    <span class="bank-actions">
      <span class="bank-answers bank-seg" role="group" aria-label="What are the ${items.length} charges from ${esc(label || 'this shop')}?">
        ${choicesFor(cash).map(as => `<button type="button" class="bank-seg-btn${pick === as ? ' is-suggested' : ''}" data-bank-group-answer="${as}" data-group="${esc(key)}">${ANSWER_WORD[as]}</button>`).join('')}
      </span>
    </span>
    <details class="bank-group-list"><summary>Answer one by one</summary><ul class="bank-rows">${items.map(item => reviewRow(item)).join('')}</ul></details>
  </li>`;
}

function reviewRow(item, series = null) {
  const { line, suggest, recipient, cash } = item;
  let note = '';
  if (cash) note = 'Cash withdrawal. Business cash goes in your cash box, not your expenses.';
  else if (recipient) note = `E-transfer to ${recipientLabel(recipient)}. Your answer is remembered for the next ones.`;
  else if (item.noReceipt) note = 'This shop usually sends a receipt, and none came.';
  else if (item.held === 'amount') note = `Over ${money(askAbove(), line.currency)}, so the app asks first.`;
  else if (item.why) note = `${item.why}.`;
  const kbCls = activeLineId === line.id ? ' is-kb-focus' : '';
  return `<li class="bank-row bank-row-review${kbCls}" data-bank-line="${esc(line.id)}">${lineText(line)}
    ${guessNote(suggest, note, { lineId: line.id, cash, compact: true })}
    ${repeatNote(item, series)}${answerButtons(line, suggest?.as || '', cash, { noReceipt: Boolean(item.noReceipt) })}${categoryStrip(line.id, suggest)}${splitForm(line)}</li>`;
}

function billRow({ line, bill }) {
  const name = bill.sub?.desc || 'your subscription';
  const cur = bill.sub?.currency || line.currency;
  const due = periodName(bill.period);
  let why;
  if (!bill.posted) why = `Due ${shortDay(bill.charge.date)}. This counts it now, at the bank’s amount, and it is not added again later.`;
  else if (bill.close) why = `Already in your books for ${due}. The bank’s amount replaces the subscription’s guess.`;
  else why = `Your subscription counts ${money(bill.amount, cur)} for ${due}. The charge is kept as its proof and that amount stays.`;
  return `<li class="bank-row bank-bill" data-bank-line="${esc(line.id)}">${lineText(line)}
    <div class="bank-match"><span class="bank-match-receipt"><span class="chip-status gold sm">↻ ${esc(name)}</span> ${esc(due)} · ${esc(money(bill.amount, cur))}</span><span class="bank-meta">${esc(why)}</span>${bill.line ? ledgerTrail(bill.line, 'See this charge in your ledger') : ''}</div>
    <span class="bank-actions"><button type="button" class="btn sm gold" data-bank-bill="${esc(line.id)}" data-sub="${esc(bill.sub.id)}">Yes, it’s this bill</button>
      <button type="button" class="btn sm quiet" data-bank-reject="${esc(line.id)}">Not this one</button></span></li>`;
}

function ledgerText({ expense, filed, category }) {
  if (expense) return `in your expense ledger under ${expense.cat || category || 'Other'}`;
  if (filed) return 'taken out of your expense ledger by hand';
  return 'goes into your expense ledger once the Tax Centre has loaded';
}

function statusOf(item) {
  const { as, by, rule, recipient } = item;
  const reason = by === 'recipient' ? `You said e-transfers to ${recipientLabel(recipient)} are ${(ANSWER_WORD[as] || '').toLowerCase()}`
    : by === 'rule' ? `Your rule for “${rule.match || rule.name || ''}”`
      : by === 'pair' ? 'The money arrived in another of your accounts'
        : by === 'bank' ? 'Your bank calls it a transfer or card payment'
          : as === 'none' ? 'Your earlier choice' : 'Your answer';
  if (as === 'business' && item.expense && !item.split && !item.multiSplit && appCostSource(item.expense) && item.expense.bankLine !== item.line.id) {
    const fee = item.line.amount - Number(item.expense.amount);
    const extra = fee > 0.05 ? ` The ${money(fee, item.line.currency)} difference is the card's foreign-transaction fee.` : '';
    return { tone: 'emerald', label: `✓ Paid a ${APP_NAMES[appCostSource(item.expense)]}`, text: `Counted once, as the label already in your ledger.${extra}` };
  }
  if (as === 'business') {
    if (item.multiSplit && item.splitRows?.length) {
      const splitLabel = item.filed ? `✓ In ledger · ${item.splitRows.length} splits` : `● Filing ${item.splitRows.length} splits…`;
      const summary = item.splitRows.map(s => `${s.cat || 'Other'} (${money(s.amount, item.line.currency)})`).join(', ');
      return { tone: item.filed ? 'emerald' : 'amber', label: splitLabel, text: summary };
    }
    const tone = item.expense ? 'emerald' : item.filed ? 'gray' : 'amber';
    const label = item.expense ? `✓ In ledger · ${item.expense.cat || item.category || 'Other'}` : item.filed ? 'Taken out of the ledger' : '● Filing…';
    const text = item.split ? `${money(item.amount, item.line.currency)} of ${money(item.line.amount, item.line.currency)} is business, the rest personal.`
      : item.expense ? `${reason}.` : `Business, ${ledgerText(item)}.`;
    return { tone, label: item.split && item.expense ? `✓ ${money(item.amount, item.line.currency)} in ledger` : label, text };
  }
  if (as === 'copy') {
    const other = data.lines.find(l => l && l.id === item.of);
    const whereName = other ? (other.account || bankSourceName(other.source)) : 'another list';
    return { tone: 'gray', label: 'Same charge twice', text: `This charge is also here from ${whereName}${other ? ` (${shortDay(other.date)})` : ''}, so it is counted once, there.` };
  }
  if (as === 'cash') return { tone: 'gold', label: 'Business cash', text: 'Counted in your cash box.' };
  if (as === 'refunded') return { tone: 'gray', label: 'Refunded', text: `The shop gave it back on ${shortDay(item.refund?.date || '')}, so it is not a cost.` };
  if (as === 'subscription') {
    const name = item.sub?.desc || 'a subscription';
    const due = periodName(item.period);
    if (!item.sub) return { tone: 'gray', label: 'Subscription removed', text: 'The subscription this charge paid for is gone. Move it back to answer it again.' };
    if (item.expense) return { tone: 'emerald', label: `✓ Paid ${name}`, text: `Kept as proof of ${due ? `the ${due} charge` : 'its charge'}, so the cost is counted once.${by === 'match' ? ' Linked by itself: this shop is linked to that subscription.' : ''}` };
    if (cannotKeep.has(item.line.id)) return { tone: 'amber', label: `${name} has no charge here`, text: 'Its dates or amount do not cover this charge. Move it back and answer Business if it is a separate cost.' };
    return { tone: 'amber', label: '● Linking…', text: `Goes with your ${name} subscription once the Tax Centre has loaded.` };
  }
  return { tone: 'gray', label: ANSWER_WORD[as] || 'Set aside', text: `${reason}.` };
}

function backButton(line) {
  return `<button type="button" class="btn sm quiet" data-bank-back="${esc(line.id)}">Move back</button>`;
}

function ledgerTrail(expense, text) {
  if (expense?.bookCost) {
    const label = expense.bookTitle ? `Open it in ${expense.bookTitle} › Expenses` : 'Open it in the book’s Expenses';
    return trailHtml([{ text: label, ref: { to: 'bookExpense', book: String(expense.bookId), id: String(expense.rawId) } }], 'bank-trail');
  }
  return expense?.id != null ? trailHtml([{ text, ref: { to: 'ledger', src: 'businessExpense', id: String(expense.id) } }], 'bank-trail') : '';
}

function statusRow(item, extra = '') {
  const status = statusOf(item);
  const trail = item.as === 'business' ? ledgerTrail(item.expense, item.expense && appCostSource(item.expense) && item.expense.bankLine !== item.line.id ? 'Open the label in your ledger' : 'Open the expense in your ledger')
    : item.as === 'subscription' ? ledgerTrail(item.expense, 'Open the charge in your ledger') : '';
  const inspectBtn = `<button type="button" class="btn sm quiet" data-bank-inspect="${esc(item.line.id)}">Details</button>`;
  return `<li class="bank-row" data-bank-line="${esc(item.line.id)}">${lineText(item.line)}
    <div class="bank-note"><span class="chip-status ${status.tone} sm">${esc(status.label)}</span> ${esc(status.text)}${trail}</div>
    <span class="bank-actions bank-actions-quiet">${inspectBtn}${extra}${backButton(item.line)}</span></li>`;
}

function doneRow(item) {
  if (item.as === 'receipt') return matchRow(item, false);
  const find = deps.findBankReceipt && item.as === 'business' && !item.split && item.expense?.bankLine === item.line.id
    ? `<button type="button" class="btn sm" data-bank-find="${esc(item.line.id)}">Find the receipt</button>` : '';
  return statusRow(item, find);
}

function asideRow(item) { return statusRow(item); }

function matchRow({ line, expense, expenses, why, subscription, combo, part }, ask) {
  const short = subscription ? 'Your subscription in the ledger, at a slightly different amount. If it is, the charge is not filed twice.' : why;
  const receipt = combo ? expenses.map(e => `${e.vendor || e.desc || 'Receipt'} ${money(Number(e.amount), e.currency)}`).join(' + ')
    : `${expense.vendor || expense.desc || 'Receipt'} · ${money(Number(expense.amount), expense.currency)} · ${shortDay(expense.date)}`;
  if (combo || part) {
    return `<li class="bank-row" data-bank-line="${esc(line.id)}">${lineText(line)}
      <div class="bank-match"><span class="bank-match-receipt"><span class="chip-status emerald sm">✓ ${combo ? 'Receipts' : 'Part of a receipt'}</span> ${esc(receipt)}</span><span class="bank-meta">${esc(short)}</span>${ledgerTrail(expense, 'Open the receipt in your ledger')}</div>
      <span class="bank-actions bank-actions-quiet"><button type="button" class="btn sm quiet" data-bank-undo-${combo ? 'combo' : 'part'}="${esc(line.id)}">Undo</button></span></li>`;
  }
  const undo = data.links[line.id] && data.links[line.id] !== 'nomatch';
  return `<li class="bank-row" data-bank-line="${esc(line.id)}">${lineText(line)}
    <div class="bank-match"><span class="bank-match-receipt">${ask ? '' : '<span class="chip-status emerald sm">✓ Receipt</span> '}${esc(receipt)}</span><span class="bank-meta">${esc(short)}</span>${ledgerTrail(expense, ask ? 'See this receipt in your ledger' : 'Open the receipt in your ledger')}</div>
    ${ask ? `<span class="bank-actions"><button type="button" class="btn sm gold" data-bank-confirm="${esc(line.id)}" data-expense="${esc(expense.id)}">That’s it</button>
      <button type="button" class="btn sm quiet" data-bank-reject="${esc(line.id)}">Not this one</button></span>`
    : (undo ? `<span class="bank-actions bank-actions-quiet"><button type="button" class="btn sm quiet" data-bank-undo="${esc(line.id)}">Undo</button></span>` : '')}</li>`;
}

function unmatchedRow(expense) {
  return `<li class="bank-row"><span class="bank-line"><strong class="bank-shop">${esc(expense.vendor || expense.desc || 'Receipt')}</strong><span class="bank-meta">${esc(shortDay(expense.date))}</span></span>
    <span class="bank-amount">${esc(money(Number(expense.amount), expense.currency))}</span></li>`;
}

async function run(kind, task) {
  if (busy) return;
  busy = kind; message = ''; render();
  try { message = (await task()) || ''; } catch (error) { message = error?.message || 'Something went wrong. Try again.'; } finally { busy = ''; render(); }
}

function onInput(event) {
  const el = event.target;
  if (!el?.matches) return;
  if (el.matches('[data-bank-balance]')) {
    typing[el.dataset.account] = { ...typing[el.dataset.account], [el.dataset.bankBalance]: el.value };
    el.removeAttribute('aria-invalid');
    return;
  }
  if (month) {
    if (el.matches('[data-bank-month-start]')) { month.start = el.value; return; }
    if (el.matches('[data-bank-month-end]')) { month.end = el.value; return; }
  }
  if (el.matches('[data-bank-search]')) { filters.search = el.value; render(); return; }
  if (el.matches('[data-bank-filter-min]')) { filters.minAmt = el.value; render(); return; }
  if (el.matches('[data-bank-filter-max]')) { filters.maxAmt = el.value; render(); return; }
  if (el.matches('[data-bank-match-query]')) { matchQuery = el.value; render(); return; }
  if (el.matches('[data-bank-recon-search]')) { reconFilters.search = el.value; render(); return; }
  if (reconDraft) {
    if (el.matches('[data-bank-recon-opening]')) { reconDraft.openingBalance = Number(el.value || 0); return; }
    if (el.matches('[data-bank-recon-ending]')) { reconDraft.endingBalance = Number(el.value || 0); return; }
  }
  if (el.matches('[data-bank-erule-name]')) { ruleDraft.name = el.value; return; }
  if (el.matches('[data-bank-erule-payee]')) { ruleDraft.payee = el.value; return; }
  if (el.matches('[data-bank-erule-memo]')) { ruleDraft.memo = el.value; return; }
  if (el.matches('[data-bank-erule-cval]')) {
    const idx = Number(el.dataset.bankEruleCval);
    if (ruleDraft.conditions[idx]) ruleDraft.conditions[idx].value = el.value;
    return;
  }
  if (el.matches('[data-bank-erule-cval2]')) {
    const idx = Number(el.dataset.bankEruleCval2);
    if (ruleDraft.conditions[idx]) ruleDraft.conditions[idx].value2 = el.value;
    return;
  }
  if (el.matches('[data-bank-erule-spct]')) {
    const idx = Number(el.dataset.bankEruleSpct);
    if (ruleDraft.splitTemplate[idx]) ruleDraft.splitTemplate[idx].pct = Number(el.value || 0);
    return;
  }
  if (el.matches('[data-bank-ms-amt]')) {
    const idx = Number(el.dataset.bankMsAmt);
    if (splitDraft[idx]) splitDraft[idx].amount = el.value;
    return;
  }
  if (el.matches('[data-bank-ms-memo]')) {
    const idx = Number(el.dataset.bankMsMemo);
    if (splitDraft[idx]) splitDraft[idx].memo = el.value;
    return;
  }
  if (el.matches('[data-bank-ms-trip]')) {
    const idx = Number(el.dataset.bankMsTrip);
    if (splitDraft[idx]) splitDraft[idx].tripId = el.value;
  }
}

function visibleKeyboardLineIds() {
  if (!host) return [];
  if (pile === 'review' || pile === 'deposits' || pile === 'month') {
    return [...host.querySelectorAll('.bank-row-review[data-bank-line]')].map(el => el.dataset.bankLine).filter(Boolean);
  }
  return [];
}

function onKeydown(event) {
  const input = event.target.closest?.('[data-bank-split-amount]');
  if (event.key === 'Enter' && input) {
    event.preventDefault();
    if (saveSplit(input.dataset.bankSplitAmount)) commit();
    return;
  }
  const balance = event.target.closest?.('[data-bank-balance]');
  if (event.key === 'Enter' && balance) {
    event.preventDefault();
    checkMonthBalance(balance.dataset.account);
    return;
  }
  if (event.key === 'Escape') {
    if (openMenuId) { openMenuId = ''; render(); return; }
    if (inspectLineId) { inspectLineId = ''; render(); return; }
    if (filtersOpen) { filtersOpen = false; render(); return; }
    return;
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target.closest?.('input, textarea, select, [contenteditable]')) return;
  if (inspectLineId || !['review', 'deposits', 'month'].includes(pile)) return;

  const key = event.key.toLowerCase();
  if (key === 'u' && undoEntry) {
    event.preventDefault();
    undoLast();
    return;
  }
  const ids = visibleKeyboardLineIds();
  if (!ids.length) return;

  if (key === 'j' || key === 'k' || event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !activeLineId) return;
    event.preventDefault();
    const step = (key === 'j' || event.key === 'ArrowDown') ? 1 : -1;
    const curIdx = ids.indexOf(activeLineId);
    const nextIdx = curIdx === -1 ? 0 : Math.max(0, Math.min(ids.length - 1, curIdx + step));
    activeLineId = ids[nextIdx];
    render();
    const el = findByData(host, '[data-bank-line]', 'bankLine', activeLineId);
    el?.scrollIntoView?.({ block: 'nearest' });
    return;
  }

  if (!activeLineId || !ids.includes(activeLineId)) return;
  if (event.key === 'Enter' && !event.target.closest?.('button, a, summary')) {
    event.preventDefault();
    openInspector(activeLineId);
    return;
  }
  if (pile !== 'deposits' && (key === 'b' || key === 'p' || key === 't')) {
    const map = { b: 'business', p: 'personal', t: 'transfer' };
    const line = lineById(activeLineId);
    if (!line) return;
    const item = sorted().review.find(it => it.line.id === activeLineId);
    if (!item && isMoneyInLine(line)) return;
    if (item?.cash && key === 'b') return;
    event.preventDefault();
    const as = item?.cash && key === 't' ? 'cash' : map[key];
    const nextIds = ids.filter(id => id !== activeLineId);
    const oldIdx = ids.indexOf(activeLineId);
    answer(activeLineId, as);
    activeLineId = nextIds[Math.min(oldIdx, Math.max(0, nextIds.length - 1))] || '';
    commit();
  }
}

/**
 * What each field on the page does when it changes, tried from the top.
 * @type {Array<[(t: any, event: any) => any, (t: any, event: any) => any]>}
 */
const CHANGES = [
  // What a yes to all leaves out. Only the button's words change, so the tick keeps its place.
  [(t) => t.matches?.('[data-bank-yes-pick]'), (t) => {
    if (t.checked) unticked.delete(t.dataset.bankYesPick); else unticked.add(t.dataset.bankYesPick);
    const card = t.closest('.bm-card') || host;
    const on = card.querySelectorAll('[data-bank-yes-pick]:checked').length;
    const button = card.querySelector('[data-bank-yes-all], [data-bank-sure-all]');
    if (button) { button.textContent = yesLabel(on); button.disabled = !on; }
  }],
  // Row selection checkbox
  [(t) => t.matches?.('[data-bank-select]'), (t) => {
    const id = t.dataset.bankSelect;
    if (t.checked) selectedIds.add(id);
    else selectedIds.delete(id);
    render();
  }],
  [(t) => t.matches?.('[data-bank-select-group]'), (t) => {
    const key = t.dataset.bankSelectGroup;
    const grp = groupReview(sorted().review).find(g => g.key === key);
    if (grp) {
      for (const item of grp.items) {
        if (t.checked) selectedIds.add(item.line.id);
        else selectedIds.delete(item.line.id);
      }
      render();
    }
  }],
  [(t) => t.matches?.('[data-bank-select-all]'), (t) => {
    const ids = visibleRowIdsForCurrentTab(
      filterChargesResult(sorted(), reconciledLineMap(data.reconciliations)),
      filterDepositsResult(computeDeposits(), reconciledLineMap(data.reconciliations)),
      buildRegisterRows(sorted(), computeDeposits(), reconciledLineMap(data.reconciliations)),
    );
    if (t.checked) ids.forEach(id => selectedIds.add(id));
    else ids.forEach(id => selectedIds.delete(id));
    render();
  }],
  // Enterprise toolbar filters & sort
  [(t) => t.matches?.('[data-bank-filter-dir]'), (t) => { filters.dir = t.value; render(); }],
  [(t) => t.matches?.('[data-bank-filter-status]'), (t) => { filters.status = t.value; render(); }],
  [(t) => t.matches?.('[data-bank-hide-personal]'), (t) => { hidePersonal = Boolean(t.checked); render(); }],
  [(t) => t.matches?.('[data-bank-sort]'), (t) => {
    const [col, dir] = String(t.value || 'date-desc').split('-');
    sortState = { col: col || 'date', dir: dir || 'desc' };
    render();
  }],
  // Deposits Other Income category change
  [(t) => t.matches?.('[data-bank-dep-cat]'), async (t) => {
    const id = t.dataset.bankDepCat;
    if (!checkPeriodLock(id)) {
      data.depositCats[id] = { value: t.value, at: Date.now() };
      await save();
    }
  }],
  // Reconciliation check-off & setup changes
  [(t) => t.matches?.('[data-bank-recon-toggle]'), (t) => {
    if (!reconDraft) return;
    const id = String(t.dataset.bankReconToggle);
    const set = new Set((reconDraft.clearedIds || []).map(String));
    if (t.checked) set.add(id); else set.delete(id);
    reconDraft.clearedIds = [...set];
    render();
  }],
  [(t) => t.matches?.('[data-bank-recon-account]'), (t) => {
    reconDraft = null;
    selectedAccount = t.value;
    ensureReconDraft(summarizeAccounts(data.lines, data.reconciliations, data.accountMeta));
    render();
  }],
  [(t) => t.matches?.('[data-bank-recon-kind]') && reconDraft, (t) => { reconDraft.accountKind = t.value; render(); }],
  [(t) => t.matches?.('[data-bank-recon-date]') && reconDraft, (t) => { reconDraft.statementDate = t.value; render(); }],
  [(t) => t.matches?.('[data-bank-recon-opening]') && reconDraft, (t) => { reconDraft.openingBalance = Number(t.value || 0); render(); }],
  [(t) => t.matches?.('[data-bank-recon-ending]') && reconDraft, (t) => { reconDraft.endingBalance = Number(t.value || 0); render(); }],
  // Enterprise rule builder selects & checkboxes
  [(t) => t.matches?.('[data-bank-erule-dir]'), (t) => { ruleDraft.direction = t.value; }],
  [(t) => t.matches?.('[data-bank-erule-logic]'), (t) => { ruleDraft.logic = t.value; }],
  [(t) => t.matches?.('[data-bank-erule-as]'), (t) => { ruleDraft.as = t.value; }],
  [(t) => t.matches?.('[data-bank-erule-cat]'), (t) => { ruleDraft.cat = t.value; }],
  [(t) => t.matches?.('[data-bank-erule-book]'), (t) => { ruleDraft.bookId = t.value; }],
  [(t) => t.matches?.('[data-bank-erule-auto-input]'), (t) => { ruleDraft.auto = t.checked; }],
  [(t) => t.matches?.('[data-bank-erule-cfield]'), (t) => {
    const idx = Number(t.dataset.bankEruleCfield);
    if (ruleDraft.conditions[idx]) {
      ruleDraft.conditions[idx].field = t.value;
      ruleDraft.conditions[idx].op = t.value === 'amount' ? 'equals' : t.value === 'direction' ? 'is' : 'contains';
      ruleDraft.conditions[idx].value = t.value === 'direction' ? 'out' : '';
      delete ruleDraft.conditions[idx].value2;
      render();
    }
  }],
  [(t) => t.matches?.('[data-bank-erule-cop]'), (t) => {
    const idx = Number(t.dataset.bankEruleCop);
    if (ruleDraft.conditions[idx]) { ruleDraft.conditions[idx].op = t.value; render(); }
  }],
  [(t) => t.matches?.('[data-bank-erule-cval]'), (t) => {
    const idx = Number(t.dataset.bankEruleCval);
    if (ruleDraft.conditions[idx]) ruleDraft.conditions[idx].value = t.value;
  }],
  [(t) => t.matches?.('[data-bank-erule-scat]'), (t) => {
    const idx = Number(t.dataset.bankEruleScat);
    if (ruleDraft.splitTemplate[idx]) ruleDraft.splitTemplate[idx].cat = t.value;
  }],
  [(t) => t.matches?.('[data-bank-erule-sbook]'), (t) => {
    const idx = Number(t.dataset.bankEruleSbook);
    if (ruleDraft.splitTemplate[idx]) ruleDraft.splitTemplate[idx].bookId = t.value;
  }],
  // Inspector Multi-split & Find Match changes
  [(t) => t.matches?.('[data-bank-ms-cat]'), (t) => {
    const idx = Number(t.dataset.bankMsCat);
    if (splitDraft[idx]) splitDraft[idx].cat = t.value;
  }],
  [(t) => t.matches?.('[data-bank-ms-book]'), (t) => {
    const idx = Number(t.dataset.bankMsBook);
    if (splitDraft[idx]) splitDraft[idx].bookId = t.value;
  }],
  [(t) => t.matches?.('[data-bank-ms-amt]'), (t) => {
    const idx = Number(t.dataset.bankMsAmt);
    if (splitDraft[idx]) splitDraft[idx].amount = t.value;
    render();
  }],
  [(t) => t.matches?.('[data-bank-match-pick]'), (t) => {
    const cid = String(t.dataset.bankMatchPick);
    if (t.checked) selectedMatchIds.add(cid); else selectedMatchIds.delete(cid);
    render();
  }],
  // Inline Receipt Attachment
  [(t) => t.matches?.('[data-bank-attach-receipt]') && t.files?.length, async (t) => {
    const lineId = t.dataset.bankAttachReceipt;
    const file = t.files[0];
    if (!deps?.attachBankReceiptFile) {
      message = 'Receipt storage is not available yet.';
      render();
      return;
    }
    const link = data.links[lineId];
    const cost = sorted().done.find(item => item.line.id === lineId)?.expense;
    const expenseId = cost ? String(cost.rawId ?? cost.id) : link && link !== 'none' && link !== 'nomatch' ? String(link).split(',')[0] : '';
    const ref = await deps.attachBankReceiptFile({ expenseId, bookId: cost?.bookId || '', bankLine: lineId }, file);
    if (ref) {
      audit('receipt_attach', `Attached receipt to ${lineById(lineId)?.description || lineId}`, { lineId });
      await save();
      message = `Attached ${file.name} to this expense.`;
    } else {
      message = 'File this charge as Business or match it to an expense first so the receipt has a row to attach to.';
    }
    render();
  }],
  [(t) => t.matches?.('[data-bank-file-cat-select]'), async (t) => {
    const id = t.dataset.bankFileCatSelect;
    if (t.value) { pendingCat.set(id, t.value); catFor = ''; answer(id, 'business'); await commit(); }
  }],
  [(t) => t.matches?.('[data-bank-cat]'), (t) => { if (t.value) pendingCat.set(t.dataset.bankCat, t.value); else pendingCat.delete(t.dataset.bankCat); }],
  [(t) => t.matches?.('[data-bank-cat-group]'), (t) => { if (t.value) pendingCat.set(t.dataset.bankCatGroup, t.value); else pendingCat.delete(t.dataset.bankCatGroup); }],
  [(t) => t.matches?.('[data-bank-ask-above]'), async (t) => {
    const n = Math.round(Number(t.value));
    if (Number.isFinite(n) && n >= 0) { data.prefs.main = { askAbove: n, at: Date.now() }; message = `Charges over ${money(n)} are always asked about.`; await save(); render(); }
  }],
  [(t) => t.matches?.('[data-bank-month-account], [data-bank-month-month], [data-bank-month-kind]'), (t) => {
    const accountChanged = t.matches('[data-bank-month-account]');
    readMonthInputs();
    if (accountChanged) { const ms = monthsHeld(data.lines, month.account); if (!ms.includes(month.month)) month.month = ms[0] || month.month; }
    const saved = data.recon[`${month.account}|${month.month}`];
    if (!t.matches('[data-bank-month-kind]')) { month.start = saved?.start ?? ''; month.end = saved?.end ?? ''; if (saved) month.card = !!saved.card; }
    month.result = null;
    render();
  }],
];

async function onChange(event) {
  const t = event.target;

  for (const [pressed, run] of CHANGES) if (pressed(t, event)) return run(t, event);
  const input = event.target.closest('[data-bank-file]');
  if (!input?.files?.length) return;
  const file = input.files[0];
  await run('file', async () => {
    if (file.size > 8 * 1024 * 1024) return 'That file is too large for a statement. Download a shorter period from your bank.';
    const { lines, problem } = parseStatement(await file.text(), { fileName: file.name, currency: 'CAD' });
    if (problem) return problem;
    const before = data.lines.length;
    data.lines = mergeLines(data.lines, lines);
    audit('statement_import', `Imported ${file.name} (${data.lines.length - before} new lines)`);
    await save();
    const added = data.lines.length - before;
    period = 'all';
    shownMonth = '';
    if (!added) return `Every line in ${file.name} was already here.`;
    deps.onBankUpdated?.();
    const fresh = new Set(lines.map(l => l.id));
    const copies = [...bankCopies(data.lines, { answers: data.answers, links: data.links }).keys()].filter(id => fresh.has(id)).length;
    const note = copies ? ` ${copies} of them ${copies === 1 ? 'was' : 'were'} already here from your connected bank, so ${copies === 1 ? 'it is' : 'they are'} set aside as copies and counted once.` : '';
    return `Added ${added} charge${added === 1 ? '' : 's'} from ${file.name}.${note}`;
  });
}

async function commit() {
  judged = null;
  render();
  const saved = await save();
  if (!saved) render();
  noteOpenDeposits();
  const shops = await syncShopSales();
  if (shops) {
    message = [message, shops].filter(Boolean).join(' ');
    render();
  }
  const done = await syncLedger().catch(error => { console.warn('[bank-check] ledger filing', error); return null; });
  if (done && (done.filed || done.removed || done.swapped || done.kept || done.healed || done.labels)) {
    const parts = [];
    if (done.filed) parts.push(`${done.filed} charge${done.filed === 1 ? '' : 's'} filed in your expense ledger`);
    if (done.kept && !/kept as/.test(message)) parts.push(`${done.kept} kept as proof of ${done.kept === 1 ? 'a subscription charge' : 'subscription charges'}`);
    if (done.removed && !/refunded/.test(message)) parts.push(`${done.removed} taken back out of it`);
    if (done.swapped) parts.push(`${done.swapped} bank row${done.swapped === 1 ? '' : 's'} replaced by the receipt you filed`);
    if (done.labels) parts.push(labelsText(done.labels).replace(/\.$/, ''));
    if (done.healed) parts.push(`${done.healed} extra ${done.healed === 1 ? 'copy' : 'copies'} of a bank charge taken out, so each cost is counted once`);
    message = [message, `${parts.join(', ')}.`].filter(Boolean).join(' ');
    render();
  }
}

let filing = false;

async function syncLedger() {
  if (filing || !deps?.fileBankExpense || !deps.saveLedger || (deps.ledgerReady && !deps.ledgerReady())) return null;
  filing = true;
  try {
    let result = sortCharges(sortInput());
    let filed = 0, removed = 0, swapped = 0, kept = 0, healed = 0;
    if ((chargesToFile(result).length || result.done.some(item => item.as === 'subscription' && !item.expense)) && deps.refreshLedger) {
      try {
        const fresh = await deps.refreshLedger();
        if (fresh === false && deps.ledgerReady && !deps.ledgerReady()) return null;
        loadedFor = '';
        await load();
        result = sortCharges(sortInput());
      } catch (error) { console.warn('[bank-check] could not read the latest books', error); }
    }
    for (const { lineId, keep, drop } of bankRowDoubles(ledgerCosts(), data.links)) {
      for (const row of drop) if (deps.removeBankExpense?.(lineId, row.id)) healed++;
      const link = data.links[lineId];
      if (keep.bankLine === lineId && String(link) !== String(keep.id)) setLink(lineId, String(keep.id));
    }
    if (healed) result = sortCharges(sortInput());
    let labels = 0;
    for (const swap of receiptsForFiled({ sorted: result, expenses: ledgerCosts(), links: data.links })) {
      if (!swap.bankExpense) { setLink(swap.line.id, String(swap.receipt.id)); labels++; continue; }
      if (deps.removeBankExpense?.(swap.line.id, swap.bankExpense.id)) {
        setLink(swap.line.id, String(swap.receipt.id));
        if (swap.app) labels++; else swapped++;
      }
    }
    if (swapped || labels) result = sortCharges(sortInput());
    const held = new Set(data.lines.map(l => l && l.id));
    const judged = id => held.has(id) || id in data.gone;
    const business = new Set(result.done.filter(item => item.as === 'business').map(item => item.line.id));
    const bills = result.done.filter(item => item.as === 'subscription');
    const billIds = new Set(bills.map(item => item.line.id));
    for (const [id, link] of Object.entries(data.links)) {
      if (!judged(id) || billIds.has(id) || !link || link === 'none' || link === 'nomatch') continue;
      const row = deps.expenses().find(e => e && String(e.id) === String(link) && e.bankLine === id && e.recurringId);
      const shouldRelease = (id in data.gone) || Boolean(data.refunds?.[id]?.by) || answerOf(data.answers, id) !== 'subscription';
      if (row && shouldRelease && deps.releaseBankFromSubscription?.(id, row.id)) { setLink(id, undefined); removed++; }
    }
    if (deps.keepBankWithSubscription) {
      for (const item of bills) {
        if (item.expense || !item.sub) continue;
        const line = item.line;
        const link = data.links[line.id];
        const filedRow = link && link !== 'none' && link !== 'nomatch' ? deps.expenses().find(e => e && String(e.id) === String(link) && e.bankLine === line.id && !e.recurringId) : null;
        const entry = await deps.keepBankWithSubscription({ line, subId: item.subId });
        if (!entry) { cannotKeep.add(line.id); continue; }
        cannotKeep.delete(line.id);
        if (filedRow && deps.removeBankExpense?.(line.id, filedRow.id)) removed++;
        setLink(line.id, String(entry.id));
        kept++;
      }
    }
    filed = await fileCharges(result, filed);

    const expenses = deps.expenses();
    const copyIds = new Set(result.aside.filter(item => item.as === 'copy').map(item => item.line.id));
    for (const [id, link] of Object.entries(data.links)) {
      if (!judged(id)) continue;
      if (business.has(id) || billIds.has(id) || !link || link === 'none' || link === 'nomatch') continue;
      // A cost filed on a book is found by its row: the answer that named the book is gone once the charge is moved back.
      const isSplitOrBook = String(link).includes(',') || Boolean(data.splits?.[id]?.rows?.length) || Boolean(data.answers?.[id]?.bookId) || ledgerCosts().some(e => e.bookCost && e.bankLine === id);
      if (isSplitOrBook && deps.removeBankSplitExpenses) {
        await deps.removeBankSplitExpenses(id);
        setLink(id, undefined);
        if (copyIds.has(id)) healed++; else removed++;
        continue;
      }
      const row = expenses.find(e => e && String(e.id) === String(link) && e.bankLine === id && !e.recurringId);
      if (row && deps.removeBankExpense?.(id, row.id)) { setLink(id, undefined); if (copyIds.has(id)) healed++; else removed++; }
    }

    // Sync Money-In Other Business Income into TAX_CENTER.businessIncome
    ({ filed, removed } = fileDepositIncome(filed, removed, judged));

    if (filed || removed || swapped || kept || healed || labels) {
      const ledgerOk = await deps.saveLedger();
      const bankOk = await save();
      if (ledgerOk === false) {
        message = [message, 'Expense ledger save failed — your changes stay on this device and will retry on the next save.'].filter(Boolean).join(' ');
      } else if (bankOk === false && !message) {
        message = 'Saved on this device, but cloud sync failed — your changes will retry on the next save.';
      }
      render();
    }
    return { filed, removed, swapped, kept, healed, labels };
  } finally {
    filing = false;
  }
}

/** Puts each charge that should be a cost in the books. */
async function fileCharges(result, filed) {
  for (const item of chargesToFile(result)) {
    const line = item.line;
    const customPayee = item.rule?.payee || '';
    const baseDesc = customPayee || line.description || 'Bank charge';
    const memo = memoTextOf(line.id) || item.rule?.memo || '';
    const ansObj = data.answers?.[line.id] || {};
    const bookId = ansObj.bookId || item.rule?.bookId || '';
    const trip = ansObj.trip || '';

    if (item.multiSplit && item.splitRows?.length && deps.fileBankSplitExpense) {
      const segments = splitChargeEntries(line, item.splitRows, item.category);
      const ids = [];
      for (const seg of segments) {
        const rowDesc = seg.memo ? `${baseDesc} — ${seg.memo}` : (memo ? `${baseDesc} — ${memo}` : baseDesc);
        const entry = await deps.fileBankSplitExpense({
          bankLine: line.id,
          splitId: seg.splitId,
          desc: rowDesc,
          cat: seg.category || 'Other',
          currency: line.currency || 'CAD',
          amount: seg.amount,
          date: line.date,
          paidWith: line.account || bankSourceName(line.source),
          bookId: seg.bookId || '',
          trip: seg.tripId || '',
        });
        if (entry?.id != null) ids.push(String(entry.id));
      }
      if (ids.length) {
        setLink(line.id, ids.join(','));
        filed++;
      }
      continue;
    }

    if ((bookId || trip || memo || customPayee) && deps.fileBankSplitExpense) {
      const descText = memo ? `${baseDesc} — ${memo}` : baseDesc;
      const entry = await deps.fileBankSplitExpense({
        bankLine: line.id,
        desc: item.split ? `${descText} (business part)` : descText,
        cat: item.category || 'Other',
        currency: line.currency || 'CAD',
        amount: item.split ? item.amount : line.amount,
        date: line.date,
        paidWith: line.account || bankSourceName(line.source),
        bookId,
        trip,
      });
      if (entry) { setLink(line.id, String(entry.id)); filed++; }
      continue;
    }

    const desc = line.description || 'Bank charge';
    const entry = await deps.fileBankExpense({
      bankLine: line.id,
      desc: item.split ? `${desc} (business part)` : desc,
      cat: item.category || 'Other',
      currency: line.currency || 'CAD',
      amount: item.split ? item.amount : line.amount,
      date: line.date,
      paidWith: line.account || bankSourceName(line.source),
    });
    if (entry) { setLink(line.id, String(entry.id)); filed++; }
  }
  return filed;
}

/** Keeps the other income found in the deposits in step with the Tax Centre. */
function fileDepositIncome(filed, removed, judged) {
  if (deps.fileBankIncome && deps.bankEnterpriseData) {
    const ent = deps.bankEnterpriseData();
    const filedIncomeList = ent.businessIncome || [];
    const filedIncomeMap = new Map(filedIncomeList.filter(r => r && !r.voided && r.bankLine).map(r => [r.bankLine, r]));
    const allCopyIds = new Set(bankCopies(data.lines, { answers: data.answers, links: data.links }).keys());
    const incomeRows = depositsToFileIncome(data.lines, data.depositAnswers, {
      memos: data.memos,
      categories: data.depositCats,
      filedIds: new Set(filedIncomeMap.keys()),
      copyIds: allCopyIds,
    });
    for (const inc of incomeRows) {
      const entry = deps.fileBankIncome(inc);
      if (entry) filed++;
    }
    for (const [bankLine, incRow] of filedIncomeMap.entries()) {
      if (!judged(bankLine)) continue;
      const ansObj = data.depositAnswers?.[bankLine];
      const ansVal = typeof ansObj === 'string' ? ansObj : (ansObj?.value || ansObj?.as || '');
      if (ansVal !== 'other_income') {
        deps.removeBankIncome?.(bankLine, incRow.id);
        removed++;
      }
    }
  }
  return { filed, removed };
}

function setLink(id, value) {
  if (value === undefined) delete data.links[id]; else data.links[id] = value;
  data.linkTimes[id] = Date.now();
}

function lineById(id) { return data.lines.find(line => line.id === id); }

const findRuleFor = line => findBankRule(data.rules, line);

function answerBill(id, subId) {
  if (checkPeriodLock(id)) return false;
  const line = lineById(id);
  const sub = subscriptions().find(s => s && String(s.id) === String(subId));
  if (!line || !sub) return false;
  data.answers[id] = { as: 'subscription', subId: String(sub.id), at: Date.now() };
  if (data.links[id] === 'none' || data.links[id] === 'nomatch') setLink(id, undefined);
  if (splitOpen === id) splitOpen = '';
  offer = null; madeSub = '';
  message = `${line.description || 'The charge'} is kept as proof of your ${sub.desc || 'subscription'} charge, so it is counted once.`;
  return true;
}

function billFor(id) {
  return sorted().review.find(item => item.line.id === id)?.bill || null;
}

function recordUndoSnapshot(ids, label) {
  const snapshots = snapshotsOf(ids);
  undoEntry = snapshots.length ? { label, snapshots } : null;
}

/** How each of these lines stands now, so it can be put back. A locked one is left out. */
function snapshotsOf(ids) {
  const reconMap = reconciledLineMap(data.reconciliations);
  const snapshots = [];
  const seenRecipients = new Set();
  for (const rawId of ids) {
    const id = String(rawId || '');
    if (!id || reconMap.has(id)) continue;
    const line = lineById(id);
    const recipient = line ? etransferRecipient(line) : '';
    const snap = {
      id,
      hasAnswer: Object.prototype.hasOwnProperty.call(data.answers, id),
      answer: data.answers[id] ? { ...data.answers[id] } : null,
      hasLink: Object.prototype.hasOwnProperty.call(data.links, id),
      link: data.links[id],
      hasSplit: Object.prototype.hasOwnProperty.call(data.splits, id),
      split: data.splits[id] ? { ...data.splits[id], rows: Array.isArray(data.splits[id].rows) ? data.splits[id].rows.map(r => ({ ...r })) : [] } : null,
      hasDepAnswer: Object.prototype.hasOwnProperty.call(data.depositAnswers, id),
      depAnswer: data.depositAnswers[id] ? { ...data.depositAnswers[id] } : null,
      hasDepLink: Object.prototype.hasOwnProperty.call(data.depositLinks, id),
      depLink: data.depositLinks[id] ? { ...data.depositLinks[id] } : null,
      noReceipt: data.noReceipt[id] ? { ...data.noReceipt[id] } : null,
      hasDepCat: Object.prototype.hasOwnProperty.call(data.depositCats, id),
      depCat: data.depositCats[id] ? { ...data.depositCats[id] } : null,
      recipient: '',
      hasWho: false,
      who: null,
    };
    if (recipient && !seenRecipients.has(recipient)) {
      seenRecipients.add(recipient);
      snap.recipient = recipient;
      snap.hasWho = Object.prototype.hasOwnProperty.call(data.who, recipient);
      snap.who = data.who[recipient] ? { ...data.who[recipient] } : null;
    }
    for (const [field, from] of [['combo', data.combos], ['part', data.parts], ['refund', data.refunds]]) snap[field] = from[id] ? { ...from[id] } : null;
    snapshots.push(snap);
  }
  return snapshots;
}

/** Put lines back the way snapshotsOf found them. Returns how many, and how many were locked since. */
function restoreSnapshots(snapshots) {
  const reconMap = reconciledLineMap(data.reconciliations);
  const now = Date.now();
  let restored = 0;
  let skippedLocked = 0;
  for (const s of snapshots) {
    if (reconMap.has(s.id)) { skippedLocked++; continue; }
    data.answers[s.id] = s.hasAnswer && s.answer ? { ...s.answer, at: now } : { as: '', at: now };
    if (s.hasLink && s.link !== undefined) setLink(s.id, s.link);
    else if (data.links[s.id] === 'none' || data.links[s.id] === 'nomatch') setLink(s.id, undefined);
    // Keep any real filed expense link so syncLedger() deletes the ledger row and clears the link itself.
    if (s.hasSplit && s.split) data.splits[s.id] = { ...s.split, at: now };
    else if (data.splits[s.id]?.rows?.length) data.splits[s.id] = { rows: [], at: now };
    if (s.hasDepAnswer && s.depAnswer) data.depositAnswers[s.id] = { ...s.depAnswer, at: now };
    else if (data.depositAnswers[s.id]) data.depositAnswers[s.id] = { value: '', undone: true, at: now };
    if (s.hasDepLink && s.depLink) data.depositLinks[s.id] = { ...s.depLink, at: now };
    else if (data.depositLinks[s.id]) data.depositLinks[s.id] = { id: '', at: now };
    if (s.hasDepCat && s.depCat) data.depositCats[s.id] = { ...s.depCat, at: now };
    if (data.noReceipt[s.id] || s.noReceipt) data.noReceipt[s.id] = { ...(s.noReceipt || {}), at: now };
    if (s.recipient) {
      data.who[s.recipient] = s.hasWho && s.who ? { ...s.who, at: now } : { as: '', at: now };
    }
    for (const [field, to] of /** @type {Array<[string, Record<string, any>]>} */ ([['combo', data.combos], ['part', data.parts], ['refund', data.refunds]])) {
      if (s[field]) to[s.id] = { ...s[field], at: now };
      else if (to[s.id]) to[s.id] = { at: now };
    }
    cannotKeep.delete(s.id);
    restored++;
  }
  return { restored, skippedLocked };
}

async function undoLast() {
  if (undoEntry?.receipt) {
    const { id, where, refs } = undoEntry.receipt;
    const done = await deps.dropFoundReceipt(id, where, refs).catch(() => false);
    if (done) undoEntry = null;
    message = done ? 'The receipt is off that cost again.' : 'Could not take the receipt off. Try again when you are connected.';
    render();
    return;
  }
  if (!undoEntry?.snapshots?.length) return;
  const { snapshots, label } = undoEntry;
  const { restored, skippedLocked } = restoreSnapshots(snapshots);
  undoEntry = null;
  offer = null;
  madeSub = '';
  audit('undo', `Undid: ${label || `${restored} change(s)`}`);
  message = `Undid ${restored === 1 ? 'that change' : `${restored} changes`}${skippedLocked ? ` (${skippedLocked} locked skipped)` : ''}.`;
  await commit();
}

function answer(id, as, bill = billFor(id), cat = pendingCat.get(id) || '') {
  if (checkPeriodLock(id)) return;
  const line = lineById(id);
  if (!line || !HAND_ANSWERS.includes(as) || as === 'split') return;
  if (!inBatchAnswer) recordUndoSnapshot([id], line.description || 'charge');
  const guessed = as === 'business' || as === 'personal' || as === 'transfer' ? guessFor(line, findRuleFor(line)) : null;
  if (as === 'business' && !cat && guessed?.as === 'business') cat = guessed.category || '';
  pendingCat.delete(id);
  if (as === 'business' && bill) {
    answerBill(id, bill.sub.id);
    message = `${line.description || 'This charge'} is your ${bill.sub.desc || 'subscription'} bill, which the subscription already counts. It is kept as that charge’s proof instead of being filed twice. If it is a separate cost, Move it back and press Not this one.`;
    return;
  }
  madeSub = '';
  const now = Date.now();
  data.answers[id] = as === 'business' && cat ? { as, cat, at: now } : { as, at: now };
  if (data.splits?.[id]?.rows?.length) data.splits[id] = { rows: [], at: now };
  if (splitOpen === id) splitOpen = '';
  if (data.links[id] === 'none') setLink(id, undefined);
  offer = null;
  const recipient = etransferRecipient(line);
  if (recipient) {
    data.who[recipient] = { as, at: now };
    message = `Filed as ${ANSWER_WORD[as].toLowerCase()}. E-transfers to ${recipientLabel(recipient)} will be filed the same way from now on. Use Move back to change that.`;
    return;
  }
  message = `${line.description || 'The charge'} filed as ${as === 'business' && cat ? `business, under ${cat}` : ANSWER_WORD[as].toLowerCase()}.`;
  if (as !== 'business' && as !== 'transfer') return;
  const shop = String(line.description || '').trim().slice(0, 40);
  const existing = cleanBankRules(data.rules).find(r => r.match.toLowerCase() === shop.toLowerCase());
  const same = existing && existing.as === as && existing.auto && (as !== 'business' || !cat || existing.cat === cat);
  if (shop.replace(/[^a-z]/gi, '').length >= 2 && !same) {
    offer = { match: shop, as, cat: as === 'business' ? cat : '' };
    const corrected = guessed && (guessed.as !== as || (as === 'business' && cat && guessed.category && guessed.category !== cat));
    if (corrected) message += ' The app guessed differently, so it will learn from this.';
  }
}

function moveBack(id) {
  if (checkPeriodLock(id)) return;
  const line = lineById(id);
  if (!line) return;
  const now = Date.now();
  offer = null;
  if (data.splits?.[id]?.rows?.length) data.splits[id] = { rows: [], at: now };
  const refundId = data.refunds[id]?.by;
  if (refundId) {
    data.refunds[id] = { no: refundId, at: now };
    message = `${line.description || 'The charge'} is no longer marked refunded and is back in your expenses.`;
    return;
  }
  if (bankCopies(data.lines, { answers: data.answers, links: data.links }).has(id)) {
    data.answers[id] = { as: 'review', at: now, notCopy: true };
    message = `${line.description || 'The charge'} is back in To review as a charge of its own.`;
    return;
  }
  const recipient = etransferRecipient(line);
  const own = answerOf(data.answers, id);
  if (data.links[id] === 'none') setLink(id, undefined);
  if (HAND_ANSWERS.includes(own) || own === 'author' || own === 'subscription' || own === 'multi_split') {
    cannotKeep.delete(id);
    data.answers[id] = { as: '', at: now };
    if (recipient && answerOf(data.who, recipient) === own) data.who[recipient] = { as: '', at: now };
    message = `${line.description || 'The charge'} is back in To review.`;
    return;
  }
  if (recipient && answerOf(data.who, recipient)) {
    data.who[recipient] = { as: '', at: now };
    message = `E-transfers to ${recipientLabel(recipient)} are back in To review, and the app will ask about them again.`;
    return;
  }
  data.answers[id] = { as: 'review', at: now };
  message = `${line.description || 'The charge'} is back in To review.`;
}

function answerGroup(key, as) {
  const group = groupReview(sorted().review).find(g => g.key === key);
  if (!group || !HAND_ANSWERS.includes(as) || as === 'split') return;
  const first = group.items[0];
  const cat = as === 'business' ? (pendingCat.get(key) || (first.suggest?.as === 'business' ? first.suggest.category : '') || '') : '';
  pendingCat.delete(key);
  recordUndoSnapshot(group.items.map(item => item.line.id), `${group.items.length} charges from ${group.label || 'shop'}`);
  inBatchAnswer = true;
  try {
    for (const item of group.items) answer(item.line.id, as, item.bill || null, cat);
  } finally {
    inBatchAnswer = false;
  }
  if (first.recipient) return;
  message = `${group.items.length} charges from ${group.label || 'this shop'} filed as ${cat ? `business, under ${cat}` : ANSWER_WORD[as].toLowerCase()}.`;
  const shop = shopWords(first.line.description).slice(0, 40);
  offer = (as === 'business' || as === 'transfer') && shop.replace(/[^a-z]/gi, '').length >= 2 ? { match: shop, as, cat } : null;
}

const splitInput = id => [...host.querySelectorAll('[data-bank-split-amount]')].find(el => el.dataset.bankSplitAmount === id) || null;

function saveSplit(id) {
  if (checkPeriodLock(id)) return false;
  const line = lineById(id);
  const input = splitInput(id);
  const part = Math.round(Number(String(input?.value || '').replace(',', '.')) * 100) / 100;
  if (!line) return false;
  if (!(part > 0 && part < line.amount)) {
    message = `Type the business part: more than zero and less than ${money(line.amount, line.currency)}. If all of it is business, press Business.`;
    render();
    splitInput(id)?.focus();
    return false;
  }
  data.answers[id] = { as: 'split', amount: part, at: Date.now() };
  if (data.links[id] === 'none') setLink(id, undefined);
  splitOpen = ''; offer = null;
  message = `${money(part, line.currency)} of ${line.description || 'the charge'} filed as business. The rest is personal.`;
  return true;
}

async function makeSubscription(id) {
  const series = repeatSeries(data.lines).get(id);
  if (!series || !deps.addSubscriptionFromBank) return;
  if (deps.ledgerReady && !deps.ledgerReady()) { message = 'The Tax Centre is still loading. Try again in a moment.'; render(); return; }
  const record = subscriptionFromSeries(series, { cat: categoryFor(lineById(id)) });
  let sub = null;
  try { sub = await deps.addSubscriptionFromBank(record); } catch (error) { console.warn('[bank-check] subscription', error); }
  if (!sub?.id) { message = 'Could not add the subscription. Check your connection and try again.'; render(); return; }
  const now = Date.now();
  let count = 0;
  for (const lineId of series.ids) {
    if (['personal', 'transfer', 'cash', 'author', 'split'].includes(answerOf(data.answers, lineId)) || reconciledLineMap(data.reconciliations).has(lineId)) continue;
    data.answers[lineId] = { as: 'subscription', subId: String(sub.id), at: now };
    if (data.links[lineId] === 'none' || data.links[lineId] === 'nomatch') setLink(lineId, undefined);
    count++;
  }
  offer = null; madeSub = String(sub.id);
  const how = cadenceWord(sub.frequency || series.cadence).toLowerCase();
  message = sub.existing
    ? `${sub.desc} was already one of your subscriptions. ${count} bank charge${count === 1 ? ' is' : 's are'} now kept as its proof, so each is counted once.`
    : `${sub.desc} is now a subscription in the Tax Centre (${how}, from ${shortDay(series.first)}). ${count} bank charge${count === 1 ? ' is' : 's are'} kept as its proof, so each is counted once.`;
  await commit();
}

async function findReceipt(id) {
  const line = lineById(id);
  if (!line || !deps.findBankReceipt) return;
  const day = offset => new Date(Date.parse(`${line.date}T12:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
  const query = (shopWords(line.description) || line.description || '').split(' ').slice(0, 3).join(' ');
  const opened = await deps.findBankReceipt({ query, from: day(-5), to: day(3) });
  if (!opened) { message = 'Could not open the Gmail finder. Open the Gmail Finder tab and search for the shop there.'; render(); }
}

function readyItems() {
  const result = sorted();
  const rest = result.review.filter(item => !item.bill);
  const extra = extraMatches(result, rest);
  return planReview(rest.filter(item => !extra.usedLines.has(item.line.id)), { history: brain().history, askAbove: askAbove() }).ready;
}

// ── ONE MONTH AT A TIME ──────────────────────────────────────────────────────

const PILE_NOTE = { review: 'Every charge with no answer', done: 'Costs in your books', aside: 'Personal, transfers and cash', deposits: 'Every deposit', register: 'The full list, with search', reconcile: 'Statements, month by month', rules: 'What gets filed by itself' };

const withEveryDate = fn => { everyDate = true; try { return fn(); } finally { everyDate = false; } };

/** Keeps the month on screen while it still has lines; otherwise picks the newest one with something left. */
function openMonth() {
  if (shownMonth && monthsOfLines(data.lines).includes(shownMonth)) return;
  const open = withEveryDate(() => {
    const charges = sorted(), deposits = computeDeposits(charges); // every date, so one sort does for both
    return new Set([...charges.review, ...charges.confirm, ...deposits.ready.filter(r => !r.ans), ...deposits.review].map(x => x.line.id));
  });
  shownMonth = monthToOpen(data.lines, open);
  step = '';
  unticked.clear();
}

function showMonth(month) {
  shownMonth = month;
  step = ''; message = ''; offer = null; madeSub = ''; undoEntry = null; activeLineId = ''; typing = {};
  unticked.clear(); selectedIds.clear();
  render();
  aiTried = false;
  askAiForLeftovers();
}

function monthPlan(charges = sorted(), deposits = computeDeposits(), reconMap = reconciledLineMap(data.reconciliations), copies = new Set(bankCopies(data.lines, { answers: data.answers, links: data.links }).keys())) {
  const rest = charges.review.filter(item => !item.bill);
  const extra = extraMatches(charges, rest);
  const plan = planReview(rest.filter(item => !extra.usedLines.has(item.line.id)), { history: brain().history, askAbove: askAbove() });
  return planMonth({
    month: shownMonth, lines: data.lines, charges, deposits, plan, extra, copies,
    depositAnswers: data.depositAnswers, noReceipt: data.noReceipt, locked: new Set(reconMap.keys()),
    matchedThrough: account => String(latestLockedReconciliation(data.reconciliations, account)?.statementDate || ''),
    auto: autoNow() === 'off' ? null : { verdicts: verdicts(), done: doneByItself() },
  });
}

// ── WHAT THE APP DOES BY ITSELF ──────────────────────────────────────────────
// Everyday costs and exact payments. Two weeks of showing only, then the owner
// chooses. The rules are lib/auto-done.js; this writes them down and takes them back.

let judged = null;     // every open line judged, until something changes
let working = false;

/** 'off' until there is something to try it on. */
function autoNow() {
  const { mode } = autoMode(data.prefs?.auto);
  return mode === 'new' ? 'off' : mode;
}
const booksReady = () => !deps?.ledgerReady || deps.ledgerReady();

function verdicts() {
  if (judged) return judged;
  judged = withEveryDate(() => {
    const charges = sorted();
    const rest = charges.review.filter(item => !item.bill);
    const extra = extraMatches(charges, rest);
    const { books, states } = enterpriseContext();
    return judgeAll({
      charges, deposits: computeDeposits(charges), history: brain().history, limit: askAbove(), lines: data.lines, books, states,
      plan: planReview(rest.filter(item => !extra.usedLines.has(item.line.id)), { history: brain().history, askAbove: askAbove() }),
      depositAnswers: data.depositAnswers, locked: new Set(reconciledLineMap(data.reconciliations).keys()), from: firstTaxMonth(),
    });
  });
  // One it did before and the owner changed is never done again.
  for (const [id, v] of judged) if (v.auto && (data.auto[id]?.done || data.auto[id]?.undone)) judged.set(id, { ...v, auto: false, why: 'You changed this one' });
  return judged;
}

const didNow = () => whatWasDone({ charges: withEveryDate(sorted), answers: data.answers, depositAnswers: data.depositAnswers, depositLinks: data.depositLinks });
const doneByItself = () => (Object.values(data.auto).some(a => a?.done) ? doneForYou(data.auto, didNow(), data.lines) : []);

/** Notes what it would have done, before the owner answers, so the two weeks can be scored. */
function noteTrial(ids) {
  let noted = 0;
  for (const [id, v] of verdicts()) {
    if (!v.auto || data.auto[id]?.said || (ids && !ids.includes(id))) continue;
    data.auto[id] = { said: v.code, at: Date.now() };
    noted++;
  }
  return noted;
}

/** After new lines or a fresh look: does what it may, or notes what it would have done. */
async function keepUp() {
  if (!data.lines.length || !booksReady()) return;
  const { mode } = autoMode(data.prefs?.auto);
  if (mode === 'off') return;
  if (mode === 'on') { await doForYou(); return; }
  if (mode === 'new') data.prefs.auto = { startedOn: localDay(), at: Date.now() };
  if (noteTrial() || mode === 'new') await save();
  render();
}

/** Files and marks what it is sure of. A payment that could not be marked goes back to the questions. */
async function doForYou() {
  if (working || filing || autoNow() !== 'on' || !booksReady()) return;
  const list = [...verdicts().values()].filter(v => v.auto);
  if (!list.length) return;
  working = true;
  try {
    const at = Date.now();
    for (const y of list) {
      const { id } = y;
      const [what] = yesWords(y);
      writeYes(y, at);
      data.auto[id] = {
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
      if (marks && deps.payShopSales && !data.shopPaid[id]?.rows?.length) putBack(id);
    }
    await syncLedger().catch(error => console.warn('[bank-check] ledger filing', error));
    await addReceiptsFor(list.filter(y => y.kind === 'charge').map(y => y.id));
    await save();
  } finally { working = false; }
  render();
}

/** The emailed receipt of a cost it filed goes with it. */
async function addReceiptsFor(ids) {
  if (!ids.length || !deps.addFoundReceipt) return;
  const rows = missingReceipts(withEveryDate(sorted).done, data.noReceipt).filter(r => ids.includes(r.id));
  for (const [id, found] of foundFor(rows)) {
    const where = costOf(rows.find(r => r.id === id));
    const refs = await deps.addFoundReceipt(found.id, where).catch(() => null);
    if (refs && data.auto[id]) data.auto[id] = { ...data.auto[id], receipt: { id: found.id, where, refs }, at: Date.now() };
  }
}

/** Unanswered again, and never done by itself again. */
function putBack(id) {
  const at = Date.now();
  if (isMoneyInLine(lineById(id))) {
    data.depositAnswers[id] = { value: '', at };
    data.depositLinks[id] = { id: '', at };
  } else data.answers[id] = { as: 'review', at };
  data.auto[id] = { undone: true, at };
}

async function undoByItself(id) {
  const a = data.auto[id];
  if (!a?.done || checkPeriodLock(id)) return;
  if (a.receipt && !(await Promise.resolve(deps.dropFoundReceipt?.(a.receipt.id, a.receipt.where, a.receipt.refs)).catch(() => false))) {
    message = 'Could not take the receipt off that cost. Try again when you are connected.';
    render();
    return;
  }
  putBack(id);
  audit('undo', `Undid what the app did: ${a.name}`, { lineId: id });
  message = `${a.name} is under Tell me now.`; offer = null; undoEntry = null;
  await commit();
}

async function setAuto(choice) {
  if (choice !== 'on' && choice !== 'off') return;
  data.prefs.auto = { ...data.prefs.auto, choice, at: Date.now() };
  message = choice === 'on' ? 'The app does these for you from now on. Each one has an Undo.' : 'The app asks you about every line.';
  offer = null; undoEntry = null; step = '';
  await save();
  render();
  await doForYou();
}

/** New bank lines came in while another page is open. Nothing is drawn. */
async function doForYouQuietly(dependencies) {
  deps ||= dependencies;
  if (!deps.publisher?.()) return;
  await load();
  payouts = readPayouts();
  await explainPayouts();
  await keepUp();
}

function renderMonthView(view, { charges, deposits, reconMap }) {
  view.closed = monthClosed(view, data.reconciliations);
  // A step picked by hand gives way to the next one once it is finished.
  if (step && step === doneAt.step && doneAt.count > 0 && !stepCount(view, step)) step = '';
  const active = step || firstStep(view);
  doneAt = { step: active, count: stepCount(view, active) };
  const mode = autoNow();
  const currency = baseCurrency();
  if (view.closed && !step) return renderGlance(view, monthGlance(view, charges, deposits), { name: monthTitle(shownMonth), currency, canOpen: Boolean(deps.openTaxes) });
  const canFind = Boolean(deps.findBankReceipt);
  const found = foundFor(view.receipts);
  let body;
  if (active === 'yes') {
    const side = [renderTellPreview(named(view)), renderReceipts(view, { canFind, currency, found, adding })].filter(Boolean);
    body = `${renderYes(view, unticked, mode)}${side.length ? `<div class="bm-two">${side.join('')}</div>` : ''}`;
  } else if (active === 'tell') body = renderTell(view, charges, deposits, reconMap);
  else if (active === 'receipts') body = renderReceipts(view, { all: true, canFind, currency, found, adding });
  else body = renderStatements(view, monthNeeds(view) === 'balance' ? typing : null);
  const stuck = stripeProblem === 'permission' && deposits.all.some(r => r.proc?.processor === 'stripe' && !r.ans);
  const choice = mode === 'choose' ? renderChoice(trialResult(data.auto, didNow())) : '';
  return `${monthSteps(view, active, currency, mode)}${choice}${body}${stuck ? renderStripeAsk() : ''}`;
}

let doneAt = { step: '', count: 0 };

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
    deposits: { ...none, ready, review, all: [...ready, ...review] }, currency: baseCurrency(), memos: data.memos, depositCats: data.depositCats,
    reconciledMap: reconMap, selectedIds, openMenuId, activeLineId,
  }) : '';
  const why = new Map(view.tell.ask.filter(x => x.why).map(x => [x.line.id, x.why]));
  return `${renderSure(view.tell.sure, unticked)}${money}${renderReview(left, { inMonth: true, why })}`;
}

/** Everything ticked in step one, written down together so one Undo takes it all back. */
async function sayYes(which = 'yes') {
  const now = Date.now();
  const view = monthPlan();
  const list = (which === 'sure' ? view.tell.sure : view.yes).filter(y => !unticked.has(y.id));
  if (!list.length) return;
  if (which === 'yes' && autoNow() !== 'off') noteTrial(list.map(y => y.id));
  recordUndoSnapshot(list.flatMap(y => [y.id, y.charge?.id, y.row?.hint?.chargeId]).filter(Boolean), `yes to ${list.length}`);
  for (const y of list) writeYes(y, now);
  audit('yes_all', `Said yes to ${list.length} line(s) in ${monthTitle(shownMonth)}`);
  message = `${list.length} line${list.length === 1 ? '' : 's'} sorted.`; offer = null; madeSub = '';
  await commit();
}

/** What a yes to this line means, written down. */
function writeYes(y, now) {
  const { id } = y;
  if (y.kind === 'author') data.answers[id] = { as: 'author', books: y.books, at: now };
  else if (y.kind === 'refund') data.refunds[y.charge.id] = { by: id, at: now };
  else if (y.kind === 'charge') {
    const { as, category } = y.item.suggest;
    data.answers[id] = as === 'business' && category ? { as, cat: category, at: now } : { as, at: now };
  } else if (y.kind === 'match') {
    const m = y.row.bestMatch;
    data.depositAnswers[id] = { value: m.answer || 'payout', at: now };
    data.depositLinks[id] = { id: m.id, ids: matchedIds(m), label: m.label, pay: true, inv: true, at: now };
  } else {
    const { answer: value, cat, chargeId } = y.row.hint;
    data.depositAnswers[id] = { value, at: now };
    if (value === 'other_income') data.depositCats[id] = { value: cat || 'Other Business Income', at: now };
    if (chargeId) data.refunds[chargeId] = { by: id, at: now };
  }
}

/** Out of the sure list, and asked about in step two. */
async function notThis(id) {
  if (checkPeriodLock(id)) return;
  const view = monthPlan();
  const y = [...view.yes, ...view.tell.sure].find(x => x.id === id);
  if (!y) return;
  if (autoNow() !== 'off') noteTrial([id]);
  const at = Date.now();
  recordUndoSnapshot([id, y.charge?.id].filter(Boolean), y.name);
  if (y.kind === 'charge' || y.kind === 'author') data.answers[id] = { as: 'review', at };
  else {
    if (y.kind === 'refund') data.refunds[y.charge.id] = { no: id, at };
    data.depositAnswers[id] = { value: '', at };
  }
  unticked.delete(id);
  message = `${y.name} is under Tell me now.`; offer = null;
  await commit();
}

// ── A RECEIPT THE GMAIL FINDER ALREADY READ ──────────────────────────────────

let adding = '';   // the line whose receipt is being saved

const foundFor = rows => deps.foundReceiptsFor?.(rows, id => data.noReceipt[id]?.not || []) || new Map();
const costOf = row => ({ expenseId: String(row.expense.rawId ?? row.expense.id), bookId: row.expense.bookId || '', bankLine: row.id });

async function addFound(id) {
  const row = monthPlan().receipts.find(r => r.id === id);
  const found = row && foundFor([row]).get(id);
  if (!found || adding) return;
  adding = id; message = ''; offer = null; undoEntry = null;
  render();
  const where = costOf(row);
  let refs = null, problem = '';
  try { refs = await deps.addFoundReceipt(found.id, where); } catch (error) { problem = error.message; }
  adding = '';
  if (refs) {
    message = `The receipt from ${found.vendor} is on that cost.`;
    undoEntry = { label: 'receipt added', receipt: { id: found.id, where, refs } };
    audit('receipt_attach', `Attached the emailed receipt to ${row.name}`, { lineId: id });
    await save();
  } else message = problem || 'Could not add that receipt. Check your connection and try again.';
  render();
}

async function notThisReceipt(id) {
  const row = monthPlan().receipts.find(r => r.id === id);
  const found = row && foundFor([row]).get(id);
  if (!found) return;
  recordUndoSnapshot([id], 'not that receipt');
  data.noReceipt[id] = { not: [...(data.noReceipt[id]?.not || []), found.id].slice(-20), at: Date.now() };
  message = 'That email won’t be offered for this cost again.'; offer = null;
  await commit();
}

/** How many deposits each month still has open, kept for the To-do list. */
function noteOpenDeposits() {
  try {
    const { ready, review } = withEveryDate(() => computeDeposits());
    const open = {};
    for (const { line } of [...ready.filter(r => !r.ans), ...review]) open[monthOfLine(line)] = (open[monthOfLine(line)] || 0) + 1;
    writeJson(`${OPEN_DEPOSITS_KEY}:${uidOf()}`, open);
  } catch (error) { console.warn('[bank-check] open deposits', error); }
}

async function findAllReceipts() {
  const { receipts: missing, from, to } = monthPlan();
  const found = foundFor(missing);
  const receipts = missing.filter(r => !found.has(r.id));
  const shops = [...new Set(receipts.map(r => (shopWords(r.line.description) || r.name).split(' ').slice(0, 2).join(' ')).filter(Boolean))].slice(0, 20);
  const near = (iso, days) => new Date(Date.parse(`${iso}T12:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
  const opened = await deps.findBankReceipt({ query: `{${shops.map(s => `"${s.replace(/["{}]/g, '')}"`).join(' ')}}`, from: near(from, -5), to: near(to, 3) });
  if (!opened) { message = 'Could not open the Gmail finder. Open the Gmail Finder tab and search for the shop there.'; render(); }
}

// ── THE LAST NUMBER ──────────────────────────────────────────────────────────

let typing = {};   // account → what is typed, and what the check said

async function checkMonthBalance(account) {
  const view = monthPlan();
  if (monthNeeds(view) !== 'balance') { render(); return; }
  const t = typing[account] = { ...typing[account], say: '', wrong: '', lines: [], compare: false };
  const copies = new Set(bankCopies(data.lines, { answers: data.answers, links: data.links }).keys());
  const out = checkBalance({ month: shownMonth, account, lines: data.lines, closing: t.closing, opening: t.opening, reconciliations: data.reconciliations, accountMeta: data.accountMeta, copies });
  if (out.status === 'closed') {
    const { recon } = out;
    data.reconciliations[recon.id] = recon;
    audit('recon_lock', `Locked ${recon.account} reconciliation through ${recon.statementDate} (${money(recon.endingBalance, baseCurrency())})`, { account, reconId: recon.id });
    delete typing[account];
    offer = null; undoEntry = null; step = '';
    judged = null;
    await save();
    const left = monthPlan().accountsOpen;
    message = left ? `${account} matches. ${left === 1 ? 'One more number' : `${left} more numbers`} to go.` : '';
    render();
    return;
  }
  if (out.status === 'off') {
    t.say = `The app has ${money(Math.abs(fromCents(out.differenceCents)), baseCurrency())} ${out.differenceCents > 0 ? 'less' : 'more'} than the statement.`;
    t.lines = linesToCheck({ month: shownMonth, account, lines: data.lines, differenceCents: out.differenceCents, accountOf })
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
  host.querySelector('[data-bank-balance][aria-invalid="true"]')?.focus();
}

async function reopenMonth() {
  const locks = monthLocks(monthPlan(), data.reconciliations);
  const name = monthTitle(shownMonth);
  if (!locks.length || (deps.confirm && !await deps.confirm(`Its lines can be changed again. You type the closing balance${locks.length === 1 ? '' : 's'} once more to close it.`, { title: `Reopen ${name}?`, okText: `Reopen ${name}` }))) return;
  for (const rec of locks) {
    data.reconciliations[rec.id] = reopenReconciliation(rec, 'Owner reopened');
    audit('recon_reopen', `Reopened reconciliation ${rec.account} (${rec.statementDate})`, { account: rec.account, reconId: rec.id });
  }
  step = ''; offer = null; undoEntry = null; judged = null;
  message = `${name} is open again.`;
  await save();
  render();
}

function matchStatement(account) {
  selectedAccount = account;
  reconDraft = null;
  pile = 'reconcile';
  message = '';
  const { to } = monthBounds(shownMonth);
  const draft = ensureReconDraft(summarizeAccounts(data.lines, data.reconciliations, data.accountMeta));
  if (draft && !draft.id) draft.statementDate = to;
  render();
}

// ── WHAT STRIPE SAYS IS IN EACH PAYOUT ───────────────────────────────────────

const PAYOUT_KEY = 'lyrical-bank-payouts-v1';
const stripeDeposits = () => data.lines.filter(l => isMoneyInLine(l) && detectProcessorPayout(l)?.processor === 'stripe');

function readPayouts() {
  return readJson(`${PAYOUT_KEY}:${uidOf()}`, []);
}

/** Asks once for each deposit still open. What Stripe said is kept on this device: a paid payout never changes. */
async function explainPayouts() {
  const open = stripeDeposits().filter(l => !data.depositAnswers[l.id]?.value);
  if (!open.length || !deps?.stripeKey || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
  const uid = uidOf();
  const key = await Promise.resolve(deps.stripeKey()).catch(() => '');
  if (!key) return;
  const got = await askStripe(open, { key, known: payouts });
  if (uid !== uidOf()) return;
  const changed = got.payouts.length !== payouts.length || got.problem !== stripeProblem;
  payouts = got.payouts.slice(-400);
  stripeProblem = got.problem;
  writeJson(`${PAYOUT_KEY}:${uid}`, payouts);
  if (changed && !filing) render();
}

// ── A SHOP'S PAYMENT MARKS ITS SALES PAID ────────────────────────────────────

/** What a yes stands for: the shop's sales or the invoices a deposit pays, or what an author is owed. None once that yes is taken back. */
function salesPaidBy(depositId) {
  if (answerOf(data.answers, depositId) === 'author') return (data.answers[depositId].books || []).map(b => `author:${b.bookId}:${b.cents}`);
  const link = data.depositLinks[depositId];
  if (!link?.pay || answerOfDeposit(depositId) !== 'consignment') return [];
  const ids = matchedIds(link), sales = ids.filter(id => id.startsWith('consale:'));
  // Only a yes given since invoices could be marked from here.
  return sales.length || !link.inv ? sales : ids.filter(id => id.startsWith('inv:'));
}
const answerOfDeposit = id => data.depositAnswers[id]?.value || '';

/** Brings the shops' sales into step with the answers, however an answer came or went. One run at a time, and safe to run again. */
let shopSalesRun = null;
function syncShopSales() {
  shopSalesRun = (shopSalesRun || Promise.resolve()).then(markShopSales).catch(error => { console.warn('[bank-check] shop sales', error); return ''; });
  return shopSalesRun;
}

async function markShopSales() {
  if (!deps?.payShopSales) return '';
  const paid = { consale: 0, inv: 0, author: 0 }, owed = { ...paid };
  let stuck = 0, changed = false;
  const count = (into, rows) => { for (const r of rows || []) into[String(r.id).split(':')[0]]++; };
  const authors = Object.keys(data.answers).filter(id => answerOf(data.answers, id) === 'author');
  for (const id of new Set([...Object.keys(data.depositLinks), ...authors, ...Object.keys(data.shopPaid)])) {
    const want = salesPaidBy(id);
    const key = want.join('+');
    const had = data.shopPaid[id];
    if ((had?.key || '') === key) continue;
    if (had?.rows?.length) {
      const back = await deps.oweShopSales(had.rows);
      count(owed, had.rows.slice(0, back));
      stuck += had.rows.length - back;
    }
    const rows = want.length ? await (want[0].startsWith('consale:') ? deps.payShopSales(want) : deps.payShopSales(want, lineById(id))) : [];
    // Not on this device yet: the next save tries again.
    data.shopPaid[id] = { key: rows ? key : '', rows: rows || [], at: Date.now() };
    count(paid, rows);
    changed = true;
  }
  if (changed) await save();
  const many = (n, one, more) => (n ? `${n} ${n === 1 ? one : more}` : '');
  return [
    many(paid.consale, 'consignment sale marked paid by the shop.', 'consignment sales marked paid by the shop.'),
    many(paid.inv, 'invoice marked paid.', 'invoices marked paid.'), many(paid.author, 'author payment recorded.', 'author payments recorded.'),
    many(owed.consale, 'consignment sale is owed by the shop again.', 'consignment sales are owed by the shop again.'),
    many(owed.inv, 'invoice is unpaid again.', 'invoices are unpaid again.'), many(owed.author, 'author payment taken back.', 'author payments taken back.'),
    many(stuck, 'had changed since, so it was left as it is.', 'had changed since, so they were left as they are.'),
  ].filter(Boolean).join(' ');
}

async function askAiForLeftovers(force = false) {
  if (aiBusy || (aiTried && !force) || !deps?.readAi || !deps.hasAppAi?.() || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
  const list = categories();
  if (!list.length || !data.lines.length) return;
  const result = sorted();
  const shops = new Map();
  for (const item of result.review) {
    if (item.bill || item.cash || item.recipient || data.ai[item.line.id]) continue;
    if (item.suggest && !(item.suggest.level === 'guess' && item.suggest.by === 'words')) continue;
    const key = shopKey(item.line) || item.line.id;
    if (!shops.has(key)) shops.set(key, []);
    shops.get(key).push(item.line);
  }
  if (!shops.size) { if (force) { aiNote = 'Every charge already has a guess.'; render(); } return; }
  aiTried = true; aiBusy = true; render();
  const groups = [...shops.values()].slice(0, AI_BATCH);
  const asked = groups.map(g => g[0]);
  try {
    const out = await deps.readAi([{ text: bankAiPrompt(asked, { categories: list, examples: aiExamples(brain().history) }) }], { schema: bankAiSchema(list), maxOutputTokens: 4096 });
    const found = readBankAi(out?.text ?? out, asked, list);
    const now = Date.now();
    let n = 0;
    for (const group of groups) {
      const g = found[group[0].id];
      if (!g) continue;
      for (const line of group) { data.ai[line.id] = { ...g, at: now }; n++; }
    }
    aiNote = n ? `AI guessed ${n} charge${n === 1 ? '' : 's'}. They are marked “A guess”: check each one before you answer.` : 'The AI had no guess for these charges.';
    await save();
  } catch (error) {
    console.warn('[bank-check] AI guess', error);
    aiNote = `The AI could not guess right now${error?.message ? ` (${String(error.message).slice(0, 120)})` : ''}. Your rules and past answers still work.`;
  } finally {
    aiBusy = false;
    render();
  }
}

function openInspector(id, initialTab = 'details') {
  const line = lineById(id);
  if (!line) return;
  inspectLineId = id;
  inspectTab = isMoneyInLine(line) && initialTab === 'split' ? 'details' : initialTab;
  matchQuery = '';
  selectedMatchIds = new Set();
  const existing = data.splits?.[id]?.rows;
  if (Array.isArray(existing) && existing.length >= 2) {
    splitDraft = existing.map(r => ({ ...r, amount: Number(r.amount).toFixed(2) }));
  } else {
    const cents = Math.abs(toCents(line.amount));
    const half = Math.floor(cents / 2);
    const rem = cents - half;
    const cat = data.answers?.[id]?.cat || categoryFor(line) || 'Other';
    splitDraft = [
      { cat, bookId: '', tripId: '', memo: '', amount: (half / 100).toFixed(2) },
      { cat: 'Personal', bookId: '', tripId: '', memo: '', amount: (rem / 100).toFixed(2) },
    ];
  }
  render();
}

function monthForm() {
  const accounts = accountsHeld(data.lines);
  if (!accounts.length) return null;
  if (!month || !accounts.some(a => a.key === month.account)) {
    const first = accounts[0];
    const months = monthsHeld(data.lines, first.key);
    const thisMonth = localDay().slice(0, 7);
    const pick = months.find(m => m < thisMonth) || months[0] || thisMonth;
    const saved = data.recon[`${first.key}|${pick}`];
    month = { account: first.key, month: pick, card: saved ? !!saved.card : first.card, start: saved?.start ?? '', end: saved?.end ?? '', result: null };
  }
  return { accounts, months: monthsHeld(data.lines, month.account) };
}

const monthName = ym => {
  const t = new Date(`${ym}-15T12:00:00`);
  return Number.isNaN(t.getTime()) ? ym : t.toLocaleDateString('en-CA', { month: 'long', year: 'numeric' });
};

function readMonthInputs() {
  if (!month || !host) return;
  const val = sel => host.querySelector(sel)?.value;
  const acct = val('[data-bank-month-account]'); if (acct) month.account = acct;
  const ym = val('[data-bank-month-month]'); if (ym) month.month = ym;
  const kind = val('[data-bank-month-kind]'); if (kind) month.card = kind === 'card';
  month.start = val('[data-bank-month-start]') ?? month.start;
  month.end = val('[data-bank-month-end]') ?? month.end;
}

async function runMonthCheck() {
  readMonthInputs();
  if (!month) return;
  const start = Number(String(month.start).replace(/[$,\s]/g, ''));
  const end = Number(String(month.end).replace(/[$,\s]/g, ''));
  if (String(month.start).trim() === '' || String(month.end).trim() === '' || !Number.isFinite(start) || !Number.isFinite(end)) {
    month.result = { problem: 'Type the opening and closing balance from your statement.' };
    render(); return;
  }
  const result = sorted();
  const open = new Set([...result.review, ...result.confirm].map(item => item.line.id));
  const copies = bankCopies(data.lines, { answers: data.answers, links: data.links });
  month.result = monthCheck(data.lines, { account: month.account, month: month.month, start, end, card: month.card }, { copies, open });
  data.recon[`${month.account}|${month.month}`] = { start, end, card: month.card, adds: month.result.adds, at: Date.now() };
  monthOpen = true;
  await save();
  render();
}

function monthResult(r, currency = 'CAD') {
  if (!r) return '';
  if (r.problem) return `<p class="bank-month-result bank-month-result--warn" role="status">${esc(r.problem)}</p>`;
  const name = monthName(month.month);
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

function renderMonth() {
  const form = monthForm();
  if (!form) return '';
  const { accounts, months } = form;
  const checked = Object.entries(data.recon).filter(([, v]) => v && v.adds).map(([k]) => k);
  const acctName = key => accounts.find(a => a.key === key)?.name || 'Account';
  const done = checked.slice(-6).reverse().map(k => { const [a, m] = [k.slice(0, k.lastIndexOf('|')), k.slice(k.lastIndexOf('|') + 1)]; return `${monthName(m)} · ${acctName(a)}`; });
  return `<details class="finder-failures bank-list bank-month" ${monthOpen ? 'open' : ''}>
    <summary><span class="finder-failures-sum">Month check</span><span class="finder-failures-hint">${done.length ? `✓ ${esc(done[0])}${done.length > 1 ? ` and ${done.length - 1} more` : ''}` : 'Does each month add up to your statement?'}</span></summary>
    <div class="bank-month-body">
      <p class="finder-note">Type the opening and closing balance from your statement. The app checks the charges it holds add up to the same change, and points at what is off.</p>
      <div class="bank-month-form">
        <label class="bank-rule-field"><span>Account</span><select data-bank-month-account>${accounts.map(a => `<option value="${esc(a.key)}"${a.key === month.account ? ' selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>
        <label class="bank-rule-field"><span>Month</span><select data-bank-month-month>${months.map(m => `<option value="${esc(m)}"${m === month.month ? ' selected' : ''}>${esc(monthName(m))}</option>`).join('')}</select></label>
        <label class="bank-rule-field"><span>Kind</span><select data-bank-month-kind><option value="bank"${month.card ? '' : ' selected'}>Bank account</option><option value="card"${month.card ? ' selected' : ''}>Credit card</option></select></label>
        <label class="bank-rule-field"><span>${month.card ? 'Owing at the start' : 'Opening balance'}</span><input type="text" inputmode="decimal" data-bank-month-start value="${esc(String(month.start ?? ''))}" placeholder="0.00" autocomplete="off"></label>
        <label class="bank-rule-field"><span>${month.card ? 'Owing at the end' : 'Closing balance'}</span><input type="text" inputmode="decimal" data-bank-month-end value="${esc(String(month.end ?? ''))}" placeholder="0.00" autocomplete="off"></label>
        <button type="button" class="btn gold" data-bank-month-check>Check ${esc(monthName(month.month).split(' ')[0])}</button>
      </div>
      ${monthResult(month.result)}
      <p class="finder-note">Charges still pending at the bank are counted once they post.</p>
    </div>
  </details>`;
}

function triggerCsvDownload(csvText, filename) {
  downloadBlob(new Blob(['\uFEFF' + csvText], { type: 'text/csv;charset=utf-8' }), filename);
}

function openPrintReport(html) {
  try {
    const win = typeof window.open === 'function' ? window.open('', '_blank', 'noopener,noreferrer') : null;
    if (win?.document) {
      win.document.open();
      win.document.write(html);
      win.document.close();
      win.focus?.();
      win.print?.();
      return true;
    }
  } catch { /* fallback below */ }
  downloadBlob(new Blob([html], { type: 'text/html;charset=utf-8' }), `reconciliation-${reconDraft?.statementDate || 'report'}.html`);
  return true;
}

/**
 * What each button on the page does: whether it is this one, and what to do. Tried from the top.
 * @type {Array<[(ds: any, target: any, event: any) => any, (ds: any, target: any, event: any) => any]>}
 */
const CLICKS = [
  [(ds) => 'bankUndoLast' in ds, async () => { await undoLast(); }],
  [(ds) => 'bankFiltersToggle' in ds, () => { filtersOpen = !filtersOpen; render(); }],
  [(ds) => 'bankGroupToggle' in ds, () => { groupShops = !groupShops; render(); }],
  [(ds) => 'bankReadyToggle' in ds, () => { readyExpanded = !readyExpanded; render(); }],
  [(ds) => ds.bankPeriod, (ds) => { period = ds.bankPeriod; selectedIds.clear(); openMenuId = ''; render(); }],
  [(ds) => ds.bankStep, (ds) => { step = ds.bankStep; render(); }],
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
    data.noReceipt[id] = { ...data.noReceipt[id], none: true, at: Date.now() };
    message = `${prettyShop(lineById(id)?.description) || 'That cost'} is off the list. It stays in your books without a receipt.`;
    offer = null;
    await commit();
  }],
  [(ds) => 'bankFindAll' in ds, async () => { await findAllReceipts(); }],
  [(ds) => ds.bankMonthMatch, (ds) => { matchStatement(ds.bankMonthMatch); }],
  [(ds) => ds.bankBalanceCheck, async (ds) => { await checkMonthBalance(ds.bankBalanceCheck); }],
  [(ds) => 'bankReopenMonth' in ds, async () => { await reopenMonth(); }],
  [(ds) => 'bankTaxes' in ds, () => { deps.openTaxes(); }],
  [(ds) => ds.bankPile, (ds) => { selectedIds.clear(); pile = ds.bankPile; message = ''; offer = null; madeSub = ''; undoEntry = null; openMenuId = ''; activeLineId = ''; render(); }],
  // Account cards & Opening Balance editor
  [(ds) => 'bankAccountCard' in ds, (ds) => {
    selectedAccount = ds.bankAccountCard || '';
    reconDraft = null;
    selectedIds.clear();
    render();
  }],
  [(ds) => ds.bankOpeningOpen, (ds) => {
    openingEditFor = openingEditFor === ds.bankOpeningOpen ? '' : ds.bankOpeningOpen;
    render();
  }],
  [(ds) => 'bankOpeningCancel' in ds, () => { openingEditFor = ''; render(); }],
  [(ds) => ds.bankOpeningSave, async (ds) => {
    const acc = ds.bankOpeningSave;
    const bal = Number(host.querySelector('[data-bank-opening-balance]')?.value || 0);
    const dt = String(host.querySelector('[data-bank-opening-date]')?.value || '').trim();
    const kind = String(host.querySelector('[data-bank-opening-kind]')?.value || 'checking');
    if (!Number.isFinite(bal)) { message = 'Enter a valid opening balance.'; render(); return; }
    data.accountMeta[acc] = {
      openingBalance: Math.round(bal * 100) / 100,
      openingDate: dt,
      kind: kind === 'credit' ? 'credit' : 'checking',
      at: Date.now(),
    };
    openingEditFor = '';
    reconDraft = null;
    audit('opening_balance', `Updated opening balance for ${acc} to ${money(bal, baseCurrency())}`, { account: acc });
    if (await save()) message = `Saved opening balance for ${acc}.`;
    render();
  }],
  [(ds) => ds.bankReconJump, (ds) => {
    selectedAccount = ds.bankReconJump;
    reconDraft = null;
    pile = 'reconcile';
    render();
  }],
  // Enterprise Toolbar actions
  [(ds) => 'bankFilterClear' in ds, () => {
    filters = { search: '', dir: 'all', status: 'all', minAmt: '', maxAmt: '' };
    sortState = { col: 'date', dir: 'desc' };
    selectedAccount = '';
    hidePersonal = false;
    render();
  }],
  [(ds) => 'bankSweepPersonal' in ds, async () => {
    const reconMap = reconciledLineMap(data.reconciliations);
    const filteredOut = filterChargesResult(sorted(), reconMap);
    const rest0 = filteredOut.review.filter(item => !item.bill);
    const extra = extraMatches(filteredOut, rest0);
    const plan = planReview(rest0.filter(item => !extra.usedLines.has(item.line.id)), { history: brain().history, askAbove: askAbove() });
    const { likelyPersonal } = splitPersonalFirst(plan.ask);
    const ids = likelyPersonal.map(item => item.line.id);
    if (!ids.length) return;
    recordUndoSnapshot(ids, `Mark ${ids.length} as Personal`);
    const now = Date.now();
    let count = 0;
    for (const id of ids) {
      if (reconMap.has(String(id))) continue;
      data.answers[id] = { as: 'personal', at: now };
      if (data.links[id] === 'none') setLink(id, undefined);
      count++;
    }
    offer = null;
    madeSub = '';
    audit('sweep_personal', `Marked ${count} charge(s) as personal`);
    message = `Marked ${count} charge${count === 1 ? '' : 's'} as personal.`;
    await commit();
  }],
  [(ds) => 'bankDepSweepPersonal' in ds, async () => {
    const reconMap = reconciledLineMap(data.reconciliations);
    const filteredDep = filterDepositsResult(computeDeposits(), reconMap);
    const ids = filteredDep.review.map(r => r.line.id);
    if (!ids.length) return;
    recordUndoSnapshot(ids, `Mark ${ids.length} deposits as Personal`);
    const now = Date.now();
    let count = 0;
    for (const id of ids) {
      if (reconMap.has(String(id))) continue;
      data.depositAnswers[id] = { value: 'skip', at: now };
      count++;
    }
    offer = null;
    audit('dep_sweep_personal', `Marked ${count} deposit(s) as personal`);
    message = `Marked ${count} deposit${count === 1 ? '' : 's'} as personal.`;
    await commit();
  }],
  [(ds) => 'bankAuditToggle' in ds, () => { showAudit = !showAudit; render(); }],
  [(ds) => ds.bankSortCol, (ds) => {
    const col = ds.bankSortCol;
    sortState = sortState.col === col
      ? { col, dir: sortState.dir === 'asc' ? 'desc' : 'asc' }
      : { col, dir: col === 'payee' ? 'asc' : 'desc' };
    render();
  }],
  [(ds) => 'bankExportCsv' in ds || 'bankExportSelected' in ds, (ds) => {
    const reconMap = reconciledLineMap(data.reconciliations);
    const rows = buildRegisterRows(sorted(), computeDeposits(), reconMap)
      .filter(r => !('bankExportSelected' in ds) || selectedIds.has(r.line.id));
    const csv = buildRegisterCsv(rows.map(r => ({
      date: r.line.date,
      account: r.account,
      direction: r.direction === 'in' ? 'In' : 'Out',
      payee: r.payee,
      description: r.rawBankText,
      amount: r.line.amount,
      status: r.status,
      category: r.category,
      bookTitle: r.bookTitle,
      memo: r.memo,
      receiptStatus: r.receiptStatus,
      reconciled: r.reconciled,
      id: r.line.id,
    })));
    triggerCsvDownload(csv, 'bank-check-register.csv');
    message = `Exported ${rows.length} row${rows.length === 1 ? '' : 's'} to bank-check-register.csv.`;
    render();
  }],
  // Batch Selection & Sticky Bulk Actions
  [(ds) => 'bankSelectAll' in ds, () => {
    const reconMap = reconciledLineMap(data.reconciliations);
    const ids = visibleRowIdsForCurrentTab(
      filterChargesResult(sorted(), reconMap),
      filterDepositsResult(computeDeposits(), reconMap),
      buildRegisterRows(sorted(), computeDeposits(), reconMap),
    );
    ids.forEach(id => selectedIds.add(id));
    render();
  }],
  [(ds) => 'bankSelectClear' in ds, () => { selectedIds.clear(); render(); }],
  [(ds) => ds.bankBulk, async (ds) => {
    const action = ds.bankBulk;
    const bulkCat = host.querySelector('[data-bank-bulk-cat]')?.value || '';
    const reconMap = reconciledLineMap(data.reconciliations);
    const ids = [...selectedIds];
    recordUndoSnapshot(ids, `bulk ${action} (${ids.length})`);
    let updated = 0, skippedLocked = 0;
    const now = Date.now();
    inBatchAnswer = true;
    try {
      for (const id of ids) {
        if (reconMap.has(String(id))) { skippedLocked++; continue; }
        const line = lineById(id);
        if (!line) continue;
        if (isMoneyInLine(line)) {
          if (action === 'back') {
            data.depositAnswers[id] = { value: '', at: now };
            data.depositLinks[id] = { id: '', at: now };
            releaseRefund(id, now);
          } else if (action === 'transfer') {
            data.depositAnswers[id] = { value: 'transfer_in', at: now };
          } else if (action === 'personal') {
            data.depositAnswers[id] = { value: 'skip', at: now };
          } else if (action === 'business') {
            data.depositAnswers[id] = { value: 'other_income', at: now };
            // The list also holds kinds of cost, which money in can't be.
            if (OTHER_INCOME_CATEGORIES.includes(bulkCat)) data.depositCats[id] = { value: bulkCat, at: now };
          }
          updated++;
        } else {
          if (action === 'back') moveBack(id);
          else answer(id, action, null, bulkCat);
          updated++;
        }
      }
    } finally {
      inBatchAnswer = false;
    }
    selectedIds.clear();
    audit('bulk_action', `Bulk "${action}" applied to ${updated} transaction(s)`, { detail: skippedLocked ? `${skippedLocked} locked skipped` : '' });
    message = `Updated ${updated} transaction${updated === 1 ? '' : 's'}${skippedLocked ? ` (${skippedLocked} locked skipped)` : ''}.`;
    await commit();
  }],
  // Money-In / Deposits actions
  [(ds) => ds.bankDepAccept, async (ds) => {
    const id = ds.bankDepAccept;
    if (checkPeriodLock(id)) return;
    recordUndoSnapshot([id], `deposit match (${lineById(id)?.description || id})`);
    const now = Date.now();
    const depAns = ds.matchAnswer || 'payout';
    data.depositAnswers[id] = { value: depAns, at: now };
    const label = computeDeposits().ready.find(r => r.line.id === id && r.bestMatch?.id === ds.matchId)?.bestMatch.label || '';
    data.depositLinks[id] = { id: ds.matchId || '', ids: matchedIds(ds.matchId), label, pay: true, inv: true, at: now };
    audit('deposit_match', `Accepted deposit match (${depAns}) for ${lineById(id)?.description || id}`, { lineId: id });
    message = 'Deposit matched.';
    await commit();
  }],
  [(ds) => ds.bankDepYes, async (ds) => {
    const id = ds.bankDepYes;
    if (checkPeriodLock(id)) return;
    const hint = computeDeposits().ready.find(r => r.line.id === id)?.hint;
    if (!hint) { render(); return; }
    if (hint.chargeId && checkPeriodLock(hint.chargeId)) return;
    recordUndoSnapshot([id, hint.chargeId].filter(Boolean), hint.label);
    const now = Date.now();
    data.depositAnswers[id] = { value: hint.answer, at: now };
    if (hint.answer === 'other_income') data.depositCats[id] = { value: hint.cat || data.depositCats?.[id]?.value || 'Other Business Income', at: now };
    if (hint.chargeId) data.refunds[hint.chargeId] = { by: id, at: now };
    audit('deposit_classify', `Agreed that ${lineById(id)?.description || id} is: ${hint.label}`, { lineId: id });
    message = hint.chargeId ? 'The refund and the charge it pays back are both sorted.'
      : hint.answer === 'other_income' ? `Filed in your Tax Centre as ${data.depositCats[id].value}.`
        : `Sorted: ${hint.label}.`;
    offer = null;
    await commit();
  }],
  [(ds) => ds.bankDepAnswer, async (ds) => {
    const id = ds.line;
    if (checkPeriodLock(id)) return;
    const val = ds.bankDepAnswer;
    if (!DEPOSIT_ANSWERS.has(val)) return;
    recordUndoSnapshot([id], `deposit ${val}`);
    const now = Date.now();
    data.depositAnswers[id] = { value: val, at: now };
    if (val === 'other_income') {
      const catEl = [...host.querySelectorAll('[data-bank-dep-cat]')].find(el => el.dataset.bankDepCat === id);
      const catVal = catEl?.value || data.depositCats?.[id]?.value || 'Other Business Income';
      data.depositCats[id] = { value: catVal, at: now };
    }
    audit('deposit_classify', `Classified deposit as ${val} (${lineById(id)?.description || id})`, { lineId: id });
    message = val === 'other_income' ? 'Recorded as Other Business Income (filed to Tax Centre).'
      : val === 'skip' ? 'Deposit marked as personal (ignored).'
        : `Deposit marked as ${val.replace('_', ' ')}.`;
    offer = null;
    await commit();
  }],
  [(ds) => ds.bankDepBack, async (ds) => {
    const id = ds.bankDepBack;
    if (checkPeriodLock(id)) return;
    recordUndoSnapshot([id, refundedBy(id)].filter(Boolean), 'Move back');
    const now = Date.now();
    data.depositAnswers[id] = { value: '', at: now };
    data.depositLinks[id] = { id: '', at: now };
    releaseRefund(id, now);
    audit('deposit_back', `Moved deposit back to review (${id})`, { lineId: id });
    message = 'Deposit moved back to review.';
    await commit();
  }],
  // Transaction Inspector Drawer (Details / Multi-Split / Find Match)
  [(ds) => ds.bankInspect, (ds) => {
    openInspector(ds.bankInspect, ds.bankOpenSplit ? 'split' : 'details');
  }],
  [(ds) => 'bankInspectClose' in ds, () => { inspectLineId = ''; render(); }],
  [(ds) => ds.bankInspectTab, (ds) => { inspectTab = ds.bankInspectTab; render(); }],
  [(ds) => ds.bankDetailsSave, async (ds) => {
    const id = ds.bankDetailsSave;
    if (checkPeriodLock(id)) return;
    const line = lineById(id);
    if (!line) return;
    const memoVal = host.querySelector('[data-bank-memo-input]')?.value || '';
    const catVal = host.querySelector('[data-bank-details-cat]')?.value || '';
    const bookVal = host.querySelector('[data-bank-details-book]')?.value || '';
    const tripVal = String(host.querySelector('[data-bank-details-trip]')?.value || '').trim();
    const now = Date.now();
    setMemoValue(id, memoVal);

    if (isMoneyInLine(line)) {
      if (catVal) data.depositCats[id] = { value: catVal, at: now };
      if (!data.depositAnswers?.[id]?.value) data.depositAnswers[id] = { value: 'other_income', at: now };
    } else {
      const prev = data.answers?.[id] || {};
      if (bookVal || tripVal || catVal || prev.as === 'business') {
        data.answers[id] = {
          ...prev,
          as: prev.as && prev.as !== 'review' ? prev.as : 'business',
          cat: catVal || prev.cat || '',
          bookId: bookVal,
          trip: tripVal,
          at: now,
        };
      }
    }
    audit('details_save', `Updated details/memo for ${line.description || id}`, { lineId: id });
    message = 'Saved transaction details.';
    await commit();
  }],
  // Multi-Split editor buttons
  [(ds) => 'bankMsAdd' in ds, () => {
    splitDraft.push({ cat: 'Other', bookId: '', tripId: '', memo: '', amount: '0.00' });
    render();
  }],
  [(ds) => 'bankMsDel' in ds, (ds) => {
    const idx = Number(ds.bankMsDel);
    if (splitDraft.length > 2) splitDraft.splice(idx, 1);
    render();
  }],
  [(ds) => 'bankMsEven' in ds, () => {
    const line = lineById(inspectLineId);
    if (line) {
      const totalCents = Math.abs(toCents(line.amount));
      const n = Math.max(2, splitDraft.length);
      const each = Math.floor(totalCents / n);
      let rem = totalCents - each * n;
      splitDraft = splitDraft.map((r, i) => {
        const c = each + (i === n - 1 ? rem : 0);
        return { ...r, amount: (c / 100).toFixed(2) };
      });
      render();
    }
  }],
  [(ds) => ds.bankMsSave, async (ds) => {
    const id = ds.bankMsSave;
    if (checkPeriodLock(id)) return;
    const line = lineById(id);
    if (!line) return;
    const targetCents = Math.abs(toCents(line.amount));
    const parsedRows = splitDraft.map(r => ({
      cat: String(r.cat || 'Other').trim(),
      bookId: String(r.bookId || '').trim(),
      tripId: String(r.tripId || '').trim(),
      memo: String(r.memo || '').trim(),
      amount: fromCents(Math.max(0, toCents(r.amount))),
    })).filter(r => toCents(r.amount) > 0);
    const sumCents = parsedRows.reduce((s, r) => s + toCents(r.amount), 0);
    if (parsedRows.length < 2 || sumCents !== targetCents) {
      message = `Split lines must add up to ${money(fromCents(targetCents), line.currency)} before saving.`;
      render();
      return;
    }
    const now = Date.now();
    data.splits[id] = { rows: parsedRows, at: now };
    data.answers[id] = { as: 'business', multiSplit: true, at: now };
    if (data.links[id]) setLink(id, undefined);
    // Clear existing ledger rows for this line first so split rows write cleanly
    if (deps.removeBankSplitExpenses) await deps.removeBankSplitExpenses(id);
    audit('multi_split', `Split ${line.description || id} across ${parsedRows.length} lines`, { lineId: id });
    message = `Saved ${parsedRows.length}-way split.`;
    await commit();
  }],
  // Manual Find Match drawer apply
  [(ds) => ds.bankMatchApply, async (ds) => {
    const id = ds.bankMatchApply;
    if (checkPeriodLock(id)) return;
    const line = lineById(id);
    if (!line || !selectedMatchIds.size) return;
    const ids = [...selectedMatchIds];
    const now = Date.now();
    if (isMoneyInLine(line)) {
      const picked = depositPool().filter(x => ids.includes(String(x.id)));
      data.depositAnswers[id] = { value: picked[0]?.answer || 'payout', at: now };
      data.depositLinks[id] = { ids, id: ids[0], label: picked.length === 1 ? picked[0].label : `${ids.length} matched records`, ...(picked.length === ids.length && picked.reduce((sum, x) => sum + x.cents, 0) === Math.abs(toCents(line.amount)) ? { pay: true, inv: true } : {}), at: now };
    } else if (ids.length === 1) {
      setLink(id, ids[0]);
      data.combos[id] = { at: now };
    } else {
      data.combos[id] = { ids, at: now };
    }
    audit('manual_match', `Manually matched ${line.description || id} to ${ids.length} record(s)`, { lineId: id });
    inspectLineId = '';
    message = `Matched ${ids.length} record${ids.length === 1 ? '' : 's'} to this bank transaction.`;
    await commit();
  }],
  // Reconciliation Tab actions
  [(ds) => 'bankReconSelectAll' in ds && reconDraft, () => {
    const copiesSet = new Set(bankCopies(data.lines, { answers: data.answers, links: data.links }).keys());
    const rows = reconcilableLines(data.lines, reconDraft.account, reconDraft.statementDate, data.reconciliations, {
      activeReconId: reconDraft.id,
      copyIds: copiesSet,
    });
    reconDraft.clearedIds = autoSelectStatementLines(rows);
    render();
  }],
  [(ds) => 'bankReconClearAll' in ds && reconDraft, () => { reconDraft.clearedIds = []; render(); }],
  [(ds) => ds.bankReconFilter, (ds) => { reconFilters.mode = ds.bankReconFilter; render(); }],
  [(ds) => 'bankReconLock' in ds && reconDraft, async () => {
    const copiesSet = new Set(bankCopies(data.lines, { answers: data.answers, links: data.links }).keys());
    const rows = reconcilableLines(data.lines, reconDraft.account, reconDraft.statementDate, data.reconciliations, {
      activeReconId: reconDraft.id,
      copyIds: copiesSet,
    });
    const summary = computeReconciliation({
      rows,
      clearedIds: reconDraft.clearedIds || [],
      openingBalance: reconDraft.openingBalance,
      endingBalance: reconDraft.endingBalance,
      accountKind: reconDraft.accountKind || accountKindOf(reconDraft.account, data.accountMeta),
    });
    const res = lockReconciliation(reconDraft, summary);
    if (res.error) { message = res.error; render(); return; }
    data.reconciliations[res.recon.id] = res.recon;
    audit('recon_lock', `Locked ${res.recon.account} reconciliation through ${res.recon.statementDate} (${money(res.recon.endingBalance, baseCurrency())})`, {
      account: res.recon.account,
      reconId: res.recon.id,
    });
    reconDraft = null;
    await save();
    message = `Reconciliation locked for ${res.recon.account} (${shortDay(res.recon.statementDate)}).`;
    render();
  }],
  [(ds) => ds.bankReconReopen, async (ds) => {
    const rec = data.reconciliations?.[ds.bankReconReopen];
    if (!rec) return;
    const reopened = reopenReconciliation(rec, 'Owner reopened');
    data.reconciliations[rec.id] = reopened;
    reconDraft = { ...reopened };
    selectedAccount = rec.account;
    audit('recon_reopen', `Reopened reconciliation ${rec.account} (${rec.statementDate})`, { account: rec.account, reconId: rec.id });
    await save();
    message = `Reopened reconciliation for ${rec.account} (${shortDay(rec.statementDate)}).`;
    render();
  }],
  [(ds) => 'bankReconCsv' in ds || ds.bankReconHistCsv || 'bankReconPrint' in ds || ds.bankReconHistPrint, (ds) => {
    const histId = ds.bankReconHistCsv || ds.bankReconHistPrint;
    const targetRecon = histId ? data.reconciliations?.[histId] : reconDraft;
    if (!targetRecon) return;
    const copiesSet = new Set(bankCopies(data.lines, { answers: data.answers, links: data.links }).keys());
    const rows = reconcilableLines(data.lines, targetRecon.account, targetRecon.statementDate, data.reconciliations, {
      activeReconId: targetRecon.id,
      includeLockedOther: Boolean(histId),
      copyIds: copiesSet,
    });
    const summary = computeReconciliation({
      rows: histId ? rows.filter(r => (targetRecon.clearedIds || []).includes(r.line.id) || r.lockedRecon?.id === targetRecon.id) : rows,
      clearedIds: targetRecon.clearedIds || [],
      openingBalance: targetRecon.openingBalance,
      endingBalance: targetRecon.endingBalance,
      accountKind: targetRecon.accountKind || accountKindOf(targetRecon.account, data.accountMeta),
    });
    if ('bankReconCsv' in ds || ds.bankReconHistCsv) {
      triggerCsvDownload(buildReconciliationCsv(targetRecon, summary), `reconciliation-${targetRecon.statementDate || 'draft'}.csv`);
      message = 'Exported reconciliation CSV.';
      render();
    } else {
      openPrintReport(buildReconciliationPrintHtml(targetRecon, summary, { currency: baseCurrency() }));
    }
  }],
  // Enterprise Rules Tab actions
  [(ds) => 'bankEruleCadd' in ds, () => { ruleDraft.conditions.push({ field: 'description', op: 'contains', value: '' }); render(); }],
  [(ds) => 'bankEruleCdel' in ds, (ds) => {
    const idx = Number(ds.bankEruleCdel);
    if (ruleDraft.conditions.length > 1) ruleDraft.conditions.splice(idx, 1);
    render();
  }],
  [(ds) => 'bankEruleSadd' in ds, () => {
    ruleDraft.splitTemplate.push({ pct: ruleDraft.splitTemplate.length ? 50 : 50, cat: 'Other', bookId: '' });
    render();
  }],
  [(ds) => 'bankEruleSdel' in ds, (ds) => { ruleDraft.splitTemplate.splice(Number(ds.bankEruleSdel), 1); render(); }],
  [(ds) => 'bankEruleReset' in ds, () => { ruleDraft = freshRuleDraft(); rulePreview = null; render(); }],
  [(ds) => 'bankEruleTest' in ds, () => {
    const copiesSet = new Set(bankCopies(data.lines, { answers: data.answers, links: data.links }).keys());
    rulePreview = previewBankRule(ruleDraft, data.lines, { copyIds: copiesSet });
    render();
  }],
  [(ds) => 'bankEruleSave' in ds, async () => {
    const res = addAdvancedBankRule(data.rules, ruleDraft);
    if (res.error) { message = res.error; render(); return; }
    data.rules = res.rules;
    audit('rule_save', `Saved priority rule "${res.rule.name || res.rule.match}"`);
    ruleDraft = freshRuleDraft();
    rulePreview = null;
    message = `Saved rule “${res.rule.name || res.rule.match}”.`;
    await commit();
  }],
  [(ds) => ds.bankEruleEdit, (ds) => {
    const found = orderedBankRules(data.rules).find(r => r.id === ds.bankEruleEdit);
    if (found) {
      ruleDraft = {
        ...freshRuleDraft(),
        ...found,
        conditions: found.conditions?.length
          ? found.conditions.map(c => ({ ...c }))
          : [{ field: 'shop', op: 'word', value: found.match || '' }],
        splitTemplate: Array.isArray(found.splitTemplate) ? found.splitTemplate.map(s => ({ ...s })) : [],
      };
      rulePreview = null;
      render();
    }
  }],
  [(ds) => ds.bankEruleMove, async (ds) => {
    const dir = Number(ds.dir) || -1;
    data.rules = moveBankRule(data.rules, ds.bankEruleMove, dir);
    audit('rule_reorder', `Reordered rule ${ds.bankEruleMove}`);
    await commit();
  }],
  [(ds) => ds.bankEruleToggle, async (ds) => {
    data.rules = setBankRuleEnabled(data.rules, ds.bankEruleToggle);
    audit('rule_toggle', `Toggled rule ${ds.bankEruleToggle}`);
    await commit();
  }],
  [(ds) => ds.bankEruleAuto, async (ds) => {
    const rule = orderedBankRules(data.rules).find(r => String(r.id) === ds.bankEruleAuto);
    if (rule) data.rules = changeBankRule(data.rules, rule.id, { auto: !rule.auto });
    message = ''; offer = null; await commit();
  }],
  [(ds) => ds.bankEruleRemove, async (ds) => {
    const rule = orderedBankRules(data.rules).find(r => String(r.id) === ds.bankEruleRemove);
    if (rule) data.rules = changeBankRule(data.rules, rule.id, { removed: true });
    audit('rule_remove', `Removed rule "${rule?.name || rule?.match || ds.bankEruleRemove}"`);
    offer = null; message = rule ? `Rule “${rule.name || rule.match}” removed.` : '';
    await commit();
  }],
  // Legacy Bank Check actions (preserved 100%)
  [(ds) => ds.bankConfirm, async (ds) => { setLink(ds.bankConfirm, ds.expense); message = ''; offer = null; await commit(); }],
  [(ds) => ds.bankReject, async (ds, target) => {
    const wasBill = !!target.closest('.bank-bill');
    setLink(ds.bankReject, 'nomatch');
    message = wasBill ? 'That subscription is no longer offered for this charge. It is back in Needs an answer.' : 'That receipt is no longer offered for this charge. It is back in Needs an answer.';
    offer = null; await commit();
  }],
  [(ds) => ds.bankBill, async (ds) => { if (answerBill(ds.bankBill, ds.sub)) await commit(); }],
  [(ds) => ds.bankMakeSub, async (ds) => { await makeSubscription(ds.bankMakeSub); }],
  [(ds) => ds.bankOpenSub, (ds) => { deps.openSubscription?.(ds.bankOpenSub); }],
  [(ds) => ds.bankUndo, async (ds) => { setLink(ds.bankUndo, undefined); message = ''; offer = null; await commit(); }],
  [(ds) => ds.bankFileCat !== undefined, async (ds) => { pendingCat.set(ds.bankFileCat, ds.cat || ''); if (!ds.cat) pendingCat.delete(ds.bankFileCat); catFor = ''; answer(ds.bankFileCat, 'business'); await commit(); }],
  [(ds) => ds.bankDiffCat, (ds) => { catFor = catFor === ds.bankDiffCat ? '' : ds.bankDiffCat; render(); }],
  [(ds) => ds.bankAnswer, async (ds) => {
    if (ds.bankAnswer === 'business' && categories().length && !billFor(ds.line)) {
      const item = sorted().review.find(it => it.line.id === ds.line);
      if (item && !item.cash && !item.suggest?.category && !pendingCat.get(ds.line)) { catFor = ds.line; render(); return; }
    }
    catFor = '';
    answer(ds.line, ds.bankAnswer); await commit();
  }],
  [(ds) => ds.bankGroupAnswer, async (ds) => { answerGroup(ds.group, ds.bankGroupAnswer); await commit(); }],
  [(ds) => ds.bankSplit, (ds) => {
    if (checkPeriodLock(ds.bankSplit)) return;
    splitOpen = splitOpen === ds.bankSplit ? '' : ds.bankSplit; render();
    splitInput(ds.bankSplit)?.focus();
  }],
  [(ds) => 'bankSplitCancel' in ds, () => { splitOpen = ''; render(); }],
  [(ds) => ds.bankSplitSave, async (ds) => { if (saveSplit(ds.bankSplitSave)) await commit(); }],
  [(ds) => ds.bankFind, async (ds) => { await findReceipt(ds.bankFind); }],
  [(ds) => ds.bankBack, async (ds) => { moveBack(ds.bankBack); await commit(); }],
  [(ds) => 'bankReadyAll' in ds, async () => {
    const now = Date.now();
    const items = readyItems();
    const reconMap = reconciledLineMap(data.reconciliations);
    recordUndoSnapshot(items.map(item => item.line.id), `File all ${items.length}`);
    let filedCnt = 0;
    for (const item of items) {
      if (reconMap.has(String(item.line.id))) continue;
      const { as, category } = item.suggest;
      data.answers[item.line.id] = as === 'business' && category ? { as, cat: category, at: now } : { as, at: now };
      filedCnt++;
    }
    audit('ready_all', `Filed ${filedCnt} ready charges at once`);
    message = `${filedCnt} charge${filedCnt === 1 ? '' : 's'} filed.`; offer = null;
    await commit();
  }],
  [(ds) => ds.bankReadyNo, async (ds) => {
    if (checkPeriodLock(ds.bankReadyNo)) return;
    data.answers[ds.bankReadyNo] = { as: 'review', at: Date.now() };
    message = 'Moved to Needs an answer.'; offer = null;
    await commit();
  }],
  [(ds) => ds.bankWaitFile, async (ds) => {
    const item = sorted().review.find(x => x.line.id === ds.bankWaitFile);
    answer(ds.bankWaitFile, 'business', null, item?.suggest?.as === 'business' ? item.suggest.category : '');
    await commit();
  }],
  [(ds) => ds.bankCombo, async (ds) => {
    if (checkPeriodLock(ds.bankCombo)) return;
    const ids = String(ds.ids || '').split(',').filter(Boolean);
    data.combos[ds.bankCombo] = { ids, at: Date.now() };
    message = `Matched to ${ids.length} receipts, so the charge is counted once.`; offer = null;
    await commit();
  }],
  [(ds) => ds.bankComboNo, async (ds) => { data.combos[ds.bankComboNo] = { no: true, at: Date.now() }; message = 'Those receipts are no longer offered for this charge.'; offer = null; await commit(); }],
  [(ds) => ds.bankUndoCombo, async (ds) => { if (checkPeriodLock(ds.bankUndoCombo)) return; data.combos[ds.bankUndoCombo] = { at: Date.now() }; message = 'Back in To review.'; offer = null; await commit(); }],
  [(ds) => ds.bankPart, async (ds) => {
    const now = Date.now();
    const ids = String(ds.lines || '').split(',').filter(Boolean);
    for (const id of ids) if (!reconciledLineMap(data.reconciliations).has(id)) data.parts[id] = { of: ds.bankPart, at: now };
    message = `The ${ids.length} charges are matched to one receipt, so it is counted once.`; offer = null;
    await commit();
  }],
  [(ds) => ds.bankPartNo, async (ds) => {
    const now = Date.now();
    for (const id of String(ds.lines || '').split(',').filter(Boolean)) data.parts[id] = { no: ds.bankPartNo, at: now };
    message = 'That receipt is no longer offered for these charges.'; offer = null;
    await commit();
  }],
  [(ds) => ds.bankUndoPart, async (ds) => {
    if (checkPeriodLock(ds.bankUndoPart)) return;
    const of = data.parts[ds.bankUndoPart]?.of;
    const now = Date.now();
    for (const [id, entry] of Object.entries(data.parts)) if (id === ds.bankUndoPart || (of && entry?.of === of)) data.parts[id] = { at: now };
    message = 'Back in To review.'; offer = null;
    await commit();
  }],
  [(ds) => ds.bankRefund, async (ds) => {
    if (checkPeriodLock(ds.bankRefund)) return;
    const charge = lineById(ds.bankRefund);
    data.refunds[ds.bankRefund] = { by: ds.refund, at: Date.now() };
    const link = data.links[ds.bankRefund];
    const row = link && link !== 'none' && link !== 'nomatch' ? ledgerCosts().find(e => String(e.id) === String(link)) : null;
    message = row && row.bankLine !== ds.bankRefund
      ? `${charge?.description || 'The charge'} is marked refunded. Your receipt for it is still in your expense ledger: open it there to remove it.`
      : `${charge?.description || 'The charge'} is marked refunded and taken out of your expenses.`;
    offer = null; await commit();
  }],
  [(ds) => ds.bankRefundNo, async (ds) => { data.refunds[ds.bankRefundNo] = { no: ds.refund, at: Date.now() }; message = 'Not offered as a refund again.'; offer = null; await commit(); }],
  [(ds) => 'bankAskAi' in ds, async () => { aiNote = ''; await askAiForLeftovers(true); }],
  [(ds) => 'bankMonthCheck' in ds, async () => { await runMonthCheck(); }],
  [(ds) => ds.bankMonthReview, () => { pile = 'review'; period = 'all'; render(); host.querySelector('.bank-toolbar')?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }); }],
  [(ds) => 'bankRule' in ds && offer, async () => {
    const added = addBankRule(data.rules, { match: offer.match, as: offer.as, cat: offer.cat, auto: true });
    if (added.error) message = added.error;
    else { data.rules = added.rules; audit('rule_add', `Added quick rule for "${added.rule.match}"`); message = `Rule added: charges with “${added.rule.match}” are filed as ${added.rule.cat ? `business, under ${added.rule.cat},` : ANSWER_WORD[added.rule.as].toLowerCase()} by themselves. Your rules are listed under the charges.`; }
    offer = null; await commit();
  }],
  [(ds) => 'bankRuleAdd' in ds, async () => {
    const match = host.querySelector('[data-bank-rule-match]')?.value || '';
    const as = host.querySelector('[data-bank-rule-as]')?.value || '';
    const added = addBankRule(data.rules, { match, as, auto: true });
    offer = null;
    if (added.error) { message = added.error; render(); return; }
    data.rules = added.rules;
    audit('rule_add', `Added quick rule for "${added.rule.match}"`);
    message = `Rule added: charges with “${added.rule.match}” are filed as ${ANSWER_WORD[added.rule.as].toLowerCase()} by themselves.`;
    await commit();
  }],
  [(ds) => ds.bankRuleAuto, async (ds) => {
    const rule = cleanBankRules(data.rules).find(r => String(r.id) === ds.bankRuleAuto);
    if (rule) data.rules = changeBankRule(data.rules, rule.id, { auto: !rule.auto });
    message = ''; offer = null; await commit();
  }],
  [(ds) => ds.bankRuleRemove, async (ds) => {
    const rule = cleanBankRules(data.rules).find(r => String(r.id) === ds.bankRuleRemove);
    if (rule) data.rules = changeBankRule(data.rules, rule.id, { removed: true });
    offer = null; message = rule ? `Rule for “${rule.match}” removed. Charges it filed are back in Needs an answer.` : ''; await commit();
  }],
  [(ds) => 'bankClear' in ds, async () => {
    if (deps.confirm && !(await deps.confirm('Remove every statement line? Your receipts are not touched, your bank rules stay, and connected banks can send their charges again.'))) return;
    data = cleanBankData({ rules: data.rules, who: data.who, accountMeta: data.accountMeta, reconciliations: data.reconciliations, shopPaid: data.shopPaid, prefs: data.prefs, auto: data.auto }, { maxLines: MAX_LINES });
    audit('clear_lines', 'Removed statement lines');
    offer = null;
    if (await save({ replace: true })) message = 'Statement lines removed.';
    render();
  }],
  [(ds) => 'bankConnect' in ds, async () => {
    await run('connect', async () => {
      const endpoint = deps.service();
      const { linkToken } = await plaidCall({ endpoint, idToken: await idToken(), op: 'linkToken' });
      const picked = await openPlaidLink(linkToken);
      if (!picked) return '';
      plaid = { ...plaid, ...(await plaidCall({ endpoint, idToken: await idToken(), op: 'exchange', ...picked })) };
      return `${picked.institution || 'Your bank'} is connected. Press Get new charges to bring in its activity.`;
    });
  }],
  [(ds) => 'bankSync' in ds, async () => {
    await run('sync', async () => {
      const endpoint = deps.service();
      const token = await idToken();
      const before = data.lines.length;
      let unfinished = false;
      const wantLogin = [];
      for (const item of plaid?.items || []) {
        let got;
        try {
          got = await syncBank({ endpoint, idToken: token, item, cursor: data.cursors[item.itemId] || '', lines: data.lines });
        } catch (error) {
          if (!bankWantsLogin(error)) throw error;
          markNeedsLogin(item.itemId);
          wantLogin.push(item.institution || 'Your bank');
          continue;
        }
        data.lines = mergeLines([], got.lines);
        data.gone = forgetGone(data.gone, got.gone);
        data.cursors[item.itemId] = got.cursor;
        unfinished ||= !got.done;
        await save();
      }
      if (wantLogin.length) {
        const card = bankHealthAlert(banksNeedingYou(plaid?.items));
        if (card) pushAppAlert(card);
      }
      const loginNote = wantLogin.length ? ` ${wantLogin.join(' and ')} ${wantLogin.length === 1 ? 'wants' : 'want'} you to log in again first: press Log in again next to ${wantLogin.length === 1 ? 'it' : 'each'} above.` : '';
      const added = data.lines.length - before;
      const ledger = await syncLedger().catch(() => null);
      if (added > 0) { shownMonth = ''; explainPayouts().then(keepUp).catch(error => console.warn('[bank-check] by itself', error)); aiTried = false; setTimeout(() => askAiForLeftovers(), 0); deps.onBankUpdated?.(); }
      const filedNote = ledger?.filed ? ` ${ledger.filed} business charge${ledger.filed === 1 ? '' : 's'} filed in your expense ledger.` : '';
      return `${added > 0 ? `${added} new charge${added === 1 ? '' : 's'} came in.` : 'No new charges.'}${filedNote}${unfinished ? ' There are more: press Get new charges again.' : ''}${loginNote}`;
    });
  }],
  [(ds) => ds.bankReconnect, async (ds) => {
    const item = (plaid?.items || []).find(x => x.itemId === ds.bankReconnect);
    const name = item?.institution || 'Your bank';
    await run(`reconnect:${ds.bankReconnect}`, async () => {
      const endpoint = deps.service();
      const { linkToken } = await plaidCall({ endpoint, idToken: await idToken(), op: 'linkToken', itemId: ds.bankReconnect });
      const done = await openPlaidLink(linkToken);
      if (!done) return '';
      await loadPlaid();
      const still = banksNeedingYou(plaid?.items).find(need => need.itemId === ds.bankReconnect);
      return still && still.kind === 'login'
        ? `${name} still wants you to log in. Try again, or Disconnect and connect it fresh.`
        : `${name} is connected again. Press Get new charges to bring in what it missed.`;
    });
  }],
  [(ds) => ds.bankAccounts, async (ds) => {
    const item = (plaid?.items || []).find(x => x.itemId === ds.bankAccounts);
    const name = item?.institution || 'Your bank';
    if (!plaid?.accountSelection) {
      message = 'Update your backend service (or legacy Google Sheet script) first so you can add a credit card to an existing bank.';
      render();
      return;
    }
    await run(`accounts:${ds.bankAccounts}`, async () => {
      const endpoint = deps.service();
      const token = await idToken();
      const { linkToken } = await plaidCall({ endpoint, idToken: token, op: 'linkToken', itemId: ds.bankAccounts, accountSelection: true });
      const done = await openPlaidLink(linkToken);
      if (!done) return '';
      await plaidCall({ endpoint, idToken: token, op: 'refresh', itemId: ds.bankAccounts }).catch(() => {});
      await loadPlaid();
      return `Updated accounts for ${name}. Press Get new charges to bring in charges from any card or account you added (if a new card is still loading at the bank, try again in a minute).`;
    });
  }],
  [(ds) => ds.bankDisconnect, async (ds) => {
    const item = (plaid?.items || []).find(x => x.itemId === ds.bankDisconnect);
    if (deps.confirm && !(await deps.confirm(`Disconnect ${item?.institution || 'this bank'}? Charges already here stay. Plaid’s Trial does not give the connection slot back.`))) return;
    await run('disconnect', async () => {
      plaid = { ...plaid, ...(await plaidCall({ endpoint: deps.service(), idToken: await idToken(), op: 'remove', itemId: ds.bankDisconnect })) };
      delete data.cursors[ds.bankDisconnect];
      await save({ dropCursor: ds.bankDisconnect });
      return `${item?.institution || 'The bank'} is disconnected.`;
    });
  }],
];

async function onClick(event) {
  if (event.target.closest('.bank-month > summary')) { monthOpen = !monthOpen; return; }
  if (event.target.matches?.('[data-bank-drawer-backdrop]')) {
    inspectLineId = '';
    render();
    return;
  }
  const clickedMenuTrigger = event.target.closest('[data-bank-menu-toggle]');
  const insideMenu = event.target.closest('.bank-more-menu');
  if (openMenuId && !clickedMenuTrigger && !insideMenu) {
    openMenuId = '';
    render();
  }
  const target = event.target.closest('button');
  if (!target) {
    const rowEl = event.target.closest('.bank-row[data-bank-line], .bm-rows [data-bank-line]');
    if (rowEl && !event.target.closest('input, select, label, a, summary, details, .bank-more-menu, .bank-catstrip, .bank-split')) {
      const id = rowEl.dataset.bankLine;
      if (id && lineById(id) && ['month', 'review', 'done', 'aside', 'deposits'].includes(pile)) {
        activeLineId = id;
        openInspector(id);
      }
    }
    return;
  }
  if (target.disabled) return;
  const ds = target.dataset;

  if (ds.bankMenuToggle) {
    openMenuId = openMenuId === ds.bankMenuToggle ? '' : ds.bankMenuToggle;
    render();
    return;
  }
  if (insideMenu) openMenuId = '';
  for (const [pressed, run] of CLICKS) if (pressed(ds, target, event)) return run(ds, target, event);
}

function pileOf(result, id) {
  const has = list => list.some(item => item.line?.id === id);
  if (has(result.review) || has(result.confirm)) return 'review';
  if (has(result.done)) return 'done';
  if (has(result.aside)) return 'aside';
  return isMoneyInLine(lineById(id)) ? 'deposits' : '';
}

/** Opens one month, for the To-do list. */
function focusBankMonth(month) {
  if (!host || !monthsOfLines(data.lines).includes(month)) return false;
  pile = 'month';
  showMonth(month);
  return true;
}

function focusBankLine(id) {
  if (!host || !lineById(id)) return false;
  if (pile === 'month') pile = 'review';
  let wherePile = pileOf(sorted(), id);
  if (!wherePile && period !== 'all') { period = 'all'; wherePile = pileOf(sorted(), id); }
  if (!wherePile) return false;
  pile = wherePile; message = ''; offer = null;
  render();
  const el = findByData(host, '[data-bank-line]', 'bankLine', id);
  if (!el) return false;
  spotlight(el);
  return true;
}

// ── FOR THE ASSISTANT ────────────────────────────────────────────────────────

/** Every line with where it stands, over every date and not only the ones on the screen. */
function deskLines() {
  everyDate = true;
  try {
    const charges = sorted();
    const deposits = computeDeposits();
    const locked = reconciledLineMap(data.reconciliations);
    const base = (line, out) => ({ id: String(line.id), out, date: line.date, amount: Math.abs(Number(line.amount) || 0), currency: line.currency || 'CAD', name: line.description || 'Bank line', account: accountOf(line).name, person: out && isEtransferOut(line), locked: locked.has(String(line.id)) });
    const costText = e => (e ? `${e.vendor || e.desc || 'Cost'} · ${money(Number(e.amount), e.currency)} · ${shortDay(e.date)}` : '');
    const from = (place, item) => ({
      ...base(item.line, true), place, as: item.as || '', cat: (item.as === 'business' && item.category) || '', guess: item.suggest?.as || '', guessCat: item.suggest?.category || '',
      bill: item.bill ? { id: String(item.bill.sub.id), name: item.bill.sub.desc || '' } : null, maybe: place === 'maybe' ? { id: String(item.expense.id), label: costText(item.expense) } : null, with: ['receipt', 'subscription'].includes(item.as) ? costText(item.expense) || item.sub?.desc || '' : '',
    });
    const inFrom = place => row => ({ ...base(row.line, false), place, as: row.ans || (place === 'waiting' ? '' : row.refundChargeId ? 'refund' : row.transferOutId ? 'transfer_in' : 'payout'), cat: row.ans === 'other_income' ? data.depositCats[row.line.id]?.value || '' : '', guess: '', guessCat: '', bill: null, maybe: row.bestMatch ? { id: String(row.bestMatch.id), label: row.bestMatch.label || '' } : null, with: row.linkedLabel || '' });
    return [
      ...charges.review.map(x => from('waiting', x)), ...charges.confirm.map(x => from('maybe', x)), ...charges.done.map(x => from('done', x)), ...charges.aside.map(x => from('aside', x)),
      ...deposits.review.map(inFrom('waiting')), ...deposits.ready.map(row => inFrom(row.ans ? 'done' : 'waiting')(row)), ...[...deposits.matched, ...deposits.filedIncome, ...deposits.transferIn].map(inFrom('done')), ...[...deposits.ownerContrib, ...deposits.skipped].map(inFrom('aside')),
    ];
  } finally {
    everyDate = false;
  }
}

/** What one line could be matched to: recorded sales and invoices for money in, costs for money out. */
/** A record's name without anyone's name in it, for the AI: a sale's notes and who an invoice is to stay out. */
function safeLabel(x) {
  if (x.kind === 'sale') return [x.bookTitle, x.channel || 'Sale'].filter(Boolean).join(' · ');
  if (x.kind === 'invoice') return [`Invoice ${x.invoiceNum || ''}`.trim(), x.bookTitle].filter(Boolean).join(' · ');
  return x.kind && !['consignment_payment', 'refund_src'].includes(x.kind) ? x.bookTitle || 'A record' : x.label || x.vendor || x.desc || 'Cost';
}
function deskMatches(id, query = '', limit = 12) {
  const line = lineById(id);
  if (!line) return [];
  const pool = isMoneyInLine(line) ? depositPool().map(x => ({ ...x, desc: x.label })) : ledgerCosts();
  return manualMatchCandidates(line, pool, { query, limit }).map(x => ({ id: String(x.id), label: x.label || x.vendor || x.desc || 'Cost', safe: safeLabel(x), answer: x.answer || '', amount: Number(x.amount) || 0, currency: x.currency || line.currency || 'CAD', date: x.date || '' }));
}

const ledgerRowsOf = id => [
  ...(deps.expenses() || []).map((row, index) => ({ list: 'costs', index, row })),
  ...Object.entries(enterpriseContext().states).flatMap(([bookId, s]) => (s?.expenses || []).map((row, index) => ({ list: bookId, book: true, index, row }))),
  ...(enterpriseContext().businessIncome || []).map((row, index) => ({ list: 'income', index, row })),
].filter(x => x.row?.bankLine === id && !x.row.recurringId);

/**
 * The same answers, matches and filing as this screen, for the assistant (agent/change-saves.js), with nothing drawn.
 * file, match and back only write the answer down; commit() saves it and brings the ledger into step.
 */
const bankDesk = {
  async open(dependencies) {
    deps ||= dependencies;
    onBankDataWritten(onExternalBankData);
    if (!deps.publisher?.() || !uidOf()) return false;
    await load();
    return true;
  },
  lines: deskLines,
  matches: deskMatches,
  /** How a line stands, with a copy of what it put in the ledger. */
  keep: id => ({ snapshot: structuredClone(snapshotsOf([id])[0] || null), rows: structuredClone(ledgerRowsOf(id)) }),
  file(id, { as, cat = '', bookId = '', trip = '', amount = 0, subId = '' }) {
    const at = Date.now();
    if (isMoneyInLine(lineById(id))) {
      data.depositAnswers[id] = { value: as, at };
      if (as === 'other_income') data.depositCats[id] = { value: cat || 'Other Business Income', at };
    } else {
      data.answers[id] = { as, ...(as === 'business' || as === 'split' ? { ...(cat ? { cat } : {}), ...(bookId ? { bookId } : {}), ...(trip ? { trip } : {}) } : {}), ...(as === 'split' ? { amount } : {}), ...(as === 'subscription' ? { subId } : {}), at };
      if (data.splits[id]?.rows?.length) data.splits[id] = { rows: [], at };
      if (data.links[id] === 'none' || data.links[id] === 'nomatch') setLink(id, undefined);
    }
    audit('assistant_file', `The assistant filed ${lineById(id).description || id} as ${as.replace('_', ' ')}`, { lineId: id });
  },
  match(id, ids, { answer: kind = 'payout', label = '' } = {}) {
    const at = Date.now();
    if (isMoneyInLine(lineById(id))) {
      data.depositAnswers[id] = { value: kind, at };
      data.depositLinks[id] = { ids, id: ids[0], label, at };
    } else {
      // A line moved back before is waiting by hand, which would keep the match from holding.
      if (answerOf(data.answers, id)) data.answers[id] = { as: '', at };
      if (ids.length === 1) { setLink(id, ids[0]); data.combos[id] = { at }; } else data.combos[id] = { ids, at };
    }
    audit('assistant_match', `The assistant matched ${lineById(id).description || id} to ${ids.length} record(s)`, { lineId: id });
  },
  /** One line back to To review. Other payments to the same person or shop stay as they are. */
  back(id) {
    const at = Date.now();
    const line = lineById(id);
    if (isMoneyInLine(line)) {
      data.depositAnswers[id] = { value: '', at };
      data.depositLinks[id] = { id: '', at };
    } else {
      const matched = deskLines().find(x => x.id === id)?.as === 'receipt';
      const copy = bankCopies(data.lines, { answers: data.answers, links: data.links }).has(id);
      if (data.splits[id]?.rows?.length) data.splits[id] = { rows: [], at };
      if (data.refunds[id]?.by) data.refunds[id] = { no: data.refunds[id].by, at };
      if (data.combos[id]?.ids) data.combos[id] = { at };
      if (data.parts[id]?.of != null) data.parts[id] = { at };
      if (matched) setLink(id, 'nomatch');
      else if (data.links[id] === 'none') setLink(id, undefined);
      data.answers[id] = { as: 'review', at, ...(copy ? { notCopy: true } : {}) };
      cannotKeep.delete(id);
    }
    audit('assistant_back', `The assistant put ${line.description || id} back in To review`, { lineId: id });
  },
  /** Back to how keep() found it. `relink`: the ids of the ledger rows that were put back by hand. */
  restore(snapshot, relink = []) {
    // What is remembered about the person paid is the owner's own standing answer, never this one line's.
    restoreSnapshots([{ ...snapshot, recipient: '' }]);
    const link = data.links[snapshot.id];
    // A match only pointed at a cost that was there already. What was filed keeps its link, so commit() takes it out.
    const filed = !link || String(link).includes(',') || ledgerRowsOf(snapshot.id).length || (deps.expenses() || []).some(e => e?.recurringId && e.bankLine === snapshot.id);
    if (!snapshot.hasLink && !filed) setLink(snapshot.id, undefined);
    if (relink.length) setLink(snapshot.id, relink.join(','));
    else if (snapshot.link && !['none', 'nomatch'].includes(snapshot.link) && !ledgerCosts().some(e => String(e.id) === String(snapshot.link))) setLink(snapshot.id, undefined);
  },
  /** As they are kept: a removed one is still there, marked so. */
  rules: () => data.rules || [],
  setRules(rules) { data.rules = rules; },
  async commit() {
    message = ''; offer = null;
    await commit();
  },
};

export { mountBankCheck, focusBankLine, focusBankMonth, bankDesk, doForYouQuietly };
