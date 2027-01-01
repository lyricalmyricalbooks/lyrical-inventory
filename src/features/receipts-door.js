// The way in to receipts (./receipts.js): reading them, importing them from email, the receipts folder and filing them. It is
// its own file, fetched while the books are being read, or sooner when one of its buttons is pressed. Nothing that loads at
// start-up may import ./receipts.js itself; a book's own list of expenses is in ./book-expenses.js.
import { lazyFeature } from '../lib/lazy-feature.js';
import { RECEIPT_WINDOW_NAMES } from '../lib/lazy-screen-names.js';
import { showToast } from '../lib/toast.js';

const load = () => import('./receipts.js');

const receipts = lazyFeature(load, RECEIPT_WINDOW_NAMES, {
  onError: (e) => {
    console.warn('Receipts failed to load', e);
    showToast('⚠ Receipts couldn’t load. Check your connection and try again, or reload the app.', 'err', 7000);
  },
});

/**
 * Run something that nobody asked for (a background check, a first count) as soon as the file is here. No connection is no
 * news to anybody, so it says nothing and starts when the connection comes back.
 */
function whenReceiptsLoad(run) {
  const start = () => load().then(() => receipts.get()).then(run, () => window.addEventListener('online', start, { once: true }));
  start();
}

/** Receipts waiting to be looked at. None are known until the file is here; the counts are drawn again when it is. */
function waitingReceipts(options) {
  return receipts.module()?.reviewableReceiptDrafts(options)
    ?? { drafts: [], isDuplicate: () => false, subscriptionMatch: () => null, shippoMatch: () => null };
}

/** Keep a receipt file. Always answers, so an expense is never saved without saying that its receipt was not. */
async function saveReceiptBestEffort(...args) {
  return await receipts.call('saveReceiptBestEffort', ...args)
    ?? { ref: '', storage: 'none', error: 'Receipts couldn’t load. Check your connection.' };
}

export {
  receipts,
  whenReceiptsLoad,
  waitingReceipts,
  saveReceiptBestEffort,
};
