// The names the page reaches on screens that load on demand (see
// ./lazy-feature.js and ./opencall-handlers.js for the first one). main.js
// registers a stub under each of these until the screen's file arrives.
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
  'closeLiveReadinessChecklist', 'shipQueuedOrder', 'hideQueuedOrder', 'unhideQueuedOrder', 'closeShipQueueCard',
  'toggleShipQueueHidden', 'clearShippoDestSelection', 'onShippoBookPresetChange', 'onShippoAutoQuoteToggle',
  'openSaveBookPresetModal', 'confirmSaveBookPreset', 'renderSaveBookPresetPreview', 'calculateShippoRates',
  'updateShippoBaseSpecsFromInputs', 'onShippoQuantityChange', 'renderShippoIncotermHint', 'onShippoIncotermChange',
  'onShippoDestCountryChange', 'updateShippoCustomsTotalHint', 'calculateZonosDutiesHandler', 'onZonosDeclarationIdInput',
  'pasteZonosDeclarationId', 'checkCanadaPostAccountAndPinHandler', 'verifyShippedTrackingPinsHandler',
  'showArchivedCanadaPostLabels', 'reprintArchivedCanadaPostLabel', 'openZonosPrepayAppHandler',
  'calculateCanadaPostRatesHandler', 'calculateChitChatsRatesHandler', 'calculateAllShippingRates',
  'onShippoWeightUnitChange', 'onShippoDimUnitChange', 'reopenShipQueueCard', 'toggleShipQueueShowAll',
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
