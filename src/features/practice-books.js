// The Test Profile: a separate copy of the app with sample books, for trying
// things out. Its records never leave this device (lib/test-profile.js).
//
// Entering, leaving and resetting are each a reload, never a book switch, so
// real and sample data are never in memory together.
import { saveState } from '../core/book-saves.js';
import { recomputeAfters } from '../core/recompute.js';
import { isAuthor, isPublisherSession } from '../core/session.js';
import { BOOKS, BOOK_LIST, activeBook, defaultState, states } from '../core/store.js';
import { exposeToPage } from '../lib/actions.js';
import { $ } from '../lib/dom.js';
import { confirmDialog } from '../lib/modal.js';
import { isTestBook } from '../lib/test-book.js';
import { SAMPLE_BOOK_ID, TEST_PROFILE_FLAG, clearTestStorage, isSampleDataSeeded, markSampleDataSeeded } from '../lib/test-profile.js';
import { showToast } from '../lib/toast.js';
import { TEST_PROFILE_ACTIVE } from '../test-profile-boot.js';
import { getLocalStorage, visitRemove, visitSet } from '../data/device.js';

/** Opens a book; handed over at start-up. */
let openBook = (_bookId) => {};

export function startPracticeBooks({ switchBook }) {
  openBook = switchBook;
  window.lastActiveBookId = 'all';
  exposeToPage({ updateProfileTabs, selectProfileTab, enterTestProfile, leaveTestProfile, resetTestProfile });
}

/** Light the "Active books" or "Test profile" tab. @param {'test' | 'active'} type */
export function updateProfileTabs(type) {
  const activeTab = $('profile-tab-active');
  const testTab = $('profile-tab-test');
  if (!activeTab || !testTab) return;
  // Inside the Test Profile every book is a sample book: the tab stays lit.
  if (TEST_PROFILE_ACTIVE) type = 'test';

  if (type === 'test') {
    activeTab.classList.remove('active');
    testTab.classList.add('active', 'test-active');
  } else {
    testTab.classList.remove('active', 'test-active');
    activeTab.classList.add('active');
  }
}

/** One of the two tabs was pressed. */
function selectProfileTab(type) {
  if (!isPublisherSession() || isAuthor()) return;
  if (type === 'test') {
    if (!TEST_PROFILE_ACTIVE) enterTestProfile();
    return;
  }
  if (TEST_PROFILE_ACTIVE) { leaveTestProfile(); return; }
  const testBook = BOOK_LIST.find(isTestBook);
  const restoreId = window.lastActiveBookId || 'all';
  openBook(testBook && restoreId === testBook.id ? 'all' : restoreId);
  updateProfileTabs('active');
}

function enterTestProfile() {
  if (!visitSet(TEST_PROFILE_FLAG, '1')) {
    showToast('⚠ This browser blocked the Test Profile (private mode?)', 'err');
    return;
  }
  location.reload();
}

function leaveTestProfile() {
  visitRemove(TEST_PROFILE_FLAG);
  location.reload();
}

async function resetTestProfile() {
  if (!TEST_PROFILE_ACTIVE) return;
  if (!(await confirmDialog(
    'Throw away everything done in the Test Profile and start again from the sample books?\n\nYour real books are not affected.',
    { title: 'Reset sample data', okLabel: 'Reset' },
  ))) return;
  clearTestStorage(window.__realLocalStorage || getLocalStorage());
  location.reload();
}

/** First visit, or the first after a reset: fill the sample book with a history, then open it. */
export async function prepareTestProfile() {
  if (!TEST_PROFILE_ACTIVE) return;
  const banner = $('test-profile-banner');
  if (banner) banner.hidden = false;
  const book = BOOKS[SAMPLE_BOOK_ID];
  if (book && !isSampleDataSeeded(getLocalStorage())) {
    states[SAMPLE_BOOK_ID] = sampleRecords(book);
    await saveState(SAMPLE_BOOK_ID);
    markSampleDataSeeded(getLocalStorage());
  }
  if (book && activeBook === 'all') openBook(SAMPLE_BOOK_ID);
}

