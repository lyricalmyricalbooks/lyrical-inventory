// Pure Money-In / Deposits matching and classification helpers for Bank Check.
// Handles Stripe/Big Cartel/Square payout batches, consignment payments,
// author debt repayments, vendor refunds, inter-account transfers, owner
// contributions, and Other Business Income into TAX_CENTER.businessIncome.

import { toCents, fromCents, sumMoney } from './cents.js';
import { getBookCurrencyCode, normalizeCurrencyCode, roundCents } from './money.js';
import { canonicalExpenseCategory } from './expense-categories.js';
import { shopWords } from './bank-match.js';
import { dayMs } from './memo-text.js';
import { dayIndex } from './day-index.js';
import { prettyShop } from './bank-names.js';
import { accountOf } from './bank-combine.js';
import { findMatchingBankRule, bankLineDirection } from './bank-rules.js';
import { cardSales, invoiceId, matchCardPayout, matchStorePayment, storeSales } from './bank-payouts.js';
import { exactPayout } from './bank-stripe-payouts.js';
import { depositHint, isCardPaymentIn, storeOnDeposit } from './bank-deposit-hints.js';

export const DEPOSIT_ANSWERS = new Set([
  'payout',
  'consignment',
  'debt_repayment',
  'other_income',
  'refund',
  'transfer_in',
  'owner_contrib',
  'skip',
]);

export const OTHER_INCOME_CATEGORIES = [
  'Grant / Funding',
  'Interest & Bank Rebates',
  'Speaking / Workshop Fee',
  'Licensing & Rights',
  'Supplier Rebate / Credit',
  'Shipping Reimbursement',
  'Other Business Income',
];

function wordTokens(text) {
  return shopWords(text).split(/\s+/).filter(w => w.length >= 2);
}

function dayNum(isoDate) {
  return dayMs(isoDate) / 86400000;
}

/**
 * True when a non-copy bank line represents money coming into the account.
 * @param {any} line
 * @returns {boolean}
 */
export function isMoneyInLine(line) {
  if (!line || line.isCopy) return false;
  return bankLineDirection(line) === 'in';
}

/**
 * Positive dollar magnitude of a deposit line.
 * @param {any} line
 * @returns {number}
 */
export function depositAmount(line) {
  return fromCents(Math.abs(toCents(line?.amount)));
}

/**
 * Detect payment processor / transfer rail hints from bank text.
 * @param {any} line
 * @returns {{ processor: string, label: string } | null}
 */
export function detectProcessorPayout(line) {
  const text = [
    line?.description,
    line?.bankText,
    line?.shop,
    line?.merchant,
    line?.kind,
    line?.kindDetail,
    line?.plaidCategory,
  ].filter(Boolean).join(' ').toLowerCase();
  if (!text.trim()) return null;
  if (/\bstripe\b/i.test(text)) return { processor: 'stripe', label: 'Stripe payout' };
  if (/\bbig\s*cartel\b/i.test(text)) return { processor: 'bigcartel', label: 'Big Cartel payout' };
  if (/\bsquare\b|\bsq\s*\*/i.test(text)) return { processor: 'square', label: 'Square payout' };
  if (/\bpaypal\b/i.test(text)) return { processor: 'paypal', label: 'PayPal payout' };
  if (/\binterac\b|\be-?transfer\b|\betransfer\b|\bautodeposit\b/i.test(text)) {
    return { processor: 'interac', label: 'Interac e-Transfer' };
  }
  if (/\bshopify\b/i.test(text)) return { processor: 'shopify', label: 'Shopify payout' };
  return null;
}

/**
 * Compute normalized inflow amount of a direct sale history row.
 * @param {any} row
 * @returns {number}
 */
function saleRowGross(row) {
  const pay = row?.payment;
  if (pay && pay.convertedTotal != null && Number.isFinite(Number(pay.convertedTotal))) {
    return roundCents(Number(pay.convertedTotal));
  }
  const qty = Number(row?.qty) || 0;
  const price = Number(row?.price) || 0;
  return roundCents(qty * price);
}

const invoiceCurrency = (inv, bookCur) => normalizeCurrencyCode(inv.currencyCode || inv.currency, bookCur);

