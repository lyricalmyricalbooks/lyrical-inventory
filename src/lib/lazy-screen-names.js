// The names the page reaches on screens that load on demand (see
// ./lazy-feature.js and ./opencall-handlers.js for the first one). A stub
// is registered under each of these until the screen's file arrives.
// tests/lazy-screens.test.js keeps each list equal to what the module offers,
// so a new handler can't be missing its stub.

// The Intelligence (assistant) panel: its inline handlers on window.
export const INTEL_WINDOW_NAMES = [
  'acceptIntelDisclosure', 'toggleIntelPrivacyDetails', 'clearIntelThread',
  'intelComposerKey', 'renderIntel', 'sendIntelMessage', 'stopIntelTurn',
];

// The Intelligence panel's named actions (data-action="intel.…").
export const INTEL_ACTION_NAMES = [
  'intel.preview', 'intel.select', 'intel.retry', 'intel.copy', 'intel.toggle', 'intel.apply', 'intel.words',
  'intel.dismiss', 'intel.starter', 'intel.scrollTo', 'intel.provider',
];

// Stock valuation and write-offs (Tax Centre and Inventory tools).
export const INVENTORY_VALUATION_WINDOW_NAMES = [
  'setInventoryAdjustmentMode', 'openInventoryWriteOffModal', 'onWriteOffBookChange',
  'recalcWriteOffValue', 'submitInventoryWriteOff', 'downloadInventoryValuationCSV',
  'openInventoryValuationModal', 'printInventoryValuationReport',
];

// The Money page (features/money-page.js).
export const MONEY_WINDOW_NAMES = ['moneyPress', 'renderMoney'];

export const SHEETS_TAB_WINDOW_NAMES = [
  'clearSimulatedSheet', 'renderMockSpreadsheet', 'selectSimSheetTab', 'simulatePostToSheets', 'updateSheetsTabUI',
];

// Shipping, the Order History label pop-up and the postage worklists (features/shipping.js, through shipping-door.js).
export const SHIPPING_WINDOW_NAMES = [
  'linkConfidentShippingMatchesNow', 'openShippingReconciliationFromAlert', 'openPostageAmountEditor',
  'discardImportedPostageExpense', 'openShippingFromDeliveryAlert', 'openShippingFromUnshippedAlert',
  'openShippingPricesFromAlert', 'initShippingTab', 'editShippoApiKey', 'onShippoPreFillDestChange',
  'renderCustomShippoDestPicker', 'setShippoDestMenuOpenState', 'toggleShippoDestDropdown', 'setShippoDestCategoryFilter',
  'filterShippoDestMenu', 'selectShippoDestCustomItem', 'shipNextOrder', 'closePurchasedLabelPanel',
  'closeLiveReadinessChecklist', 'hideQueuedOrder', 'unhideQueuedOrder',
  'clearShippoDestSelection', 'onShippoBookPresetChange', 'onShippoAutoQuoteToggle',
  'openSaveBookPresetModal', 'confirmSaveBookPreset', 'renderSaveBookPresetPreview', 'calculateShippoRates',
  'updateShippoBaseSpecsFromInputs', 'onShippoQuantityChange', 'renderShippoIncotermHint', 'onShippoIncotermChange',
  'onShippoDestCountryChange', 'updateShippoCustomsTotalHint', 'calculateZonosDutiesHandler', 'onZonosDeclarationIdInput',
  'pasteZonosDeclarationId', 'checkCanadaPostAccountAndPinHandler', 'verifyShippedTrackingPinsHandler',
  'showArchivedCanadaPostLabels', 'reprintArchivedCanadaPostLabel', 'openZonosPrepayAppHandler',
  'calculateCanadaPostRatesHandler', 'calculateChitChatsRatesHandler', 'calculateAllShippingRates',
  'onShippoWeightUnitChange', 'onShippoDimUnitChange',
  'renderShippingWalkthroughSteps', 'transmitCanadaPostManifestHandler', 'toggleAllBatchRows',
  'importChitChatsShippingHandler', 'renderCanadaPostRatesCard', 'buyCanadaPostLabelHandler', 'openCanadaPostPurchasedLabel',
  'showCanadaPostLabelModal', 'retryFetchCanadaPostLabelArtifact', 'closeCanadaPostLabelModal', 'printCanadaPostLabelModal',
  'downloadCanadaPostLabelModal', 'copyCanadaPostPin', 'voidCanadaPostLabelAction', 'checkLiveShippingReadinessHandler',
  'renderLiveReadinessChecklist', 'renderZonosAccountKeyHint', 'buyShippoLabel', 'openBatchShipping', 'checkBatchOrders',
  'buyBatchLabels', 'toggleBatchRow', 'openBatchRowInForm', 'requestLabelRefund', 'markLabelRefundArrived',
  'printBatchLabels', 'verifyDestinationAddress', 'applyVerifiedAddressCorrections', 'dismissAddressVerification',
  'verifyLedgerOrderAddress', 'batchVerifyLedgerAddresses', 'applyLedgerAddressCorrections', 'renderShippingAnalysisHub',
  'changeShipAnalysisPage', 'onShipAnalysisBookFilterChange', 'setShipAnalysisMarginFilter', 'onShipAnalysisSearch',
  'onInlinePostageChange', 'onInlineShippingPaidChange', 'unlinkManualShippingPaid', 'confirmSuggestedShippoLink',
  'openManualShippoLinkModal', 'filterManualShippoLinkRows', 'doManualShippoLink', 'closeManualShippoLinkModal',
  'unlinkShippoExpense', 'findShippoReceipts', 'editPostageCost', 'unlinkManualPostage', 'dismissShippingAnalysisOrder',
  'markShippingOrderLocalPickup', 'unmarkShippingOrderLocalPickup', 'restoreShippingAnalysisOrder',
  'toggleAllShipAnalysisOrders', 'updateShipAnalysisBatchActionUI', 'batchDismissShippingAnalysisOrders',
  'toggleShipAnalysisCarrierFilter', 'toggleShipAnalysisRegionFilter', 'toggleShipAnalysisWeightFilter',
  'clearAllShipAnalysisFilters', 'downloadFilteredShippingLedgerCSV', 'onShipRecoWeightSelectChange',
  'onShipRecoCustomWeightChange', 'onShipRecoModeChange', 'onShipInsightsToggle', 'getShipRecoPercentile',
  'setShipRecoPercentile', 'onShipRecoPercentileChange', 'updateShippingSimulation', 'openLabelModal',
  'renderLabelCountryHint', 'printShippingLabel', 'toggleShipped', 'backfillShipping', 'importShippoShippingFromApi',
  'openShippoLabel', '_toggleShippingPanel', 'updateShippedStatusUI', 'getShippoTxCost', 'saveShippoLabelLocally',
  'fetchShippoTransactionsPageAPI', 'fetchShippoObject', 'fetchShippoContext', 'processShippoTxToExpense',
  'linkShippingExpense', 'clearShippingReconciliationList', 'renderPostageMatchWorklist', 'onPostageRecipientInput',
  'linkPostageExpense', 'autoMatchPostageReceipts', 'dismissPostageExpense', 'scanPostageReceipt', 'scanAllPostageReceipts',
  'promptLedgerTracking', 'openRecoverWebsiteOrder', 'onRecoverWebsiteOrderBookChange', 'saveRecoverWebsiteOrder',
  'getBookPresetSpecs', 'getRecentShippingOrders', 'applyOrderPrefill', 'isCanadaPostRate', 'moneyAmount',
  'roundShippingCharge', 'buildShippingChargePrediction', 'renderShippingChargePrediction', 'collectShippoMessages',
  'renderShippoDiagnostics', 'updateManualShippingRates', 'applySmartShippingRates', 'renderZonosDutyCard',
];

