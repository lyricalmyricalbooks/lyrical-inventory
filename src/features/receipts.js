/**
 * Receipts: the on-demand front door, and the receipt finder.
 *
 * Every other receipt screen is a file of its own; this one passes their functions on, so a button or another
 * screen only ever asks for receipts.js. It loads when it is first needed: start-up code goes through
 * receipts-door.js. Nothing in any of these files runs while it loads, which is what lets them use each other.
 */
import { getReconStripeKey } from '../core/stripe-memory.js';
import { checkSubscriptionsLive } from '../lib/subscription-watch.js';
import { BOOKS, states } from '../core/store.js';
import { TAX_CATEGORIES, recordBusinessExpense } from './tax-entries.js';
import { findExpenseRule } from '../lib/expense-rules.js';
import { anyAiReady } from '../lib/claude-chat.js';
import { getBookCurrencyCode, normalizeCurrencyCode, roundCents } from '../lib/money.js';
import { vendorFilingHabit } from '../lib/receipt-scan-checks.js';
import { confirmDialog } from '../lib/modal.js';
import { bankSubscriptionMatch } from '../lib/bank-recurring.js';
import { shopWords } from '../lib/bank-match.js';
import { renderTaxCenter, taxCentre } from './taxcentre-door.js';
import { _setExpenseAmount, addSubscriptionFromBank, postSubscriptionChargeEarly, refreshRecurringCharges } from './tax-records.js';
import { receiptRefsOf, writeReceiptRefs } from '../lib/receipt-storage.js';
import { isShippoInvoiceReceipt, matchShippoReceiptDraftToExpenses } from '../lib/carriers/shippo-invoices.js';
import { addFoundReceipt, dropFoundReceipt, foundReceiptEmail, foundReceiptsFor, startReceiptFinder } from './receipt-finder.js';
import { bookCostsForBank } from '../lib/bank-ledger.js';
import { datedCadRate } from '../lib/sale-fx.js';
import { EXPENSE_CATEGORIES } from './book-expenses.js';
import {
  _attachShippoEmailToMatchedExpenses, _fileReceiptDrafts, loadGmailInboxDrafts, renderEmailReceiptDrafts, switchEmailImportTab,
} from './email-receipts.js';
import { inferReceiptCategory, _callAiForReceipts } from './receipt-ai.js';
import { saveReceiptToLocalFile } from './receipt-files.js';
import { ensureReceiptFolderPermission } from './receipt-folder.js';
import {
  _keepReceiptWithSubscription, _shippoMatchForReview, _subscriptionMatch, syncShippoForReview, updateEmailInboxBadge,
  _updateReviewTabBadge,
} from './receipt-review.js';
import { _receiptHabitIndex } from './receipt-scan.js';
import { today } from '../lib/calendar-day.js';
import { _fxRateCache, resolveExpenseRate } from '../core/exchange-rates.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { switchTab } from '../core/navigation.js';
import { $ } from '../lib/dom.js';
import { isAuthor } from '../core/session.js';
import { changeBook } from '../actions/change-book.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { showToast } from '../lib/toast.js';
import { _emailBodyToReceiptFile } from './email-parts.js';
import { offerScreens } from '../core/screens.js';
import { _updateEmailExtractButtonLabel, renderDirectGmailChips, toggleEmailRowSelection } from './gmail-receipts.js';
import { reclaimCloudReceipts } from './receipt-reclaim.js';
import { dismissEmailReceiptDraft } from './receipt-sweep.js';
import { cloud } from '../data/cloud.js';

