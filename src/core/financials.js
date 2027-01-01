// A year's money, worked out from the books: what came in, what it cost, and the authors' share.
import { BOOKS, BOOK_LIST, defaultState, states } from './store.js';
import { TAX_CENTER } from './tax-book.js';
import { isTestBookId } from './test-books.js';
import { tierEffectiveCap } from '../lib/earnings.js';
import { roundCents } from '../lib/money.js';
import { isTestBook } from '../lib/test-book.js';

/**
 * A foreign-currency expense with no CAD value yet (logged offline, or saved
 * before a rate could be found). Its raw foreign amount must never be added to
 * CAD totals as if it were dollars; it counts 0 until healExpenseRates fills in
 * its baseAmount, and the screens/exports say so.
 */
export function isExpenseAwaitingRate(e) {
  if (!e) return false;
  const cur = String(e.currency || e.origCurrency || 'CAD').toUpperCase();
  return cur !== 'CAD' && !(e.baseAmount || e.amountCAD) && (parseFloat(e.amount) || 0) > 0;
}

export function calculateFinancials(year) {
  const result = {
    revenue: 0,
    cogs: 0,
    opex: 0,
    shares: 0,
    profit: 0,
    bookStats: [],
    expCats: {},
    missingReceiptsCount: 0,
    fxWaitingCount: 0
  };

  const yearStr = String(year);

  // Helper for consistent amount extraction. A foreign expense still waiting for
  // its exchange rate counts 0 (and is tallied) rather than 1:1.
  const getAmt = (e) => {
    if (isExpenseAwaitingRate(e)) { result.fxWaitingCount++; return 0; }
    return e.baseAmount || e.amountCAD || e.amount || 0;
  };

  // 1. Process Book-specific data
  BOOK_LIST.forEach(book => {
    if (isTestBook(book) || isTestBookId(book.id)) return;
    const s = states[book.id] || defaultState(book);
    const unitCost = (book.productionCost || 0) / (book.maxPrint || 1);

    let bookRev = 0;
    let bookUnits = 0;

    (s.hist || []).forEach(h => {
      const inYear = h.date && h.date.startsWith(yearStr);
      if (!h.voided && !h.gratuity && inYear) {
        bookRev += (parseFloat(String(h.qty)) || 0) * (parseFloat(String(h.price)) || 0);
        bookUnits += (parseInt(String(h.qty)) || 0);
      }
    });

    const bookCogs = bookUnits * unitCost;
    const bookShares = filterArtistEarningsByYear(book.id, year);

    result.revenue += bookRev;
    result.cogs += bookCogs;
    result.shares += bookShares;

    result.bookStats.push({
      title: book.title,
      units: bookUnits,
      revenue: bookRev,
      unitCost: unitCost,
      cogs: bookCogs,
      shares: bookShares,
      net: bookRev - bookCogs - bookShares
    });

    (s.expenses || []).forEach(e => {
      const inYear = e.date && e.date.startsWith(yearStr);
      if (!e.voided && inYear) {
        const amt = getAmt(e);
        result.opex += amt;
        const cat = e.cat || 'Uncategorized';
        if (!result.expCats[cat]) result.expCats[cat] = { count: 0, total: 0, missingReceipts: 0 };
        result.expCats[cat].count++;
        result.expCats[cat].total += amt;
        if (!e.receipt) {
          result.expCats[cat].missingReceipts++;
          result.missingReceiptsCount++;
        }
      }
    });
  });

  // 2. Process Global Publisher Expenses (Tax Center)
  (TAX_CENTER.businessExpenses || []).forEach(e => {
    const inYear = e.date && e.date.startsWith(yearStr);
    if (!e.voided && inYear) {
      const amt = getAmt(e);
      result.opex += amt;
      const cat = e.cat || 'Uncategorized (Publisher)';
      if (!result.expCats[cat]) result.expCats[cat] = { count: 0, total: 0, missingReceipts: 0 };
      result.expCats[cat].count++;
      result.expCats[cat].total += amt;
      if (!e.receipt) {
        result.expCats[cat].missingReceipts++;
        result.missingReceiptsCount++;
      }
    }
  });

  result.profit = result.revenue - result.cogs - result.opex - result.shares;
  return result;
}

export function filterArtistEarningsByYear(bookId, year) {
  const book = BOOKS[bookId];
  const s = states[bookId] || defaultState(book);
  const tiers = [...(book.profitTiers || [])].sort((a, b) => (a.revenueUpTo || Infinity) - (b.revenueUpTo || Infinity));
  if (tiers.length === 0) return 0;

  const capOf = (t) => tierEffectiveCap(t, book.productionCost);
  const yearStr = String(year);

  let yearArtistEarned = 0;
  let cumulativeRevenue = 0;

  // Walk history chronologically so cumulative revenue tracks correctly across all time.
  // Deliberately INCLUDE artistPending (direct-to-artist) sales: calculateFinancials
  // already counts their gross in revenue, so their artist share must be counted too,
  // otherwise profit would be overstated on funds the artist is holding.

  // ⚡ Bolt Optimization: Use backward loop to avoid multiple array allocations from [...].reverse().filter()
  if (s.hist && s.hist.length > 0) {
    for (let i = s.hist.length - 1; i >= 0; i--) {
      const h = s.hist[i];
      if (h.voided || h.gratuity || !(Number(h.qty) > 0) || !(Number(h.price) > 0)) continue;

      const inYear = h.date && h.date.startsWith(yearStr);
      let revRemaining = roundCents(Number(h.qty) * Number(h.price));
      while (revRemaining > 0.001) {
        // Uses the same effective cap as calcArtistEarnings: a "break-even" tier
        // caps at the book's production cost, not at its own revenueUpTo. Walking
        // the raw revenueUpTo here (as this did) skipped that cap entirely, so the
        // Tax Centre's year-end artist share could disagree with the lifetime
        // figure shown on the dashboard for the very same sales.
        const tier = tiers.find(t => capOf(t) !== null && cumulativeRevenue < capOf(t)) || tiers[tiers.length - 1];
        const tCap = capOf(tier);
        const isLastTier = tier === tiers[tiers.length - 1] || tCap === null;
        const capacity = isLastTier ? revRemaining : Math.min(revRemaining, tCap - cumulativeRevenue);
        if (inYear) yearArtistEarned = roundCents(yearArtistEarned + capacity * (tier.artistPct / 100));
        cumulativeRevenue = roundCents(cumulativeRevenue + capacity);
        revRemaining = roundCents(revRemaining - capacity);
      }
    }
  }

  return yearArtistEarned;
}
