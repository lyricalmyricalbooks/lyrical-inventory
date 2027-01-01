// Customers — what the rest of the app asks of the Customers tab: the de-duplicated buyer list and its filters,
// the opt-out (suppression) list, the curated mailing list, and in-app email
// campaigns (drafts, test sends, the paced send loop and its retry list).
//
// MAILING_LIST and _customerSuppress are exported as live bindings for the
// backup writer (backups.js) to read. An importer cannot reassign them, so the
// backup restore goes through _setMailingList / _setCustomerSuppress instead.
export {
  _custEmailKey, _customerSuppress, _isCustomerSuppressed, _persistCustomerSuppression, _setCustomerSuppress,
  loadCustomerSuppression,
} from './customers-unsubscribed.js';
export {
  _custAddSpend, _custSpendStr, _custTouchDate, _custUpsert, _loadCustomerStripeCache, _saveCustomerStripeCache,
  buildCustomerList,
} from './customers-buyers.js';
export {
  MAILING_LIST, _mailingAutoSync, _mailingMergeBuyers, _mailingUpsert, _mergeMailingLists, _persistMailingList,
  _setMailingList, focusMailingListAdd, loadMailingList, mailingListHas, mailingSubsArray, renderMailingList,
} from './customers-mailing.js';
export {
  _custActiveFilters, _custApplyFilter, _custFilterState, _custMailable, _custSyncBookFilterOptions, _renderCustFilterBar,
  toggleCustFold,
} from './customers-filters.js';
export {
  _custEmptyHtml, clearCustomerFilter, clearCustomerFilters, filterCustomers, renderCustomers, renderCustomersAudience,
  setCustomerBookFilter, setCustomerChannelFilter, setCustomerOrdersFilter, setCustomerSpendFilter, switchCustomersSubTab,
} from './customers-page.js';
export {
  addAllBuyersToMailingList, addBuyerToMailingList, addManualSubscriber, addSubscribers, applyMailingEmailCorrection,
  checkMailingEmailTypo, removeFromMailingList, suggestEmailTypo, toggleCustomerSuppress, toggleMailingAutoAdd,
} from './customers-mailing-clicks.js';
export {
  _openGmailBcc, _uniqueMailable, copyCustomerEmails, copyMailingListEmails, emailCustomerSegment, emailMailingList,
  exportCustomersCSV, exportMailingListCSV,
} from './customers-share.js';
export { customerPullDeeper, customerPullStripe } from './customers-stripe.js';
export {
  _persistCampaigns, campaignsNow, deleteCampaign, keepCampaignDraft, loadCampaigns, renderCampaigns,
} from './customers-newsletters.js';
export {
  closeCampaignWizard, editCampaignDraft, insertTemplateTag, onCampaignSegmentChange, onForceMockChange, openCampaignWizard,
  saveCampaignDraft, updateCampaignModeStatus, updateCampaignPreview,
} from './customers-newsletter-write.js';
export {
  cancelCampaignSending, closeCampaignSending, finishCampaignSend, getSegmentRecipients, retryCampaignEmail,
  sendCampaignLaunch, sendCampaignNow, sendNextCampaignEmail, sendTestEmailCampaign, updateCampaignSendFinishedSummary,
} from './customers-newsletter-send.js';
