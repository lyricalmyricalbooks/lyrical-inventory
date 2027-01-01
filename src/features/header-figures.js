// The three figures at the top of the page: copies on hand, sales, and copies at bookshops.
import { BOOKS, activeBook, getBook, getState, states } from '../core/store.js';
import { isTestBookId } from '../core/test-books.js';
import { recognizedRevenueOf } from './dashboard.js';
import { setFigure as animateCountValue } from '../lib/dom.js';
import { fmtWhole } from '../lib/money.js';

export function updateHeader() {
  if (activeBook === 'all') {
    // Sum all books in a single pass (was three separate reduce iterations).
    let totalStock = 0, totalCon = 0;
    const revByCur = new Map(); // revenue is only summed within one currency
    Object.entries(states).forEach(([bid, s]) => {
      // The sandbox test book is not stock or money (the book strips below skip it too),
      // and neither is the empty state kept under "all" (see copiesOnHand).
      if (!BOOKS[bid] || isTestBookId(bid)) return;
      totalStock += (s.stock || 0);
      const curSym = (BOOKS[bid] && BOOKS[bid].currency) || '';
      revByCur.set(curSym, (revByCur.get(curSym) || 0) + recognizedRevenueOf(s));
      // ⚡ Bolt Optimization: Use for-loop instead of reduce to avoid function allocation
      let storesCon = 0;
      for (let i = 0; i < s.stores.length; i++) {
        storesCon += s.stores[i].outstanding || 0;
      }
      totalCon += storesCon;
    });
    animateCountValue('h-stock', totalStock);
    animateCountValue('h-revenue', [...revByCur].map(([c, v]) => fmtWhole(v, c)).join(' + ') || '0');
    animateCountValue('h-consigned', totalCon);
  } else {
    const s = getState(), book = getBook();
    const cur = book.currency;
    animateCountValue('h-stock', s.stock);
    animateCountValue('h-revenue', fmtWhole(recognizedRevenueOf(s), cur));
    // ⚡ Bolt Optimization: Use for-loop instead of reduce to avoid function allocation
    let storesCon = 0;
    for (let i = 0; i < s.stores.length; i++) {
      storesCon += s.stores[i].outstanding || 0;
    }
    animateCountValue('h-consigned', storesCon);
  }
}
