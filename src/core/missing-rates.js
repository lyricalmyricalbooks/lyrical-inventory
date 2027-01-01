// Rates the books are still waiting on: each foreign sale's own day, and expenses saved with no Canadian value.
import { saveState } from './book-saves.js';
import { _fxRateCache, fetchHistoricalRateSeries, resolveExpenseRate } from './exchange-rates.js';
import { isAuthor } from './session.js';
import { BOOKS, states } from './store.js';
import { TAX_CENTER } from './tax-book.js';
import { isTestBookId } from './test-books.js';
import { today } from '../lib/calendar-day.js';
import { bookCurrencyCode } from '../lib/currency-migration.js';
import { getBookCurrencyCode, roundCents } from '../lib/money.js';
import { datesNeedingRates, fillDatedRates, saveFxHistory } from '../lib/sale-fx.js';
import { getLocalStorage } from '../lib/sync-queue-store.js';
import { isTestBook } from '../lib/test-book.js';
import { cloud } from '../data/cloud.js';

const addDays = (iso, n) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

let _saleFxWarming = null;
let _saleFxRetryAt = 0;

/**
 * Fetch the published rate for the date of every foreign-currency sale and
 * payout that doesn't have one yet, so the Tax Centre and cash-flow figures
 * value each at its own date's rate. One date-range request per currency, kept
 * on the device afterwards. Resolves true when anything new arrived.
 */
export function warmSaleFxHistory() {
  if (_saleFxWarming) return _saleFxWarming;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return Promise.resolve(false);
  if (Date.now() < _saleFxRetryAt) return Promise.resolve(false);
  _saleFxWarming = (async () => {
    const wanted = datesNeedingRates(BOOKS, states, _fxRateCache, {
      currencyOf: getBookCurrencyCode,
      skip: (id, book) => isTestBookId(id) || isTestBook(book),
    });
    let filled = 0;
    for (const [cur, dates] of wanted) {
      try {
        // A week's lead so a sale on a weekend or holiday finds the rate before it.
        const series = await fetchHistoricalRateSeries(cur, 'CAD', addDays(dates[0], -7), dates[dates.length - 1]);
        filled += fillDatedRates(_fxRateCache, cur, 'CAD', series, dates);
      } catch (e) {
        console.warn(`[fx] could not fetch ${cur} rates by date`, e);
        _saleFxRetryAt = Date.now() + 10 * 60_000;
      }
    }
    if (filled) saveFxHistory(getLocalStorage(), _fxRateCache);
    return filled > 0;
  })().finally(() => { _saleFxWarming = null; });
  return _saleFxWarming;
}

/**
 * Fill in the CAD value of Tax Centre expenses saved without one (`fxMissing`,
 * logged offline), and correct foreign-currency ones an older build booked at
 * 1:1 because no rate was cached (their CAD value equals the foreign amount).
 * Uses each expense's own date's rate. Business expenses, plus gifted-copy
 * book expenses (which never carry an fxRate); other book expenses are left
 * alone because their `fxRate` can mean "to the book's currency" rather than
 * "to CAD". Returns how many were updated.
 */
export async function healExpenseRates() {
  if (isAuthor()) return 0;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 0;
  const needsRate = (e) => {
    const cur = String(e.currency || 'CAD').toUpperCase();
    if (cur === 'CAD' || e.amountUnknown || !(Number(e.amount) > 0)) return false;
    if (e.fxMissing === true || e.baseAmount == null) return true;
    return Number(e.fxRate) === 1 && Math.abs(Number(e.baseAmount) - Number(e.amount)) < 0.005;
  };
  let fixed = 0;
  for (const e of (TAX_CENTER.businessExpenses || [])) {
    if (!needsRate(e)) continue;
    const rate = await resolveExpenseRate(e.currency, e.date || today());
    if (!rate || rate === 1) continue;
    e.fxRate = rate;
    e.baseAmount = roundCents((Number(e.amount) || 0) * rate);
    e.fxMissing = false;
    fixed++;
  }
  if (fixed) await cloud.saveSettings('taxCenter', TAX_CENTER);
  // Book expenses. Any foreign one saved offline with no rate is flagged
  // fxMissing (a gift, or a book expense edited offline) and filled in here.
  // Gifted copies also get the older 1:1 repair: amount is in the book's
  // currency and no fxRate is stored, so "booked 1:1" shows as a CAD value
  // equal to the amount. Older builds did that whenever no rate was cached.
  const needsBookRate = (e) => {
    if (!e || e.voided) return false;
    const cur = String(e.currency || 'CAD').toUpperCase();
    if (cur === 'CAD' || e.amountUnknown || !(Number(e.amount) > 0)) return false;
    // No Canadian value at all: saved by an older build with no rate cached.
    // The Tax Centre leaves those out until a rate is found, so find one.
    if (e.fxMissing === true || e.baseAmount == null) return true;
    if (e.gratuity !== true || e.fxRate != null) return false;
    return Math.abs(Number(e.baseAmount) - Number(e.amount)) < 0.005;
  };
  for (const [bookId, st] of Object.entries(states || {})) {
    if (isTestBookId(bookId)) continue;
    let bookFixed = 0;
    for (const e of (st && st.expenses) || []) {
      if (!needsBookRate(e)) continue;
      const rate = await resolveExpenseRate(e.currency, e.date || today());
      if (!rate || rate === 1) continue;
      // fxRate is the rate into the book's own currency, so it is only this
      // Canadian rate for a Canadian-dollar book; any rate already stored is kept.
      if (!e.gratuity && e.fxRate == null && bookCurrencyCode(BOOKS[bookId]) === 'CAD') e.fxRate = rate;
      e.baseAmount = roundCents((Number(e.amount) || 0) * rate);
      e.fxMissing = false;
      bookFixed++;
    }
    if (bookFixed) { fixed += bookFixed; saveState(bookId); }
  }
  return fixed;
}
