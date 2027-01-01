// One change to many books at once, shown before it is made.
import { MAX_EDITS_PER_BATCH, runIntelTool } from './publisher-intel-tools.js';

export const bulkModes = {
  percent: ['Adjust prices by %', 'Percent (+10 or -15)'],
  listPrice: ['Set list prices', 'Price in each book’s currency'],
  lowStockThreshold: ['Set low-stock warnings', 'Copies remaining'],
  author: ['Correct author names', 'New author name'],
  category: ['Reclassify business expenses', 'New category'],
};

export function previewBulk({ mode, search, value }, ctx) {
  const term = search.trim().toLowerCase();
  const input = value.trim();
  const expense = mode === 'category';
  const price = mode === 'percent' || mode === 'listPrice';
  if (!Object.hasOwn(bulkModes, mode) || !input) return { error: 'Enter a new value first.' };
  if (expense && !term) return { error: 'Enter part of an expense description.' };
  if (mode === 'percent' && (!/^[+-]?\d+(\.\d{1,2})?$/.test(input) || +input < -100 || +input > 1000 || !+input))
    return { error: 'Use a nonzero percentage from -100 to +1000 with up to two decimal places.' };
  if (mode === 'listPrice' && !/^\d+(\.\d{1,2})?$/.test(input))
    return { error: 'Enter a positive price or zero, with up to two decimal places.' };
  if (mode === 'lowStockThreshold' && !/^\d+$/.test(input)) return { error: 'Enter a whole number of copies.' };

  const records = expense
    ? (ctx.taxCenter.businessExpenses || []).filter(e => e && !e.voided).map(e => [e.id, e])
    : Object.entries(ctx.books);
  const matches = records.filter(([, r]) => r && (expense ? [r.desc] : [r.title, r.author, r.isbn])
    .some(s => String(s || '').toLowerCase().includes(term)));
  if (!matches.length) return { error: 'No matching records. Try a shorter search.' };
  if (matches.length > MAX_EDITS_PER_BATCH)
    return { error: matches.length + ' matches. Narrow your search to ' + MAX_EDITS_PER_BATCH + ' or fewer.' };
  const ids = new Set();
  const edits = [];
  for (const [id, r] of matches) {
    if (!id || ids.has(String(id)) || (expense && records.find(([, row]) => String(row.id) === String(id))?.[1] !== r))
      return { error: 'A record has a missing or repeated ID. Review it individually first.' };
    ids.add(String(id));
    let next = input;
    if (mode === 'percent') {
      if (!/^\d+(\.\d{1,2})?$/.test(String(r.listPrice)) || +r.listPrice > 100000)
        return { error: 'Check the current price of ' + r.title + ' before applying a percentage.' };
      const cents = Math.round(+r.listPrice * 100);
      next = (Math.round(cents * (10000 + Math.round(+input * 100)) / 10000) / 100).toFixed(2);
    }
    edits.push({ target: expense ? 'businessExpense' : 'book', id, field: price ? 'listPrice' : mode, value: next });
  }
  const summary = bulkModes[mode][0] + (mode === 'percent' ? ' (' + input + '%)' : '') + ' · ' + (term || 'All books');
  const result = runIntelTool('proposeEdits', { edits, summary }, ctx);
  if (!result.ok) return { error: result.rejected?.[0]?.reason || result.error };
  for (const it of result.batch.items) {
    const r = matches.find(([id]) => String(id) === it.id)[1];
    it.snapshot = expense ? [r.desc, r.date, r.amount, r.currency, r.voided] : [r.title, r.author, r.currency];
    if (price) it.record += ' · ' + (r.currency || 'currency unspecified');
    if (expense) it.record += ' · ' + [r.date, r.currency, r.amount].filter(v => v != null).join(' ');
  }
  return result;
}
