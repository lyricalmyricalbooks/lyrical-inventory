// Adding up what a book cost to make from the expenses already recorded: which ones count, and what they come to in the book's
// own currency. The window that shows them is features/production-cost.js.

/** A currency as its three letters, whatever it was stored as ('€', 'CA$', 'US$'). @param {string} [cur] @returns {string} */
export function getNormalizedCurCode(cur) {
  if (!cur) return 'CAD';
  if (cur === '€' || cur === 'EUR') return 'EUR';
  if (cur === '$' || cur === 'CA$' || cur === 'CAD') return 'CAD';
  if (cur === 'USD' || cur === 'US$') return 'USD';
  if (cur === 'GBP' || cur === '£') return 'GBP';
  if (cur === 'MXN' || cur === 'MX$') return 'MXN';
  return cur;
}

/** @param {string} [code] @returns {string} */
export function getCurSymbolForCode(code) {
  if (code === 'EUR') return '€';
  if (code === 'USD') return '$';
  if (code === 'CAD') return '$';
  if (code === 'GBP') return '£';
  if (code === 'MXN') return '$';
  return code ? code + ' ' : '$';
}

/**
 * Every recorded expense, the business's and each book's, in one shape.
 * @param {{ businessExpenses?: any[] } | null | undefined} taxCenter
 * @param {Record<string, any>} [states] @param {Record<string, any>} [books]
 */
export function collectExpenses(taxCenter, states = {}, books = {}) {
  const list = [];
  // 1. Business expenses
  (taxCenter?.businessExpenses || []).forEach(e => {
    const rawCur = e.currency || 'CAD';
    const curCode = getNormalizedCurCode(rawCur);
    list.push({
      id: String(e.id || e.ref || Math.random()),
      rawId: e.id,
      date: e.date || '',
      desc: e.desc || e.description || e.vendor || 'Expense',
      vendor: e.vendor || '',
      category: e.cat || e.category || 'General',
      amount: Number(e.amount) || 0,
      currency: curCode,
      bookId: e.bookId || e.book || '',
      source: 'businessExpense'
    });
  });

  // 2. Book-specific expenses
  Object.entries(states || {}).forEach(([bId, s]) => {
    if (s && Array.isArray(s.expenses)) {
      const bCur = books[bId]?.currency || 'CAD';
      const curCode = getNormalizedCurCode(bCur);
      s.expenses.forEach(e => {
        const expCur = getNormalizedCurCode(e.currency || curCode);
        list.push({
          id: `book_${bId}_${e.id}`,
          rawId: e.id,
          date: e.date || '',
          desc: e.desc || e.description || 'Production Expense',
          vendor: e.vendor || '',
          category: e.cat || e.category || 'Production',
          amount: Number(e.amount) || 0,
          currency: expCur,
          bookId: bId,
          source: 'bookExpense'
        });
      });
    }
  });

  return list;
}

/**
 * @param {number} amt @param {string} fromCur @param {string} toCur
 * @param {Record<string, number> | null} [rates] keyed 'EUR_CAD'
 */
export function convertExpenseToTargetCurrency(amt, fromCur, toCur, rates) {
  if (!amt || isNaN(amt)) return 0;
  fromCur = getNormalizedCurCode(fromCur);
  toCur = getNormalizedCurCode(toCur);
  if (fromCur === toCur) return amt;

  // Direct pair: fromCur_toCur
  const pairKey = `${fromCur}_${toCur}`;
  if (rates && rates[pairKey]) {
    return amt * rates[pairKey];
  }

  // Inverse pair: toCur_fromCur
  const invPairKey = `${toCur}_${fromCur}`;
  if (rates && rates[invPairKey] && rates[invPairKey] > 0) {
    return amt / rates[invPairKey];
  }

  // Cross rate via CAD
  const fromToCad = fromCur === 'CAD' ? 1 : (rates?.[`${fromCur}_CAD`] || 1);
  const toToCad = toCur === 'CAD' ? 1 : (rates?.[`${toCur}_CAD`] || 1);

  if (toToCad > 0) {
    return (amt * fromToCad) / toToCad;
  }

  return amt;
}

/** @param {string} [cat] */
export function isProductionCategory(cat) {
  if (!cat) return false;
  const lower = cat.toLowerCase();
  return lower.includes('print') || lower.includes('manufactur') || lower.includes('product') ||
         lower.includes('suppl') || lower.includes('proof') || lower.includes('bind') ||
         lower.includes('paper') || lower.includes('press') || lower.includes('cost of goods');
}
