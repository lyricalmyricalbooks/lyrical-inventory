// Keeping the Bank check honest against the whole ledger.
//
// Three guards, each from how QuickBooks, Xero and Wave keep a bank feed from
// counting a cost twice (a bank line is proof of a cost, never a second cost):
//   1. bookCostsForBank: costs entered on a book's own Expenses page join the
//      receipts a charge can match, beside the Tax Centre's business costs.
//   2. bankCopies: the same charge held twice (a downloaded statement and the
//      connected bank, or one account connected twice) counts once.
//   3. nearReceipt: before a charge is filed as a new cost, look wider for a
//      cost already in the ledger that it probably paid (an invoice entered
//      weeks before paying it, a tip, a pump hold, another currency).
// Pure, no dependencies beyond the shared helpers.

import { shopWords } from './bank-match.js';
import { textSimilarity } from './receipt-match.js';

const cents = value => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 100) : null);

function dayGap(from, to) {
  const x = Date.parse(`${String(from || '').slice(0, 10)}T00:00:00Z`);
  const y = Date.parse(`${String(to || '').slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(x) && Number.isFinite(y) ? Math.round((y - x) / 86400000) : null;
}

/** "CA$", "$", "cad" → "CAD"; "US$" → "USD"; "€" → "EUR". Unknown → `fallback`. */
export function currencyCode(value, fallback = 'CAD') {
  const s = String(value ?? '').trim();
  if (!s) return fallback;
  if (/^[A-Za-z]{3}$/.test(s)) return s.toUpperCase();
  if (s === '$' || /^C(?:A)?\$$/i.test(s)) return 'CAD';
  if (/^US\$$/i.test(s)) return 'USD';
  if (s === '€') return 'EUR';
  if (s === '£') return 'GBP';
  return fallback;
}

/** The id a book's cost carries on the Bank check: never the same as a business row's. */
export const bookCostId = (bookId, id) => `book:${bookId}:${id}`;

/**
 * Costs from every book's Expenses page, shaped like business expenses so the
 * bank matcher can pair a charge with them. A gifted copy (no money left the
 * account) and removed rows are left out. Each carries `bookCost: true`,
 * `bookId`, `bookTitle` and `rawId` so the screen can link back to it.
 */
export function bookCostsForBank(states, books = {}) {
  const out = [];
  for (const [bookId, state] of Object.entries(states || {})) {
    const list = Array.isArray(state?.expenses) ? state.expenses : [];
    const book = books?.[bookId] || {};
    const bookCurrency = currencyCode(book.currency, 'CAD');
    for (const e of list) {
      if (!e || e.id == null || e.deleted || e.voided || e.gratuity) continue;
      const amount = Number(e.amount);
      if (!(amount > 0)) continue;
      out.push({
        ...e,
        id: bookCostId(bookId, e.id),
        rawId: e.id,
        amount,
        currency: currencyCode(e.currency, bookCurrency),
        bookCost: true,
        bookId: String(bookId),
        bookTitle: String(book.title || '').slice(0, 120),
      });
    }
  }
  return out;
}

// ── The same charge held twice ──────────────────────────────────────────────
const fromFile = line => String(line?.id || '').startsWith('csv:') || String(line?.source || '').startsWith('file');
const holder = line => line.accountId || line.source || '';
const plainWords = text => String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const sameWords = (x, y) => plainWords(x) !== '' && plainWords(x) === plainWords(y);

/**
 * Whether two lines are one charge seen twice: the same money out, a day or
 * two apart, from the same shop, and from two different places (a statement
 * file and the connected bank, or the same card connected twice). Two charges
 * from ONE place are two charges: the bank really did take the money twice.
 */
function sameCharge(a, b) {
  if (a.id === b.id || cents(a.amount) !== cents(b.amount) || !(a.amount > 0)) return false;
  if ((a.currency || 'CAD') !== (b.currency || 'CAD')) return false;
  const gap = dayGap(a.date, b.date);
  if (gap === null || Math.abs(gap) > 2) return false;
  const fileA = fromFile(a), fileB = fromFile(b);
  if (fileA && fileB) return false;                 // two rows of statement files: kept apart by mergeLines already
  if (!fileA && !fileB) {
    // Two connected-bank lines: only the same account connected twice (a bank
    // linked again, or a card added as a second link) is one charge. Same
    // name and last digits, or, for a charge saved before the app kept the
    // account's name, the bank's very same words on the very same day.
    if (holder(a) === holder(b) || gap !== 0) return false;
    if (a.account && b.account) { if (a.account !== b.account) return false; }
    else return sameWords(a.description, b.description) || sameWords(a.bankText, b.bankText);
  }
  if (a.shopId && b.shopId) return a.shopId === b.shopId;
  const words = [shopWords([a.description, a.bankText].join(' ')), shopWords([b.description, b.bankText].join(' '))];
  if (!words[0] || !words[1]) return String(a.description || '').toLowerCase() === String(b.description || '').toLowerCase();
  return textSimilarity(words[0], words[1]) >= 0.5;
}

/**
 * Charges that are a copy of another charge held. Returns Map(copyId → keptId).
 * The kept one is the one you already answered or linked, else the connected
 * bank's, else the older id. A copy is a copy even when it was answered (one
 * answer on a shop group used to answer both copies and file the cost twice);
 * only Move back on a copy (`notCopy`) says it is a charge of its own.
 */
export function bankCopies(lines, { answers = {}, links = {} } = {}) {
  const out = new Map();
  const list = (lines || []).filter(l => l && l.amount > 0 && l.date);
  const touched = l => !!(answers?.[l.id]?.as || (links?.[l.id] && links[l.id] !== 'nomatch'));
  const rank = l => (touched(l) ? 0 : 2) + (fromFile(l) ? 1 : 0);
  const byAmount = new Map();
  for (const l of list) {
    const key = `${cents(l.amount)}:${l.currency || 'CAD'}`;
    if (!byAmount.has(key)) byAmount.set(key, []);
    byAmount.get(key).push(l);
  }
  for (const group of byAmount.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => rank(a) - rank(b) || (a.id < b.id ? -1 : 1));
    for (let i = 0; i < group.length; i++) {
      const keep = group[i];
      if (out.has(keep.id)) continue;
      for (let j = i + 1; j < group.length; j++) {
        const copy = group[j];
        if (out.has(copy.id) || answers?.[copy.id]?.notCopy || answers?.[keep.id]?.notCopy) continue;
        if ([...out.values()].includes(copy.id)) continue;
        if (sameCharge(keep, copy)) { out.set(copy.id, keep.id); break; }
      }
    }
  }
  return out;
}

// ── Looking wider before filing ─────────────────────────────────────────────
// QuickBooks offers a cost already in the books when it has the same amount
// from 90 days before to 20 days after the bank's date.
export const WIDE_DAYS_BEFORE = 90;
export const WIDE_DAYS_AFTER = 20;
const NEAR_DAYS = 7;

/**
 * A cost already in the ledger that this charge probably paid, though the
 * strict match missed it. Returns {expense, why} or null. Never decides: the
 * screen asks "Is this the same as …?".
 *   - the same amount, entered up to 90 days before or 20 days after (a bill
 *     entered on its invoice date, paid later), when the shop agrees or the
 *     days are close;
 *   - within a week, the same shop, the charge a little MORE than the receipt
 *     (a tip, a pump hold settled higher) or a dollar or two either way;
 *   - within a week, the same shop, in another currency.
 * `pool` holds only costs no other charge has claimed.
 */
export function nearReceipt(line, pool) {
  if (!line || !(line.amount > 0)) return null;
  const lineCents = cents(line.amount);
  const words = shopWords([line.description, line.bankText].filter(Boolean).join(' '));
  const days = [line.bought, line.date].filter(Boolean);
  let best = null, bestScore = -Infinity;
  for (const e of pool || []) {
    if (!e || e.deleted || e.voided || e.bankLine) continue;
    const amount = Number(e.amount);
    if (!(amount > 0)) continue;
    const gaps = days.map(d => dayGap(e.date, d)).filter(g => g !== null);
    if (!gaps.length) continue;
    const gap = gaps.reduce((m, g) => (Math.abs(g) < Math.abs(m) ? g : m));
    const name = words ? textSimilarity(words, shopWords([e.vendor, e.desc].filter(Boolean).join(' '))) : 0;
    const shopId = line.shopId && e.shopId && line.shopId === e.shopId;
    const sameShop = shopId || name >= 0.5;
    const sameCurrency = !e.currency || (e.currency || 'CAD') === (line.currency || 'CAD');
    let score = -Infinity, why = '';
    if (sameCurrency && cents(amount) === lineCents && gap <= WIDE_DAYS_BEFORE && gap >= -WIDE_DAYS_AFTER
      && (sameShop || name >= 0.34 || Math.abs(gap) <= 10)) {
      score = 300 + name * 50 - Math.abs(gap);
      why = Math.abs(gap) > 5
        ? `Same amount, entered ${Math.abs(gap)} days ${gap > 0 ? 'before' : 'after'} the charge`
        : 'Same amount and the same days';
    } else if (sameShop && Math.abs(gap) <= NEAR_DAYS) {
      if (sameCurrency) {
        const diff = lineCents - cents(amount);
        const tip = diff > 0 && diff <= Math.max(500, Math.round(cents(amount) * 0.3));
        const small = Math.abs(diff) <= 200;
        if (tip || small) {
          score = 200 + name * 50 - Math.abs(gap) - Math.abs(diff) / 100;
          why = diff > 0 && !small ? 'Same shop, the charge a little higher (a tip or a hold)' : 'Same shop, nearly the same amount';
        }
      } else {
        score = 100 + name * 50 - Math.abs(gap);
        why = `Same shop, paid in ${e.currency}`;
      }
    }
    if (score > bestScore) { best = { expense: e, why }; bestScore = score; }
  }
  return best;
}

// ── Charges the bank took back ──────────────────────────────────────────────
const GONE_KEEP = 3000;

/**
 * Remember the charges a connected bank removed ({lineId: time}), so another
 * device's older copy can't bring them back when the two are put together.
 * `ids` are Plaid's transaction ids or line ids. Keeps the newest 3,000.
 */
export function forgetGone(gone, ids, now = Date.now()) {
  const out = { ...(gone && typeof gone === 'object' && !Array.isArray(gone) ? gone : {}) };
  for (const raw of ids || []) {
    const id = String(raw || '');
    if (!id) continue;
    out[id.startsWith('plaid:') ? id : `plaid:${id}`] = now;
  }
  const keys = Object.keys(out);
  if (keys.length <= GONE_KEEP) return out;
  return Object.fromEntries(keys.sort((a, b) => Number(out[b]) - Number(out[a])).slice(0, GONE_KEEP).map(k => [k, out[k]]));
}

/** Both devices' lists of removed charges, put together. */
export function mergeGone(a, b) {
  const out = { ...(a && typeof a === 'object' ? a : {}) };
  for (const [id, at] of Object.entries(b && typeof b === 'object' ? b : {})) if (!(Number(out[id]) >= Number(at))) out[id] = at;
  return out;
}

// ── One bank charge, one ledger row ─────────────────────────────────────────
const receiptOn = row => !!(row.receipt || (Array.isArray(row.receiptFiles) && row.receiptFiles.length) || row.attachmentId || row.emailMsgId);

/**
 * Ledger rows the Bank check filed twice for one charge: two devices each
 * filing it before they saw the other's row (the save merge keeps both), or a
 * row left behind after the charge was linked to a receipt or a subscription
 * on another device. Returns [{lineId, keep, drop}], `keep` the row the charge
 * is linked to (else the one with a receipt, else the first filed) and `drop`
 * the extra rows to take out. A subscription's own charge is never dropped,
 * nor a row with a receipt on it.
 *
 * @param {object[]} expenses  the Tax Centre's business expenses
 * @param {object} links       bank line id → the row or receipt it is linked to
 */
export function bankRowDoubles(expenses, links = {}) {
  const live = (expenses || []).filter(e => e && !e.deleted && !e.voided);
  const byId = new Map(live.map(e => [String(e.id), e]));
  const groups = new Map();
  for (const e of live) {
    const line = String(e.bankLine || '');
    if (!line || e.recurringId) continue;
    if (!groups.has(line)) groups.set(line, []);
    groups.get(line).push(e);
  }
  const out = [];
  for (const [lineId, rows] of groups) {
    const link = links?.[lineId];
    const target = link && link !== 'none' && link !== 'nomatch' ? byId.get(String(link)) : null;
    // Linked to something else that counts it (a receipt, a subscription's
    // charge): every bank row of its own is extra.
    if (target && !rows.includes(target)) {
      const drop = rows.filter(r => !receiptOn(r));
      if (drop.length) out.push({ lineId, keep: target, drop });
      continue;
    }
    if (rows.length < 2) continue;
    const ranked = [...rows].sort((a, b) => (b === target) - (a === target) || receiptOn(b) - receiptOn(a) || Number(a.id) - Number(b.id));
    const keep = ranked[0];
    const drop = ranked.slice(1).filter(r => !receiptOn(r));
    if (drop.length) out.push({ lineId, keep, drop });
  }
  return out;
}
