// Today's workspace rows say how much is waiting behind each one. The numbers are the ones the pages themselves count, read
// only while Today is showing.
import { BOOKS, states } from '../core/store.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { visibleTabName } from '../core/navigation.js';
import { MAILING_LIST, buildCustomerList, mailingListHas } from './customers.js';
import { isTestBook } from '../lib/test-book.js';
import { authorExpensesOwed } from '../lib/money-totals.js';
import { receiptOwners, summarizeReceiptStorage } from '../lib/receipt-storage.js';

/** Counting buyers reads every sale ever made, so it is done again only when a sale or the newsletter list has changed. */
let buyers = { key: '', waiting: 0 };
function buyersNotOnList() {
  const key = [Object.keys(MAILING_LIST.subs).length, ...Object.values(states).map((s) => s?.hist?.length || 0)].join();
  if (buyers.key !== key) buyers = { key, waiting: buildCustomerList().filter((b) => !mailingListHas(b.email)).length };
  return buyers.waiting;
}

/** @param {{ cardPaymentsToMatch?: number, stripeFeeYearsToFile?: unknown[], taxDates?: unknown[] } | null} input what the To-do list counts */
function waitingBehind(input) {
  const books = Object.keys(states).filter((id) => BOOKS[id] && !isTestBook(BOOKS[id]));
  return {
    reconcile: [(input?.cardPaymentsToMatch || 0) + (input?.stripeFeeYearsToFile?.length || 0), 'Payments to sort'],
    expenses: [books.reduce((n, id) => n + authorExpensesOwed(states[id], BOOKS[id].currency).count, 0), 'Waiting to be paid back'],
    receipts: [summarizeReceiptStorage(receiptOwners(TAX_CENTER.businessExpenses, states, BOOKS).map((o) => o.exp)).withoutReceipts, 'Costs with no receipt'],
    customers: [buyersNotOnList(), 'Not on your newsletter yet'],
    taxcenter: [input?.taxDates?.length || 0, 'Dates and questions'],
  };
}

/** @param {any} input what the To-do list counts, or null for somebody who doesn't see it */
export function drawTodayWaiting(input) {
  if (!input || visibleTabName() !== 'today') return;
  for (const [page, [count, words]] of Object.entries(waitingBehind(input))) {
    const row = document.querySelector(`#tab-today .today-row[data-go="${page}"]`);
    const sub = /** @type {HTMLElement|null} */ (row?.querySelector('.today-row-sub'));
    if (!row || !sub) continue;
    sub.dataset.usual ??= sub.textContent || '';
    sub.textContent = count ? words : sub.dataset.usual;
    let pill = /** @type {HTMLElement|null} */ (row.querySelector('.bn-waiting'));
    if (!pill) { pill = document.createElement('span'); pill.className = 'bn-waiting'; sub.parentElement?.after(pill); }
    pill.hidden = !count;
    pill.textContent = Number(count).toLocaleString();
  }
}
