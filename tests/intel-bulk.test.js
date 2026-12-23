import { MAX_EDITS_PER_BATCH } from '../src/lib/publisher-intel-tools.js';
import { expect, it } from 'vitest';
import { previewBulk } from '../src/lib/intel-bulk.js';

const books = {
  a: { title: 'Blue', author: 'Ada', listPrice: 10.05, currency: 'CA$', threshold: 4 },
  b: { title: 'Red', isbn: '123', listPrice: 18, currency: '€' },
};
const preview = (mode, value, search = '') => previewBulk({ mode, value, search }, { books });

it('rounds price changes to cents per currency without mutating the catalogue', () => {
  const items = preview('percent', '+10').batch.items;
  expect(items.map(i => i.after)).toEqual([11.06, 19.8]);
  expect(items[1].record).toContain('€');
  expect(books.a.listPrice).toBe(10.05);
  expect(preview('percent', '-25', 'ADA').batch.items[0].after).toBe(7.54);
});

it('filters by ISBN or title and resolves writable fields', () => {
  expect(preview('author', 'Ana', '123').batch.items[0]).toMatchObject({ id: 'b', after: 'Ana' });
  expect(preview('lowStockThreshold', '7', 'blue').batch.items[0]).toMatchObject({ field: 'threshold', after: 7 });
  expect(preview('listPrice', '22.50', 'red').batch.items[0].after).toBe(22.5);
});

it('rejects invalid or overly broad changes', () => {
  expect(preview('percent', '-101').error).toBeTruthy();
  expect(preview('listPrice', '0.001').error).toBeTruthy();
  expect(preview('lowStockThreshold', '1.3').error).toBeTruthy();
  expect(preview('author', 'A', 'unknown').error).toBeTruthy();
  expect(previewBulk({ mode: 'author', value: 'Ada', search: '' }, {
    books: Object.fromEntries(Array.from({ length: MAX_EDITS_PER_BATCH + 1 }, (_, i) => [i, books.b])),
  }).error).toContain(String(MAX_EDITS_PER_BATCH + 1));
});

it('only stages matching active business expenses and requires a search', () => {
  const taxCenter = { businessExpenses: [
    { id: '1', desc: 'Rail', cat: 'Other', amount: 20 },
    { id: '2', desc: 'Rail', voided: true }, { id: '3', desc: 'Books' },
  ] };
  const run = search => previewBulk({ mode: 'category', value: 'Travel', search }, { taxCenter, expenseCategories: ['Travel'] });
  expect(run('').error).toBeTruthy();
  expect(run('rail').batch.items).toMatchObject([{ id: '1', after: 'Travel', field: 'cat' }]);
});