const SAMPLE_STORES = [
  {
    id: 101, name: 'Library Store', contact: 'Jane Smith', email: 'library@test.com', phone: '123-456-7890',
    address: '123 Main St', city: 'London', region: 'Greater London', postal: 'EC1A 1BB', country: 'UK', website: 'librarystore.com',
    terms: 'Net 30', rate: 40, notes: 'Main consignment partner', sent: 5, sold: 2, returned: 0, outstanding: 3, amountOwed: 20.4,
  },
  {
    id: 102, name: 'Bookish Cafe', contact: 'Bob Jones', email: 'cafe@test.com', phone: '789-012-3456',
    address: '456 High St', city: 'Paris', region: 'Île-de-France', postal: '75001', country: 'France', website: 'bookishcafe.fr',
    terms: 'Net 30', rate: 45, notes: 'Boutique coffee shop', sent: 3, sold: 3, returned: 0, outstanding: 0, amountOwed: 0,
  },
];

const SAMPLE_SHIPMENTS = [
  {
    id: 1001, storeId: 101, storeName: 'Library Store', type: 'Shipment', date: '2026-07-02', qty: 5, rate: 40, amountDue: 0,
    paid: 'n/a', notes: 'Initial consignment stock', status: 'sent', sheetsId: 'evt_led_1',
  },
  {
    id: 1002, storeId: 102, storeName: 'Bookish Cafe', type: 'Shipment', date: '2026-07-03', qty: 3, rate: 45, amountDue: 0,
    paid: 'n/a', notes: 'Cafe window display copies', status: 'sent', sheetsId: 'evt_led_2',
  },
];

const SAMPLE_SALES = [
  {
    num: 1, chan: 'Direct', qty: 1, price: 17, after: 14, notes: 'Cash sale to local supporter', date: '2026-07-04',
    payment: 'Cash', enteredBy: 'publisher', sheetsId: 'evt_hist_1',
  },
  {
    num: 2, chan: 'Consignment', qty: 2, price: 17, after: 12, notes: 'Library Store sales batch', date: '2026-07-05',
    sheetsId: 'evt_hist_2', consignmentLink: true,
  },
  {
    num: 3, chan: 'Retail', qty: 3, price: 17, after: 9, notes: 'Bookish Cafe buyout settlement', date: '2026-07-06',
    sheetsId: 'evt_hist_3', consignmentLink: true,
  },
  // A copy the artist sold and kept the cash for: the held sale behind the
  // artist transfer below, which Settle up nets against their earnings.
  {
    num: 'TEST-4', chan: 'In Person', qty: 1, price: 17, after: 8, notes: 'Direct sale collected by author', date: '2026-07-06',
    sheetsId: 'evt_hist_4', artistPending: true, directToArtist: true,
  },
];

// One owed to the artist, one already repaid.
const SAMPLE_EXPENSES = [
  {
    id: 201, desc: 'Printing proof copies (paperback)', cat: 'Production', amount: 80, currency: '€', origAmount: 80,
    origCurrency: '€', baseAmount: 80, date: '2026-07-04', ref: 'PR-001', received: false, gratuity: false,
  },
  {
    id: 202, desc: 'Promotional flyers & posters', cat: 'Marketing', amount: 35, currency: '€', origAmount: 35,
    origCurrency: '€', baseAmount: 35, date: '2026-07-03', ref: 'FL-001', received: true, gratuity: false,
  },
];

const SAMPLE_TRANSFERS = [
  {
    id: 4001, num: 'TEST-4', chan: 'In Person', qty: 1, price: 17, total: 17, date: '2026-07-06',
    notes: 'Direct sale collected by author',
  },
];

// A realistic history for one book.
/** @param {any} book @returns {any} */
function sampleRecords(book) {
  const records = {
    ...defaultState(book),
    stores: structuredClone(SAMPLE_STORES),
    ledger: structuredClone(SAMPLE_SHIPMENTS),
    hist: structuredClone(SAMPLE_SALES),
    expenses: structuredClone(SAMPLE_EXPENSES),
    artistTransfers: structuredClone(SAMPLE_TRANSFERS),
  };
  recomputeAfters(records, book);
  // 15 on hand rather than the 8 the sales work out to, to show the warning
  // about a count that has drifted.
  records.stock = 15;
  return records;
}
