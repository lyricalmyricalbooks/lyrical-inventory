// Screens fetched the first time they are opened, so the app starts sooner.
import { lazyFeature } from '../lib/lazy-feature.js';
import { INTEL_WINDOW_NAMES, INVENTORY_VALUATION_WINDOW_NAMES, MONEY_WINDOW_NAMES, SHEETS_TAB_WINDOW_NAMES } from '../lib/lazy-screen-names.js';
import { OPEN_CALL_EXPORTS } from '../lib/opencall-handlers.js';
import { showToast } from '../lib/toast.js';

// The assistant and stock valuation load on demand, like Open Call: they are
// rarely opened, and leaving them out of the first download opens the app
// sooner on a weak signal.
const lazyLoadFailed = (what) => (e) => {
  console.warn(`${what} failed to load`, e);
  showToast(`⚠ ${what} couldn’t load. Check your connection and try again, or reload the app.`, 'err', 7000);
};

export const intelScreen = lazyFeature(() => import('../features/intel.js'), INTEL_WINDOW_NAMES, {
  onError: lazyLoadFailed('The assistant'),
});

export const inventoryValuationTools = lazyFeature(() => import('../features/inventory-valuation.js'), INVENTORY_VALUATION_WINDOW_NAMES, {
  onError: lazyLoadFailed('Stock valuation'),
});

// Quick log (the header's microphone) loads on its first tap.
export const cloudServicesScreen = lazyFeature(() => import('../features/cloud-services.js'), [], {
  onError: (e) => showToast(`Could not open Cloud services: ${e.message}`, 'err'),
});

// The Google Sheet tab's cards and the Test Profile's practice spreadsheet.
export const sheetsTab = lazyFeature(() => import('../features/sheets-simulator.js'), SHEETS_TAB_WINDOW_NAMES, {
  onError: lazyLoadFailed('The Google Sheet tab'),
});

// Tax reminders load once the books are in; until then To-do has none.
export const taxDatesFeature = lazyFeature(() => import('../features/tax-dates.js'), []);

// The next box for each shop running out: on its card and in To-do.
export const shopBoxes = lazyFeature(() => import('../features/shop-box.js'), []);
export const bookNetScreen = lazyFeature(() => import('../features/booknet.js'), [], { onError: lazyLoadFailed('BookNet') });
// The Money page: To sort, Money in, Money out and what it does on its own.
export const moneyScreen = lazyFeature(() => import('../features/money-page.js'), MONEY_WINDOW_NAMES, { onError: lazyLoadFailed('The Money page') });
export const quickLogFeature = lazyFeature(() => import('../features/quick-log.js'), [], {
  onError: lazyLoadFailed('Quick log'),
});

export const openCallScreen = lazyFeature(() => import('../features/opencall.js'), OPEN_CALL_EXPORTS, {
  onError: (e) => {
    console.warn('Open Call failed to load', e);
    showToast('⚠ Open Call couldn’t load. Check your connection and try again, or reload the app.', 'err', 7000);
  },
});