/** Why an invoice is never marked paid without asking, or ''. */
function unsureInvoice(inv, state, bookCur) {
  if (inv.status === 'paid') return 'That invoice is paid already';
  if (!inv.id) return 'Have a look at this one';
  if (inv.status === 'draft') return 'That invoice was never sent';
  if (bookCur && invoiceCurrency(inv, bookCur) !== bookCur) return 'Billed in another currency';
  const sales = new Set((inv.items || []).map(it => String(it?._ledgerId || '')).filter(Boolean));
  if (!sales.size) return '';
  const others = (state?.invoices || []).filter(o => o && o !== inv && !o.voided && !['void', 'cancelled'].includes(o.status));
  if (others.some(o => (o.items || []).some(it => sales.has(String(it?._ledgerId || ''))))) return 'Has a sale that is on another invoice';
  const rows = (state?.ledger || []).filter(l => l && sales.has(String(l.id)));
  return rows.length < sales.size || rows.some(l => l.voided || l.status !== 'pending') ? 'Check the sales on that invoice' : '';
}

/**
 * Build a unified pool of recorded business money-in targets across all books
 * (sales/payouts, consignment payments & open invoices, author debt repayments,
 * and refundable expenses).
 * @param {object} [ctx]
 * @param {object} [ctx.books]
 * @param {object} [ctx.states]
 * @param {any[]} [ctx.expenses]
 * @param {any[]} [ctx.bookCosts]
 * @param {any[]} [ctx.invoices]
 * @param {any[]} [ctx.debts]
 * @returns {Array<any>}
 */
export function buildDepositMatchPool({
  books = {},
  states = {},
  expenses = [],
  bookCosts = [],
  invoices = [],
  debts = [],
} = {}) {
  const pool = [];
  const seen = new Set();
  // '' when the book doesn't say, so its sales are still looked at.
  const bookCurrency = bookId => (books?.[bookId]?.currency ? getBookCurrencyCode(books[bookId]) : '');
  const saleId = (bookId, h) => `sale:${bookId}:${h.sheetsId || h.num || `${h.date}-${saleRowGross(h)}`}`;
  const push = (item) => {
    if (!item || !item.id || seen.has(item.id)) return;
    const cents = Math.abs(toCents(item.amount));
    if (cents <= 0) return;
    seen.add(item.id);
    pool.push({ ...item, amount: fromCents(cents), cents });
  };

  // Card payments and shops' sales come first, whole: one entry for each payment,
  // with the fee already off. The rows they stand for aren't listed again.
  for (const item of [...cardSales(states, books, { rowId: saleId }), ...storeSales(states, books, { bookCurrency })]) {
    push({
      ...item,
      amount: fromCents(item.net ?? item.gross),
      grossAmount: fromCents(item.gross),
      feeAmount: fromCents(item.fee),
      sublabel: item.sublabel || '',
      words: wordTokens([item.bookTitle, item.storeName, item.channel, item.label].filter(Boolean).join(' ')),
    });
    for (const id of item.members) seen.add(id);
  }

  for (const [bookId, state] of Object.entries(states || {})) {
    const book = books?.[bookId] || {};
    const bookTitle = book.title || bookId;

    // 1. Recorded sales (excluding consignment mirror copies which have their own Payment rows)
    addBookSales({ bookCurrency, saleId, push, bookId, state, bookTitle });

    // 2. Consignment Payment rows from book ledger
    addStorePayments({ push, bookId, state, bookTitle });

    // 3. Invoices (open/sent/paid in state.invoices)
    addInvoices({ bookCurrency, push, bookId, state, bookTitle });
  }

  // 4. Standalone invoices passed explicitly
  for (const inv of invoices || []) {
    if (!inv || inv.voided) continue;
    const amt = Math.abs(Number(inv.total ?? inv.amount ?? 0));
    const id = `inv:${inv.bookId || 'all'}:${inv.id || inv.invoiceNum}`;
    push({
      id,
      kind: 'invoice',
      answer: 'consignment',
      bookId: inv.bookId || '',
      date: String(inv.date || '').slice(0, 10),
      amount: amt,
      storeName: String(inv.storeName || inv.to || ''),
      invoiceNum: String(inv.invoiceNum || ''),
      label: [inv.invoiceNum || 'Invoice', inv.storeName || ''].filter(Boolean).join(' · '),
      sublabel: 'Consignment invoice',
      words: wordTokens([inv.storeName, inv.invoiceNum].filter(Boolean).join(' ')),
    });
  }

  // 5. Artist / author debt repayments
  addDebtsAndRefunds({ expenses, bookCosts, debts, push });

  return pool;
}

