// What each button of the app is to the assistant. every-button.mjs fails when a button is in none of these, or a line is
// about one that is gone. A new button: put it under the ability that does the same thing (give the assistant one if
// there is none), or under OWN with the reason, or under NOT_YET. Never under LOOKS when it saves, sends or buys.

const names = (s) => s.trim().split(/\s+/);

/** Only opens, shows, finds, sorts or prints something. By how it is named… */
export const LOOKS_LIKE = /^(open|close|switch|show|render|filter|print|preview|download|export|copy|calculate|recalc|calc|focus)(?=[A-Z])/;
/** …or by name: choosing, typing or scrolling in a form that has its own Save. */
export const LOOKS = names(`
  acceptIntelDisclosure addInvoiceItem addProfitTier addRecurringRateChange applyAll applyBatchExpenseBulk applyBulkCategoryToEmailDrafts batchExpenseDragOver batchExpenseDragLeave
  applyCalculatedProdCost applyDiscountPreset applyInvoiceDueTerm attemptCloseModal batchExpenseAddBlankRow batchExpenseDrop
  batchExpenseFilesChosen bulkApplyQty clearAddStoreForm clearConSearch clearHistSearch clearIntelThread clearNotificationHistory
  clearShippoDestSelection lc.gmail tcPendingRemindIn removeLetterheadLogo cloudcosts.month cloudcosts.toggle deselectDuplicateBatchExpenses deselectDuplicateEmailDrafts dismissPwaUpdate
  editInvoiceFromView editCampaignDraft editArtistPayout expFileChosen expFileDragOver expFileDragLeave expFileDrop expFileClear
  checklist.do checklist.qty checklist.editBook
  bookForm.close nav.booknet booknet.addPerson booknet.cancel booknet.edit booknet.reload booknet.removePerson
  fair.step fair.search fair.print fair.cancel fair.done fair.details fair.addTo fair.editList fair.tidy fair.count fair.countLess fair.countMore fair.countRest fair.why
  findReceiptsInEmail setStripeKeptYear fairOpenCharge fairOpenSummary fairOpenToday fairShareSummary fairShowQR fairSetName fairSetCurrency
  formatLetterhead keepLetterheadSelection pasteLetterheadPlainText handleSelectExistingStore histSearchInput insertTemplateTag invoice.togglePayBox
  invoice.webpage invoice.editBusinessDetails nav.book nav.more nav.tab phint pickBook posMobileView posPickPayment posPriceQuick posPricePreview
  posResetPrice savePosPrice moneyCard.setUpPayLink posSearchFilter posSetCurrency posSyncPaymentSeg posRemoveItem posUpdateQty posCheckout pos.scan ql.close ql.listen ql.read
  ql.field ql.include ql.fullForm ql.askInstead ql.again quickLog.open receiptsSubNavKeydown reconOnFilter refreshCurrencyPreview
  retakeReceiptPhoto captureReceiptPhoto snapReceipt snapReceiptChosen useReceiptPhoto search.close search.open selectBookAccentPreset selectProfileTab settings.open settings.go
  setActivityFilter setConSection setConStatusFilter setCustomerBookFilter setCustomerChannelFilter setCustomerOrdersFilter
  setCustomerSpendFilter setHelpAudience setInventoryAdjustmentMode setInvoiceBillToMode setManualMode setProdCostCalcFilter
  setShippoDestCategoryFilter setStockTransferDirection ship.getAllRates ship.openArchive stepBookModal stepCount stepStockTransfer
  stopIntelTurn sendIntelMessage intelComposerKey tcExpFileChosen tcExpFileDragOver tcExpFileDragLeave tcOpenTripDropdown tcExpFileClear tcExpFileDrop tcFilterTripDropdown tcGalleryFilterChange
  tcGallerySearchInput tcJumpToFixPreflightIssues tcLedgerSearchInput tcLedgerTypeFilter tcLightboxNav tcLightboxReset tcLightboxRotate
  tcLightboxZoom tcNewTripValidate tcPendingValidate tcSetTripsView tcSetVaultView tcSubNavKeydown tcToggleTripDropdown tcYearChange
  toggleAllBatchExpenses toggleAllConGroups toggleAllFilteredProdCost toggleAllHelp toggleAnalyticsHeight
  toggleBookDropdown toggleConGrouping toggleConLedgerFilter toggleCurrentBookView toggleCustFold toggleExpenseReceiptFilter toggleHeaderMenu
  toggleIntegrationSection toggleIntelPrivacyDetails toggleShippoDestDropdown toggleSideAccount toggleSidebarAlerts toggleTheme
  triggerPwaUpdate updateBookModalFinancials updateCampaignPreview updateConsignPaymentPreview updateConsignSalePreview
  updateGratuityExpenseHint updateGratuitySourceHint updateRecurringPreview updateSendPreview updateShippoBaseSpecsFromInputs
  updateShippoCustomsTotalHint updateSingleBookPaymentQR verifyUrl todo.only clearCustomerFilter clearCustomerFilters
  fillArtistPayoutFull toggleArtistPayoutForm intel.apply intel.dismiss intel.preview intel.provider intel.scrollTo
  intel.select intel.starter intel.toggle addInvoiceBookLine removeInvoiceItem updateInvoiceItem viewInvoice viewLocalReceipt lc.edit
  lc.filter lc.fold lc.more lc.open lc.quietopen lc.amount lc.category lc.currency lc.date lc.price lc.ask organizerReadUnclear
  chooseOrganizerSource toggleOrganizerSkip exp.all exp.more pending.all applyDirectGmailPresetQuery applyGmailPresetQuery
  toggleAllDirectGmailSelections toggleAllEmailDrafts toggleAllGmailSelections toggleDirectEmailPreview toggleDirectGmailSelection
  toggleEmailPreview toggleEmailRowSelection toggleExpenseReimburseSelect _setEmailAttIncluded removeBatchExpenseRow selectSimSheetTab
  clearSimulatedSheet changeShipAnalysisPage clearAllShipAnalysisFilters onShipAnalysisSearch setShipAnalysisMarginFilter ship.copyTracking
  ship.dismissPostPurchase ship.jumpStep ship.openChitChatsLabel ship.pickSuggestion selectShippoDestCustomItem
  toggleAllShipAnalysisOrders toggleBatchRow toggleShipAnalysisCarrierFilter toggleShipAnalysisRegionFilter toggleShipAnalysisWeightFilter
  updateManualShippingRates updateShipAnalysisBatchActionUI updateShippingSimulation reprintArchivedCanadaPostLabel setTcGalleryPage
  setTcLedgerPage tc.cat.more tc.rec.preview tc.rec.toggleLogHistory tc.rec.toggleMore tcClearCashFlowBucket tcClearLedgerFilters
  tcClearSelectedTrip tcFilterLedgerByReceiptStorage tcSelectCashFlowBucket tcSelectTripOption tcSetCashFlowDetailType tcSetRecurringFilter
  tcShowRecurringCharges tcReviewSubscriptionDoubles phoneBooks.channels phoneBooks.sort settleUp.toggleItems toggleArtistSettlementForm
  bulkCheckChanged bulkQtyChanged clearConLedgerFilter clearConSearchAndFilter clearHistChanFilter goToPayLinkSetup gotoSysBackupPage
  profit.pick reconCancelKey reconClearFilters reconEditKey reconUpdateDefaults reconcileOpenInvoice selectAllChCurrency
  setConLedgerStore setStoresPhoneFilter setThemePreference toggleConGroup toggleConLedgerType toggleConLedgerUnpaid toggleProdCostCalcExpense
  toggleStoreRow needsYou.toggle store.ask box.count box.print next retry yearEnd.show yearEnd.excel yearEnd.change yearEnd.keep yearEnd.page pack.get pack.receipts pack.year pack.done pack.undone phoneTaxDone phonePutAside slip.open slip.excel slip.year slip.edit inc.ask inc.edit inc.cat inc.line inc.excel inc.year gst.ask gst.done gst.edit gst.excel gst.group gst.line gst.more gst.period
  onBookTitleInput onCampaignSegmentChange onConSearchInput onConsignPaymentCurrencyChange onConsignSaleCurrencyChange onCurrencyModeChange
  onCurrencyRateModeChange onCustomAccentInput onDiscountInput onDiscountTypeChange onExpenseCurrencyChange onInvoiceCurrencyChange
  onInvoiceDueDateChange onInvoiceIssueDateChange onInvoiceStoreChange onManualCurrencyChange onRecoverWebsiteOrderBookChange
  onShippoBookPresetChange onShippoDestCountryChange onShippoDimUnitChange onShippoIncotermChange onShippoPreFillDestChange
  onShippoQuantityChange onShippoWeightUnitChange onStockTransferQtyChange onWriteOffBookChange onZonosDeclarationIdInput
  onArtistPayoutCurrencyChange onArtistPayoutNetChange onInvoiceLineKey onPostageRecipientInput onShipAnalysisBookFilterChange
  onShipRecoCustomWeightChange onShipRecoModeChange onShipRecoPercentileChange onShipRecoWeightSelectChange onOcBulkStageChange
  applyBookParcelPreset checkMailingEmailTypo prefillFromPendingSales duplicateInvoiceFromView stripeFeesShowCompare stripeFeesEditKey
  posGenerateSaleQR posGenerateLineQR posPrintReceipt pasteZonosDeclarationId loadLetterheadLogo
  shipNextOrder tcCloseSubscriptionDoublesNote
  tcExpenseRowDrop dismissAppAlert markAppAlertReviewed dismissNotification reviewNotification import.closeNotice fetchOrders
  refreshUmamiStats fetchStripeFeesByYear executeFullTaxSeasonExport runReceiptExport shareArtistSettlement
  tc.rec.secondary tc.rec.ackLog scan scan-day show-all cancel searchDirectGmailEmails searchGmailEmails checkBatchOrders
  handleOcPhotoKeydown insertFormattingTag ocBackToRow ocBulkRemoveFilter ocBulkRemoveSelectAll ocBulkRemoveUpdateCount ocBulkSelectAll
  ocBulkUpdateCount ocClearFilters ocClearSelection ocComposeNudge ocComposeStageEmail ocCopyEmails ocEmailSelected ocFilterByStage
  ocImportGmailSearch ocImportGmailSelectAll ocLoadSenderAliases ocMarkTmplDirty ocPreviewModalEditInWizard ocRefreshLatestEmails
  ocReplyDraft ocSearch ocSelectAllVisible ocSelectArtist ocSetSort ocSetTmplTab ocToggleAddPanel ocToggleColorPalette ocToggleImport
  ocToggleInlineThread ocTogglePhotoPick ocToggleResend ocToggleSection ocToggleSelect ocUpdateBulkPreview ocUpdateTmplPreview
  addOcPhotoChip removeOcPhotoChip checkOcEmailTypo ocSwitchProject applyOcEmailCorrection ocApplyColor applyMailingEmailCorrection
  applyVerifiedAddressCorrections dismissAddressVerification verifyDestinationAddress
  ocRemember ocPlaceMenu handleOcCsvDragOver handleOcCsvDragLeave ocShowPhotoField ocShowThreadField ocHideInlineThread turnSheetsLogPage
  ship.copyDeclaration ship.closeNext onShipInsightsToggle tcExpenseRowDragOver tcExpenseRowDragLeave tcOpenSubscriptionsFromAlert fairTileNoneLeft
  drillToChannel
`);

