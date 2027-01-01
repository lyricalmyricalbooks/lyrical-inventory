// The functions a button or a field on the page may call by name (see lib/actions.js), file by file.
// The app is made of modules, so nothing in it is reachable from the page unless it is named here or by the screen's own start.
import { saveState } from '../core/book-saves.js';
import { loadCatalog, ownersFromBooks, saveCatalogWithDeletions } from '../core/catalogue.js';
import { fetchHistoricalRate, fetchLiveRate } from '../core/exchange-rates.js';
import { calculateFinancials, filterArtistEarningsByYear } from '../core/financials.js';
import { intelScreen, inventoryValuationTools, openCallScreen, sheetsTab } from '../core/lazy-screens.js';
import { recomputeAfters } from '../core/recompute.js';
import { isAuthor, isPublisherSession } from '../core/session.js';
import { defaultState, getAllStores, getBook, getState } from '../core/store.js';
import { loadTaxCenter, refreshDailyRates, saveTaxCenter } from '../core/tax-book.js';
import { isTestBookId } from '../core/test-books.js';
import { allowOnPage, exposeToPage } from '../lib/actions.js';
import { dismissAppAlert, markAppAlertReviewed, openWebPage } from '../lib/app-alert.js';
import { addLog, withButtonLoading } from '../lib/busy-button.js';
import { triggerCardAnimations } from '../lib/card-animations.js';
import { channelColor } from '../lib/channel-colors.js';
import { loadExternalScript } from '../lib/external-scripts.js';
import { escapeHtml } from '../lib/html.js';
import { renderIntegrationBadges } from '../lib/integration-watch.js';
import { parseMarkdownToHtml } from '../lib/markdown.js';
import {
  attemptCloseModal, clearFieldError, clearFieldErrors, closeM, confirmDialog, fieldError, _modalFieldSig, openM, _prefersReducedMotion,
  promptDialog, validateFields,
} from '../lib/modal.js';
import { isGratuityExpense } from '../lib/receipt-storage.js';
import { normalizeAppsScriptUrl } from '../lib/sheets-url.js';
import { isTestBook } from '../lib/test-book.js';
import { notify, showToast } from '../lib/toast.js';
import { updateAllOverview } from '../features/all-books.js';
import { makeTransferLinkForOpenBook } from '../features/author-links.js';
import { approvePendingTransferSale, askAuthorForPayLink, goToPayLinkSetup, renderArtistTransfers } from '../features/author-money.js';
import { renderArtistReimburseBanner, saveArtistPaymentLink } from '../features/author-owed.js';
import { markArtistTransferReceived, settleArtistTransferKeepAll, settleArtistTransferKeepShare } from '../features/author-settling.js';
import {
  applyBackupData, applyBookRestore, backupFileName, buildBackupPayload, checkDailyBackup, chooseBackupFolder, createSystemBackup,
  createSystemBackupNow, ensureDailySystemBackup, exportToJSON, gotoSysBackupPage, handleBackupImportFile, handleBookRestoreImportFile,
  initializeBackupFolderDisplay, loadBackupFolderHandle, loadSystemBackups, maybeAutoDownloadDailyBackup, maybeRunDailyBackup,
  openBackupHandleDb, renderBookRestorePicker, renderSystemBackups, restoreBookFromBackup, _restoreBookStats, _restoreStatLine,
  restoreSystemBackup, saveBackupFolderHandle, saveSystemBackups, startDailyBackupWatcher, updateBackupFolderDisplay,
  updateLastBackupDisplay, writeBackupToChosenFolder,
} from '../features/backups.js';
import {
  autoCheckBigCartelLedgerGaps, checkBigCartelLedgerGaps, dismissAllBigCartelGaps, dismissNewOrderAlert, extractBigCartelAddress,
  loadBigCartelData, prefillShippingFromBigCartelOrder, reconcileApplyBigCartel, recordNewOrderFromAlert, refreshBigCartelOrdersIfDue,
  renderBigCartelLedgerGaps, renderBigCartelTab, restoreBigCartelGaps, reviewNewOrdersFromAlert, saveBigCartelSettings,
  shipNewOrderFromAlert, switchBigCartelSubTab, syncBigCartelShippingPaid, testBigCartelConnection, toggleBigCartelAutoRecord,
  toggleBigCartelGapPanel, toggleBigCartelOrderNotify, triggerBigCartelShippingSync,
} from '../features/bigcartel.js';
import { deleteBook, renderCatalogList } from '../features/book-catalogue.js';
import { onCurrencyModeChange, onCurrencyRateModeChange, refreshCurrencyPreview, restateBookCurrency } from '../features/book-currency.js';
import {
  calcExpenseFx, onExpenseCurrencyChange, openReceiptCacheDb, readCachedReceipt, renderExpenses, requestBulkReimbursement,
  toggleExpenseReceiptFilter, toggleExpenseReimburseSelect, updateExpenseForm, voidExpense,
} from '../features/book-expenses.js';
import {
  applyBookParcelPreset, closeAddBookModal, isValidPaymentLink, onBookTitleInput, onCustomAccentInput, openAddBookModal, openEditBookModal,
  resetBookForm, saveBookFromModal, selectBookAccentPreset, stepBookModal, switchBookModalTab, updateBookModalFinancials,
  updateUnsavedIndicator,
} from '../features/book-form.js';
import { buildBookSwitcher, closeBookDropdown, toggleBookDropdown } from '../features/book-menu.js';
import {
  getAcceptedPaymentMethodsForBook, getEffectiveBookPaymentLink, renderBookPaymentConfig, renderPaymentConfig, _renderPaymentLinkFields,
  _renderProductionCostFields, savePaymentConfig, savePaymentLinks, saveProductionCosts, saveWebsitePaymentMethods, toggleBookUseGlobal,
  updateGlobalPaymentMethod,
} from '../features/book-payments.js';
import {
  clearConLedgerFilter, exportConsignmentLedgerCSV, invoiceBadgeHTML, renderLedger, setConLedgerStore, setConSection, showStoreLedger,
  toggleConLedgerFilter, toggleConLedgerType, toggleConLedgerUnpaid,
} from '../features/bookshop-ledger.js';
import {
  confirmConsignPayment, confirmReturn, confirmSale, markHistoryConsignmentPaid, markPaid,
  onConsignPaymentCurrencyChange, onConsignSaleCurrencyChange, openRet, openSale, updateConsignPaymentPreview, updateConsignSalePreview,
} from '../features/bookshop-sales.js';
import {
  addStore, bulkApplyQty, bulkCheckChanged, bulkQtyChanged, bulkRowEls, clearAddStoreForm, confirmBulkSend, confirmEditStore, confirmSend,
  getConsignmentStoresAcrossBooks, handleSelectExistingStore, openBulkSend, openEditStore, openSend, populateAddStoreDirectory, removeStore,
  renderStores, setStoresPhoneFilter, toggleStoreRow, updateBulkSendSummary, updateSendPreview,
} from '../features/bookshops.js';
import { syncCatalog } from '../core/catalogue-refresh.js';
import {
  clearChChannelFilter, renderChannelAnalytics, selectAllChCurrency, setChBookSearch, setChBookSort, setChChannelFilter,
} from '../features/channel-chart.js';
import { syncLedgerVoid } from '../actions/consignment-moves.js';
import {
  clearConSearch, clearConSearchAndFilter, onConSearchInput, openBookConsignment, renderConsignmentTable, setConStatusFilter,
  toggleAllConGroups, toggleConGroup, toggleConGrouping,
} from '../features/consignment-table.js';
import { renderCustomersStat } from '../features/customers-stat.js';
import {
  addAllBuyersToMailingList, addBuyerToMailingList, addManualSubscriber, applyMailingEmailCorrection, buildCustomerList,
  cancelCampaignSending, checkMailingEmailTypo, clearCustomerFilter, clearCustomerFilters, closeCampaignSending, closeCampaignWizard,
  copyCustomerEmails, copyMailingListEmails, _custActiveFilters, _custAddSpend, _custApplyFilter, _custEmailKey, _custEmptyHtml,
  _custFilterState, _custMailable, customerPullDeeper, customerPullStripe, _custSpendStr, _custSyncBookFilterOptions, _custTouchDate,
  _custUpsert, deleteCampaign, editCampaignDraft, emailCustomerSegment, emailMailingList, exportCustomersCSV, exportMailingListCSV,
  filterCustomers, finishCampaignSend, focusMailingListAdd, getSegmentRecipients, insertTemplateTag, _isCustomerSuppressed, loadCampaigns,
  _loadCustomerStripeCache, loadCustomerSuppression, loadMailingList, _mailingAutoSync, mailingListHas, _mailingMergeBuyers,
  mailingSubsArray, _mailingUpsert, onCampaignSegmentChange, onForceMockChange, openCampaignWizard, _openGmailBcc, _persistCampaigns,
  _persistCustomerSuppression, _persistMailingList, removeFromMailingList, renderCampaigns, _renderCustFilterBar, renderCustomers,
  renderCustomersAudience, renderMailingList, retryCampaignEmail, saveCampaignDraft, _saveCustomerStripeCache, sendCampaignLaunch,
  sendNextCampaignEmail, sendTestEmailCampaign, setCustomerBookFilter, setCustomerChannelFilter, setCustomerOrdersFilter,
  setCustomerSpendFilter, suggestEmailTypo, switchCustomersSubTab, toggleCustFold, toggleCustomerSuppress, toggleMailingAutoAdd,
  _uniqueMailable, updateCampaignModeStatus, updateCampaignPreview, updateCampaignSendFinishedSummary,
} from '../features/customers.js';
import {
  copyArtistSettlement, deleteArtistPayout, editArtistPayout, fillArtistPayoutFull, getArtistHeldHtml, getOwedCardDetails,
  getPayoutHistoryHtml, getProfitTiersHtml, getRevenueProgressHtml, heldGrossOf, onArtistPayoutCurrencyChange, onArtistPayoutNetChange,
  previewArtistPayout, recognizedRevenueOf, recordArtistSettlement, renderProfitSharingBreakdown, requestArtistPayout, saveArtistPayout,
  shareArtistSettlement, toggleArtistPayoutForm, toggleArtistSettlementForm, undoRecordedArtistSettlement, updateContextBanners,
  updateDash,
} from '../features/dashboard.js';
import { convertKeptAllToReceived, openEditHist, openEditLedger, recalcOnHand, saveEntryEdit, voidEntry } from '../features/edit-entry.js';
import { markExpenseReceived, renderPendingExpenses } from '../features/expense-card.js';
import { openFairKitModal, switchPOSSubTab } from '../features/fair-setup.js';
import { submitGratuity } from '../features/gratuity.js';
import { updateHeader } from '../features/header-figures.js';
import { closeHeaderMenus, closeSideAccount, toggleHeaderMenu, toggleSideAccount } from '../features/header-menus.js';
import { renderConsignHistRow, renderHist, showAllHist, showMoreHist } from '../features/history-page.js';
import {
  addInvoiceBookLine, addInvoiceItem, applyDiscountPreset, applyInvoiceDueTerm, buildInvoiceEmailHTML, buildStandaloneInvoiceHTML,
  collectInvoicePaperCss, copyInvoiceEmailToClipboard, copyInvoicePayLink, createStripePaymentLinkForInvoice, deleteInvoice,
  downloadInvoiceHTML, downloadInvoicePDF, duplicateInvoiceFromView, editInvoiceFromView, effectivePaymentLink, emailInvoice, ensurePdfJs,
  ensurePdfLibs, focusLastInvoiceLine, getInvoiceCurrency, invoiceEmailPlainText, invoicePaperBodyWithQR, invoiceShownPayLink,
  markInvoicePaidFromView, nextInvoiceNumber, onDiscountInput, onDiscountTypeChange, onInvoiceCurrencyChange, onInvoiceDueDateChange,
  onInvoiceIssueDateChange, onInvoiceLineKey, onInvoiceStoreChange, openCreateInvoice, openInvoiceTemplateSettings, prefillFromPendingSales,
  printInvoice, printInvoiceViaPopup, recalcInvoiceTotals, regenerateStripeLinkFromView, removeInvoiceItem, renderInvoiceItems,
  renderInvoicePaperHTML, renderInvoices, saveInvoice, saveInvoiceSettings, sendInvoiceFromView, setInvoiceBillToMode, updateInvoiceItem,
  viewInvoice,
} from '../features/invoices.js';
import { findKeptAllPayout } from '../features/kept-all.js';
import {
  formatLetterhead, keepLetterheadSelection, loadLetterheadLogo, pasteLetterheadPlainText, previewLetterhead, printLetterhead,
  removeLetterheadLogo, saveLetterhead,
} from '../features/letterhead.js';
import { calcFx, calcManualFxRate, onManualCurrencyChange, phint, submitManual, updateManualForm } from '../features/manual-sale.js';
import {
  clearNotificationHistory, dismissNotification, openNotificationsPanel, reviewNotification,
} from '../features/notifications-panel.js';
import {
  copyAuthorQR, copyBookQR, copyPaymentLink, downloadAuthorQR, downloadBookQR, downloadPaymentQR, generateSingleBookStripeQR,
  openPaymentQRModal, renderAllQRCodes, renderAuthorQRPage, updateSingleBookPaymentQR,
} from '../features/payment-qr.js';
import {
  openReminderReview, reminderReviewHoldOff, reminderReviewMarkPaid, remindInvoiceFromList, remindInvoiceFromView, sendTestReminderEmail,
  snoozeInvoiceFromView,
} from '../features/payment-reminders.js';
import {
  reconCancelKey, reconcileDismiss, reconcileOpenInvoice, reconcileRecordSale, reconcileSync, reconcileUndo, reconClearFilters,
  reconEditKey, reconOnFilter, reconUpdateDefaults, renderReconcile, stripeSubNavKeydown, switchStripeSubTab,
} from '../features/payments-list.js';
import {
  closePosBookModal, copyPosBookLink, downloadPosBookQR, generatePosBookStripeLink, openPosBookModal, _posSlugId, removeCurrentPosBook,
  removePosBook, renderPosBookModalQR, savePosBook,
} from '../features/pos-books.js';
import {
  buildPOSCartRows, codeToSymbol, convertCurrency, copyPosQRLink, currencyToCode, downloadPosQR, fairCharge, fairOpenCharge,
  fairOpenSummary, fairOpenToday, fairSetCurrency, fairSetName, fairShareSummary, fairShowQR, fairTileNoneLeft, fairUndoLastSale,
  fairVoidSale, getPOSCurrencies, _getPosDefaultCurrency, isPosOnlyBook, loadPosExchangeRates, openPosPriceModal, posBooksMap, posCheckout,
  posConfigureRates, posConfirmSale, posFormat, posGenerateLineQR, posGenerateSaleQR, _posItemToManualPayload, posMobileView,
  posPickPayment, posPricePreview, posPriceQuick, posPrintReceipt, posRemoveItem, posResetPrice, posResolveBook, posSearchFilter,
  posSetCurrency, posSyncPaymentSeg, posUpdateQty, renderPOS, renderPOSFxStatus, savePosExchangeRates, savePosPrice, _showPosQR,
} from '../features/pos.js';
import {
  applyCalculatedProdCost, closeProductionCostCalculator, openProductionCostCalculator, renderProdCostCalcList, setProdCostCalcFilter,
  toggleAllFilteredProdCost, toggleProdCostCalcExpense,
} from '../features/production-cost.js';
import {
  addProfitTier, calculateArtistEarnings, psApplyTemplate, psRenderSummary, psSimulateSplit, removeProfitTier, renderProfitSettings,
  renderProfitTierList, saveProfitTiers, updateProfitTierField,
} from '../features/profit-settings.js';
import { receipts } from '../features/receipts-door.js';
import { exportAllToCSV } from '../features/records-export.js';
import { openReviewInbox } from '../features/review-inbox.js';
import {
  bindKpiResize, placeKpiStrip, syncRoleUI, toggleCurrentBookView, updateRoleToggleButton, updateSubheader,
} from '../features/role-view.js';
import { confirmImport, handleImportFile } from '../features/sales-import.js';
import { recordOrder, recordOrderPendingTransfer, syncHistoryVoidDeletion } from '../actions/sales-ledger.js';
import { openSettingsSection, switchSettingsSubTab } from '../features/settings-home.js';
import {
  confirmRestoreBookDataFromSheets, parseAndValidateDate, resetBookData, restoreBookDataFromSheets,
} from '../features/sheet-restore.js';
import {
  addSheetsLog, makeEventId, persistSheetsLog, persistSheetsQueue, postToSheets, _processQueue, retryDelayMs, sheetPayloadWithBookAccent, syncBatchToSheets, syncToSheets,
} from '../core/sheet-queue.js';
import {
  backfillAndResync, backfillSheetsIds, copyGasCode, emailArtistForPayment, fetchSheetsCapabilities, loadGasCode, notifyPublisherSubmission, orderRowPayload, pushAllToSheets, renderSheetsLog, sendTestNotification, testSheets, turnSheetsLogPage, updateBulkProgress, verifyUrl,
} from '../features/sheets-bridge.js';
import {
  checkSheetsVersion, connectSheets, disconnectSheets, probeSheetsConnection, showSheetsConnected, updateSheetsBadge,
} from '../features/sheets-connection.js';
import { shippingScreen } from '../features/shipping-door.js';
import {
  getFallbackShippingPhone, getShippingReconciliationOrders, renderShippingReconciliationWorklist,
} from '../features/shipping-orders.js';
import {
  onStockTransferQtyChange, openStockTransferModal, setStockTransferDirection, stepStockTransfer, submitStockTransfer,
  updateStockTransferPreview,
} from '../features/stock-transfer.js';
import { openStripeWorklistFromAlert, toggleStripePaidNotify, toggleStripeSaleAuto } from '../features/stripe-auto-sales.js';
import {
  aggregateStripeTransactions, clearStoredStripeKey, downloadStripeFeesAuditCSV, fetchStripeFeesByYear, fetchStripeTransactions,
  insertStripeFeesIntoLedger, reconcileStripeAgainstSales, renderStripeFeesCards, stripeFeesEditKey, stripeFeesShowCompare, _stripeFmtMoney,
  _stripeFriendlyType, sweepStripeFees,
} from '../features/stripe-fees.js';
import { createStripePaymentLinkForAmount, createStripePaymentLinkForBook, generateBookStripeLink } from '../features/stripe-links.js';
import { reverseRefundedSalesFromAlert, reverseStoreOrdersFromAlert, undoLastReversalFromAlert } from '../features/stripe-reversals.js';
import { openInvoiceFromAlert, sweepStripeInvoicePayments } from '../features/stripe-watch.js';
import { setSyncState } from '../features/sync-status.js';
import {
  changeExpenseCategory, clearEditExpFile, downloadFullTaxSeasonExport, exportTripCSV, openEditExpense, openEditSale, openEditTrip,
  relinkEditExpenseReceipt, removeEditExpenseReceipt, removeLedgerEntry, renameTripPrompt, renderEditExpenseReceipts, saveExpenseEdit,
  saveTripAssignment, scanReceiptWithAI, setTripBudgetPrompt, showCategoryDetail, showTripDetail, snapReceipt, snapReceiptChosen,
  submitTaxExpense,
} from '../features/tax-entries.js';
import {
  processRecurringExpenses, tcCloseTripDropdown, _tcFindTripRecord, _tcGetTripsSummaryAll, _tcTripRecords,
} from '../features/tax-records.js';
import { renderTaxCenter, taxCentre } from '../features/taxcentre-door.js';
import { restoreDismissedTodoSignals, undoMarkOrderSent } from '../features/todo-actions.js';
import { renderOverviewRail, renderTodoTab, setActivityFilter, toggleSidebarAlerts } from '../features/todo-screens.js';
import {
  applyAll, applyOne, cancelOrder, fetchOrders, getScanMemory, reapplyOne, renderOrders, restoreOrder, saveScanMemory, unapplyOne,
} from '../features/website-orders.js';
import { boot, showApp } from '../app/boot.js';
import { toggleIntegrationSection } from '../app/integrations.js';
import { forceSync, loadAllBooks, loadBook } from '../app/load-books.js';
import { toggleFirestoreMode } from '../app/move-to-firestore.js';
import { switchBook, switchTab } from '../app/pages.js';
import { renderAll, renderCurrent, scheduleRender } from '../app/repaint.js';
import { initStartup, logout, setupGate } from '../app/sign-in.js';
import { getAllAppliedIds } from '../core/applied-orders.js';
import { loadPaymentLinks, loadProductionCosts, loadWebsitePaymentMethods } from '../core/book-payment-settings.js';
import { getInvoiceSettings, invoicesVisibleHere, saveInvoiceSettingsObj } from '../core/invoice-records.js';
import { _stripeMinorToMajor } from '../lib/invoice-payments.js';
import { sendSingleEmailViaBackend } from '../features/send-email.js';
import { shippingPurchaseRowPayload } from '../lib/shipping-row.js';
import { settleLedgerSalePaid, storeById } from '../core/store-ledger.js';
import { deactivateStripePaymentLink, isDynamicStripeLink, maybeAutoPayInvoiceForLedger } from '../actions/invoice-paid.js';

