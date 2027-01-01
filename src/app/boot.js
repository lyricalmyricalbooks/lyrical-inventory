// After sign-in: the settings and the books are read, then the checks that run while the app is open are started.
import { sendWaitingChanges } from '../core/book-saves.js';
import { catalogueCopyShown } from '../core/catalogue.js';
import { noteCloudReady } from '../core/cloud-copy.js';
import { openCallScreen } from '../core/lazy-screens.js';
import { isPublisherSession, lockedBook } from '../core/session.js';
import { sheetsSpreadsheetUrl, sheetsUrl } from '../core/sheet-address.js';
import { noteDeviceCopyFresh, noteStartupFinished } from '../core/startup-state.js';
import { BOOKS, setActiveBook } from '../core/store.js';
import { showAppShell, showAuthorBookFrame } from './app-frame.js';
import { loadAllBooks, loadBook } from './load-books.js';
import { renderAll } from './repaint.js';
import { $ } from '../lib/dom.js';
import { guardScreen } from '../lib/guarded-screen.js';
import { renderIntegrationBadges } from '../lib/integration-watch.js';
import { storageRead } from '../lib/safe-storage.js';
import { showToast } from '../lib/toast.js';
import { showCatalogueSkeleton, updateAllOverview } from '../features/all-books.js';
import {
  checkDailyBackup, initializeBackupFolderDisplay, maybeAutoDownloadDailyBackup, maybeRunDailyBackup, startDailyBackupWatcher,
  updateLastBackupDisplay,
} from '../features/backups.js';
import { autoCheckBigCartelLedgerGaps, refreshBigCartelVisibility, startBigCartelOrderWatch } from '../features/bigcartel.js';
import { renderCatalogList } from '../features/book-catalogue.js';
import { buildBookSwitcher } from '../features/book-menu.js';
import { loadPaymentLinks, loadProductionCosts, loadWebsitePaymentMethods } from '../features/book-payments.js';
import { loadCampaigns, loadCustomerSuppression, loadMailingList } from '../features/customers.js';
import { updateHeader } from '../features/header-figures.js';
import { startPaymentReminderWatch } from '../features/payment-reminders.js';
import { prepareTestProfile } from '../features/practice-books.js';
import { renderProfitSettings } from '../features/profit-settings.js';
import { whenReceiptsLoad } from '../features/receipts-door.js';
import { syncRoleUI, updateRoleToggleButton, updateSubheader } from '../features/role-view.js';
import { showSheetsConnected, updateSheetsBadge } from '../features/sheets-connection.js';
import { startShippingWatches } from '../features/shipping-door.js';
import { startStripeFeeWatch } from '../features/stripe-fees.js';
import { getReconStripeKey } from '../features/stripe-payments.js';
import { showMarketDaySummaryIfDue, startStripeInvoiceWatch } from '../features/stripe-watch.js';
import { setSyncState } from '../features/sync-status.js';
import { loadTaxCentreWhenIdle } from '../features/taxcentre-door.js';

export function showApp(role, bookId) {
  showAppShell(role, bookId);
  boot(bookId || lockedBook());
}

