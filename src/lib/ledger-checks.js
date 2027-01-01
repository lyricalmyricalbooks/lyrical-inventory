// Looking over the costs for mistakes: runs every check and puts what it finds in order. Nothing here changes a record.
//
// ── LEDGER CHECKS ────────────────────────────────────────────────────────
//
// Mistakes in costs that ARE in the books: the same cost entered twice, an
// amount with a slipped decimal, a date in the wrong year, a shop billed in the
// wrong currency, and costs left as "Other" that the owner's own habits say
// belong somewhere. (Costs missing from the books are deduction-gaps.js; costs
// whose wording fights their category are category-fit.js; a receipt filed
// beside the subscription charge it belongs to is findSubscriptionDoubles.
// Each of those keeps its own finding, and nothing here repeats one.)
//
// Every finding is evidence from THIS ledger, never a guess from outside
// knowledge: "you've paid Canva 12.99 six times, this one says 129.90" is a fact
// about the books and is wrong only if the books are. Each finding carries the
// reasons in plain words, so the owner can see why it was raised.
//
// Nothing here changes a figure. It finds; the owner decides (a hand choice
// always wins — see the expense sorting rules). Pure: no DOM, no storage.
import { allCanonicalExpenses } from './expense-categories.js';
import { findBankDoubleCharges, findLikelyDoubles } from './ledger-checks-doubles.js';
import { findMissingReceipts, findNewShopCharges, findPriceJumps, findUnusualAmounts } from './ledger-checks-odd.js';
import { findSaleSlips } from './ledger-checks-sales.js';
import { findAmountSlips, findCurrencySlips, findMissingRates, findMixedCategories, findOddDates, suggestCategories } from './ledger-checks-slips.js';
import { str, upper } from './ledger-checks-words.js';
import { getBookCurrencyCode, normalizeCurrencyCode } from './money.js';
import { findSubscriptionDoubles } from './subscription-receipts.js';

export { DOUBLE_WINDOW_DAYS, vendorTokens, vendorKey, nameSimilarity, sourceOf } from './ledger-checks-words.js';
export { findLikelyDoubles, findBankDoubleCharges } from './ledger-checks-doubles.js';
export { findAmountSlips, findOddDates, findCurrencySlips, suggestCategories, findMixedCategories, findMissingRates } from './ledger-checks-slips.js';
export { findPriceJumps, RECEIPT_MIN, findMissingReceipts, findUnusualAmounts, findNewShopCharges } from './ledger-checks-odd.js';
export { findSaleSlips } from './ledger-checks-sales.js';

/** The key a "never flag this shop for this" answer is kept under. */
export function quietKey(kind, shopKey) {
  return `${kind}|${shopKey}`;
}

/** Whether the owner asked never to be told this kind of thing about this shop. */
export function isQuieted(finding, quiet = {}) {
  const k = finding?.shop?.key;
  return !!(k && quiet && typeof quiet === 'object' && quiet[quietKey(finding.kind, k)]);
}

const KIND_ORDER = { double: 0, 'bank-double': 1, 'sale-double': 2, amount: 3, tax: 4, 'sale-price': 5, date: 6, currency: 7, rate: 8, price: 9, receipt: 10, mixedcat: 11, category: 12, unusual: 13, newshop: 14 };
const LEVEL_ORDER = { high: 0, check: 1, note: 2 };
/** Softer checks that stay quiet about a row a stronger card already covers. */
const SOFT_KINDS = new Set(['category', 'receipt', 'unusual', 'newshop']);

/**
 * Every check over every live expense (business costs and each book's), most
 * urgent first.
 *
 * @param {Record<string, any>} ctx  { taxCenter, states, books, today: 'YYYY-MM-DD', bankLines?: object[] }
 * @returns {{ findings: Record<string, any>[], counts: Record<string, number>, checked: number, quieted: number }}
 */