/** The sales written down for a book. */
function addBookSales({ bookCurrency, saleId, push, bookId, state, bookTitle }) {
  for (const h of state?.hist || []) {
    if (!h || h.voided || h.consignmentLink || h.gratuity) continue; // a gift brings nothing in
    const gross = saleRowGross(h);
    const fee = Number(h.stripeFee) || 0;
    const net = fee > 0 && gross > fee ? roundCents(gross - fee) : gross;
    push({
      id: saleId(bookId, h),
      kind: 'sale',
      answer: 'payout',
      currency: normalizeCurrencyCode(h.cur, bookCurrency(bookId)),
      bookId,
      bookTitle,
      date: String(h.date || '').slice(0, 10),
      amount: net,
      grossAmount: gross,
      feeAmount: roundCents(fee),
      channel: String(h.chan || ''),
      label: [bookTitle, h.chan || 'Sale', h.num || h.notes || ''].filter(Boolean).join(' · '),
      sublabel: h.notes ? String(h.notes) : '',
      words: wordTokens([bookTitle, h.chan, h.notes, h.num].filter(Boolean).join(' ')),
    });
  }
}

/** What stores paid for. */
function addStorePayments({ push, bookId, state, bookTitle }) {
  for (const l of state?.ledger || []) {
    if (!l || l.voided || l.type !== 'Payment') continue;
    const amt = Math.abs(Number(l.amountPaid ?? l.amountDue ?? l.amount ?? 0));
    const id = `consign:${bookId}:${l.sheetsId || `${l.storeName}-${l.date}-${amt}`}`;
    push({
      id,
      kind: 'consignment_payment',
      answer: 'consignment',
      bookId,
      bookTitle,
      date: String(l.date || '').slice(0, 10),
      amount: amt,
      storeName: String(l.storeName || ''),
      label: [l.storeName || 'Consignment store', bookTitle].filter(Boolean).join(' · '),
      sublabel: l.invoiceNum ? `Invoice ${l.invoiceNum}` : 'Consignment payment',
      words: wordTokens([l.storeName, l.invoiceNum, bookTitle].filter(Boolean).join(' ')),
    });
  }
}

/** A book's invoices. */
function addInvoices({ bookCurrency, push, bookId, state, bookTitle }) {
  for (const inv of state?.invoices || []) {
    if (!inv || inv.voided || inv.status === 'void' || inv.status === 'cancelled') continue;
    const amt = Math.abs(Number(inv.total ?? inv.amount ?? 0));
    const num = inv.invoiceNum || inv.num || '';
    push({
      id: invoiceId(bookId, inv),
      kind: 'invoice',
      answer: 'consignment',
      currency: invoiceCurrency(inv, bookCurrency(bookId)),
      unsure: unsureInvoice(inv, state, bookCurrency(bookId)),
      bookId,
      bookTitle,
      date: String(inv.date || inv.issuedDate || '').slice(0, 10),
      amount: amt,
      storeName: String(inv.storeName || inv.to || ''),
      invoiceNum: String(num),
      label: [num || 'Invoice', inv.storeName || bookTitle].filter(Boolean).join(' · '),
      sublabel: inv.status === 'paid' ? 'Paid invoice' : 'Invoice not marked paid yet',
      words: wordTokens([inv.storeName, inv.to, num, bookTitle].filter(Boolean).join(' ')),
    });
  }
}