/**
 * What the assistant does instead of each. The keys are its own words: a `do` of changeRecords, sortBank, changeSettings
 * or prepareButton, an entry of recordEntries, a job of planJob, or proposeEdits (a detail put right where it stands).
 */
export const BY = {
  sale: names('submitManual fairCharge posConfirmSale ql.log reconcileRecordSale phoneCharge'),
  gift: names('submitGratuity toggleGratuityExpense backfillGratuityExpenses checklist.sent phoneLibrarySent'),
  cost: names('submitExpense submitTaxExpense submitBatchExpenses logExpenseForTrip'),
  sent_to_shop: names('confirmSend confirmBulkSend box.send phoneSendBooks'),
  shop_sold: names('confirmSale approvePendingTransferSale phoneShopSold'),
  shop_returned: names('confirmReturn'),
  new_shop: names('addStore phoneAddShop'),
  new_book: names('saveBookFromModal'),
  new_fair: names('saveNewTrip'),
  proposeEdits: names(`
    saveExpenseEdit saveProfitTiers setTripBudgetPrompt confirmEditStore changeExpenseCategory saveTripAssignment
    requestBulkReimbursement markExpenseReceived settleUp.markExpenseReceived`),
  cancel: names('voidEntry fairVoidSale fairUndoLastSale ql.undo import.undo lc.void phoneUndo phoneUndoSale phoneVoidSale'),
  correct: names('saveEntryEdit'),
  shop_paid: names('confirmConsignPayment markPaid phoneShopPaid'),
  invoice_paid: names('phoneInvoicePaid markInvoicePaidFromView reminderReviewMarkPaid'),
  new_invoice: names('saveInvoice'),
  write_off: names('submitInventoryWriteOff phoneCountDone'),
  to_author: names('submitStockTransfer'),
  author_paid: names('phonePayArtist saveArtistPayout'),
  settle_author: names('recordArtistSettlement'),
  undo_author_payment: names('phoneDropPayout deleteArtistPayout'),
  remove_cost: names('voidExpense removeLedgerEntry'),
  new_subscription: names('saveRecurringEditor'),
  change_subscription: names('tcMoveRecurringDay removeRecurringRateChange'),
  pause_subscription: names('phonePauseCost toggleRecurringPause'),
  stop_subscription: names('phoneDropRepeating removeRecurring'),
  change_fair: names('renameTripPrompt'),
  remove_fair: names('deleteTripRecord'),
  remove_shop: names('removeStore'),
  match_bank: names('recon.confirmReady recon.confirmOne'),
  file_bank: names('phoneBank recon.notSale'),
  bank_back: names('recon.undo'),
  file_receipt: names('phoneReview phoneReviewField phoneReviewLabel phoneReviewOrder savePendingExpense confirmPendingExpense importEmailReceiptDrafts'),
  drop_receipt: names('phoneDropComing deletePendingExpense dismissEmailReceiptDraft'),
  add_rule: names('rules.add rules.recat'),
  remove_rule: names('rules.remove'),
  change_setting: names('saveInvoiceSettings saveLetterhead saveTaxCenterSettings toggleStripeSaleAuto'),
  email_reminder: names('phoneRemind remindInvoiceFromView remindInvoiceFromList'),
  email_invoice: names('phoneSendInvoice emailInvoice sendInvoiceFromView'),
  send_newsletter: names('sendCampaignLaunch emailMailingList emailCustomerSegment'),
  ask_author_payment: names('emailArtistForPayment requestArtistPayout moneyCard.requestPayout'),
  buy_labels: names('buyBatchLabels buyShippoLabel'),
  label_refund: names('phoneVoidLabel requestLabelRefund voidCanadaPostLabelAction'),
  refund_arrived: names('markLabelRefundArrived'),
  canada_post_manifest: names('ship.transmitManifest'),
  delete_invoice: names('phoneDropInvoice deleteInvoice'),
  delete_newsletter: names('deleteCampaign'),
  delete_book: names('deleteBook'),
  approve_author_entry: names('approveSubmission'),
  reject_author_entry: names('rejectSubmission'),
  undo_settlement: names('undoRecordedArtistSettlement'),
  // Open Call (src/agent/steps/open-call.js)
  new_call: names('ocCreateProject'),
  rename_call: names('ocRenameProject'),
  delete_call: names('ocDeleteProject'),
  add_people: names('ocAdd ocRunImport'),
  bring_in_from_email: names('ocImportGmailConfirm'),
  change_person: names('phoneCallPhoto saveOcContributor ocPhotoFieldKey ocRemovePhotoFromContributor'),
  mark_stage: names('phoneCallStep ocToggle'),
  remove_people: names('ocDelete ocRemoveSelected executeOcBulkRemove'),
  clear_bounce: names('ocClearUndeliverable'),
  look_for_replies: names('ocScanReplies ocScanRepliesSingle'),
  approve_answers: names('phoneCallAnswer ocApproveProposal ocApproveAllProposals'),
  dismiss_answers: names('ocDismissProposal'),
  leave_out_emails: names('ocOutboxRemove'),
  send_ready_emails: names('ocOutboxSendAll'),
  email_people: names('ocPreviewModalSend sendOcBulkEmails'),
  write_to_person: names('ocSendQuickReply'),
  change_email_words: names('ocSaveTemplates'),
  look_by_itself: names('ocSetServerSchedule'),
  // Readers and the mailing list (src/agent/steps/readers.js)
  add_readers: names('phoneAllReaders phoneReader addManualSubscriber addBuyerToMailingList addAllBuyersToMailingList'),
  take_off_list: names('removeFromMailingList'),
  unsubscribe_reader: names('phoneNoMail toggleCustomerSuppress'),
  new_buyers_join: names('toggleMailingAutoAdd'),
  save_newsletter: names('saveCampaignDraft'),
  find_buyers: names('customerPullStripe customerPullDeeper'),
  // Shipping (src/agent/steps/shipping.js)
  mark_shipped: names('phoneParcelSent toggleShipped undoMarkOrderSent'),
  take_off_ready_list: names('phoneParcelOff phoneParcelBack'),
  local_pickup: names('markShippingOrderLocalPickup unmarkShippingOrderLocalPickup'),
  leave_out_of_figures: names('dismissShippingAnalysisOrder batchDismissShippingAnalysisOrders'),
  postage_cost: names('onInlinePostageChange unlinkManualPostage'),
  customer_paid_shipping: names('onInlineShippingPaidChange unlinkManualShippingPaid'),
  check_addresses: names('verifyLedgerOrderAddress batchVerifyLedgerAddresses'),
  correct_address: names('applyLedgerAddressCorrections'),
  shipping_prices: names('applySmartShippingRates'),
  parcel_size: names('confirmSaveBookPreset'),
  prices_by_themselves: names('onShippoAutoQuoteToggle'),
  link_postage: names('phonePostageLink confirmSuggestedShippoLink doManualShippoLink linkPostageExpense'),
  match_postage: names('autoMatchPostageReceipts'),
  unlink_postage: names('unlinkShippoExpense'),
  set_postage_aside: names('phonePostageOff dismissPostageExpense'),
  postage_tracking: names('promptLedgerTracking'),
  read_postage_receipts: names('scanPostageReceipt scanAllPostageReceipts'),
  check_tracking: names('verifyShippedTrackingPinsHandler'),
  fetch_postage: names('findShippoReceipts importChitChatsShippingHandler importShippoShippingFromApi'),
  add_missing_order: names('saveRecoverWebsiteOrder'),
  canada_post_prices: names('buyCanadaPostLabelHandler'),
  // Being paid (src/agent/steps/money.js)
  book_pay_link: names('generateBookStripeLink'),
  amount_pay_link: names('generateSingleBookStripeQR'),
  invoice_pay_link: names('regenerateStripeLinkFromView'),
  author_pays_link: names('mintArtistTransferPayLink'),
  ask_author_for_link: names('askAuthorForPayLink moneyCard.askPayLink'),
  author_link: names('phoneArtistLink saveArtistPaymentLink'),
  promised_to_pay: names('phoneHoldInvoice reminderReviewHoldOff snoozeInvoiceFromView'),
  author_sent_it_all: names('markArtistTransferReceived'),
  author_kept_share: names('phoneHeld settleArtistTransferKeepShare'),
  author_kept_all: names('settleArtistTransferKeepAll'),
  author_sent_it_after_all: names('convertKeptAllToReceived'),
  table_book: names('savePosBook generatePosBookStripeLink'),
  remove_table_book: names('removePosBook removeCurrentPosBook'),
  pack_fair: names('fair.copy fair.currency fair.dates fair.extra fair.extraGone fair.fill fair.float fair.less fair.more fair.name fair.price fair.qty fair.trip phoneFairPack'),
  fair_checklist: names('fair.tick fair.checkGone phoneFairTick'),
  fair_sheets: names('fair.sheet fair.setting'),
  till_rates: names('posConfigureRates'),
  // Taxes and tidying (src/agent/steps/tidy.js)
  put_check_off: names('lc.snooze snoozeDeductionGap'),
  leave_check: names('phoneCheck lc.dismiss dismissDeductionGap'),
  never_check_shop: names('lc.quiet'),
  check_shop_again: names('lc.unquiet'),
  show_all_checks: names('lc.restore restoreDeductionGaps'),
  move_shop_costs: names('lc.mixedcat'),
  remove_double: names('lc.remove'),
  find_rates: names('lc.rates'),
  undo_last_check: names('lc.undo'),
  remind_cost_later: names('phoneCostLater snoozePendingExpense'),
  keep_charge_day: names('tcKeepRecurringDay'),
  take_subscription_idea: names('tc.rec.apply'),
  leave_subscription_idea: names('tc.rec.dismiss'),
  undo_subscription_change: names('tc.rec.undoLog'),
  forget_subscription_links: names('tc.rec.clearSignals'),
  file_stripe_fees: names('insertStripeFeesIntoLedger'),
  show_put_away: names('resetDismissedReceiptNotices restoreDismissedTodoSignals'),
  // Copies and this device (src/agent/steps/app.js)
  booknet_file: names('booknet.download'),
  booknet_details: names('booknet.save'),
  booknet_settle: names('phoneBookNetUse booknet.keep'),
  save_copy: names('createSystemBackup createSystemBackupNow'),
  restore_everything: names('restoreSystemBackup'),
  restore_book: names('restoreBookFromBackup applyBookRestore'),
  empty_book: names('resetBookData'),
  book_from_sheet: names('restoreBookDataFromSheets'),
  keep_my_version: names('keepSyncConflict'),
  use_other_version: names('restoreSyncConflict'),
  restate_currency: names('restateBookCurrency'),
  device_news: names('notify.switch toggleStripePaidNotify'),
  receipts_to_folder: names('reclaimCloudReceiptsNow'),
};