export function runLedgerChecks(ctx = {}) {
  const base = upper(ctx.taxCenter?.settings?.baseCurrency) || 'CAD';
  const bookCur = (bookId) => (ctx.books?.[bookId] ? normalizeCurrencyCode(getBookCurrencyCode(ctx.books[bookId]), base) : base);
  const expenses = allCanonicalExpenses(ctx).map(e => ({ ...e, _cur: e._scope === 'book' ? bookCur(e._bookId) : base }));

  // A receipt filed beside its subscription charge already has its own card.
  const exclude = new Set(
    findSubscriptionDoubles(ctx.taxCenter?.recurring || [], ctx.taxCenter?.businessExpenses || [])
      .map(p => String(p.expense?.id))
  );
  const credits = expenses.filter(e => !(Number(e.amount) < 0));

  const findings = [
    ...findLikelyDoubles(credits, { exclude }),
    ...findAmountSlips(credits),
    ...findOddDates(expenses, { today: ctx.today }),
    ...findCurrencySlips(credits),
    ...findMissingRates(credits, base),
    ...suggestCategories(credits, { rules: ctx.taxCenter?.expenseRules || [] }),
    ...findBankDoubleCharges(ctx.bankLines || []),
    ...findPriceJumps({ lines: ctx.bankLines || [], subscriptions: ctx.taxCenter?.recurring || [], expenses: ctx.taxCenter?.businessExpenses || [] }),
    ...findSaleSlips({ states: ctx.states, books: ctx.books }),
    ...findMissingReceipts(credits, { today: ctx.today, base }),
    ...findMixedCategories(credits),
    ...findUnusualAmounts(credits, { today: ctx.today, base }),
    ...findNewShopCharges(credits, { today: ctx.today, base }),
  ];

  // One card per row per kind; a row in a "double" is not also nagged about by the softer checks.
  const inDouble = new Set(findings.filter(f => f.kind === 'double').flatMap(f => f.rows.map(r => `${r.scope}:${r.bookId || ''}:${r.id}`)));
  // A row with a typing-slip card is not also called "unusual".
  const slipped = new Set(findings.filter(f => f.kind === 'amount' || f.kind === 'tax').flatMap(f => f.rows.map(r => `${r.scope}:${r.bookId || ''}:${r.id}`)));
  const quiet = ctx.quiet || ctx.taxCenter?.checkQuiet || {};
  let quieted = 0;
  const seen = new Set();
  const kept = findings.filter(f => {
    if (seen.has(f.id)) return false;
    seen.add(f.id);
    const first = f.rows[0] && `${f.rows[0].scope}:${f.rows[0].bookId || ''}:${f.rows[0].id}`;
    if (SOFT_KINDS.has(f.kind) && first && (inDouble.has(first) || (f.kind === 'unusual' && slipped.has(first)))) return false;
    if (isQuieted(f, quiet)) { quieted += 1; return false; }
    return true;
  });

  kept.sort((a, b) => (LEVEL_ORDER[a.level] ?? 1) - (LEVEL_ORDER[b.level] ?? 1)
    || KIND_ORDER[a.kind] - KIND_ORDER[b.kind]
    || str(b.rows[0]?.date).localeCompare(str(a.rows[0]?.date)));

  const counts = kept.reduce((acc, f) => { acc[f.kind] = (acc[f.kind] || 0) + 1; return acc; }, {});
  return { findings: kept, counts, checked: expenses.length, quieted };
}

/**
 * The fields that move onto the kept copy when two copies of one cost become
 * one: receipts, the bank link and the email it came from. Only what the kept
 * row lacks is filled, so nothing the owner chose is overwritten.
 */
export function foldFields(keep = {}, drop = {}) {
  const files = [...new Set([
    ...(Array.isArray(keep.receiptFiles) ? keep.receiptFiles : (keep.receipt ? [keep.receipt] : [])),
    ...(Array.isArray(drop.receiptFiles) ? drop.receiptFiles : (drop.receipt ? [drop.receipt] : [])),
  ].filter(Boolean))];
  const out = {};
  if (files.length && !(Array.isArray(keep.receiptFiles) && keep.receiptFiles.length === files.length)) {
    out.receiptFiles = files;
    out.receipt = keep.receipt || files[0];
  }
  for (const k of ['receiptCloudAt', 'emailMsgId', 'emailUrl', 'vendor']) {
    if (drop[k] && !keep[k]) out[k] = drop[k];
  }
  if (str(drop.bankLine) && !str(keep.bankLine)) {
    out.bankLine = drop.bankLine;
    for (const k of ['bankDate', 'bankAmount', 'paidWith']) if (drop[k] != null && keep[k] == null) out[k] = drop[k];
  }
  return out;
}
