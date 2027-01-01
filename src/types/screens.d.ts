/** What one screen may ask of another (src/core/screens.js). Each is the screen's own function, so its parameters are checked here too. */
export interface Screens {
  renderPhoneBooks: typeof import('../features/all-books.js').renderPhoneBooks;
  refreshAppSwitch: typeof import('../features/app-switch.js').refreshAppSwitch;
  renderArtistTransfers: typeof import('../features/author-money.js').renderArtistTransfers;
  renderCatalogList: typeof import('../features/book-catalogue.js').renderCatalogList;
  renderExpenses: typeof import('../features/book-expenses.js').renderExpenses;
  renderPaymentConfig: typeof import('../features/book-payments.js').renderPaymentConfig;
  renderLedger: typeof import('../features/bookshop-ledger.js').renderLedger;
  setConTabCount: typeof import('../features/bookshop-ledger.js').setConTabCount;
  openConsignPayment: typeof import('../features/bookshop-sales.js').openConsignPayment;
  updateReturnPreview: typeof import('../features/bookshop-sales.js').updateReturnPreview;
  renderStores: typeof import('../features/bookshops.js').renderStores;
  renderCustomersStat: typeof import('../features/customers-stat.js').renderCustomersStat;
  renderProfitSharingBreakdown: typeof import('../features/dashboard.js').renderProfitSharingBreakdown;
  updateDash: typeof import('../features/dashboard.js').updateDash;
  renderPendingExpenses: typeof import('../features/expense-card.js').renderPendingExpenses;
  renderHist: typeof import('../features/history-page.js').renderHist;
  openCreateInvoice: typeof import('../features/invoices.js').openCreateInvoice;
  renderInvoices: typeof import('../features/invoices.js').renderInvoices;
  viewInvoice: typeof import('../features/invoices.js').viewInvoice;
  invoicesAwaitingReminder: typeof import('../features/payment-reminders.js').invoicesAwaitingReminder;
  sweepPaymentReminders: typeof import('../features/payment-reminders.js').sweepPaymentReminders;
  reconcileSync: typeof import('../features/payments-list.js').reconcileSync;
  renderReconcile: typeof import('../features/payments-list.js').renderReconcile;
  renderProfitSettings: typeof import('../features/profit-settings.js').renderProfitSettings;
  renderReviewInbox: typeof import('../features/review-inbox.js').renderReviewInbox;
  refreshSettingsHome: typeof import('../features/settings-home.js').refreshSettingsHome;
  checkSheetsVersion: typeof import('../features/sheets-connection.js').checkSheetsVersion;
  sweepStripeInvoicePayments: typeof import('../features/stripe-watch.js').sweepStripeInvoicePayments;
  openSyncClashes: typeof import('../features/sync-review.js').openSyncClashes;
  openEditExpense: typeof import('../features/tax-entries.js').openEditExpense;
  refreshAttentionSurfaces: typeof import('../features/todo-screens.js').refreshAttentionSurfaces;
  noteBookAddedFromWebsite: typeof import('../features/website-link.js').noteBookAddedFromWebsite;
  renderWebsiteLinkCard: typeof import('../features/website-link.js').renderWebsiteLinkCard;
}