/** Not the assistant's, and why. Keys, passwords, signing in and connected accounts are always the owner's own (23 December 2026). */
export const OWN = {
  'Keys and passwords': names('clearStoredStripeKey editShippoApiKey savePaymentConfig updateGlobalPaymentMethod toggleBookUseGlobal ocSaveResendConfig saveAnalyticsUrl'),
  'Signing in and connecting accounts': names('logout tryGoogleLogin connect connectSheets disconnectSheets disconnectAnalytics authorizeReceiptFolder chooseBackupFolder setupReceiptFolder ocSaveSenderConfig'),
  'Which AI answers': names('tc.claudeCheck tc.claudeOn tc.vertexRefresh tc.vertexSelect tc.vertexTest tc.vertexToggle'),
  'Which steps of a new book\'s checklist are for it': names('checklist.show checklist.hide checklist.skip checklist.back phoneStepSkip phoneStepBack'),
  'Answering what waits on the Money page, one press at a time, and switching its jobs on (the assistant files bank lines, receipts and payments with its own cards)': names('moneyPress'),
  'Putting a shop\'s box off': names('box.not'),
  'Counting what is really on the shelf': names('yearEnd.count yearEnd.cost yearEnd.save fair.settle'),
  'What the tax return says': names('gst.dates gst.fill gst.how gst.none gst.own gst.since gst.undo gst.use inc.map inc.own inc.type slip.home slip.who slip.back'),
  'Only tries a connection': names(`
    testCanadaPostConnectionHandler testChitChatsConnectionHandler testGeminiKeyFromSettings test-reader
    testOpenRouterConnectionFromSettings testSheets testZonosConnectionHandler tc.testShippoConnection notify.test sendTestNotification
    sendTestEmailCampaign sendTestReminderEmail sendOcBulkTestEmail checkCanadaPostAccountAndPinHandler diagnoseCanadaPostHandler
    checkLiveShippingReadinessHandler onForceMockChange resetTestProfile leaveTestProfile
    recheckIntegration`),
  'An order the email scan found, put in the books on Website orders or Payments': names(`
    reconcileApplyOrder
    applyOne cancelOrder reapplyOne restoreOrder unapplyOne phoneEmailOrder phoneHideOrder`),
  'Only on the notice, to take back what the app just did by itself': names('undoLastReversalFromAlert'),
  'Only in a window that is open, to try one failed email again': names('retryCampaignEmail'),
  'Happens by itself; the button only hurries it': names(`
    forceSync pushAllToSheets reconcileSync retrySyncNow backfillAndResync backfillShipping cacheAllReceiptsNow retry-failed clear-failures
    retryFailedEmailExtractions rescanBatchExpenseRow cancelEmailReceiptExtraction cancelCampaignSending cancelOcBulkSend tc.rec.checkNow
    handleEmailImportPrimaryAction retryFetchCanadaPostLabelArtifact`),
  'A photo or a file from this device, read by the app itself': names(`
    addReceiptsFromModal addReceiptsToExpense attachReceiptToExpenseRow relinkEditExpenseReceipt runReceiptOrganizer scanAllBatchExpenses
    scanProjectReceiptWithAI scanReceiptWithAI applyBatchScanFix batchScanAndRelinkReceipts import removeEditExpenseReceipt
    removeReceiptFromExpense handleOcCsvDrop handleOcCsvUpload triggerOcCsvUpload
    handleBackupImportFile handleBookRestoreImportFile handleImportFile confirmImport confirmRestoreBookDataFromSheets import.dateOrder`),
};

/** Not something to ask the assistant for yet, by screen. Shorten these: take a name out as soon as it can. */
export const NOT_YET = {};
