// Every name the running app has, in one place for a test to read: `app.main.states`, `app.main.saveState`. The code is
// split over many files; a test about what a screen does shouldn't care which one holds the sales.
import * as loadBooks from '../../src/app/load-books.js';
import * as appliedOrders from '../../src/core/applied-orders.js';
import * as bookSaves from '../../src/core/book-saves.js';
import * as catalogue from '../../src/core/catalogue.js';
import * as exchangeRates from '../../src/core/exchange-rates.js';
import * as financials from '../../src/core/financials.js';
import * as lazyScreens from '../../src/core/lazy-screens.js';
import * as missingRates from '../../src/core/missing-rates.js';
import * as navigation from '../../src/core/navigation.js';
import * as recompute from '../../src/core/recompute.js';
import * as scannedOrders from '../../src/core/scanned-orders.js';
import * as session from '../../src/core/session.js';
import * as sheetAddress from '../../src/core/sheet-address.js';
import * as store from '../../src/core/store.js';
import * as stripeMemory from '../../src/core/stripe-memory.js';
import * as taxBook from '../../src/core/tax-book.js';
import * as testBooks from '../../src/core/test-books.js';
import * as catalogueRefresh from '../../src/core/catalogue-refresh.js';
import * as editEntry from '../../src/features/edit-entry.js';
import * as historyPage from '../../src/features/history-page.js';
import * as receiptsDoor from '../../src/features/receipts-door.js';
import * as salesLedger from '../../src/features/sales-ledger.js';
import * as shippingDoor from '../../src/features/shipping-door.js';
import * as taxCentreDoor from '../../src/features/taxcentre-door.js';
import * as websiteOrders from '../../src/features/website-orders.js';
import * as calendarDay from '../../src/lib/calendar-day.js';
import * as toast from '../../src/lib/toast.js';
const PARTS = [
  store, testBooks, bookSaves, catalogue, taxBook, exchangeRates, missingRates, navigation, recompute,
  session, sheetAddress, loadBooks, financials, lazyScreens, catalogueRefresh, editEntry, historyPage, receiptsDoor,
  shippingDoor, taxCentreDoor, websiteOrders, calendarDay, toast, appliedOrders, scannedOrders, stripeMemory, salesLedger,
];

/** @param {object} main src/main.js, once imported. Reads are live: a value the app replaces is the new one here too. */
export function appNames(main) {
  const holder = (name) => [main, ...PARTS].find((part) => name in part);
  return new Proxy({}, { get: (_, name) => holder(name)?.[name], has: (_, name) => !!holder(name) });
}