/** Money authors paid back, and costs that came back. */
function addDebtsAndRefunds({ expenses, bookCosts, debts, push }) {
  for (const d of debts || []) {
    if (!d || d.settled || d.voided) continue;
    const amt = Math.abs(Number(d.remaining ?? d.amount ?? 0));
    const id = `debt:${d.id || `${d.bookId}-${d.author}`}`;
    push({
      id,
      kind: 'debt',
      answer: 'debt_repayment',
      bookId: d.bookId || '',
      date: String(d.date || '').slice(0, 10),
      amount: amt,
      label: [d.author || 'Author repayment', d.bookTitle || ''].filter(Boolean).join(' · '),
      sublabel: d.note || 'Author debt balance',
      words: wordTokens([d.author, d.bookTitle, d.note].filter(Boolean).join(' ')),
    });
  }

  // 6. Business expenses & book costs as potential vendor refunds
  for (const e of [...(expenses || []), ...(bookCosts || [])]) {
    if (!e || e.voided || e.deleted) continue;
    const amt = Math.abs(Number(e.amount ?? 0));
    const id = `refund_src:${e.id || `${e.date}-${e.desc}`}`;
    push({
      id,
      kind: 'expense_refund',
      answer: 'refund',
      bookId: e.bookId || '',
      date: String(e.date || '').slice(0, 10),
      amount: amt,
      label: `Refund: ${e.desc || e.vendor || 'Expense'}`,
      sublabel: canonicalExpenseCategory(e.cat || '', 'Other'),
      words: wordTokens([e.vendor, e.desc].filter(Boolean).join(' ')),
    });
  }
}

/** The most a deposit and a record may differ and still be the same money: 5 cents. */
const SAME_MONEY = 5;

/** @type {WeakMap<any[], ReturnType<typeof readPool>>} */
const poolsRead = new WeakMap();

/**
 * A pool read once, for a screen full of deposits that each look through it:
 * which records share a word with a deposit or are for its amount, and which
 * sales are from the days before it. Records keep the pool's order.
 * @param {any[]} pool
 */
function readPool(pool) {
  const byWord = new Map(), byCents = new Map(), byCurrency = new Map();
  const add = (map, key, i) => { const list = map.get(key); if (list) list.push(i); else map.set(key, [i]); };
  pool.forEach((item, i) => {
    if (!item || item.card) return;
    add(byCents, item.cents, i);
    for (const w of new Set(Array.isArray(item.words) ? item.words : [])) add(byWord, w, i);
  });
  const sales = pool.filter(item => item && !item.card && item.kind === 'sale');
  const salesNear = dayIndex(sales);
  const undated = sales.flatMap((s, i) => (Number.isFinite(dayNum(s.date)) ? [] : [i]));
  const inOrder = (list, places) => [...new Set(places)].sort((a, b) => a - b).map(i => list[i]);
  return {
    hasCards: pool.some(item => item?.card),
    /** Records in this currency, or that don't say theirs. */
    inCurrency(currency) {
      if (!byCurrency.has(currency)) byCurrency.set(currency, pool.filter(p => !p?.currency || p.currency === currency));
      return byCurrency.get(currency);
    },
    /** Records that share a word or are for the same money. */
    alike(words, cents) {
      const places = [];
      for (const w of words) for (const i of byWord.get(w) || []) places.push(i);
      for (let c = cents - SAME_MONEY; c <= cents + SAME_MONEY; c++) for (const i of byCents.get(c) || []) places.push(i);
      return inOrder(pool, places);
    },
    /** Sales from two weeks before a day to two days after, and those with no date. */
    salesAround: day => inOrder(sales, [...salesNear([day * 86400000], 14, 2), ...undated]),
  };
}

function poolRead(pool) {
  let read = poolsRead.get(pool);
  if (!read) poolsRead.set(pool, read = readPool(pool));
  return read;
}

/**
 * Bounded subset-sum matcher (up to `maxItems` = 4 sales within recent window)
 * to recognize a Stripe / Big Cartel / Square batch payout deposit.
 */
function findPayoutBatch(targetCents, salesNearby, maxItems = 4) {
  if (targetCents <= 0) return null;
  const nearby = salesNearby.filter(item => item.cents <= targetCents + 50).slice(0, 16);

  if (nearby.length < 2) return null;

  let bestCombo = null;
  function search(start, picked, sumCents) {
    if (bestCombo) return;
    if (picked.length >= 2 && Math.abs(sumCents - targetCents) <= 5) {
      bestCombo = picked.slice();
      return;
    }
    if (picked.length >= maxItems || sumCents > targetCents + 5) return;
    for (let i = start; i < nearby.length; i++) {
      const next = nearby[i];
      if (sumCents + next.cents > targetCents + 5) continue;
      picked.push(next);
      search(i + 1, picked, sumCents + next.cents);
      picked.pop();
      if (bestCombo) return;
    }
  }

  search(0, [], 0);
  if (!bestCombo) return null;

  const batchCents = bestCombo.reduce((s, r) => s + r.cents, 0);
  return {
    id: `batch:${bestCombo.map(r => r.id).join('+')}`,
    kind: 'payout_batch',
    answer: 'payout',
    amount: fromCents(batchCents),
    cents: batchCents,
    diffCents: Math.abs(targetCents - batchCents),
    date: bestCombo[0].date,
    label: `${bestCombo.length} sales bundled (${bestCombo.map(r => r.label.split(' · ')[0]).filter((v, i, a) => a.indexOf(v) === i).join(', ')})`,
    sublabel: bestCombo.map(r => `${r.date || '—'} · $${r.amount.toFixed(2)}`).join(' + '),
    items: bestCombo,
    score: 92,
  };
}

