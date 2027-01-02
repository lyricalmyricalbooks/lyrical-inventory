// An emailed receipt put on costs that are already in the books: on every part of a shared charge or on none, and Undo takes it off.
import { beforeEach, expect, it, vi } from 'vitest';

const waiting = { back: [], gone: [] };
vi.mock('../src/features/email-receipts-file.js', () => ({ _saveDraftReceiptFiles: async () => ['drive:receipt.pdf'] }));
vi.mock('../src/features/receipt-folder.js', () => ({ ensureReceiptFolderPermission: async () => true }));
vi.mock('../src/features/receipt-review.js', () => ({
  copyOfReceipt: (d) => ({ ...d }), discardReviewedReceipt: async (d) => { waiting.gone.push(d.msgId); }, returnReviewedReceipt: (copy) => { waiting.back.push(copy.msgId); },
}));
const { screens } = await import('../src/core/screens.js');
const { putReceiptOnCost } = await import('../src/features/receipt-onto-cost.js');

let on, refuse;
beforeEach(() => {
  on = []; refuse = ''; waiting.back = []; waiting.gone = [];
  screens.receiptFinderDependencies = () => ({
    keepEmailReceipt: async (p) => { if (p.bookId === refuse && refuse) return false; on.push(p.bookId); return true; },
    releaseEmailReceipt: async (p) => { on = on.filter((b) => b !== p.bookId); return true; },
  });
});
const parts = [{ bookId: 'a', bankLine: 'L' }, { bookId: 'b', bankLine: 'L' }];

it('goes on every part, and Undo takes it off each and puts it back in the list', async () => {
  const undo = await putReceiptOnCost({ msgId: 'm', amount: 12 }, parts);
  expect(on).toEqual(['a', 'b']);
  expect(waiting.gone).toEqual(['m']);
  expect(await undo()).toBe('');
  expect(on).toEqual([]);
  expect(waiting.back).toEqual(['m']);
});
it('is on none of them, and still waits, when one part won’t take it', async () => {
  refuse = 'b';
  expect(await putReceiptOnCost({ msgId: 'm', amount: 12 }, parts)).toBeNull();
  expect(on).toEqual([]);
  expect(waiting.gone).toEqual([]);
});