// The Tax Centre, the Receipts tabs and the keys in Settings (features/taxcentre.js, through taxcentre-door.js).
export const TAX_CENTRE_WINDOW_NAMES = [
  'testShippoConnectionHandler', 'testZonosConnectionHandler', 'testChitChatsConnectionHandler',
  'testCanadaPostConnectionHandler', 'diagnoseCanadaPostHandler', 'renderCanadaPostKeySets', 'downloadTaxReport',
  'removeRecurring', 'downloadTaxLedgerCSV', 'openRecurringEditor', 'saveRecurringEditor', 'updateRecurringPreview',
  'toggleRecurringPause', 'addRecurringRateChange', 'removeRecurringRateChange', 'tcSetRecurringFilter',
  'tcShowRecurringCharges', 'tcMoveRecurringDay', 'tcKeepRecurringDay', 'tcOpenSubscriptionsFromAlert',
  'tcReviewSubscriptionDoubles', 'tcCloseSubscriptionDoublesNote', 'setTcLedgerPage', 'dismissReceiptNotice',
  'resetDismissedReceiptNotices', 'switchTaxCenterSubTab', 'switchReceiptsSubTab', 'receiptsSubNavKeydown',
  'renderReceiptsPage', 'tcSubNavKeydown', 'tcFilterLedgerByReceiptStorage', 'findReceiptsInEmail', 'showEveryMissingReceipt', 'openTaxSeasonPreflightModal',
  'tcJumpToFixPreflightIssues', 'executeFullTaxSeasonExport', 'tcSetVaultView', 'tcGallerySearchInput',
  'tcGalleryFilterChange', '_tcRenderReceiptGallery', 'setTcGalleryPage', 'openReceiptLightbox', 'tcLightboxZoom',
  'tcLightboxRotate', 'tcLightboxReset', 'tcLightboxNav', 'tcExpenseRowDragOver', 'tcExpenseRowDragLeave', 'tcExpenseRowDrop',
  'tcLedgerSearchInput', 'tcLedgerTypeFilter', 'tcLedgerYearChange', 'tcYearChange', 'tcClearLedgerFilters',
  'saveTaxCenterSettings', 'testOpenRouterConnectionFromSettings', 'tcSelectCashFlowBucket', 'tcSetCashFlowDetailType',
  'tcClearCashFlowBucket', 'openEditArtistPayout', 'dismissDeductionGap', 'renderDeductionGaps', 'restoreDeductionGaps',
  'snoozeDeductionGap', 'tcExpFileChosen', 'tcExpFileClear', 'tcExpFileDragOver', 'tcExpFileDragLeave', 'tcExpFileDrop',
  '_tcSaveLedgerPrefs', '_tcRestoreLedgerPrefs', '_tcApplyLedgerFilter', '_tcDeltaChip', '_tcRenderCashFlowSummary',
  '_tcCashFlowBucketRows', '_tcRenderSelectedCashFlowBucket', '_tcBuildCashFlowChart', 'tcSetTripsView',
  'tcRenderQuickTripChips', 'tcUpdateTripSelectedPreview', 'tcClearSelectedTrip', 'tcOpenTripDropdown',
  'tcToggleTripDropdown', 'tcFilterTripDropdown', 'tcSelectTripOption', 'openNewTrip', 'openEditTripDetails',
  'tcNewTripValidate', 'saveNewTrip', 'deleteTripRecord', 'logExpenseForTrip', 'exportTripPDF', '_tcTripReportReceipts',
  '_tcIsPdfName', '_tcBlobToDataUrl', 'openPendingExpense', 'openPendingForTrip', 'tcPendingValidate', 'tcPendingRemindIn', 'savePendingExpense',
  'deletePendingExpense', 'snoozePendingExpense', 'confirmPendingExpense', '_tcPendingList', '_tcPdfToImages',
  '_tcResolveReceiptImages', 'testGeminiKeyFromSettings',
];