// Asked for by their buttons and by other screens through this file, which loads on demand.
export {
  _inboxItemToDraft, _saveDraftReceiptFiles, applyBulkCategoryToEmailDrafts, backfillMissingGmailReceipts,
  closeEmailReceiptImportModal, deselectDuplicateEmailDrafts, importEmailReceiptDrafts, loadGmailInboxDrafts,
  localizeInboxReceiptFiles, openBankCheck, openBankCheckAt, openEmailReceiptImportModal, receiptInboxCounts,
  renderEmailReceiptDrafts, startEmailInboxWatcher, switchEmailImportTab, toggleAllEmailDrafts,
} from './email-receipts.js';
export {
  attachReceiptToExpenseRow, authorizeReceiptFolder, batchScanAndRelinkReceipts, ensureReceiptFolderPermission,
  loadReceiptFolderHandle, openReceiptHandleDb, saveReceiptFolderHandle, setupReceiptFolder,
} from './receipt-folder.js';
export {
  _setReceiptCamStatus, _stopReceiptCamStream, captureReceiptPhoto, closeReceiptCameraModal, getPendingWebcamReceipt,
  openReceiptCameraModal, retakeReceiptPhoto, setPendingWebcamReceipt, useReceiptPhoto,
} from './receipt-camera.js';
export {
  _localReceiptCell, backfillReceiptCache, cacheAllReceiptsNow, cacheReceiptFile, checkReceiptFolderHealth,
  closeReceiptFolderAlert, deleteCachedReceipt, evictReceiptCacheToBudget, listCachedReceiptMeta, makeReceiptPreview,
  openBlobInTab, receiptFolderReachable, renderReceiptCacheStatus, renderReceiptFolderAlert, resolveLocalReceiptFile,
  saveReceiptBestEffort, saveReceiptToLocalFile, uploadReceiptToCloud, viewLocalReceipt,
} from './receipt-files.js';
export {
  closeCloudReceiptsModal, cloudReceiptQueue, copyReceiptDiagnostic, formatReceiptDiagnostic, openCloudReceiptsModal,
  receiptWaitingDays, reclaimCloudReceipts, reclaimCloudReceiptsNow, reclaimOneReceipt, renderReceiptProblemPanel,
  summarizeReceiptProblems,
} from './receipt-reclaim.js';
export {
  closeExportReceiptsModal, collectReceiptFiles, exportReceiptsZip, openExportReceiptsModal, readReceiptBytes,
  receiptExportYears, receiptsForExport, runReceiptExport,
} from './receipt-export.js';
export {
  chooseOrganizerSource, closeReceiptOrganizer, listFilesRecursive, openReceiptOrganizer, organizerCandidateExpenses,
  organizerReadUnclear, renderOrganizerTable, runReceiptOrganizer, toggleOrganizerSkip,
} from './receipt-organizer.js';
export {
  addReceiptsFromModal, addReceiptsToExpense, expFileChosen, expFileClear, expFileDragLeave, expFileDragOver,
  expFileDrop, openExpenseReceipts, removeReceiptFromExpense, scanProjectReceiptWithAI, submitExpense,
} from './expense-form.js';
export {
  _setEmailAttIncluded, applyDirectGmailPresetQuery, applyGmailPresetQuery, handleEmailImportPrimaryAction,
  importDirectGmailEmails, renderDirectGmailChips, renderDirectGmailEmailsList, renderEmailPreviewContent,
  renderGmailChips, renderGmailEmailsList, searchDirectGmailEmails, searchGmailEmails, toggleAllDirectGmailSelections,
  toggleAllGmailSelections, toggleDirectEmailPreview, toggleDirectGmailSelection, toggleEmailPreview,
  toggleEmailRowSelection,
} from './gmail-receipts.js';
export {
  RECEIPT_SCAN_SCHEMA, _applyScanCategory, _applyScanCurrency, _buildReceiptScanPrompt, _callGeminiForReceipts,
  _extractReceiptFromFile, _fileToBase64, _prepareReceiptUpload, inferReceiptCategory, loadReceiptFileForScan,
  normalizeReceiptDate, readShippingFieldsFromReceipt, readWithAppAi, warmReceiptScan,
} from './receipt-ai.js';
export {
  _expenseHasReceipt, autoAttachLearnedSubscriptionReceipts, copyOfReceipt, discardReviewedReceipt, editReviewedReceipt,
  fileReviewedReceipts, getWaitingReceiptDrafts, hydrateReviewedReceiptEmail, openBankDesk, openBankHand, returnReviewedReceipt,
  reviewableReceiptDrafts, settleSubscriptionDouble, syncShippoForReview, updateEmailInboxBadge,
} from './receipt-review.js';
export { fileOnTheirOwn, receiptsThatFile, undoFiledReceipt } from './receipt-jobs.js';
export { putReceiptOnCost } from './receipt-onto-cost.js';
export { fileWithUndo, takeReceiptBack, whyReceiptStays } from './receipt-undo.js';
export { _runReceiptScan, clearReceiptScanReview } from './receipt-scan.js';
export {
  applyBatchExpenseBulk, applyBatchScanFix, batchExpenseAddBlankRow, batchExpenseDestinations, batchExpenseDragLeave,
  batchExpenseDragOver, batchExpenseDrop, batchExpenseFilesChosen, closeBatchExpenseModal,
  deselectDuplicateBatchExpenses, openBatchExpenseModal, removeBatchExpenseRow, renderBatchExpenseModal,
  renderBatchExpenseRows, rescanBatchExpenseRow, scanAllBatchExpenses, setBatchExpenseDest, submitBatchExpenses,
  toggleAllBatchExpenses,
} from './receipt-batch.js';
export { cancelEmailReceiptExtraction, extractReceiptsFromEmailText, retryFailedEmailExtractions } from './email-receipt-read.js';
export {
  dismissEmailReceiptDraft, fileReadyReceiptsFromAlert, openReceiptSweepReviewFromAlert, startReceiptEmailSweep,
  sweepReceiptEmails,
} from './receipt-sweep.js';
export { _findDuplicateExpense, _isLikelyDuplicateExpense } from './receipt-duplicates.js';
export { _receiptMimeFor } from '../lib/receipt-naming.js';
export { _emailBodyToReceiptFile, _selectedFileParts, parseEmlOrText, readReceiptFiles } from './email-parts.js';
export { cloudReceiptOwners } from './receipt-files.js';