export async function boot(forcedBook) {
  buildBookSwitcher();
  const bootLoads = [loadPaymentLinks(), loadProductionCosts(), loadWebsitePaymentMethods()];
  // Publisher-only data: firestore.rules / database.rules.json deny these four
  // to every other account, and the Customers and Open Call tabs that use them
  // are closed to authors (switchTab). Keyed on the signed-in ACCOUNT, not
  // isAuthor(): the publisher previewing "Author view" must still load them, or
  // a later save from the Customers tab would write back an empty list.
  if (isPublisherSession()) {
    bootLoads.push(loadCustomerSuppression(), loadMailingList(), loadCampaigns(), openCallScreen.call('loadOpenCalls'));
  }
  // The books start loading alongside these settings rather than after them
  // (initFn, run now): nothing in a book's read needs them, and waiting cost a
  // full round trip before the first sale figure could load. What does need
  // them — the first full render, the open-call migration — waits on this.
  const settingsLoaded = Promise.all(bootLoads);
  initFn(settingsLoaded);
  await settingsLoaded;
  // loadOpenCalls() counts its nav badge as soon as it lands, which can be
  // before the suppression list has — recount now that both are in, or
  // suppressed contributors show as waiting on you until the next edit.
  if (isPublisherSession()) openCallScreen.call('updateOpenCallBadges');
  renderCatalogList();
  renderProfitSettings();

  const setupSpreadsheetInput = $('sheets-spreadsheet-input');
  if (setupSpreadsheetInput) {
    setupSpreadsheetInput.value = sheetsSpreadsheetUrl || storageRead('lm-last-spreadsheet-url') || '';
  }

  if (sheetsUrl) showSheetsConnected();
  updateSheetsBadge();
  updateLastBackupDisplay();
  initializeBackupFolderDisplay();
  checkDailyBackup();
  maybeAutoDownloadDailyBackup();
  // Nothing waiting is sent here: the books are loading by now, and a queued
  // change is sent once its book has loaded (initFn), not raced against it.

  function initFn(settingsLoaded) {
    noteCloudReady();
    if (forcedBook) {
      // Author mode — load only this book
      setActiveBook(forcedBook);
      if (!BOOKS[forcedBook]) { showToast('Book not found', 'err'); return; }
      showAuthorBookFrame(forcedBook);
      Promise.all([loadBook(forcedBook), settingsLoaded]).then(() => {
        setSyncState('ok', '<b>Firestore</b> · connected');
        updateSubheader();
        renderAll();
        guardScreen('header', () => { updateHeader(); updateRoleToggleButton(); syncRoleUI(); });
        noteStartupFinished();
        noteDeviceCopyFresh();
        // Send anything queued before the app was last closed. The call before
        // initFn runs while Firestore isn't ready yet, so it can't.
        sendWaitingChanges();
        // Fire-and-forget: a stall with no signal must still finish booting,
        // so this isn't awaited and its own failures are swallowed silently.
        window.posConfigureRates({ silent: true });
      }).catch(err => {
        console.error('[boot] author load failed', err);
        setSyncState('error', '<b>Firestore</b> · load failed');
        showToast('⚠ Could not load your book from the cloud — check your connection and reload.', 'err', 7000);
      });
    } else {
      // Publisher. A book opened during the startup preview stays open.
      if (!catalogueCopyShown()) setActiveBook('all');
      // Painted before the await so the landing screen shows the catalogue
      // arriving rather than nothing at all. Replaced by updateAllOverview()
      // the moment loadAllBooks() resolves.
      showCatalogueSkeleton();
      loadAllBooks({ settingsLoaded }).then(async () => {
        await prepareTestProfile();
        // Send anything queued before the app was last closed (see author branch).
        sendWaitingChanges();
        maybeRunDailyBackup(true); startDailyBackupWatcher();
        window.posConfigureRates({ silent: true });
        // Ask the storefront whether any sale is missing from the ledger. Runs
        // only once the books are loaded (the comparison needs the history it
        // is comparing against), silent by design, and served from a recent
        // cache when there is one. A website order that never reached the app
        // is invisible everywhere until something goes looking for it.
        // A shop that no longer sells on Big Cartel doesn't see it in the menus.
        refreshBigCartelVisibility().catch(() => { /* offline: leave it as it is */ });
        autoCheckBigCartelLedgerGaps()
          // Then keep asking. The boot check alone leaves an app that stays
          // open all day blind to every sale after the first minute of it.
          .then(startBigCartelOrderWatch)
          .catch(() => { /* offline or not configured */ });
        // The other half of the same journey: labels bought elsewhere, where each
        // parcel is, and paid orders still to send. Started after the books load
        // because linking a label needs the order history to link it to.
        startShippingWatches();
        loadTaxCentreWhenIdle();
        // The morning after a market day: one summary of what sold in person.
        // With Stripe connected it waits for the first Stripe check, so the
        // reader payments it compares against are there.
        if (!getReconStripeKey()) showMarketDaySummaryIfDue();
        // Money coming in rather than going out: a consignment store paying its
        // invoice through the Stripe link. Started after the books load because
        // settling an invoice reaches into its own book's ledger.
        startStripeInvoiceWatch();
        // And the money Stripe keeps: its processing fees, filed every fortnight
        // and whenever a year has ended since the last run.
        startStripeFeeWatch();
        // And the other direction: money that hasn't come in. Started after the
        // Stripe watch so an invoice that was paid through its link is settled
        // before anybody gets chased for it.
        startPaymentReminderWatch();
        // The receipt inbox scanning itself, rather than waiting for the
        // publisher to open the modal and press Extract. Everything it finds
        // still lands in that same review table, checked or not — nothing is
        // filed until she looks at it.
        whenReceiptsLoad(m => m.startReceiptEmailSweep());
        // A fault recorded before the last reload is still a fault. Painted
        // here so the mark is on the tab from the first render rather than
        // only after the next failed check.
        renderIntegrationBadges();
      }).catch(err => {
        console.error('[boot] publisher loadAllBooks failed', err);
        setSyncState('error', '<b>Firestore</b> · load failed');
        showToast('⚠ Could not finish loading books from the cloud — check your connection and reload.', 'err', 7000);
        try { updateAllOverview(); } catch (_) {}
      });
      updateRoleToggleButton();
      syncRoleUI();
    }
  }
}
