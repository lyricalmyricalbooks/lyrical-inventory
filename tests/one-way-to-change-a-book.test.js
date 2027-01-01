// A book's records are changed in src/actions, through changeBook: completely or not at all, and saved once.
// These screens still change and save a book by themselves. Each is moved over in turn, so a number here only goes
// down, and a file that is not listed may not save a book at all.
import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

const src = path.resolve(import.meta.dirname, '../src');
const STILL_SAVING = {
  'features/author-approvals.js': 2,
  'features/author-links.js': 3,
  'features/author-owed.js': 1,
  'features/author-settling.js': 5,
  'features/bank-shop-paid.js': 3,
  'features/batch-shipping.js': 1,
  'features/bigcartel.js': 5,
  'features/book-catalogue.js': 1,
  'features/book-currency.js': 1,
  'features/book-expenses.js': 1,
  'features/book-form.js': 2,
  'features/bookshop-sales.js': 1,
  'features/bookshops.js': 3,
  'features/canadapost-labels.js': 1,
  'features/chitchats.js': 3,
  'features/cost-drop.js': 1,
  'features/dashboard.js': 5,
  'features/edit-entry.js': 3,
  'features/expense-card.js': 1,
  'features/expense-form.js': 3,
  'features/gratuity.js': 1,
  'features/gst-return.js': 1,
  'features/intel.js': 1,
  'features/inventory-valuation.js': 1,
  'features/invoice-paid.js': 1,
  'features/invoices.js': 6,
  'features/kept-all.js': 1,
  'features/label-refunds.js': 1,
  'features/ledger-checks.js': 2,
  'features/parcel-watch.js': 1,
  'features/payment-reminders.js': 4,
  'features/payments-list.js': 1,
  'features/pos.js': 2,
  'features/postage-import.js': 1,
  'features/postage-match.js': 1,
  'features/postage-sweeps.js': 2,
  'features/practice-books.js': 1,
  'features/quick-log.js': 2,
  'features/receipt-batch.js': 1,
  'features/receipt-reclaim.js': 1,
  'features/receipts.js': 3,
  'features/sales-import.js': 2,
  'features/sheet-restore.js': 2,
  'features/sheets-bridge.js': 1,
  'features/shipping-costs.js': 10,
  'features/shipping-ledger.js': 3,
  'features/shipping-orders.js': 1,
  'features/shipping-prices.js': 2,
  'features/shipping.js': 2,
  'features/shippo-labels.js': 2,
  'features/shop-box.js': 1,
  'features/stock-transfer.js': 1,
  'features/stripe-payments.js': 1,
  'features/stripe-reversals.js': 4,
  'features/stripe-watch.js': 2,
  'features/sync-review.js': 1,
  'features/tax-entries.js': 5,
  'features/todo-actions.js': 3,
  'features/website-link.js': 3,
  'features/website-orders.js': 4,
  'agent/change-bank-saves.js': 1,
  'agent/change-saves.js': 10,
  'agent/invoice-actions.js': 4,
  'agent/record-entries.js': 4,
  'app/load-books.js': 1,
  'app/move-to-firestore.js': 2,
};

it('no other file saves a book itself', () => {
  const found = {};
  for (const dir of ['features', 'agent', 'app']) {
    for (const file of fs.readdirSync(path.join(src, dir)).filter((f) => f.endsWith('.js'))) {
      const calls = fs.readFileSync(path.join(src, dir, file), 'utf8').replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, '').match(/\bsaveState\(/g);
      if (calls) found[`${dir}/${file}`] = calls.length;
    }
  }
  expect(found, 'Use changeBook from src/actions/change-book.js; when a number went down, lower it here').toEqual(STILL_SAVING);
});