/** Put every name within the page's reach. */
export function startPageNames() {
  // Screens that load on demand put a stand-in under each name until they arrive, then their own functions in its place.
  for (const screen of [openCallScreen, intelScreen, inventoryValuationTools, sheetsTab, shippingScreen, taxCentre, receipts]) exposeToPage(screen.stubs);
  nameShell();
  nameBooks();
  nameMoney();
  // These are put on window where they are written.
  allowOnPage([
    'approveSubmission', 'backfillGratuityExpenses', 'clearHistChanFilter', 'drillToChannel', 'recheckIntegration', 'rejectSubmission',
    'setManualMode', 'toggleGratuityExpense', 'tryGoogleLogin', 'updateGratuityExpenseHint', 'updateGratuitySourceHint',
  ]);
}

/** Saving, signing in, pop-ups, menus and the pages themselves. */
function nameShell() {
  exposeToPage({ saveState });
  exposeToPage({ loadCatalog, ownersFromBooks, saveCatalogWithDeletions });
  exposeToPage({ fetchHistoricalRate, fetchLiveRate });
  exposeToPage({ calculateFinancials, filterArtistEarningsByYear });
  exposeToPage({ recomputeAfters });
  exposeToPage({ isAuthor, isPublisherSession });
  exposeToPage({ defaultState, getAllStores, getBook, getState });
  exposeToPage({ loadTaxCenter, refreshDailyRates, saveTaxCenter });
  exposeToPage({ isTestBookId });
  exposeToPage({ dismissAppAlert, markAppAlertReviewed, openWebPage });
  exposeToPage({ addLog, withButtonLoading });
  exposeToPage({ triggerCardAnimations });
  exposeToPage({ channelColor });
  exposeToPage({ loadExternalScript });
  exposeToPage({ escapeHtml });
  exposeToPage({ renderIntegrationBadges });
  exposeToPage({ parseMarkdownToHtml });
  exposeToPage({
    attemptCloseModal, clearFieldError, clearFieldErrors, closeM, confirmDialog, fieldError, _modalFieldSig, openM, _prefersReducedMotion,
    promptDialog, validateFields,
  });
  exposeToPage({ isGratuityExpense });
  exposeToPage({ normalizeAppsScriptUrl });
  exposeToPage({ isTestBook });
  exposeToPage({ notify, showToast });
  exposeToPage({ boot, showApp });
  exposeToPage({ toggleIntegrationSection });
  exposeToPage({ forceSync, loadAllBooks, loadBook });
  exposeToPage({ toggleFirestoreMode });
  exposeToPage({ switchBook, switchTab });
  exposeToPage({ renderAll, renderCurrent, scheduleRender });
  exposeToPage({ initStartup, logout, setupGate });
  exposeToPage({ updateAllOverview });
  exposeToPage({ mintArtistTransferPayLink: makeTransferLinkForOpenBook });
  exposeToPage({ approvePendingTransferSale, askAuthorForPayLink, goToPayLinkSetup, renderArtistTransfers });
  exposeToPage({ renderArtistReimburseBanner, saveArtistPaymentLink });
  exposeToPage({ markArtistTransferReceived, settleArtistTransferKeepAll, settleArtistTransferKeepShare });
  exposeToPage({
    applyBackupData, applyBookRestore, backupFileName, buildBackupPayload, checkDailyBackup, chooseBackupFolder, createSystemBackup,
    createSystemBackupNow, ensureDailySystemBackup, exportToJSON, gotoSysBackupPage, handleBackupImportFile, handleBookRestoreImportFile,
    initializeBackupFolderDisplay, loadBackupFolderHandle, loadSystemBackups, maybeAutoDownloadDailyBackup, maybeRunDailyBackup,
    openBackupHandleDb, renderBookRestorePicker, renderSystemBackups, restoreBookFromBackup, _restoreBookStats, _restoreStatLine,
    restoreSystemBackup, saveBackupFolderHandle, saveSystemBackups, startDailyBackupWatcher, updateBackupFolderDisplay,
    updateLastBackupDisplay, writeBackupToChosenFolder,
  });
  exposeToPage({
    autoCheckBigCartelLedgerGaps, checkBigCartelLedgerGaps, dismissAllBigCartelGaps, dismissNewOrderAlert, extractBigCartelAddress,
    loadBigCartelData, prefillShippingFromBigCartelOrder, reconcileApplyBigCartel, recordNewOrderFromAlert, refreshBigCartelOrdersIfDue,
    renderBigCartelLedgerGaps, renderBigCartelTab, restoreBigCartelGaps, reviewNewOrdersFromAlert, saveBigCartelSettings,
    shipNewOrderFromAlert, switchBigCartelSubTab, syncBigCartelShippingPaid, testBigCartelConnection, toggleBigCartelAutoRecord,
    toggleBigCartelGapPanel, toggleBigCartelOrderNotify, triggerBigCartelShippingSync,
  });
}

