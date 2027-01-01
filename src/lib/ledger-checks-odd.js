// Costs worth a second look: a price that jumped, a missing receipt, an unusual amount or a new shop.
import { shopWords } from './bank-match.js';
import { repeatSeries } from './bank-recurring.js';
import {
  charged, dayNumber, HABIT_DAYS, habitRows, inBase, median, money, plainDate, quantile, rowId, rowRef, shopOf,
  SOURCE_WORDS, sourceOf, str, upper, vendorKey,
} from './ledger-checks-words.js';
import { roundCents } from './money.js';
import { expenseMissingReceipt } from './receipt-storage.js';
import { amountOnDate, normalizeRecurring } from './recurring.js';
import { isSubscriptionLine, priceChangeFrom } from './subscription-receipts.js';

/**
 * Prices that changed without the books noticing:
 *  - a subscription whose bank charges no longer match the price it is set to,
 *    so every month it posts the old figure;
 *  - a bill the bank takes on a steady cycle (not set up as a subscription)
 *    whose newest charge moved from what it has always been.
 */
export function findPriceJumps(/** @type {{ lines?: any[], subscriptions?: any[], expenses?: any[] }} */ { lines = [], subscriptions = [], expenses = [] } = {}) {
  const out = [];
  const linked = new Set();
  for (const raw of subscriptions || []) {
    const sub = normalizeRecurring(raw);
    if (!sub.id || sub.paused) continue;
    const proof = (expenses || [])
      .filter(e => e && e.recurringId === sub.id && Number(e.bankAmount) > 0 && Number.isFinite(dayNumber(e.date)))
      .sort((a, b) => dayNumber(b.date) - dayNumber(a.date));
    proof.forEach(e => linked.add(str(e.bankLine)));
    const latest = proof[0];
    if (!latest) continue;
    const paid = Number(latest.bankAmount);
    // Every recent bank charge at the new price, newest first: the price
    // changed with the oldest of them, and each was posted at the old one.
    const streak = [];
    for (const e of proof) {
      if (Math.abs(Number(e.bankAmount) - paid) > 0.01) break;
      streak.push(e);
    }
    // A matching first payment can be followed by a later rate override.
    // Simulate the correction in order, only at evidenced charges and rate
    // changes between each charge and its bank posting. Leave future rates alone.
    const dates = new Set();
    for (const e of streak) {
      const [start, end] = [str(e.date), str(e.bankDate)].filter(d => Number.isFinite(dayNumber(d))).sort();
      dates.add(start);
      for (const r of sub.rateChanges) {
        if (r.effectiveFrom >= start && r.effectiveFrom <= end) dates.add(r.effectiveFrom);
      }
    }
    const planned = { ...sub };
    const corrections = [];
    for (const date of [...dates].sort()) {
      const current = amountOnDate(planned, date);
      if (!(current > 0) || Math.abs(paid - current) <= Math.max(0.5, current * 0.02)) continue;
      const change = priceChangeFrom(planned, date, paid);
      if (!change) continue;
      const added = change.rateChanges?.find(r => r.effectiveFrom === date);
      if (added && !sub.rateChanges.some(r => r.effectiveFrom === date && r.note)) added.note = 'New price, from your bank';
      Object.assign(planned, change);
      corrections.push({ date, current });
    }
    if (!corrections.length) continue;
    const from = corrections[0].date;
    const steady = streak.length >= 2;
    const cur = upper(sub.currency) || 'CAD';
    const stale = streak.filter(e => Math.abs((Number(e.origAmount ?? e.amount) || 0) - paid) > 0.01);
    const fixLines = stale.length
      ? ` and change the ${stale.length === 1 ? 'charge' : `${stale.length} charges`} already in your books to match`
      : '';
    out.push({
      id: `ledger-price:${sub.id}:${str(latest.date).slice(0, 7)}`,
      kind: 'price',
      level: steady ? 'high' : 'check',
      title: `${sub.desc || 'A subscription'} now costs ${money(paid, cur)}`,
      detail: `Your bank paid ${money(paid, cur)} on ${plainDate(latest.bankDate || latest.date)}. The subscription has a different price on ${corrections.map(c => `${plainDate(c.date)} (${money(c.current, cur)})`).join(', ')}.`,
      prompt: `Update ${corrections.length === 1 ? 'the subscription' : 'these ' + corrections.length + ' rates'} to ${money(paid, cur)} from ${plainDate(from)}${fixLines}?`,
      pricePatch: { amount: planned.amount, rateChanges: planned.rateChanges },
      amount: paid, currency: cur, subId: sub.id, suggested: roundCents(paid), from,
      rows: stale.map(e => rowRef({ ...e, _scope: 'business', _cat: e.cat })),
    });
  }

  const series = new Map();
  for (const s of repeatSeries(lines).values()) series.set(`${s.key}|${s.currency}`, s);
  const byId = new Map((lines || []).filter(Boolean).map(l => [l.id, l]));
  for (const s of series.values()) {
    if (s.count < 3) continue;
    const members = s.ids.map(id => byId.get(id)).filter(Boolean);
    const newest = members[members.length - 1];
    if (!newest || linked.has(str(newest.id))) continue;
    const before = median(members.slice(0, -1).map(l => Number(l.amount)));
    const now = Number(newest.amount);
    if (Math.abs(now - before) <= Math.max(0.5, before * 0.02)) continue;
    const name = str(newest.description) || s.key;
    out.push({
      id: `ledger-price:bank:${s.key}:${str(newest.date).slice(0, 7)}`,
      kind: 'price',
      level: 'check',
      title: `${name} went ${now > before ? 'up' : 'down'} to ${money(now, s.currency)}`,
      detail: `It has been about ${money(before, s.currency)} for the last ${members.length - 1} charges, and the bank took ${money(now, s.currency)} on ${plainDate(newest.date)}. If it is a business bill, check that's the new price.`,
      prompt: 'Make sure that is the new price, not a mistake on the bill.',
      amount: now, currency: s.currency, bankIds: [str(newest.id)],
      rows: [],
    });
  }
  return out;
}

