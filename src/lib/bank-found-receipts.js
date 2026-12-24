// Which emailed receipt, already read by the Gmail finder, looks like the one a
// cost is missing. Offered only when the amount is the same to the cent, the
// shop is the same and the days fit, and only when nothing else fits as well:
// a wrong receipt on a cost is worse than none. Pure and tested; the owner
// always says yes before anything is added.

import { shopWords } from './bank-match.js';
import { toCents } from './cents.js';
import { receiptDuplicate } from './receipt-finder.js';
import { sameOrderElsewhere } from './receipt-signals.js';

const DAYS_BEFORE = 2;   // a card hold can post before the receipt is written
const DAYS_AFTER = 7;    // a card charge can post up to a week after it
const SMALL_WORDS = new Set(['the', 'and', 'for', 'les', 'des']);

const words = text => shopWords(String(text || '').replace(/['’]/g, '')).split(' ').filter(w => w.length > 2 && !SMALL_WORDS.has(w));
const squash = text => words(text).join('');

/** The bank's words and the receipt's name the same shop: the name's first word has to be there, not just a city. */
function sameShop(description, vendor) {
  const bank = words(description), shop = words(vendor);
  if (!bank.length || !shop.length) return false;
  if (squash(vendor).length > 4 && squash(description).includes(squash(vendor))) return true;
  return bank.includes(shop[0]) && shop.filter(w => bank.includes(w)).length / Math.min(bank.length, shop.length) >= 0.5;
}

function daysApart(line, date) {
  const gaps = [line.bought, line.date].map(day => Math.round((Date.parse(day) - Date.parse(date)) / 86400000)).filter(g => g >= -DAYS_BEFORE && g <= DAYS_AFTER);
  return gaps.length ? Math.min(...gaps.map(Math.abs)) : null;
}

/** The one closest option, or null when two are as close. */
function clearBest(options) {
  const [first, second] = [...options].sort((a, b) => a.gap - b.gap);
  return first && (!second || second.gap > first.gap) ? first : null;
}

/**
 * @param {{ id: string, line: any, expense: any }[]} rows  missingReceipts()
 * @param {any[]} drafts  the finder's receipts
 * @param {object} [o]
 * @param {any[]} [o.expenses]  the expense ledger, so a receipt another cost already has is never offered
 * @param {(lineId: string) => string[]} [o.turnedDown]  receipts the owner said no to for that line
 * @returns {Map<string, any>} line id → draft
 */
export function likelyReceipts(rows, drafts, { expenses = [], turnedDown = () => [] } = {}) {
  const free = (drafts || []).filter(d => d && !['imported', 'ignored', 'queued'].includes(d.status) && d.paymentStatus !== 'refunded'
    && Number(d.amount) > 0 && d.date && !sameOrderElsewhere(d, drafts));
  const pairs = [];
  for (const row of rows || []) {
    const no = new Set(turnedDown(row.id));
    for (const draft of free) {
      if (no.has(draft.id) || draft.currency !== (row.line.currency || 'CAD') || toCents(draft.amount) !== Math.abs(toCents(row.line.amount))) continue;
      const gap = daysApart(row.line, draft.date);
      if (gap === null || !sameShop(row.line.description, draft.vendor)) continue;
      const taken = receiptDuplicate(draft, expenses);
      if (taken && String(taken.id) !== String(row.expense?.id)) continue;
      pairs.push({ row, draft, gap });
    }
  }
  const out = new Map();
  for (const row of rows || []) {
    const best = clearBest(pairs.filter(p => p.row === row));
    if (best && clearBest(pairs.filter(p => p.draft === best.draft)) === best) out.set(row.id, best.draft);
  }
  return out;
}