/**
 * Find the best matching business income / refund candidates for a Money-In bank line.
 * @param {any} line
 * @param {any[]} pool
 * @param {{ maxDays?: number, usedIds?: Set<string> | null, limit?: number, store?: string, payout?: any }} [opts]
 * @returns {{ candidates: any[], best: any | null }}
 */
export function matchDepositCandidate(line, pool, { maxDays = 14, usedIds = null, limit = 8, store = '', payout = null } = {}) {
  const targetCents = Math.abs(toCents(line?.amount));
  if (!line || targetCents <= 0) return { candidates: [], best: null };

  const lineDay = dayNum(line.date);
  const words = new Set(wordTokens([line.shop, prettyShop(line.description), line.description, line.bankText].filter(Boolean).join(' ')));
  const proc = detectProcessorPayout(line);
  const currency = String(line.currency || 'CAD').toUpperCase();
  const candidates = [];
  const read = poolRead(pool || []);

  // Stripe's own list of what is in the payout beats anything worked out from amounts.
  if (payout) {
    const exact = exactPayout(payout, pool, usedIds);
    return { candidates: [exact], best: exact };
  }
  // A Stripe payout is card sales less their fees and nothing else, so it is
  // matched to those alone: a cash sale for the same amount isn't it.
  if (proc?.processor === 'stripe' && read.hasCards) {
    const run = currency === 'CAD' ? matchCardPayout(targetCents, line.date, pool, usedIds) : null;
    return { candidates: run ? [run] : [], best: run };
  }
  const paidBy = matchStorePayment(targetCents, line.date, read.inCurrency(currency), store, usedIds);
  if (paidBy) candidates.push(paidBy);

  for (const item of read.alike(words, targetCents)) {
    if (isUsed(item, usedIds) || paidBy?.ids.includes(item.id)) continue;
    if (item.currency && item.currency !== currency) continue;
    const diffCents = Math.abs(targetCents - item.cents);
    const itemWords = Array.isArray(item.words) ? item.words : [];
    const wordHits = itemWords.filter(w => words.has(w)).length;
    const sameSignPct = targetCents > 0 ? diffCents / targetCents : 1;

    const itemDay = dayNum(item.date);
    const daysApart = (Number.isFinite(lineDay) && Number.isFinite(itemDay)) ? Math.abs(lineDay - itemDay) : 0;

    // Money back comes from the shop that was paid, after it was paid.
    if (item.kind === 'expense_refund' && (wordHits === 0 || proc || itemDay > lineDay)) continue;
    if (daysApart > maxDays * 2 && wordHits === 0) continue;
    if (diffCents > SAME_MONEY && (wordHits === 0 || sameSignPct > 0.15)) continue;

    let score = 0;
    if (diffCents === 0) score += 70;
    else if (diffCents <= 5) score += 60;
    else score += Math.max(10, Math.round(45 * (1 - sameSignPct)));

    if (daysApart <= 3) score += 20;
    else if (daysApart <= 7) score += 12;
    else if (daysApart <= maxDays) score += 6;

    score += Math.min(20, wordHits * 10);

    if (proc && item.kind === 'sale') score += 8;
    if (proc?.processor === 'interac' && ['consignment_payment', 'store_sale', 'invoice', 'debt'].includes(item.kind)) {
      score += 10;
    }

    candidates.push({
      ...item,
      diffCents,
      daysApart,
      score,
    });
  }

  const hasSingleExact = paidBy || candidates.some(c => c.diffCents <= 2 && c.kind !== 'expense_refund');
  if (!hasSingleExact) {
    const batch = Number.isFinite(lineDay)
      ? findPayoutBatch(targetCents, read.salesAround(lineDay).filter(p => !isUsed(p, usedIds) && (!p.currency || p.currency === currency)))
      : null;
    if (batch) candidates.push(batch);
  }

  candidates.sort((a, b) => (b.score - a.score) || (a.diffCents - b.diffCents) || (a.daysApart - b.daysApart));
  const top = candidates.slice(0, limit);
  return {
    candidates: top,
    // Something for a different amount can be looked at, but is never offered as the match.
    best: top[0] && top[0].score >= 70 && top[0].diffCents <= 5 ? top[0] : null,
  };
}