// ── Round 5: what is normal for each shop ───────────────────────────────

/** Costs at or above this with nothing to back them up get their own card. */
export const RECEIPT_MIN = 75;
/** A first payment to a shop is worth a look from this much (and only if it is also one of the biggest). */
const NEW_SHOP_MIN = 250;
/** Missing receipts newer than this get a card each; older ones share one. */
const RECENT_RECEIPT_DAYS = 90;
/** Shops that sell everything, so costs from them rightly land in many categories. */
export const GENERAL_STORES = new Set([
  'amazon', 'walmart', 'costco', 'staples', 'ebay', 'etsy', 'paypal', 'target', 'dollarama',
  'canadian tire', 'best buy', 'shoppers', 'loblaws', 'london drugs', 'square', 'stripe', 'apple',
]);

/**
 * Costs of RECEIPT_MIN or more in the last year with nothing to back them up:
 * no receipt file, no receipt link, no emailed receipt. Those from the last
 * three months get a card each (the receipt is still easy to find); older ones
 * share one card so a long backlog doesn't bury everything else.
 */
export function findMissingReceipts(expenses, /** @type {{ today?: string, base?: string, min?: any }} */ { today, base = 'CAD', min = RECEIPT_MIN } = {}) {
  const now = dayNumber(today);
  const missing = habitRows(expenses, today, base)
    .filter(({ e, value }) => value >= min
      && (e._scope === 'business' || e._scope === 'book')
      && !['label', 'stripe-fees', 'email'].includes(sourceOf(e))
      && !e.gratuity && !str(e.settlementId)
      && expenseMissingReceipt(e))
    .sort((a, b) => b.day - a.day);
  const out = [];
  const older = [];
  for (const o of missing) {
    if (Number.isFinite(now) && now - o.day > RECENT_RECEIPT_DAYS) { older.push(o); continue; }
    const e = o.e;
    const c = charged(e, e._cur);
    out.push({
      id: rowId('receipt', e), kind: 'receipt', level: 'check',
      shop: shopOf(e),
      reasons: [`over ${money(min, base)}`, 'no receipt attached', SOURCE_WORDS[sourceOf(e)]],
      title: `${str(e.desc) || 'A cost'} has no receipt`,
      detail: 'Nothing is attached to show what it was for: no receipt, invoice or emailed copy. Costs this size are the ones a tax review asks to see.',
      prompt: 'Add the receipt, or search your email for it.',
      amount: c.amount, currency: c.currency, rows: [rowRef(e)],
      search: { query: (shopWords(str(e.vendor) || str(e.desc)) || str(e.desc)).split(' ').slice(0, 3).join(' '), date: str(e.date) },
    });
  }
  if (older.length) {
    const total = older.reduce((s, o) => s + o.value, 0);
    out.push({
      // Waved away, it stays away until another old cost joins the list.
      id: `ledger-receipts-old:${older.length}:${older.map(o => str(o.e.id)).sort().pop()}`,
      kind: 'receipt', level: 'check',
      reasons: [`${older.length} costs over ${money(min, base)}`, 'older than 3 months'],
      title: `${older.length} older ${older.length === 1 ? 'cost has' : 'costs have'} no receipt`,
      detail: `${money(total, base)} in costs from more than three months ago, each over ${money(min, base)}, with no receipt attached.`,
      prompt: 'Open each one to add its receipt when you have a moment.',
      amount: roundCents(total), currency: upper(base),
      rows: older.slice(0, 6).map(o => rowRef(o.e)),
      more: Math.max(0, older.length - 6),
    });
  }
  return out;
}

