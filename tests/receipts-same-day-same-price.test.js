// Two receipts of one day and one price: two purchases are filed as two, and one
// purchase that arrived twice is still filed once.
import { describe, it, expect, beforeAll } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';

let app, win, TC;
const DAY = '2026-11-12';
const receipt = (over = {}) => ({
  ref: `receipt-email:${over.msgId || 'm1'}`, msgId: 'm1', vendor: 'Paper Mill', description: 'Paper', amount: 20, currency: 'CAD',
  category: 'Office Supplies', date: DAY, confidence: 0.95, include: true, _fromSweep: true, receipt: `https://example.com/${over.msgId || 'm1'}.pdf`, ...over,
});
const waiting = () => win.reviewableReceiptDrafts({ refresh: false }).drafts;
const load = async ({ expenses = [], drafts = [] } = {}) => {
  TC().recurring = [];
  TC().businessExpenses = expenses;
  TC().settings.baseCurrency = 'CAD';
  app.cloud.settings.taxCenter = JSON.parse(JSON.stringify(TC()));
  for (const d of waiting()) await win.discardReviewedReceipt(d);
  localStorage.removeItem('lm-dismissed-email-receipts-v1');
  localStorage.setItem('lm-email-receipt-drafts', JSON.stringify(drafts));
  await app.settle();
};
const filed = (over) => ({ id: 1, desc: 'Paper', vendor: 'Paper Mill', amount: 20, currency: 'CAD', date: DAY, cat: 'Office Supplies', receipt: 'https://example.com/x.pdf', ...over });

beforeAll(async () => {
  app = await loadApp({ books: [makeBook({ id: 'hound', title: 'The Hound' })] });
  win = app.window;
  Object.assign(win, await import('../src/features/receipts.js').then(m => ({
    reviewableReceiptDrafts: m.reviewableReceiptDrafts, fileReviewedReceipts: m.fileReviewedReceipts, discardReviewedReceipt: m.discardReviewedReceipt,
    _findDuplicateExpense: m._findDuplicateExpense,
  })));
  TC = () => app.main.TAX_CENTER;
  win._fbLoadSettings = async (key) => JSON.parse(JSON.stringify(app.cloud.settings[key] ?? null));
  win._fbSaveSettings = async (key, data) => { app.cloud.settings[key] = JSON.parse(JSON.stringify(data)); };
}, 30000);

describe('two receipts, same day, same price', () => {
  it('files both when they come from two shops', async () => {
    await load({ drafts: [receipt({ msgId: 'a' }), receipt({ msgId: 'b', vendor: 'City Taxi' })] });
    expect(await win.fileReviewedReceipts(waiting())).toMatchObject({ imported: 2, skippedDup: 0 });
  });

  it('files one from another shop next to a receipt already in the books, and leaves that one alone', async () => {
    const old = filed({ ref: 'receipt-email:a', emailMsgId: 'a' });
    await load({ expenses: [{ ...old }], drafts: [receipt({ msgId: 'b', vendor: 'City Taxi' })] });
    expect(await win.fileReviewedReceipts(waiting())).toMatchObject({ imported: 1, skippedDup: 0 });
    expect(TC().businessExpenses.find(e => e.id === 1)).toEqual(old);
  });

  it('files two rows of one email as two', async () => {
    await load({ drafts: [0, 1].map(i => receipt({ ref: `receipt-email:m1:${i}`, vendor: 'City Taxi', description: `Ride ${i}` })) });
    expect(await win.fileReviewedReceipts(waiting())).toMatchObject({ imported: 2, skippedDup: 0 });
  });
});

describe('one email holding several receipts', () => {
  it('keeps the others waiting when one is filed', async () => {
    await load({ drafts: [0, 1, 2].map(i => receipt({ ref: `receipt-email:m1:${i}`, amount: 20 + i, vendor: `Shop ${i}` })) });
    await win.fileReviewedReceipts([waiting()[0]]);
    expect(waiting().map(d => d.vendor)).toEqual(['Shop 1', 'Shop 2']);
  });
});

describe('one receipt that arrived twice', () => {
  it('is filed once when one shop sends two emails', async () => {
    await load({ drafts: [receipt({ msgId: 'a' }), receipt({ msgId: 'b', vendor: 'Paper Mill Inc.' })] });
    expect(await win.fileReviewedReceipts(waiting())).toMatchObject({ imported: 1, skippedDup: 1 });
  });

  it('is known again when its email is read a second time and now seems to hold several', async () => {
    const again = receipt({ ref: 'receipt-email:m1:0' });
    await load({ expenses: [filed({ ref: 'receipt-email:m1', emailMsgId: 'm1' })], drafts: [again] });
    expect(waiting()).toEqual([]);
    expect(win._findDuplicateExpense(again)?.id).toBe(1);
  });

  it('is known again when the cost was typed in by hand', async () => {
    await load({ expenses: [filed({ desc: 'printer paper', vendor: undefined })], drafts: [receipt({ msgId: 'a' })] });
    expect(await win.fileReviewedReceipts(waiting())).toMatchObject({ imported: 0, skippedDup: 1 });
  });
});