function receiptFinderDependencies() {
  return {
    user: () => cloud.auth?.currentUser,
    publisher: () => !!window.IS_PUBLISHER && !isAuthor(),
    openTaxes: () => { switchTab('taxcenter'); taxCentre.call('switchTaxCenterSubTab', 'ledger'); },
    // Receipt reading runs through the same Apps Script deployment that syncs
    // the Google Sheet, so there is no second address for the publisher to
    // deploy, paste and keep up to date.
    service: () => sheetsUrl,
    expenses: () => TAX_CENTER.businessExpenses || [],
    // Costs on each book's own Expenses page, so the Bank check can see a
    // printing bill there and not file it a second time (lib/bank-ledger.js).
    bookCosts: () => bookCostsForBank(states, BOOKS),
    hasAppAi: () => anyAiReady(TAX_CENTER.settings),
    readAi: (parts, opts) => _callAiForReceipts(TAX_CENTER.settings?.geminiKey, parts, opts),
    categories: EXPENSE_CATEGORIES, inferCategory: inferReceiptCategory,
    ruleCategory: (vendor, description) => findExpenseRule(TAX_CENTER.expenseRules, { vendor, description }, { allowed: EXPENSE_CATEGORIES })?.category || '',
    habitCategory: vendor => vendorFilingHabit(vendor, _receiptHabitIndex(), { allowed: EXPENSE_CATEGORIES })?.category || '',
    // The same answer for a screen full of charges: the ledger is read once.
    habitReader: () => {
      const index = _receiptHabitIndex();
      return vendor => vendorFilingHabit(vendor, index, { allowed: EXPENSE_CATEGORIES })?.category || '';
    },
    toast: showToast, confirm: confirmDialog,
    prepareFolder: ensureReceiptFolderPermission,
    saveLocal: (file, meta) => saveReceiptToLocalFile(
      file,
      '',
      meta && isShippoInvoiceReceipt({ vendor: meta.vendor, description: meta.desc })
        ? { ...meta, vendor: 'Shippo', cat: 'Shipping & Postage' }
        : meta,
    ),
    formatEmailHtml: (email, draft) => _emailBodyToReceiptFile(email, draft || {}),
    upload: (file, path) => cloud.uploadReceipt(file, path),
    commit: (expense, draft) => cloud.commitFoundReceipt(expense, draft),
    // Join an emailed receipt to the expense it matches: only the email fields
    // the expense doesn't have yet are filled in, nothing it holds is replaced.
    linkEmail: async (expenseId, fields) => {
      const expense = (TAX_CENTER.businessExpenses || []).find(row => row && String(row.id) === String(expenseId));
      if (!expense) return false;
      Object.entries(fields || {}).forEach(([key, value]) => { if (value && !expense[key]) expense[key] = value; });
      const saved = await saveTaxCenter();
      renderTaxCenter();
      return saved !== false;
    },
    // The rate published for the receipt's own date (else today's, else none) —
    // what the manual expense form uses — so a receipt filed weeks after its
    // invoice carries the CAD value it had on that day.
    rate: async (currency, date) => {
      const base = (TAX_CENTER.settings?.baseCurrency || 'CAD').toUpperCase();
      if (currency === base) return 1;
      return (await resolveExpenseRate(currency, date, base)) || null;
    },
    accept: expense => {
      if (!TAX_CENTER.businessExpenses) TAX_CENTER.businessExpenses = [];
      if (!TAX_CENTER.businessExpenses.some(row => row.id === expense.id)) TAX_CENTER.businessExpenses.unshift(expense);
      renderTaxCenter();
    },
    subscription: _finderSubscriptionOutcome,
    shippoInfo: (draft, email) => {
      if (!draft || !isShippoInvoiceReceipt(draft, email)) return null;
      if (draft.shippoMode === 'separate') {
        const base = _shippoMatchForReview({ ...draft, shippoMode: '' }, email);
        return base
          ? { ...base, status: 'separate' }
          : { status: 'separate', expenses: [], candidates: [], selectedRefs: [], canSyncShippo: !!String(TAX_CENTER.settings?.shippoKey || '').trim() };
      }
      return _shippoMatchForReview(draft, email);
    },
    syncShippo: syncShippoForReview,
    // Bank check: a charge answered "Business" goes into the expense ledger
    // through the same function as the expense form, so it shares the dated
    // exchange rate, the offline queue and the Sheet sync. The charge's id is
    // kept on the row, so the bank screen can find it again (another device
    // that filed it first, or Move back taking it out).
    fileBankSplitExpense: async ({
      bankLine,
      splitId,
      desc,
      cat,
      currency,
      amount,
      date,
      paidWith,
      bookId,
      trip,
      receipt,
      receiptStorage,
    }) => {
      const targetBook = String(bookId || '').trim();
      const targetSplit = String(splitId || '').trim();
      if (targetBook && states[targetBook]) {
        const st = states[targetBook];
        st.expenses = st.expenses || [];
        const held = st.expenses.find(row =>
          row && !row.deleted && !row.voided
          && row.bankLine === bankLine
          && String(row.bankSplitId || '') === targetSplit);
        if (held) return held;
        const amt = roundCents(Number(amount) || 0);
        const cur = normalizeCurrencyCode(currency, getBookCurrencyCode(BOOKS[targetBook]));
        /** @type {Record<string, any>} */
        const entry = {
          id: Date.now() + Math.floor(Math.random() * 1000),
          date: date || today(),
          desc: String(desc || 'Bank expense'),
          cat: String(cat || 'Other'),
          amount: amt,
          currency: cur,
          paidWith: paidWith || '',
          bankLine,
          ...(targetSplit ? { bankSplitId: targetSplit } : {}),
          ...(trip ? { trip: String(trip) } : {}),
          ...(receipt ? { receipt, receiptStorage: receiptStorage || 'local' } : {}),
          enteredBy: 'Bank Check',
        };
        if (cur === 'CAD') entry.baseAmount = amt;
        await changeBook(targetBook, 'Expense added from the bank', () => { st.expenses.push(entry); }).saved;
        return entry;
      }
      TAX_CENTER.businessExpenses = TAX_CENTER.businessExpenses || [];
      const list = TAX_CENTER.businessExpenses;
      const held = list.find(row =>
        row && !row.deleted && !row.voided
        && row.bankLine === bankLine
        && String(row.bankSplitId || '') === targetSplit);
      if (held) return held;
      const { entry } = await recordBusinessExpense(
        { desc, cat, currency, amount, date, trip, receipt, receiptStorage },
        { save: false },
      );
      entry.bankLine = bankLine;
      if (paidWith) entry.paidWith = paidWith;
      if (targetSplit) entry.bankSplitId = targetSplit;
      if (trip) entry.trip = String(trip);
      return entry;
    },
    removeBankSplitExpenses: async (bankLine) => {
      const biz = TAX_CENTER.businessExpenses || [];
      for (let i = biz.length - 1; i >= 0; i--) {
        if (biz[i]?.bankLine === bankLine) {
          biz.splice(i, 1);
        }
      }
      for (const [bid, st] of Object.entries(states || {})) {
        if (!st?.expenses?.some(e => e?.bankLine === bankLine)) continue;
        await changeBook(bid, 'Bank expense taken out', () => { st.expenses = st.expenses.filter(e => e?.bankLine !== bankLine); }).saved;
      }
    },
    fileBankIncome: ({ bankLine, date, amount, desc, cat, account }) => {
      TAX_CENTER.businessIncome = TAX_CENTER.businessIncome || [];
      const held = TAX_CENTER.businessIncome.find(row => row && !row.voided && row.bankLine === bankLine);
      if (held) return held;
      /** @type {Record<string, any>} */
      const entry = {
        id: Date.now() + Math.floor(Math.random() * 1000),
        date: String(date || today()).slice(0, 10),
        amount: roundCents(Math.abs(Number(amount) || 0)),
        desc: String(desc || 'Other Business Income'),
        cat: String(cat || 'Other Business Income'),
        account: String(account || 'Bank account'),
        currency: String(TAX_CENTER.settings?.baseCurrency || 'CAD').toUpperCase(),
        bankLine,
        source: 'bank',
      };
      TAX_CENTER.businessIncome.push(entry);
      return entry;
    },
    removeBankIncome: (bankLine, id) => {
      const list = TAX_CENTER.businessIncome || [];
      for (let i = list.length - 1; i >= 0; i--) {
        const row = list[i];
        if (!row) continue;
        if ((bankLine && row.bankLine === bankLine) || (id && String(row.id) === String(id))) {
          list.splice(i, 1);
        }
      }
    },
    stripeKey: () => Promise.resolve(getReconStripeKey()),
    payShopSales: (ids, line) => import('./bank-shop-paid.js').then(m => m.payShopSales(ids, line)),
    oweShopSales: rows => import('./bank-shop-paid.js').then(m => m.oweShopSales(rows)),
    bankEnterpriseData: () => ({
      books: BOOKS,
      states,
      baseCurrency: String(TAX_CENTER.settings?.baseCurrency || 'CAD').toUpperCase(),
      businessIncome: TAX_CENTER.businessIncome || [],
      taxCategories: TAX_CATEGORIES,
    }),
    attachBankReceiptFile: async (where, file) => {
      const held = file && bankCostRow(where);
      if (!held) return null;
      const ref = await saveReceiptToLocalFile(file, 'bank-receipts', {
        date: held.row.date || today(),
        vendor: held.row.desc || 'Bank receipt',
      });
      if (!ref) return null;
      const existing = receiptRefsOf(held.row);
      if (existing.includes(ref)) return ref;
      return (await saveCostReceipts(held, [...existing, ref], { receiptStorage: 'local' })) ? ref : null;
    },
    fileBankExpense: async ({ bankLine, desc, cat, currency, amount, date, paidWith }) => {
      const list = TAX_CENTER.businessExpenses || [];
      const held = list.find(row => row && row.bankLine === bankLine);
      if (held) return held;
      const { entry } = await recordBusinessExpense({ desc, cat, currency, amount, date }, { save: false });
      // Ids are the time in milliseconds: several charges filed in one go
      // would otherwise share one.
      while (TAX_CENTER.businessExpenses.some(row => row !== entry && row && row.id === entry.id)) entry.id += 1;
      entry.bankLine = bankLine;
      // The Reference column shows this as typed, so only plain characters go in.
      const via = String(paidWith || '').replace(/[^\w •.'-]/g, '').trim().slice(0, 60);
      if (via) entry.ref = `Bank: ${via}`;
      return entry;
    },
    removeBankExpense: (bankLine, id) => {
      const list = TAX_CENTER.businessExpenses || [];
      const at = list.findIndex(row => row && row.bankLine === bankLine && String(row.id) === String(id));
      if (at === -1) return false;
      list.splice(at, 1);
      return true;
    },
    // A bank charge that pays a subscription goes with that subscription's
    // charge for the period, as its proof, instead of being filed beside it
    // (lib/bank-recurring.js). The bank's amount replaces the subscription's
    // when it is close (tax, a roaming charge); one far off leaves it alone.
    subscriptions: () => TAX_CENTER.recurring || [],
    keepBankWithSubscription: async ({ line, subId }) => {
      const sub = (TAX_CENTER.recurring || []).find(s => s && String(s.id) === String(subId));
      if (!sub || !line) return null;
      const list = TAX_CENTER.businessExpenses || (TAX_CENTER.businessExpenses = []);
      const held = list.find(row => row && row.recurringId === sub.id && row.bankLine === line.id);
      if (held) return held;
      const match = bankSubscriptionMatch(line, [sub], list);
      if (!match) return null;
      let row = match.line;
      if (!match.posted) {
        row = postSubscriptionChargeEarly(sub.id, match.period, { amount: match.close ? line.amount : match.amount });
        if (!row) return null;
      } else if (match.close && Math.abs(Number(row.amount) - line.amount) >= 0.005) {
        row.bankAmountBefore = Number(row.amount);
        _setExpenseAmount(row, roundCents(line.amount));
      }
      row.bankLine = line.id;
      row.bankDate = line.date;
      row.bankAmount = line.amount;
      // Its next charges link themselves once the shop is known.
      if (!sub.bankMatch && match.close) sub.bankMatch = shopWords(line.description);
      return row;
    },
    releaseBankFromSubscription: (bankLine, id) => {
      const row = (TAX_CENTER.businessExpenses || []).find(r => r && r.recurringId && r.bankLine === bankLine && String(r.id) === String(id));
      if (!row) return false;
      if (row.bankAmountBefore != null) _setExpenseAmount(row, Number(row.bankAmountBefore));
      delete row.bankLine; delete row.bankDate; delete row.bankAmount; delete row.bankAmountBefore;
      return true;
    },
    addSubscriptionFromBank: async record => {
      const sub = addSubscriptionFromBank(record);
      if (!sub) return null;
      if ((await saveTaxCenter()) === false) throw new Error('Could not save. Retry when connected.');
      renderTaxCenter();
      return sub;
    },
    openSubscription: id => taxCentre.call('openSubscriptionFromElsewhere', id),
    // Not while the Tax Centre is still the device's copy from startup.
    ledgerReady: () => !TAX_CENTER._preview,
    // The latest books from the cloud before the bank files anything: a device
    // left open since this morning would otherwise file a charge another
    // device already filed, and the save merge keeps both rows. Offline the
    // held copy is used (a failed read would hold every Tax Centre save).
    refreshLedger: async () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
      await refreshRecurringCharges();
      return !TAX_CENTER._preview;
    },
    saveLedger: async () => { const saved = await saveTaxCenter(); renderTaxCenter(); return saved !== false; },
    onBankUpdated: () => { void checkSubscriptionsLive({ force: true, syncBanks: false }); },
    // "Find the receipt" on a bank charge: open the Gmail finder (Email receipts) with
    // the shop and the days around the charge filled in, and search. A receipt
    // filed from there replaces the bank's row (bank-check.js).
    findBankReceipt: openGmailFinder,
    // Receipts the finder has already read that look like the ones missing. The
    // bank check offers them; nothing is added until the owner says yes.
    restoreFoundReceipts: () => startReceiptFinder(receiptFinderDependencies()),
    foundReceiptsFor, foundReceiptEmail, addFoundReceipt, dropFoundReceipt,
    keepEmailReceipt: (where, refs, email) => {
      const held = bankCostRow(where);
      if (!held) return false;
      const inCloud = refs.some(r => /^https?:/i.test(r));
      const missing = Object.fromEntries(Object.entries(email).filter(([key]) => !held.row[key]));
      return saveCostReceipts(held, [...new Set([...receiptRefsOf(held.row), ...refs])], { ...missing, ...(inCloud ? { receiptCloudAt: new Date().toISOString() } : { receiptStorage: 'local' }) });
    },
    releaseEmailReceipt: (where, refs, email) => {
      const held = bankCostRow(where);
      if (!held) return false;
      const ours = Object.keys(email).filter(key => held.row[key] === email[key]);
      return saveCostReceipts(held, receiptRefsOf(held.row).filter(r => !refs.includes(r)), Object.fromEntries(ours.map(key => [key, undefined])));
    },
  };
}

/** The cost a bank charge was filed as: on a book's own Expenses page, or in the expense ledger. */
function bankCostRow({ expenseId, bookId, bankLine }) {
  const live = e => e && !e.deleted && !e.voided;
  const find = list => (list || []).find(e => live(e) && expenseId && String(e.id) === String(expenseId))
    || (list || []).find(e => live(e) && bankLine && e.bankLine === bankLine);
  const inBook = book => { const row = find(states[book]?.expenses); return row ? { row, book } : null; };
  if (bookId && states[bookId]) { const held = inBook(bookId); if (held) return held; }
  const row = find(TAX_CENTER.businessExpenses);
  if (row) return { row, book: '' };
  for (const book of Object.keys(states || {})) { const held = inBook(book); if (held) return held; }
  return null;
}

/** Sets a cost's receipt files (and `fields`) and saves; put back as it was when the save fails. */
async function saveCostReceipts({ row, book }, refs, fields = {}) {
  const before = { ...row };
  const write = () => {
    writeReceiptRefs(row, refs);
    for (const [key, value] of Object.entries(fields)) { if (value === undefined) delete row[key]; else row[key] = value; }
  };
  if (!book) write();
  /** @type {any} */
  const saved = await (book ? changeBook(book, 'Receipts changed on a cost', write).saved : saveTaxCenter());
  if (saved !== false) { if (!book) renderTaxCenter(); return true; }
  for (const key of Object.keys(row)) if (!(key in before)) delete row[key];
  Object.assign(row, before);
  return false;
}

/**
 * Open the Gmail finder (Receipts › Email receipts) with a search filled
 * in and run it: the shop's name and the days around the cost. Used by "Find
 * the receipt" on bank charges and on Checks cards. False when it couldn't open.
 */
async function openGmailFinder(/** @type {{ query?: any, from?: any, to?: any }} */ { query, from, to } = {}) {
  if (typeof window.switchReceiptsSubTab === 'function') window.switchReceiptsSubTab('email-import');
  switchEmailImportTab('gmail');
  const panel = $('email-panel-gmail');
  let input = null;
  for (let tries = 0; tries < 30 && !(input = panel?.querySelector('#finder-query')); tries++) await new Promise(resolve => setTimeout(resolve, 100));
  if (!input) return false;
  const set = (el, value) => { if (el) { el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); } };
  set(input, query || '');
  set(panel.querySelector('#finder-from'), from || '');
  set(panel.querySelector('#finder-to'), to || '');
  const more = panel.querySelector('[data-more-filters]');
  if (more) more.open = true;
  const scan = panel.querySelector('[data-action="scan"]');
  if (!scan || scan.disabled) return false;
  scan.click();
  return true;
}