/**
 * A cost well above anything the same shop has charged before: three times
 * its usual and half as much again as its biggest. A publisher's print run
 * can look like this and be right, so it is only ever "worth a look".
 * Shops with a steady price are left to findAmountSlips, which can say more.
 */
export function findUnusualAmounts(expenses, /** @type {{ today?: string, base?: string }} */ { today, base = 'CAD' } = {}) {
  const now = dayNumber(today);
  const all = expenses
    .filter(e => !e.amountUnknown && Number(e.amount) > 0 && !isSubscriptionLine(e))
    .map(e => ({ e, day: dayNumber(e.date), value: inBase(e, base), key: vendorKey(e) }))
    .filter(o => o.key && Number.isFinite(o.value) && Number.isFinite(o.day));
  const byShop = new Map();
  for (const o of all) {
    if (!byShop.has(o.key)) byShop.set(o.key, []);
    byShop.get(o.key).push(o);
  }
  const out = [];
  for (const list of byShop.values()) {
    if (list.length < 6) continue;
    for (const item of list) {
      if (item.value < 50) continue;
      if (Number.isFinite(now) && (item.day > now + 3 || now - item.day > HABIT_DAYS)) continue;
      // Judged only against what came before it, as the owner saw it at the time.
      const before = list.filter(o => o !== item && o.day <= item.day).map(o => o.value);
      if (before.length < 5) continue;
      // The quick half first: working out the usual means sorting every earlier cost.
      const top = Math.max(...before);
      if (!(item.value >= top * 1.5)) continue;
      const usual = median(before);
      if (!(item.value >= usual * 3)) continue;
      const e = item.e;
      const c = charged(e, e._cur);
      const shop = str(e.vendor) || str(e.desc) || 'this shop';
      out.push({
        id: rowId('unusual', e), kind: 'unusual', level: 'note',
        shop: shopOf(e),
        reasons: [`usually ${money(usual, base)}`, `biggest before: ${money(top, base)}`, `${before.length} earlier costs`],
        title: `${shop} cost much more than usual`,
        detail: `You've paid ${shop} ${before.length} times before, usually about ${money(usual, base)} and never more than ${money(top, base)}. This one is ${money(c.amount, c.currency)}. A bigger order is fine; a typing slip or a wrong charge is worth catching.`,
        prompt: 'Check it against the receipt.',
        amount: c.amount, currency: c.currency, rows: [rowRef(e)],
      });
    }
  }
  return out;
}

/**
 * A big first payment to a shop never paid before, in the last three months:
 * at least NEW_SHOP_MIN and bigger than nine in ten of the year's costs.
 * Usually a new supplier, sometimes a charge that isn't yours.
 */
export function findNewShopCharges(expenses, /** @type {{ today?: string, base?: string }} */ { today, base = 'CAD' } = {}) {
  const now = dayNumber(today);
  const seen = new Map();
  for (const e of expenses) {
    const k = vendorKey(e);
    if (k) seen.set(k, (seen.get(k) || 0) + 1);
  }
  const rows = habitRows(expenses, today, base);
  const big = quantile(rows.map(o => o.value).sort((x, y) => x - y), 0.9);
  if (rows.length < 20) return []; // too few costs to know what "big" is
  const out = [];
  for (const o of rows) {
    if (!o.key || seen.get(o.key) !== 1) continue;
    if (Number.isFinite(now) && now - o.day > RECENT_RECEIPT_DAYS) continue;
    if (o.value < NEW_SHOP_MIN || o.value < big) continue;
    const e = o.e;
    const c = charged(e, e._cur);
    const shop = str(e.vendor) || str(e.desc) || 'A new shop';
    out.push({
      id: rowId('newshop', e), kind: 'newshop', level: 'note',
      shop: shopOf(e),
      reasons: ['first payment to this shop', `bigger than 9 in 10 of your costs`],
      title: `First payment to ${shop}`,
      detail: `You've never paid ${shop} before, and ${money(c.amount, c.currency)} is bigger than nine in ten of your costs this year. Worth a quick check that it's a real business cost${e._cat ? ` and belongs under ${e._cat}` : ''}.`,
      prompt: 'If you know this shop, tap I know this shop and it won\'t ask again.',
      amount: c.amount, currency: c.currency, rows: [rowRef(e)],
    });
  }
  return out;
}
