// What the Bank check page is showing and the lines it holds: loading them, saving them, and which dates are on screen.
import { cloud } from '../data/cloud.js';
import { readJson, writeJson } from '../data/device.js';
import { bankDay } from '../lib/bank-day.js';
import { BANK_LOCAL_KEY } from '../lib/bank-match.js';
import { monthBounds } from '../lib/bank-month.js';
import { appendAuditEntry } from '../lib/bank-reconcile.js';
import { cleanBankData, mergeBankData } from '../lib/bank-sort.js';
import { loadBankCloud, persistBankData } from '../lib/bank-store.js';
import { localDayPlus } from '../lib/calendar-day.js';

/** What the page is showing. Every file of the page reads and changes it here. */
export const bank = {
  deps: null,
  host: null,
  data: {
    lines: [], links: {}, linkTimes: {}, answers: {}, who: {}, rules: [], cursors: {},
    gone: {}, ai: {}, combos: {}, parts: {}, refunds: {}, recon: {}, prefs: {},
    splits: {}, memos: {}, depositAnswers: {}, depositLinks: {}, depositCats: {}, shopPaid: {}, noReceipt: {},
    reconciliations: {}, accountMeta: {}, auditLog: [], auto: {},
  },
  // The page opens on one month; the piles below are under its More menu.
  shownMonth: '',
  step: '',
  everyDate: false,
  payouts: [],
  stripeProblem: '',
  pile: 'month',  // 'month' | 'review' | 'done' | 'aside' | 'deposits' | 'register' | 'reconcile' | 'rules'
  splitOpen: '',
  offer: null,
  madeSub: '',
  filtersOpen: false,
  groupShops: true,
  hidePersonal: false,
  readyExpanded: false,
  openMenuId: '',
  activeLineId: '',
  undoEntry: null,
  inBatchAnswer: false,
  loadedFor: '',
  plaid: null,
  period: '90',
  busy: '',
  message: '',
  aiBusy: false,
  aiTried: false,
  aiNote: '',
  catFor: '',
  monthOpen: false,
  month: null,
  // Enterprise workspace state
  selectedAccount: '',
  openingEditFor: '',
  filters: { search: '', dir: 'all', status: 'all', minAmt: '', maxAmt: '' },
  sortState: { col: 'date', dir: 'desc' },
  selectedIds: new Set(),
  showAudit: false,
  // Inspector Drawer state
  inspectLineId: '',
  inspectTab: 'details',  // 'details' | 'split' | 'match'
  splitDraft: [],
  matchQuery: '',
  selectedMatchIds: new Set(),
  // Enterprise Rule Builder draft
  ruleDraft: {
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
  },
  rulePreview: null,
  // Active Statement Reconciliation state
  reconDraft: null,
  reconFilters: { mode: 'all', search: '' },
  savingSelf: false,
  brainCache: null,
  filing: false,
  // ── WHAT THE APP DOES BY ITSELF ──────────────────────────────────────────────
  // Everyday costs and exact payments. Two weeks of showing only, then the owner
  // chooses. The rules are lib/auto-done.js; this writes them down and takes them back.
  judged: null,      // every open line judged, until something changes
  working: false,
  doneAt: { step: '', count: 0 },
  // ── A RECEIPT THE GMAIL FINDER ALREADY READ ──────────────────────────────────
  adding: '',    // the line whose receipt is being saved
  // ── THE LAST NUMBER ──────────────────────────────────────────────────────────
  typing: {},    // account → what is typed, and what the check said
  /** Brings the shops' sales into step with the answers, however an answer came or went. One run at a time, and safe to run again. */
  shopSalesRun: null,
};

const LOCAL_KEY = BANK_LOCAL_KEY;
export const MAX_LINES = 3000;
export const PERIODS = [['30', '30 days'], ['90', '3 months'], ['year', 'This year'], ['all', 'Everything']];
export const PILES = [
  ['review', 'To review'],
  ['done', 'Done'],
  ['aside', 'Set aside'],
  ['deposits', 'Money in'],
  ['register', 'Register'],
  ['reconcile', 'Reconcile'],
  ['rules', 'Rules'],
];
// The four piles are the big tiles; the rest are tools beside the dates.
export const PILE_ICON = { review: 'todo', done: 'check', aside: 'inbox', deposits: 'download' };

export const READY_PREVIEW_COUNT = 5;
export const unticked = new Set();
export const cannotKeep = new Set();
export const pendingCat = new Map();