/** Books, stores, customers and authors. */
function nameBooks() {
  exposeToPage({ deleteBook, renderCatalogList });
  exposeToPage({ onCurrencyModeChange, onCurrencyRateModeChange, refreshCurrencyPreview, restateBookCurrency });
  exposeToPage({
    calcExpenseFx, onExpenseCurrencyChange, openReceiptCacheDb, readCachedReceipt, renderExpenses, requestBulkReimbursement,
    toggleExpenseReceiptFilter, toggleExpenseReimburseSelect, updateExpenseForm, voidExpense,
  });
  exposeToPage({
    applyBookParcelPreset, closeAddBookModal, isValidPaymentLink, onBookTitleInput, onCustomAccentInput, openAddBookModal,
    openEditBookModal, resetBookForm, saveBookFromModal, selectBookAccentPreset, stepBookModal, switchBookModalTab,
    updateBookModalFinancials, updateUnsavedIndicator,
  });
  exposeToPage({ buildBookSwitcher, closeBookDropdown, toggleBookDropdown });
  exposeToPage({
    getAcceptedPaymentMethodsForBook, getEffectiveBookPaymentLink, loadPaymentLinks, loadProductionCosts, loadWebsitePaymentMethods,
    renderBookPaymentConfig, renderPaymentConfig, _renderPaymentLinkFields, _renderProductionCostFields, savePaymentConfig,
    savePaymentLinks, saveProductionCosts, saveWebsitePaymentMethods, toggleBookUseGlobal, updateGlobalPaymentMethod,
  });
  exposeToPage({
    clearConLedgerFilter, exportConsignmentLedgerCSV, invoiceBadgeHTML, renderLedger, setConLedgerStore, setConSection, showStoreLedger,
    toggleConLedgerFilter, toggleConLedgerType, toggleConLedgerUnpaid,
  });
  exposeToPage({
    confirmConsignPayment, confirmReturn, confirmSale, markHistoryConsignmentPaid, markPaid, maybeAutoPayInvoiceForLedger,
    onConsignPaymentCurrencyChange, onConsignSaleCurrencyChange, openRet, openSale, settleLedgerSalePaid, updateConsignPaymentPreview,
    updateConsignSalePreview,
  });
  exposeToPage({
    addStore, bulkApplyQty, bulkCheckChanged, bulkQtyChanged, bulkRowEls, clearAddStoreForm, confirmBulkSend, confirmEditStore,
    confirmSend, getConsignmentStoresAcrossBooks, handleSelectExistingStore, openBulkSend, openEditStore, openSend,
    populateAddStoreDirectory, removeStore, renderStores, setStoresPhoneFilter, storeById, toggleStoreRow, updateBulkSendSummary,
    updateSendPreview,
  });
  exposeToPage({ syncCatalog });
  exposeToPage({ clearChChannelFilter, renderChannelAnalytics, selectAllChCurrency, setChBookSearch, setChBookSort, setChChannelFilter });
  exposeToPage({ syncLedgerVoid });
  exposeToPage({
    clearConSearch, clearConSearchAndFilter, onConSearchInput, openBookConsignment, renderConsignmentTable, setConStatusFilter,
    toggleAllConGroups, toggleConGroup, toggleConGrouping,
  });
  exposeToPage({ renderCustomersStat });
  exposeToPage({
    addAllBuyersToMailingList, addBuyerToMailingList, addManualSubscriber, applyMailingEmailCorrection, buildCustomerList,
    cancelCampaignSending, checkMailingEmailTypo, clearCustomerFilter, clearCustomerFilters, closeCampaignSending, closeCampaignWizard,
    copyCustomerEmails, copyMailingListEmails, _custActiveFilters, _custAddSpend, _custApplyFilter, _custEmailKey, _custEmptyHtml,
    _custFilterState, _custMailable, customerPullDeeper, customerPullStripe, _custSpendStr, _custSyncBookFilterOptions, _custTouchDate,
    _custUpsert, deleteCampaign, editCampaignDraft, emailCustomerSegment, emailMailingList, exportCustomersCSV, exportMailingListCSV,
    filterCustomers, finishCampaignSend, focusMailingListAdd, getSegmentRecipients, insertTemplateTag, _isCustomerSuppressed,
    loadCampaigns, _loadCustomerStripeCache, loadCustomerSuppression, loadMailingList, _mailingAutoSync, mailingListHas,
    _mailingMergeBuyers, mailingSubsArray, _mailingUpsert, onCampaignSegmentChange, onForceMockChange, openCampaignWizard, _openGmailBcc,
    _persistCampaigns, _persistCustomerSuppression, _persistMailingList, removeFromMailingList, renderCampaigns, _renderCustFilterBar,
    renderCustomers, renderCustomersAudience, renderMailingList, retryCampaignEmail, saveCampaignDraft, _saveCustomerStripeCache,
    sendCampaignLaunch, sendNextCampaignEmail, sendSingleEmailViaBackend, sendTestEmailCampaign, setCustomerBookFilter,
    setCustomerChannelFilter, setCustomerOrdersFilter, setCustomerSpendFilter, suggestEmailTypo, switchCustomersSubTab, toggleCustFold,
    toggleCustomerSuppress, toggleMailingAutoAdd, _uniqueMailable, updateCampaignModeStatus, updateCampaignPreview,
    updateCampaignSendFinishedSummary,
  });
  exposeToPage({
    copyArtistSettlement, deleteArtistPayout, editArtistPayout, fillArtistPayoutFull, getArtistHeldHtml, getOwedCardDetails,
    getPayoutHistoryHtml, getProfitTiersHtml, getRevenueProgressHtml, heldGrossOf, onArtistPayoutCurrencyChange, onArtistPayoutNetChange,
    previewArtistPayout, recognizedRevenueOf, recordArtistSettlement, renderProfitSharingBreakdown, requestArtistPayout, saveArtistPayout,
    shareArtistSettlement, toggleArtistPayoutForm, toggleArtistSettlementForm, undoRecordedArtistSettlement, updateContextBanners,
    updateDash,
  });
  exposeToPage({ convertKeptAllToReceived, openEditHist, openEditLedger, recalcOnHand, saveEntryEdit, voidEntry });
  exposeToPage({ markExpenseReceived, renderPendingExpenses });
  exposeToPage({ openFairKitModal, switchPOSSubTab });
  exposeToPage({ submitGratuity });
  exposeToPage({ updateHeader });
  exposeToPage({ closeHeaderMenus, closeSideAccount, toggleHeaderMenu, toggleSideAccount });
  exposeToPage({ renderConsignHistRow, renderHist, showAllHist, showMoreHist });
}