export const TAX_CENTRE_ACTION_NAMES = [
  'tc.claudeOn', 'tc.claudeCheck', 'tc.vertexToggle', 'tc.vertexSelect', 'tc.vertexTest', 'tc.vertexRefresh',
];

// Reading, importing and filing receipts (features/receipts.js, through receipts-door.js).
export const RECEIPT_WINDOW_NAMES = [
  'dismissEmailReceiptDraft', 'closeReceiptFolderAlert', 'submitExpense', 'setupReceiptFolder', 'authorizeReceiptFolder',
  'viewLocalReceipt', 'reclaimCloudReceiptsNow', 'cacheAllReceiptsNow', 'openCloudReceiptsModal', 'closeCloudReceiptsModal',
  'copyReceiptDiagnostic', 'openExportReceiptsModal', 'closeExportReceiptsModal', 'runReceiptExport', 'openReceiptOrganizer',
  'closeReceiptOrganizer', 'chooseOrganizerSource', 'organizerReadUnclear', 'toggleOrganizerSkip', 'runReceiptOrganizer',
  'batchScanAndRelinkReceipts', 'attachReceiptToExpenseRow', 'openReceiptCameraModal', 'closeReceiptCameraModal',
  'captureReceiptPhoto', 'retakeReceiptPhoto', 'useReceiptPhoto', 'scanProjectReceiptWithAI', 'openBatchExpenseModal',
  'closeBatchExpenseModal', 'batchExpenseAddBlankRow', 'removeBatchExpenseRow', 'rescanBatchExpenseRow', 'applyBatchScanFix',
  'toggleAllBatchExpenses', 'deselectDuplicateBatchExpenses', 'applyBatchExpenseBulk', 'scanAllBatchExpenses',
  'submitBatchExpenses', 'openEmailReceiptImportModal', 'closeEmailReceiptImportModal', 'openBankCheck',
  'importEmailReceiptDrafts', 'handleEmailImportPrimaryAction', 'toggleAllEmailDrafts', 'switchEmailImportTab',
  'searchGmailEmails', 'applyGmailPresetQuery', 'applyDirectGmailPresetQuery', 'toggleEmailPreview',
  'toggleEmailRowSelection', 'toggleAllGmailSelections', 'searchDirectGmailEmails', 'toggleDirectEmailPreview',
  'toggleDirectGmailSelection', 'toggleAllDirectGmailSelections', '_setEmailAttIncluded', 'addReceiptsFromModal',
  'addReceiptsToExpense', 'openExpenseReceipts', 'removeReceiptFromExpense', 'expFileChosen', 'expFileClear',
  'expFileDragOver', 'expFileDragLeave', 'expFileDrop', 'batchExpenseFilesChosen', 'batchExpenseDragOver',
  'batchExpenseDragLeave', 'batchExpenseDrop', 'deselectDuplicateEmailDrafts', 'applyBulkCategoryToEmailDrafts',
  'cancelEmailReceiptExtraction', 'retryFailedEmailExtractions', 'openReceiptSweepReviewFromAlert',
  'fileReadyReceiptsFromAlert', 'uploadReceiptToCloud', 'saveReceiptBestEffort', 'setBatchExpenseDest',
  'extractReceiptsFromEmailText', 'importDirectGmailEmails', 'sweepReceiptEmails',
];