export function freshRuleDraft() {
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

export const money = (amount, currency) => {
  try { return new Intl.NumberFormat('en-CA', { style: 'currency', currency: currency || 'CAD' }).format(amount); } catch { return `${currency || ''} ${Number(amount).toFixed(2)}`; }
};
export const shortDay = iso => bankDay(iso);
export const uidOf = () => bank.deps?.user()?.uid || '';

function readLocal(uid) {
  return readJson(`${LOCAL_KEY}:${uid}`, null);
}

function writeLocal(uid) {
  writeJson(`${LOCAL_KEY}:${uid}`, bank.data);
}

export function audit(action, summary, extra = {}) {
  bank.data.auditLog = appendAuditEntry(bank.data.auditLog, { action, summary, ...extra });
}

export function enterpriseContext() {
  try {
    return bank.deps?.bankEnterpriseData?.() || { books: {}, states: {}, baseCurrency: 'CAD', businessIncome: [], taxCategories: [] };
  } catch {
    return { books: {}, states: {}, baseCurrency: 'CAD', businessIncome: [], taxCategories: [] };
  }
}

export function baseCurrency() {
  return enterpriseContext().baseCurrency || 'CAD';
}

export function memoTextOf(lineId) {
  const m = bank.data.memos?.[lineId];
  return typeof m === 'string' ? m : (m?.value || '');
}

export function setMemoValue(lineId, text) {
  const trimmed = String(text || '').trim();
  bank.data.memos[lineId] = { value: trimmed, at: Date.now() };
}

export async function load() {
  bank.judged = null;
  const uid = uidOf();
  if (bank.loadedFor === uid) {
    const local = readLocal(uid);
    if (local) bank.data = cleanBankData(mergeBankData(cleanBankData(local, { maxLines: MAX_LINES }), bank.data), { maxLines: MAX_LINES });
    return;
  }
  bank.loadedFor = uid;
  bank.data = cleanBankData(readLocal(uid), { maxLines: MAX_LINES });
  try {
    const saved = typeof cloud.loadSettings === 'function' ? await loadBankCloud(key => cloud.loadSettings(key)) : null;
    if (saved && uidOf() === uid) {
      bank.data = cleanBankData(mergeBankData(cleanBankData(saved, { maxLines: MAX_LINES }), bank.data), { maxLines: MAX_LINES });
      writeLocal(uid);
    }
  } catch { /* offline: the device copy is used */ }
}

export async function save({ replace = false, dropCursor = '' } = {}) {
  bank.judged = null;
  const uid = uidOf();
  bank.data = cleanBankData(bank.data, { maxLines: MAX_LINES });
  bank.savingSelf = true;
  try {
    const res = await persistBankData({
      uid,
      localKey: LOCAL_KEY,
      data: bank.data,
      loadSetting: typeof cloud.loadSettings === 'function' ? key => cloud.loadSettings(key) : null,
      saveSetting: typeof cloud.saveSettings === 'function' ? (key, value) => cloud.saveSettings(key, value) : null,
      replace,
      dropCursor,
      maxLines: MAX_LINES,
    });
    if (uidOf() === uid) bank.data = cleanBankData(res.data, { maxLines: MAX_LINES });
    if (!res.ok) {
      bank.message = 'Saved on this device, but cloud sync failed — your changes will retry on the next save.';
    }
    return res.ok;
  } finally {
    bank.savingSelf = false;
  }
}

export function range() {
  if (bank.everyDate) return {};
  if (bank.pile === 'month') return bank.shownMonth ? monthBounds(bank.shownMonth) : {};
  const today = new Date();
  if (bank.period === 'all') return {};
  if (bank.period === 'year') return { from: `${today.getFullYear()}-01-01` };
  return { from: localDayPlus(-Number(bank.period), today) };
}

export const ANSWER_WORD = { business: 'Business', personal: 'Personal', transfer: 'Transfer', cash: 'Business cash', author: 'Author payment', split: 'Part business', subscription: 'Monthly bill', none: 'Not needed', refunded: 'Refunded' };

export const categories = () => (Array.isArray(bank.deps?.categories) ? bank.deps.categories : (enterpriseContext().taxCategories || []));

export function setLink(id, value) {
  if (value === undefined) delete bank.data.links[id]; else bank.data.links[id] = value;
  bank.data.linkTimes[id] = Date.now();
}

export function lineById(id) { return bank.data.lines.find(line => line.id === id); }

export const splitInput = id => [...bank.host.querySelectorAll('[data-bank-split-amount]')].find(el => el.dataset.bankSplitAmount === id) || null;

// ── ONE MONTH AT A TIME ──────────────────────────────────────────────────────

export const PILE_NOTE = { review: 'Every charge with no answer', done: 'Costs in your books', aside: 'Personal, transfers and cash', deposits: 'Every deposit', register: 'The full list, with search', reconcile: 'Statements, month by month', rules: 'What gets filed by itself' };

export const withEveryDate = fn => { bank.everyDate = true; try { return fn(); } finally { bank.everyDate = false; } };