/**
 * What the Gmail finder does with a found receipt that belongs to a
 * subscription charge or a Shippo label expense, instead of filing it as a new
 * expense.
 */
async function _finderSubscriptionOutcome(draft, email) {
  if (isShippoInvoiceReceipt(draft, email)) {
    if (draft?.shippoMode === 'separate') return null;
    const baseCur = String(TAX_CENTER.settings?.baseCurrency || 'CAD').toUpperCase();
    const draftCur = String(draft?.currency || baseCur).toUpperCase();
    let fxRate = 0;
    if (draftCur === baseCur) fxRate = 1;
    else if (baseCur === 'CAD' && draftCur && typeof datedCadRate === 'function') {
      const fx = datedCadRate(draftCur, draft?.date || today(), _fxRateCache);
      if (fx && !fx.missing && fx.rate > 0) fxRate = fx.rate;
    }
    const match = matchShippoReceiptDraftToExpenses(TAX_CENTER.businessExpenses || [], draft, email, { fxRate });
    if (match.kind === 'already-attached') return { kind: 'skip' };
    if (match.kind === 'hold') {
      return {
        kind: 'hold',
        message: match.reason === 'ambiguous'
          ? 'This Shippo receipt could match more than one shipping label from around that day. Pick the label(s) on this card, or choose “File as a separate Shippo charge”.'
          : match.reason === 'amount-mismatch'
            ? 'This Shippo receipt amount does not match the label from around that day. Pick the label(s) on this card if it belongs to one, or choose “File as a separate Shippo charge”.'
            : 'No matching Shippo shipping label was found in your books yet. Sync Shippo labels, pick a label on this card, or choose “File as a separate Shippo charge”.',
      };
    }
    return {
      kind: 'attach',
      attach: async files => {
        await _attachShippoEmailToMatchedExpenses(match.expenses, files, match);
        if ((await saveTaxCenter()) === false) throw new Error('Could not save. Retry when connected.');
        renderTaxCenter();
      },
    };
  }
  const receipt = {
    vendor: draft.vendor, description: draft.description, date: draft.date,
    amount: draft.amount, currency: draft.currency, emailFrom: email?.from || '',
  };
  if (!_subscriptionMatch(receipt)) return null;
  // Matched against a fresh copy of the books, so a charge another device has
  // already posted is found rather than posted again.
  await refreshRecurringCharges();
  const result = _subscriptionMatch(receipt);
  const m = result?.match;
  if (!m || m.paused) return null;
  const name = m.sub.desc || 'a subscription';
  if (m.covered) return { kind: 'skip' };
  if (result.ambiguous || !m.amountMatches) {
    return {
      kind: 'hold',
      message: result.ambiguous
        ? 'This may be the charge of more than one of your subscriptions. Remove it here and add it by hand, choosing which one.'
        : `This looks like part of your ${name} subscription, but the amount differs from its charge. Remove it here if it is that charge’s receipt, or add it by hand if it is a separate purchase.`,
    };
  }
  return {
    kind: 'attach',
    attach: async files => {
      const item = { ...receipt, msgId: draft.messageId, ref: draft.reference || '', receiptImportId: draft.id };
      const kept = _keepReceiptWithSubscription(item, m, {
        currency: String(draft.currency || '').toUpperCase(),
        amount: Number(draft.amount) || 0,
        receiptFiles: (files || []).filter(Boolean),
        choice: 'keep',
      });
      if (!kept) throw new Error(`The ${name} charge changed while this was saving. Try again.`);
      if ((await saveTaxCenter()) === false) throw new Error('Could not save. Retry when connected.');
      renderTaxCenter();
    },
  };
}

export { openGmailFinder, receiptFinderDependencies };

// What other files may ask of these screens once they are loaded (see core/screens.js).
offerScreens({
  _fileReceiptDrafts, loadGmailInboxDrafts, renderEmailReceiptDrafts, _updateEmailExtractButtonLabel,
  renderDirectGmailChips, toggleEmailRowSelection, reclaimCloudReceipts, _updateReviewTabBadge, updateEmailInboxBadge,
  dismissEmailReceiptDraft, receiptFinderDependencies,
});