/** Invoices, the till, Stripe, Google Sheets and the Tax Centre. */
function nameMoney() {
  exposeToPage({
    addInvoiceBookLine, addInvoiceItem, applyDiscountPreset, applyInvoiceDueTerm, buildInvoiceEmailHTML, buildStandaloneInvoiceHTML,
    collectInvoicePaperCss, copyInvoiceEmailToClipboard, copyInvoicePayLink, createStripePaymentLinkForInvoice,
    deactivateStripePaymentLink, deleteInvoice, downloadInvoiceHTML, downloadInvoicePDF, duplicateInvoiceFromView, editInvoiceFromView,
    effectivePaymentLink, emailInvoice, ensurePdfJs, ensurePdfLibs, focusLastInvoiceLine, getInvoiceCurrency, getInvoiceSettings,
    invoiceEmailPlainText, invoicePaperBodyWithQR, invoiceShownPayLink, invoicesVisibleHere, isDynamicStripeLink, markInvoicePaidFromView,
    nextInvoiceNumber, onDiscountInput, onDiscountTypeChange, onInvoiceCurrencyChange, onInvoiceDueDateChange, onInvoiceIssueDateChange,
    onInvoiceLineKey, onInvoiceStoreChange, openCreateInvoice, openInvoiceTemplateSettings, prefillFromPendingSales, printInvoice,
    printInvoiceViaPopup, recalcInvoiceTotals, regenerateStripeLinkFromView, removeInvoiceItem, renderInvoiceItems, renderInvoicePaperHTML,
    renderInvoices, saveInvoice, saveInvoiceSettings, saveInvoiceSettingsObj, sendInvoiceFromView, setInvoiceBillToMode, updateInvoiceItem,
    viewInvoice,
  });
  exposeToPage({ findKeptAllPayout });
  exposeToPage({
    formatLetterhead, keepLetterheadSelection, loadLetterheadLogo, pasteLetterheadPlainText, previewLetterhead, printLetterhead,
    removeLetterheadLogo, saveLetterhead,
  });
  exposeToPage({ calcFx, calcManualFxRate, onManualCurrencyChange, phint, submitManual, updateManualForm });
  exposeToPage({ clearNotificationHistory, dismissNotification, openNotificationsPanel, reviewNotification });
  exposeToPage({
    copyAuthorQR, copyBookQR, copyPaymentLink, downloadAuthorQR, downloadBookQR, downloadPaymentQR, generateSingleBookStripeQR,
    openPaymentQRModal, renderAllQRCodes, renderAuthorQRPage, updateSingleBookPaymentQR,
  });
  exposeToPage({
    openReminderReview, reminderReviewHoldOff, reminderReviewMarkPaid, remindInvoiceFromList, remindInvoiceFromView, sendTestReminderEmail,
    snoozeInvoiceFromView,
  });
  exposeToPage({
    reconCancelKey, reconcileDismiss, reconcileOpenInvoice, reconcileRecordSale, reconcileSync, reconcileUndo, reconClearFilters,
    reconEditKey, reconOnFilter, reconUpdateDefaults, renderReconcile, stripeSubNavKeydown, switchStripeSubTab,
  });
  exposeToPage({
    closePosBookModal, copyPosBookLink, downloadPosBookQR, generatePosBookStripeLink, openPosBookModal, _posSlugId, removeCurrentPosBook,
    removePosBook, renderPosBookModalQR, savePosBook,
  });
  exposeToPage({
    buildPOSCartRows, codeToSymbol, convertCurrency, copyPosQRLink, currencyToCode, downloadPosQR, fairCharge, fairOpenCharge,
    fairOpenSummary, fairOpenToday, fairSetCurrency, fairSetName, fairShareSummary, fairShowQR, fairTileNoneLeft, fairUndoLastSale,
    fairVoidSale, getPOSCurrencies, _getPosDefaultCurrency, isPosOnlyBook, loadPosExchangeRates, openPosPriceModal, posBooksMap,
    posCheckout, posConfigureRates, posConfirmSale, posFormat, posGenerateLineQR, posGenerateSaleQR, _posItemToManualPayload,
    posMobileView, posPickPayment, posPricePreview, posPriceQuick, posPrintReceipt, posRemoveItem, posResetPrice, posResolveBook,
    posSearchFilter, posSetCurrency, posSyncPaymentSeg, posUpdateQty, renderPOS, renderPOSFxStatus, savePosExchangeRates, savePosPrice,
    _showPosQR,
  });
  exposeToPage({
    applyCalculatedProdCost, closeProductionCostCalculator, openProductionCostCalculator, renderProdCostCalcList, setProdCostCalcFilter,
    toggleAllFilteredProdCost, toggleProdCostCalcExpense,
  });
  exposeToPage({
    addProfitTier, calculateArtistEarnings, psApplyTemplate, psRenderSummary, psSimulateSplit, removeProfitTier, renderProfitSettings,
    renderProfitTierList, saveProfitTiers, updateProfitTierField,
  });
  exposeToPage({ exportAllToCSV });
  exposeToPage({ openReviewInbox });
  exposeToPage({ bindKpiResize, placeKpiStrip, syncRoleUI, toggleCurrentBookView, updateRoleToggleButton, updateSubheader });
  exposeToPage({ confirmImport, handleImportFile });
  exposeToPage({ recordOrder, recordOrderPendingTransfer, syncHistoryVoidDeletion });
  exposeToPage({ openSettingsSection, switchSettingsSubTab });
  exposeToPage({ confirmRestoreBookDataFromSheets, parseAndValidateDate, resetBookData, restoreBookDataFromSheets });
  exposeToPage({
    addSheetsLog, backfillAndResync, backfillSheetsIds, copyGasCode, emailArtistForPayment, fetchSheetsCapabilities, loadGasCode,
    makeEventId, notifyPublisherSubmission, orderRowPayload, persistSheetsLog, persistSheetsQueue, postToSheets, _processQueue,
    pushAllToSheets, renderSheetsLog, retryDelayMs, sendTestNotification, sheetPayloadWithBookAccent, syncBatchToSheets, syncToSheets,
    testSheets, turnSheetsLogPage, updateBulkProgress, verifyUrl,
  });
  exposeToPage({ checkSheetsVersion, connectSheets, disconnectSheets, probeSheetsConnection, showSheetsConnected, updateSheetsBadge });
  exposeToPage({
    getFallbackShippingPhone, getShippingReconciliationOrders, renderShippingReconciliationWorklist, shippingPurchaseRowPayload,
  });
  exposeToPage({
    onStockTransferQtyChange, openStockTransferModal, setStockTransferDirection, stepStockTransfer, submitStockTransfer,
    updateStockTransferPreview,
  });
  exposeToPage({ openStripeWorklistFromAlert, toggleStripePaidNotify, toggleStripeSaleAuto });
  exposeToPage({
    aggregateStripeTransactions, clearStoredStripeKey, downloadStripeFeesAuditCSV, fetchStripeFeesByYear, fetchStripeTransactions,
    insertStripeFeesIntoLedger, reconcileStripeAgainstSales, renderStripeFeesCards, stripeFeesEditKey, stripeFeesShowCompare,
    _stripeFmtMoney, _stripeFriendlyType, _stripeMinorToMajor, sweepStripeFees,
  });
  exposeToPage({ createStripePaymentLinkForAmount, createStripePaymentLinkForBook, generateBookStripeLink });
  exposeToPage({ reverseRefundedSalesFromAlert, reverseStoreOrdersFromAlert, undoLastReversalFromAlert });
  exposeToPage({ openInvoiceFromAlert, sweepStripeInvoicePayments });
  exposeToPage({ setSyncState });
  exposeToPage({
    changeExpenseCategory, clearEditExpFile, downloadFullTaxSeasonExport, downloadFullTaxSeasonExportDirect: downloadFullTaxSeasonExport,
    exportTripCSV, openEditExpense, openEditSale, openEditTrip, relinkEditExpenseReceipt, removeEditExpenseReceipt, removeLedgerEntry,
    renameTripPrompt, renderEditExpenseReceipts, saveExpenseEdit, saveTripAssignment, scanReceiptWithAI, setTripBudgetPrompt,
    showCategoryDetail, showTripDetail, snapReceipt, snapReceiptChosen, submitTaxExpense,
  });
  exposeToPage({ processRecurringExpenses, tcCloseTripDropdown, _tcFindTripRecord, _tcGetTripsSummaryAll, _tcTripRecords });
  exposeToPage({ renderTaxCenter });
  exposeToPage({ restoreDismissedTodoSignals, undoMarkOrderSent });
  exposeToPage({ renderOverviewRail, renderTodoTab, setActivityFilter, toggleSidebarAlerts });
  exposeToPage({
    applyAll, applyOne, cancelOrder, fetchOrders, getAllAppliedIds, getScanMemory, reapplyOne, renderOrders, restoreOrder, saveScanMemory,
    unapplyOne,
  });
}