const isUsed = (item, used) => Boolean(used && (used.has(item.id) || item.members?.some(m => used.has(m))));

/** Every ledger record a saved match, or a match on offer, stands for. */
export function matchedIds(link) {
  if (!link) return [];
  const raw = typeof link === 'object' ? (Array.isArray(link.ids) && link.ids.length ? link.ids : [link.id]) : [link];
  return raw.filter(Boolean).flatMap(id => String(id).replace(/^batch:/, '').split('+'));
}

/** What a saved match is called, for one saved before its name was kept. */
function linkLabel(link, byId) {
  if (!link) return '';
  if (typeof link === 'object' && link.label) return link.label;
  const ids = matchedIds(link);
  const known = ids.map(id => byId.get(id)?.label).filter(Boolean);
  return ids.length === 1 && known.length ? known[0] : `${ids.length} record${ids.length === 1 ? '' : 's'} in your books`;
}

/**
 * Partition all Money-In lines into clear accounting workflow buckets.
 * @param {any[]} lines
 * @param {Record<string, any>} opts
 * @returns {{
 *   ready: any[], review: any[], matched: any[], filedIncome: any[],
 *   transferIn: any[], ownerContrib: any[], skipped: any[], all: any[]
 * }}
 */
export function sortDeposits(lines, /** @type {{ depositAnswers?: Record<string, any>, depositLinks?: Record<string, any>, incomeFiledIds?: Set<any>, copyIds?: Set<any>, transferInMap?: Map<any, any>, refundMap?: Map<any, any>, refundHints?: Map<any, any>, stores?: any[], rules?: any[], pool?: any[], payouts?: Map<any, any> }} */ {
  depositAnswers = {},
  depositLinks = {},
  incomeFiledIds = new Set(),
  copyIds = new Set(),
  transferInMap = new Map(),
  refundMap = new Map(),
  refundHints = new Map(),
  stores = [],
  rules = [],
  pool = [],
  payouts = new Map(),
} = {}) {
  const ready = [];
  const review = [];
  const matched = [];
  const filedIncome = [];
  const transferIn = [];
  const ownerContrib = [];
  const skipped = [];
  const all = [];

  const sortedLines = (lines || [])
    .filter(l => isMoneyInLine(l) && !(copyIds instanceof Set && copyIds.has(l.id)))
    .slice()
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

  const poolById = new Map();
  for (const item of pool) for (const id of [item.id, ...(item.members || [])]) poolById.set(id, item);
  // A sale already matched to one deposit is never offered to another.
  const used = new Set(Object.values(depositLinks || {}).flatMap(matchedIds));
  const waiting = [];

  for (const line of sortedLines) {
    const ansObj = depositAnswers?.[line.id];
    const ans = typeof ansObj === 'string' ? ansObj : (ansObj?.value || ansObj?.as || '');
    // Put back by hand: it waits for an answer, and the app doesn't sort it again.
    const movedBack = Boolean(ansObj && typeof ansObj === 'object' && !ans && !ansObj.undone);
    const rawLink = depositLinks?.[line.id];
    const linked = rawLink && typeof rawLink === 'object'
      ? ((rawLink.id || (Array.isArray(rawLink.ids) && rawLink.ids.some(Boolean))) ? rawLink : null)
      : (rawLink || null);
    const isTransferIn = transferInMap instanceof Map ? transferInMap.has(line.id) : false;
    const isRefundPair = refundMap instanceof Map ? refundMap.has(line.id) : false;
    const proc = detectProcessorPayout(line);
    const rule = findMatchingBankRule(rules, line, { direction: 'in' });
    const amount = depositAmount(line);
    const payee = line.shop || prettyShop(line.description) || line.description || '';

    const row = {
      line,
      payee,
      account: accountOf(line).name,
      amount,
      ans,
      linked,
      linkedLabel: linkLabel(linked, poolById),
      rule,
      proc,
      store: storeOnDeposit(line, stores),
      hint: null,
      bestMatch: null,
      candidates: [],
      refundChargeId: isRefundPair ? refundMap.get(line.id) : null,
      transferOutId: isTransferIn ? transferInMap.get(line.id) : null,
      isFiledIncome: incomeFiledIds.has(line.id),
    };
    all.push(row);

    if (ans === 'skip') {
      skipped.push(row);
      continue;
    }
    if (ans === 'owner_contrib') {
      ownerContrib.push(row);
      continue;
    }
    if (ans === 'transfer_in' || (!ans && !linked && !movedBack && (isTransferIn || isCardPaymentIn(line)))) {
      transferIn.push(row);
      continue;
    }
    if (ans === 'other_income') {
      if (row.isFiledIncome) filedIncome.push(row);
      else ready.push(row);
      continue;
    }
    if (ans === 'payout' || ans === 'consignment' || ans === 'debt_repayment' || ans === 'refund' || linked || (isRefundPair && !movedBack)) {
      matched.push(row);
      continue;
    }

    waiting.push(row);
  }

  const offer = row => {
    const found = matchDepositCandidate(row.line, pool, { usedIds: used, store: row.store, payout: payouts.get(row.line.id) || null });
    row.bestMatch = found.best;
    row.candidates = found.candidates;
  };
  waiting.forEach(offer);
  // The surest match takes its sales first, then the oldest deposit; one that
  // wanted the same sales looks again among what is left.
  for (const row of waiting.filter(r => r.bestMatch).sort((a, b) => (b.bestMatch.score - a.bestMatch.score) || String(a.line.date).localeCompare(String(b.line.date)))) {
    if (matchedIds(row.bestMatch).some(id => used.has(id))) offer(row);
    matchedIds(row.bestMatch).forEach(id => used.add(id));
  }
  for (const row of waiting) {
    if (!row.bestMatch) {
      row.hint = depositHint(row.line, { ...row, refundOf: refundHints.get(row.line.id) || null, answers: DEPOSIT_ANSWERS, categories: OTHER_INCOME_CATEGORIES });
    }
    (row.bestMatch || row.hint ? ready : review).push(row);
  }

  return { ready, review, matched, filedIncome, transferIn, ownerContrib, skipped, all };
}

