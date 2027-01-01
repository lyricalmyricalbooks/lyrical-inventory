// A sale written down twice, or at the wrong price.
import { money, plainDate, str, upper } from './ledger-checks-words.js';
import { getBookCurrencyCode, normalizeCurrencyCode, roundCents } from './money.js';

/** Timestamp of when a sale was typed, in ms, or NaN. */
function recordedMs(h) {
  const t = Date.parse(str(h.recordedAt));
  return Number.isFinite(t) ? t : NaN;
}

const stripeKey = (h) => (str(h.sheetsId).startsWith('stripe-') ? str(h.sheetsId) : '');

/**
 * Sales recorded twice, and sales at a price that looks like a typing slip.
 *
 * Two sales of the same book, copies and price are only a double when nothing
 * says they are different orders: the same order number, the same website
 * order or card payment, or (with no number at all) typed within a minute of
 * each other. Five customers buying the same book at a fair have different
 * till numbers or minutes, so they never raise anything.
 */
export function findSaleSlips(/** @type {{ states?: Record<string, import('../types/ledger').BookState>, books?: Record<string, any> }} */ { states = {}, books = {} } = {}) {
  const out = [];
  for (const [bookId, state] of Object.entries(states || {})) {
    const book = books?.[bookId] || {};
    const title = str(book.title) || 'a book';
    const bookCurrency = books?.[bookId] ? normalizeCurrencyCode(getBookCurrencyCode(book), 'CAD') : '';
    const hist = (state?.hist || []).filter(h => h && !h.voided && !h.gratuity && !h.consignmentLink && Number(h.qty) > 0);
    const ref = (h) => ({ scope: 'sale', bookId, id: str(h.id || h.num), num: str(h.num), chan: str(h.chan), recordedAt: str(h.recordedAt), date: str(h.date), amount: roundCents((Number(h.qty) || 0) * (Number(h.price) || 0)), currency: upper(h.cur || bookCurrency) });

    // Doubles. Rows can only be copies when they agree on channel, copies
    // and price, so only those are ever compared.
    const same = (h) => [str(h.chan), Number(h.qty), Math.round((Number(h.price) || 0) * 100)].join('|');
    const groups = new Map();
    const add = (k, h) => { if (!groups.has(k)) groups.set(k, []); groups.get(k).push(h); };
    for (const h of hist) {
      if (str(h.webOrderId)) add(`web|${str(h.webOrderId)}|${same(h)}`, h);
      else if (stripeKey(h)) add(`card|${stripeKey(h)}|${same(h)}`, h);
      else add(`day|${str(h.date)}|${same(h)}`, h);
    }
    for (const [gk, list] of groups) {
      if (list.length < 2) continue;
      const how = gk.split('|')[0];
      const pairs = [];
      if (how === 'web') pairs.push([list[0], list[1], `both are website order ${str(list[0].webOrderId)}`]);
      else if (how === 'card') pairs.push([list[0], list[1], 'both come from the same card payment']);
      else {
        const byNum = new Map();
        const unnumbered = [];
        for (const h of list) {
          if (str(h.num)) { if (!byNum.has(str(h.num))) byNum.set(str(h.num), []); byNum.get(str(h.num)).push(h); }
          else unnumbered.push(h);
        }
        for (const [n, rows] of byNum) if (rows.length > 1) pairs.push([rows[0], rows[1], `both have order number ${n}`]);
        unnumbered.sort((x, y) => recordedMs(x) - recordedMs(y));
        for (let i = 1; i < unnumbered.length; i++) {
          const t = recordedMs(unnumbered[i]) - recordedMs(unnumbered[i - 1]);
          if (t <= 60000) { pairs.push([unnumbered[i - 1], unnumbered[i], 'both were entered within a minute of each other']); i++; }
        }
      }
      for (const [x, y, why] of pairs) {
        const each = Number(x.price) || 0, qty = Number(x.qty) || 0;
        const cur = upper(x.cur || bookCurrency);
        out.push({
          id: `ledger-sale-double:${bookId}:${[str(x.sheetsId || x.num), str(y.sheetsId || y.num)].sort().join('|')}`,
          kind: 'sale-double',
          level: 'high',
          title: `A sale of ${title} may be recorded twice`,
          detail: `Two sales of ${qty} ${qty === 1 ? 'copy' : 'copies'} at ${money(each, cur)} on ${plainDate(x.date)} (${str(x.chan) || 'no channel'}): ${why}. A copy counts the stock and the money twice.`,
          prompt: 'Open the sale and void the extra one if it is a copy.',
          amount: roundCents(each * qty), currency: cur,
          rows: [ref(x), ref(y)],
        });
      }
    }

    // Prices far from the cover price.
    // The cover price (listPrice; older records called it price).
    const list = Number(book.listPrice ?? book.price);
    if (!(list > 0)) continue;
    for (const h of hist) {
      const each = Number(h.price);
      if (!(each > 0)) continue;
      const ratio = each / list;
      const cur = upper(h.cur || bookCurrency);
      const slip = [10, 100, 0.1, 0.01].find(f => Math.abs(ratio / f - 1) <= 0.02);
      if (!slip && ratio < 3) continue;
      const fixed = slip ? roundCents(each / slip) : null;
      out.push({
        id: `ledger-sale-price:${bookId}:${str(h.sheetsId || h.num || h.date)}`,
        kind: 'sale-price',
        level: slip ? 'high' : 'check',
        title: slip ? `${title} sold at ${money(each, cur)}, not ${money(fixed, cur)}?` : `${title} sold at ${money(each, cur)} a copy`,
        detail: `Its cover price is ${money(list, cur)}${slip ? `, and ${money(each, cur)} is exactly ${slip >= 1 ? slip : `1/${Math.round(1 / slip)}`} times that, which is what a decimal point in the wrong place looks like` : `, and this sale on ${plainDate(h.date)} is ${ratio.toFixed(1)} times that`}.`,
        prompt: slip ? 'Open the sale and fix the price.' : 'Check the price on that sale.',
        amount: roundCents(each * (Number(h.qty) || 0)), currency: cur, suggested: fixed,
        rows: [ref(h)],
      });
    }
  }
  return out;
}