/**
 * Extract Other Business Income entries ready to write to TAX_CENTER.businessIncome.
 * @param {any[]} lines
 * @param {Record<string, any>} depositAnswers
 * @param {{ memos?: Record<string, any>, categories?: Record<string, any>, filedIds?: Set<string>, copyIds?: Set<string> }} [opts]
 * @returns {Array<{ bankLine: string, date: string, amount: number, desc: string, cat: string, account: string }>}
 */
export function depositsToFileIncome(lines, depositAnswers = {}, { memos = {}, categories = {}, filedIds = new Set(), copyIds = new Set() } = {}) {
  const out = [];
  for (const line of lines || []) {
    if (!isMoneyInLine(line) || (copyIds instanceof Set && copyIds.has(line.id))) continue;
    if (filedIds.has(line.id)) continue;
    const ansObj = depositAnswers?.[line.id];
    const ans = typeof ansObj === 'string' ? ansObj : (ansObj?.value || ansObj?.as || '');
    if (ans !== 'other_income') continue;
    const catObj = categories?.[line.id];
    const cat = (typeof catObj === 'string' ? catObj : (catObj?.value || ansObj?.cat)) || 'Other Business Income';
    const memoObj = memos?.[line.id];
    const memo = typeof memoObj === 'string' ? memoObj : (memoObj?.value || '');
    const title = line.shop || prettyShop(line.description) || line.description || 'Other Business Income';
    out.push({
      bankLine: line.id,
      date: String(line.date || '').slice(0, 10),
      amount: roundCents(Math.abs(Number(line.amount) || 0)),
      desc: memo ? `${title} — ${memo}` : String(title),
      cat,
      account: accountOf(line).name,
    });
  }
  return out;
}

/** Total dollar helper exposed cleanly for deposit summaries. */
export function sumDeposits(rows) {
  return sumMoney(rows, r => r.amount ?? depositAmount(r.line || r));
}
