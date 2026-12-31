// Receipts — the receipt side of expenses: the connected local folder, webcam
// capture, the on-device cache and its health checks, cloud reclaim, the ZIP
// export and the organiser that files loose scans against expenses.
//
// The fifth feature lifted out of src/main.js, after Open Call, Shipping, the
// Tax Centre and Big Cartel. Functions moved verbatim; no logic changed.
//
// This is the first of three steps. Receipt CAPTURE (the dropzone, email
// import, the Gmail inbox, the AI scan and batch entry) and the expense ledger
// itself are still in main.js and move here next, at which point the five
// scanner names imported below stop crossing the seam.
//
// Deliberately left behind: system backup / JSON export, which sat in the
// middle of this range but shares nothing with receipts, and
// initializeBackupFolderDisplay, which is backup's startup hook even though it
// kicks off the receipt folder health pass.
//
// Cycles with main.js, taxcentre.js and shipping.js. Safe for the reason
// asserted in tests/features-boundary.test.js: nothing here runs at
// module-evaluation time, so no import is read before it is initialised.
import { registerActions, registeredActions } from '../lib/actions.js';
import { callCloud, hasBackend, isCloudRoute } from '../lib/cloud-api.js';
import { startBankWatch } from '../lib/bank-watch.js';
import { startSubscriptionMonitorWatch, checkSubscriptionsLive } from '../lib/subscription-watch.js';
import { findAutoAttachableSubscriptionReceipts } from '../lib/subscription-monitor.js';
import { startAiKeyWatch } from '../lib/ai-key-check.js';
import {
  $,
  TAX_CENTER,
  _fxRateCache,
  addLog,
  fetchLiveRate,
  isAuthor,
  isPermissionDenied,
  reportClientError,
  resolveExpenseRate,
  saveState,
  sheetsUrl,
  showToast,
  switchTab,
  today,
} from '../main.js';
import { BOOKS, states, activeBook, getState, getBook } from '../core/store.js';
import { updateDash } from './dashboard.js';
import { costIconHtml, renderExpenseTiles } from './bento.js';
import { authorExpensesOwed, moneyTotalText } from '../lib/money-totals.js';
import { TAX_CATEGORIES, TC_CATEGORIES, _editingExpense, resetCategoryAutofill, recordBusinessExpense, showGstFields } from './tax-entries.js';
import { findExpenseRule } from '../lib/expense-rules.js';
import { fetchSheetsCapabilities, notifyPublisherSubmission, syncToSheets } from './sheets-bridge.js';
import { escapeHtml, jsArg } from '../lib/html.js';
import { localDay } from '../lib/calendar-day.js';
import { dropFilesIntoInput, setDropzoneDrag } from '../lib/dropzone.js';
import { runOpenRouterRead, friendlyOpenRouterError } from '../lib/openrouter-chat.js';
import { anyAiReady, runClaudeRead, withClaude } from '../lib/claude-chat.js';
import { vertexOn, runVertexRead, friendlyVertexError } from '../lib/vertex-chat.js';
import {
  _friendlyScanError,
  _warmGeminiModelCache,
  askGemini,
  askGeminiOrBackup,
} from '../lib/gemini-quota.js';
import { geminiUsesThinkingLevel } from '../lib/gemini-models.js';
import { followableUrl } from '../lib/receipt-links.js';
import { MAX_RECEIPT_PICKS, mergeReceiptPicks, receiptLinkLabel, removeReceiptPick } from '../lib/receipt-picks.js';
import { isReceiptAddition, receiptAdditionPayload, receiptLooksLikeImage, receiptRefName, removeExpenseReceipt } from '../lib/expense-receipts.js';
import { isTestProfileActive } from '../lib/test-profile.js';
import {
  mergeReceiptDrafts,
  needsReceiptAmount,
  receiptDraftRef,
  receiptSweepWindowStart,
} from '../lib/receipt-drafts.js';
import { dismissAppAlert, pushAppAlert } from '../lib/app-alert.js';
import { describeReceiptSweep, isReadyToFile } from '../lib/receipt-ready.js';
import { openReviewInbox } from './review-inbox.js';
import { dismissalKey, filterDismissedReceipts, forgetDismissedReceipt, rememberDismissedReceipt } from '../lib/receipt-dismissals.js';
import {
  integrationBackoffMs,
  noteIntegrationFailure,
  noteIntegrationSuccess,
} from '../lib/integration-watch.js';
import {
  browserWatchState,
  dueForCheck,
  effectiveInterval,
  startWatch,
} from '../lib/watch-schedule.js';
import { PICKER_CURRENCIES, fmt, fmtCode, fmtD, getBookCurrencyCode, normalizeCurrencyCode, putCurrencyFirst, roundCents, setSelectCurrency } from '../lib/money.js';
import { allCanonicalExpenses } from '../lib/expense-categories.js';
import {
  checkReceiptMath,
  isCurrencyCode,
  parseScannedAmount,
  scanDateConcern,
  scanMoney,
  scanReadChecks,
  scanUncertainFields,
  vendorFilingHabit,
  vendorHabitIndex,
} from '../lib/receipt-scan-checks.js';
import { expenseLedgerTotals, expenseTotalsCopy, totalsByCurrency } from '../lib/expense-totals.js';
import { expensesInSettleUp } from '../lib/artist-settlement.js';
import { closeM, confirmDialog, openM } from '../lib/modal.js';
import { toCsv } from '../lib/csv.js';
import { downloadBlob } from '../lib/download.js';
import { createZip, textEntry, uniqueZipPath, zipEntryName } from '../lib/zip.js';
import { planFile } from '../lib/receipt-match.js';
import { bankSubscriptionMatch } from '../lib/bank-recurring.js';
import { shopWords } from '../lib/bank-match.js';
import { bookExpenseTrail } from '../lib/money-trail.js';
import { whenDrawn, spotlight, findByData, trailHtml } from './money-links.js';
import {
  addSubscriptionFromBank,
  openSubscriptionFromElsewhere,
  postSubscriptionChargeEarly,
  reconcileSubscriptionsLive,
  refreshRecurringCharges,
  renderTaxCenter,
  saveTaxCenter,
  switchReceiptsSubTab,
  switchTaxCenterSubTab,
  tcExpenseRowDrop,
} from './taxcentre.js';
import {
  findSubscriptionDoubles,
  learnedSenders,
  matchReceiptToSubscription,
  priceChangeFrom,
  receiptProofFields,
  subscriptionMatchLine,
} from '../lib/subscription-receipts.js';
import {
  backfillableGmailExpenses,
  cloudReceiptRefs,
  expenseMissingReceipt,
  expensesWithSettlements,
  externalLinkRefs,
  gmailMessageIdOf,
  isCloudReceipt,
  isExternalLink,
  isGratuityExpense,
  isLocalReceipt,
  isOurCloudReceipt,
  isRentExpense,
  localRefPath,
  receiptOwners,
  receiptRefsOf,
  toLocalRef,
  uniqueFileName,
  writeReceiptRefs,
} from '../lib/receipt-storage.js';
import {
  PREVIEW_MAX_EDGE,
  PREVIEW_QUALITY,
  cacheKeyFor,
  cachePlanFor,
  cacheStats,
  formatCacheSize,
  planEviction,
  previewDimensions,
  uncachedRefs,
} from '../lib/receipt-cache.js';
import {
  describeDestination,
  receiptFileName,
  receiptFolderPath,
  vendorFrom,
} from '../lib/receipt-naming.js';
import {
  attachLocalShippoFiles,
  isExpiringLabelUrl,
  isLabelUrlExpired,
  isShippoInvoiceReceipt,
  matchShippoReceiptDraftToExpenses,
  shippoLabelCandidates,
  shippoTxIdFromRef,
} from '../lib/carriers/shippo-invoices.js';
import { ensureShippoLabelSavedLocally, importShippoShippingFromApi } from './shipping.js';
import { addFoundReceipt, dropFoundReceipt, foundReceiptsFor, mountReceiptFinder, startReceiptFinder, stopReceiptFinder } from './receipt-finder.js';
import { receiptTextForAi } from '../lib/receipt-finder-client.js';
import { RECEIPT_QUERY, RECEIPT_NOISE, receiptWorthReading } from '../lib/receipt-finder.js';
import { scannedGst, typedGst } from '../lib/receipt-gst.js';
import { storageRead, storageSet } from '../lib/safe-storage.js';
import { bookCostsForBank } from '../lib/bank-ledger.js';
import { datedCadRate } from '../lib/sale-fx.js';

function receiptFinderDependencies() {
  return {
    user: () => window._fbAuth?.currentUser,
    publisher: () => !!window.IS_PUBLISHER && !isAuthor(),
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
    upload: (file, path) => window._fbUploadReceipt(file, path),
    commit: (expense, draft) => window._fbCommitFoundReceipt(expense, draft),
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
        st.expenses.push(entry);
        await saveState(targetBook);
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
        if (!st?.expenses?.length) continue;
        let changedBook = false;
        for (let i = st.expenses.length - 1; i >= 0; i--) {
          if (st.expenses[i]?.bankLine === bankLine) {
            st.expenses.splice(i, 1);
            changedBook = true;
          }
        }
        if (changedBook) await saveState(bid);
      }
    },
    fileBankIncome: ({ bankLine, date, amount, desc, cat, account }) => {
      TAX_CENTER.businessIncome = TAX_CENTER.businessIncome || [];
      const held = TAX_CENTER.businessIncome.find(row => row && !row.voided && row.bankLine === bankLine);
      if (held) return held;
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
    stripeKey: () => import('./bank-shop-paid.js').then(m => m.stripeKey()),
    payShopSales: ids => import('./bank-shop-paid.js').then(m => m.payShopSales(ids)),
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
    openSubscription: id => openSubscriptionFromElsewhere(id),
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
    // "Find the receipt" on a bank charge: open the Gmail finder (Email Receipt Import) with
    // the shop and the days around the charge filled in, and search. A receipt
    // filed from there replaces the bank's row (bank-check.js).
    findBankReceipt: openGmailFinder,
    // Receipts the finder has already read that look like the ones missing. The
    // bank check offers them; nothing is added until the owner says yes.
    restoreFoundReceipts: () => startReceiptFinder(receiptFinderDependencies()),
    foundReceiptsFor, addFoundReceipt, dropFoundReceipt,
    keepEmailReceipt: (where, refs, email) => {
      const held = bankCostRow(where);
      if (!held) return false;
      const cloud = refs.some(r => /^https?:/i.test(r));
      const missing = Object.fromEntries(Object.entries(email).filter(([key]) => !held.row[key]));
      return saveCostReceipts(held, [...new Set([...receiptRefsOf(held.row), ...refs])], { ...missing, ...(cloud ? { receiptCloudAt: new Date().toISOString() } : { receiptStorage: 'local' }) });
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
  writeReceiptRefs(row, refs);
  for (const [key, value] of Object.entries(fields)) { if (value === undefined) delete row[key]; else row[key] = value; }
  const saved = await (book ? saveState(book) : saveTaxCenter());
  if (saved !== false) { if (!book) renderTaxCenter(); return true; }
  for (const key of Object.keys(row)) if (!(key in before)) delete row[key];
  Object.assign(row, before);
  return false;
}

/**
 * Open the Gmail finder (Receipts › Email Receipt Import) with a search filled
 * in and run it: the shop's name and the days around the cost. Used by "Find
 * the receipt" on bank charges and on Checks cards. False when it couldn't open.
 */
async function openGmailFinder({ query, from, to } = {}) {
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

async function _attachShippoEmailToMatchedExpenses(matchedExpenses, receiptFiles, { invoiceId = '', msgId = '' } = {}) {
  const cleanFiles = (Array.isArray(receiptFiles) ? receiptFiles : []).filter(Boolean);
  const hasCloudReceipt = cleanFiles.some(isOurCloudReceipt);
  for (const exp of matchedExpenses || []) {
    let labelFile = '';
    if (typeof ensureShippoLabelSavedLocally === 'function') {
      try {
        labelFile = await ensureShippoLabelSavedLocally(exp);
      } catch (err) {
        console.warn('Could not save Shippo label locally while attaching receipt', err);
      }
    }
    const hasCloud = hasCloudReceipt || (!!labelFile && isOurCloudReceipt(labelFile));
    attachLocalShippoFiles(exp, {
      receiptFiles: cleanFiles,
      labelFile,
      invoiceId,
      msgId,
      hasCloud,
    });
  }
}

/**
 * What the Gmail finder does with a found receipt that belongs to a
 * subscription charge or a Shippo label expense, instead of filing it as a new
 * expense.
 */
/** Change a ledger line's amount and its value in the base currency with it. */
function _setExpenseAmount(row, value) {
  const baseCur = (TAX_CENTER.settings?.baseCurrency || 'CAD').toUpperCase();
  row.amount = value;
  if (row.fxRate) row.baseAmount = roundCents(value * row.fxRate);
  else if (String(row.currency || baseCur).toUpperCase() === baseCur) row.baseAmount = value;
  else { row.baseAmount = null; row.fxMissing = true; }
}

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

// IndexedDB names for the folder handle and the on-device receipt cache.
// They moved out of main.js with this domain; nothing else uses them.
const RECEIPT_FOLDER_DB = 'lm-receipt-folder-db';
const RECEIPT_FOLDER_STORE = 'handles';
const RECEIPT_FOLDER_KEY = 'preferred-receipt-folder';
const RECEIPT_CACHE_DB = 'lm-receipt-cache-db';
const RECEIPT_CACHE_STORE = 'blobs';
const RECEIPT_CACHE_META_STORE = 'meta';

// ── LOCAL RECEIPT FILING
async function openReceiptHandleDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(RECEIPT_FOLDER_DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(RECEIPT_FOLDER_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// The Test Profile is a sandbox: the folder handle sits in device storage the
// sandbox does not namespace, so reading it there would file test receipts in
// (and open files from) the owner's real receipt folder. It never sees one.
const RECEIPT_FOLDER_SANDBOXED = isTestProfileActive();

async function saveReceiptFolderHandle(handle) {
  if (RECEIPT_FOLDER_SANDBOXED) return;
  const db = await openReceiptHandleDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(RECEIPT_FOLDER_STORE, 'readwrite');
      tx.objectStore(RECEIPT_FOLDER_STORE).put(handle, RECEIPT_FOLDER_KEY);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

async function loadReceiptFolderHandle() {
  if (RECEIPT_FOLDER_SANDBOXED) return null;
  const db = await openReceiptHandleDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(RECEIPT_FOLDER_STORE, 'readonly');
      const req = tx.objectStore(RECEIPT_FOLDER_STORE).get(RECEIPT_FOLDER_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

async function setupReceiptFolder({ reclaim = true } = {}) {
  if (RECEIPT_FOLDER_SANDBOXED) {
    showToast('The Test Profile does not connect a receipt folder — receipts stay on this device until you reload', 'warn', 5000);
    return null;
  }
  if (!('showDirectoryPicker' in window)) {
    showToast('Folder selection is not supported in this browser', 'warn');
    return null;
  }
  try {
    const dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
    await saveReceiptFolderHandle(dirHandle);
    renderTaxCenter();
    showToast('✓ Receipt folder connected');
    if (reclaim) {
      reclaimCloudReceipts({ interactive: false }).catch(e => console.warn('Receipt folder sync failed', e));
    }
    return dirHandle;
  } catch (e) {
    if (e?.name !== 'AbortError') showToast('Could not save folder', 'err');
    return null;
  }
}

// ── WEBCAM RECEIPT CAPTURE
let _receiptCamStream = null;
let _receiptCamBlob = null;
// Filled when a webcam capture has already been written to the local
// receipts folder, so submitTaxExpense() reuses the path instead of
// re-saving the same file (which would create a duplicate).
let _pendingWebcamReceipt = null;
// Read and written from both sides of the coming receipts/expenses split (the
// capture sets it here; submitTaxExpense and saveExpenseEdit read and clear it).
// An ES import is read-only, so once this declaration moves into a feature
// module the far side cannot assign to it — the accessors are what keep that
// working. Introduced ahead of the move so the move itself stays mechanical.
function getPendingWebcamReceipt() { return _pendingWebcamReceipt; }
function setPendingWebcamReceipt(v) { _pendingWebcamReceipt = v; }

function _setReceiptCamStatus(msg) {
  const s = $('receipt-cam-status');
  if (!s) return;
  if (msg) { s.style.display = 'flex'; s.textContent = msg; s.style.alignItems = 'center'; s.style.justifyContent = 'center'; s.style.inset = '0'; s.style.background = 'rgba(0,0,0,.55)'; }
  else { s.style.display = 'none'; s.textContent = ''; }
}

// Bumped each time the camera is opened or closed. A permission prompt answered
// after the dialog was closed (or re-opened) belongs to an older request, and
// its stream must be stopped rather than left running with the light on.
let _receiptCamReq = 0;

async function openReceiptCameraModal() {
  const modal = $('m-receipt-camera-modal');
  const video = $('receipt-cam-video');
  const canvas = $('receipt-cam-canvas');
  if (!modal || !video) return;

  _receiptCamBlob = null;
  video.style.display = 'block';
  canvas.style.display = 'none';
  $('receipt-cam-capture-btn').style.display = '';
  $('receipt-cam-retake-btn').style.display = 'none';
  $('receipt-cam-use-btn').style.display = 'none';
  $('receipt-cam-preview-note').style.display = 'none';
  modal.style.display = 'flex';

  if (!navigator.mediaDevices?.getUserMedia) {
    _setReceiptCamStatus('Webcam access not supported in this browser.');
    return;
  }
  _setReceiptCamStatus('Requesting camera…');
  _stopReceiptCamStream(); // opening twice must not orphan the earlier stream
  const req = ++_receiptCamReq;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false,
    });
    if (req !== _receiptCamReq) {
      // Closed (or reopened) while the permission prompt was up.
      stream.getTracks().forEach(t => t.stop());
      return;
    }
    _receiptCamStream = stream;
    video.srcObject = _receiptCamStream;
    _setReceiptCamStatus('');
  } catch (e) {
    if (req !== _receiptCamReq) return;
    console.error('Camera error', e);
    const msg = e?.name === 'NotAllowedError'
      ? 'Camera permission denied. Allow access in your browser settings.'
      : e?.name === 'NotFoundError' ? 'No camera detected on this device.'
        : 'Could not start camera.';
    _setReceiptCamStatus(msg);
  }
}

function _stopReceiptCamStream() {
  if (_receiptCamStream) {
    _receiptCamStream.getTracks().forEach(t => t.stop());
    _receiptCamStream = null;
  }
  const video = $('receipt-cam-video');
  if (video) video.srcObject = null;
}

function closeReceiptCameraModal() {
  _receiptCamReq++; // cancels a request still waiting on the permission prompt
  _stopReceiptCamStream();
  _receiptCamBlob = null;
  const modal = $('m-receipt-camera-modal');
  if (modal) modal.style.display = 'none';
  _setReceiptCamStatus('');
}

function captureReceiptPhoto() {
  const video = $('receipt-cam-video');
  const canvas = $('receipt-cam-canvas');
  if (!video || !canvas || !video.videoWidth) {
    showToast('⚠ Camera not ready yet', 'warn');
    return;
  }
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  canvas.toBlob((blob) => {
    if (!blob) { showToast('⚠ Capture failed', 'err'); return; }
    _receiptCamBlob = blob;
    video.style.display = 'none';
    canvas.style.display = 'block';
    $('receipt-cam-capture-btn').style.display = 'none';
    $('receipt-cam-retake-btn').style.display = '';
    $('receipt-cam-use-btn').style.display = '';
    $('receipt-cam-preview-note').style.display = 'block';
  }, 'image/jpeg', 0.92);
}

function retakeReceiptPhoto() {
  _receiptCamBlob = null;
  const video = $('receipt-cam-video');
  const canvas = $('receipt-cam-canvas');
  if (video) video.style.display = 'block';
  if (canvas) canvas.style.display = 'none';
  $('receipt-cam-capture-btn').style.display = '';
  $('receipt-cam-retake-btn').style.display = 'none';
  $('receipt-cam-use-btn').style.display = 'none';
  $('receipt-cam-preview-note').style.display = 'none';
}

async function useReceiptPhoto() {
  if (!_receiptCamBlob) { showToast('⚠ No photo captured', 'warn'); return; }
  const isEditing = $('m-edit-expense') && $('m-edit-expense').style.display !== 'none';
  const fileInput = isEditing ? $('edit-exp-file') : $('tc-exp-file');
  if (!fileInput) { showToast('⚠ Receipt field not available', 'err'); return; }
  const preview = isEditing ? $('edit-exp-file-preview') : $('tc-exp-file-preview');
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').split('.')[0];
  const file = new File([_receiptCamBlob], `webcam-receipt-${stamp}.jpg`, { type: 'image/jpeg' });

  // Always attach to the file input so the standard submit flow has a
  // fallback path even if the immediate local save can't run.
  const dt = new DataTransfer();
  dt.items.add(file);
  fileInput.files = dt.files;
  fileInput.dispatchEvent(new Event('change', { bubbles: true }));

  // If no local receipt folder is connected yet, prompt the user to pick
  // one right now — they explicitly asked for the photo to be saved to
  // local storage, so an unconfigured destination is worth surfacing.
  let folderHandle = await loadReceiptFolderHandle();
  if (!folderHandle) {
    if (!('showDirectoryPicker' in window)) {
      if (preview) preview.textContent = `📷 Captured: ${file.name} (${(file.size / 1024).toFixed(0)} KB) — local file saving not supported in this browser; will be embedded in the cloud record on submit.`;
      showToast('⚠ Local folder saving not supported in this browser', 'warn', 4000);
      closeReceiptCameraModal();
      return;
    }
    const proceed = await confirmDialog('No local receipt folder is connected yet. Pick one now so the photo can be saved as a file?', { okLabel: 'Choose folder…', cancelLabel: 'Skip for now', title: 'Save photo locally' });
    if (proceed) {
      await setupReceiptFolder();
      folderHandle = await loadReceiptFolderHandle();
    }
  }

  if (folderHandle) {
    const btn = $('receipt-cam-use-btn');
    if (btn) { btn.disabled = true; btn.textContent = '💾 Saving…'; }
    try {
      const subfolder = (isEditing && _editingExpense?.type === 'bookExpense' && BOOKS[_editingExpense?.bid])
        ? BOOKS[_editingExpense.bid].title
        : 'General';
      const localUrl = await saveReceiptToLocalFile(file, subfolder.replace(/[^a-zA-Z0-9.\-_]/g, '_'));
      if (localUrl) {
        _pendingWebcamReceipt = { name: file.name, size: file.size, url: localUrl };
        if (preview) {
          const relPath = localUrl.replace('local://', '');
          preview.innerHTML = `📷 Saved: <strong>${escapeHtml(file.name)}</strong> (${(file.size / 1024).toFixed(0)} KB) — <a href="#" onclick="event.preventDefault(); viewLocalReceipt(${jsArg(relPath)})" style="color:var(--gold);text-decoration:underline;">View receipt</a>`;
        }
        showToast('✓ Photo saved to local receipt folder', 'ok');
        closeReceiptCameraModal();
        return;
      }
      // saveReceiptToLocalFile already toasts on permission/write failure
      if (preview) preview.textContent = `📷 Captured: ${file.name} (${(file.size / 1024).toFixed(0)} KB) — local save failed; will retry on submit.`;
    } catch (e) {
      console.error('Immediate webcam receipt save failed', e);
      showToast('⚠ Could not save photo locally — will retry on submit', 'err', 4000);
      if (preview) preview.textContent = `📷 Captured: ${file.name} (${(file.size / 1024).toFixed(0)} KB) — local save failed; will retry on submit.`;
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '✓ Use Photo'; }
    }
    closeReceiptCameraModal();
    return;
  }

  if (preview) preview.textContent = `📷 Captured: ${file.name} (${(file.size / 1024).toFixed(0)} KB) — no folder connected; submit to save in cloud.`;
  showToast('✓ Photo attached — submit to save', 'ok');
  closeReceiptCameraModal();
}

async function authorizeReceiptFolder() {
  const handle = await loadReceiptFolderHandle();
  if (!handle) return;
  try {
    if (await handle.requestPermission({ mode: 'readwrite' }) === 'granted') {
      renderTaxCenter();
      showToast('✓ Folder access authorized');
      reclaimCloudReceipts({ interactive: false }).catch(e => console.warn('Receipt folder sync failed', e));
    }
  } catch (e) {
    showToast('⚠ Authorization failed', 'err');
  }
}

/**
 * Unlock read/write permission on the connected receipts folder while a user
 * click is still fresh, so filing a batch saves straight to disk instead of
 * failing permission checks after network calls finish.
 */
async function ensureReceiptFolderPermission() {
  const handle = await loadReceiptFolderHandle().catch(() => null);
  if (!handle) return false;
  try {
    const perm = await handle.queryPermission({ mode: 'readwrite' });
    if (perm === 'granted') return true;
    return (await handle.requestPermission({ mode: 'readwrite' })) === 'granted';
  } catch (_) {
    return false;
  }
}

/**
 * Find a file by name anywhere under a directory.
 *
 * Was three levels of hand-unrolled loops, which stopped exactly one level too
 * shallow once receipts were filed under year, category and book — the deepest
 * receipts became unfindable by the very fallback meant to rescue them.
 * Breadth-first so the common shallow case still returns immediately, with a
 * depth cap so an unexpected folder tree cannot hang the app.
 */
async function findFileHandleInDir(dirHandle, targetFilename, maxDepth = 6) {
  if (!dirHandle || !targetFilename) return null;
  let level = [dirHandle];

  for (let depth = 0; depth <= maxDepth && level.length; depth++) {
    const next = [];
    for (const dir of level) {
      try {
        for await (const entry of dir.values()) {
          if (entry.kind === 'file' && entry.name === targetFilename) return entry;
          if (entry.kind === 'directory') next.push(entry);
        }
      } catch (_) { /* skip a folder we cannot read */ }
    }
    level = next;
  }
  return null;
}

async function getAllFilesInReceiptFolder(dirHandle) {
  if (!dirHandle) return [];
  const results = [];
  try {
    async function scanDir(handle, prefix = '') {
      for await (const entry of handle.values()) {
        if (entry.kind === 'file') {
          results.push({
            path: prefix ? `${prefix}/${entry.name}` : entry.name,
            name: entry.name
          });
        } else if (entry.kind === 'directory') {
          await scanDir(entry, prefix ? `${prefix}/${entry.name}` : entry.name);
        }
      }
    }
    await scanDir(dirHandle);
  } catch (e) {
    console.warn('Error reading receipt folder file list', e);
  }
  return results;
}

async function batchScanAndRelinkReceipts() {
  let handle = await loadReceiptFolderHandle();
  if (!handle) {
    const connect = await confirmDialog('No receipt folder connected. Connect your local receipt folder to scan and re-link files now?', { okLabel: 'Connect Folder', cancelLabel: 'Cancel', title: 'Batch Re-link Receipts' });
    if (connect) {
      handle = await setupReceiptFolder();
      if (!handle) return;
    } else {
      return;
    }
  }

  const allDiskFiles = await getAllFilesInReceiptFolder(handle);
  let totalChecked = 0;
  let totalRelinked = 0;
  let totalUnlinked = 0;

  const expenses = TAX_CENTER.businessExpenses || [];
  for (const exp of expenses) {
    const files = Array.isArray(exp.receiptFiles) && exp.receiptFiles.length ? exp.receiptFiles : (exp.receipt ? [exp.receipt] : []);
    if (!files.length) continue;
    totalChecked++;

    let expModified = false;
    const updatedFiles = await Promise.all(files.map(async (r) => {
      if (typeof r === 'string' && r.startsWith('local://')) {
        const fn = r.replace('local://', '');
        const baseFilename = fn.split('/').pop();
        const existing = await findFileHandleInDir(handle, baseFilename);
        if (!existing && allDiskFiles.length > 0) {
          // Same file name only. A name that merely contains the expense's date
          // is just as likely another expense's receipt from that day, and
          // attaching it would leave two expenses on one file.
          const match = allDiskFiles.find(f => f.name.toLowerCase() === baseFilename.toLowerCase());
          if (match) {
            expModified = true;
            return `local://${match.path}`;
          } else {
            totalUnlinked++;
          }
        }
      }
      return r;
    }));

    if (expModified) {
      exp.receiptFiles = updatedFiles;
      exp.receipt = updatedFiles[0] || '';
      totalRelinked++;
    }
  }

  if (totalRelinked > 0) {
    await saveTaxCenter();
    renderTaxCenter();
  }

  const msg = `✓ Receipt Batch Audit Completed\n\n• ${totalChecked} expense receipts verified\n• ${totalRelinked} mislinked files auto-relinked\n• ${totalUnlinked} files unlinked / missing on disk`;
  confirmDialog(msg, { title: 'Batch Re-link Results', okLabel: 'OK', cancelLabel: 'Close' });
  showToast(`✓ Batch audit finished: ${totalRelinked} receipts auto-relinked`, 'ok');
}

async function attachReceiptToExpenseRow(sourceType, sourceId, itemId) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*,.pdf';
  input.multiple = true;
  input.onchange = async () => {
    if (!input.files || !input.files.length) return;
    const fakeEvent = { preventDefault: () => {}, stopPropagation: () => {}, dataTransfer: { files: input.files } };
    await tcExpenseRowDrop(fakeEvent, null, sourceType, sourceId, itemId);
  };
  input.click();
}

async function handleFolderError(e, title, message) {
  console.error(title, e);
  const reconnect = await confirmDialog(
    message + '\n\nWould you like to re-select the connected folder now?',
    { title: title, okLabel: 'Re-connect Folder', cancelLabel: 'Cancel' }
  );
  if (reconnect) {
    const handle = await setupReceiptFolder();
    return !!handle;
  }
  return false;
}

// ── RECEIPT CACHE
// The standby copy of every filed receipt, held in IndexedDB and reachable with
// no folder handle involved. See src/lib/receipt-cache.js for why this exists:
// a moved folder invalidates the stored handle, and every lookup strategy runs
// through that handle, so they all fail together and the whole ledger stops
// rendering at once.
async function openReceiptCacheDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(RECEIPT_CACHE_DB, 2);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(RECEIPT_CACHE_STORE)) {
        req.result.createObjectStore(RECEIPT_CACHE_STORE, { keyPath: 'key' });
      }
      if (!req.result.objectStoreNames.contains(RECEIPT_CACHE_META_STORE)) {
        req.result.createObjectStore(RECEIPT_CACHE_META_STORE, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function _cacheTx(db, mode, storeName = RECEIPT_CACHE_STORE) {
  return db.transaction(storeName, mode).objectStore(storeName);
}

function _reqPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function _txPromise(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

function _cacheMetaFrom(entry) {
  if (!entry || !entry.key) return null;
  const { key, kind, name, type, size, cachedAt, lastSeenAt } = entry;
  return { key, kind, name, type, size, cachedAt, lastSeenAt };
}

/**
 * Shrink an oversized receipt photo to something worth keeping as a standby.
 * Returns null when the image can't be decoded or is already small enough, in
 * which case the caller decides whether to store the original or skip it.
 */
async function makeReceiptPreview(blob) {
  if (typeof createImageBitmap !== 'function') return null;
  let bitmap = null;
  try {
    bitmap = await createImageBitmap(blob);
    const { width, height, scaled } = previewDimensions(bitmap.width, bitmap.height, PREVIEW_MAX_EDGE);
    if (!scaled) return null;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);
    return await new Promise(res => canvas.toBlob(res, 'image/jpeg', PREVIEW_QUALITY));
  } catch (e) {
    console.warn('Receipt preview failed', e);
    return null;
  } finally {
    if (bitmap && typeof bitmap.close === 'function') bitmap.close();
  }
}

/**
 * Keep a standby copy of one receipt. Never throws and never blocks the caller's
 * real work — a receipt that failed to cache is still filed on disk, and the
 * backfill will pick it up on a later pass.
 */
async function cacheReceiptFile(ref, file, { kindHint = '' } = {}) {
  const key = cacheKeyFor(ref);
  if (!key || !file) return false;

  let db = null;
  try {
    const plan = cachePlanFor({ size: file.size, type: file.type, name: file.name });
    let blob = file;
    let kind = 'original';

    if (plan.store === 'preview') {
      const preview = await Promise.race([
        makeReceiptPreview(file),
        new Promise(res => setTimeout(() => res(null), 6000)),
      ]);
      if (preview) {
        blob = preview;
        kind = 'preview';
      } else if (file.size > 12 * 1024 * 1024) {
        // Undecodable and very large — filing it would crowd out receipts that
        // can actually be shown.
        return false;
      }
    } else if (plan.store === 'skip') {
      return false;
    }

    db = await openReceiptCacheDb();
    const now = new Date().toISOString();
    const meta = {
      key,
      kind: kindHint || kind,
      name: file.name || key.split('/').pop(),
      type: blob.type || file.type || '',
      size: blob.size || 0,
      cachedAt: now,
      lastSeenAt: now,
    };
    const storeNames = db.objectStoreNames.contains(RECEIPT_CACHE_META_STORE)
      ? [RECEIPT_CACHE_STORE, RECEIPT_CACHE_META_STORE]
      : [RECEIPT_CACHE_STORE];
    const tx = db.transaction(storeNames, 'readwrite');
    tx.objectStore(RECEIPT_CACHE_STORE).put({ ...meta, blob });
    if (storeNames.includes(RECEIPT_CACHE_META_STORE)) {
      tx.objectStore(RECEIPT_CACHE_META_STORE).put(meta);
    }
    await _txPromise(tx);
    db.close();
    db = null;
    // Eviction runs in the background so saving a receipt never waits on cache pruning.
    evictReceiptCacheToBudget().catch(() => {});
    return true;
  } catch (e) {
    console.warn('Receipt cache write failed', e);
    return false;
  } finally {
    if (db) { try { db.close(); } catch (_) { /* ignore */ } }
  }
}

/** The standby copy, if there is one. Bumps recency so eviction spares it. */
async function readCachedReceipt(ref) {
  const key = cacheKeyFor(ref);
  if (!key) return null;
  let db = null;
  try {
    db = await openReceiptCacheDb();
    const entry = await _reqPromise(_cacheTx(db, 'readonly').get(key));
    if (entry && entry.blob) {
      entry.lastSeenAt = new Date().toISOString();
      try {
        const hasMeta = db.objectStoreNames.contains(RECEIPT_CACHE_META_STORE);
        const stores = hasMeta ? [RECEIPT_CACHE_STORE, RECEIPT_CACHE_META_STORE] : [RECEIPT_CACHE_STORE];
        const tx = db.transaction(stores, 'readwrite');
        tx.objectStore(RECEIPT_CACHE_STORE).put(entry);
        if (hasMeta) tx.objectStore(RECEIPT_CACHE_META_STORE).put(_cacheMetaFrom(entry));
        await _txPromise(tx);
      } catch (_) { /* recency is best-effort */ }
    }
    return entry && entry.blob ? entry : null;
  } catch (e) {
    console.warn('Receipt cache read failed', e);
    return null;
  } finally {
    if (db) { try { db.close(); } catch (_) { /* ignore */ } }
  }
}

/** Entry metadata without the blobs, for eviction planning and the readout. */
async function listCachedReceiptMeta() {
  let db = null;
  try {
    db = await openReceiptCacheDb();
    if (db.objectStoreNames.contains(RECEIPT_CACHE_META_STORE)) {
      const metaList = await _reqPromise(_cacheTx(db, 'readonly', RECEIPT_CACHE_META_STORE).getAll());
      if (metaList && metaList.length) {
        return metaList.map(_cacheMetaFrom).filter(Boolean);
      }
      // One-time migration for v1 caches: stream keys/sizes with a cursor rather
      // than loading up to 250 MB of blobs into memory at once with getAll().
      const blobCount = await _reqPromise(_cacheTx(db, 'readonly', RECEIPT_CACHE_STORE).count());
      if (!blobCount) return [];
      const migrated = [];
      await new Promise((resolve, reject) => {
        const tx = db.transaction([RECEIPT_CACHE_STORE, RECEIPT_CACHE_META_STORE], 'readwrite');
        const blobs = tx.objectStore(RECEIPT_CACHE_STORE);
        const metas = tx.objectStore(RECEIPT_CACHE_META_STORE);
        const req = blobs.openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) return;
          const m = _cacheMetaFrom(cursor.value);
          if (m) {
            migrated.push(m);
            metas.put(m);
          }
          cursor.continue();
        };
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
      return migrated;
    }
    const all = await _reqPromise(_cacheTx(db, 'readonly').getAll());
    return (all || []).map(_cacheMetaFrom).filter(Boolean);
  } catch (e) {
    return [];
  } finally {
    if (db) { try { db.close(); } catch (_) { /* ignore */ } }
  }
}

async function evictReceiptCacheToBudget() {
  let db = null;
  try {
    const entries = await listCachedReceiptMeta();
    const doomed = planEviction(entries);
    if (!doomed.length) return 0;
    db = await openReceiptCacheDb();
    const hasMeta = db.objectStoreNames.contains(RECEIPT_CACHE_META_STORE);
    const stores = hasMeta ? [RECEIPT_CACHE_STORE, RECEIPT_CACHE_META_STORE] : [RECEIPT_CACHE_STORE];
    const tx = db.transaction(stores, 'readwrite');
    const blobStore = tx.objectStore(RECEIPT_CACHE_STORE);
    const metaStore = hasMeta ? tx.objectStore(RECEIPT_CACHE_META_STORE) : null;
    for (const key of doomed) {
      blobStore.delete(key);
      if (metaStore) metaStore.delete(key);
    }
    await _txPromise(tx);
    return doomed.length;
  } catch (e) {
    console.warn('Receipt cache eviction failed', e);
    return 0;
  } finally {
    if (db) { try { db.close(); } catch (_) { /* ignore */ } }
  }
}

async function deleteCachedReceipt(ref) {
  const key = cacheKeyFor(ref);
  if (!key) return;
  let db = null;
  try {
    db = await openReceiptCacheDb();
    const hasMeta = db.objectStoreNames.contains(RECEIPT_CACHE_META_STORE);
    const stores = hasMeta ? [RECEIPT_CACHE_STORE, RECEIPT_CACHE_META_STORE] : [RECEIPT_CACHE_STORE];
    const tx = db.transaction(stores, 'readwrite');
    tx.objectStore(RECEIPT_CACHE_STORE).delete(key);
    if (hasMeta) tx.objectStore(RECEIPT_CACHE_META_STORE).delete(key);
    await _txPromise(tx);
  } catch (_) { /* a stale cache entry is harmless */ }
  finally {
    if (db) { try { db.close(); } catch (_) { /* ignore */ } }
  }
}

async function saveReceiptToLocalFile(file, subfolderName = '', meta = null, { promptOnError = true } = {}) {
  const withLocalTimeout = (promise, ms, label) => {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error(label), { name: 'TimeoutError', timedOut: true })), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  };
  let dirHandle;
  try {
    dirHandle = await withLocalTimeout(loadReceiptFolderHandle(), 5000, 'Loading receipt folder timed out');
  } catch (e) {
    console.warn('Could not load receipt folder handle', e);
    if (typeof _noteReceiptFolderHealth === 'function') _noteReceiptFolderHealth(false);
    return null;
  }
  if (!dirHandle) return null;
  try {
    const permission = await withLocalTimeout(dirHandle.queryPermission({ mode: 'readwrite' }), 4000, 'Checking folder permission timed out');
    if (permission !== 'granted' && await dirHandle.requestPermission({ mode: 'readwrite' }) !== 'granted') return null;

    // The folder the owner picked IS the receipts folder. This used to nest a
    // `receipts/` directory inside it, which produced paths like
    // "…/receipts/General receipts/receipts/2026/Office Supplies/General/" —
    // four levels of app-invented nesting inside a folder already named for
    // receipts. Files go straight into the chosen folder now.
    //
    // `subfolderName` is a flat legacy destination (email-imports, Shippo). It
    // is NOT a book title, and passing it as one is what appended that stray
    // "General" level to every Tax Centre receipt.
    const segments = meta
      ? receiptFolderPath(meta)
      : (subfolderName ? [subfolderName] : []);

    const relative = await withLocalTimeout((async () => {
      let targetDir = dirHandle;
      for (const segment of segments) {
        targetDir = await targetDir.getDirectoryHandle(segment, { create: true });
      }

      const desiredName = meta
        ? receiptFileName({ ...meta, originalName: file.name, mimeType: file.type })
        : `${localDay()}_${file.name.replace(/[^a-zA-Z0-9.\-_]/g, '')}`;

      // Two receipts saved the same day from files with the same name would land
      // on the same path, and `create: true` + createWritable() truncates rather
      // than refusing — the first receipt would be gone with nothing to show for
      // it. Suffix instead, which matters most during a reclaim (a whole backlog
      // written in one pass, where repeated names like "receipt.jpg" are normal).
      const filename = await uniqueFileName(desiredName, async (name) => {
        try {
          await targetDir.getFileHandle(name, { create: false });
          return true;
        } catch (_) {
          return false;
        }
      });

      const fileHandle = await targetDir.getFileHandle(filename, { create: true });
      const writable = await fileHandle.createWritable();
      try {
        await writable.write(file);
        await writable.close();
      } catch (writeErr) {
        try { await writable.abort(); } catch (_) { /* ignore */ }
        throw writeErr;
      }

      return [...segments, filename].join('/');
    })(), 12000, 'Saving to local receipt folder timed out');

    // Cache before returning, so a receipt is viewable even if the folder moves
    // between now and the next time the owner looks for it.
    await cacheReceiptFile(relative, file);
    return `local://${relative}`;
  } catch (e) {
    if (e?.name === 'SecurityError' || e?.name === 'NotAllowedError' || e?.name === 'AbortError') {
      console.warn('Local receipt folder permission unavailable during save', e);
      return null;
    }
    if (!promptOnError) {
      console.warn('Local receipt save failed, falling back to cloud', e);
      if (typeof _noteReceiptFolderHealth === 'function') _noteReceiptFolderHealth(false);
      return null;
    }
    await handleFolderError(e, 'Error Saving Receipt', 'Receipt file save failed. The folder may have been moved or disconnected.');
    return null;
  }
}

/**
 * Park a receipt in cloud storage — the fallback when the local folder can't be
 * reached at save time.
 *
 * The alternative used to be dropping the file silently: the expense saved, the
 * receipt didn't, and nothing said so. An expense with no receipt is the one an
 * accountant disallows, so the bytes go somewhere no matter what, and
 * reclaimCloudReceipts() brings them down to the folder afterwards.
 *
 * Resolves to a download URL, or throws — callers decide what a failure means.
 */
async function uploadReceiptToCloud(file, subfolderName = 'General', { onProgress } = {}) {
  if (typeof window._fbUploadReceipt !== 'function') {
    throw new Error('Cloud receipt storage is unavailable.');
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('You are offline — reconnect to save receipts to the cloud.');
  }

  const stamp = new Date().getTime();
  const safeFolder = (subfolderName || 'General').replace(/[^a-zA-Z0-9.\-_]/g, '_');
  let uploadFile = file;
  let contentType = String(_receiptMimeFor(file) || '').split(';')[0].trim().toLowerCase() || 'application/octet-stream';
  const allowText = safeFolder === 'email-imports';
  const isAllowedType = /^(image\/|application\/pdf$)/i.test(contentType)
    || (allowText && /^text\/plain$/i.test(contentType));
  if (!isAllowedType) {
    throw new Error('Only image (JPG, PNG, WebP, HEIC) and PDF receipts can be saved to the cloud.');
  }

  // Firebase Storage rules cap uploads at 15 MB. Downscale oversized phone
  // photos before uploading rather than letting Storage reject them.
  const MAX_CLOUD_BYTES = 15 * 1024 * 1024;
  if (uploadFile.size >= MAX_CLOUD_BYTES && /^image\//i.test(contentType)) {
    const preview = await Promise.race([
      makeReceiptPreview(uploadFile),
      new Promise(res => setTimeout(() => res(null), 8000)),
    ]);
    if (preview && preview.size > 0 && preview.size < MAX_CLOUD_BYTES) {
      const stem = String(file.name || 'receipt').replace(/\.[^.]+$/, '');
      uploadFile = typeof File === 'function'
        ? new File([preview], `${stem}.jpg`, { type: 'image/jpeg' })
        : preview;
      contentType = 'image/jpeg';
    }
  }
  if (uploadFile.size >= MAX_CLOUD_BYTES) {
    throw new Error('That receipt file is over 15 MB. Shrink or screenshot it and try again.');
  }

  const cleanName = (uploadFile.name || file.name || 'receipt').replace(/[^a-zA-Z0-9.\-_]/g, '');
  const controller = new AbortController();
  let totalTimer = null;
  let stallTimer = null;
  const resetStall = () => {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      controller.abort(new Error('Upload stalled — please try again.'));
    }, 15000);
  };
  totalTimer = setTimeout(() => {
    controller.abort(new Error('Upload timed out — please try again.'));
  }, 25000);
  resetStall();

  try {
    return await window._fbUploadReceipt(uploadFile, `${safeFolder}/${stamp}_${cleanName}`, {
      contentType,
      signal: controller.signal,
      onProgress: (snap) => {
        resetStall();
        if (typeof onProgress === 'function') onProgress(snap);
      },
    });
  } catch (e) {
    if (e?.code === 'storage/unauthorized') {
      throw new Error('Permission denied for cloud receipt upload — make sure you are signed in.');
    }
    if (e?.code === 'storage/canceled' && controller.signal.aborted && controller.signal.reason) {
      throw controller.signal.reason;
    }
    throw e;
  } finally {
    clearTimeout(totalTimer);
    clearTimeout(stallTimer);
  }
}

/**
 * Save one receipt the best way currently available: the connected folder if it
 * can be reached, the cloud if it can't.
 *
 * Returns `{ ref, storage, error? }` where storage is 'local' | 'cloud' | 'none',
 * so the caller can stamp receiptCloudAt and say something truthful in its toast.
 */
async function saveReceiptBestEffort(file, subfolderName = 'General', meta = null, { onProgress } = {}) {
  let localRef = null;
  try {
    localRef = await saveReceiptToLocalFile(file, subfolderName, meta, { promptOnError: false });
  } catch (e) {
    console.error('Local receipt save failed', e);
    localRef = null;
  }
  if (localRef) return { ref: localRef, storage: 'local' };

  try {
    const url = await uploadReceiptToCloud(file, subfolderName, { onProgress });
    if (url) return { ref: url, storage: 'cloud' };
    return { ref: '', storage: 'none', error: 'Cloud upload returned no link.' };
  } catch (e) {
    console.error('Cloud receipt fallback failed', e);
    return { ref: '', storage: 'none', error: e?.message || 'Could not save receipt.' };
  }
}

// Build the ledger's receipt cell from an expense/ledger item. Supports the
// new receiptFiles array (body + each attachment, each independently viewable)
// and falls back to the single legacy receipt string. Local files open via
// viewLocalReceipt; remote URLs open in a new tab.
function _localReceiptCell(item) {
  const files = (Array.isArray(item.receiptFiles) && item.receiptFiles.length)
    ? item.receiptFiles
    : (item.receipt ? [item.receipt] : []);
  if (!files.length) {
    if (isGratuityExpense(item)) {
      return '<span class="pill gray" style="font-size:var(--text-2xs);" title="Gifted / promotional author copy (receipt exempt)">Gratuity copy</span>';
    }
    if (isRentExpense(item)) {
      return '<span class="pill gray" style="font-size:var(--text-2xs);" title="Rent / lease payment (receipt exempt — documented via tenancy lease & bank statement)">Lease record</span>';
    }
    if (item.sourceType === 'businessExpense' || item.sourceType === 'bookExpense') {
      return `<button class="btn sm outline" type="button" onclick="attachReceiptToExpenseRow(${jsArg(item.sourceType || '')}, ${jsArg(item.sourceId || '')}, ${jsArg(item.itemId || '')})" style="font-size:var(--text-2xs);padding:1px 6px;color:var(--gold-text);" title="Attach receipt file">📎 Attach</button>`;
    }
    return '';
  }
  const multi = files.length > 1;
  // A Shippo postage row carries the label and, once Shippo bills it, the
  // invoice — the actual receipt. Name each by what it is, and when only the
  // label is there, offer the lookup right on the row.
  const shippoRow = !!shippoTxIdFromRef(item.ref);
  const hasShippoReceipt = shippoRow && (
    !!item.shippoEmailReceiptAttached
    || !!item.emailMsgId
    || !!item.invoiceId
    || (files.length > 1 && files.some(r => typeof r === 'string' && r.startsWith('local://')))
    || files.some(r => typeof r === 'string' && !r.startsWith('local://') && !isExpiringLabelUrl(r))
  );
  const support = Array.isArray(item.supportingFiles) ? item.supportingFiles : [];
  const cells = files.map((r, idx) => {
    if (typeof r === 'string' && r.startsWith('local://')) {
      const fn = r.replace('local://', '');
      const base = fn.split('/').pop();
      const isLocalLabel = shippoRow && (support.includes(r) || (multi && /shippo[-_]?label|shippo_[a-f0-9]{16,}/i.test(base)));
      const label = shippoRow && hasShippoReceipt
        ? (isLocalLabel ? 'Label' : 'Receipt')
        : (multi ? `View ${idx + 1}` : 'View Local');
      return `<a href="#" title="${escapeHtml(base)}" onclick="event.preventDefault(); viewLocalReceipt(${escapeHtml(JSON.stringify(fn))})" style="color:var(--gold3);text-decoration:underline;">${label}</a>`;
    }
    // A stored Shippo label link is signed and expires a year after the label
    // was created, so linking to it directly hands the owner a link that dies
    // on its own. The transaction id is on the expense, so mint a fresh one
    // when they actually click.
    const shippoTx = shippoTxIdFromRef(item.ref);
    if (shippoTx && isExpiringLabelUrl(r)) {
      const expired = isLabelUrlExpired(r);
      const label = multi && !shippoRow ? `Label ${idx + 1}` : 'Label';
      return `<a href="#" title="${expired ? 'This saved link has expired — opens a fresh one from Shippo' : 'Opens a fresh link from Shippo'}" onclick="event.preventDefault(); openShippoLabel(${jsArg(String(item.ref))})" style="color:var(--gold3);text-decoration:underline;">${label}${expired ? ' ↻' : ''}</a>`;
    }
    const label = multi && !shippoRow ? `Receipt ${idx + 1}` : 'Receipt';
    const href = followableUrl(r);
    return href
      ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener" style="color:var(--gold3);">${label}</a>`
      : `<span style="color:var(--text3);" title="This receipt reference cannot be opened">${label}</span>`;
  });
  if (shippoRow && !hasShippoReceipt) {
    cells.push(`<a href="#" data-ref="${escapeHtml(String(item.ref))}" title="Look up the Shippo invoice that paid for this label and attach it" onclick="event.preventDefault(); findShippoReceipts(this)" style="color:var(--gold3);text-decoration:underline;">Find receipt</a>`);
  }
  return cells.join(' · ');
}

// Find one receipt file inside the connected folder and hand back the File.
// Three strategies, in order: the `receipts/` subfolder, the folder root, then
// a deep search by basename — which is what makes a receipt survive the user
// reorganising or renaming subfolders. Extracted so the printable trip report
// can read the same files viewLocalReceipt opens; throws when nothing matches,
// so callers decide whether that is fatal or just an omitted thumbnail.
/**
 * Walk a full folder-relative path from a starting directory.
 *
 * The previous version destructured `path.split('/')` into exactly
 * `[subfolder, filename]`, so it only ever handled one level of nesting. Once
 * receipts were filed under year and category, "2026/Office Supplies/x.pdf"
 * resolved subfolder="2026" and filename="Office Supplies" and always failed —
 * every organised receipt fell through to the slow basename search, and
 * anything deeper than that search's limit could not be opened at all.
 */
async function fileHandleAtPath(dirHandle, path) {
  const parts = String(path || '').split('/').filter(Boolean);
  if (!parts.length) return null;
  const filename = parts.pop();
  let dir = dirHandle;
  for (const segment of parts) {
    dir = await dir.getDirectoryHandle(segment, { create: false });
  }
  return dir.getFileHandle(filename);
}

async function resolveLocalReceiptFile(dirHandle, path) {
  let fileHandle = null;
  const baseFilename = String(path || '').split('/').pop();

  // The chosen folder is the root. Receipts filed before that was true live
  // under a nested `receipts/`, so that stays as a fallback rather than
  // stranding everything saved earlier.
  for (const attempt of [
    () => fileHandleAtPath(dirHandle, path),
    async () => {
      const legacy = await dirHandle.getDirectoryHandle('receipts', { create: false });
      return fileHandleAtPath(legacy, path);
    },
  ]) {
    try {
      fileHandle = await attempt();
      if (fileHandle) break;
    } catch (_) { /* try the next location */ }
  }

  // Last resort: find it by name anywhere in the tree, which is what lets a
  // receipt survive the owner reorganising their folders by hand.
  if (!fileHandle) {
    fileHandle = await findFileHandleInDir(dirHandle, baseFilename);
  }

  if (!fileHandle) {
    throw new Error(`File "${baseFilename}" not found in connected folder.`);
  }

  return fileHandle.getFile();
}

// Whether the connected folder answered last time we asked. Drives the one
// banner in the Tax Centre, so a moved folder is reported once rather than as a
// dialog per receipt the owner clicks.
let _receiptFolderReachable = true;

function _noteReceiptFolderHealth(reachable) {
  if (_receiptFolderReachable === reachable) return;
  _receiptFolderReachable = reachable;
  renderReceiptFolderAlert();
}

function receiptFolderReachable() {
  return _receiptFolderReachable;
}

/**
 * The folder-has-vanished banner.
 *
 * Rendered here rather than from the Tax Centre module because this file owns
 * the folder handle and the cache, and the element is static markup nothing else
 * rewrites. Shown once instead of raising a reconnect dialog every time the
 * owner clicks a receipt — which is exactly what moving the folder used to feel
 * like.
 */
// Closed with its X: stays closed for this visit. The folder is still missing,
// so it comes back next time the app opens rather than being forgotten.
let _receiptFolderAlertClosed = false;
function closeReceiptFolderAlert() {
  _receiptFolderAlertClosed = true;
  renderReceiptFolderAlert();
}

function renderReceiptFolderAlert() {
  const el = $('tc-folder-alert');
  if (!el) return;
  if (_receiptFolderReachable || _receiptFolderAlertClosed) {
    el.style.display = 'none';
    el.innerHTML = '';
    return;
  }
  el.innerHTML = `<div class="tc-folder-alert-inner">`
    + `<span class="tc-folder-alert-icon">⚠️</span>`
    + `<div class="tc-folder-alert-text">`
    + `<strong>Your receipts folder can't be found.</strong> It was probably moved or renamed. `
    + `Receipts still open from offline device cache, and new uploads save to cloud until you reconnect.`
    + `</div>`
    + `<button class="btn sm gold" type="button" onclick="setupReceiptFolder()">Reconnect Folder</button>`
    + `<button class="card-x" type="button" onclick="closeReceiptFolderAlert()" aria-label="Close this warning" title="Close until you next open the app">✕</button>`
    + `</div>`;
  el.style.display = '';
}

/** How many receipts have a standby copy on this device, and how much space. */
async function renderReceiptCacheStatus() {
  const el = $('tc-cache-status');
  if (!el) return;
  const { count, bytes, previews } = cacheStats(await listCachedReceiptMeta());
  if (!count) {
    el.innerHTML = `<div class="tc-cache-bar"><span class="tc-cache-badge">On this device</span> <span class="tc-cache-desc">No copies saved here yet. Use “Keep copies on this device” below so receipts still open without internet.</span></div>`;
    el.style.display = '';
    return;
  }
  el.innerHTML = `<div class="tc-cache-bar is-cached">`
    + `<span class="tc-cache-badge">On this device</span> `
    + `<span class="tc-cache-desc"><strong>${count} receipt${count === 1 ? '' : 's'}</strong> (${escapeHtml(formatCacheSize(bytes))}) saved on this device`
    + (previews ? ` · ${previews} stored as compact previews` : '')
    + ` — these open even without internet.</span>`
    + `</div>`;
  el.style.display = '';
}

/**
 * Ask the folder whether it is still there.
 *
 * A stale handle usually still reports its permission happily and only fails
 * when something is actually read, so this opens the `receipts/` directory —
 * cheap, and it is the one directory the app knows it created.
 */
async function checkReceiptFolderHealth() {
  const dirHandle = await loadReceiptFolderHandle().catch(() => null);
  if (!dirHandle) {
    _noteReceiptFolderHealth(true); // nothing connected is not "broken"
    return { connected: false, reachable: true, handle: null };
  }
  try {
    const perm = await dirHandle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') {
      // Needs a click to regrant; not the same as a folder that has vanished.
      _noteReceiptFolderHealth(true);
      return { connected: true, reachable: true, needsPermission: true, handle: dirHandle };
    }
    // Reading the folder is the test. It used to open a `receipts/`
    // subdirectory, which no longer exists now the chosen folder is the root —
    // and a missing subfolder was never good evidence that a folder had gone.
    for await (const _ of dirHandle.values()) break;
    _noteReceiptFolderHealth(true);
    return { connected: true, reachable: true, handle: dirHandle };
  } catch (e) {
    console.warn('Receipt folder unreachable', e);
    _noteReceiptFolderHealth(false);
    return { connected: true, reachable: false, handle: dirHandle };
  }
}

/**
 * Give every local receipt a standby copy, for the ones filed before the cache
 * existed — precisely the receipts most exposed to a folder move.
 *
 * Bounded per pass so opening the app never turns into a long disk crawl; the
 * next startup continues where this one stopped.
 */
async function backfillReceiptCache({ limit = 40, interactive = false } = {}) {
  if (!window.IS_PUBLISHER) return { cached: 0, missing: 0, remaining: 0 };

  const health = await checkReceiptFolderHealth();
  if (!health.connected || !health.reachable || health.needsPermission) {
    if (interactive) {
      showToast(health.connected
        ? '⚠ Your receipts folder isn\'t reachable — reconnect it first'
        : '⚠ Connect a receipts folder first', 'warn', 5000);
    }
    return { cached: 0, missing: 0, remaining: 0 };
  }

  const refs = cloudReceiptOwners()
    .flatMap(o => receiptRefsOf(o.exp))
    .filter(r => typeof r === 'string' && r.startsWith('local://'));

  const cachedKeys = (await listCachedReceiptMeta()).map(e => e.key);
  const todo = uncachedRefs(refs, cachedKeys);
  if (!todo.length) {
    if (interactive) showToast('✓ Every receipt already has an offline copy', 'ok');
    return { cached: 0, missing: 0, remaining: 0 };
  }

  const batch = todo.slice(0, limit);
  let cached = 0;
  let missing = 0;

  for (const ref of batch) {
    try {
      const file = await resolveLocalReceiptFile(health.handle, cacheKeyFor(ref));
      if (await cacheReceiptFile(ref, file)) cached++;
    } catch (_) {
      // Already unreachable on disk — the re-link tool is the cure for that.
      missing++;
    }
  }

  if (interactive) {
    const remaining = todo.length - batch.length;
    showToast(
      `✓ ${cached} receipt${cached === 1 ? '' : 's'} saved for offline viewing` +
      (missing ? ` · ${missing} not found on disk` : '') +
      (remaining ? ` · ${remaining} to go` : ''),
      missing ? 'warn' : 'ok',
      5000
    );
    renderTaxCenter();
    renderReceiptCacheStatus();
  }

  return { cached, missing, remaining: todo.length - batch.length };
}

/** Tax Centre button target for the backfill. */
async function cacheAllReceiptsNow() {
  return backfillReceiptCache({ limit: 500, interactive: true });
}

/** Open a blob in a new tab, revoking the object URL once it has loaded. */
function openBlobInTab(blob) {
  const url = URL.createObjectURL(blob);
  const win = window.open(url, '_blank');
  // Revoke late: revoking immediately can beat the new tab to the bytes.
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return win;
}

/**
 * Show a receipt, from the folder if it is reachable and from the standby copy
 * if it is not.
 *
 * The folder stays the preferred source — it holds the original bytes and the
 * cache may hold a downscaled preview. But the folder failing is no longer the
 * end of the road: this used to raise a reconnect dialog per receipt, so moving
 * the folder meant every receipt in the ledger stopped opening and the owner got
 * a dialog for each one they tried.
 */
async function viewLocalReceipt(path) {
  const dirHandle = await loadReceiptFolderHandle().catch(() => null);

  if (dirHandle) {
    try {
      const permission = await dirHandle.queryPermission({ mode: 'readwrite' });
      if (permission === 'granted' || await dirHandle.requestPermission({ mode: 'readwrite' }) === 'granted') {
        const file = await resolveLocalReceiptFile(dirHandle, path);
        openBlobInTab(file);
        _noteReceiptFolderHealth(true);
        // Refresh the standby copy while the real file is in hand.
        cacheReceiptFile(path, file);
        return;
      }
    } catch (e) {
      console.warn('Receipt not reachable in folder, trying cached copy', e);
    }
  }

  const cached = await readCachedReceipt(path);
  if (cached) {
    openBlobInTab(cached.blob);
    _noteReceiptFolderHealth(false);
    showToast(
      cached.kind === 'preview'
        ? 'Showing a saved copy — reconnect your receipts folder for the original'
        : 'Showing a saved copy — your receipts folder isn\'t reachable right now',
      'warn',
      5000
    );
    return;
  }

  // Nothing on disk and nothing cached: now a reconnect is genuinely the only
  // way forward, so it is worth asking.
  _noteReceiptFolderHealth(false);
  const reconnected = await handleFolderError(
    new Error(`Receipt "${path}" not found`),
    'Receipt Not Found',
    dirHandle
      ? 'That receipt isn\'t in the connected folder and no saved copy is stored on this device. The folder may have been moved.'
      : 'No receipts folder is connected on this device, and no saved copy of this receipt is stored here.'
  );
  if (reconnected) viewLocalReceipt(path);
}

/**
 * Every expense the reclaim walks, bound to this app's live data.
 *
 * Reads the in-memory `states` rather than re-fetching each book: writing back
 * through saveState() then merges with whatever else is on screen, instead of
 * racing a stale copy over an edit the owner just made somewhere else.
 */
function cloudReceiptOwners() {
  return receiptOwners(TAX_CENTER.businessExpenses, states, BOOKS);
}

/**
 * Fetch one cloud receipt down into the connected folder and drop the cloud
 * copy. Returns the new `local://` reference, or null if anything went wrong.
 *
 * Order matters and is the whole point: the cloud copy is deleted only once the
 * local write has come back clean (and, with keepCloud, once the caller has
 * saved the expense's new link). A failed fetch (offline, expired URL) leaves
 * the receipt exactly where it was, so a reclaim that runs at a bad moment
 * costs nothing but a retry.
 */
async function reclaimOneReceipt(url, meta, problems = null, { keepCloud = false } = {}) {
  // Record why this one failed rather than collapsing every cause into null.
  // A whole batch failing identically is the signature of a systemic problem —
  // an object that no longer exists, revoked access, a blocked request — and
  // "check your connection" actively misdirects when that happens.
  const note = (stage, detail) => {
    if (problems) problems.push({ url, stage, detail, desc: meta && meta.desc });
    console.warn(`Receipt reclaim failed [${stage}]`, detail, url);
    return null;
  };

  let response;
  try {
    response = await fetch(url);
  } catch (e) {
    // A network-layer rejection: offline, DNS, or the request being blocked
    // before a status ever comes back.
    return note('download', `${e.name || 'Error'}: ${e.message || 'request failed'}`);
  }
  if (!response.ok) {
    const hint = response.status === 404
      ? 'the file is no longer in cloud storage'
      : response.status === 403
        ? 'access denied — the link may have been revoked'
        : 'unexpected response from cloud storage';
    return note('download', `HTTP ${response.status} — ${hint}`);
  }

  try {
    const blob = await response.blob();

    // Firebase download URLs encode the object path, so the last %2F segment is
    // the stored filename; the query string carries the access token.
    const raw = url.split('%2F').pop().split('?')[0];
    let filename = 'receipt';
    try { filename = decodeURIComponent(raw) || 'receipt'; } catch (_) { filename = raw || 'receipt'; }

    const file = new File([blob], filename, { type: blob.type || 'application/octet-stream' });
    // Named and filed from the expense, so what lands on disk reads as
    // "2026/Office Supplies/2026-05-10_Staples_CAD-24.99.jpg" rather than
    // whatever the phone or the email attachment happened to call it.
    const localRef = await saveReceiptToLocalFile(file, '', { ...meta, originalName: filename });
    if (!localRef) {
      return note('save', 'downloaded fine, but could not be written to the folder');
    }

    // Safely on disk — now let go of the cloud copy. A batch caller passes
    // keepCloud and deletes it itself, once the new local link is saved.
    if (!keepCloud) await window._fbDeleteReceipt(url);
    return toLocalRef(localRef);
  } catch (e) {
    return note('save', `${e.name || 'Error'}: ${e.message || 'could not save the file'}`);
  }
}

/**
 * Turn a batch of reclaim failures into something the owner can hand back.
 *
 * Groups by the actual reason, because forty receipts failing the same way is a
 * single problem with one fix, not forty problems.
 */
function summarizeReceiptProblems(problems) {
  const groups = new Map();
  (problems || []).forEach(p => {
    const key = `${p.stage}: ${p.detail}`;
    if (!groups.has(key)) groups.set(key, { reason: key, count: 0, examples: [] });
    const g = groups.get(key);
    g.count++;
    if (g.examples.length < 3) g.examples.push(p.desc || p.url);
  });
  return [...groups.values()].sort((a, b) => b.count - a.count);
}

/** Plain-text diagnostic for the clipboard. */
function formatReceiptDiagnostic(problems, context = {}) {
  const groups = summarizeReceiptProblems(problems);
  const lines = [
    'Lyricalmyrical Inventory — receipt move diagnostic',
    `When: ${new Date().toISOString()}`,
    `Attempted: ${problems.length} receipt${problems.length === 1 ? '' : 's'}`,
  ];
  if (context.folder) lines.push(`Folder: ${context.folder}`);
  lines.push('', 'Reasons:');
  groups.forEach(g => {
    lines.push(`  ${g.count}x  ${g.reason}`);
    g.examples.forEach(e => lines.push(`        e.g. ${e}`));
  });
  return lines.join('\n');
}

/**
 * Walk every receipt currently parked in the cloud back down into the connected
 * folder, deleting each cloud copy as it lands.
 *
 * Runs quietly at startup and loudly from the Tax Centre button. Deliberately
 * sequential: these writes share directory handles and a filename-collision
 * check, and a reclaim is a rare batch of a few dozen files at most — ordering
 * them costs nothing measurable and removes any chance of two writes racing for
 * the same name.
 */
async function reclaimCloudReceipts({ interactive = false } = {}) {
  if (!window.IS_PUBLISHER) {
    if (interactive) showToast('⚠ Only the publisher account files receipts locally', 'warn');
    return { moved: 0, failed: 0 };
  }

  let dirHandle = await loadReceiptFolderHandle();
  if (!dirHandle) {
    if (!interactive) return { moved: 0, failed: 0 };
    if (!('showDirectoryPicker' in window)) {
      showToast('⚠ This browser can\'t save to a local folder — receipts stay in the cloud', 'warn', 5000);
      return { moved: 0, failed: 0 };
    }
    const connect = await confirmDialog(
      'No receipt folder is connected yet. Choose the folder your receipts should live in, and any waiting in the cloud will be moved into it now.',
      { title: 'Move receipts to your folder', okLabel: 'Choose folder…', cancelLabel: 'Cancel' }
    );
    if (!connect) return { moved: 0, failed: 0 };
    dirHandle = await setupReceiptFolder({ reclaim: false });
    if (!dirHandle) return { moved: 0, failed: 0 };
  }

  // A handle restored from IndexedDB comes back without permission after a
  // browser restart, and the grant prompt needs a user gesture — so ask only on
  // the interactive path and let the startup pass wait for a click.
  try {
    let perm = await dirHandle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') {
      if (!interactive) return { moved: 0, failed: 0 };
      perm = await dirHandle.requestPermission({ mode: 'readwrite' });
      if (perm !== 'granted') {
        showToast('⚠ Folder access denied — receipts stay in the cloud for now', 'warn', 5000);
        return { moved: 0, failed: 0 };
      }
    }
  } catch (e) {
    console.error('Receipt folder permission check failed', e);
    if (interactive) showToast('⚠ Could not reach the receipt folder', 'err');
    return { moved: 0, failed: 0 };
  }

  const owners = cloudReceiptOwners().filter(o => cloudReceiptRefs(o.exp).length);
  if (!owners.length) {
    if (interactive) showToast('✓ Nothing waiting — every receipt is already in your folder', 'ok');
    return { moved: 0, failed: 0 };
  }

  const btn = $('tc-reclaim-btn');
  const btnText = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Moving…'; }

  let moved = 0;
  let failed = 0;
  const problems = [];

  for (const { exp, subfolder, scope, bid } of owners) {
    const refs = receiptRefsOf(exp);
    const next = [];
    let changed = false;
    // Book expenses file under their title; Tax Centre ones don't need the
    // extra level, since 'General' would only ever be one folder.
    const meta = {
      date: exp.date,
      desc: exp.desc,
      cat: exp.cat,
      amount: exp.origAmount ?? exp.amount,
      currency: exp.origCurrency || exp.currency,
      book: scope === 'book' ? subfolder : '',
    };

    const cloudToDelete = [];
    for (const ref of refs) {
      // Only our own stored files can be downloaded. An external link — a
      // Shippo label, a vendor's invoice page — belongs to another site, and a
      // browser cannot read its bytes however many times we ask.
      if (!isOurCloudReceipt(ref)) { next.push(ref); continue; }
      const localRef = await reclaimOneReceipt(ref, { ...meta, index: next.length }, problems, { keepCloud: true });
      if (localRef) {
        next.push(localRef);
        cloudToDelete.push(ref);
        changed = true;
        moved++;
      } else {
        // Keep the cloud reference — a receipt that didn't come down is still
        // reachable where it is, and the next reclaim will try again.
        next.push(ref);
        failed++;
      }
    }

    if (!changed) continue;
    const prevFiles = Array.isArray(exp.receiptFiles) ? exp.receiptFiles.slice() : exp.receiptFiles;
    const prevReceipt = exp.receipt;
    const prevCloudAt = exp.receiptCloudAt;
    writeReceiptRefs(exp, next);
    // Once nothing of this expense is left in the cloud, its wait is over and
    // the age stamp would otherwise keep ageing forever.
    if (!cloudReceiptRefs(exp).length) delete exp.receiptCloudAt;

    // Save the new local links BEFORE any cloud copy is deleted. Closing the tab
    // or a failed save mid-batch must never leave a saved expense pointing at a
    // cloud file that is already gone.
    let saved = true;
    try {
      if (scope === 'tax') saved = (await saveTaxCenter()) !== false;
      else await saveState(bid);
    } catch (e) {
      console.error('Receipt reclaim: could not save new links', e);
      saved = false;
    }
    if (!saved) {
      // Put the expense back as it was: the cloud copies are untouched, so the
      // next reclaim can try again. (The local files stay in the folder.)
      if (prevFiles === undefined) delete exp.receiptFiles; else exp.receiptFiles = prevFiles;
      exp.receipt = prevReceipt;
      if (prevCloudAt === undefined) delete exp.receiptCloudAt; else exp.receiptCloudAt = prevCloudAt;
      moved -= cloudToDelete.length;
      failed += cloudToDelete.length;
      problems.push({ url: cloudToDelete[0], stage: 'save', detail: 'could not save the new receipt link, so the cloud copy was kept', desc: exp.desc });
      continue;
    }
    for (const url of cloudToDelete) {
      try { await window._fbDeleteReceipt(url); }
      catch (e) { console.warn('Receipt reclaim: cloud copy not deleted', e, url); }
    }
  }

  if (btn) { btn.disabled = false; btn.textContent = btnText; }

  // Keep the last batch's failures so the Receipts panel can explain them and
  // hand the owner something to paste back.
  _lastReceiptProblems = problems;
  _lastReceiptProblemContext = { folder: dirHandle.name || '' };

  if (moved > 0) {
    renderTaxCenter();
    const where = dirHandle.name ? ` in ${dirHandle.name}` : '';
    showToast(
      failed > 0
        ? `✓ Moved ${moved} receipt${moved === 1 ? '' : 's'}${where} · ${failed} couldn't be moved yet`
        : `✓ Moved ${moved} receipt${moved === 1 ? '' : 's'} into your folder${where} and cleared the cloud copies`,
      failed > 0 ? 'warn' : 'ok',
      5000
    );
  } else if (interactive) {
    // Say the actual reason. The old message blamed the connection for every
    // cause, which sent the owner chasing a problem they did not have.
    const groups = summarizeReceiptProblems(problems);
    const top = groups[0];
    showToast(
      top
        ? `⚠ Could not move ${failed} receipt${failed === 1 ? '' : 's'} — ${top.reason}`
        : `⚠ Could not move ${failed} receipt${failed === 1 ? '' : 's'}`,
      'err',
      7000
    );
  }
  if (interactive) renderReceiptProblemPanel();

  return { moved, failed, problems };
}

// The failures from the most recent move, for the diagnostic panel.
let _lastReceiptProblems = [];
let _lastReceiptProblemContext = {};

/**
 * Explain the last batch of failures, grouped by cause, with a button that puts
 * the detail on the clipboard. This is the instrument that answers "why did all
 * forty fail" without asking a non-technical owner to open devtools.
 */
function renderReceiptProblemPanel() {
  const el = $('tc-receipt-problems');
  if (!el) return;
  if (!_lastReceiptProblems.length) {
    el.style.display = 'none';
    el.innerHTML = '';
    return;
  }
  const groups = summarizeReceiptProblems(_lastReceiptProblems);
  el.innerHTML = `<div class="tc-problem-head">`
    + `<span class="tc-problem-icon">⚠️</span>`
    + `<div><strong>${_lastReceiptProblems.length} receipt${_lastReceiptProblems.length === 1 ? '' : 's'} could not be moved:</strong></div>`
    + `</div>`
    + `<ul class="tc-problem-list">${groups.map(g =>
      `<li><strong>${g.count}×</strong> ${escapeHtml(g.reason)}</li>`).join('')}</ul>`
    + `<div class="tc-problem-action">`
    + `<button class="btn sm" type="button" onclick="copyReceiptDiagnostic()">📋 Copy diagnostic report</button>`
    + `</div>`;
  el.style.display = '';
}

async function copyReceiptDiagnostic() {
  const text = formatReceiptDiagnostic(_lastReceiptProblems, _lastReceiptProblemContext);
  try {
    await navigator.clipboard.writeText(text);
    showToast('✓ Details copied — paste them to whoever is helping you', 'ok', 4000);
  } catch (_) {
    // Clipboard can be blocked; fall back to something selectable.
    const win = window.open('', '_blank');
    if (win) win.document.write(`<pre>${escapeHtml(text)}</pre>`);
    else showToast('⚠ Could not copy — check the browser console for details', 'warn');
  }
}

/** Tax Centre button target — the reclaim, with prompts and a spoken result. */
async function reclaimCloudReceiptsNow() {
  return reclaimCloudReceipts({ interactive: true });
}

// ── RECEIPT EXPORT
// Handing someone an organized folder of receipts, without depending on the
// File System Access API. A zip download works in every browser including a
// phone, needs no permission, and cannot be broken by moving a folder — which
// is the whole reason the old "keep the folder in sync" model kept failing.

/**
 * Every receipt that should appear in an export, with the expense it belongs to.
 * Optionally narrowed to one tax year.
 */
function receiptsForExport(year = null) {
  const rows = [];
  cloudReceiptOwners().forEach(({ exp, subfolder, scope, bid }) => {
    const refs = receiptRefsOf(exp);
    if (!refs.length) return;
    const expYear = String(exp.date || '').slice(0, 4);
    if (year && expYear !== String(year)) return;

    refs.forEach((ref, index) => {
      rows.push({
        ref,
        index,
        exp,
        bookId: bid || '',
        key: `${scope === 'book' ? 'book' : 'business'}:${bid || ''}:${exp.id}`,
        book: scope === 'book' ? subfolder : '',
        meta: {
          date: exp.date,
          desc: exp.desc,
          cat: exp.cat,
          amount: exp.origAmount ?? exp.amount,
          currency: exp.origCurrency || exp.currency,
          book: scope === 'book' ? subfolder : '',
          index,
        },
      });
    });
  });
  return rows;
}

/** The tax years that actually have receipts, newest first. */
function receiptExportYears() {
  const years = new Set();
  receiptsForExport().forEach(r => {
    const y = String(r.exp.date || '').slice(0, 4);
    if (/^\d{4}$/.test(y)) years.add(y);
  });
  return [...years].sort().reverse();
}

/**
 * Get the bytes for one receipt, wherever they happen to be.
 *
 * Three sources in order of fidelity: the folder (originals), the cloud
 * (originals), then the on-device cache (which may hold a downscaled preview).
 * The cache is last because a preview is a worse artifact for an accountant —
 * but it beats a gap in the export.
 */
async function readReceiptBytes(ref, dirHandle) {
  if (isLocalReceipt(ref)) {
    const path = localRefPath(ref);
    if (dirHandle) {
      try {
        const file = await resolveLocalReceiptFile(dirHandle, path);
        return { blob: file, source: 'folder' };
      } catch (_) { /* fall through to the cache */ }
    }
    const cached = await readCachedReceipt(path);
    if (cached) return { blob: cached.blob, source: cached.kind === 'preview' ? 'preview' : 'device' };
    return null;
  }

  if (isOurCloudReceipt(ref)) {
    try {
      const res = await fetch(ref);
      if (res.ok) return { blob: await res.blob(), source: 'cloud' };
      return { error: `HTTP ${res.status}` };
    } catch (e) {
      return { error: `${e.name || 'Error'}: ${e.message || 'download failed'}` };
    }
  }

  // An external link is somebody else's file. It cannot go in the export, so
  // the manifest records the link instead — which is still what an accountant
  // needs to go and look at it.
  if (isCloudReceipt(ref)) return { error: 'external link — kept in the summary sheet', link: ref };
  return null;
}

/**
 * Fetch the bytes for `rows` (from receiptsForExport), named and sorted into
 * folders under `folder`. `paths` says where each expense's files landed, by
 * row key; one that could not be fetched keeps its web link when it has one.
 */
async function collectReceiptFiles(rows, onProgress = (_n) => {}, folder = '') {
  const dirHandle = await loadReceiptFolderHandle().catch(() => null);
  const files = [];
  const manifest = [['Date', 'Vendor', 'Description', 'Category', 'Book', 'Amount', 'Currency', 'File', 'Source']];
  const paths = new Map();
  let missing = 0;
  const usedZipPaths = new Set(['manifest.csv']);
  const landed = (row, where) => paths.set(row.key, [...(paths.get(row.key) || []), where]);

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    onProgress(i + 1);

    const got = await readReceiptBytes(row.ref, dirHandle);
    const vendor = vendorFrom(row.exp.desc) || '';

    if (!got || !got.blob) {
      missing++;
      landed(row, got && got.link ? got.link : 'Could not be fetched');
      manifest.push([
        row.exp.date || '', vendor, row.exp.desc || '', row.exp.cat || '', row.book,
        String(row.meta.amount ?? ''), row.meta.currency || '',
        // A link is more useful in the sheet than the words "not retrievable".
        got && got.link ? got.link : '(not retrievable)',
        got && got.error ? got.error : 'missing',
      ]);
      continue;
    }

    const name = receiptFileName({ ...row.meta, vendor, originalName: localRefPath(row.ref).split('/').pop(), mimeType: got.blob.type });
    // The same name the zip will give it, so the manifest line points at the
    // right file when two receipts collide (e.g. two identical parking tickets).
    const path = uniqueZipPath(zipEntryName([...(folder ? [folder] : []), ...receiptFolderPath(row.meta), name].join('/')), usedZipPaths);
    files.push({ name: path, data: new Uint8Array(await got.blob.arrayBuffer()), date: new Date(row.exp.date || Date.now()) });
    landed(row, path);
    manifest.push([
      row.exp.date || '', vendor, row.exp.desc || '', row.exp.cat || '', row.book,
      String(row.meta.amount ?? ''), row.meta.currency || '', path, got.source,
    ]);
  }
  return { files, manifest, paths, missing };
}

/**
 * Build and download an organized zip of receipts.
 *
 * The manifest is the part an accountant actually works from — it ties every
 * file back to a ledger line, so the folder is auditable without opening each
 * PDF. Anything that could not be retrieved is listed in the manifest too,
 * rather than quietly missing.
 */
async function exportReceiptsZip(year = null) {
  const rows = receiptsForExport(year);
  if (!rows.length) {
    showToast('⚠ No receipts to export for that year', 'warn');
    return { exported: 0, missing: 0 };
  }

  const btn = $('tc-export-run-btn');
  const oldText = btn ? btn.textContent : '';
  const progress = $('tc-export-progress');
  if (btn) { btn.disabled = true; btn.textContent = 'Preparing…'; }

  const { files, manifest, missing } = await collectReceiptFiles(rows, (n) => {
    if (progress) progress.textContent = `Collecting ${n} of ${rows.length}…`;
  });

  if (progress) progress.textContent = 'Building the zip…';
  files.push(textEntry('manifest.csv', toCsv(manifest)));

  const label = year ? `-${year}` : '';
  downloadBlob(createZip(files), `Lyricalmyrical-Receipts${label}.zip`);

  if (btn) { btn.disabled = false; btn.textContent = oldText; }
  if (progress) progress.textContent = '';
  closeM('export-receipts');

  showToast(
    missing
      ? `✓ Exported ${files.length - 1} receipt${files.length - 1 === 1 ? '' : 's'} · ${missing} could not be retrieved (listed in the summary sheet)`
      : `✓ Exported ${files.length - 1} receipt${files.length - 1 === 1 ? '' : 's'} with a summary sheet`,
    missing ? 'warn' : 'ok',
    6000
  );
  return { exported: files.length - 1, missing };
}

function openExportReceiptsModal() {
  const sel = $('tc-export-year');
  if (sel) {
    const years = receiptExportYears();
    sel.innerHTML = `<option value="">All years</option>`
      + years.map(y => `<option value="${y}">${y}</option>`).join('');
    // Default to the most recent year with receipts — the usual reason to
    // export is the tax year just finished.
    if (years.length) sel.value = years[0];
  }
  const progress = $('tc-export-progress');
  if (progress) progress.textContent = '';
  openM('export-receipts');
}

function closeExportReceiptsModal() { closeM('export-receipts'); }

async function runReceiptExport() {
  const year = ($('tc-export-year')?.value || '').trim();
  return exportReceiptsZip(year || null);
}

// ── RECEIPT ORGANIZER
// A one-time tidy-up for a folder that already exists: fifty-odd PDFs named by
// whatever produced them, sitting flat in "General receipts".
//
// Non-destructive by construction. Files are *copied* into a new destination
// folder, and the originals are never renamed, moved or deleted. These are tax
// records — the cost of a wrong guess is losing a deduction, so nothing here
// touches the only copy, and nothing is written until the owner has seen the
// plan and pressed the button.

let _organizerFiles = [];   // { handle, name, size }
let _organizerPlans = [];   // planFile() output, one per file, editable
let _organizerSource = null;
let _organizerDest = null;

/** Every file in a directory tree, depth-limited so a stray huge folder can't hang. */
async function listFilesRecursive(dirHandle, prefix = '', depth = 0) {
  const out = [];
  if (depth > 3) return out;
  for await (const entry of dirHandle.values()) {
    if (entry.kind === 'file') {
      // Only things that can plausibly be a receipt.
      if (!/\.(pdf|jpe?g|png|webp|heic|heif|gif)$/i.test(entry.name)) continue;
      out.push({ handle: entry, name: entry.name, path: prefix ? `${prefix}/${entry.name}` : entry.name });
    } else if (entry.kind === 'directory') {
      out.push(...await listFilesRecursive(entry, prefix ? `${prefix}/${entry.name}` : entry.name, depth + 1));
    }
  }
  return out;
}

/** Every expense the organizer can match against, across the Tax Centre and books. */
function organizerCandidateExpenses() {
  return cloudReceiptOwners().map(o => ({
    ...o.exp,
    _book: o.scope === 'book' ? o.subfolder : '',
  }));
}

async function openReceiptOrganizer() {
  if (!('showDirectoryPicker' in window)) {
    showToast('⚠ Tidying a folder needs Chrome or Edge on a computer', 'warn', 5000);
    return;
  }
  _organizerFiles = [];
  _organizerPlans = [];
  _organizerSource = null;
  _organizerDest = null;
  const body = $('organizer-body');
  if (body) body.innerHTML = '<div class="organizer-empty">Choose the folder your receipts are in to begin. Nothing is changed until you say so.</div>';
  const status = $('organizer-status');
  if (status) status.textContent = '';
  const runBtn = $('organizer-run-btn');
  if (runBtn) runBtn.style.display = 'none';
  openM('receipt-organizer');
}

function closeReceiptOrganizer() { closeM('receipt-organizer'); }

/** Pick the messy folder and build the plan. */
async function chooseOrganizerSource() {
  try {
    _organizerSource = await window.showDirectoryPicker({ mode: 'read' });
  } catch (e) {
    if (e?.name !== 'AbortError') showToast('Could not open that folder', 'err');
    return;
  }

  const status = $('organizer-status');
  if (status) status.textContent = 'Reading the folder…';

  _organizerFiles = await listFilesRecursive(_organizerSource);
  if (!_organizerFiles.length) {
    if (status) status.textContent = '';
    showToast('No receipt files found in that folder', 'warn');
    return;
  }

  const expenses = organizerCandidateExpenses();
  _organizerPlans = _organizerFiles.map(f => ({
    ...planFile({ name: f.name }, expenses, TAX_CATEGORIES),
    source: f,
  }));

  renderOrganizerTable();
  if (status) {
    const needing = _organizerPlans.filter(p => p.needsOcr).length;
    status.textContent = `${_organizerFiles.length} file${_organizerFiles.length === 1 ? '' : 's'} found in "${_organizerSource.name}".`
      + (needing ? ` ${needing} need${needing === 1 ? 's' : ''} a closer look — use Read the unclear ones to have them read automatically.` : '');
  }
  const runBtn = $('organizer-run-btn');
  if (runBtn) runBtn.style.display = '';
}

/**
 * Read the files the filename couldn't explain, using the receipt OCR that
 * already exists for the expense form. Bounded and sequential — this costs real
 * API calls, so it runs only on the files that need it.
 */
async function organizerReadUnclear() {
  const apiKey = TAX_CENTER.settings?.geminiKey || '';
  if (!anyAiReady(TAX_CENTER.settings)) { showToast('⚠ Choose a Google Cloud Model Garden model in Settings › AI and receipts first', 'err', 5000); return; }

  const todo = _organizerPlans.filter(p => p.needsOcr);
  if (!todo.length) { showToast('✓ Nothing needs reading — every file was understood from its name', 'ok'); return; }

  const btn = $('organizer-ocr-btn');
  const status = $('organizer-status');
  const oldText = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; }

  const expenses = organizerCandidateExpenses();
  let read = 0;
  for (let i = 0; i < todo.length; i++) {
    const plan = todo[i];
    if (btn) btn.textContent = `Reading ${i + 1}/${todo.length}…`;
    if (status) status.textContent = `Reading ${plan.source.name}…`;
    try {
      const file = await plan.source.handle.getFile();
      const upload = await _prepareReceiptUpload(file);
      const out = await _callAiForReceipts(apiKey, [
        { text: _buildReceiptScanPrompt() },
        { inline_data: { mime_type: upload.mime, data: upload.base64 } },
      ], { schema: RECEIPT_SCAN_SCHEMA, maxOutputTokens: 2048 });
      const parsed = _parseReceiptJson(out?.text || '') || {};

      // Re-plan with what the file itself says, which usually turns an
      // unmatched file into a confident one.
      const enriched = {
        name: plan.source.name,
        date: parsed.date || '',
        vendor: parsed.vendor || parsed.merchant || parsed.desc || '',
        amount: Number(parsed.amount) || undefined,
        currency: parsed.currency || '',
        cat: parsed.category && TC_CATEGORIES.includes(parsed.category) ? parsed.category : '',
      };
      Object.assign(plan, planFile(enriched, expenses, TAX_CATEGORIES), { source: plan.source, ocr: true });
      read++;
    } catch (e) {
      console.warn('Could not read receipt', plan.source.name, e);
      plan.ocrFailed = true;
    }
  }

  if (btn) { btn.disabled = false; btn.textContent = oldText; }
  if (status) status.textContent = `Read ${read} of ${todo.length}.`;
  renderOrganizerTable();
}

function renderOrganizerTable() {
  const body = $('organizer-body');
  if (!body) return;
  if (!_organizerPlans.length) {
    body.innerHTML = '<div class="organizer-empty">Nothing to show yet.</div>';
    return;
  }

  body.innerHTML = `<table class="organizer-table"><thead><tr>
      <th>File</th><th>Goes to</th><th>Matched expense</th><th></th>
    </tr></thead><tbody>${_organizerPlans.map((p, i) => {
    const dest = p.meta.date && p.meta.cat
      ? `${escapeHtml(receiptFolderPath(p.meta).join(' › '))}<br><span class="organizer-name">${escapeHtml(receiptFileName({ ...p.meta, originalName: p.source.name }))}</span>`
      : '<span class="organizer-warn">Not enough information yet</span>';
    const matched = p.matched
      ? `${escapeHtml(p.match.desc || '')}<br><span class="organizer-why">${escapeHtml(p.reasons.join(', '))}</span>`
      : (p.ambiguous
        ? '<span class="organizer-warn">Matches more than one expense</span>'
        : '<span class="organizer-why">None. Filed by its own details.</span>');
    return `<tr class="${p.needsReview ? 'needs-review' : ''}">
        <td data-label="File"><span class="organizer-src">${escapeHtml(p.source.name)}</span></td>
        <td data-label="Goes to">${dest}</td>
        <td data-label="Matched expense">${matched}</td>
        <td><label class="organizer-skip"><input type="checkbox" ${p.skip ? 'checked' : ''} onchange="toggleOrganizerSkip(${i}, this.checked)"> Skip</label></td>
      </tr>`;
  }).join('')}</tbody></table>`;
}

function toggleOrganizerSkip(index, skip) {
  if (_organizerPlans[index]) _organizerPlans[index].skip = !!skip;
}

/**
 * Copy every planned file into a fresh destination folder.
 *
 * Copies — never moves. The source folder is left exactly as it was, so if the
 * result is wrong the owner still has everything, and can simply delete the new
 * folder and try again.
 */
async function runReceiptOrganizer() {
  const usable = _organizerPlans.filter(p => !p.skip && p.meta.date && p.meta.cat);
  if (!usable.length) {
    showToast('⚠ Nothing is ready to file yet — read the unclear ones first', 'warn', 5000);
    return;
  }

  const proceed = await confirmDialog(
    `Copy ${usable.length} receipt${usable.length === 1 ? '' : 's'} into a new, organized folder?\n\n`
    + 'Your existing folder is left exactly as it is — nothing is renamed, moved or deleted there. '
    + 'Choose an empty folder for the tidy copy.',
    { title: 'Tidy receipts into a new folder', okLabel: 'Choose destination…', cancelLabel: 'Cancel' }
  );
  if (!proceed) return;

  try {
    _organizerDest = await window.showDirectoryPicker({ mode: 'readwrite' });
  } catch (e) {
    if (e?.name !== 'AbortError') showToast('Could not open that folder', 'err');
    return;
  }
  // Two picker calls hand back different handle objects even for the same
  // folder, so compare with isSameEntry rather than ===.
  let sameFolder = _organizerDest === _organizerSource;
  if (!sameFolder && _organizerSource && typeof _organizerDest?.isSameEntry === 'function') {
    try { sameFolder = await _organizerDest.isSameEntry(_organizerSource); } catch (_) { /* treat as different */ }
  }
  if (sameFolder) {
    showToast('⚠ Pick a different folder from the original', 'warn', 5000);
    return;
  }

  const btn = $('organizer-run-btn');
  const status = $('organizer-status');
  if (btn) { btn.disabled = true; btn.textContent = 'Copying…'; }

  const manifest = [['Original file', 'New location', 'Date', 'Vendor', 'Category', 'Amount', 'Currency', 'Matched expense']];
  let copied = 0;
  let failed = 0;

  for (let i = 0; i < usable.length; i++) {
    const plan = usable[i];
    if (status) status.textContent = `Copying ${i + 1} of ${usable.length}…`;
    try {
      const file = await plan.source.handle.getFile();
      const segments = receiptFolderPath(plan.meta);
      let dir = _organizerDest;
      for (const seg of segments) dir = await dir.getDirectoryHandle(seg, { create: true });

      const desired = receiptFileName({ ...plan.meta, originalName: plan.source.name, mimeType: file.type });
      const filename = await uniqueFileName(desired, async (n) => {
        try { await dir.getFileHandle(n, { create: false }); return true; } catch (_) { return false; }
      });

      const handle = await dir.getFileHandle(filename, { create: true });
      const writable = await handle.createWritable();
      await writable.write(file);
      await writable.close();

      manifest.push([
        plan.source.name, [...segments, filename].join('/'), plan.meta.date,
        plan.meta.vendor || '', plan.meta.cat, String(plan.meta.amount ?? ''), plan.meta.currency || '',
        plan.matched ? (plan.match.desc || '') : '',
      ]);
      copied++;
    } catch (e) {
      console.error('Could not copy', plan.source.name, e);
      failed++;
    }
  }

  // A summary sheet next to the copies, so the result is auditable without
  // opening every file.
  try {
    const mHandle = await _organizerDest.getFileHandle('receipts-index.csv', { create: true });
    const w = await mHandle.createWritable();
    await w.write(new Blob([toCsv(manifest)], { type: 'text/csv' }));
    await w.close();
  } catch (e) {
    console.warn('Could not write the index', e);
  }

  if (btn) { btn.disabled = false; btn.textContent = '🗃 Copy into a tidy folder'; }
  if (status) status.textContent = '';
  closeReceiptOrganizer();
  showToast(
    failed
      ? `✓ Copied ${copied} receipt${copied === 1 ? '' : 's'} · ${failed} could not be copied · originals untouched`
      : `✓ Copied ${copied} receipt${copied === 1 ? '' : 's'} into "${_organizerDest.name}", sorted by year and category. Your original folder is unchanged.`,
    failed ? 'warn' : 'ok',
    7000
  );
}

/**
 * The receipts currently waiting in the cloud, oldest first, with everything the
 * viewer needs to describe each one.
 */
function cloudReceiptQueue(now = new Date()) {
  const rows = [];
  cloudReceiptOwners().forEach(({ exp, subfolder, scope }) => {
    // Both kinds, labelled — the owner needs to see that a Shippo label is a
    // link to someone else's file, not a receipt we hold.
    const ours = cloudReceiptRefs(exp);
    const links = externalLinkRefs(exp);
    const refs = [...ours, ...links];
    if (!refs.length) return;
    rows.push({
      id: String(exp.id || ''),
      desc: exp.desc || 'Expense',
      cat: exp.cat || 'Uncategorised',
      date: exp.date || '',
      amount: exp.origAmount ?? exp.amount ?? 0,
      currency: exp.origCurrency || exp.currency || 'CAD',
      book: scope === 'book' ? subfolder : '',
      urls: refs,
      waitingDays: receiptWaitingDays(exp, now),
      destination: describeDestination({
        date: exp.date,
        cat: exp.cat,
        book: scope === 'book' ? subfolder : '',
      }),
    });
  });
  return rows.sort((a, b) => b.waitingDays - a.waitingDays);
}

function receiptWaitingDays(exp, now = new Date()) {
  const raw = exp.receiptCloudAt || exp.date || '';
  if (!raw) return 0;
  const d = new Date(raw);
  if (isNaN(d.getTime())) return 0;
  return Math.max(0, Math.floor((now.getTime() - d.getTime()) / 86400000));
}

/**
 * Show every receipt held outside the local folder, and say plainly which kind
 * each one is.
 *
 * The distinction is the point. A file in our own storage can be downloaded and
 * filed. A link to a Shippo label is somebody else's file: openable in a tab,
 * never downloadable, and not proof of payment in any case.
 */
function openCloudReceiptsModal() {
  const rows = cloudReceiptQueue();
  const modal = $('m-cloud-receipts');
  const body = $('cloud-receipts-body');
  const countEl = $('cloud-receipts-count');
  if (!modal || !body) return;

  let ourFiles = 0;
  for (const r of rows) {
    if (!r.urls) continue;
    for (const u of r.urls) {
      if (isOurCloudReceipt(u)) ourFiles++;
    }
  }
  let linked = 0;
  for (const r of rows) {
    if (!r.urls) continue;
    for (const u of r.urls) {
      if (isExternalLink(u)) linked++;
    }
  }

  if (countEl) {
    const bits = [];
    if (ourFiles) bits.push(`${ourFiles} stored file${ourFiles === 1 ? '' : 's'}`);
    if (linked) bits.push(`${linked} link${linked === 1 ? '' : 's'} to files on other websites`);
    countEl.textContent = bits.length ? bits.join(' · ') : 'Nothing stored outside your folder';
  }

  body.innerHTML = rows.length
    ? rows.map(r => {
      const links = r.urls.map((u, i) => {
        const external = isExternalLink(u);
        const label = r.urls.length > 1 ? `Open ${i + 1}` : 'Open';
        return `<a href="${escapeHtml(u)}" target="_blank" rel="noopener" class="cloud-receipt-open">${label}${external ? ' ↗' : ''}</a>`;
      }).join('');

      const allExternal = r.urls.every(isExternalLink);
      const note = allExternal
        ? '<span class="cloud-receipt-external">On another website. You can open it, but it can\'t be moved to your folder.</span>'
        : `Goes into <strong>${escapeHtml(r.destination)}</strong>`;

      return `<div class="cloud-receipt-row${allExternal ? ' is-external' : ''}">
        ${costIconHtml(r.cat)}
        <div class="cloud-receipt-main">
          <div class="cloud-receipt-desc">${escapeHtml(r.desc)}</div>
          <div class="cloud-receipt-meta">${escapeHtml(r.date || 'No date')} · ${escapeHtml(r.cat)}${r.book ? ` · ${escapeHtml(r.book)}` : ''}</div>
          <div class="cloud-receipt-dest">${note}</div>
        </div>
        <strong class="cloud-receipt-amount mono-num">${escapeHtml(fmt(r.amount, r.currency))}</strong>
        <div class="cloud-receipt-side">${links}</div>
      </div>`;
    }).join('')
    : '<div class="cloud-receipt-empty">Every receipt is already filed in your folder.</div>';

  openM('cloud-receipts');
}

function closeCloudReceiptsModal() {
  closeM('cloud-receipts');
}


// ── RECEIPT CAPTURE ─────────────────────────────────────────────────────
// The dropzone, the email/Gmail receipt import, the AI scan and batch expense
// entry. Moved here in the step after the filing half, which is why the AI
// scanner no longer crosses the seam: the organiser calls it directly now.

// ── Receipt dropzone (expense form) — one chip per receipt + drag-and-drop.
// An expense can carry several receipts (an invoice and its packing slip, a
// two-page bill). A file input forgets its last pick each time it reopens, so
// the running list lives in _expReceiptPicks and is mirrored back into
// #exp-file, keeping `files[0]` the receipt the AI scan reads.
let _expReceiptPicks = [];

function _syncExpFileInput() {
  const input = $('exp-file');
  if (!input) return;
  try {
    const dt = new DataTransfer();
    _expReceiptPicks.forEach(f => dt.items.add(f));
    input.files = dt.files;
  } catch (_) { /* no DataTransfer: submit reads _expReceiptPicks directly */ }
}

function renderExpFileList() {
  const list = $('exp-file-list'), dz = $('exp-dropzone'), title = $('exp-dropzone-title');
  const n = _expReceiptPicks.length;
  if (list) {
    list.innerHTML = _expReceiptPicks.map((f, i) => `<div class="dz-file">
      <div class="dz-thumb" aria-hidden="true">${/pdf/i.test(f.type || f.name) ? '📄' : '🧾'}</div>
      <div class="dz-fname" title="${escapeHtml(f.name)}">${n > 1 ? `${i + 1}. ` : ''}${escapeHtml(f.name)}</div>
      <button class="dz-remove" type="button" title="Remove this receipt" aria-label="Remove receipt ${escapeHtml(f.name)}" onclick="expFileClear(event, ${i})">×</button>
    </div>`).join('');
  }
  if (dz) {
    dz.style.display = n >= MAX_RECEIPT_PICKS ? 'none' : 'flex';
    dz.classList.toggle('is-compact', n > 0);
  }
  if (title) title.textContent = n ? 'Add another receipt' : 'Add a receipt';
}

// Picked receipts live only in this page until the expense is logged. Closing
// or reloading the tab with some still waiting asks first, so a pile of files
// gathered from three folders isn't lost to one stray tap. Wired on the first
// pick, not at import, so the guard costs nothing on pages that never use it.
let _expUnloadGuarded = false;
function _guardUnloggedReceipts() {
  if (_expUnloadGuarded || typeof window === 'undefined') return;
  _expUnloadGuarded = true;
  window.addEventListener('beforeunload', (ev) => {
    if (!_expReceiptPicks.length) return;
    ev.preventDefault();
    ev.returnValue = '';
  });
}

function expFileChosen() {
  _guardUnloggedReceipts();
  const input = $('exp-file');
  const before = _expReceiptPicks.slice();
  const picked = input && input.files ? Array.from(input.files) : [];
  // The mirrored list comes back through `change` on some browsers; only
  // files not already in the list are new.
  const { files, overLimit } = mergeReceiptPicks(_expReceiptPicks, picked);
  _expReceiptPicks = files;
  if (overLimit) showToast(`One expense takes up to ${MAX_RECEIPT_PICKS} receipts — ${overLimit} left off`, 'warn');
  _syncExpFileInput();
  renderExpFileList();
  _expReceiptsChanged(before);
}
// A summary of the last reading must never sit beside a different set of
// receipts, and the scan reads them all, so any change to the list clears it.
function _expReceiptsChanged(before) {
  const now = _expReceiptPicks;
  if (now.length === before.length && now.every((f, i) => f === before[i])) return;
  clearReceiptScanReview('exp-scan-read');
  now.forEach(f => { if (!before.includes(f)) warmReceiptScan(f); });
}
function expFileClear(ev, index) {
  if (ev) ev.preventDefault();
  const before = _expReceiptPicks.slice();
  _expReceiptPicks = Number.isInteger(index) ? removeReceiptPick(_expReceiptPicks, index) : [];
  const input = $('exp-file');
  if (input) input.value = '';
  _syncExpFileInput();
  renderExpFileList();
  _expReceiptsChanged(before);
}
function expFileDragOver(ev) { setDropzoneDrag(ev, 'exp-dropzone', true); }
function expFileDragLeave(ev) { setDropzoneDrag(ev, 'exp-dropzone', false); }
function expFileDrop(ev) {
  if (dropFilesIntoInput(ev, 'exp-dropzone', 'exp-file')) expFileChosen();
}

// Project-ledger receipt scan. The shared runner also fills category and ref,
// which this form has but the old 3-key prompt never asked for.
async function scanProjectReceiptWithAI() {
  return _runReceiptScan({
    fileId: 'exp-file', btnId: 'exp-ai-btn',
    descId: 'exp-desc', dateId: 'exp-date', amountId: 'exp-amount',
    curId: 'exp-cur', catId: 'exp-cat', refId: 'exp-ref',
    gstId: 'exp-gst', resultId: 'exp-scan-read', dest: 'project', allFiles: true
  });
}

// ── EMAIL RECEIPT IMPORT
// Module-level draft store so we don't smuggle JSON through onclick attributes.
const EMAIL_RECEIPT_DRAFTS_KEY = 'lm-email-receipt-drafts';

function readPersistedEmailReceiptDrafts() {
  try {
    const raw = localStorage.getItem(EMAIL_RECEIPT_DRAFTS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (_) {
    return [];
  }
}

function writePersistedEmailReceiptDrafts(drafts) {
  try {
    if (!drafts || !drafts.length) {
      localStorage.removeItem(EMAIL_RECEIPT_DRAFTS_KEY);
    } else {
      localStorage.setItem(EMAIL_RECEIPT_DRAFTS_KEY, JSON.stringify(drafts));
    }
  } catch (_) {
    /* private mode / quota */
  }
}

function _filterAlreadyImportedDrafts(drafts) {
  if (!Array.isArray(drafts) || !drafts.length) return [];
  const expenses = (typeof TAX_CENTER !== 'undefined' && TAX_CENTER.businessExpenses) || [];
  // A receipt kept as a subscription charge's proof sits on that charge under
  // receiptRef, since the charge's own ref says where the charge came from.
  const importedRefs = new Set(expenses.flatMap(e => [e.ref, e.receiptRef]).filter(Boolean));
  const importedMsgIds = new Set(expenses.map(e => e.emailMsgId).filter(Boolean));
  return drafts.filter(d => {
    if (d.ref && importedRefs.has(d.ref)) return false;
    if (d.msgId && importedMsgIds.has(d.msgId)) return false;
    return true;
  });
}

let _emailReceiptDrafts = [];
let _activeEmailImportTab = 'gmail';
let _gmailEmailsFetched = [];
let _gmailSearchMeta = null;
let _emailContentCache = {};
// Selection lived only in `:checked` DOM nodes, so re-rendering the list (a
// fresh search, a preset chip) silently wiped it. This is the source of truth;
// the checkbox `checked` state is just its rendering.
let _gmailSelectedIds = new Set();
// The restored, no-AI Gmail archive path intentionally keeps its search and
// selection state separate from the AI finder mounted in the first tab.
let _directGmailEmailsFetched = [];
let _directGmailSearchMeta = null;
let _directGmailSelectedIds = new Set();

// toLocaleDateString with options builds a fresh Intl.DateTimeFormat on every
// call, and both Gmail lists run it once per email on every re-render (each
// search, and each "Select all" in the archive list), so build the two
// formatters once. format() throws on an invalid date where
// toLocaleDateString returned "Invalid Date", so keep that output for an
// unparseable email date.
const GMAIL_DATE_FMT = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: '2-digit' });
const DIRECT_GMAIL_DATE_FMT = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
function formatEmailDate(formatter, value) {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? 'Invalid Date' : formatter.format(d);
}
// Receipts pushed in by the Gmail add-on (Firestore `emailReceiptInbox`).
let _emailInboxItems = [];
let _emailInboxSeen = null; // Set of seen ids; null until the first snapshot.

const EXPENSE_CATEGORIES = [
  'Software & Subscriptions', 'Marketing & Advertising', 'Printing & Production',
  'Editorial & Proofreading', 'Illustration & Photography', 'Rights & Permissions',
  'ISBN, Barcodes & Cataloging', 'Shipping & Postage', 'Warehousing & Fulfillment',
  'Packaging Materials', 'Office Supplies', 'Home Office', 'Travel', 'Meals & Entertainment', 'Professional Services',
  'Sales Processing Fees',
  'Books, Research & Reference', 'Events & Exhibitions', 'Other'
];

function inferReceiptCategory(vendor, description) {
  const hay = `${vendor || ''} ${description || ''}`.toLowerCase();
  if (typeof TAX_CATEGORIES === 'object' && TAX_CATEGORIES) {
    for (const kw in TAX_CATEGORIES) {
      if (hay.includes(kw)) return TAX_CATEGORIES[kw];
    }
  }
  // Extra heuristics for common online vendors
  const map = [
    ['stripe', 'Software & Subscriptions'],
    ['paypal', 'Professional Services'],
    ['amazon', 'Office Supplies'],
    ['etsy', 'Marketing & Advertising'],
    ['canva', 'Software & Subscriptions'],
    ['notion', 'Software & Subscriptions'],
    ['github', 'Software & Subscriptions'],
    ['openai', 'Software & Subscriptions'],
    ['anthropic', 'Software & Subscriptions'],
    ['gemini', 'Software & Subscriptions'],
    ['canada post', 'Shipping & Postage'],
    ['stallion', 'Shipping & Postage'],
    ['chit chats', 'Shipping & Postage'],
    ['ingram', 'Printing & Production'],
    ['lulu', 'Printing & Production'],
    ['blurb', 'Printing & Production'],
    ['vistaprint', 'Printing & Production'],
    ['costco', 'Office Supplies'],
    ['staples', 'Office Supplies'],
    ['uline', 'Packaging Materials'],
    ['airbnb', 'Travel'],
    ['rent', 'Home Office'],
    ['landlord', 'Home Office'],
    ['property management', 'Home Office'],
    ['hydro', 'Home Office'],
    ['electric', 'Home Office'],
    ['enbridge', 'Home Office'],
    ['utility', 'Home Office'],
    ['utilities', 'Home Office'],
    ['internet', 'Home Office'],
    ['rogers', 'Home Office'],
    ['bell canada', 'Home Office'],
    ['telus', 'Home Office'],
    ['comcast', 'Home Office'],
    ['home insurance', 'Home Office'],
    ['tenant insurance', 'Home Office'],
    ['condo fee', 'Home Office'],
    ['strata', 'Home Office'],
    ['property tax', 'Home Office']
  ];
  for (const [kw, cat] of map) if (hay.includes(kw)) return cat;
  return 'Other';
}

// Best-effort date normalization to YYYY-MM-DD
function normalizeReceiptDate(s) {
  if (!s) return '';
  // Format in LOCAL time. toISOString() converts to UTC, so any evening
  // timestamp ("2026-03-05 20:14") rolled forward a day west of Greenwich —
  // which then broke _findDuplicateExpense's exact date-string match and let
  // the same purchase import twice. localDay keeps a bare YYYY-MM-DD as-is and
  // gives '' for anything unreadable.
  return localDay(String(s).trim());
}

// Decode quoted-printable + strip MIME headers + collapse HTML to text
function parseEmlOrText(raw) {
  if (!raw) return '';
  let body = String(raw);
  // If it looks like a raw .eml (RFC 5322), drop headers up to first blank line
  if (/^[A-Za-z-]+:\s.+\r?\n/.test(body) && /\n\r?\n/.test(body)) {
    const idx = body.search(/\r?\n\r?\n/);
    if (idx > 0 && idx < body.length / 2) body = body.slice(idx).trim();
  }
  // Naive quoted-printable decode for =XX hex pairs and soft line breaks
  if (/=[0-9A-F]{2}/.test(body)) {
    try {
      body = body.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h) =>
        String.fromCharCode(parseInt(h, 16))
      );
    } catch (_) { /* ignore */ }
  }
  // Collapse HTML to text if present
  if (/<\w+[^>]*>/.test(body)) {
    const doc = new DOMParser().parseFromString(body, 'text/html');
    body = doc.body?.textContent || body;
  }
  return body.replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').trim();
}

async function readReceiptFiles(files) {
  const out = []; // [{kind:'text'|'inline', text?, mime?, base64?, name}]
  for (const file of files) {
    const name = file.name || 'attachment';
    const isText = /^(text\/|message\/)/.test(file.type) ||
      /\.(eml|txt|html?|md)$/i.test(name);
    if (isText) {
      const txt = await file.text();
      out.push({ kind: 'text', text: parseEmlOrText(txt), name });
    } else {
      // Same shrink the single-receipt scan does. Attaching four phone photos
      // here used to send four full-size captures — tens of megabytes, minutes
      // of upload on a phone — and anything over GEMINI_SINGLE_ATTEMPT_BYTES
      // silently gave up the model fallback chain on top of that.
      const upload = await _prepareReceiptUpload(file);
      out.push({
        kind: 'inline',
        mime: upload.mime,
        base64: upload.base64,
        name
      });
    }
  }
  return out;
}

let _inOpenEmailReceiptModal = false;

function openEmailReceiptImportModal({ review = false } = {}) {
  if (!window.IS_PUBLISHER || isAuthor()) { showToast('Publisher access required', 'warn'); return; }
  if (_inOpenEmailReceiptModal) return;
  _inOpenEmailReceiptModal = true;
  try {
    closeM('notifications');
    const notifications = $('m-notifications');
    if (notifications) notifications.style.display = 'none';
    switchTab('receipts');
    switchReceiptsSubTab('email-import');

    openM('email-receipt-import-modal');
    if ($('email-receipt-results')) $('email-receipt-results').innerHTML = '';

    if (!_emailReceiptDrafts.length) {
      _emailReceiptDrafts = readPersistedEmailReceiptDrafts();
    }
    _emailReceiptDrafts = filterDismissedReceipts(_filterAlreadyImportedDrafts(_emailReceiptDrafts));
    _emailReceiptDrafts = _emailReceiptDrafts.filter(d => d._inboxId || d._fromSweep);

    renderEmailReceiptDrafts(_emailReceiptDrafts);
    writePersistedEmailReceiptDrafts(_emailReceiptDrafts);
  _activeEmailImportTab = 'gmail';
  _gmailSelectedIds = new Set();
  _directGmailSelectedIds = new Set();
  _directGmailEmailsFetched = [];
  _directGmailSearchMeta = null;
  _activeGmailPresetIdx = -1;
  _activeDirectGmailPresetIdx = -1;
  _emailAttExcluded = {};
  _emailExtractCache = {};

  // Connection pill status. A saved Google Sheet address says nothing about
  // whether Gmail itself is connected, so claiming "Gmail Connected" off the
  // back of it was simply wrong. Start neutral; the finder sets the real state
  // from the live Gmail token as soon as it mounts, a few lines below.
  const pill = $('email-account-pill');
  if (pill) {
    pill.textContent = '○ Checking Gmail…';
    pill.className = 'pill gray email-connected-pill';
  }

  // Progressive category strip begins hidden until drafts exist
  const bulkCatBar = $('email-bulk-category-bar');
  if (bulkCatBar) bulkCatBar.style.display = _emailReceiptDrafts.length ? 'flex' : 'none';

  // A notification opens the actual review rows; ordinary entry opens them
  // whenever saved drafts are waiting, so they do not hide behind Gmail Finder.
  switchEmailImportTab(review || _emailReceiptDrafts.length ? 'review' : 'gmail');

  // The preset chips, the default query and the results list all render into
  // #email-panel-gmail, which mountReceiptFinder() replaces wholesale a few
  // lines below — so building them here was work done and thrown away on every
  // single open, including a re-render of every previously fetched email. The
  // finder owns that panel now; these render paths stay for the tab's other
  // callers but are no longer run on open.

  _setupEmailPastePanel();
  _updateEmailExtractButtonLabel();

  // Surface anything the Gmail add-on has pushed in as ready-to-edit drafts.
    loadGmailInboxDrafts();
    mountReceiptFinder($('email-panel-gmail'), receiptFinderDependencies()).catch(error => {
      console.error('[receipt-finder] Could not open', error);
      showToast('Could not open saved receipts: ' + error.message, 'err');
    });
  } finally {
    _inOpenEmailReceiptModal = false;
  }
}

// ── Paste & Upload panel ─────────────────────────────────────────────
// Files live on the hidden file input so the extraction path keeps reading
// them from one place. Dropping or pasting ADDS to what is already there —
// replacing it silently lost the first batch when a second file was dropped —
// and each file can be taken back out again from its chip.
function _setEmailReceiptFiles(files) {
  const input = $('email-receipt-files');
  if (!input || typeof DataTransfer === 'undefined') return;
  const seen = new Set();
  const transfer = new DataTransfer();
  for (const file of files) {
    const key = `${file.name}:${file.size}:${file.lastModified}`;
    if (seen.has(key)) continue;
    seen.add(key);
    transfer.items.add(file);
  }
  input.files = transfer.files;
  _renderEmailReceiptFiles();
}

function _renderEmailReceiptFiles() {
  const input = $('email-receipt-files');
  const list = $('email-receipt-files-list');
  if (!input || !list) return;
  const files = Array.from(input.files || []);
  const size = bytes => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const icon = file => /pdf/i.test(file.type) || /\.pdf$/i.test(file.name) ? '📄' : /^image\//.test(file.type) ? '🖼️' : '✉️';
  list.innerHTML = files.map((file, index) => `<li class="email-file-chip">
      <span class="email-file-chip-icon" aria-hidden="true">${icon(file)}</span>
      <span class="email-file-chip-name" title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</span>
      <span class="email-file-chip-size">${size(file.size)}</span>
      <button type="button" class="email-file-chip-x" data-remove-file="${index}" aria-label="Remove ${escapeHtml(file.name)}">✕</button>
    </li>`).join('');
  _updateEmailExtractButtonLabel();
}

function _renderEmailPasteMeta() {
  const source = $('email-receipt-source');
  const count = $('email-receipt-source-count');
  const clear = $('email-receipt-source-clear');
  const text = source?.value || '';
  if (clear) clear.hidden = !text;
  if (count) count.textContent = text.trim() ? `${text.trim().length.toLocaleString()} characters pasted` : '';
}

function _setupEmailPastePanel() {
  const fileInput = $('email-receipt-files');
  const list = $('email-receipt-files-list');
  const dropzone = $('email-receipt-dropzone');
  const sourceInput = $('email-receipt-source');
  if (fileInput) {
    fileInput.value = '';
    // The picker replaces its own selection; fold what was already chosen back in.
    let before = [];
    fileInput.onclick = () => { before = Array.from(fileInput.files || []); };
    fileInput.onchange = () => {
      const picked = Array.from(fileInput.files || []);
      _setEmailReceiptFiles([...before, ...picked]);
      before = [];
    };
    // Some browsers empty the input when the picker is cancelled.
    fileInput.oncancel = () => {
      if (before.length && !(fileInput.files || []).length) _setEmailReceiptFiles(before);
      before = [];
    };
    _renderEmailReceiptFiles();
  }
  if (list) {
    list.onclick = event => {
      const button = event.target.closest('[data-remove-file]');
      if (!button || !fileInput) return;
      const files = Array.from(fileInput.files || []);
      files.splice(Number(button.dataset.removeFile), 1);
      _setEmailReceiptFiles(files);
      (list.querySelector('[data-remove-file]') || dropzone)?.focus();
    };
  }
  if (dropzone && fileInput) {
    dropzone.ondragover = e => { e.preventDefault(); dropzone.classList.add('is-dragover'); };
    dropzone.ondragleave = () => dropzone.classList.remove('is-dragover');
    dropzone.ondrop = e => {
      e.preventDefault();
      dropzone.classList.remove('is-dragover');
      const dropped = Array.from(e.dataTransfer?.files || []);
      if (dropped.length) _setEmailReceiptFiles([...Array.from(fileInput.files || []), ...dropped]);
    };
  }
  if (sourceInput) {
    sourceInput.oninput = () => { _renderEmailPasteMeta(); _updateEmailExtractButtonLabel(); };
    // A screenshot pasted into the text box becomes a receipt file rather than
    // being dropped on the floor.
    sourceInput.onpaste = e => {
      const images = Array.from(e.clipboardData?.files || []).filter(file => /^image\//.test(file.type));
      if (!images.length || !fileInput) return;
      e.preventDefault();
      const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
      const named = images.map((file, i) => new File([file], `pasted-receipt-${stamp}${images.length > 1 ? `-${i + 1}` : ''}.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`, { type: file.type }));
      _setEmailReceiptFiles([...Array.from(fileInput.files || []), ...named]);
      showToast(images.length === 1 ? 'Screenshot added as a receipt file' : `${images.length} screenshots added as receipt files`, 'ok');
    };
  }
  const clear = $('email-receipt-source-clear');
  if (clear && sourceInput) {
    clear.onclick = () => {
      sourceInput.value = '';
      _renderEmailPasteMeta();
      _updateEmailExtractButtonLabel();
      sourceInput.focus();
    };
  }
  _renderEmailPasteMeta();
}

function closeEmailReceiptImportModal() {
  // Closing the modal must actually stop an in-flight extraction — otherwise
  // it keeps hitting Apps Script and Gemini against a hidden, orphaned UI.
  if (_emailExtractAbort) _emailExtractAbort.abort();
  stopReceiptFinder();
  const bulkCatBar = $('email-bulk-category-bar');
  if (bulkCatBar) bulkCatBar.style.display = 'none';
  closeM('email-receipt-import-modal');
}

// ── Gmail add-on inbox ───────────────────────────────────────────────
// The add-on writes draft expenses to Firestore `emailReceiptInbox`; we watch
// that collection live and feed items into the existing review/import flow.
function startEmailInboxWatcher() {
  if (window.IS_PUBLISHER && !isAuthor()) {
    startReceiptFinder(receiptFinderDependencies()).catch(error => console.error('[receipt-finder] Could not restore outbox', error));
  }
  if (isAuthor() || typeof window._fbWatchEmailInbox !== 'function') return;
  window._fbWatchEmailInbox(items => {
    _emailInboxItems = filterDismissedReceipts(Array.isArray(items) ? items : []);
    const ids = new Set(_emailInboxItems.map(i => i._inboxId));
    // Only toast for items that landed after the first snapshot, so we don't
    // shout on every page load about a backlog the user already knows about.
    if (_emailInboxSeen) {
      const fresh = _emailInboxItems.filter(i => !_emailInboxSeen.has(i._inboxId));
      if (fresh.length) {
        showToast(`📥 ${fresh.length} receipt${fresh.length > 1 ? 's' : ''} sent from Gmail — open Import from Email to review`, 'ok', 6000);
      }
    }
    _emailInboxSeen = ids;
    updateEmailInboxBadge();
    // If the owner is already looking at the Email Receipt Import tab, refresh
    // the loaded drafts live.
    if (_emailImportTabVisible()) loadGmailInboxDrafts();
  });
}

// The Email Receipt Import page no longer hides itself when the owner
// switches to a different Tax Centre sub-tab (it's an inline page now, not a
// dialog that gets dismissed) — so the section's own display, not the
// workspace div inside it, is what says whether the owner is looking at it.
function _emailImportTabVisible() {
  const sec = $('recp-sec-email-import');
  return !!sec && sec.style.display !== 'none';
}

// One count on the "Import from Email" button covers both auto sources — the
// Gmail add-on's staged queue and the background sweep's own finds — rather
// than two competing numbers on the same button.
/** How many receipts are waiting to be filed, and how many of those are complete. For the To-do list. */
function receiptInboxCounts() {
  const sweepDrafts = (_emailReceiptDrafts || []).filter(d => d._fromSweep).length;
  const persistedPending = sweepDrafts ? 0 : readReceiptSweepPending().length;
  return {
    waiting: _emailInboxItems.length + sweepDrafts + persistedPending,
    ready: (_sweepReadyRefs || []).length,
  };
}

// ── The review inbox's view of the receipt queue ───────────────────────────
//
// The review inbox (features/review-inbox.js) shows one receipt at a time
// instead of the table. These four are its only way in: they read and change
// the same drafts the table does, through the same filing routine, so a receipt
// reviewed there and one reviewed in the table can never end up different.

function _shippoFormatLabelEntry(exp) {
  if (!exp) return null;
  const money = fmtCode(exp.origAmount ?? exp.amount, exp.origCurrency || exp.currency || 'CAD');
  const desc = String(exp.desc || 'Shippo label').trim();
  return {
    ref: exp.ref || '',
    date: exp.date || '',
    desc,
    money,
    label: `${exp.date || '—'} · ${money} · ${desc}`,
  };
}

function _shippoMatchForReview(draft, email = null) {
  if (!draft) return null;
  const resolvedEmail = email || _emailContentCache[draft.msgId || draft.messageId] || null;
  if (!isShippoInvoiceReceipt(draft, resolvedEmail)) return null;
  if (draft.shippoMode === 'separate') return null;
  const expenses = TAX_CENTER.businessExpenses || [];
  const baseCur = String(TAX_CENTER.settings?.baseCurrency || 'CAD').toUpperCase();
  const draftCur = String(draft.currency || baseCur).toUpperCase();
  let fxRate = 0;
  if (draftCur && draftCur === baseCur) fxRate = 1;
  else if (baseCur === 'CAD' && draftCur && typeof datedCadRate === 'function') {
    const fx = datedCadRate(draftCur, draft.date || today(), _fxRateCache);
    if (fx && !fx.missing && fx.rate > 0) fxRate = fx.rate;
  }
  const match = matchShippoReceiptDraftToExpenses(expenses, draft, resolvedEmail, { fxRate });
  const { candidates, totalUnreceipted, hasOlder } = shippoLabelCandidates(expenses, draft);
  const status = match.kind === 'match'
    ? 'matched'
    : (match.kind === 'already-attached' ? 'already-attached' : (match.reason || 'unmatched'));
  return {
    status,
    manual: !!match.manual,
    reason: match.reason || '',
    expenses: (match.expenses || []).map(_shippoFormatLabelEntry).filter(Boolean),
    candidates: candidates.map(_shippoFormatLabelEntry).filter(Boolean),
    totalUnreceipted,
    hasOlder,
    selectedRefs: Array.isArray(draft.shippoTargetRefs) ? draft.shippoTargetRefs.slice() : [],
    canSyncShippo: !!String(TAX_CENTER.settings?.shippoKey || '').trim(),
  };
}

function _findWaitingDraft(draft) {
  if (!draft) return null;
  if (_emailReceiptDrafts.includes(draft)) return draft;
  return _emailReceiptDrafts.find(d =>
    (draft.ref && d.ref === draft.ref)
    || (draft._inboxId && d._inboxId === draft._inboxId)
    || (!draft.ref && !draft._inboxId && draft.msgId && d.msgId === draft.msgId)
  ) || null;
}

/** Hydrate a drafted email's full headers/body on demand so Shippo matching sees exact timestamps and links. */
async function _gmailAction(cloudOp, cloudPayload, querySuffix, { signal } = {}) {
  if (isCloudRoute('gmail')) {
    return callCloud('gmail', cloudOp, cloudPayload);
  }
  const destUrl = sheetsUrl + (sheetsUrl.includes('?') ? '&' : '?') + querySuffix;
  const res = await fetch(destUrl, { method: 'GET', mode: 'cors', ...(signal ? { signal } : {}) });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.retryable = res.status >= 500;
    throw err;
  }
  return res.json();
}

async function hydrateReviewedReceiptEmail(draft) {
  const msgId = draft?.msgId || '';
  if (!msgId || _emailContentCache[msgId] || !hasBackend('gmail', sheetsUrl)) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  try {
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined;
    const email = await _fetchEmailContent(msgId, signal);
    if (email?.date && !draft.emailDate) {
      draft.emailDate = email.date;
      writePersistedEmailReceiptDrafts(_emailReceiptDrafts);
    }
    return !!email;
  } catch (_) {
    return false;
  }
}

/** Pull recent Shippo shipping labels so an unmatched Shippo receipt can match right inside the review flow. */
async function syncShippoForReview() {
  const token = String(TAX_CENTER.settings?.shippoKey || '').trim();
  if (!token) return { ok: false, imported: 0, reason: 'no-key' };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { ok: false, imported: 0, reason: 'offline' };
  try {
    const res = await importShippoShippingFromApi({ silent: true, maxPages: 3 });
    if (!res) return { ok: false, imported: 0, reason: 'unavailable' };
    (_emailReceiptDrafts || []).forEach(d => {
      if (d && d._attachError && isShippoInvoiceReceipt(d, _emailContentCache[d.msgId])) {
        delete d._attachError;
      }
    });
    writePersistedEmailReceiptDrafts(_emailReceiptDrafts);
    return { ok: true, imported: Number(res.imported || 0) };
  } catch (err) {
    console.warn('[review-inbox] Shippo sync failed', err);
    return { ok: false, imported: 0, reason: 'error' };
  }
}

/** Currently waiting email receipt drafts (from memory or persisted storage). */
function getWaitingReceiptDrafts() {
  if (!_emailReceiptDrafts.length) _emailReceiptDrafts = readPersistedEmailReceiptDrafts();
  return _emailReceiptDrafts.filter(d => d && (d._inboxId || d._fromSweep)).slice();
}

/**
 * Automatically attach waiting email receipts when they match an `auto`
 * subscription cleanly from a previously-learned sender at its scheduled price.
 */
async function autoAttachLearnedSubscriptionReceipts() {
  if (!_emailReceiptDrafts.length) _emailReceiptDrafts = readPersistedEmailReceiptDrafts();
  const eligible = findAutoAttachableSubscriptionReceipts({
    receiptDrafts: _emailReceiptDrafts,
    subscriptions: TAX_CENTER.recurring || [],
    expenses: TAX_CENTER.businessExpenses || [],
  });
  if (!eligible.length) return { attached: 0, attachedRefs: [], names: [] };

  const targetDrafts = eligible.map(e => e.draft);
  const counts = await _fileReceiptDrafts(targetDrafts, { fallbackCat: 'Other' });
  const attached = (counts?.attached || 0) + (counts?.countedEarly || 0);
  if (counts?.saved === false || attached <= 0) {
    return { attached: 0, attachedRefs: [], names: [] };
  }
  const stillWaiting = new Set(_emailReceiptDrafts);
  const settled = eligible.filter(e => !stillWaiting.has(e.draft));
  const names = [...new Set(settled.map(e => e.match?.sub?.desc).filter(Boolean))];
  const attachedRefs = settled.map(e => e.draft?.ref || e.draft?.msgId).filter(Boolean);
  if (attached > 0 && names.length) {
    pushAppAlert({
      id: 'subscription-auto-receipts',
      icon: '🧾',
      source: 'Subscriptions',
      title: `Attached ${attached} learned subscription receipt${attached === 1 ? '' : 's'}`,
      detail: `Saved proof automatically for ${names.join(', ')} without counting charges twice.`,
    });
  }
  return { attached, attachedRefs, names };
}

/** The drafted receipts waiting for a person, brought up to date, plus the ledger's duplicate check. */
function reviewableReceiptDrafts({ refresh = true } = {}) {
  if (!_emailReceiptDrafts.length) _emailReceiptDrafts = readPersistedEmailReceiptDrafts();
  // Merging the add-on's queue rewrites saved drafts, so the frequent, read-only
  // callers (the landing page's counts) skip it and only the inbox itself asks.
  if (refresh) loadGmailInboxDrafts();
  _emailReceiptDrafts = filterDismissedReceipts(_filterAlreadyImportedDrafts(_emailReceiptDrafts));
  _emailReceiptDrafts = _emailReceiptDrafts.filter(d => d._inboxId || d._fromSweep);
  const dupIndex = _buildDuplicateExpenseIndex();
  return {
    drafts: _emailReceiptDrafts.slice(),
    isDuplicate: (draft) => _isLikelyDuplicateExpense(draft, dupIndex),
    subscriptionMatch: _subscriptionMatch,
    shippoMatch: _shippoMatchForReview,
  };
}

/** Change one field of a drafted receipt, the way editing it in the table would. */
function editReviewedReceipt(draft, field, value) {
  const target = _findWaitingDraft(draft);
  if (!target) return false;
  delete target._attachError;
  if (field === 'shippoMode') {
    const mode = String(value || '');
    if (mode === 'separate') {
      target.shippoMode = 'separate';
      delete target.shippoTargetRefs;
    } else if (mode === 'attach') {
      target.shippoMode = 'attach';
    } else if (mode === '') {
      delete target.shippoMode;
      delete target.shippoTargetRefs;
    } else {
      return false;
    }
    writePersistedEmailReceiptDrafts(_emailReceiptDrafts);
    return true;
  }
  if (field === 'shippoTargetRefs') {
    const refs = (Array.isArray(value) ? value : String(value || '').split(','))
      .map(v => String(v || '').trim())
      .filter(Boolean);
    if (refs.length) {
      target.shippoMode = 'attach';
      target.shippoTargetRefs = [...new Set(refs)];
    } else {
      delete target.shippoTargetRefs;
      if (target.shippoMode === 'attach') delete target.shippoMode;
    }
    writePersistedEmailReceiptDrafts(_emailReceiptDrafts);
    return true;
  }
  let v = value;
  if (field === 'amount') v = Number(v) || 0;
  if (field === 'currency') v = String(v).toUpperCase();
  if (field === 'date') v = normalizeReceiptDate(v) || v;
  if (field === 'notSubscription') v = v === true || v === 'true';
  if (field === 'subscriptionAmount') {
    // "A separate purchase" is one of the answers to "what this receipt is".
    if (v === 'separate') {
      target.notSubscription = true;
      delete target.subscriptionAmount;
      writePersistedEmailReceiptDrafts(_emailReceiptDrafts);
      return true;
    }
    if (!['keep', 'receipt', 'price'].includes(v)) return false;
  }
  // An answer was given about the subscription it was asked about; a new
  // subscription asks again.
  if (field === 'subscriptionId' && v !== target.subscriptionId) delete target.subscriptionAmount;
  if (field === 'notSubscription' && !v) delete target.subscriptionAmount;
  target[field] = v;
  if (field === 'amount') target.amountUnknown = needsReceiptAmount(target);
  writePersistedEmailReceiptDrafts(_emailReceiptDrafts);
  return true;
}

/** File drafted receipts into the books. Returns what happened, or null if none of them is still waiting. */
async function fileReviewedReceipts(drafts) {
  await ensureReceiptFolderPermission().catch(() => false);
  const waiting = (drafts || []).map(_findWaitingDraft).filter(Boolean);
  if (!waiting.length) return null;
  return _fileReceiptDrafts(waiting, { fallbackCat: 'Other' });
}

/** A plain copy of a waiting receipt, small enough for the assistant's journal: no pictures or files in it. */
function copyOfReceipt(draft) {
  const target = _findWaitingDraft(draft);
  if (!target) return null;
  const light = (v) => (Array.isArray(v) ? v.map(light) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k, x]) => !/base64|dataUrl|selectedAtts/i.test(k) && typeof x !== 'function').map(([k, x]) => [k, light(x)])) : v);
  return JSON.parse(JSON.stringify(light(target)));
}

/** Put a filed or discarded receipt back in the list to review (the assistant's Undo). */
function returnReviewedReceipt(copy, savedFiles = []) {
  if (!_emailReceiptDrafts.length) _emailReceiptDrafts = readPersistedEmailReceiptDrafts();
  forgetDismissedReceipt(copy);
  const { _inboxId, _cloudToDelete: _gone, ...draft } = copy;
  // Its place in the inbox went when it was answered, so it waits here as a found one, under the name it had.
  if (!draft.ref) draft.ref = dismissalKey(copy);
  const waiting = _findWaitingDraft(copy);
  if (waiting) {
    // It never left: only what was filled in for it goes back.
    for (const field of ['vendor', 'description', 'amount', 'amountUnknown', 'currency', 'date', 'category', 'notSubscription', 'shippoMode', 'shippoTargetRefs', 'subscriptionAmount', 'subscriptionId']) {
      if (field in copy) waiting[field] = copy[field]; else delete waiting[field];
    }
  } else _emailReceiptDrafts.unshift({ ...draft, ...(savedFiles.length ? { savedFiles } : {}), _fromSweep: true });
  writePersistedEmailReceiptDrafts(_emailReceiptDrafts);
  updateEmailInboxBadge();
}

/** The bank check's own working, ready without its screen (bank-check.js bankDesk), or null. */
async function openBankDesk() {
  const { bankDesk } = await import('./bank-check.js');
  return (await bankDesk.open({ ...receiptFinderDependencies(), confirm: confirmDialog })) ? bankDesk : null;
}

/**
 * Expenses filed beside a subscription charge for the same payment, so the
 * cost is in the books twice — see findSubscriptionDoubles.
 */
function subscriptionDoubleEntries() {
  return findSubscriptionDoubles(TAX_CENTER.recurring || [], TAX_CENTER.businessExpenses || []);
}

/**
 * Settle one of those: merge the extra expense into the subscription's charge
 * (its receipt moves onto the charge, the extra line goes), or keep the two
 * apart for good. Re-finds the pair from the books first, so a stale screen
 * can never remove an expense that is no longer a copy of anything.
 * Returns false when the pair is gone or the save fails.
 */
async function settleSubscriptionDouble(expenseId, { merge }) {
  const pair = subscriptionDoubleEntries().find(p => String(p.expense.id) === String(expenseId));
  if (!pair) return false;
  const { expense, line, sub } = pair;
  const before = TAX_CENTER.businessExpenses.slice();
  const lineBefore = { ...line };
  if (merge) {
    Object.assign(line, receiptProofFields(line, {
      receipt: expense.receipt,
      receiptFiles: expense.receiptFiles,
      receiptCloudAt: expense.receiptCloudAt,
      emailMsgId: expense.emailMsgId,
      receiptRef: expense.ref && expense.ref.startsWith('receipt-email:') ? expense.ref : '',
      receiptDate: expense.date,
      receiptAmount: expense.origAmount ?? expense.amount,
      receiptCurrency: expense.origCurrency || expense.currency,
    }));
    TAX_CENTER.businessExpenses = TAX_CENTER.businessExpenses.filter(e => e !== expense);
  } else {
    expense.notSubscriptionDouble = sub.id || true;
  }
  if ((await saveTaxCenter()) === false) {
    TAX_CENTER.businessExpenses = before;
    Object.keys(line).forEach(k => { if (!(k in lineBefore)) delete line[k]; });
    Object.assign(line, lineBefore);
    if (!merge) delete expense.notSubscriptionDouble;
    return false;
  }
  if (typeof renderTaxCenter === 'function') renderTaxCenter();
  return true;
}

/** Discard one drafted receipt for good. */
async function discardReviewedReceipt(draft) {
  const target = _findWaitingDraft(draft);
  const i = target ? _emailReceiptDrafts.indexOf(target) : -1;
  if (i < 0) return false;
  await dismissEmailReceiptDraft(i);
  return true;
}

function _updateReviewTabBadge(count) {
  const reviewBadge = $('email-review-tab-badge');
  if (!reviewBadge) return;
  reviewBadge.textContent = count ? String(count) : '';
  reviewBadge.style.display = count ? '' : 'none';
}

function updateEmailInboxBadge() {
  const badge = $('email-inbox-badge');
  const sweepDrafts = (_emailReceiptDrafts || []).filter(d => d._fromSweep).length;
  // A sweep-found draft lives only in memory, so right after a reload — before
  // the next tick repopulates the real drafts — there is nothing in
  // _emailReceiptDrafts to count yet. The persisted pending list from before
  // the reload is the best available stand-in until then: a fault recorded
  // before the last reload is still a fault, painted here the same way
  // renderIntegrationBadges() already does for the health marks.
  const persistedPending = sweepDrafts ? 0 : readReceiptSweepPending().length;
  const n = _emailInboxItems.length + sweepDrafts + persistedPending;
  if (badge) {
    badge.textContent = n ? String(n) : '';
    badge.style.display = n ? '' : 'none';
  }
  _updateReviewTabBadge((_emailReceiptDrafts || []).length || n);
}

// Map an inbox doc to the editable-draft shape the import table expects.
function _inboxItemToDraft(item) {
  return {
    vendor: item.vendor || '',
    description: item.description || item.vendor || 'Email receipt',
    date: normalizeReceiptDate(item.date) || today(),
    amount: Number(item.amount || 0),
    currency: String(item.currency || 'CAD').toUpperCase().slice(0, 3),
    reference: item.reference || '',
    category: EXPENSE_CATEGORIES.includes(item.category)
      ? item.category
      : inferReceiptCategory(item.vendor, item.description),
    sourceSnippet: item.sourceSnippet || '',
    // The hourly check leaves an unread currency blank rather than guessing.
    // The table still needs one, so CAD is shown — but as a low-confidence
    // row, so it is checked before filing.
    confidence: !item.currency && item.source === 'hourly-sweep'
      ? Math.min(0.5, typeof item.confidence === 'number' ? item.confidence : 0.5)
      : (typeof item.confidence === 'number' ? item.confidence : 1),
    include: true,
    // Receipt file(s) the add-on uploaded to Firebase Storage.
    receipt: item.receipt || '',
    receiptUrls: Array.isArray(item.receiptUrls) ? item.receiptUrls : (item.receipt ? [item.receipt] : []),
    msgId: item.msgId || String(item.gmailMessageId || '').replace(/-\d+$/, ''),
    emailSubject: item.emailSubject || '',
    emailFrom: item.emailFrom || '',
    emailDate: item.emailDate || '',
    _inboxId: item._inboxId
  };
}

// A hand-driven review sitting in the table right now — a row that came from
// neither the Gmail add-on's live feed nor the background sweep, so it can
// only be there because the owner ran an extraction herself. Both auto
// sources gate their own live re-render on this, so neither one yanks focus
// or a half-typed edit out from under her.
// Put a hand-run extraction's rows in the table WITHOUT discarding the rows the
// Gmail add-on and the background sweep have waiting (and any edits made to
// them): those stay, and the new rows follow. A freshly-read Gmail row for an
// email the sweep already drafted is dropped, so nothing is listed twice.
// Recomputed from the live list each call, so rows an auto source adds while a
// slow extraction runs are kept too.
function _setManualDrafts(manualDrafts) {
  const waiting = (_emailReceiptDrafts || []).filter(d => d._inboxId || d._fromSweep);
  const waitingRefs = new Set(waiting.filter(d => d.msgId && d.ref).map(d => d.ref));
  const fresh = (manualDrafts || []).filter(d => !(d.msgId && d.ref && waitingRefs.has(d.ref)));
  _emailReceiptDrafts = [...waiting, ...fresh];
  return _emailReceiptDrafts;
}

function _emailDraftsHaveManualReview() {
  return _emailReceiptDrafts.some(d => !d._inboxId && !d._fromSweep);
}

// Fold add-on receipts into the import modal's draft table. A live Firestore
// snapshot calls this on every change to the inbox queue — including while
// the owner is mid-review of a Gemini extraction. This used to unconditionally
// overwrite _emailReceiptDrafts, silently discarding any edits to a batch that
// didn't come from the inbox queue; merging instead of replacing makes that
// destructive case impossible, so the banner that used to defer to it is gone.
function loadGmailInboxDrafts() {
  if (!_emailInboxItems.length) return;
  _emailReceiptDrafts = mergeReceiptDrafts(_emailReceiptDrafts, filterDismissedReceipts(_emailInboxItems.map(_inboxItemToDraft)));
  writePersistedEmailReceiptDrafts(_emailReceiptDrafts);
  if (_emailImportTabVisible() && !_emailDraftsHaveManualReview()) {
    renderEmailReceiptDrafts(_emailReceiptDrafts);
  }
  updateEmailInboxBadge();
}

// Pull the receipt file(s) the Gmail add-on staged in Firebase Storage into the
// local receipts folder — the same place manually-attached email receipts go —
// and return EVERY file's reference, in order: the local:// path for each one
// that landed in the folder, and the cloud URL for any that couldn't (no folder
// connected, a failed download), so no staged file is ever dropped from the
// expense.
//
// The cloud staging copies of the files that did land locally are NOT deleted
// here: they are listed on item._cloudToDelete for the caller to remove once
// the expense that points at the local copies has been saved. Deleting first
// would leave nothing to retry from if that save failed.
async function localizeInboxReceiptFiles(item, meta = null) {
  const urls = (Array.isArray(item.receiptUrls) && item.receiptUrls.length)
    ? item.receiptUrls
    : (item.receipt && /^https?:/i.test(item.receipt) ? [item.receipt] : []);
  if (!urls.length) return [];
  item._cloudToDelete = [];
  if (typeof saveReceiptToLocalFile !== 'function') return urls.slice();

  const downloadedFiles = await Promise.all(urls.map(async (url) => {
    try {
      const res = await fetch(url);
      if (!res.ok) return { url, blob: null };
      const blob = await res.blob();
      // Filename from the Storage object path: …/o/receipts%2Femail-imports%2F<id>%2F<name>?…
      let name = decodeURIComponent((url.split('/o/')[1] || '').split('?')[0] || '').split('/').pop();
      name = (name || 'receipt').replace(/[^a-zA-Z0-9.\-_]/g, '') || 'receipt';
      return { url, blob, name };
    } catch (_) {
      return { url, blob: null };
    }
  }));

  const refs = [];
  for (const dl of downloadedFiles) {
    const { url, blob, name } = dl;
    if (!blob) { refs.push(url); continue; }
    try {
      const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
      const fileMeta = meta ? { ...meta, index: refs.length } : null;
      const local = await saveReceiptToLocalFile(file, 'email-imports', fileMeta);
      if (local) {
        refs.push(local);
        item._cloudToDelete.push(url);
        continue;
      }
    } catch (_) { /* keep the cloud link below */ }
    refs.push(url);
  }
  return refs;
}

function switchEmailImportTab(tab) {
  _activeEmailImportTab = tab;
  const tabReview = $('email-tab-review');
  const tabGmail = $('email-tab-gmail');
  const tabManual = $('email-tab-manual');
  const tabDirect = $('email-tab-direct');
  const panelGmail = $('email-panel-gmail');
  const panelReview = $('email-panel-review');
  const panelManual = $('email-panel-manual');
  const panelDirect = $('email-panel-direct');
  tabReview?.setAttribute('aria-selected', String(tab === 'review'));
  tabGmail?.setAttribute('aria-selected', String(tab === 'gmail'));
  tabManual?.setAttribute('aria-selected', String(tab === 'manual'));
  tabDirect?.setAttribute('aria-selected', String(tab === 'direct'));
  if ($('email-receipt-results')) $('email-receipt-results').hidden = tab !== 'manual' && tab !== 'review';
  if ($('email-bulk-category-bar')) $('email-bulk-category-bar').hidden = tab !== 'manual' && tab !== 'review';
  if ($('email-receipt-scan-btn')) $('email-receipt-scan-btn').hidden = tab !== 'manual' && tab !== 'direct';
  tabReview?.classList.toggle('active', tab === 'review');
  tabGmail?.classList.toggle('active', tab === 'gmail');
  tabManual?.classList.toggle('active', tab === 'manual');
  tabDirect?.classList.toggle('active', tab === 'direct');
  if (panelReview) panelReview.style.display = tab === 'review' ? 'block' : 'none';
  if (panelGmail) panelGmail.style.display = tab === 'gmail' ? 'block' : 'none';
  if (panelManual) panelManual.style.display = tab === 'manual' ? 'block' : 'none';
  if (panelDirect) panelDirect.style.display = tab === 'direct' ? 'block' : 'none';
  if (tab === 'direct' && !$('email-direct-chips')?.childElementCount) renderDirectGmailChips();
  _updateEmailExtractButtonLabel();
}

/** Receipts › Bank check. Loaded on first use: most visits never open it. */
// A charge another page asked to open (a trail link). Picked out once the
// bank screen has loaded, then forgotten.
let _bankFocus = '';
function openBankCheck() {
  const host = $('bank-check-host');
  if (!host) return;
  import('./bank-check.js').then(({ mountBankCheck, focusBankLine, focusBankMonth }) => mountBankCheck(host, {
    ...receiptFinderDependencies(), confirm: confirmDialog,
  }).then(() => {
    if (!_bankFocus) return;
    const id = _bankFocus;
    _bankFocus = '';
    if (/^\d{4}-\d{2}$/.test(id)) { focusBankMonth(id); return; }
    const done = focusBankLine(id);
    if (!done) showToast('That bank charge is no longer on the Bank check.', 'warn');
  })).catch(error => {
    console.error('[bank-check] Could not open', error);
    showToast('Could not open the bank check: ' + error.message, 'err');
  });
}

/** Receipts › Bank check on one charge, from a link on another page. */
function openBankCheckAt(id, month = '') {
  _bankFocus = String(id || month || '');
  switchTab('receipts');
  switchReceiptsSubTab('bank');
  return true;
}

// Single source of truth for the quick-preset chips — this used to be
// copy-pasted into both renderGmailChips and applyGmailPresetQuery, so
// editing one without the other made a chip's label lie about its query.
// Built on the finder's own receipt search: the old queries matched "order"
// and "payment" anywhere, so the list filled with delivery pings, promotions
// and the shop's own sale alerts before the real receipts.
const _RECEIPT_MAIL = `${RECEIPT_QUERY} ${RECEIPT_NOISE}`;
const GMAIL_RECEIPT_PRESETS = [
  { label: 'Past 7 days', query: `newer_than:7d ${_RECEIPT_MAIL}` },
  { label: 'Past 30 days', query: `newer_than:30d ${_RECEIPT_MAIL}` },
  { label: 'Has a PDF or photo', query: `newer_than:90d has:attachment (filename:pdf OR filename:jpg OR filename:jpeg OR filename:png) ${_RECEIPT_MAIL}` },
  { label: 'Invoices & bills', query: `newer_than:1y (invoice OR bill) ${_RECEIPT_MAIL}` },
  { label: 'Shipping costs', query: `newer_than:1y (shipping OR postage OR label OR shippo OR courier) ${RECEIPT_NOISE}` }
];
let _activeGmailPresetIdx = -1;

function renderGmailChips() {
  const chipsContainer = $('email-gmail-chips');
  if (!chipsContainer) return;
  chipsContainer.innerHTML = GMAIL_RECEIPT_PRESETS.map((p, idx) => {
    return `<button type="button" class="filter-chip${idx === _activeGmailPresetIdx ? ' active' : ''}" onclick="applyGmailPresetQuery(${idx})">${escapeHtml(p.label)}</button>`;
  }).join('');
}

function applyGmailPresetQuery(index) {
  const p = GMAIL_RECEIPT_PRESETS[index];
  if (!p) return;
  _activeGmailPresetIdx = index;
  const input = $('email-gmail-search-query');
  if (input) input.value = p.query;
  document.querySelectorAll('#email-gmail-chips .filter-chip').forEach((chip, idx) => {
    chip.classList.toggle('active', idx === index);
  });
  searchGmailEmails();
}

async function searchGmailEmails() {
  if (!hasBackend('gmail', sheetsUrl)) {
    showToast('Connect Google Sheets first to scan Gmail', 'warn');
    return;
  }
  if (!navigator.onLine) {
    showToast('Offline — reconnect to search Gmail. You can still use Paste & Upload.', 'warn');
    return;
  }
  const queryInput = $('email-gmail-search-query');
  const query = (queryInput?.value || '').trim();
  if (!query) {
    showToast('Please enter a search query', 'warn');
    return;
  }

  const btn = $('email-gmail-search-btn');
  const prevBtnText = btn ? btn.textContent : 'Search';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>Searching…';
  }

  const listWrap = $('email-gmail-list-wrap');
  if (listWrap) {
    listWrap.innerHTML = `
      <div style="padding:40px 20px;text-align:center;">
        <div class="spinner" style="width:20px;height:20px;margin-bottom:12px;"></div>
        <div style="font-size:var(--text-sm);color:var(--text3);">Searching Gmail inbox (Apps Script)…</div>
      </div>`;
  }

  // Apps Script reports its own errors as HTTP 200 + {error: ...} — that is a
  // deterministic failure (bad query, stale deployment) and retrying it three
  // times just burns ~3x the wait to show the exact same message. Only an
  // actual transport failure (network drop, 5xx) is worth retrying.
  const MAX_RETRIES = 2;
  let attempt = 0;
  let lastError = null;
  let data = null;

  while (attempt < MAX_RETRIES) {
    attempt++;
    try {
      data = await _gmailAction(
        'listreceiptemails',
        { q: query, limit: 50 },
        'action=listReceiptEmails&limit=50&q=' + encodeURIComponent(query),
      );
      if (!data || !data.ok) {
        const err = new Error(data?.error || 'Server returned failure');
        err.retryable = false;
        throw err;
      }
      break;
    } catch (err) {
      lastError = err;
      data = null;
      console.warn(`[searchGmailEmails] attempt ${attempt}/${MAX_RETRIES} failed:`, err);
      const isNetworkDrop = /failed to fetch|networkerror|load failed/i.test(err.message || '');
      if (attempt < MAX_RETRIES && (err.retryable || isNetworkDrop)) {
        if (listWrap) {
          listWrap.innerHTML = `
            <div style="padding:40px 20px;text-align:center;">
              <div class="spinner" style="width:20px;height:20px;margin-bottom:12px;"></div>
              <div style="font-size:var(--text-sm);color:var(--text3);">Retrying… (${attempt}/${MAX_RETRIES})</div>
            </div>`;
        }
        await new Promise(r => setTimeout(r, 600));
      } else {
        break;
      }
    }
  }

  if (data && data.ok) {
    _gmailEmailsFetched = data.emails || [];
    // Capture which mailbox answered and how much it matched, so the UI can
    // prove the search actually reached Gmail (and which account's Gmail).
    _gmailSearchMeta = {
      account: data.account || '',
      query: data.query || query,
      threadsFound: typeof data.threadsFound === 'number' ? data.threadsFound : null,
      count: typeof data.count === 'number' ? data.count : _gmailEmailsFetched.length,
      skipped: typeof data.skipped === 'number' ? data.skipped : 0,
      skipError: data.skipError || ''
    };
    renderGmailEmailsList();
  } else {
    const msg = (lastError && lastError.message) ? lastError.message : String(lastError || 'Unknown error');
    // A raw "Failed to fetch" means the browser couldn't read a CORS response —
    // almost always an outdated or unauthorized Apps Script deployment rather
    // than a bad query. Point the user at the real fix instead of a vague hint.
    const isNetwork = /failed to fetch|networkerror|load failed|cors/i.test(msg);
    const hint = isCloudRoute('gmail')
      ? 'Check that your Google account is connected under <b>Settings › Cloud services</b> and try again.'
      : isNetwork
        ? 'The legacy script didn\'t return a readable response. Re-deploy the latest code from <b>Settings › Google Sheet</b> as a Web App (Execute as: <b>Me</b> · Who has access: <b>Anyone</b>) and authorize Gmail access when prompted, then try again.'
        : 'Check that the legacy Web App URL is correct and the latest code is deployed.';
    if (listWrap) {
      listWrap.innerHTML = `
        <div class="empty-state" style="padding:20px;color:var(--red);">
          ❌ Search failed: ${escapeHtml(msg)}<br>
          <span style="font-size:var(--text-xs);color:var(--text3);margin-top:6px;display:block;">${hint}</span>
        </div>`;
    }
    showToast(isCloudRoute('gmail') ? 'Gmail search failed — check Cloud services' : (isNetwork ? 'Gmail search failed: re-deploy legacy script' : 'Gmail search failed'), 'err');
  }

  if (btn) {
    btn.disabled = false;
    btn.textContent = prevBtnText;
  }
}

function renderGmailEmailsList() {
  const listWrap = $('email-gmail-list-wrap');
  if (!listWrap) return;
  if (!_gmailEmailsFetched.length) {
    const meta = _gmailSearchMeta || {};
    const acct = meta.account ? escapeHtml(meta.account) : '';
    // Gmail matched threads but every one failed to read — an Apps Script
    // problem (usually a stale deployment), not an empty mailbox. Say so,
    // with the real error, instead of the misleading "no emails matched".
    const allSkipped = typeof meta.threadsFound === 'number' && meta.threadsFound > 0;
    const acctLine = allSkipped
      ? `Gmail matched <b>${meta.threadsFound}</b> conversation${meta.threadsFound > 1 ? 's' : ''}${acct ? ` in <b>${acct}</b>` : ''}, but none could be read.`
      : (acct
        ? `Searched the Gmail account <b>${acct}</b> — no emails matched.`
        : 'No matching emails found.');
    const hint = allSkipped
      ? (isCloudRoute('gmail')
        ? `Cloud Gmail hit an error on every email — check <b>Settings › Cloud services</b> and reconnect Google if needed.${meta.skipError ? `<br>Error: <code>${escapeHtml(meta.skipError)}</code>` : ''}`
        : `The legacy script hit an error on every email — copy the latest code from <b>Settings › Google Sheet › Legacy Apps Script setup &amp; code</b> and deploy a new version.${meta.skipError ? `<br>Error: <code>${escapeHtml(meta.skipError)}</code>` : ''}`)
      : (isCloudRoute('gmail')
        ? `If your receipts are in a different Google account, reconnect it in <b>Settings › Cloud services</b>.
          Otherwise widen the window (try the <b>Past 30 Days</b> chip) or simplify the query.`
        : `If your receipts are in a different Google account, re-deploy the legacy script from that account.
          Otherwise widen the window (try the <b>Past 30 Days</b> chip) or simplify the query.`);
    const q = meta.query ? escapeHtml(meta.query) : '';
    listWrap.innerHTML = `
      <div class="empty-state" style="padding:26px 20px;font-size:var(--text-sm);color:var(--text3);text-align:center;line-height:1.6;">
        <span style="font-size:24px;display:block;margin-bottom:8px;">📭</span>
        ${acctLine}
        <span style="font-size:var(--text-xs);display:block;margin-top:8px;">${hint}</span>
        ${q ? `<code style="font-size:var(--text-2xs);display:block;margin-top:8px;word-break:break-all;">${q}</code>` : ''}
      </div>`;
    return;
  }

  const importedMsgIds = new Set(
    (TAX_CENTER.businessExpenses || []).map(e => e.emailMsgId).filter(Boolean)
  );

  const esc = escapeHtml;
  // One card per email, not a fixed-column table row. The table put every
  // action into a 74px track and clipped anything wider — the Preview button
  // lost its last 14px on every row — and it forced subject and snippet onto
  // one truncated line each. A card lets the action size itself and gives the
  // text two lines to breathe.
  const rowsHtml = _gmailEmailsFetched.map((email) => {
    const dateStr = formatEmailDate(GMAIL_DATE_FMT, email.date);
    const attNames = Array.isArray(email.attachmentNames) ? email.attachmentNames : [];
    const attachmentBadge = email.hasAttachments
      ? `<span class="pill gray email-card-att" title="${esc(attNames.join(', ')) || 'Attachments'}">📎 ${email.attachmentCount}</span>`
      : '';

    const fromParts = (email.from || '').match(/^(.*?)\s*<.*>$/);
    const cleanFrom = fromParts ? fromParts[1].replace(/['"]/g, '').trim() : (email.from || 'Unknown');
    const isChecked = _gmailSelectedIds.has(email.id);
    const isImported = importedMsgIds.has(email.id);
    const subject = email.subject || '(No subject)';

    return `
      <li class="email-card${isChecked ? ' selected' : ''}" id="email-row-${email.id}">
        <div class="email-card-main">
          <label class="email-card-check" title="Select this email">
            <input type="checkbox" class="gmail-email-cb" data-msg-id="${email.id}" ${isChecked ? 'checked' : ''}
              aria-label="Select email: ${esc(subject)}"
              onchange="toggleEmailRowSelection(${jsArg(email.id)}, this.checked)">
          </label>
          <div class="email-card-body">
            <div class="email-card-meta">
              <span class="email-sender" title="${esc(email.from || '')}">${esc(cleanFrom)}</span>
              <span class="email-card-date">${esc(dateStr)}</span>
              ${isImported ? '<span class="pill green email-card-imported">✓ imported</span>' : ''}
            </div>
            <div class="email-subject">${esc(subject)}</div>
            ${email.snippet ? `<div class="email-snippet">${esc(email.snippet)}</div>` : ''}
          </div>
          <div class="email-card-actions">
            ${attachmentBadge}
            <button type="button" class="btn sm email-preview-btn" id="email-preview-btn-${email.id}"
              onclick="toggleEmailPreview(${jsArg(email.id)})">Preview</button>
          </div>
        </div>
        <div class="email-card-preview" id="email-preview-row-${email.id}" style="display:none;">
          <div class="email-preview-drawer" id="email-preview-drawer-${email.id}">
            <!-- populated dynamically -->
          </div>
        </div>
      </li>
    `;
  }).join('');

  const meta = _gmailSearchMeta || {};
  const shown = _gmailEmailsFetched.length;
  const moreNote = (typeof meta.threadsFound === 'number' && meta.threadsFound > shown) ? ` of ${meta.threadsFound} matched` : '';
  const skippedNote = meta.skipped ? ` · ${meta.skipped} unreadable` : '';
  const allSelected = shown > 0 && _gmailEmailsFetched.every(e => _gmailSelectedIds.has(e.id));
  const metaHeader = `
    <div class="email-list-meta-header">
      <label class="email-select-all" title="Select every email in this list">
        <input type="checkbox" id="gmail-email-select-all" ${allSelected ? 'checked' : ''} onchange="toggleAllGmailSelections(this.checked)">
        <span>Select all</span>
      </label>
      <span class="email-list-meta-count">
        <span class="email-list-meta-account">✓ ${meta.account ? `<b>${escapeHtml(meta.account)}</b>` : 'Gmail'}</span>
        <span class="email-list-meta-tally">${shown} shown${moreNote}${skippedNote}</span>
      </span>
      <button type="button" class="btn sm" onclick="searchGmailEmails()" title="Re-run this search to catch anything new">↻ Refresh</button>
    </div>`;

  // Preserve scroll position across the rebuild — otherwise every checkbox
  // click that triggers a re-render (there are none today, but future ones)
  // and every re-search jumps back to row 1.
  const prevScroll = listWrap.scrollTop;

  listWrap.innerHTML = `
    ${metaHeader}
    <ul class="email-card-list" id="email-card-list">
      ${rowsHtml}
    </ul>
  `;

  // Fitts's law: the whole card is the selection target, not just a 14px
  // checkbox. Delegated so it survives every re-render, and it stands aside
  // for the controls inside the card (Preview, the checkbox itself, links in
  // an open drawer) and for anyone selecting text to copy an order number.
  const cardList = $('email-card-list');
  if (cardList) {
    cardList.addEventListener('click', (ev) => {
      if (ev.target.closest('button, a, input, label, .email-card-preview')) return;
      if (String(window.getSelection?.() || '').length) return;
      const card = ev.target.closest('.email-card');
      const cb = card?.querySelector('.gmail-email-cb');
      if (!cb) return;
      cb.checked = !cb.checked;
      toggleEmailRowSelection(cb.getAttribute('data-msg-id'), cb.checked);
    });
  }
  listWrap.scrollTop = prevScroll;
  _updateEmailExtractButtonLabel();
}

function toggleEmailRowSelection(msgId, isChecked) {
  _applyEmailRowSelection(msgId, isChecked);
  _syncGmailSelectAllBox();
  _updateEmailExtractButtonLabel();
}

// The per-row half of a selection change, without the two list-wide passes.
// Bulk callers do the whole list first and settle the header once.
function _applyEmailRowSelection(msgId, isChecked) {
  if (isChecked) _gmailSelectedIds.add(msgId);
  else _gmailSelectedIds.delete(msgId);
  const row = $('email-row-' + msgId);
  if (row) row.classList.toggle('selected', isChecked);
  // The row's own checkbox, found through the row rather than a document-wide
  // query: a Gmail message id is opaque, so an attribute selector built from
  // it would break on one stray quote, and scanning every checkbox to find one
  // row made a select-all quadratic.
  const cb = row ? row.querySelector('.gmail-email-cb') : null;
  if (cb) cb.checked = isChecked;
}

// Keeps the header's select-all box honest about the rows below it: ticked
// when every email is selected, indeterminate on a partial selection. Without
// it the box stays ticked after one row is unticked, and the next click on it
// clears the whole list instead of selecting it.
function _syncGmailSelectAllBox() {
  const all = $('gmail-email-select-all');
  if (!all) return;
  const total = _gmailEmailsFetched.length;
  const picked = _gmailEmailsFetched.filter(e => _gmailSelectedIds.has(e.id)).length;
  all.checked = total > 0 && picked === total;
  all.indeterminate = picked > 0 && picked < total;
}

function toggleAllGmailSelections(isChecked) {
  // One pass over the rows, then one header sync and one button update — not
  // a full re-scan of the list per row.
  document.querySelectorAll('.gmail-email-cb').forEach(cb => {
    cb.checked = isChecked;
    _applyEmailRowSelection(cb.getAttribute('data-msg-id'), isChecked);
  });
  _syncGmailSelectAllBox();
  _updateEmailExtractButtonLabel();
}

let _activeDirectGmailPresetIdx = -1;

function renderDirectGmailChips() {
  const chips = $('email-direct-chips');
  if (!chips) return;
  chips.innerHTML = GMAIL_RECEIPT_PRESETS.map((preset, index) => `
    <button type="button" class="filter-chip${index === _activeDirectGmailPresetIdx ? ' active' : ''}" aria-pressed="${index === _activeDirectGmailPresetIdx}" onclick="applyDirectGmailPresetQuery(${index})">
      ${escapeHtml(preset.label)}
    </button>`).join('');
}

function applyDirectGmailPresetQuery(index) {
  const preset = GMAIL_RECEIPT_PRESETS[index];
  if (!preset) return;
  // A chip narrows whatever is typed in the box rather than overwriting it
  // with raw Gmail syntax; clicking the chosen one again turns it off.
  _activeDirectGmailPresetIdx = _activeDirectGmailPresetIdx === index ? -1 : index;
  renderDirectGmailChips();
  searchDirectGmailEmails();
}

// What is typed, narrowed by the chosen chip. With nothing at all, the past
// month of receipt-shaped mail — the same default a blank finder search uses.
function _directGmailQuery() {
  const typed = ($('email-direct-search-query')?.value || '').trim();
  const preset = GMAIL_RECEIPT_PRESETS[_activeDirectGmailPresetIdx];
  if (preset) return [typed, preset.query].filter(Boolean).join(' ');
  return typed ? `${typed} ${RECEIPT_NOISE}` : GMAIL_RECEIPT_PRESETS[1].query;
}

// Said in the list itself, where the owner is looking — a toast alone left the
// list showing its "pick the emails" invitation as though nothing went wrong.
function _directGmailNotice(icon, title, sub) {
  const list = $('email-direct-list-wrap');
  if (list) list.innerHTML = `<div class="email-zero-state"><div class="email-zero-state-icon" aria-hidden="true">${icon}</div><div class="email-zero-state-title">${escapeHtml(title)}</div><div class="email-zero-state-sub">${escapeHtml(sub)}</div></div>`;
}

async function searchDirectGmailEmails() {
  if (!hasBackend('gmail', sheetsUrl)) {
    _directGmailNotice('🔌', 'Connect your Google Sheet first', 'This tab reads Gmail through the same Google script that keeps your sheet in sync. Set it up once in the “Connect your Google Sheet” tab.');
    return;
  }
  if (!navigator.onLine) {
    _directGmailNotice('📴', 'You are offline', 'Gmail can only be searched with a connection. Anything already saved is still in your expenses.');
    return;
  }
  const query = _directGmailQuery();

  const btn = $('email-direct-search-btn');
  const list = $('email-direct-list-wrap');
  const label = btn?.textContent || 'Search Gmail';
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Searching…'; }
  if (list) list.innerHTML = '<div class="email-zero-state"><div class="spinner"></div><div class="email-zero-state-sub">Reading your Gmail search…</div></div>';

  try {
    const data = await _gmailAction(
      'listreceiptemails',
      { q: query, limit: 50 },
      'action=listReceiptEmails&limit=50&q=' + encodeURIComponent(query),
    );
    if (!data?.ok) throw new Error(data?.error || 'Gmail search failed');
    _directGmailEmailsFetched = data.emails || [];
    _directGmailSearchMeta = {
      account: data.account || '',
      threadsFound: typeof data.threadsFound === 'number' ? data.threadsFound : null,
      count: typeof data.count === 'number' ? data.count : _directGmailEmailsFetched.length
    };
    renderDirectGmailEmailsList();
  } catch (error) {
    console.error('[searchDirectGmailEmails]', error);
    _directGmailNotice('⚠️', 'Gmail could not be searched', `${error.message || String(error)} — try again in a moment.`);
    showToast('Gmail search failed', 'err');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = label; }
  }
}

function _directGmailVendor(email) {
  const from = String(email?.from || '');
  const named = from.match(/^(.*?)\s*<.*>$/)?.[1]?.replace(/["']/g, '').trim();
  return named || from || 'Email receipt';
}

function renderDirectGmailEmailsList() {
  const list = $('email-direct-list-wrap');
  if (!list) return;
  if (!_directGmailEmailsFetched.length) {
    const account = _directGmailSearchMeta?.account ? ` in ${escapeHtml(_directGmailSearchMeta.account)}` : '';
    list.innerHTML = `<div class="email-zero-state"><div class="email-zero-state-icon">📭</div><div class="email-zero-state-title">No emails matched</div><div class="email-zero-state-sub">Try a wider search${account}, such as “receipt” or “invoice”.</div></div>`;
    return;
  }

  const imported = new Set((TAX_CENTER.businessExpenses || []).map(expense => expense.emailMsgId).filter(Boolean));
  const allSelected = _directGmailEmailsFetched.every(email => _directGmailSelectedIds.has(email.id));
  const rows = _directGmailEmailsFetched.map(email => {
    const selected = _directGmailSelectedIds.has(email.id);
    const date = email.date ? formatEmailDate(DIRECT_GMAIL_DATE_FMT, email.date) : 'Date unavailable';
    const subject = email.subject || '(No subject)';
    return `<li class="email-card${selected ? ' selected' : ''}" id="direct-email-row-${email.id}">
      <div class="email-card-main">
        <label class="email-card-check" title="Select this email to archive">
          <input type="checkbox" class="direct-gmail-email-cb" data-msg-id="${email.id}" ${selected ? 'checked' : ''} aria-label="Archive email: ${escapeHtml(subject)}" onchange="toggleDirectGmailSelection(${jsArg(email.id)}, this.checked)">
        </label>
        <div class="email-card-body">
          <div class="email-card-meta"><span class="email-sender" title="${escapeHtml(email.from || '')}">${escapeHtml(_directGmailVendor(email))}</span><span class="email-card-date">${escapeHtml(date)}</span>${imported.has(email.id) ? '<span class="pill green email-card-imported">✓ imported</span>' : ''}</div>
          <div class="email-subject">${escapeHtml(subject)}</div>
          ${email.snippet ? `<div class="email-snippet">${escapeHtml(email.snippet)}</div>` : ''}
        </div>
        <div class="email-card-actions">${email.hasAttachments ? `<span class="pill gray email-card-att">📎 ${Number(email.attachmentCount) || ''}</span>` : ''}<button type="button" class="btn sm email-preview-btn" id="direct-email-preview-btn-${email.id}" onclick="toggleDirectEmailPreview(${jsArg(email.id)})">Preview</button></div>
      </div>
      <div class="email-card-preview" id="direct-email-preview-row-${email.id}" style="display:none;"><div class="email-preview-drawer" id="direct-email-preview-drawer-${email.id}"></div></div>
    </li>`;
  }).join('');
  const account = _directGmailSearchMeta?.account ? `<b>${escapeHtml(_directGmailSearchMeta.account)}</b>` : 'Gmail';
  list.innerHTML = `<div class="email-list-meta-header"><label class="email-select-all"><input type="checkbox" id="direct-gmail-select-all" ${allSelected ? 'checked' : ''} onchange="toggleAllDirectGmailSelections(this.checked)"><span>Select all</span></label><span class="email-list-meta-count"><span class="email-list-meta-account">✓ ${account}</span><span class="email-list-meta-tally">${_directGmailEmailsFetched.length} shown</span></span><button type="button" class="btn sm" onclick="searchDirectGmailEmails()">↻ Refresh</button></div><ul class="email-card-list">${rows}</ul>`;
  _updateEmailExtractButtonLabel();
}

function toggleDirectGmailSelection(msgId, selected) {
  if (selected) _directGmailSelectedIds.add(msgId);
  else _directGmailSelectedIds.delete(msgId);
  const row = $('direct-email-row-' + msgId);
  if (row) row.classList.toggle('selected', selected);
  const all = $('direct-gmail-select-all');
  if (all) {
    const count = _directGmailEmailsFetched.filter(email => _directGmailSelectedIds.has(email.id)).length;
    all.checked = count === _directGmailEmailsFetched.length;
    all.indeterminate = count > 0 && count < _directGmailEmailsFetched.length;
  }
  _updateEmailExtractButtonLabel();
}

function toggleAllDirectGmailSelections(selected) {
  _directGmailEmailsFetched.forEach(email => {
    if (selected) _directGmailSelectedIds.add(email.id);
    else _directGmailSelectedIds.delete(email.id);
  });
  renderDirectGmailEmailsList();
}

async function toggleDirectEmailPreview(msgId) {
  const row = $('direct-email-preview-row-' + msgId);
  const btn = $('direct-email-preview-btn-' + msgId);
  const drawer = $('direct-email-preview-drawer-' + msgId);
  if (!row || !btn || !drawer) return;
  if (row.style.display !== 'none') { row.style.display = 'none'; btn.textContent = 'Preview'; return; }
  row.style.display = '';
  btn.textContent = 'Close';
  drawer.innerHTML = '<div style="padding:var(--space-4);text-align:center;"><span class="spinner"></span></div>';
  try {
    const email = await _fetchEmailContent(msgId);
    const body = escapeHtml(String(email.body || '')).slice(0, 4000).replace(/\n/g, '<br>');
    const attachmentCount = (email.fileParts || []).length;
    drawer.innerHTML = `<div class="email-preview-body">${body || 'No email body available.'}</div><div style="margin-top:var(--space-2);font-size:var(--text-xs);color:var(--content-muted);">${attachmentCount ? `📎 ${attachmentCount} attachment${attachmentCount === 1 ? '' : 's'} will be archived with this email.` : 'This email will be archived as a receipt record.'}</div>`;
  } catch (error) {
    drawer.innerHTML = `<div style="padding:var(--space-3);color:var(--red);">Could not load this email: ${escapeHtml(error.message || String(error))}</div>`;
  }
}

// Keeps the shared footer button honest about which tab's data it will act
// on and how many emails are selected, instead of a static "Extract drafts"
// that silently no-ops if the user is looking at the wrong tab.
function _updateEmailExtractButtonLabel() {
  const btn = $('email-receipt-scan-btn');
  if (!btn) return;
  if (_activeEmailImportTab === 'gmail') {
    const n = _gmailSelectedIds.size;
    btn.textContent = n ? `✨ Extract from ${n} email${n > 1 ? 's' : ''}` : '✨ Select emails to extract';
    btn.disabled = !n;
  } else if (_activeEmailImportTab === 'direct') {
    const n = _directGmailSelectedIds.size;
    btn.textContent = n ? `Archive ${n} email${n === 1 ? '' : 's'} without AI` : 'Select emails to archive';
    btn.disabled = !n;
  } else {
    const pasted = ($('email-receipt-source')?.value || '').trim();
    const files = ($('email-receipt-files')?.files || []).length;
    const what = [files ? `${files} file${files === 1 ? '' : 's'}` : '', pasted ? 'the pasted text' : ''].filter(Boolean).join(' and ');
    btn.textContent = what ? `✨ Read ${what} with AI` : '✨ Paste text or add a file first';
    btn.disabled = !pasted && !files;
  }
}

function handleEmailImportPrimaryAction() {
  if (_activeEmailImportTab === 'direct') return importDirectGmailEmails();
  return extractReceiptsFromEmailText();
}

async function toggleEmailPreview(msgId) {
  const row = $('email-preview-row-' + msgId);
  const btn = $('email-preview-btn-' + msgId);
  if (!row || !btn) return;

  const isVisible = row.style.display !== 'none';
  if (isVisible) {
    row.style.display = 'none';
    btn.textContent = 'Preview';
  } else {
    row.style.display = '';
    btn.textContent = 'Close';

    const drawer = $('email-preview-drawer-' + msgId);
    if (drawer && !_emailContentCache[msgId]) {
      drawer.innerHTML = `
        <div style="padding:16px;text-align:center;">
          <div class="spinner" style="width:14px;height:14px;margin-bottom:6px;"></div>
          <div style="font-size:var(--text-xs);color:var(--text3);">Fetching email contents &amp; attachments…</div>
        </div>`;

      try {
        const data = await _gmailAction(
          'getemailcontent',
          { id: msgId },
          'action=getEmailContent&id=' + msgId,
        );
        if (!data || !data.ok) throw new Error(data.error || 'Failed to fetch content');

        _emailContentCache[msgId] = data.email;
        renderEmailPreviewContent(msgId, drawer);
      } catch (err) {
        console.error('[toggleEmailPreview]', err);
        drawer.innerHTML = `<div style="padding:12px;color:var(--red);font-size:var(--text-xs);">Error loading content: ${escapeHtml(err.message || err)}</div>`;
      }
    } else if (drawer) {
      renderEmailPreviewContent(msgId, drawer);
    }
  }
}

// Build a self-contained HTML receipt from an email that has no file
// attachment (e.g. an emailed HTML receipt like Anthropic/Stripe). Saving
// this means every imported expense gets a locally-viewable receipt in the
// ledger instead of showing "Missing".
function _emailBodyToReceiptFile(email, item) {
  const subject = email.subject || item.description || item.vendor || 'Email receipt';
  const meta = [
    email.from ? `From: ${email.from}` : '',
    email.date ? `Date: ${email.date}` : '',
    item.reference ? `Reference: ${item.reference}` : ''
  ].filter(Boolean).map(escapeHtml).join('<br>');
  const bodyHtml = escapeHtml(email.body || '').replace(/\n/g, '<br>');
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title>
<style>body{font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;max-width:720px;margin:24px auto;padding:0 18px;color:#1a1a1a;line-height:1.5;}
h1{font-size:18px;margin:0 0 4px;}.meta{color:#666;font-size:12px;margin-bottom:18px;border-bottom:1px solid #ddd;padding-bottom:12px;}
.body{font-size:13px;white-space:normal;}</style></head>
<body><h1>${escapeHtml(subject)}</h1><div class="meta">${meta}</div><div class="body">${bodyHtml}</div></body></html>`;
  const nameBase = (item.vendor || subject || 'receipt')
    .replace(/[^a-zA-Z0-9.\-_ ]/g, '').trim().slice(0, 60) || 'receipt';
  return new File([html], `${nameBase}.html`, { type: 'text/html' });
}

// Per-message set of attachment indices the user has explicitly UNticked in
// the preview drawer. The drawer's DOM is destroyed every time it's closed
// and reopened, so without this store, unticking a fat irrelevant PDF and
// reopening the drawer silently re-armed it for the Gemini upload.
let _emailAttExcluded = {};

// Which of an email's PDF/image attachments are selected for scanning/saving.
// The preview drawer's checkboxes only exist once the drawer has been opened
// — so no checkboxes in the DOM means "all attachments", not "none".
// Otherwise the common select → extract flow (which never opens a preview)
// would silently drop every file.
function _selectedFileParts(msgId, email) {
  const all = (email && email.fileParts) || [];
  const boxes = Array.from(document.querySelectorAll(`.email-att-cb-${msgId}`));
  if (boxes.length) {
    return boxes
      .filter(cb => cb.checked)
      .map(cb => all[parseInt(cb.getAttribute('data-idx'))])
      .filter(Boolean);
  }
  const excluded = _emailAttExcluded[msgId];
  if (!excluded || !excluded.size) return all.slice();
  return all.filter((_, idx) => !excluded.has(idx));
}

function renderEmailPreviewContent(msgId, container) {
  const email = _emailContentCache[msgId];
  if (!email || !container) return;

  const esc = escapeHtml;
  const truncatedBody = email.body.length > 2500 ? email.body.substring(0, 2500) + '\n\n[TRUNCATED FOR PREVIEW]' : email.body;
  const excluded = _emailAttExcluded[msgId];

  let attachmentsHtml = '';
  if (email.fileParts && email.fileParts.length) {
    const listItems = email.fileParts.map((f, idx) => {
      const isDoc = f.mime === 'application/pdf';
      const typeLabel = isDoc ? 'PDF Document' : 'Image';
      const icon = isDoc ? '📄' : '🖼️';
      const isChecked = !(excluded && excluded.has(idx));
      return `
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;margin:4px 0;padding:2px 0;">
          <input type="checkbox" class="email-att-cb-${msgId}" data-idx="${idx}" ${isChecked ? 'checked' : ''} onchange="_setEmailAttExcluded(${jsArg(msgId)}, ${idx}, !this.checked)" style="width:14px;height:14px;">
          <span style="font-family:var(--font-mono);font-size:var(--text-xs);">${icon} ${esc(f.name)} <span style="opacity:.6;font-size:var(--text-2xs);">(${typeLabel})</span></span>
        </label>
      `;
    }).join('');

    attachmentsHtml = `
      <div style="margin-top:10px;border-top:var(--stroke-hair) dashed var(--border);padding-top:8px;">
        <div style="font-weight:700;font-size:var(--text-xs);margin-bottom:6px;color:var(--text2);">Include attachments in AI Scan (${email.fileParts.length}):</div>
        <div style="background:var(--surface-card);padding:6px 12px;border:var(--stroke-hair) solid var(--border2);border-radius:var(--r);max-height:100px;overflow-y:auto;">
          ${listItems}
        </div>
      </div>
    `;
  } else {
    attachmentsHtml = `<div style="margin-top:6px;font-size:var(--text-2xs);color:var(--text3);font-style:italic;">No PDF or image attachments found.</div>`;
  }

  container.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:4px;">
      <div style="font-weight:700;font-size:var(--text-xs);color:var(--text2);margin-bottom:4px;">Email Body Preview:</div>
      <div class="email-preview-body">${esc(truncatedBody)}</div>
      ${attachmentsHtml}
    </div>
  `;
}

function _setEmailAttExcluded(msgId, idx, isExcluded) {
  if (!_emailAttExcluded[msgId]) _emailAttExcluded[msgId] = new Set();
  if (isExcluded) _emailAttExcluded[msgId].add(idx);
  else _emailAttExcluded[msgId].delete(idx);
}


// Above this serialized size, don't probe the fallback chain — re-uploading
// megabytes to guess at a model costs far more than surfacing the error.
const GEMINI_SINGLE_ATTEMPT_BYTES = 2_000_000;

// Flash models reason before answering, and on this job that reasoning is pure
// latency: one receipt, a fixed schema, nothing to work out beyond reading what
// is printed on the paper. Capping it is the single biggest cut to scan time.
// Pulling apart a whole email thread is a real judgement call — how many
// receipts are in here, which figures belong together — so that path keeps a
// small allowance rather than none.
const GEMINI_THINKING_READ = 0;
const GEMINI_THINKING_SORT = 512;

// How the thinking control is spelled, cheapest-first, ending in not asking at
// all. Model families disagree: some take a token budget, some take a named
// level, and one handed a spelling it does not know rejects the WHOLE request
// with a bare "Request contains an invalid argument" that names no field — so
// there is nothing in the error to match on and no way to tell the shapes apart
// except by trying. 'off' is last and always valid: it is the request shape
// that predates any of this.
const GEMINI_THINKING_MODES = ['budget', 'level', 'off'];

// What each model turned out to accept, as an index into the list above.
// Learned once and reused, so the probing costs a round-trip on the first scan
// of a session rather than on every scan.
const _geminiThinkingMode = new Map();

// The fragment of generationConfig that carries the control, or null for 'off'.
//
// The number-shaped request also keeps its temperature. Only Gemini 2.x reads
// either: Google's guide for Gemini 3 and later says to drop both, the API
// ignores temperature on those models today, and it has said a future release
// will refuse it outright.
function _geminiThinkingPatch(mode, budget) {
  if (mode === 'budget') return { temperature: 0.1, thinking_config: { thinking_budget: budget } };
  // 'low' rather than a budget-derived guess: it is the one named level every
  // family that uses names accepts, and it is still far below the default.
  if (mode === 'level') return { thinking_config: { thinking_level: 'low' } };
  return null;
}

// All app receipt readers use Gemini first, then the saved OpenRouter backup.
// Accepts Gemini-style `parts` (e.g. `{ text }` and `{ inline_data: { mime_type, data } }`).
// Runs directly from the browser using the publisher's saved keys.
//
// When Google is asked and when the backup takes over is decided once, for
// every AI caller, by askGeminiOrBackup in gemini-quota.js — including skipping
// straight to the backup once Google's allowance is known to be spent, instead
// of paying three refused requests and a few seconds of backoff on every
// receipt in a batch. What stays here is how a receipt failure is worded.
async function _callAiForReceipts(apiKey, parts, opts = {}) {
  if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  if (vertexOn(TAX_CENTER.settings) && !opts.withoutVertex) {
    try {
      return await runVertexRead({
        ...opts,
        parts,
        model: TAX_CENTER.settings.vertexModel,
        location: TAX_CENTER.settings.vertexLocation,
        pdfFallback: TAX_CENTER.settings.vertexPdfFallback !== false,
      });
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      throw Object.assign(new Error(friendlyVertexError(error)), {
        __alreadyFriendly: true,
        __viaVertex: true,
        status: error?.status || 0,
        ...(error?.aiOff ? { aiOff: true, systemic: error.systemic } : {}),
      });
    }
  }
  if (TAX_CENTER.settings?.claudeOn === true && !opts.withoutClaude) return _callAiWithClaude(apiKey, parts, opts);
  const key = TAX_CENTER.settings?.openRouterKey?.trim();
  if (!apiKey && !key) throw new Error('Add a Gemini or OpenRouter key in Settings › AI and receipts');
  return askGeminiOrBackup({
    google: apiKey ? () => _callGeminiForReceipts(apiKey, parts, opts) : null,
    backup: key
      ? () => runOpenRouterRead({ ...opts, parts, apiKey: key,
        model: TAX_CENTER.settings?.openRouterModel?.trim() || 'openrouter/free' })
      : null,
    bothFailed: (error, { googleError, skipped }) => {
      // Why Google's reader did not produce the answer, kept so that when the
      // backup fails too the screen can name BOTH reasons. Showing only the
      // backup's error left the publisher unable to tell a spent allowance
      // from a rejected key on the side that normally does the work.
      const googleWhy = googleError
        ? _friendlyScanError(googleError)
        : (skipped ? 'its free allowance is used up for now, so the backup was tried first' : '');
      // The status travels with the friendly wording so the Gmail finder can
      // tell a refused key (stop the scan) from one email that failed to read.
      const backupWhy = `OpenRouter: ${friendlyOpenRouterError(error)}`;
      const trimmed = text => String(text).replace(/[.\s]+$/, '');
      return Object.assign(new Error(googleWhy ? `Google: ${trimmed(googleWhy)}. ${backupWhy}` : backupWhy),
        // classifyAs keeps the stop-the-scan decision on the backup's own
        // wording: Google's text is there to be read, not to change what
        // counts as fatal.
        { __alreadyFriendly: true, status: error?.status, classifyAs: backupWhy });
    },
  });
}

// Claude switched on (Settings › AI and receipts; it runs through the website,
// on prepaid credits only): it reads first when the publisher chose that,
// otherwise only when Gemini and OpenRouter can't. The Gemini-then-OpenRouter
// path above runs unchanged as "the others".
function _callAiWithClaude(apiKey, parts, opts) {
  const hasOthers = !!(apiKey || TAX_CENTER.settings?.openRouterKey?.trim());
  return withClaude({
    claude: () => runClaudeRead({ ...opts, parts }),
    others: hasOthers ? () => _callAiForReceipts(apiKey, parts, { ...opts, withoutClaude: true }) : null,
    claudeFirst: TAX_CENTER.settings?.claudeFirst === true,
  });
}

// The receipt-shaped half of a Gemini read: one JSON answer against a schema,
// thinking switched down, serialised once however many models or retries it
// takes. Walking the model chain, the shared pause, stepping past a model this
// key cannot use and stopping on a dead key all happen in askGemini
// (gemini-quota.js) — the same code the assistant uses.
async function _callGeminiForReceipts(apiKey, parts, opts = {}) {
  const {
    signal,
    schema,
    maxOutputTokens = 8192,
    thinkingBudget = GEMINI_THINKING_READ
  } = opts;

  // Serialize ONCE. This used to sit inside the per-attempt closure, so each
  // model and each retry re-stringified and re-uploaded the entire body.
  const generationConfig = {
    response_mime_type: 'application/json',
    maxOutputTokens
  };
  if (schema) generationConfig.response_schema = schema;
  // Each spelling is stringified only when a model actually needs it —
  // otherwise this would re-serialize the same multi-megabyte payload two more
  // times on every single scan.
  const bodyCache = new Map();
  const bodyFor = (mode) => {
    if (!bodyCache.has(mode)) {
      const patch = _geminiThinkingPatch(mode, thinkingBudget);
      bodyCache.set(mode, JSON.stringify({
        contents: [{ parts }],
        generationConfig: patch ? { ...generationConfig, ...patch } : generationConfig
      }));
    }
    return bodyCache.get(mode);
  };

  return askGemini(apiKey, {
    signal,
    body: (_model, step) => bodyFor(GEMINI_THINKING_MODES[step]),
    // Step down the thinking control until the model stops objecting. The
    // last rung (no control at all) is the request shape that worked before
    // any of this existed, so a speed setting can never be what stops a
    // receipt being read. Only a rung that worked is remembered.
    ladder: {
      // Which spelling a model is asked in first: what it accepted before,
      // else the named level for Gemini 3 and later, else the number.
      first: (model) => _geminiThinkingMode.get(model)
        ?? (geminiUsesThinkingLevel(model) ? GEMINI_THINKING_MODES.indexOf('level') : 0),
      last: GEMINI_THINKING_MODES.length - 1,
      worked: (model, step) => _geminiThinkingMode.set(model, step),
    },
    // A big upload gets one real attempt. A model that Google refuses outright
    // (see geminiModelRefused) does not use it up: that answer comes back
    // before any reading happens, and is remembered for the rest of the session.
    singleAttemptBytes: GEMINI_SINGLE_ATTEMPT_BYTES,
    read: (cand, model, finish) => {
      // Newer flash models emit a thought part first. Reading only
      // parts[0].text made a perfectly good answer look like a failure and
      // escalated to the next model — another full upload.
      const text = (cand?.content?.parts || [])
        .filter(p => p && p.text && !p.thought)
        .map(p => p.text)
        .join('')
        .trim();
      return text ? { text, truncated: finish === 'MAX_TOKENS', model } : null;
    },
  });
}

// Structured output beats prompt rules: `enum` stops a near-miss category like
// "Software" from being silently rerouted to Other, and NUMBER stops
// Number("1,234.56") -> NaN from silently dropping the row.
const RECEIPT_EXTRACTION_SCHEMA = {
  type: 'OBJECT',
  properties: {
    receipts: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          sourceSnippet: { type: 'STRING' },
          vendor: { type: 'STRING' },
          date: { type: 'STRING' },
          amount: { type: 'NUMBER' },
          currency: { type: 'STRING' },
          description: { type: 'STRING' },
          reference: { type: 'STRING' },
          category: { type: 'STRING', enum: EXPENSE_CATEGORIES },
          confidence: { type: 'NUMBER' }
        },
        required: ['vendor', 'date', 'amount', 'currency', 'category']
      }
    }
  },
  required: ['receipts']
};

// ── AI RECEIPT SCAN (single attached file → expense form)
// The two "✨ AI Scan" buttons used to be near-duplicate functions that read a
// phone photo straight to base64, asked for JSON in prose, then poked raw
// strings into strict `number`/`date` inputs. Everything below exists to fix
// one of those three steps.

// A phone capture is 4–12 MB and base64 adds ~33% on top, so the upload was
// the bulk of every scan's wall time — and anything over
// GEMINI_SINGLE_ATTEMPT_BYTES silently forfeited the model fallback chain too.
// 1600px on the long edge keeps receipt text comfortably legible for OCR while
// typically taking a 6 MB capture under 400 KB.
const RECEIPT_SCAN_MAX_EDGE = 1600;
// A till receipt is a long ribbon: capping its 4000px length at the long edge
// takes the printed text down with it, and a scan of unreadable 6px type costs
// the same as a good one. Hold the narrow side at a legible width instead and
// let the strip stay tall.
const RECEIPT_SCAN_MIN_SHORT_EDGE = 1000;
// The ceiling that keeps the rule above from ever producing a monster: a very
// long, very wide scan is downscaled on total area regardless.
const RECEIPT_SCAN_MAX_PIXELS = 4_000_000;
const RECEIPT_SCAN_JPEG_QUALITY = 0.82;
// Under this, re-encoding costs more time than the smaller upload saves.
const RECEIPT_SCAN_SKIP_DOWNSCALE_BYTES = 220_000;
// A scan that never settles left the button reading "Scanning..." forever.
const RECEIPT_SCAN_TIMEOUT_MS = 45_000;

const RECEIPT_MIME_BY_EXT = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  gif: 'image/gif', heic: 'image/heic', heif: 'image/heif', pdf: 'application/pdf'
};

// Some Android pickers and share targets hand over a File with an empty
// `type`. That empty string went straight into `mime_type` and Gemini rejected
// the request outright.
function _receiptMimeFor(file) {
  if (file && file.type) return file.type;
  const ext = String(file?.name || '').split('.').pop().toLowerCase();
  return RECEIPT_MIME_BY_EXT[ext] || 'application/octet-stream';
}

function _fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    // The old scan awaited `reader.onload` alone. A read failure (file removed
    // from disk mid-scan, an iOS memory error, a revoked permission) never
    // settled that promise, so the whole scan hung with no error and no way
    // back except a reload.
    r.onload = () => {
      const s = String(r.result || '');
      const comma = s.indexOf(',');
      if (comma >= 0) resolve(s.slice(comma + 1));
      else reject(new Error('Could not read that file'));
    };
    r.onerror = () => reject(r.error || new Error('Could not read that file'));
    r.onabort = () => reject(new Error('File read cancelled'));
    r.readAsDataURL(file);
  });
}

// Returns { mime, base64, scaled, bytes }. Always resolves to *something*
// uploadable: every downscale failure path (HEIC on a browser that can't
// decode it, a canvas taint, an OOM on a huge scan) falls back to the
// original bytes rather than failing the scan.
async function _prepareReceiptUpload(file) {
  const mime = _receiptMimeFor(file);
  const raw = async () => ({ mime, base64: await _fileToBase64(file), scaled: false, bytes: file.size });
  if (!/^image\//.test(mime) || file.size <= RECEIPT_SCAN_SKIP_DOWNSCALE_BYTES) return raw();
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return raw();

  let bitmap = null;
  try {
    bitmap = await createImageBitmap(file);
    const long = Math.max(bitmap.width, bitmap.height);
    const short = Math.min(bitmap.width, bitmap.height);
    let scale = Math.min(1, RECEIPT_SCAN_MAX_EDGE / long);
    // Give the narrow side back its legibility on an elongated receipt. Capped
    // at 1 either way, so this only ever undoes shrinking — never enlarges a
    // small photo into a blurry big one.
    if (short * scale < RECEIPT_SCAN_MIN_SHORT_EDGE) {
      scale = Math.min(1, RECEIPT_SCAN_MIN_SHORT_EDGE / short);
    }
    const area = (long * scale) * (short * scale);
    if (area > RECEIPT_SCAN_MAX_PIXELS) scale *= Math.sqrt(RECEIPT_SCAN_MAX_PIXELS / area);
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return raw();
    // Flatten onto white first: a PNG scan with an alpha channel composites
    // transparent pixels as BLACK on JPEG, which turns a white receipt into an
    // unreadable dark rectangle.
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, w, h);
    const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', RECEIPT_SCAN_JPEG_QUALITY));
    // Re-encoding an already-tight JPEG can come out bigger; never ship the
    // worse of the two.
    if (!blob || blob.size >= file.size) return raw();
    return { mime: 'image/jpeg', base64: await _fileToBase64(blob), scaled: true, bytes: blob.size };
  } catch (_) {
    return raw();
  } finally {
    try { bitmap?.close?.(); } catch (_) { /* not all browsers implement close */ }
  }
}

// ── SCANNING LESS, AND SOONER
// Two costs the scan used to pay every time. Shrinking a 12-megapixel phone
// photo takes a noticeable moment on a phone, and it only started once the
// button was pressed — so it is now started the moment a receipt is attached
// and the button picks up the finished result. And the same receipt read twice
// (a second tap, a batch that picked up a duplicate photo, the postage matcher
// re-reading a receipt logged weeks ago) paid for a full AI read each time.

// Per attached file, so a second scan of the same attachment — or a scan that
// follows the warm-up below — never shrinks the photo twice.
const _receiptUploadMemo = new WeakMap();

function _prepareReceiptUploadOnce(file) {
  let pending = _receiptUploadMemo.get(file);
  if (!pending) {
    pending = _prepareReceiptUpload(file);
    _receiptUploadMemo.set(file, pending);
    // A failed read must not be handed to every later scan of this file.
    pending.catch(() => _receiptUploadMemo.delete(file));
  }
  return pending;
}

const _receiptFingerprintMemo = new WeakMap();

// A fingerprint of the file's actual contents, so the same photo is recognised
// whatever it is called and however it was opened. The original bytes, not the
// shrunk copy, so a hit can skip the shrinking too. Empty when the browser
// can't produce one (an insecure page, an unreadable file), which just means
// the scan goes ahead as normal.
function _receiptScanFingerprint(file) {
  if (!file || typeof file !== 'object') return Promise.resolve('');
  let pending = _receiptFingerprintMemo.get(file);
  if (!pending) {
    pending = (async () => {
      try {
        const subtle = globalThis.crypto?.subtle;
        if (!subtle || typeof file.arrayBuffer !== 'function') return '';
        const digest = await subtle.digest('SHA-256', await file.arrayBuffer());
        return Array.from(new Uint8Array(digest).slice(0, 16), b => b.toString(16).padStart(2, '0')).join('');
      } catch (_) {
        return '';
      }
    })();
    _receiptFingerprintMemo.set(file, pending);
  }
  return pending;
}

const RECEIPT_SCAN_MEMORY_KEY = 'lm_receipt_scan_memory';
// Each answer is a few hundred bytes, so this is a small corner of storage —
// and comfortably more than one book fair's worth of receipts.
const RECEIPT_SCAN_MEMORY_MAX = 150;
let _receiptScanMemory = null;

// Answers are only good for the question that produced them. Tied to the
// instructions and the list of fields, so changing either quietly retires
// every remembered answer instead of serving ones read under the old rules.
function _receiptScanMemorySignature() {
  const s = _buildReceiptScanPrompt() + JSON.stringify(RECEIPT_SCAN_SCHEMA);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

// Read lazily, and treated as disposable: a private window, full storage or a
// garbled entry all just mean starting with nothing remembered.
function _receiptScanMemoryLoad() {
  if (_receiptScanMemory) return _receiptScanMemory;
  _receiptScanMemory = new Map();
  try {
    const saved = JSON.parse(localStorage.getItem(RECEIPT_SCAN_MEMORY_KEY) || 'null');
    if (saved && saved.sig === _receiptScanMemorySignature() && Array.isArray(saved.entries)) {
      for (const [fp, parsed] of saved.entries) {
        if (typeof fp === 'string' && parsed && typeof parsed === 'object') _receiptScanMemory.set(fp, parsed);
      }
    }
  } catch (_) { /* unreadable storage: nothing remembered */ }
  return _receiptScanMemory;
}

function _receiptScanRecall(fingerprint) {
  if (!fingerprint) return null;
  const memory = _receiptScanMemoryLoad();
  const parsed = memory.get(fingerprint);
  if (!parsed) return null;
  // Most recently used goes to the back, so the oldest untouched is dropped first.
  memory.delete(fingerprint);
  memory.set(fingerprint, parsed);
  return { ...parsed };
}

// Only a clean, confident read is worth keeping. A shaky one must stay
// re-scannable: the owner pressing the button again on a blurry photo is
// asking for a second look, not for the same doubtful answer back.
function _receiptScanRemember(fingerprint, parsed) {
  if (!fingerprint || !parsed || typeof parsed !== 'object') return;
  const conf = Number(parsed.confidence);
  if (!(_parseReceiptAmount(parsed.amount) > 0)) return;
  if (!normalizeReceiptDate(parsed.date)) return;
  if (Number.isFinite(conf) && conf < 0.5) return;
  const memory = _receiptScanMemoryLoad();
  const { fromMemory: _fromMemory, ...answer } = parsed;
  memory.delete(fingerprint);
  memory.set(fingerprint, answer);
  while (memory.size > RECEIPT_SCAN_MEMORY_MAX) memory.delete(memory.keys().next().value);
  try {
    localStorage.setItem(RECEIPT_SCAN_MEMORY_KEY, JSON.stringify({
      sig: _receiptScanMemorySignature(),
      entries: Array.from(memory.entries())
    }));
  } catch (_) { /* storage full or blocked: remembered for this session only */ }
}

// Called when a receipt is attached. Starts the slow local work — reading and
// shrinking the photo — while the owner is still filling in the rest of the
// form, so pressing AI Scan goes straight to the upload. Only when a reader key
// is set: with no key the button can't scan, and the phone shouldn't do the
// work anyway.
function warmReceiptScan(file) {
  if (!file) return;
  const hasKey = anyAiReady(TAX_CENTER.settings);
  if (!hasKey) return;
  _receiptScanFingerprint(file).then(fp => {
    if (!_receiptScanRecall(fp)) _prepareReceiptUploadOnce(file).catch(() => {});
  });
}

// Prompt-only "return strict JSON" was the root of most bad scans: the model
// fenced the output, added a preamble, returned "$1,234.56" as a string, or
// invented a category outside the ledger's list. A response schema makes the
// shape non-negotiable, so the regex salvage below is only a backstop.
const RECEIPT_SCAN_SCHEMA = {
  type: 'OBJECT',
  properties: {
    vendor: { type: 'STRING' },
    date: { type: 'STRING' },
    amount: { type: 'NUMBER' },
    currency: { type: 'STRING' },
    description: { type: 'STRING' },
    reference: { type: 'STRING' },
    category: { type: 'STRING', enum: EXPENSE_CATEGORIES },
    confidence: { type: 'NUMBER' },
    // The breakdown printed above the total. Not logged anywhere on its own:
    // it is what lets checkReceiptMath() catch the reader handing back the
    // subtotal as the total — the single most common misread — and say what
    // the real total probably is.
    subtotal: { type: 'NUMBER' },
    tax: { type: 'NUMBER' },
    gst: { type: 'NUMBER' },
    tip: { type: 'NUMBER' },
    shipping: { type: 'NUMBER' },
    discount: { type: 'NUMBER' },
    taxIncluded: { type: 'BOOLEAN' },
    // The reader's own "I couldn't make this out", per field, so the form can
    // point at the one box to check instead of a blanket "low confidence".
    uncertain: { type: 'ARRAY', items: { type: 'STRING', enum: ['vendor', 'date', 'amount', 'currency', 'category', 'reference'] } },
    // Shipping receipts only. On a postage receipt the addressee's name and
    // the tracking number are the only things that also identify the website
    // order it paid for, and they appear nowhere but on the paper — so the
    // reader that is already looking at the document may as well lift them.
    shipRecipient: { type: 'STRING' },
    shipTracking: { type: 'STRING' }
  },
  required: ['vendor', 'date', 'amount', 'currency']
};

// "Extract these exact 4 keys" never said WHICH number to extract, so a
// receipt with a subtotal, tax line and total was a coin flip.
//
// Every word here is paid for on every scan, so it says each rule once and
// leaves out what the schema already guarantees (the JSON shape, the category
// list, which fields are numbers). The rules themselves are all still here:
// cutting one is how the subtotal-vs-total coin flip came back last time.
//
// `asOf` is today's date. Without it a receipt with no year printed ("Mar 4")
// was dated whatever year the model assumed. It is left out of the remembered-
// answers signature (which calls this with no arguments), or every answer
// would be forgotten at midnight. `home` is the currency of the ledger being
// filled, used only when nothing on the receipt says otherwise.
function _buildReceiptScanPrompt({ asOf = '', home = 'CAD', pages = 1 } = {}) {
  const intro = pages > 1
    ? `These ${pages} images are parts of ONE purchase (e.g. an invoice and its payment receipt, or the pages of one bill) for a book publisher's bookkeeping. Read them together and answer once for the purchase; the total may be on any of them. Never add up the same total printed on two of them.`
    : 'Read this ONE receipt or invoice for a book publisher\'s bookkeeping.';
  return `${intro}${asOf ? ` Today is ${asOf}.` : ''}
amount: the grand total actually charged, incl. tax, tip and shipping; prefer "Balance due", "Amount paid" or "Total charged". Never the subtotal, a line item, or a pre-discount figure.
subtotal, tax, tip, shipping, discount: as printed, else 0. tax = all sales taxes together (GST, PST, HST, QST, VAT). gst = only the Canadian GST or HST part of it (TPS/TVH), else 0. discount as a positive number.
taxIncluded: true only if the prices already include the tax shown (e.g. "incl. VAT").
currency: ISO 4217. Use a printed code; else "$" with GST/HST/QST or a Canadian address = CAD, "$" with a US state or "Sales Tax" = USD, A$ = AUD, £ = GBP, € = EUR. ${home} only if nothing indicates otherwise.
date: purchase date as YYYY-MM-DD, not the due date, print, delivery or statement date. Read NN/NN/YYYY in the vendor country's convention. No year printed: the latest one not after today.
vendor: the merchant paid, as its name is usually written (no store number), not the customer, nor a payment processor unless it is the merchant.
description: what was bought, 60 characters max.
reference: printed invoice/order/receipt number, else "".
category: best fit.
confidence: 0-1 for amount and date together. If blurry, cropped or partly unreadable, still give your best reading with confidence below 0.4.
uncertain: the fields you could not read clearly, else [].
Shipping/postage receipts or labels only, otherwise "":
shipRecipient: full name the parcel is addressed TO. Never the sender, the publisher, or its business name.
shipTracking: the tracking/article/barcode number exactly as printed, preferring one labelled "Tracking Number", "Numéro de repérage" or "Article". Not an order, authorization, postage-paid or account number.`;
}

// A <select> silently ignores an assignment to a value it has no <option> for.
// `cur.value = 'AUD'` on the Tax Center form (CAD/USD/EUR/GBP only) therefore
// left the PREVIOUS currency selected and logged an Australian receipt as
// Canadian — a wrong number in the ledger with nothing on screen to hint at
// it. A real currency the list doesn't carry is now added to it for this
// receipt — both ledgers convert any currency the exchange-rate lookup knows
// at the moment the expense is logged — and only a code that is not a real
// currency at all is refused and reported.
function _applyScanCurrency(el, code) {
  if (!el || !code) return null;
  const want = String(code).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3);
  if (!want) return null;
  if (el.tagName === 'SELECT') {
    const match = Array.from(el.options).find(o => (o.value || o.textContent || '').trim().toUpperCase() === want);
    if (!match) {
      if (!isCurrencyCode(want)) return { ok: false, code: want };
      setSelectCurrency(el, want);
      return { ok: true, code: want, added: true };
    }
    el.value = match.value || match.textContent.trim();
    return { ok: true, code: want };
  }
  el.value = want;
  return { ok: true, code: want };
}

function _applyScanCategory(el, category, vendor, description) {
  if (!el) return false;
  // A category this form offers is taken as it is, even one outside the AI's
  // list — that is how a remembered filing habit ("Artist Royalties") lands.
  const offered = Array.from(el.options || []).some(o => (o.value || o.textContent || '').trim() === category);
  const cat = (EXPENSE_CATEGORIES.includes(category) || (category && offered))
    ? category
    : inferReceiptCategory(vendor, description);
  if (!cat) return false;
  const match = Array.from(el.options || []).find(o => (o.value || o.textContent || '').trim() === cat);
  if (!match) return false;
  el.value = match.value || match.textContent.trim();
  return true;
}

// Read ONE receipt file and return the parsed fields. The single "✨ AI Scan"
// buttons and the batch scanner all go through here, so a prompt or schema
// change lands on every screen at once — the same reason the two hand-written
// prompts were collapsed into one in the first place.
//
// A receipt this browser has already read confidently is answered from memory
// instead: no upload, no AI allowance spent, and it works offline. The answer
// comes back with `fromMemory: true` so a screen can say why it was instant.
// `file` may be one File or several that make up ONE purchase (an invoice and
// its payment slip, a two-page bill): they are read together in one request
// and answered with one combined reading.
async function _extractReceiptFromFile(apiKey, file, opts = {}) {
  const { signal, asOf = '', home = 'CAD' } = opts;
  const files = (Array.isArray(file) ? file : [file]).filter(Boolean);
  const prints = await Promise.all(files.map(_receiptScanFingerprint));
  // A remembered answer is only good for the same set of files: one missing
  // fingerprint means the set can't be recognised, so it is read afresh.
  const fingerprint = prints.every(Boolean) ? prints.join('+') : '';
  const remembered = _receiptScanRecall(fingerprint);
  if (remembered) return { ...remembered, fromMemory: true };

  const uploads = await Promise.all(files.map(_prepareReceiptUploadOnce));
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  const out = await _callAiForReceipts(apiKey, [
    { text: _buildReceiptScanPrompt({ asOf, home, pages: files.length }) },
    ...uploads.map(upload => ({ inline_data: { mime_type: upload.mime, data: upload.base64 } }))
  ], {
    signal,
    schema: RECEIPT_SCAN_SCHEMA,
    // One receipt's JSON is a few hundred tokens; the old 8192 default let a
    // confused model ramble, which cost latency on every scan. Kept at 2048
    // rather than tighter because these flash models spend part of the
    // budget on thought parts before the answer.
    maxOutputTokens: 2048
  });

  const parsed = _parseReceiptJson(out?.text || '') || {};
  _receiptScanRemember(fingerprint, parsed);
  return parsed;
}

/**
 * Re-open a receipt that is already filed, as a File the scanner can read.
 *
 * The scan path elsewhere always has a live <input type=file> to read from.
 * Re-reading a receipt logged weeks ago has no such input, so this walks the
 * same folder → cached-copy → URL ladder viewLocalReceipt() uses. Returns null
 * when the file cannot be found anywhere, so callers can say so plainly.
 */
async function loadReceiptFileForScan(receiptRef) {
  const ref = String(receiptRef || '').trim();
  if (!ref) return null;

  if (!ref.startsWith('local://')) {
    const res = await fetch(ref);
    if (!res.ok) throw new Error(`could not be downloaded (HTTP ${res.status})`);
    const blob = await res.blob();
    return new File([blob], ref.split('/').pop() || 'receipt', { type: blob.type || 'application/octet-stream' });
  }

  const path = ref.replace('local://', '');
  const dirHandle = await loadReceiptFolderHandle().catch(() => null);
  if (dirHandle) {
    try {
      const permission = await dirHandle.queryPermission({ mode: 'readwrite' });
      if (permission === 'granted' || await dirHandle.requestPermission({ mode: 'readwrite' }) === 'granted') {
        const file = await resolveLocalReceiptFile(dirHandle, path);
        cacheReceiptFile(path, file);
        _noteReceiptFolderHealth(true);
        return file;
      }
    } catch (e) {
      console.warn('Receipt not reachable in folder, trying cached copy', e);
    }
  }

  const cached = await readCachedReceipt(path);
  if (cached?.blob) {
    _noteReceiptFolderHealth(false);
    return new File([cached.blob], path.split('/').pop() || 'receipt', {
      type: cached.blob.type || 'application/octet-stream',
    });
  }
  return null;
}

/**
 * Read the two things only a postage receipt carries: who it was posted to,
 * and the tracking number.
 *
 * Shares the receipt reader the expense form already uses, so there is one
 * prompt and one schema rather than a second one to drift out of step. The
 * caller decides what to do with the answer — nothing here writes to the
 * ledger, because a misread name must never link money on its own.
 */
async function readShippingFieldsFromReceipt(receiptRef, { signal } = {}) {
  const apiKey = TAX_CENTER.settings?.geminiKey || '';
  if (!anyAiReady(TAX_CENTER.settings)) throw new Error('choose a Google Cloud Model Garden model in Settings › AI and receipts first');
  const file = await loadReceiptFileForScan(receiptRef);
  if (!file) throw new Error('the receipt file could not be opened from your folder');
  const parsed = await _extractReceiptFromFile(apiKey, file, {
    signal, asOf: today(), home: _receiptScanHome('business'),
  });
  return {
    recipient: String(parsed?.shipRecipient || '').trim(),
    tracking: String(parsed?.shipTracking || '').trim(),
    reference: String(parsed?.reference || '').trim(),
  };
}

// In-flight scan, so a second click cancels instead of hitting a dead button.
let _receiptScanAbort = null;

// ── CHECKING WHAT THE READER FOUND
// A scan used to end in a toast that was gone in three seconds, and that was
// the only place it ever said what to double-check. What the reader found is
// now checked in plain code (receipt-scan-checks.js) and the result stays on
// the form, under the scan button, until the owner closes it or picks another
// receipt: whether the figures on the receipt add up, whether it is already
// logged, whether the date makes sense, and how this shop is usually filed.

// The currency of the ledger a scan is filling — what the reader assumes when
// the receipt itself gives no clue.
function _receiptScanHome(dest) {
  if (dest === 'project') {
    const book = getBook();
    if (book) return getBookCurrencyCode(book);
  }
  return String(TAX_CENTER.settings?.baseCurrency || 'CAD').toUpperCase();
}

// Every past expense by who it was paid to, across the business ledger and
// every book. Built per scan (once per batch), never cached: it must reflect
// whatever was filed a minute ago.
function _receiptHabitIndex() {
  return vendorHabitIndex(allCanonicalExpenses({ taxCenter: TAX_CENTER, states }));
}

// The expense a just-scanned receipt duplicates, or null. Same date + amount +
// currency test the batch and the email import use, against the ledger the
// form is about to write to.
function _scanLedgerDuplicate(dest, { date, amount, currency }) {
  if (!date || !(amount > 0)) return null;
  const cur = String(currency || '').toUpperCase();
  const hit = dest === 'project'
    ? (getState()?.expenses || []).find(e =>
      e.date === date &&
      Math.abs(((e.origAmount ?? e.amount) || 0) - amount) < 0.005 &&
      String(e.origCurrency || e.currency || '').toUpperCase() === cur)
    : _findDuplicateExpense({ date, amount, currency: cur });
  return hit ? { desc: hit.desc || '', date: hit.date || date } : null;
}

// Which form field each of the reader's field names lands in.
const RECEIPT_SCAN_FIELD_IDS = {
  vendor: 'descId', date: 'dateId', amount: 'amountId',
  currency: 'curId', category: 'catId', reference: 'refId',
};

// The same fields as the owner knows them, by the form's own labels.
const RECEIPT_SCAN_FIELD_WORDS = {
  vendor: 'description', date: 'date', amount: 'total',
  currency: 'currency', category: 'category', reference: 'receipt number',
};

// A field the reader was unsure of keeps an outline until the owner touches
// it. Marked after the scan's own input/change events have fired, so only a
// real edit — or a tap on one of the summary's fixes — clears it.
function _markReceiptScanField(el) {
  el.classList.add('scan-check');
  if (!el.title) {
    el.title = 'The AI wasn\'t sure about this one — check it against the receipt';
    el.dataset.scanCheckTitle = '1';
  }
  const done = () => _unmarkReceiptScanField(el);
  el.addEventListener('input', done, { once: true });
  el.addEventListener('change', done, { once: true });
}

function _unmarkReceiptScanField(el) {
  el.classList.remove('scan-check');
  if (el.dataset.scanCheckTitle) {
    el.removeAttribute('title');
    delete el.dataset.scanCheckTitle;
  }
}

/**
 * Put the scan summary away and unmark its fields — a new receipt was picked,
 * the old one removed, or the expense logged. Exported for the file pickers.
 */
function clearReceiptScanReview(resultId) {
  const box = resultId && $(resultId);
  if (!box) return;
  box.hidden = true;
  box.textContent = '';
  // Tax read off the last receipt doesn't belong to the next one; tax typed by hand stays.
  const gst = $(resultId.replace('scan-read', 'gst'));
  if (gst?.dataset.scanned) { gst.value = ''; delete gst.dataset.scanned; }
  (box.closest('.card') || document).querySelectorAll('.scan-check').forEach(_unmarkReceiptScanField);
}

// The summary's state pill, recounted whenever a fix is taken.
function _paintReceiptScanPill(box) {
  const pill = box.querySelector('[data-scan-pill]');
  if (!pill) return;
  const warn = box.querySelectorAll('.scan-read-checks li.is-warn').length;
  const addsUp = box.dataset.addsUp === '1';
  pill.className = `pill ${warn ? 'amber' : (addsUp ? 'green' : 'gray')}`;
  pill.textContent = warn
    ? `● Check ${warn} thing${warn > 1 ? 's' : ''}`
    : (addsUp ? '✓ Adds up' : '✓ Read');
}

function _scanReadCheckItem(check) {
  const li = document.createElement('li');
  li.className = check.tone === 'warn' ? 'is-warn' : 'is-ok';
  const glyph = document.createElement('span');
  glyph.className = 'scan-read-glyph';
  glyph.setAttribute('aria-hidden', 'true');
  // The pill's own glyphs, so one strip never says "needs a look" two ways.
  glyph.textContent = check.tone === 'warn' ? '●' : '✓';
  const text = document.createElement('span');
  text.className = 'scan-read-text';
  text.textContent = check.text;
  li.append(glyph, text);
  return li;
}

// Take one of the summary's suggested figures: write it into the form exactly
// as typing it would, and turn the check into a record of what changed.
function _applyReceiptScanFix(cfg, box, fix, li) {
  const id = fix.field === 'amount' ? cfg.amountId : cfg.dateId;
  const input = id && $(id);
  if (!input) return;
  input.value = fix.value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  if (fix.field === 'amount') box.dataset.addsUp = '1';
  const done = _scanReadCheckItem({ tone: 'ok', text: `Changed to ${fix.label.replace(/^Use /, '')}.` });
  // The tapped button is gone with its line; keep keyboard focus on the line
  // that replaced it instead of dropping it to the top of the page.
  done.tabIndex = -1;
  li.replaceWith(done);
  done.focus();
  _paintReceiptScanPill(box);
}

/**
 * Draw the scan summary into `cfg.resultId`. Built with DOM calls, never an
 * HTML string: the shop name and reference come straight off a stranger's
 * receipt.
 */
function _renderReceiptScanReview(cfg, review) {
  const box = cfg.resultId && $(cfg.resultId);
  if (!box) return;
  const { checks = [], addsUp = false, currency = '', tax = 0, reference = '', fromMemory = false } = review;
  box.textContent = '';
  box.dataset.addsUp = addsUp ? '1' : '';
  // Shown before it is filled, so the pill's live region below exists on a
  // visible page when its words arrive and a screen reader announces them.
  box.hidden = false;

  const head = document.createElement('div');
  head.className = 'scan-read-head';
  const label = document.createElement('span');
  label.className = 'order-preview-label';
  label.textContent = 'Read from your receipt';
  // Only the state is announced, as on the order preview — not every
  // sentence and button again each time a fix is taken.
  const pill = document.createElement('span');
  pill.setAttribute('data-scan-pill', '');
  pill.setAttribute('role', 'status');
  pill.setAttribute('aria-live', 'polite');
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'card-x';
  close.setAttribute('aria-label', 'Close the receipt summary');
  close.title = 'Closes this summary. Nothing on the form changes, and scanning again brings it back.';
  close.textContent = '✕';
  // Focus goes back to the scan button rather than falling to the page.
  close.addEventListener('click', () => { box.hidden = true; $(cfg.btnId)?.focus(); });
  head.append(label, pill, close);
  box.append(head);

  // Figures the form has no box for: the tax paid, and the receipt number on
  // a form with no reference field.
  const figures = [];
  if (tax > 0) figures.push(['Tax on receipt', scanMoney(tax, currency)]);
  if (reference) figures.push(['Receipt no.', reference]);
  if (figures.length) {
    const row = document.createElement('div');
    row.className = 'order-preview-figures';
    for (const [name, value] of figures) {
      const cell = document.createElement('div');
      cell.className = 'order-preview-cell';
      const k = document.createElement('span');
      k.className = 'order-preview-label';
      k.textContent = name;
      const v = document.createElement('span');
      v.className = 'order-preview-value';
      v.textContent = value;
      cell.append(k, v);
      row.append(cell);
    }
    box.append(row);
  }

  if (checks.length) {
    const list = document.createElement('ul');
    list.className = 'scan-read-checks';
    for (const check of checks) {
      const li = _scanReadCheckItem(check);
      if (check.fix) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn sm';
        btn.textContent = check.fix.label;
        btn.addEventListener('click', () => _applyReceiptScanFix(cfg, box, check.fix, li));
        li.append(btn);
      }
      list.append(li);
    }
    box.append(list);
  }

  const note = document.createElement('p');
  note.className = 'hint-text scan-read-note';
  note.textContent = fromMemory
    ? 'Read instantly — this receipt was scanned before. Nothing is saved until you log the expense.'
    : 'Nothing is saved until you log the expense.';
  box.append(note);

  _paintReceiptScanPill(box);
}

// Single implementation behind both "✨ AI Scan" buttons. `cfg` names the form
// field ids; everything else is shared so the two forms can't drift apart the
// way their two hand-written prompts did. `cfg.dest` ('business' | 'project')
// says which ledger the form writes to, and `cfg.resultId` where the summary goes.
async function _runReceiptScan(cfg) {
  const fileInput = $(cfg.fileId);
  const btn = $(cfg.btnId);

  if (_receiptScanAbort) { _receiptScanAbort.abort(); return; }
  if (!fileInput || !fileInput.files || fileInput.files.length === 0) {
    showToast('⚠ Please attach a file first', 'warn');
    return;
  }

  const apiKey = TAX_CENTER.settings?.geminiKey
    || (cfg.keyId && $(cfg.keyId)?.value.trim())
    || '';
  if (!apiKey && !anyAiReady(TAX_CENTER.settings)) { showToast('⚠ Choose a Google Cloud Model Garden model in Settings › AI and receipts', 'err'); return; }

  // The Expenses tab reads every receipt picked for the expense together;
  // the other forms hold one file.
  const file = cfg.allFiles && fileInput.files.length > 1
    ? Array.from(fileInput.files)
    : fileInput.files[0];
  const oldText = btn ? btn.textContent : '';
  const ac = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ac.abort(); }, RECEIPT_SCAN_TIMEOUT_MS);
  _receiptScanAbort = ac;
  // Deliberately NOT disabled — a disabled button can't receive the cancel
  // click, which is how the old one became unrecoverable when a request hung.
  if (btn) btn.textContent = 'Scanning… (tap to cancel)';
  clearReceiptScanReview(cfg.resultId);

  const shimmerFields = [cfg.descId, cfg.amountId, cfg.dateId, cfg.catId, cfg.curId]
    .map(id => id && $(id)).filter(Boolean);
  shimmerFields.forEach(el => el.classList.add('tc-field-shimmer'));

  try {
    const asOf = today();
    const parsed = await _extractReceiptFromFile(apiKey, file, {
      signal: ac.signal, asOf, home: _receiptScanHome(cfg.dest),
    });
    const applied = [];
    const warnings = [];

    const vendor = String(parsed.vendor || '').trim();
    const description = String(parsed.description || '').trim();
    const descEl = $(cfg.descId);
    if (descEl && (vendor || description)) {
      const both = vendor && description && !description.toLowerCase().includes(vendor.toLowerCase());
      descEl.value = both ? `${vendor} — ${description}` : (vendor || description);
      applied.push('description');
    }

    // Coerce before assigning: a number input rejects "1,234.56" outright and
    // becomes an EMPTY string, so a comma-formatted total used to wipe the
    // field and read as "the AI found nothing".
    const amount = _parseReceiptAmount(parsed.amount);
    const amtEl = $(cfg.amountId);
    if (amtEl && amount > 0) { amtEl.value = amount.toFixed(2); applied.push('amount'); }
    else warnings.push('amount');

    // Same trap for `type="date"`: "Mar 4, 2025" or "03/04/2025" silently
    // blanked the field.
    const date = normalizeReceiptDate(parsed.date);
    const dateEl = $(cfg.dateId);
    if (dateEl && date) { dateEl.value = date; applied.push('date'); }
    else warnings.push('date');

    const curEl = $(cfg.curId);
    const cur = _applyScanCurrency(curEl, parsed.currency);
    // The scan's GST/HST goes on the expense, even while the form doesn't show the box.
    const gstEl = cfg.gstId && $(cfg.gstId);
    if (gstEl) { gstEl.value = scannedGst(parsed, cur?.ok ? cur.code : curEl?.value) ?? ''; gstEl.dataset.scanned = '1'; }
    if (cur?.ok) applied.push('currency');
    else if (cur) warnings.push(`${cur.code} not available here`);

    // How this business has filed this shop before outranks the reader's guess:
    // the reader knows what a shop sells, the ledger knows where the owner
    // keeps it. Only categories this form offers can be a habit here.
    const catEl = $(cfg.catId);
    const offered = Array.from(catEl?.options || []).map(o => (o.value || o.textContent || '').trim());
    // The owner's own sorting rules outrank even the habit: a rule is
    // something they said, a habit only something they did.
    const rule = findExpenseRule(TAX_CENTER.expenseRules, { vendor, description }, { allowed: offered });
    const habit = !rule && vendor ? vendorFilingHabit(vendor, _receiptHabitIndex(), { allowed: offered }) : null;
    const aiCategory = EXPENSE_CATEGORIES.includes(parsed.category) ? parsed.category : '';

    // Only when there is something to categorise. inferReceiptCategory falls
    // back to "Other", so running it on an empty extraction would set a field
    // and make a scan that read nothing at all report partial success.
    const haveSubject = vendor || description || EXPENSE_CATEGORIES.includes(parsed.category);
    let chosenCategory = '';
    // A category the owner picked by hand always wins over the scan.
    const handPicked = catEl?.dataset?.handPicked === '1';
    if (haveSubject && !handPicked && _applyScanCategory(catEl, rule?.category || habit?.category || parsed.category, vendor, description)) {
      applied.push('category');
      chosenCategory = catEl.value;
    }

    const refEl = cfg.refId && $(cfg.refId);
    if (refEl && parsed.reference) { refEl.value = String(parsed.reference).trim(); applied.push('ref'); }

    // Mark the scan's choice as the picker's own value (so the change event
    // below is not mistaken for a hand-pick) and keep description typing from
    // re-sorting it until the form is reset.
    if (chosenCategory && catEl) {
      catEl.dataset.autoValue = chosenCategory;
      catEl.dataset.scanPicked = '1';
    }

    // Writing `.value` fires nothing, so both forms' FX preview kept showing
    // the previous receipt's conversion until the user touched a field.
    for (const id of [cfg.curId, cfg.amountId, cfg.descId, cfg.dateId, cfg.catId, cfg.refId]) {
      const el = id && $(id);
      if (!el) continue;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.classList.add('tc-field-extracted');
      setTimeout(() => el.classList.remove('tc-field-extracted'), 2200);
    }
    // The Tax Centre's description box re-categorises by keyword as it is
    // typed into, and the input event above counts as typing — so "Google
    // Ads" read and filed as Marketing was quietly refiled as Software by the
    // word "google". What the scan chose stands.
    if (chosenCategory && catEl.value !== chosenCategory) catEl.value = chosenCategory;

    if (!applied.length) {
      showToast('⚠ Could not read that receipt — try a sharper, straighter photo', 'err');
      return;
    }
    const conf = Number(parsed.confidence);
    const lowConf = Number.isFinite(conf) && conf > 0 && conf < 0.5;

    // Everything that deserves a second look, said once, on the form.
    const currency = cur?.ok ? cur.code : String(curEl?.value || '').toUpperCase();
    const math = amount > 0 ? checkReceiptMath({ ...parsed, amount }) : { status: 'unchecked' };
    const dateConcern = date ? scanDateConcern(date, asOf) : null;
    const missing = warnings.filter(w => w === 'amount' || w === 'date');
    // The boxes to outline: the AI's own doubts, plus whatever the checks
    // below question. Each one is explained by a sentence in the summary.
    const aiUnsure = scanUncertainFields(parsed);
    const explained = new Set(missing);
    if (math.status === 'before-tax' || math.status === 'mismatch') explained.add('amount');
    if (dateConcern) explained.add('date');
    if (cur && !cur.ok) explained.add('currency');
    const unexplained = [...aiUnsure].filter(f => !explained.has(f) && cfg[RECEIPT_SCAN_FIELD_IDS[f]] && $(cfg[RECEIPT_SCAN_FIELD_IDS[f]]));
    const checks = scanReadChecks({
      math,
      dateConcern,
      date,
      duplicate: _scanLedgerDuplicate(cfg.dest, { date, amount, currency }),
      rule: rule && chosenCategory === rule.category ? rule.rule : null,
      habit: habit && chosenCategory === habit.category ? habit : null,
      habitOverrode: !!habit && chosenCategory === habit.category && habit.category !== aiCategory,
      vendor,
      currency,
      home: _receiptScanHome(cfg.dest),
      currencyAdded: cur?.added ? cur.code : '',
      currencyRefused: cur && !cur.ok ? cur.code : '',
      missing: missing.map(w => RECEIPT_SCAN_FIELD_WORDS[w]),
      unsure: unexplained.map(f => RECEIPT_SCAN_FIELD_WORDS[f]),
      lowConfidence: lowConf,
      formatDate: fmtD,
    });
    const unsure = new Set([...aiUnsure, ...explained]);
    if (lowConf) { unsure.add('amount'); unsure.add('date'); }
    for (const field of unsure) {
      const el = cfg[RECEIPT_SCAN_FIELD_IDS[field]] && $(cfg[RECEIPT_SCAN_FIELD_IDS[field]]);
      if (el) _markReceiptScanField(el);
    }
    _renderReceiptScanReview(cfg, {
      checks,
      addsUp: math.status === 'adds-up',
      currency,
      tax: _parseReceiptAmount(parsed.tax),
      // Shown in the summary only where the form has nowhere to put it.
      reference: refEl ? '' : String(parsed.reference || '').trim(),
      fromMemory: !!parsed.fromMemory,
    });

    // The old blanket "✓ Receipt data extracted" fired even when three of four
    // fields were empty, which is exactly when the user needed to look.
    // It agrees with the summary: never "✓" while the summary asks for a look.
    const needsLook = warnings.length || lowConf || checks.some(c => c.tone === 'warn');
    showToast(
      `${needsLook ? '⚠' : '✓'} Read ${applied.join(', ')}${warnings.length ? ` · check ${warnings.join(', ')}` : ''}${lowConf ? ' · low confidence' : ''}${parsed.fromMemory ? ' · remembered from an earlier scan' : ''}${needsLook && cfg.resultId && $(cfg.resultId) ? ' · see the summary under the scan button' : ''}`,
      needsLook ? 'warn' : 'ok',
      needsLook ? 4200 : 2800
    );
  } catch (e) {
    if (e && e.name === 'AbortError') {
      showToast(timedOut ? '⚠ Scan timed out — check your connection and retry' : 'Scan cancelled', 'warn');
    } else {
      console.error('AI Scan Error:', e);
      showToast(`⚠ Could not read that receipt — ${_friendlyScanError(e)}`, 'err', 5200);
    }
  } finally {
    clearTimeout(timer);
    _receiptScanAbort = null;
    shimmerFields.forEach(el => el.classList.remove('tc-field-shimmer'));
    if (btn) { btn.textContent = oldText; btn.disabled = false; }
  }
}

// ── BATCH EXPENSE ENTRY
// One-at-a-time is the right shape for a single subscription charge. It is the
// wrong shape for coming home from a book fair with fourteen receipts in a
// pocket: fourteen trips through the form, fourteen scans, fourteen chances to
// lose one. Everything below is that same pile handled as one queue — drop them
// all in, scan them together, fix the few the reader got wrong, post once.

// Rows currently staged in the batch sheet. Addressed by `uid`, never by index:
// a scan finishing while the owner deletes a row would otherwise write the
// scanned values into whichever row slid up into that slot.
let _batchExpenseRows = [];
// 'business' = the Tax Centre operating ledger, 'project' = the active book's.
let _batchExpenseDest = 'business';
let _batchExpenseUid = 0;
// In-flight batch scan, so the button can cancel the whole run.
let _batchScanAbort = null;
// True while scanning or logging — blocks a second run over the same rows.
let _batchExpenseBusy = false;

// Receipts read in parallel. Three was the safe number back when a rate limit
// meant every worker independently retried into the same congestion window.
// _geminiNoteThrottle now pauses the whole pool together on the first 429, so
// the pile can move faster and still back off as one when it needs to.
const BATCH_SCAN_CONCURRENCY = 5;

// Emails run slightly narrower than loose receipt photos: each one carries a
// body and up to several attachments, so the same number of workers is a good
// deal more in flight at once.
const EMAIL_EXTRACT_CONCURRENCY = 4;

/** Where a batch can currently be posted, in the order they're offered. */
function batchExpenseDestinations() {
  const out = [];
  // The Tax Centre ledger is publisher-only: saveTaxCenter() no-ops for an
  // author, so offering it would silently drop the whole batch.
  if (!isAuthor()) out.push({ id: 'business', label: 'Business ledger', sub: 'Tax Centre operating costs' });
  if (activeBook && getBook()) {
    out.push({ id: 'project', label: getBook().title || 'This book', sub: "This project's expense ledger" });
  }
  return out;
}

/** The currency a fresh row starts in for the current destination. */
function _batchExpenseDefaultCurrency() {
  if (_batchExpenseDest === 'project') {
    const book = getBook();
    if (book) return getBookCurrencyCode(book);
  }
  return (TAX_CENTER.settings?.baseCurrency || 'CAD').toUpperCase();
}

/**
 * The categories the batch offers for the current destination.
 *
 * The business side is deliberately the union of both lists. The Tax Centre's
 * own picker and TC_CATEGORIES have never quite agreed — the picker offers
 * "Sales Processing Fees", TC_CATEGORIES offers "Artist Royalties" — and the
 * AI reads receipts against EXPENSE_CATEGORIES. Offering only one of the three
 * means a correctly-read category silently lands in the row as blank.
 */
function _batchExpenseCategories() {
  if (_batchExpenseDest === 'project') return EXPENSE_CATEGORIES;
  return TC_CATEGORIES.concat(EXPENSE_CATEGORIES.filter(c => !TC_CATEGORIES.includes(c)));
}

/**
 * The currencies a row can be held in.
 *
 * The destination's own currency is always included: a book priced in a
 * currency outside the standard list would otherwise have no option to select,
 * and a <select> silently ignores a value it has no option for — so the row
 * would show, and log, whatever happened to be first in the list instead.
 */
function _batchExpenseCurrencies() {
  const own = _batchExpenseDefaultCurrency();
  return [own, ...PICKER_CURRENCIES.filter((c) => c !== own)];
}

function _batchExpenseNewRow(file) {
  return {
    uid: `bx${++_batchExpenseUid}`,
    file: file || null,
    fileName: file ? file.name : '',
    include: true,
    // ready → scanning → scanned | failed. 'manual' is a row typed by hand,
    // which has nothing to scan and must never be reported as a scan failure.
    status: file ? 'ready' : 'manual',
    error: '',
    confidence: null,
    vendor: '',
    description: '',
    date: today(),
    amount: '',
    currency: _batchExpenseDefaultCurrency(),
    // Only if it's still one of this ledger's categories — a remembered value
    // the dropdown has no option for would show blank and log as itself.
    category: _batchExpenseCategories().includes(storageRead('lastExpenseCategory'))
      ? storageRead('lastExpenseCategory')
      : '',
    reference: ''
  };
}

function _batchExpenseRow(uid) {
  return _batchExpenseRows.find(r => r.uid === uid) || null;
}

/**
 * The single description line a row will be logged under.
 * When the description already names the vendor ("Lulu print run") that string
 * is the more useful of the two, so it wins — repeating the vendor in front of
 * it only pads the ledger, and dropping it loses what was actually bought.
 */
function _batchExpenseDescription(row) {
  const vendor = String(row.vendor || '').trim();
  const desc = String(row.description || '').trim();
  if (vendor && desc && !desc.toLowerCase().includes(vendor.toLowerCase())) return `${vendor} — ${desc}`;
  return desc || vendor;
}

/**
 * Why a row looks like something already recorded, or ''.
 * 'ledger' — matches an expense already in the destination ledger.
 * 'batch'  — matches an earlier row in this same pile, which is what dropping
 *            the same photo in twice looks like.
 * Matched on date + amount + currency, the same test the email import uses.
 */
function _batchExpenseDuplicate(row, ledgerIndex) {
  const amount = Number(row.amount) || 0;
  if (!amount || !row.date) return '';
  const cur = String(row.currency || '').toUpperCase();

  const twin = _batchExpenseRows.find(r =>
    r !== row && r.include !== false &&
    r.date === row.date &&
    Math.abs((Number(r.amount) || 0) - amount) < 0.005 &&
    String(r.currency || '').toUpperCase() === cur
  );
  // Only the later of a matched pair is flagged, so a genuine pair of
  // identical charges doesn't light up both rows and read as four.
  if (twin && _batchExpenseRows.indexOf(twin) < _batchExpenseRows.indexOf(row)) return 'batch';

  if (_batchExpenseDest === 'business') {
    // ⚡ Bolt Optimization: accept the caller's precomputed ledger index
    // (see _buildDuplicateExpenseIndex) instead of always falling through to
    // _findDuplicateExpense's linear scan of every business expense on file.
    // A render/repaint pass calls this once per staged row, so without an
    // index a 30-row batch against a 1,000-row expense history was doing
    // ~30,000 comparisons per pass instead of ~1,000.
    return _findDuplicateExpense({ date: row.date, amount, currency: cur }, ledgerIndex) ? 'ledger' : '';
  }
  const hit = (getState().expenses || []).some(e =>
    e.date === row.date &&
    Math.abs(((e.origAmount ?? e.amount) || 0) - amount) < 0.005 &&
    String(e.origCurrency || e.currency || '').toUpperCase() === cur
  );
  return hit ? 'ledger' : '';
}

function openBatchExpenseModal(dest) {
  // Reopening mid-run would clear the rows the running batch is still walking.
  if (_batchExpenseBusy) { showToast('⚠ The batch is still working — give it a moment', 'warn'); return; }
  const options = batchExpenseDestinations();
  if (!options.length) { showToast('⚠ Pick a book first', 'warn'); return; }
  _batchExpenseDest = options.some(o => o.id === dest) ? dest : options[0].id;
  _batchExpenseRows = [];
  const fileInput = $('bx-files');
  if (fileInput) fileInput.value = '';
  if ($('bx-trip')) $('bx-trip').value = '';
  _batchExpenseProgress(0, 0, '');
  renderBatchExpenseModal();
  // Esc and a backdrop tap route through closeM, not through the Cancel
  // button, so the abort has to hang off the close event or a cancelled modal
  // would leave a scan burning API calls against rows nobody can see.
  const overlay = $('m-batch-expense');
  if (overlay) overlay.addEventListener('modal-close', _onBatchExpenseModalClose, { once: true });
  openM('batch-expense');
}

function _onBatchExpenseModalClose() {
  if (_batchScanAbort) { _batchScanAbort.abort(); _batchScanAbort = null; }
}

function closeBatchExpenseModal() {
  if (_batchScanAbort) { _batchScanAbort.abort(); _batchScanAbort = null; }
  closeM('batch-expense');
}

/** Destination picker, trip field and category dropdown for the chosen ledger. */
function renderBatchExpenseModal() {
  const options = batchExpenseDestinations();
  const destWrap = $('bx-dest');
  if (destWrap) {
    // Built with DOM calls rather than an innerHTML template, because the one
    // value here that isn't ours is the book's own title. Going through
    // textContent means a title containing a quote or an angle bracket is
    // never markup at any point, instead of relying on an escape being applied
    // at every interpolation forever.
    destWrap.textContent = '';
    if (options.length < 2) {
      const one = options[0] || { label: '', sub: '' };
      const line = document.createElement('div');
      line.className = 'bx-dest-single';
      line.append('Logging to ');
      const name = document.createElement('strong');
      name.textContent = one.label;
      line.append(name, ` · ${one.sub}`);
      destWrap.append(line);
    } else {
      options.forEach(o => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'bx-dest-btn' + (o.id === _batchExpenseDest ? ' active' : '');
        const label = document.createElement('span');
        label.className = 'bx-dest-label';
        label.textContent = o.label;
        const sub = document.createElement('span');
        sub.className = 'bx-dest-sub';
        sub.textContent = o.sub;
        btn.append(label, sub);
        btn.addEventListener('click', () => setBatchExpenseDest(o.id));
        destWrap.append(btn);
      });
    }
  }

  // Trips group a whole batch far more often than a single receipt — a fair,
  // a signing weekend — so it is asked once for the pile, not once per row.
  const tripWrap = $('bx-trip-wrap');
  if (tripWrap) tripWrap.style.display = _batchExpenseDest === 'business' ? '' : 'none';
  const tripList = $('bx-trip-options');
  if (tripList) {
    const trips = Array.from(new Set((TAX_CENTER.businessExpenses || []).map(e => e.trip).filter(Boolean)));
    tripList.innerHTML = trips.map(t => `<option value="${escapeHtml(t)}"></option>`).join('');
  }

  const bulkCat = $('bx-bulk-cat');
  if (bulkCat) {
    bulkCat.innerHTML = `<option value="">Set category…</option>`
      + _batchExpenseCategories().map(c => `<option>${escapeHtml(c)}</option>`).join('');
  }

  // Scanning needs a key, and an author has no Tax Centre to keep one in.
  const canScan = anyAiReady(TAX_CENTER.settings) && !isAuthor();
  const scanBtn = $('bx-scan-btn');
  if (scanBtn) scanBtn.style.display = canScan ? '' : 'none';
  const scanHint = $('bx-scan-hint');
  if (scanHint) {
    scanHint.textContent = canScan
      ? 'Reads the vendor, date, total, currency and category off every receipt you added.'
      : 'Add a Gemini or OpenRouter key in Settings › AI and receipts to read receipts automatically.';
  }

  renderBatchExpenseRows();
}

function setBatchExpenseDest(dest) {
  if (_batchExpenseBusy) { showToast('⚠ Finish the batch first', 'warn'); return; }
  if (dest === _batchExpenseDest) return;
  _batchExpenseDest = dest;
  // The two ledgers keep money in different currencies and use different
  // category lists, so re-point anything still holding the old defaults.
  const fallbackCur = _batchExpenseDefaultCurrency();
  const cats = _batchExpenseCategories();
  _batchExpenseRows.forEach(r => {
    if (!r.currency) r.currency = fallbackCur;
    if (r.category && !cats.includes(r.category)) r.category = '';
  });
  renderBatchExpenseModal();
}

function _batchExpenseAddFiles(files) {
  const added = Array.from(files || []).filter(Boolean);
  if (!added.length) return;
  added.forEach(f => _batchExpenseRows.push(_batchExpenseNewRow(f)));
  renderBatchExpenseRows();
  showToast(`Added ${added.length} receipt${added.length > 1 ? 's' : ''}`);
}

function batchExpenseFilesChosen() {
  const input = $('bx-files');
  if (!input || !input.files) return;
  _batchExpenseAddFiles(input.files);
  // Cleared so re-picking the same file still fires `change` — the rows own
  // the File objects now, the input is only a doorway.
  input.value = '';
}
function batchExpenseDragOver(ev) { setDropzoneDrag(ev, 'bx-dropzone', true); }
function batchExpenseDragLeave(ev) { setDropzoneDrag(ev, 'bx-dropzone', false); }
function batchExpenseDrop(ev) {
  setDropzoneDrag(ev, 'bx-dropzone', false);
  if (ev.dataTransfer && ev.dataTransfer.files) _batchExpenseAddFiles(ev.dataTransfer.files);
}

function batchExpenseAddBlankRow() {
  _batchExpenseRows.push(_batchExpenseNewRow(null));
  renderBatchExpenseRows();
  const el = document.querySelector(`[data-bx-uid="${_batchExpenseRows[_batchExpenseRows.length - 1].uid}"][data-bx-field="vendor"]`);
  if (el) el.focus();
}

function removeBatchExpenseRow(uid) {
  const row = _batchExpenseRow(uid);
  if (!row) return;
  if (row.status === 'scanning') { showToast('⚠ That receipt is still being read', 'warn'); return; }
  _batchExpenseRows = _batchExpenseRows.filter(r => r.uid !== uid);
  renderBatchExpenseRows();
}

function toggleAllBatchExpenses(on) {
  _batchExpenseRows.forEach(r => { r.include = !!on; });
  renderBatchExpenseRows();
}

function deselectDuplicateBatchExpenses() {
  let n = 0;
  const dupIndex = _batchExpenseDest === 'business' ? _buildDuplicateExpenseIndex() : null;
  // Snapshot first: unticking as we go changes what _batchExpenseDuplicate
  // sees for the rows after it, so a run of three copies would only lose one.
  const flagged = _batchExpenseRows.filter(r => r.include !== false && _batchExpenseDuplicate(r, dupIndex));
  flagged.forEach(r => { r.include = false; n++; });
  renderBatchExpenseRows();
  showToast(n ? `Deselected ${n} likely duplicate${n > 1 ? 's' : ''}` : 'No duplicates flagged', n ? 'ok' : 'warn');
}

/** Apply the toolbar's category (or date) to every selected row at once. */
function applyBatchExpenseBulk(field) {
  const src = field === 'date' ? $('bx-bulk-date') : $('bx-bulk-cat');
  const value = src?.value || '';
  if (!value) { showToast(`⚠ Choose a ${field === 'date' ? 'date' : 'category'} first`, 'warn'); return; }
  let n = 0;
  _batchExpenseRows.forEach(r => {
    if (r.include === false) return;
    if (field === 'date') r.date = value;
    else { r.category = value; r.categoryPicked = true; }
    n++;
  });
  renderBatchExpenseRows();
  showToast(n ? `Applied to ${n} row${n > 1 ? 's' : ''}` : 'No rows selected', n ? 'ok' : 'warn');
}

const BATCH_STATUS_LABEL = {
  ready: 'Not read yet',
  scanning: 'Reading…',
  scanned: 'Read',
  failed: 'Could not read',
  manual: 'Typed in'
};

function _batchExpenseStatusCell(row, ledgerIndex) {
  const dup = _batchExpenseDuplicate(row, ledgerIndex);
  const conf = Number(row.confidence);
  const bits = [`<span class="bx-status bx-status-${row.status}">${BATCH_STATUS_LABEL[row.status] || ''}</span>`];
  if (row.status === 'scanned' && Number.isFinite(conf) && conf > 0 && conf < 0.5) {
    bits.push(`<span class="bx-flag">hard to read, check the total</span>`);
  }
  if (dup === 'ledger') bits.push(`<span class="bx-flag bx-flag-warn">already in the ledger</span>`);
  if (dup === 'batch') bits.push(`<span class="bx-flag bx-flag-warn">same as a row above</span>`);
  (row.scanFlags || []).forEach((f, i) => {
    const fix = f.fix
      ? ` <button class="btn sm bx-fix" type="button" onclick="applyBatchScanFix(${jsArg(row.uid)}, ${i})">${escapeHtml(f.fix.label)}</button>`
      : '';
    bits.push(`<span class="bx-flag${f.tone === 'note' ? '' : ' bx-flag-warn'}">${escapeHtml(f.text)}${fix}</span>`);
  });
  if (row.error) bits.push(`<span class="bx-flag bx-flag-bad">${escapeHtml(row.error)}</span>`);
  return bits.join('');
}

function renderBatchExpenseRows() {
  const wrap = $('bx-rows');
  if (!wrap) return;
  const rows = _batchExpenseRows;
  wrap.closest?.('.modal')?.classList.toggle('is-bx-empty', !rows.length);

  if (!rows.length) {
    wrap.innerHTML = `<div class="empty-state bx-empty">Nothing here yet. Drop your receipts above, or add a row and type one in.</div>`;
    _updateBatchExpenseSummary();
    return;
  }

  const cats = _batchExpenseCategories();
  const catOptions = (sel) => `<option value="">Category…</option>`
    + cats.map(c => `<option${c === sel ? ' selected' : ''}>${escapeHtml(c)}</option>`).join('');
  const currencies = _batchExpenseCurrencies();
  const curOptions = (sel) => (currencies.includes(sel) ? currencies : [sel, ...currencies])
    .filter(Boolean)
    .map(c => `<option${c === sel ? ' selected' : ''}>${escapeHtml(c)}</option>`).join('');
  // Built once for the whole table, not once per row — see _batchExpenseDuplicate.
  const dupIndex = _batchExpenseDest === 'business' ? _buildDuplicateExpenseIndex() : null;

  wrap.innerHTML = `
    <div class="tbl-wrap bx-tbl-wrap">
      <table class="tbl bx-tbl">
        <thead><tr>
          <th class="bx-col-check"></th>
          <th>Receipt</th><th>Date</th><th>Vendor / what it was</th><th>Category</th><th>Ref</th>
          <th class="r bx-col-amount">Amount</th><th class="bx-col-actions"></th>
        </tr></thead>
        <tbody>
        ${rows.map(r => `
          <tr data-bx-row="${r.uid}"${_batchExpenseDuplicate(r, dupIndex) ? ' class="bx-dup"' : ''}>
            <td class="bx-col-check"><input type="checkbox" data-bx-include="${r.uid}" ${r.include !== false ? 'checked' : ''} aria-label="Include this expense"></td>
            <td class="bx-cell-file">
              <div class="bx-fname" title="${escapeHtml(r.fileName || 'No receipt attached')}">${r.file ? escapeHtml(r.fileName) : '<span class="bx-nofile">No receipt</span>'}</div>
              <div class="bx-status-wrap" data-bx-status="${r.uid}">${_batchExpenseStatusCell(r, dupIndex)}</div>
            </td>
            <td><input type="date" data-bx-uid="${r.uid}" data-bx-field="date" value="${escapeHtml(r.date || '')}" aria-label="Date"></td>
            <td class="bx-cell-desc">
              <input type="text" data-bx-uid="${r.uid}" data-bx-field="vendor" value="${escapeHtml(r.vendor || '')}" placeholder="Vendor" aria-label="Vendor">
              <input type="text" data-bx-uid="${r.uid}" data-bx-field="description" value="${escapeHtml(r.description || '')}" placeholder="What it was" aria-label="Description">
            </td>
            <td><select data-bx-uid="${r.uid}" data-bx-field="category" aria-label="Category">${catOptions(r.category)}</select></td>
            <td><input type="text" data-bx-uid="${r.uid}" data-bx-field="reference" value="${escapeHtml(r.reference || '')}" placeholder="Ref" aria-label="Reference"></td>
            <td class="r bx-cell-amount">
              <select data-bx-uid="${r.uid}" data-bx-field="currency" aria-label="Currency">${curOptions(r.currency)}</select>
              <input type="number" inputmode="decimal" step="0.01" min="0" data-bx-uid="${r.uid}" data-bx-field="amount" value="${r.amount === '' ? '' : escapeHtml(String(r.amount))}" placeholder="0.00" aria-label="Amount">
            </td>
            <td class="bx-col-actions">
              ${r.file ? `<button class="btn sm" type="button" title="Read this receipt again" aria-label="Read this receipt again" onclick="rescanBatchExpenseRow(${jsArg(r.uid)})"><span class="lead-emoji" aria-hidden="true">✨</span></button>` : ''}
              <button class="btn sm" type="button" title="Remove this row" aria-label="Remove this row" onclick="removeBatchExpenseRow(${jsArg(r.uid)})"><span class="lead-emoji" aria-hidden="true">🗑️</span></button>
            </td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>`;

  wrap.querySelectorAll('[data-bx-field]').forEach(el => {
    el.addEventListener('change', () => {
      const row = _batchExpenseRow(el.getAttribute('data-bx-uid'));
      if (!row) return;
      const field = el.getAttribute('data-bx-field');
      let v = el.value;
      if (field === 'currency') v = String(v).toUpperCase();
      if (field === 'date') v = normalizeReceiptDate(v) || v;
      row[field] = v;
      // A category picked by hand always wins over a later AI read.
      if (field === 'category') row.categoryPicked = true;
      // Editing a row is how a wrongly-flagged duplicate gets cleared, and how
      // a mistyped amount creates a new one — so the flags follow every edit.
      row.error = '';
      if (row.scanFlags) row.scanFlags = row.scanFlags.filter(f => f.field !== field);
      _repaintBatchExpenseStatuses();
      _updateBatchExpenseSummary();
    });
  });
  wrap.querySelectorAll('[data-bx-include]').forEach(cb => {
    cb.addEventListener('change', () => {
      const row = _batchExpenseRow(cb.getAttribute('data-bx-include'));
      if (row) row.include = !!cb.checked;
      _repaintBatchExpenseStatuses();
      _updateBatchExpenseSummary();
    });
  });

  _updateBatchExpenseSummary();
}

/**
 * Refresh only the status/flag cells and the duplicate tint.
 * A full re-render here would throw away whatever the owner is mid-way through
 * typing in another row, which is exactly when a scan tends to land.
 */
function _repaintBatchExpenseStatuses() {
  const dupIndex = _batchExpenseDest === 'business' ? _buildDuplicateExpenseIndex() : null;
  _batchExpenseRows.forEach(row => {
    const cell = document.querySelector(`[data-bx-status="${row.uid}"]`);
    if (cell) cell.innerHTML = _batchExpenseStatusCell(row, dupIndex);
    const tr = document.querySelector(`[data-bx-row="${row.uid}"]`);
    if (tr) tr.classList.toggle('bx-dup', !!_batchExpenseDuplicate(row, dupIndex));
  });
}

/** Push a scanned row's values back into its inputs without redrawing the table. */
function _paintBatchExpenseRow(row) {
  const set = (field, value) => {
    const el = document.querySelector(`[data-bx-uid="${row.uid}"][data-bx-field="${field}"]`);
    if (!el) return;
    // A <select> silently ignores a value it has no <option> for, which is how
    // an AUD receipt used to end up logged as Canadian. A real currency the
    // reader found gets its option; anything else leaves the field alone and
    // the row's own warning says so.
    if (el.tagName === 'SELECT' && !Array.from(el.options).some(o => (o.value || o.textContent).trim() === value)) {
      if (field !== 'currency' || !isCurrencyCode(value)) return;
      setSelectCurrency(el, value);
      return;
    }
    el.value = value;
  };
  set('date', row.date || '');
  set('vendor', row.vendor || '');
  set('description', row.description || '');
  set('category', row.category || '');
  set('reference', row.reference || '');
  set('currency', row.currency || '');
  set('amount', row.amount === '' ? '' : String(row.amount));
  _repaintBatchExpenseStatuses();
  _updateBatchExpenseSummary();
}

/** Selected-row count and per-currency totals, so the pile can be sanity-checked. */
function _updateBatchExpenseSummary() {
  const el = $('bx-summary');
  const submit = $('bx-submit-btn');
  const selected = _batchExpenseRows.filter(r => r.include !== false);
  const totals = {};
  selected.forEach(r => {
    const amt = Number(r.amount) || 0;
    if (!amt) return;
    const cur = String(r.currency || '').toUpperCase() || _batchExpenseDefaultCurrency();
    totals[cur] = (totals[cur] || 0) + amt;
  });
  // Currency code spelled out: two of these share a "$", and a batch summary
  // that reads "$340.19 + $55.00" hides which pile is which.
  const parts = Object.keys(totals).sort().map(c => `${fmt(totals[c], c)} ${c}`);
  if (el) {
    el.textContent = selected.length
      ? `${selected.length} selected${parts.length ? ` · ${parts.join(' + ')}` : ''}`
      : 'Nothing selected';
  }
  if (submit) {
    submit.disabled = !selected.length || _batchExpenseBusy;
    if (!_batchExpenseBusy) {
      submit.textContent = selected.length
        ? `Log ${selected.length} expense${selected.length > 1 ? 's' : ''}`
        : 'Log expenses';
    }
  }
  const unscanned = _batchExpenseRows.filter(r => r.file && r.status !== 'scanned').length;
  const scanBtn = $('bx-scan-btn');
  if (scanBtn && !_batchExpenseBusy) {
    scanBtn.textContent = unscanned ? `✨ AI Scan ${unscanned} receipt${unscanned > 1 ? 's' : ''}` : '✨ AI Scan';
    scanBtn.disabled = !unscanned;
  }
}

function _batchExpenseProgress(done, total, label) {
  const wrap = $('bx-progress');
  const bar = $('bx-progress-bar');
  const text = $('bx-progress-text');
  if (!wrap) return;
  if (total <= 0) { wrap.style.display = 'none'; return; }
  wrap.style.display = '';
  if (bar) bar.style.width = `${Math.round((done / total) * 100)}%`;
  if (text) text.textContent = `${label} ${done} of ${total}`;
}

/**
 * Copy one Gemini reading onto a row, keeping whatever it couldn't determine.
 * `habits` is the vendorHabitIndex() for the run, built once for the pile.
 */
function _applyBatchScanResult(row, parsed, habits = null) {
  const vendor = String(parsed.vendor || '').trim();
  const description = String(parsed.description || '').trim();
  const amount = _parseReceiptAmount(parsed.amount);
  const date = normalizeReceiptDate(parsed.date);
  const warn = [];

  if (vendor) row.vendor = vendor;
  if (description) row.description = description;
  if (amount > 0) row.amount = amount.toFixed(2); else warn.push('amount');
  if (date) row.date = date; else warn.push('date');

  // Any real currency is kept: the row's dropdown gains it as an option (see
  // _paintBatchExpenseRow) and both ledgers convert it when the pile is logged.
  // Only a code that is not a currency at all is refused.
  const want = String(parsed.currency || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3);
  if (want && (_batchExpenseCurrencies().includes(want) || isCurrencyCode(want))) row.currency = want;
  else if (want) warn.push(`currency (${want})`);

  // How this shop has been filed before outranks the reader's guess, the same
  // as on the single-receipt form.
  const cats = _batchExpenseCategories();
  const rule = findExpenseRule(TAX_CENTER.expenseRules, { vendor, description }, { allowed: cats });
  const habit = !rule && vendor && habits ? vendorFilingHabit(vendor, habits, { allowed: cats }) : null;
  const cat = rule ? rule.category : habit ? habit.category
    : (cats.includes(parsed.category) ? parsed.category : inferReceiptCategory(vendor, description));
  // A category the owner picked by hand always wins over rules, habit or AI.
  if (cat && cats.includes(cat) && !row.categoryPicked) row.category = cat;

  if (parsed.reference) row.reference = String(parsed.reference).trim();

  const conf = Number(parsed.confidence);
  row.confidence = Number.isFinite(conf) ? conf : null;
  row.scanFlags = [];
  row.gst = scannedGst(parsed, row.currency);
  // Nothing usable came back at all — say so on the row rather than leaving it
  // looking scanned-and-empty, which reads as "the receipt had no total".
  if (!vendor && !description && amount <= 0 && !date) {
    row.status = 'failed';
    row.error = 'Nothing readable — try a sharper photo, or type it in';
    return;
  }
  row.status = 'scanned';

  // The reader's own doubts, and what the arithmetic and calendar say, as short
  // flags on the row. A flag tied to a field goes away when that field is edited.
  for (const field of scanUncertainFields(parsed)) {
    if ((field === 'amount' || field === 'date') && !warn.includes(field)) warn.push(field);
  }
  const cur = String(row.currency || '').toUpperCase();
  const math = amount > 0 ? checkReceiptMath({ ...parsed, amount }) : { status: 'unchecked' };
  if (math.status === 'before-tax') {
    row.scanFlags.push({
      field: 'amount', text: `may be before tax — with tax it is ${scanMoney(math.expected, cur)}`,
      fix: { field: 'amount', value: math.expected.toFixed(2), label: `Use ${scanMoney(math.expected, cur)}` },
    });
  } else if (math.status === 'mismatch') {
    row.scanFlags.push({ field: 'amount', text: `receipt figures add up to ${scanMoney(math.expected, cur)}, not ${scanMoney(amount, cur)}` });
  }
  const dateConcern = date ? scanDateConcern(date, today()) : null;
  if (dateConcern?.kind === 'future') {
    row.scanFlags.push({
      field: 'date', text: 'date is in the future',
      ...(dateConcern.suggestion
        ? { fix: { field: 'date', value: dateConcern.suggestion, label: `Use ${fmtD(dateConcern.suggestion)}` } }
        : {}),
    });
  } else if (dateConcern?.kind === 'old') {
    row.scanFlags.push({ field: 'date', text: 'date is over two years ago' });
  }
  if (rule && row.category === rule.category) row.scanFlags.push({ field: 'category', tone: 'note', text: `sorted by your rule for "${rule.rule.match}"` });
  if (habit && row.category === habit.category) row.scanFlags.push({ field: 'category', tone: 'note', text: `filed like your other ${vendor} receipts` });
  row.error = warn.length ? `check ${warn.join(', ')}` : '';
}

// "check amount, date" with one field taken out, once the owner has dealt with it.
function _batchErrorWithout(error, field) {
  const text = String(error || '');
  if (!text.startsWith('check ')) return text;
  const left = text.slice(6).split(', ').filter(f => f !== field);
  return left.length ? `check ${left.join(', ')}` : '';
}

/** Take one of a row's suggested fixes (the "Use …" button beside a flag). */
function applyBatchScanFix(uid, index) {
  const row = _batchExpenseRow(uid);
  const flag = row?.scanFlags?.[index];
  if (!flag?.fix) return;
  const field = flag.fix.field;
  row[field] = flag.fix.value;
  row.scanFlags = row.scanFlags.filter(f => f.field !== field);
  row.error = _batchErrorWithout(row.error, field);
  _paintBatchExpenseRow(row);
}

async function scanAllBatchExpenses(force) {
  if (_batchScanAbort) { _batchScanAbort.abort(); return; }
  const targets = _batchExpenseRows.filter(r => r.file && (force || r.status !== 'scanned'));
  if (!targets.length) { showToast('⚠ No receipts left to read', 'warn'); return; }

  const apiKey = TAX_CENTER.settings?.geminiKey || '';
  if (!apiKey && !anyAiReady(TAX_CENTER.settings)) { showToast('⚠ Choose a Google Cloud Model Garden model in Settings › AI and receipts', 'err'); return; }

  const btn = $('bx-scan-btn');
  const ac = new AbortController();
  _batchScanAbort = ac;
  _batchExpenseBusy = true;
  // A whole pile takes as long as it takes, so the only bound worth having is
  // the owner's — the button stays live so it can cancel.
  if (btn) { btn.textContent = 'Reading… (tap to cancel)'; btn.disabled = false; }

  targets.forEach(r => { r.status = 'scanning'; r.error = ''; });
  _repaintBatchExpenseStatuses();

  let done = 0;
  _batchExpenseProgress(0, targets.length, 'Read');
  const readOpts = { signal: ac.signal, asOf: today(), home: _batchExpenseDefaultCurrency() };
  const habits = _receiptHabitIndex();

  try {
    const results = await _runExtractionPool(targets, BATCH_SCAN_CONCURRENCY, async (row) => {
      const parsed = await _extractReceiptFromFile(apiKey, row.file, readOpts);
      _applyBatchScanResult(row, parsed, habits);
      _paintBatchExpenseRow(row);
      _batchExpenseProgress(++done, targets.length, 'Read');
      return true;
    });

    const failed = results.filter(r => r && !r.ok);
    failed.forEach(r => {
      r.item.status = 'failed';
      r.item.scanFlags = [];
      // Shown on the row itself, where there is no room and no console to
      // fall back on, so it gets the plain-language version too.
      r.item.error = (r.error ? _friendlyScanError(r.error) : 'Could not read this one').slice(0, 90);
    });
    _repaintBatchExpenseStatuses();

    const ok = targets.length - failed.length;
    showToast(
      failed.length
        ? `Read ${ok} of ${targets.length} — ${failed.length} need${failed.length > 1 ? '' : 's'} typing in by hand`
        : `✓ Read all ${ok} receipt${ok > 1 ? 's' : ''} — check the totals before logging`,
      failed.length ? 'warn' : 'ok',
      failed.length ? 5200 : 3600
    );
  } catch (e) {
    if (e && e.name === 'AbortError') {
      // Rows still queued behind the cancel never got a reading; put them back
      // rather than leaving them stuck reading forever.
      _batchExpenseRows.forEach(r => { if (r.status === 'scanning') r.status = 'ready'; });
      _repaintBatchExpenseStatuses();
      showToast('Scan cancelled', 'warn');
    } else {
      console.error('Batch scan error:', e);
      showToast(`⚠ Could not read these receipts — ${_friendlyScanError(e)}`, 'err', 5200);
    }
  } finally {
    _batchScanAbort = null;
    _batchExpenseBusy = false;
    _batchExpenseProgress(0, 0, '');
    if (btn) btn.disabled = false;
    _updateBatchExpenseSummary();
  }
}

async function rescanBatchExpenseRow(uid) {
  const row = _batchExpenseRow(uid);
  if (!row || !row.file) return;
  if (_batchScanAbort) { showToast('⚠ A scan is already running', 'warn'); return; }
  const apiKey = TAX_CENTER.settings?.geminiKey || '';
  if (!apiKey && !anyAiReady(TAX_CENTER.settings)) { showToast('⚠ Choose a Google Cloud Model Garden model in Settings › AI and receipts', 'err'); return; }

  const ac = new AbortController();
  _batchScanAbort = ac;
  row.status = 'scanning'; row.error = '';
  _repaintBatchExpenseStatuses();
  try {
    const parsed = await _extractReceiptFromFile(apiKey, row.file, {
      signal: ac.signal, asOf: today(), home: _batchExpenseDefaultCurrency(),
    });
    _applyBatchScanResult(row, parsed, _receiptHabitIndex());
    _paintBatchExpenseRow(row);
  } catch (e) {
    row.status = 'failed';
    row.scanFlags = [];
    row.error = (e && e.name === 'AbortError') ? 'Cancelled' : String(e?.message || e).slice(0, 90);
    _repaintBatchExpenseStatuses();
  } finally {
    _batchScanAbort = null;
  }
}

/** Warm every rate the batch will need in one go, instead of one await per row. */
async function _warmBatchExpenseRates(currencies, target) {
  const to = String(target || 'CAD').toUpperCase();
  const needed = Array.from(new Set(currencies.map(c => String(c || to).toUpperCase())))
    .filter(c => c !== to && !_fxRateCache[`${c}_${to}`]);
  if (!needed.length) return;
  await Promise.all(needed.map(c => fetchLiveRate(c, to).catch(() => null)));
}

async function submitBatchExpenses() {
  if (_batchExpenseBusy) { showToast('⚠ Still working — hang on', 'warn'); return; }
  const rows = _batchExpenseRows.filter(r => r.include !== false);
  if (!rows.length) { showToast('⚠ Nothing selected to log', 'warn'); return; }

  // An expense with no amount or no name is one the owner can't find again.
  // Refuse the batch and point at the rows rather than quietly dropping them.
  const invalid = rows.filter(r => !(Number(r.amount) > 0) || !_batchExpenseDescription(r));
  if (invalid.length) {
    invalid.forEach(r => { r.error = 'Needs a description and an amount'; });
    _repaintBatchExpenseStatuses();
    showToast(`⚠ ${invalid.length} row${invalid.length > 1 ? 's need' : ' needs'} a description and an amount`, 'warn', 4600);
    return;
  }

  const dupIndex = _batchExpenseDest === 'business' ? _buildDuplicateExpenseIndex() : null;
  const dupes = rows.filter(r => _batchExpenseDuplicate(r, dupIndex) === 'ledger');
  if (dupes.length) {
    const proceed = await confirmDialog(
      `${dupes.length} of these already look like expenses in your ledger (same date, same amount). Log them again anyway?`,
      { title: 'Possible duplicates', okLabel: 'Log them all', cancelLabel: 'Let me deselect them' }
    );
    if (!proceed) return;
  }

  _batchExpenseBusy = true;
  const submit = $('bx-submit-btn');
  if (submit) { submit.disabled = true; submit.textContent = 'Logging…'; }
  let posted;
  try {
    posted = _batchExpenseDest === 'business'
      ? await _postBatchToBusinessLedger(rows)
      : await _postBatchToProjectLedger(rows);
  } catch (e) {
    // Anything the per-row handling didn't catch — a failed ledger write, a
    // dead connection. The rows stay staged so the batch can be retried
    // rather than retyped from the receipts all over again.
    console.error('Batch expense logging failed:', e);
    reportClientError('batch-expense-log-failed', e && e.message, { stack: e && e.stack });
    _batchExpenseBusy = false;
    _batchExpenseProgress(0, 0, '');
    renderBatchExpenseRows();
    showToast('⚠ Could not log this batch — nothing was lost, try again', 'err', 6000);
    return;
  }
  _batchExpenseBusy = false;

  const bits = [];
  if (posted.logged) bits.push(`✓ Logged ${posted.logged} expense${posted.logged > 1 ? 's' : ''}${posted.pending ? ' for approval' : ''}`);
  if (posted.failed) bits.push(`${posted.failed} could not be saved`);
  showToast(bits.join(' · ') || 'Nothing logged', posted.failed ? 'err' : 'ok', posted.failed ? 6000 : 3200);

  // Receipts are the part an accountant asks for, so never let a "✓ Logged"
  // imply they all landed. The expenses are in either way — say which ones
  // still need a file, and where to attach it.
  if (posted.receiptsLost) {
    showToast(
      `⚠ ${posted.receiptsLost} receipt${posted.receiptsLost > 1 ? 's' : ''} could not be saved — the expense${posted.receiptsLost > 1 ? 's are' : ' is'} logged, attach the file from the ledger row`,
      'err', 7000
    );
  }

  if (posted.failed) {
    // Keep only what didn't make it, so a retry can't double-post the rest.
    _batchExpenseRows = _batchExpenseRows.filter(r => posted.failedUids.has(r.uid));
    _batchExpenseProgress(0, 0, '');
    renderBatchExpenseRows();
    if (submit) submit.disabled = false;
    return;
  }
  _batchExpenseProgress(0, 0, '');
  closeBatchExpenseModal();
}

/** The GST/HST read off a row's receipt, unless its total was since changed to less than that. */
const gstOf = (row) => { const gst = row.gst == null ? null : typedGst(row.gst, row.amount); return gst == null ? {} : { gst }; };

/** Post the batch into the Tax Centre's operating ledger. Publisher only. */
async function _postBatchToBusinessLedger(rows) {
  const base = (TAX_CENTER.settings?.baseCurrency || 'CAD').toUpperCase();
  await _warmBatchExpenseRates(rows.map(r => r.currency), base);

  if (!TAX_CENTER.businessExpenses) TAX_CENTER.businessExpenses = [];
  const trip = ($('bx-trip')?.value || '').trim();
  let logged = 0, receiptsLost = 0, done = 0;
  const entries = [];
  // One base per batch plus the row's own offset. A bare Date.now() per row
  // collides whenever two saves land in the same millisecond, and every ledger
  // action — edit, delete, attach a receipt — addresses a row by this id.
  const idBase = Date.now() + Math.floor(Math.random() * 100000);

  for (const row of rows) {
    _batchExpenseProgress(done, rows.length, 'Logged');
    const currency = String(row.currency || base).toUpperCase();
    const amount = Number(row.amount) || 0;
    const desc = _batchExpenseDescription(row);
    const cat = row.category || 'Other';

    let receipt = '';
    if (row.file) {
      const saved = await saveReceiptBestEffort(row.file, 'General', { date: row.date, desc, cat, amount, currency });
      receipt = saved.ref;
      if (saved.storage === 'none') receiptsLost++;
      else if (saved.storage === 'cloud') row._cloud = true;
    }

    // The rate warmed for this batch (_warmBatchExpenseRates). None to be had
    // means no converted value yet, flagged and filled in by the Tax Centre
    // once online — not a silent 1:1.
    // The rate published for the receipt's own date, as on the manual form.
    const fxRate = currency === base ? 1 : (await resolveExpenseRate(currency, row.date || today(), base).catch(() => 0));
    const entry = {
      id: idBase + logged,
      desc, cat, currency, amount, fxRate: fxRate || null,
      baseAmount: fxRate ? roundCents(amount * fxRate) : null,
      ...(fxRate ? {} : { fxMissing: true }),
      date: row.date || today(),
      ref: row.reference || '',
      receipt,
      trip,
      ...gstOf(row),
    };
    // What the Tax Centre reads when it counts receipts still waiting to come
    // down from the cloud into the folder.
    if (row._cloud) entry.receiptCloudAt = new Date().toISOString();
    entries.push(entry);
    logged++;
    done++;
    _batchExpenseProgress(done, rows.length, 'Logged');
  }

  // Newest-first, matching how a single submit lands them.
  entries.reverse().forEach(e => TAX_CENTER.businessExpenses.unshift(e));
  await saveTaxCenter();
  if (typeof renderTaxCenter === 'function') renderTaxCenter();
  return { logged, failed: 0, failedUids: new Set(), receiptsLost, pending: false };
}

/** Post the batch into the active book's own expense ledger. */
async function _postBatchToProjectLedger(rows) {
  const book = getBook();
  const native = getBookCurrencyCode(book);
  await _warmBatchExpenseRates(rows.map(r => r.currency), native);
  await _warmBatchExpenseRates([native, ...rows.map(r => r.currency)], 'CAD');

  const author = isAuthor();
  const s = getState();
  if (!s.expenses) s.expenses = [];

  let logged = 0, receiptsLost = 0, done = 0;
  const failedUids = new Set();
  const entries = [];
  const idBase = Date.now() + Math.floor(Math.random() * 100000);

  for (const row of rows) {
    _batchExpenseProgress(done, rows.length, 'Logged');
    const origCurrency = String(row.currency || native).toUpperCase();
    const origAmount = Number(row.amount) || 0;
    const cat = row.category || 'Other';

    // Same conversion the single-expense form does: convert into the book's
    // own currency when a rate is available, and keep the currency actually
    // paid in the description so the ledger still shows what left the account.
    let amount = origAmount;
    let currency = native;
    let fxNote = '';
    let fxRate = null;
    if (origCurrency !== native) {
      // The rate for the receipt's own date, as the business side of this sheet
      // and the single-expense form use. Today's rate would value a back-dated
      // receipt at the wrong amount.
      const rate = await resolveExpenseRate(origCurrency, row.date || today(), native).catch(() => 0);
      if (rate) { amount = origAmount * rate; fxRate = rate; fxNote = ` (Paid ${origCurrency} ${origAmount.toFixed(2)})`; }
      else { currency = origCurrency; }
    }
    const desc = _batchExpenseDescription(row) + fxNote;

    let receipt = '';
    if (row.file) {
      if (author) {
        try {
          receipt = await uploadReceiptToCloud(row.file, activeBook);
        } catch (e) {
          console.error('Batch receipt upload failed', e);
        }
      } else {
        const saved = await saveReceiptBestEffort(row.file, book.title, {
          date: row.date, desc, cat, amount: origAmount, currency: origCurrency, book: book.title
        });
        receipt = saved.ref;
        if (saved.storage === 'cloud') row._cloud = true;
      }
      if (!receipt) receiptsLost++;
    }

    // The CAD rate for the receipt's own date, never today's cached one.
    const cadRate = currency === 'CAD' ? 1
      : ((await resolveExpenseRate(currency, row.date || today(), 'CAD').catch(() => 0)) || null);
    const entry = {
      id: idBase + logged,
      desc, cat, amount, currency, origAmount, origCurrency,
      date: row.date || today(),
      ref: row.reference || '',
      receipt,
      fxRate,
      ...gstOf(row),
      // No CAD rate known: leave the CAD value empty so the Tax Centre converts
      // it at the expense's date's rate, rather than booking it 1:1.
      baseAmount: cadRate ? roundCents(amount * cadRate) : null,
      ...(cadRate ? {} : { fxMissing: true })
    };
    if (row._cloud || (author && receipt)) entry.receiptCloudAt = new Date().toISOString();

    if (author) {
      try {
        await window._fbSubmitActivity(activeBook, 'expenses', entry);
        addLog('log-expenses', `${cat}: ${desc} — ${fmt(amount, currency)} (Submitted)`, 'ok');
        logged++;
      } catch (e) {
        console.error('Batch submission error:', e);
        reportClientError('batch-expense-submit-failed', e && e.message, { stack: e && e.stack });
        failedUids.add(row.uid);
      }
    } else {
      entries.push(entry);
      addLog('log-expenses', `${cat}: ${desc} — ${fmt(amount, currency)}`, 'ok');
      logged++;
    }
    done++;
    _batchExpenseProgress(done, rows.length, 'Logged');
  }

  if (entries.length) {
    entries.reverse().forEach(e => s.expenses.unshift(e));
    await saveState(activeBook);
  }
  if (author && logged) {
    // One alert for the pile. Sending the publisher an email per receipt is
    // how a batch of fourteen turns into fourteen ignored notifications.
    const cats = Array.from(new Set(rows.map(r => r.category || 'Other')));
    let minDate = '', maxDate = '';
    for (let i = 0; i < rows.length; i++) {
      const d = rows[i].date;
      if (!d) continue;
      if (!minDate || d < minDate) minDate = d;
      if (!maxDate || d > maxDate) maxDate = d;
    }
    await notifyPublisherSubmission('Expense approval', {
      batch: `${logged} expenses`,
      categories: cats,
      dates: `${minDate} → ${maxDate}`
    }, `${logged} expenses submitted for approval`);
  }
  renderExpenses();
  updateDash();
  return { logged, failed: failedUids.size, failedUids, receiptsLost, pending: author };
}

// In-flight extraction, so Cancel and closing the modal can actually stop it.
let _emailExtractAbort = null;
// Gemini output keyed by Gmail message id — adjusting the selection and
// re-running no longer re-pays for emails already extracted this session.
let _emailExtractCache = {};

function _buildReceiptPrompt() {
  const allowedCats = EXPENSE_CATEGORIES.join(' | ');
  return `You extract purchase receipts/invoices from a single email for bookkeeping.
Return JSON matching the provided schema: {"receipts":[…]}
Rules:
1. Include EVERY distinct purchase, payment, invoice, charge, or receipt — including subscriptions, ad spend, shipping labels, software, postage, services, and book printing. One row per receipt.
2. Skip pure shipping-tracking updates, marketing emails, password resets, statements/balances with no charge, payment requests, refunds (note refunds as negative amount).
3. Currency is the ISO 4217 code (e.g. USD, CAD, EUR, GBP, JPY). Default to CAD only if truly unknown.
4. Amount is the TOTAL paid including tax/shipping (number, no symbol). Use a dot decimal.
5. Date is when the charge was made (YYYY-MM-DD). If only month/day given, infer year from email context. If unsure, use today.
6. category must be one of: ${allowedCats}. Use "Other" only if nothing fits.
7. confidence is 0.0–1.0 reflecting how sure you are this is a real receipt.
8. If an attachment is a PDF/image of a receipt, extract from it directly.
9. Never omit a row because one field is unclear. If you cannot confidently determine the total amount, still return the row with your best reading of vendor, date and category, set amount to 0, and set confidence below 0.3. Only omit a row entirely when the email describes no purchase, payment or charge at all.
10. sourceSnippet is <= 240 chars of the original line(s) that justify the row.
If this email contains no purchase at all, return {"receipts":[]}.`;
}

// Run `worker` over `items` with at most `limit` in flight. Never rejects —
// each slot's outcome is captured so one bad email can't discard the rest.
async function _runExtractionPool(items, limit, worker) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
      for (;;) {
        const i = next++;
        if (i >= items.length) return;
        try {
          out[i] = { ok: true, value: await worker(items[i], i) };
        } catch (e) {
          if (e && e.name === 'AbortError') throw e;
          out[i] = { ok: false, error: e, item: items[i] };
        }
      }
    })
  );
  return out;
}

async function _fetchEmailContent(msgId, signal) {
  if (_emailContentCache[msgId]) return _emailContentCache[msgId];
  const data = await _gmailAction(
    'getemailcontent',
    { id: msgId },
    'action=getEmailContent&id=' + encodeURIComponent(msgId),
    { signal },
  );
  if (!data || !data.ok) throw new Error(data.error || 'Failed to fetch content');
  _emailContentCache[msgId] = data.email;
  return data.email;
}

// Batch-fetch content for messages not already cached, chunked at 12 per
// Apps Script call (server-enforced cap). Collapses what used to be one
// Apps Script round-trip — with its own cold start — per selected email
// into a small handful of calls. Only used when the deployed Apps Script
// advertises `batchEmailContent`; older deployments fall through to
// _fetchEmailContent's one-at-a-time path inside the extraction pool.
async function _batchFetchEmailContents(msgIds, signal) {
  const need = msgIds.filter(id => !_emailContentCache[id]);
  if (!need.length) return;
  const chunks = [];
  for (let i = 0; i < need.length; i += 12) chunks.push(need.slice(i, i + 12));
  await Promise.all(chunks.map(async (chunk) => {
    try {
      const data = await _gmailAction(
        'getemailcontents',
        { ids: chunk },
        'action=getEmailContents&ids=' + encodeURIComponent(chunk.join(',')),
        { signal },
      );
      if (!data || !data.ok) return;
      (data.emails || []).forEach(email => { _emailContentCache[email.id] = email; });
    } catch (_) {
      // A chunk failure just means those messages fetch one-at-a-time later.
    }
  }));
}

// Turn base64 an attachment arrived as back into a File, so the shrink the
// scanner already has can be pointed at it. Returns null on anything that
// isn't decodable, and the caller then just uploads what it was given.
function _base64ToFile(base64, mime, name) {
  if (typeof atob !== 'function') return null;
  try {
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new File([bytes], name || 'attachment', { type: mime || 'application/octet-stream' });
  } catch (_) {
    return null;
  }
}

// A receipt photographed and emailed is still a phone photo, and it used to go
// up to the reader at full size. Shrink it once and hang the smaller copy off
// the attachment as `scanBase64`.
//
// Deliberately NOT written back over `base64`: those original bytes are what
// _saveDraftReceiptFiles archives into the receipts folder, and the copy the
// owner keeps for their taxes must stay the document the vendor actually sent —
// full resolution, original format, matching the filename it is saved under.
// Only the upload gets the shrunk version.
async function _shrinkInlineAttachment(f) {
  if (!f || !f.base64 || f._shrunk) return;
  f._shrunk = true;
  if (!/^image\//.test(f.mime || '')) return;
  // Base64 runs about a third larger than the bytes it encodes, so this skips
  // decoding a small attachment only to find out it was not worth decoding.
  if (f.base64.length <= RECEIPT_SCAN_SKIP_DOWNSCALE_BYTES) return;
  const file = _base64ToFile(f.base64, f.mime, f.name);
  if (!file || file.size <= RECEIPT_SCAN_SKIP_DOWNSCALE_BYTES) return;
  try {
    const upload = await _prepareReceiptUpload(file);
    if (upload && upload.scaled && upload.base64) {
      f.scanBase64 = upload.base64;
      f.scanMime = upload.mime;
    }
  } catch (_) {
    // Leave scanBase64 unset — the upload falls back to the original bytes.
    // A slow scan beats a failed one.
  }
}

// The batch endpoint returns attachment metadata only (no base64) to keep the
// response small. Fetch bytes for just the attachments actually selected,
// in parallel, so a deselected multi-MB PDF never crosses the wire at all.
async function _hydrateSelectedAttachmentBytes(msgId, files, signal) {
  const missing = files.filter(f => f && !f.base64);
  if (!missing.length) return;
  await Promise.all(missing.map(async (f) => {
    try {
      const data = await _gmailAction(
        'getattachment',
        { messageId: msgId, idx: f.idx != null ? f.idx : '', name: f.name || '' },
        'action=getAttachment&messageId=' + encodeURIComponent(msgId)
          + '&idx=' + encodeURIComponent(f.idx != null ? f.idx : '')
          + '&name=' + encodeURIComponent(f.name || ''),
        { signal },
      );
      if (data && data.ok && data.base64) f.base64 = data.base64;
    } catch (_) {
      // Leave f.base64 unset — the caller filters those out before uploading.
    }
  }));
}

// How much of one email body is worth sending. The old 80,000-character cap was
// a fifth of a novel per message: a newsletter-styled receipt carries pages of
// footer, unsubscribe boilerplate and legal text, and every one of those
// characters is paid for in reading time on a screen someone is waiting at.
const EMAIL_SCAN_BODY_HEAD = 18_000;
// The total is very often the last thing on the page, so the tail is kept
// rather than truncated away — cutting purely from the front would throw away
// the one figure the whole scan is for.
const EMAIL_SCAN_BODY_TAIL = 6_000;

function _trimEmailBodyForScan(body) {
  const text = String(body || '');
  if (text.length <= EMAIL_SCAN_BODY_HEAD + EMAIL_SCAN_BODY_TAIL) return text;
  return text.slice(0, EMAIL_SCAN_BODY_HEAD)
    + '\n[… middle of this email omitted …]\n'
    + text.slice(-EMAIL_SCAN_BODY_TAIL);
}

// Gemini sometimes returns "1,234.56" or "$45.00" despite the NUMBER schema.
// Coercing here beats the old silent `.filter()` drop. The rules live in
// receipt-scan-checks.js: the old strip-to-digits read "12,50 $" as 1250.
function _parseReceiptAmount(v) {
  return parseScannedAmount(v);
}

function _parseReceiptJson(text) {
  try {
    return JSON.parse(text);
  } catch (_) {
    // Truncated or fenced output — salvage what we can rather than throwing
    // away the whole email.
    const m = String(text || '').match(/\{[\s\S]*\}/);
    if (m) {
      try { return JSON.parse(m[0]); } catch (_e) { /* fall through */ }
    }
    return { receipts: [] };
  }
}

// Map raw Gemini rows onto editable drafts. Nothing is discarded any more —
// a row Gemini couldn't price keeps its place, flagged and unchecked, the
// same "read confidently or leave it blank and flag it" rule postage-intake.js
// already enforces for shipping labels. A receipt that silently vanished
// because one field was unclear is indistinguishable from a receipt that was
// never scanned at all; this way the owner sees it and decides.
function _draftsFromReceiptRows(rows, msgId) {
  const list = Array.isArray(rows) ? rows : [];
  const drafts = [];
  let flagged = 0;
  list.forEach((r, i) => {
    const parsedAmount = _parseReceiptAmount(r.amount);
    const amountUnknown = needsReceiptAmount({ amount: parsedAmount });
    const email = msgId ? _emailContentCache[msgId] : null;
    const draft = {
      vendor: String(r.vendor || '').trim(),
      description: String(r.description || r.vendor || 'Receipt').trim(),
      date: normalizeReceiptDate(r.date) || today(),
      amount: amountUnknown ? 0 : parsedAmount,
      amountUnknown,
      currency: String(r.currency || 'CAD').toUpperCase().slice(0, 3),
      reference: String(r.reference || '').trim(),
      category: EXPENSE_CATEGORIES.includes(r.category)
        ? r.category
        : inferReceiptCategory(r.vendor, r.description),
      sourceSnippet: String(r.sourceSnippet || '').slice(0, 240),
      emailSubject: email?.subject || '',
      emailFrom: email?.from || '',
      emailDate: email?.date || '',
      confidence: Number(r.confidence || 0.7),
      // An unpriced row must be a deliberate checkbox, never an automatic
      // import — the whole point of flagging it instead of dropping it.
      include: !amountUnknown,
      msgId: msgId || '',
      rowIndex: i,
      selectedAtts: (msgId && email) ? _selectedFileParts(msgId, email) : []
    };
    draft.ref = receiptDraftRef(draft, { totalForMsg: list.length });
    drafts.push(draft);
    if (amountUnknown) flagged++;
  });
  return { drafts, flagged };
}

// Live progress panel pinned above the drafts table, with a Cancel that works.
function _renderExtractProgress(state) {
  const wrap = $('email-receipt-results');
  if (!wrap) return;
  let panel = wrap.querySelector('[data-extract-progress]');
  if (!panel) {
    panel = document.createElement('div');
    panel.setAttribute('data-extract-progress', '1');
    panel.className = 'email-extract-progress';
    wrap.prepend(panel);
  }
  if (state.done) { panel.remove(); return; }
  const pct = state.total ? Math.round((state.completed / state.total) * 100) : 0;
  panel.innerHTML = `
    <div class="email-extract-progress-head">
      <span class="spinner" style="width:13px;height:13px;"></span>
      <span>Reading email ${Math.min(state.completed + 1, state.total)} of ${state.total}${state.found ? ` · ${state.found} receipt${state.found === 1 ? '' : 's'} found` : ''}</span>
      <button type="button" class="btn sm" onclick="cancelEmailReceiptExtraction()">Cancel</button>
    </div>
    <div class="email-extract-progress-bar"><span style="width:${pct}%;"></span></div>`;
}

function cancelEmailReceiptExtraction() {
  if (_emailExtractAbort) {
    _emailExtractAbort.abort();
    showToast('Extraction cancelled', 'warn');
  }
}

// One-line accounting of what happened, shown above the drafts table so a
// partial batch failure or a row that needs a figure is never invisible.
function _renderExtractSummary({ total, failures, alreadyImported, flaggedRows, truncated }) {
  const wrap = $('email-receipt-results');
  if (!wrap) return;
  const bits = [];
  if (alreadyImported) bits.push(`${alreadyImported} already imported, skipped`);
  if (failures && failures.length) bits.push(`${failures.length} of ${total} couldn't be read — <button type="button" class="btn sm" onclick="retryFailedEmailExtractions()">Retry</button>`);
  if (flaggedRows) bits.push(`${flaggedRows} row${flaggedRows > 1 ? 's' : ''} need${flaggedRows > 1 ? '' : 's'} an amount before importing`);
  if (truncated) bits.push(`a response was truncated — some receipts on a busy email may be missing`);
  if (!bits.length) return;
  const banner = document.createElement('div');
  banner.className = 'email-extract-summary';
  banner.innerHTML = bits.join(' · ');
  wrap.prepend(banner);
  if (failures && failures.length) _lastFailedEmailIds = failures.map(f => f.item);
}

let _lastFailedEmailIds = [];
function retryFailedEmailExtractions() {
  if (!_lastFailedEmailIds.length) return;
  _gmailSelectedIds = new Set(_lastFailedEmailIds);
  document.querySelectorAll('.gmail-email-cb').forEach(cb => {
    const id = cb.getAttribute('data-msg-id');
    cb.checked = _gmailSelectedIds.has(id);
    toggleEmailRowSelection(id, cb.checked);
  });
  extractReceiptsFromEmailText();
}

async function extractReceiptsFromEmailText() {
  const apiKey = TAX_CENTER.settings?.geminiKey;
  if (!anyAiReady(TAX_CENTER.settings)) { showToast('Choose a Google Cloud Model Garden model in Settings › AI and receipts', 'err'); return; }
  if (!navigator.onLine) {
    showToast('Offline — reconnect to extract receipts', 'warn');
    return;
  }

  const btn = $('email-receipt-scan-btn');
  const prev = btn.textContent;
  const wrap = $('email-receipt-results');

  let parts = [];
  const prompt = _buildReceiptPrompt();

  if (_activeEmailImportTab === 'gmail') {
    const msgIds = _gmailSelectedIds.size
      ? Array.from(_gmailSelectedIds)
      : Array.from(document.querySelectorAll('.gmail-email-cb:checked'))
        .map(cb => cb.getAttribute('data-msg-id'));
    if (!msgIds.length) {
      showToast('Select at least one email to extract drafts from', 'warn');
      return;
    }

    // Emails already imported carry their message id on the expense, so this
    // is an exact skip — no tokens spent re-extracting last month's receipts.
    const importedMsgIds = new Set(
      (TAX_CENTER.businessExpenses || []).map(e => e.emailMsgId).filter(Boolean)
    );
    const todo = msgIds.filter(id => !importedMsgIds.has(id));
    const alreadyImported = msgIds.length - todo.length;
    if (!todo.length) {
      showToast(`All ${msgIds.length} selected email${msgIds.length === 1 ? ' is' : 's are'} already imported`, 'warn');
      return;
    }

    _emailExtractAbort = new AbortController();
    const signal = _emailExtractAbort.signal;
    const timeoutId = setTimeout(() => _emailExtractAbort && _emailExtractAbort.abort(), 180000);

    if (btn) { btn.disabled = true; btn.textContent = 'Extracting…'; }
    if (wrap) wrap.innerHTML = '';

    const collected = [];
    const failures = [];
    let completed = 0;
    let flaggedRows = 0;
    let truncatedAny = false;
    _renderExtractProgress({ completed: 0, total: todo.length, found: 0 });

    // On a deployed Apps Script new enough to advertise it, fetch every
    // message's content in a handful of batched calls up front instead of
    // one call per message inside the pool below. Falls through silently on
    // an older deployment — _fetchEmailContent's per-message path still runs.
    try {
      const caps = await fetchSheetsCapabilities();
      if (caps && caps.batchEmailContent) {
        await _batchFetchEmailContents(todo, signal);
      }
    } catch (_) { /* fall back to per-message fetch below */ }

    try {
      await _runExtractionPool(todo, EMAIL_EXTRACT_CONCURRENCY, async (msgId) => {
        let rows;
        if (_emailExtractCache[msgId]) {
          rows = _emailExtractCache[msgId];
        } else {
          const email = await _fetchEmailContent(msgId, signal);
          const selected = _selectedFileParts(msgId, email);
          // The batch endpoint sends attachment metadata only — fetch bytes
          // for just the files actually selected, not everything on the
          // message.
          await _hydrateSelectedAttachmentBytes(msgId, selected, signal);
          // Shrink whatever arrived at full size. The older per-message
          // endpoint hands attachment bytes back inline, so hydration never
          // sees those — without this, only half the Gmail path got smaller.
          await Promise.all(selected.map(f => _shrinkInlineAttachment(f)));
          const emailParts = [
            { text: prompt },
            {
              text: `--- SUBJECT: "${email.subject}" FROM: ${email.from} DATE: ${email.date} ---\n`
                + _trimEmailBodyForScan(email.body)
            }
          ];
          for (const f of selected) {
            if (f && f.base64) {
              // The shrunk copy when there is one, the original otherwise.
              emailParts.push({
                inline_data: { mime_type: f.scanMime || f.mime, data: f.scanBase64 || f.base64 }
              });
            }
          }
          const out = await _callAiForReceipts(apiKey, emailParts, {
            signal,
            schema: RECEIPT_EXTRACTION_SCHEMA,
            thinkingBudget: GEMINI_THINKING_SORT
          });
          if (out.truncated) truncatedAny = true;
          rows = _parseReceiptJson(out.text || '{}').receipts || [];
          _emailExtractCache[msgId] = rows;
        }

        const { drafts, flagged } = _draftsFromReceiptRows(rows, msgId);
        flaggedRows += flagged;
        collected.push(...drafts);
        completed++;
        // Rows land as they arrive instead of after the whole batch.
        _setManualDrafts(collected);
        renderEmailReceiptDrafts(_emailReceiptDrafts);
        _renderExtractProgress({ completed, total: todo.length, found: collected.length });
        return drafts;
      }).then(results => {
        results.forEach(r => { if (r && !r.ok) failures.push(r); });
      });
    } catch (e) {
      if (e && e.name === 'AbortError') {
        _renderExtractProgress({ done: true });
        if (btn) { btn.disabled = false; btn.textContent = prev; }
        _emailExtractAbort = null;
        clearTimeout(timeoutId);
        _setManualDrafts(collected);
        renderEmailReceiptDrafts(_emailReceiptDrafts);
        return;
      }
      console.error('[email-receipt-import] extraction failed', e);
    } finally {
      clearTimeout(timeoutId);
      _emailExtractAbort = null;
    }

    _renderExtractProgress({ done: true });
    _setManualDrafts(collected);
    renderEmailReceiptDrafts(_emailReceiptDrafts);
    _renderExtractSummary({
      total: todo.length,
      found: collected.length,
      failures,
      alreadyImported,
      flaggedRows,
      truncated: truncatedAny
    });

    if (btn) { btn.disabled = false; btn.textContent = prev; }
    if (collected.length) {
      showToast(`✓ Found ${collected.length} receipt${collected.length > 1 ? 's' : ''}`);
    } else if (!failures.length) {
      showToast('No receipts detected in the selected emails', 'warn');
    }
    return;
  }

  parts.push({ text: prompt });

  {
    const pasted = ($('email-receipt-source')?.value || '').trim();
    const fileInput = $('email-receipt-files');
    const files = Array.from(fileInput?.files || []);
    if (!pasted && !files.length) { showToast('Paste emails or attach files first', 'warn'); return; }

    if (btn) btn.disabled = true;
    btn.textContent = 'Extracting…';
    if (wrap) wrap.innerHTML = `<div style="font-size:var(--text-sm);color:var(--text3);">Reading attachments and querying Gemini…</div>`;

    try {
      const fileParts = await readReceiptFiles(files);
      // Tracking links and legal footers are stripped from the AI's copy only —
      // they never hold an amount and were most of what a pasted email cost.
      const cleanedText = receiptTextForAi(parseEmlOrText(pasted));
      if (cleanedText) parts.push({ text: '--- PASTED EMAIL TEXT ---\n' + cleanedText.slice(0, 60000) });
      for (const fp of fileParts) {
        if (fp.kind === 'text' && fp.text) {
          parts.push({ text: `--- FILE: ${fp.name} ---\n` + receiptTextForAi(fp.text).slice(0, 40000) });
        } else if (fp.kind === 'inline' && fp.base64) {
          parts.push({ inline_data: { mime_type: fp.mime, data: fp.base64 } });
        }
      }
    } catch (e) {
      console.error('[email-receipt-import] file read failed', e);
      if (wrap) {
        wrap.innerHTML = `<div style="background:rgba(220,60,60,.08);border:var(--stroke-hair) solid rgba(220,60,60,.25);border-radius:var(--r2);padding:10px 14px;font-size:var(--text-sm);color:var(--red);">File read failed: ${escapeHtml(e.message || e)}</div>`;
      }
      showToast('Could not read files', 'err');
      if (btn) btn.disabled = false;
      btn.textContent = prev;
      return;
    }
  }

  if (wrap) wrap.innerHTML = `<div style="font-size:var(--text-sm);color:var(--text3);">Sending content to Gemini AI…</div>`;
  try {
    const out = await _callAiForReceipts(apiKey, parts, {
      schema: RECEIPT_EXTRACTION_SCHEMA,
      thinkingBudget: GEMINI_THINKING_SORT
    });
    const parsed = _parseReceiptJson(out?.text || '{}');
    const { drafts, flagged } = _draftsFromReceiptRows(parsed.receipts, '');

    _setManualDrafts(drafts);
    renderEmailReceiptDrafts(_emailReceiptDrafts);
    if (!drafts.length) {
      showToast('No receipts detected — check your pasted text or files.', 'warn');
    } else {
      showToast(`✓ Found ${drafts.length} receipt${drafts.length > 1 ? 's' : ''}${flagged ? ` (${flagged} need${flagged > 1 ? '' : 's'} an amount)` : ''}`);
    }
  } catch (e) {
    console.error('[email-receipt-import] Gemini failed', e);
    if (wrap) {
      console.error('[email-receipt-import] extraction failed', e);
      wrap.innerHTML = `<div style="background:rgba(220,60,60,.08);border:var(--stroke-hair) solid rgba(220,60,60,.25);border-radius:var(--r2);padding:10px 14px;font-size:var(--text-sm);color:var(--red);">Could not read these emails — ${escapeHtml(_friendlyScanError(e))}</div>`;
    }
    showToast('Could not extract receipts', 'err');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = prev;
    }
  }
}

// The existing expense a draft would duplicate (same date, amount, currency),
// or null. Used both to flag duplicates and to attach receipt files to an
// already-imported expense that has none yet.
function _duplicateExpenseKey(date, amount, currency) {
  return `${date}|${Number(amount).toFixed(2)}|${String(currency || 'CAD').toUpperCase()}`;
}

// One pass over the ledger, keyed by the same date+amount+currency triple the
// linear scan compared. Rebuilt per render rather than cached: the drafts
// screen is opened against whatever the ledger holds right now.
function _buildDuplicateExpenseIndex() {
  const index = new Map();
  for (const e of (TAX_CENTER.businessExpenses || [])) {
    const key = _duplicateExpenseKey(e.date, e.amount, e.currency);
    if (!index.has(key)) index.set(key, e);
  }
  return index;
}

function _findDuplicateExpense(draft, index) {
  // An unpriced draft's amount is a placeholder, not a real figure — two
  // different unread receipts from the same day would otherwise share a key
  // and read as duplicates of each other. At import time that would merge one
  // receipt's file onto the other's expense row instead of filing its own,
  // silently dropping a receipt rather than merely flagging it.
  if (draft?.amountUnknown) return null;
  const key = _duplicateExpenseKey(draft.date, draft.amount, draft.currency);
  const list = TAX_CENTER.businessExpenses || [];
  const match = index ? (index.get(key) || null) : (list.find(e => _duplicateExpenseKey(e.date, e.amount, e.currency) === key) || null);
  if (match && draft?.shippoMode === 'separate' && typeof shippoTxIdFromRef === 'function' && shippoTxIdFromRef(match.ref)) {
    return list.find(e => !shippoTxIdFromRef(e.ref) && _duplicateExpenseKey(e.date, e.amount, e.currency) === key) || null;
  }
  return match;
}

function _isLikelyDuplicateExpense(draft, index) {
  return !!_findDuplicateExpense(draft, index);
}

/**
 * The subscription charge a drafted receipt belongs to, from what the books
 * hold right now, or null — see lib/subscription-receipts.js. The owner's
 * answers ride on the draft: which subscription (`subscriptionId`) when two
 * fit, and `notSubscription` when it is a separate purchase.
 */
function _subscriptionMatch(draft) {
  if (!draft || draft.notSubscription) return null;
  return matchReceiptToSubscription(
    draft,
    TAX_CENTER.recurring || [],
    TAX_CENTER.businessExpenses || [],
    { chosenId: draft.subscriptionId || '' },
  );
}

/**
 * What the owner said this receipt is, against the charge it was matched to:
 * 'keep' (the charge stays as it is, with the receipt as its proof), 'receipt'
 * (this charge takes the receipt's amount), 'price' (and every charge after
 * it), or '' when they have not said.
 *
 * A receipt at the charge's amount needs no answer. One from the right company
 * at another amount always does — rent counted at the business share against
 * the whole rent, or an Amazon order beside Prime — and nothing is assumed.
 */
function _subscriptionAnswer(item, match, amount) {
  if (match.amountMatches) return 'keep';
  const comparable = match.sameCurrency && amount > 0 && !item.amountUnknown;
  const answer = item.subscriptionAmount;
  if (answer === 'keep') return 'keep';
  if (comparable && (answer === 'receipt' || answer === 'price')) return answer;
  return '';
}

/**
 * Keep a receipt with the subscription charge it pays for, instead of filing
 * it as an expense of its own. A posted charge gets the receipt as its proof;
 * the next charge, when its bill arrives early, is posted now on its own due
 * date (never the bill's, which can sit in the year before). Returns
 * 'attached', 'counted', or '' when the charge is no longer there to keep it
 * with. `choice` is from _subscriptionAnswer.
 */
function _keepReceiptWithSubscription(item, match, { currency, amount, receiptFiles, choice }) {
  const sub = (TAX_CENTER.recurring || []).find(s => s.id === match.subId);
  if (!sub || !choice) return '';
  const baseCur = (TAX_CENTER.settings?.baseCurrency || 'CAD').toUpperCase();
  const useReceipt = choice === 'receipt' || choice === 'price';
  const value = roundCents(amount);

  let line = match.line;
  let outcome = 'attached';
  if (!match.posted) {
    line = postSubscriptionChargeEarly(sub.id, match.charge.monthKey, {
      amount: useReceipt ? value : match.amount,
    });
    if (!line) return '';
    outcome = 'counted';
  } else {
    if (!(TAX_CENTER.businessExpenses || []).includes(line)) return '';
    if (useReceipt) {
      line.amount = value;
      line.amountFromReceipt = true;
      if (line.fxRate) line.baseAmount = roundCents(value * line.fxRate);
      else if (String(line.currency || baseCur).toUpperCase() === baseCur) line.baseAmount = value;
      else { line.baseAmount = null; line.fxMissing = true; }
    }
  }

  // A new price only from the newest charge on: from an older one it would
  // leave the charges posted since at the old price, which isn't "from here on".
  if (choice === 'price' && (!match.posted || match.charge.monthKey >= (sub.lastInjected || ''))) {
    Object.assign(sub, priceChangeFrom(sub, match.charge.date, value) || {});
  }

  Object.assign(line, receiptProofFields(line, {
    receiptFiles,
    receiptCloudAt: receiptFiles.some(isOurCloudReceipt) ? new Date().toISOString() : '',
    emailMsgId: item.msgId || '',
    receiptRef: item.ref || '',
    receiptDate: item.date,
    receiptAmount: item.amountUnknown ? null : value,
    receiptCurrency: currency,
  }));
  // The Gmail finder knows the receipts it filed by this id (its duplicate check).
  if (item.receiptImportId && !line.receiptImportId) line.receiptImportId = item.receiptImportId;
  // Only a receipt at the charge's own amount teaches the subscription its
  // sender: learning from one the owner had to vouch for would let every later
  // email from that address (every Amazon order) pass as the subscription's.
  if (match.amountMatches) {
    const senders = learnedSenders(sub, item.emailFrom);
    if (senders.length) sub.receiptSenders = senders;
  }
  return outcome;
}

// True when an expense already has at least one viewable receipt on file.
function _expenseHasReceipt(e) {
  return !!(e && ((Array.isArray(e.receiptFiles) && e.receiptFiles.length) || e.receipt));
}

/**
 * For a row that belongs to a subscription charge, the same answers the Review
 * inbox asks for: keep it as that charge's proof (which charge, when two fit),
 * use its amount for the charge, or file it on its own. A receipt filed from
 * this table is never kept with a charge without a visible choice — the one-off
 * purchase from a subscription's company has to be able to stay an expense.
 */
function _subscriptionPickHtml(r, i) {
  const result = _subscriptionMatch({ ...r, notSubscription: false });
  const m = result?.match;
  if (!m || m.paused) return '';
  const receiptAmount = !r.amountUnknown && Number(r.amount) > 0;
  // One value carries both answers — which subscription, and what the receipt
  // is against its charge — as "sub:<id>:<answer>".
  const opts = [];
  result.candidates.forEach(c => {
    const when = c.posted ? `on ${c.line.date}` : `due ${c.charge.date}`;
    const charge = `${c.sub.desc} — ${fmtCode(c.amount, c.currency)} ${when}`;
    if (c.covered) { opts.push([`sub:${c.subId}:keep`, `Already in my books (${charge} has its receipt) — skip it`]); return; }
    if (c.amountMatches) { opts.push([`sub:${c.subId}:keep`, `Proof for ${charge}`]); return; }
    opts.push([`sub:${c.subId}:keep`, `Proof for ${charge} — keep ${fmtCode(c.amount, c.currency)}`]);
    if (c.sameCurrency && receiptAmount) opts.push([`sub:${c.subId}:receipt`, `Proof for ${charge} — use ${fmtCode(r.amount, r.currency)} this time`]);
  });
  opts.push(['separate', 'A separate purchase — file it on its own']);

  // Only a receipt at the charge's own amount (or a plain second copy) has an
  // answer to start from; anything else waits for the owner to choose.
  let chosen = '';
  if (r.notSubscription) chosen = 'separate';
  else if (!result.ambiguous && (m.amountMatches || m.covered)) chosen = `sub:${m.subId}:keep`;
  else if (!result.ambiguous && r.subscriptionAmount) chosen = `sub:${m.subId}:${r.subscriptionAmount}`;
  if (chosen && !opts.some(([value]) => value === chosen)) chosen = '';
  if (!chosen) opts.unshift(['', 'What is this receipt? Choose before filing']);
  return `<select data-erd-field="subscriptionPick" data-erd-i="${i}" aria-label="What this receipt is" style="font-size:var(--text-xs);width:100%;margin-top:4px;">${opts
    .map(([value, label]) => `<option value="${escapeHtml(value)}"${value === chosen ? ' selected' : ''}${value ? '' : ' disabled'}>${escapeHtml(label)}</option>`)
    .join('')}</select>`;
}

/**
 * For a row that is a Shippo invoice receipt, let the owner confirm the matched
 * label, pick one of the unreceipted Shippo labels, or mark it as a separate
 * Shippo charge (fee/adjustment/external label) — mirroring _subscriptionPickHtml.
 */
function _shippoPickHtml(r, i) {
  const shippo = _shippoMatchForReview({ ...r, shippoMode: '' });
  if (!shippo) return '';
  const opts = [];
  if (shippo.status === 'already-attached') {
    opts.push(['auto', 'Already in my books (attached to Shippo label) — skip it']);
  } else if (shippo.status === 'matched' && !shippo.manual) {
    const labelText = shippo.expenses.map(e => e.label).join(', ');
    opts.push(['auto', `Proof for Shippo label (${labelText})`]);
  }
  if (r.shippoMode === 'attach' && Array.isArray(r.shippoTargetRefs) && r.shippoTargetRefs.length > 1) {
    opts.push(['manual-multi', `Proof for ${r.shippoTargetRefs.length} selected Shippo labels`]);
  }
  const seenRefs = new Set();
  (shippo.candidates || []).forEach(c => {
    if (!c?.ref || seenRefs.has(c.ref)) return;
    seenRefs.add(c.ref);
    opts.push([`ref:${c.ref}`, `Attach to ${c.label}`]);
  });
  opts.push(['separate', 'A separate Shippo charge — file it on its own']);

  let chosen = '';
  if (r.shippoMode === 'separate') chosen = 'separate';
  else if (r.shippoMode === 'attach' && Array.isArray(r.shippoTargetRefs) && r.shippoTargetRefs.length > 1) chosen = 'manual-multi';
  else if (r.shippoMode === 'attach' && Array.isArray(r.shippoTargetRefs) && r.shippoTargetRefs.length === 1) {
    chosen = `ref:${r.shippoTargetRefs[0]}`;
  } else if (shippo.status === 'matched' || shippo.status === 'already-attached') {
    chosen = 'auto';
  }
  if (chosen && !opts.some(([value]) => value === chosen)) chosen = '';
  if (!chosen) opts.unshift(['', 'What is this Shippo receipt? Choose before filing']);
  return `<select data-erd-field="shippoPick" data-erd-i="${i}" aria-label="What this Shippo receipt is" style="font-size:var(--text-xs);width:100%;margin-top:4px;">${opts
    .map(([value, label]) => `<option value="${escapeHtml(value)}"${value === chosen ? ' selected' : ''}${value ? '' : ' disabled'}>${escapeHtml(label)}</option>`)
    .join('')}</select>`;
}

function renderEmailReceiptDrafts(receipts) {
  const wrap = $('email-receipt-results');
  const bulkCatBar = $('email-bulk-category-bar');
  if (typeof _updateReviewTabBadge === 'function') _updateReviewTabBadge(Array.isArray(receipts) ? receipts.length : 0);
  if (!wrap) return;
  if (!Array.isArray(receipts) || !receipts.length) {
    wrap.innerHTML = '<div class="empty-state" style="padding:14px;font-size:var(--text-sm);color:var(--text3);">No receipts waiting for review.</div>';
    if (bulkCatBar) bulkCatBar.style.display = 'none';
    return;
  }
  if (bulkCatBar) bulkCatBar.style.display = 'flex';
  const esc = escapeHtml;
  // The two option lists are identical on every row — build each once and set
  // the chosen value on the element afterwards, instead of re-serialising 28
  // <option>s per draft. Twelve drafts used to mean 336 option strings.
  const catOptionsHtml = EXPENSE_CATEGORIES.map(c => `<option>${esc(c)}</option>`).join('');
  const curOptionsHtml = PICKER_CURRENCIES.map(c => `<option>${esc(c)}</option>`).join('');

  // One index over the ledger for the whole render. Duplicate state used to be
  // recomputed by a full scan of every expense, twice per draft — once for the
  // header count and once for the row.
  const dupIndex = _buildDuplicateExpenseIndex();
  const subByRow = receipts.map(r => subscriptionMatchLine(_subscriptionMatch(r)));
  const shippoByRow = receipts.map((r, i) => {
    if (subByRow[i]) return null;
    if (r?.shippoMode === 'separate' && isShippoInvoiceReceipt(r, _emailContentCache[r.msgId || r.messageId])) {
      return { status: 'separate', expenses: [] };
    }
    return _shippoMatchForReview(r);
  });
  // A receipt kept with its subscription charge or Shippo label is not a duplicate to untick:
  // filing it adds nothing, so it isn't counted or flagged as one.
  const dupByRow = receipts.map((r, i) => !subByRow[i] && (!shippoByRow[i] || shippoByRow[i].status === 'separate') && _isLikelyDuplicateExpense(r, dupIndex));
  const dupCount = dupByRow.filter(Boolean).length;

  wrap.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;flex-wrap:wrap;gap:8px;">
      <div style="font-size:var(--text-sm);color:var(--content-secondary);">${receipts.length} draft${receipts.length > 1 ? 's' : ''} extracted${dupCount ? ` · <span style="color:var(--amber);font-weight:600;">${dupCount} possible duplicate${dupCount > 1 ? 's' : ''}</span>` : ''}. Edit any field, deselect rows you don't want.</div>
      <div style="display:flex;gap:6px;">
        <button class="btn sm" type="button" onclick="toggleAllEmailDrafts(true)">Select all</button>
        <button class="btn sm" type="button" onclick="toggleAllEmailDrafts(false)">Select none</button>
        ${dupCount ? `<button class="btn sm" type="button" onclick="deselectDuplicateEmailDrafts()">Deselect duplicates</button>` : ''}
      </div>
    </div>
    <div class="tbl-wrap erd-table-wrap">
      <table class="tbl erd-table">
        <thead><tr>
          <th></th><th>Date</th><th>Vendor / Description</th><th>Category</th><th>Ref</th>
          <th class="r" style="min-width:130px;">Amount</th><th></th>
        </tr></thead>
        <tbody>
        ${receipts.map((r, i) => {
    const dup = dupByRow[i];
    const shippo = shippoByRow[i];
    const lowConf = (r.confidence ?? 1) < 0.5;
    return `<tr data-erd-row="${i}" style="${dup ? 'background:rgba(220,170,40,.06);' : ''}">
            <td><input type="checkbox" data-erd-include="${i}" ${r.include !== false ? 'checked' : ''}></td>
            <td><input type="date" data-erd-field="date" data-erd-i="${i}" value="${esc(r.date)}" style="font-size:var(--text-sm);font-family:var(--font-mono);font-feature-settings:'tnum' 1;"></td>
            <td>
              <input type="text" data-erd-field="vendor" data-erd-i="${i}" value="${esc(r.vendor)}" placeholder="Vendor" style="font-size:var(--text-sm);width:100%;margin-bottom:2px;">
              <input type="text" data-erd-field="description" data-erd-i="${i}" value="${esc(r.description)}" placeholder="Description" style="font-size:var(--text-xs);width:100%;color:var(--content-secondary);">
              ${dup ? `<div style="font-size:var(--text-2xs);color:var(--amber);margin-top:2px;font-weight:600;">⚠ matches an existing expense</div>` : ''}
              ${subByRow[i] ? `<div style="font-size:var(--text-2xs);color:var(${subByRow[i].tone === 'warn' ? '--amber' : '--blue'});margin-top:2px;font-weight:600;">🔁 ${esc(subByRow[i].text)}</div>` : ''}
              ${_subscriptionPickHtml(r, i)}
              ${!subByRow[i] && shippo ? `<div style="font-size:var(--text-2xs);color:var(${shippo.status === 'matched' || shippo.status === 'already-attached' || shippo.status === 'separate' ? '--blue' : '--amber'});margin-top:2px;font-weight:600;">${shippo.status === 'matched' ? `📦 Matches Shippo label (${esc(shippo.expenses.map(e => e.label).join(', '))})` : shippo.status === 'already-attached' ? '📦 Already kept on Shippo label' : shippo.status === 'separate' ? '📦 Marked as a separate Shippo charge — will file on its own' : '⚠ Shippo label not matched — pick a label or mark separate'}</div>` : ''}
              ${!subByRow[i] ? _shippoPickHtml(r, i) : ''}
              ${r._attachError ? `<div style="font-size:var(--text-2xs);color:var(--red);margin-top:2px;font-weight:600;">⚠ ${esc(r._attachError)}</div>` : ''}
              ${r.amountUnknown ? `<div style="font-size:var(--text-2xs);color:var(--amber);margin-top:2px;font-weight:600;">⚠ no confident amount — check before importing</div>` : ''}
              ${lowConf ? `<div style="font-size:var(--text-2xs);color:var(--content-muted);margin-top:2px;">low confidence (${(r.confidence * 100 | 0)}%)</div>` : ''}
              ${r.msgId
        ? `<div style="font-size:var(--text-2xs);color:var(--content-muted);margin-top:2px;">${(r.selectedAtts && r.selectedAtts.length) ? `📎 ${r.selectedAtts.length} file${r.selectedAtts.length > 1 ? 's' : ''} + email` : `📄 email`} → ${esc(describeDestination({ date: r.date || today(), cat: EXPENSE_CATEGORIES.includes(r.category) ? r.category : 'Other' }))}</div>`
        : (!r._inboxId ? `<div style="font-size:var(--text-2xs);color:var(--content-muted);margin-top:2px;">📄 receipt copy → ${esc(describeDestination({ date: r.date || today(), cat: EXPENSE_CATEGORIES.includes(r.category) ? r.category : 'Other' }))}</div>` : '')}
              ${(r.sourceSnippet || r.emailSubject || r.emailFrom || r.emailDate || r.selectedAtts?.length || r.receiptUrls?.length || r.receipt)
        ? `<details class="email-receipt-source"><summary>View source details</summary>
                    ${r.emailSubject ? `<div><strong>Subject:</strong> ${esc(r.emailSubject)}</div>` : ''}
                    ${r.emailFrom ? `<div><strong>From:</strong> ${esc(r.emailFrom)}</div>` : ''}
                    ${r.emailDate ? `<div><strong>Email date:</strong> ${esc(r.emailDate)}</div>` : ''}
                    ${r.sourceSnippet ? `<div><strong>Receipt text:</strong> ${esc(r.sourceSnippet)}</div>` : ''}
                    ${(r.selectedAtts || []).map(att => `<div><strong>Attachment:</strong> ${esc(att.name || 'Receipt file')}</div>`).join('')}
                    ${(Array.isArray(r.receiptUrls) && r.receiptUrls.length ? r.receiptUrls : [r.receipt]).filter(url => /^https?:/i.test(String(url || ''))).map((url, fileIndex) => `<div><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">Open original receipt${fileIndex ? ` ${fileIndex + 1}` : ''}</a></div>`).join('')}
                  </details>` : ''}
            </td>
            <td><select data-erd-field="category" data-erd-i="${i}" style="font-size:var(--text-sm);">${catOptionsHtml}</select></td>
            <td><input type="text" data-erd-field="reference" data-erd-i="${i}" value="${esc(r.reference)}" placeholder="—" style="font-size:var(--text-sm);"></td>
            <td class="r">
              <div style="display:flex;gap:4px;align-items:center;justify-content:flex-end;">
                <select data-erd-field="currency" data-erd-i="${i}" style="font-size:var(--text-sm);font-family:var(--font-mono);">${curOptionsHtml}</select>
                <input type="number" step="0.01" data-erd-field="amount" data-erd-i="${i}" value="${r.amountUnknown ? '' : Number(r.amount).toFixed(2)}" placeholder="${r.amountUnknown ? 'amount?' : ''}" style="font-size:var(--text-sm);text-align:right;font-family:var(--font-mono);font-feature-settings:'tnum' 1;${r.amountUnknown ? 'border-color:var(--amber);' : ''}">
              </div>
            </td>
            <td>
              ${(r._fromSweep || r._inboxId) ? `<button class="btn sm" type="button" title="Discard this receipt" aria-label="Discard this receipt" onclick="dismissEmailReceiptDraft(${i})">Discard</button>` : ''}
            </td>
          </tr>`;
  }).join('')}
        </tbody>
      </table>
    </div>
    <div style="margin-top:10px;display:flex;gap:8px;align-items:center;justify-content:flex-end;">
      <span style="font-size:var(--text-xs);color:var(--content-muted);font-family:var(--font-mono);">FX rates auto-fetched at import</span>
      <button class="btn gold" type="button" onclick="importEmailReceiptDrafts()">File selected receipts</button>
    </div>
  `;

  // Selects carry the shared option markup, so their current value is applied
  // here rather than baked into the string.
  wrap.querySelectorAll('select[data-erd-field="category"], select[data-erd-field="currency"]').forEach(sel => {
    const i = Number(sel.getAttribute('data-erd-i'));
    const r = receipts[i];
    if (!r) return;
    sel.value = sel.getAttribute('data-erd-field') === 'category' ? r.category : r.currency;
    // An unrecognised value leaves selectedIndex at -1, which paints an empty
    // control; fall back to the first option, as the old markup did.
    if (sel.selectedIndex < 0) sel.selectedIndex = 0;
  });

  // One delegated listener for the whole table instead of two per field. A
  // twelve-draft table was wiring up ~84 listeners on every re-render. Guarded
  // because `wrap` itself survives the innerHTML replacement — an unguarded
  // addEventListener here would stack a fresh copy on every render.
  if (wrap.dataset.erdWired === '1') return;
  wrap.dataset.erdWired = '1';
  wrap.addEventListener('change', (ev) => {
    const el = ev.target;
    if (!el || !el.getAttribute) return;
    const includeAttr = el.getAttribute('data-erd-include');
    if (includeAttr !== null) {
      const i = Number(includeAttr);
      if (_emailReceiptDrafts[i]) _emailReceiptDrafts[i].include = !!el.checked;
      writePersistedEmailReceiptDrafts(_emailReceiptDrafts);
      return;
    }
    const f = el.getAttribute('data-erd-field');
    if (!f) return;
    const i = Number(el.getAttribute('data-erd-i'));
    if (!_emailReceiptDrafts[i]) return;
    let v = el.value;
    if (f === 'subscriptionPick') {
      // Stored as the same answers the Review inbox stores, then redrawn: the
      // row's note and choices depend on them.
      const d = _emailReceiptDrafts[i];
      delete d._attachError;
      d.notSubscription = v === 'separate';
      const [, subId, answer] = /^sub:(.+):(keep|receipt)$/.exec(v) || [];
      if (subId) { d.subscriptionId = subId; d.subscriptionAmount = answer; }
      else delete d.subscriptionAmount;
      writePersistedEmailReceiptDrafts(_emailReceiptDrafts);
      renderEmailReceiptDrafts(_emailReceiptDrafts);
      return;
    }
    if (f === 'shippoPick') {
      const d = _emailReceiptDrafts[i];
      delete d._attachError;
      if (v === 'separate') {
        d.shippoMode = 'separate';
        delete d.shippoTargetRefs;
      } else if (v && v.startsWith('ref:')) {
        d.shippoMode = 'attach';
        d.shippoTargetRefs = [v.slice(4)];
      } else if (v !== 'manual-multi') {
        delete d.shippoMode;
        delete d.shippoTargetRefs;
      }
      writePersistedEmailReceiptDrafts(_emailReceiptDrafts);
      renderEmailReceiptDrafts(_emailReceiptDrafts);
      return;
    }
    delete _emailReceiptDrafts[i]._attachError;
    if (f === 'amount') v = Number(v) || 0;
    if (f === 'currency') v = String(v).toUpperCase();
    if (f === 'date') v = normalizeReceiptDate(v) || v;
    _emailReceiptDrafts[i][f] = v;
    if (f === 'amount') {
      // A hand-typed figure resolves the flag the same way a confident Gemini
      // read would have — re-derived from the live value rather than just
      // cleared, so blanking the field back out puts the warning back too.
      _emailReceiptDrafts[i].amountUnknown = needsReceiptAmount(_emailReceiptDrafts[i]);
    }
    writePersistedEmailReceiptDrafts(_emailReceiptDrafts);
  });
}

function toggleAllEmailDrafts(on) {
  _emailReceiptDrafts.forEach(d => { d.include = !!on; });
  writePersistedEmailReceiptDrafts(_emailReceiptDrafts);
  document.querySelectorAll('[data-erd-include]').forEach(cb => { cb.checked = !!on; });
}

// The one bulk action a re-import overlap actually calls for: untick every
// row that already matches an existing expense, in one click instead of
// hunting each ⚠ row individually.
function deselectDuplicateEmailDrafts() {
  let n = 0;
  const dupIndex = _buildDuplicateExpenseIndex();
  _emailReceiptDrafts.forEach((d, i) => {
    if (!_subscriptionMatch(d) && !_shippoMatchForReview(d) && _isLikelyDuplicateExpense(d, dupIndex)) {
      d.include = false;
      n++;
      const cb = document.querySelector(`[data-erd-include="${i}"]`);
      if (cb) cb.checked = false;
    }
  });
  writePersistedEmailReceiptDrafts(_emailReceiptDrafts);
  if (n) showToast(`Deselected ${n} duplicate${n > 1 ? 's' : ''}`);
}

// Repurposes the (previously dead — every draft's category was already
// guaranteed valid, so its "fallback" branch was unreachable) category
// dropdown into a bulk-apply: fixing 10 miscategorised rows was previously
// 10 separate dropdown interactions.
function applyBulkCategoryToEmailDrafts() {
  const cat = $('email-receipt-default-cat')?.value;
  if (!cat) return;
  let n = 0;
  _emailReceiptDrafts.forEach((d, i) => {
    if (d.include === false) return;
    d.category = cat;
    n++;
    const sel = document.querySelector(`[data-erd-field="category"][data-erd-i="${i}"]`);
    if (sel) sel.value = cat;
  });
  writePersistedEmailReceiptDrafts(_emailReceiptDrafts);
  if (n) showToast(`Set category on ${n} selected draft${n > 1 ? 's' : ''}`);
  else showToast('No drafts selected', 'warn');
}

// Save every receipt file for one draft into the local folder and return their
// local:// paths. For a Gmail Search receipt that's the email body AND each
// selected attachment, ordered PDF → email body → image (so the primary link
// is the most receipt-like file). Saved once per source email via the shared
// gmailSavedByMsg cache. Falls back to the add-on copy, a cloud URL, or a
// manually-attached file when there are no Gmail files.
// The slot in the attached-files list that a pasted/uploaded draft belongs to:
// its row number in the AI's answer. Gmail, sweep and add-on drafts have their
// own sources, so they have no slot.
function _pastedDraftFileIndex(item) {
  if (!item || item.msgId || item._inboxId || item._fromSweep) return null;
  return Number.isInteger(item.rowIndex) ? item.rowIndex : null;
}

async function _saveDraftReceiptFiles(item, ctx) {
  // Filed once and taken back: its files are kept already.
  if (item.savedFiles?.length) return item.savedFiles.slice();
  const { gmailSavedByMsg, savedReceiptPaths, draftIdx, meta = null, pastedText = '' } = ctx;
  const canSaveLocal = typeof saveReceiptToLocalFile === 'function';
  const canSaveCloud = typeof window !== 'undefined' && typeof window._fbUploadReceipt === 'function' && typeof uploadReceiptToCloud === 'function';
  const metaFor = idx => (meta ? { ...meta, index: idx } : null);

  const saveFileWithFallback = async (localFile, cloudFile, idx) => {
    let savedRef = canSaveLocal ? await saveReceiptToLocalFile(localFile, 'email-imports', metaFor(idx)) : null;
    if (!savedRef && cloudFile && canSaveCloud) {
      try {
        savedRef = await uploadReceiptToCloud(cloudFile, 'email-imports');
      } catch (cloudErr) {
        console.warn('Cloud fallback for email receipt file failed', cloudErr);
      }
    }
    return savedRef || '';
  };

  const buildBodyFiles = (email) => {
    const localFile = _emailBodyToReceiptFile(email, item);
    if (!localFile) return null;
    // storage.rules permits text/plain|image/*|application/pdf under
    // receipts/email-imports/ (not text/html), so the cloud fallback
    // archives a plain-text copy.
    const plainName = localFile.name.replace(/\.html?$/i, '') + '.txt';
    const plainBody = [
      email.from ? `From: ${email.from}` : '',
      email.subject ? `Subject: ${email.subject}` : '',
      email.date ? `Date: ${email.date}` : '',
      item.reference ? `Reference: ${item.reference}` : '',
      '',
      email.body || '',
    ].filter((line, idx) => idx < 4 ? Boolean(line) : true).join('\n');
    return { localFile, cloudFile: new File([plainBody], plainName, { type: 'text/plain' }) };
  };

  let addonFiles = [];
  if (item._inboxId) addonFiles = await localizeInboxReceiptFiles(item, meta);
  // Every file the add-on staged stays on the expense, already localized when a
  // folder is connected; when an hourly-sweep draft has no staged URLs, fall
  // through to hydrate directly from Gmail via item.msgId.
  if (addonFiles.length) return addonFiles.slice();

  let emailFiles = [];
  if (item.msgId && (canSaveLocal || canSaveCloud)) {
    if (gmailSavedByMsg[item.msgId] !== undefined) {
      emailFiles = gmailSavedByMsg[item.msgId];
    } else {
      let email = _emailContentCache[item.msgId];
      if (!email && hasBackend('gmail', typeof sheetsUrl === 'string' ? sheetsUrl : '') && typeof _fetchEmailContent === 'function' && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        try {
          const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined;
          email = await _fetchEmailContent(item.msgId, signal);
        } catch (_) { /* best-effort hydration; fall back to draft metadata below */ }
      }
      if (!email && (item.emailSubject || item.emailFrom || item.emailDate || item.sourceSnippet || item.description || item.vendor)) {
        email = {
          subject: item.emailSubject || item.description || item.vendor || 'Email receipt',
          from: item.emailFrom || '',
          date: item.emailDate || item.date || '',
          body: item.sourceSnippet || '',
        };
      }
      let atts = Array.isArray(item.selectedAtts) && item.selectedAtts.length
        ? item.selectedAtts
        : ((email && Array.isArray(email.fileParts)) ? email.fileParts : []);
      if (atts.some(a => a && !a.base64 && a.attachmentId) && typeof _hydrateSelectedAttachmentBytes === 'function') {
        try { await _hydrateSelectedAttachmentBytes(item.msgId, atts); } catch (_) { /* keep whatever bytes exist */ }
      }
      const isPdf = a => /pdf/i.test(a.mime || '') || /\.pdf$/i.test(a.name || '');
      // PDF/image attachments first as primary proof, followed by the formatted email record.
      const ordered = [...atts.filter(isPdf), ...atts.filter(a => !isPdf(a)), '__BODY__'];
      const paths = [];
      for (const entry of ordered) {
        try {
          if (entry === '__BODY__') {
            if (email && (email.body || email.subject)) {
              const pair = buildBodyFiles(email);
              if (!pair) continue;
              const savedRef = await saveFileWithFallback(pair.localFile, pair.cloudFile, paths.length);
              if (savedRef) paths.push(savedRef);
            }
          } else if (entry?.base64) {
            const byteChars = atob(entry.base64.replace(/\s/g, ''));
            const byteArray = new Uint8Array(byteChars.length);
            for (let i = 0; i < byteChars.length; i++) byteArray[i] = byteChars.charCodeAt(i);
            const bareMime = String(entry.mime || '').split(';')[0].trim();
            const localFile = new File([byteArray], entry.name, { type: bareMime || entry.mime });
            const cloudFile = /^(text\/plain|image\/|application\/pdf)$/i.test(bareMime) ? localFile : null;
            const savedRef = await saveFileWithFallback(localFile, cloudFile, paths.length);
            if (savedRef) paths.push(savedRef);
          }
        } catch (err) {
          console.error('Failed to save receipt file', err);
        }
      }
      emailFiles = paths;
      gmailSavedByMsg[item.msgId] = paths;
    }
  }

  if (emailFiles.length) return emailFiles.slice();
  // A pasted/uploaded draft is paired with its own file by the row's stable
  // index (rowIndex), not by its position among the rows still ticked — so
  // unticking a row or a failed save can't hand a draft its neighbour's file.
  // A draft whose own file failed to save gets no receipt (it is flagged so the
  // owner can attach it) — never a neighbour's. Only a draft numbered past the
  // end of the list (one PDF holding several receipts) shares the first file.
  const own = _pastedDraftFileIndex(item);
  let paired;
  if (own == null) paired = savedReceiptPaths[draftIdx] || savedReceiptPaths.find(Boolean);
  else if (own < savedReceiptPaths.length) paired = savedReceiptPaths[own];
  else paired = savedReceiptPaths.find(Boolean);
  const fallback = item.receipt || paired || '';
  if (fallback) return [fallback];

  // Text-only Paste & Upload receipt (or metadata-only inbox item without URLs/msgId):
  // save a formatted HTML record (or plain text in cloud) so the expense still owns a file,
  // while never masking a pasted row whose own attached file failed to save.
  const hasMetadataBody = Boolean(pastedText || item.emailSubject || item.emailFrom || item.sourceSnippet || item.description || item.vendor);
  const canSynthesizeBody = !item.msgId && (own != null ? (!savedReceiptPaths.length || !!pastedText) : (!!item._inboxId || !savedReceiptPaths.length));
  if (canSynthesizeBody && (canSaveLocal || canSaveCloud) && hasMetadataBody) {
    const pair = buildBodyFiles({
      subject: item.emailSubject || item.description || item.vendor || 'Receipt',
      from: item.emailFrom || '',
      date: item.emailDate || item.date || '',
      body: pastedText || item.sourceSnippet || item.description || '',
    });
    if (pair) {
      const savedRef = await saveFileWithFallback(pair.localFile, pair.cloudFile, 0);
      if (savedRef) return [savedRef];
    }
  }
  return [];
}

let _importingEmailDrafts = false;

async function importDirectGmailEmails() {
  const msgIds = Array.from(_directGmailSelectedIds);
  const selectedEmails = new Map(_directGmailEmailsFetched.map(email => [email.id, email]));
  const importedMsgIds = new Set((TAX_CENTER.businessExpenses || []).map(expense => expense.emailMsgId).filter(Boolean));
  const todo = msgIds.filter(msgId => !importedMsgIds.has(msgId));
  if (!todo.length) {
    showToast(msgIds.length ? 'Those emails are already imported' : 'Select at least one email to archive', 'warn');
    return;
  }

  await ensureReceiptFolderPermission().catch(() => false);
  const btn = $('email-receipt-scan-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Archiving originals…'; }
  if (!TAX_CENTER.businessExpenses) TAX_CENTER.businessExpenses = [];

  const baseCurrency = TAX_CENTER.settings?.baseCurrency || 'CAD';
  const fallbackCategory = $('email-receipt-default-cat')?.value || 'Other';
  const gmailSavedByMsg = {};
  const failed = [];
  const shippoHeldMsgs = [];
  let shippoHeld = 0;
  let imported = 0;

  try {
    for (const msgId of todo) {
      try {
        const email = await _fetchEmailContent(msgId);
        const listed = selectedEmails.get(msgId) || email;
        const vendor = _directGmailVendor(listed);
        const date = normalizeReceiptDate(email.date || listed.date) || today();
        const item = {
          msgId,
          vendor,
          description: email.subject || listed.subject || `Email receipt from ${vendor}`,
          emailFrom: email.from || listed.from || '',
          emailSubject: email.subject || listed.subject || '',
          emailDate: email.date || listed.date || '',
          date,
          reference: `email-import:${msgId}`,
          selectedAtts: Array.isArray(email.fileParts) ? email.fileParts : []
        };
        if (typeof isShippoInvoiceReceipt === 'function' && isShippoInvoiceReceipt(item, email)) {
          const match = matchShippoReceiptDraftToExpenses(TAX_CENTER.businessExpenses || [], item, email);
          if (match.kind === 'already-attached') continue;
          if (match.kind === 'hold') {
            shippoHeld++;
            shippoHeldMsgs.push(msgId);
            continue;
          }
          const shippoReceiptFiles = await _saveDraftReceiptFiles(item, {
            gmailSavedByMsg,
            savedReceiptPaths: [],
            draftIdx: imported,
            meta: { date, vendor: 'Shippo', desc: item.description, cat: 'Shipping & Postage', amount: 0, currency: baseCurrency },
          });
          if (!shippoReceiptFiles.length) {
            failed.push(msgId);
            continue;
          }
          await _attachShippoEmailToMatchedExpenses(match.expenses, shippoReceiptFiles, match);
          imported++;
          continue;
        }
        const receiptFiles = await _saveDraftReceiptFiles(item, {
          gmailSavedByMsg,
          savedReceiptPaths: [],
          draftIdx: imported,
          meta: { date, vendor, desc: item.description, cat: fallbackCategory, amount: 0, currency: baseCurrency },
        });
        if (!receiptFiles.length) {
          failed.push(msgId);
          continue;
        }
        const receipt = receiptFiles[0] || '';
        const newExpense = {
          id: Date.now() + Math.floor(Math.random() * 100000),
          desc: item.description,
          vendor,
          cat: fallbackCategory,
          currency: baseCurrency,
          amount: 0,
          amountUnknown: true,
          origCurrency: baseCurrency,
          origAmount: 0,
          fxRate: 1,
          baseAmount: 0,
          date,
          ref: item.reference,
          receipt,
          receiptFiles,
          emailMsgId: msgId,
          sourceSnippet: String(email.body || listed.snippet || '').replace(/\s+/g, ' ').slice(0, 240),
          importedFromEmail: true,
          importedWithoutAi: true,
          importedAt: new Date().toISOString()
        };
        if (receiptFiles.some(isOurCloudReceipt)) newExpense.receiptCloudAt = new Date().toISOString();
        TAX_CENTER.businessExpenses.unshift(newExpense);
        imported++;
      } catch (error) {
        console.error('[importDirectGmailEmails]', error);
        failed.push(msgId);
      }
    }

    let saved = true;
    if (imported) {
      saved = (await saveTaxCenter()) !== false;
      if (saved) {
        renderTaxCenter();
        todo.filter(msgId => !failed.includes(msgId) && !shippoHeldMsgs.includes(msgId)).forEach(msgId => _directGmailSelectedIds.delete(msgId));
      }
    }
    if (imported || failed.length || shippoHeld) renderDirectGmailEmailsList();
    if (imported && !saved) {
      showToast('Could not save archived emails — please try again', 'err');
    } else {
      const shippoNote = shippoHeld
        ? ` ${shippoHeld} Shippo receipt${shippoHeld === 1 ? ' did' : 's did'} not match an existing label — sync Shippo labels or extract and file as a separate charge.`
        : '';
      showToast(
        imported
          ? `Archived ${imported} email${imported === 1 ? '' : 's'} — add the amount when you review the expense.${failed.length ? ` ${failed.length} could not save a receipt file.` : ''}${shippoNote}`
          : (shippoHeld && !failed.length
            ? `No matching Shippo shipping label found for ${shippoHeld} receipt${shippoHeld === 1 ? '' : 's'} — sync Shippo labels or extract and file as a separate charge.`
            : `Could not save the receipt files locally or to cloud storage${shippoNote}`),
        imported ? (failed.length || shippoHeld ? 'warn' : 'ok') : (shippoHeld && !failed.length ? 'warn' : 'err')
      );
    }
  } finally {
    if (btn) _updateEmailExtractButtonLabel();
  }
}

async function importEmailReceiptDrafts() {
  if (_importingEmailDrafts) return;
  const drafts = (_emailReceiptDrafts || []).filter(r => r.include !== false);
  if (!drafts.length) { showToast('No drafts selected', 'warn'); return; }

  _importingEmailDrafts = true;
  const btn = document.querySelector('#email-receipt-results .btn.gold');
  if (btn) { btn.disabled = true; btn.textContent = 'Importing…'; }

  try {
    await ensureReceiptFolderPermission().catch(() => false);
    const filedBefore = new Set((TAX_CENTER.businessExpenses || []).map(e => String(e?.id)));
    const counts = await _fileReceiptDrafts(drafts, {
      fallbackCat: $('email-receipt-default-cat')?.value || 'Other',
      attachedFiles: Array.from($('email-receipt-files')?.files || []),
      pastedText: ($('email-receipt-source')?.value || '').trim(),
    });
    const { imported, importedNeedsAmount, relinked, skippedDup, attachedLost, saved, attached, shippoAttached = 0, countedEarly, held, attachFailed = 0 } = counts;
    const subAttached = Math.max(0, attached - shippoAttached);

    const msgParts = [];
    if (imported) msgParts.push(`✓ Imported ${imported} expense${imported > 1 ? 's' : ''}`);
    if (importedNeedsAmount) msgParts.push(`${importedNeedsAmount} need${importedNeedsAmount > 1 ? '' : 's'} an amount`);
    if (relinked) msgParts.push(`📎 ${relinked} receipt${relinked > 1 ? 's' : ''} linked to existing`);
    if (subAttached) msgParts.push(`🔁 ${subAttached} kept as proof for subscription charges already counted`);
    if (shippoAttached) msgParts.push(`📦 ${shippoAttached} kept as proof on Shippo shipping label${shippoAttached > 1 ? 's' : ''}`);
    if (countedEarly) msgParts.push(`🔁 ${countedEarly} subscription charge${countedEarly > 1 ? 's' : ''} counted now`);
    if (skippedDup) msgParts.push(`${skippedDup} duplicate${skippedDup > 1 ? 's' : ''} skipped`);
    if (attachFailed) msgParts.push(`⚠ ${attachFailed} held — receipt file could not be saved locally or to cloud`);
    else if (held) {
      const heldReason = held === 1 ? (_emailReceiptDrafts || []).find(d => d && d._attachError)?._attachError : '';
      msgParts.push(heldReason || `${held} left waiting — choose what ${held > 1 ? 'each one is' : 'it is'} in the list`);
    }
    if (attachedLost) msgParts.push(`⚠ ${attachedLost} attached file${attachedLost > 1 ? 's' : ''} could not be saved — attach from the ledger row`);
    if (saved === false) msgParts.push('⚠ could not save — nothing was cleared, try again');
    const filedAny = imported || relinked || attached || countedEarly;
    showToast(msgParts.join(' · ') || 'Nothing imported', filedAny && !attachedLost && !held && !attachFailed && saved !== false ? 'ok' : 'warn');

    if (saved === false) {
      if (btn) { btn.disabled = false; btn.textContent = 'File selected receipts'; }
      return;
    }

    renderEmailReceiptDrafts(_emailReceiptDrafts);
    if ((filedAny || skippedDup) && !held && _emailReceiptDrafts.length === 0) {
      const fileInput = $('email-receipt-files');
      if (fileInput) { fileInput.value = ''; _renderEmailReceiptFiles(); }
      const sourceInput = $('email-receipt-source');
      if (sourceInput && sourceInput.value) { sourceInput.value = ''; _renderEmailPasteMeta(); }
      const wrap = $('email-receipt-results');
      if (wrap) {
        const summary = msgParts.join(' · ') || 'Receipts filed.';
        wrap.innerHTML = `<div class="empty-state" style="padding:18px 16px;">
          <div style="font-weight:700;font-size:var(--text-base);color:var(--content-primary);margin-bottom:4px;">${filedAny ? '✓ Filed to your expenses' : 'Already in your expenses'}</div>
          <div style="font-size:var(--text-sm);color:var(--content-secondary);margin-bottom:12px;">${escapeHtml(summary)}</div>
          <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
            <button type="button" class="btn gold sm" data-erd-done="ledger">${filedAny ? 'Open in your ledger' : 'View in Tax Centre Ledger'}</button>
            <button type="button" class="btn sm" data-erd-done="gmail">Check Gmail Finder</button>
          </div>
        </div>`;
        // Lands on the receipt just filed (the newest, when several were),
        // not the top of the ledger.
        const filedNow = (TAX_CENTER.businessExpenses || []).filter(e => e && !filedBefore.has(String(e.id)));
        wrap.querySelector('[data-erd-done="ledger"]')?.addEventListener('click', async () => {
          if (filedNow.length && await window.openMoneyRecord?.({ to: 'ledger', src: 'businessExpense', id: String(filedNow[0].id) })) return;
          switchTab('taxcenter');
          switchTaxCenterSubTab('ledger');
        });
        wrap.querySelector('[data-erd-done="gmail"]')?.addEventListener('click', () => {
          switchEmailImportTab('gmail');
        });
      }
    }
  } catch (err) {
    console.error('[importEmailReceiptDrafts]', err);
    showToast('Could not import receipts — ' + (err?.message || 'please try again'), 'err');
    const currentBtn = document.querySelector('#email-receipt-results .btn.gold');
    if (currentBtn) { currentBtn.disabled = false; currentBtn.textContent = 'File selected receipts'; }
  } finally {
    _importingEmailDrafts = false;
  }
}

/**
 * File these drafted receipts as expenses, and report what happened.
 *
 * The whole of what Import used to do, minus the screen: shared by the Import
 * button (which passes whatever files are attached in the modal) and the
 * inbox alert's one-tap File button (which passes none, because nothing in the
 * modal belongs to those receipts).
 */
async function _fileReceiptDrafts(drafts, { fallbackCat = 'Other', attachedFiles = [], pastedText = '' } = {}) {
  if (!TAX_CENTER.businessExpenses) TAX_CENTER.businessExpenses = [];
  const baseCur = TAX_CENTER.settings?.baseCurrency || 'CAD';

  // Save attached files best-effort (folder, else cloud). One slot per attached
  // file, left blank when a save fails, so a slot number always means the same
  // file and a failure doesn't shift every later draft onto its neighbour's.
  const savedReceiptPaths = attachedFiles.map(() => '');
  for (let i = 0; i < attachedFiles.length; i++) {
    try {
      const ownerDraft = drafts.find(d => _pastedDraftFileIndex(d) === i) || drafts[i] || drafts[0];
      const fileMeta = ownerDraft ? {
        date: ownerDraft.date || today(),
        vendor: ownerDraft.vendor || '',
        desc: ownerDraft.description || ownerDraft.vendor || 'Email receipt',
        cat: EXPENSE_CATEGORIES.includes(ownerDraft.category) ? ownerDraft.category : fallbackCat,
        amount: Number(ownerDraft.amount || 0),
        currency: (ownerDraft.currency || baseCur).toUpperCase(),
        index: i,
      } : null;
      const saved = await saveReceiptBestEffort(attachedFiles[i], 'email-imports', fileMeta);
      savedReceiptPaths[i] = saved.ref || '';
    } catch (_) { /* leave this slot blank */ }
  }
  const attachedLost = attachedFiles.length - savedReceiptPaths.filter(Boolean).length;

  // Look up each foreign draft's rate for ITS OWN date up front (in parallel,
  // once per distinct currency+date) — an emailed invoice is usually weeks old,
  // and the CAD value belongs to the day it was spent, as on the manual form.
  const baseCurUp = (TAX_CENTER.settings?.baseCurrency || 'CAD').toUpperCase();
  const datedRates = new Map();
  const rateKeyOf = (cur, date) => `${cur}|${date}`;
  const ratePairs = new Map();
  drafts.forEach(d => {
    const cur = (d.currency || baseCurUp).toUpperCase();
    if (cur === baseCurUp) return;
    const date = d.date || today();
    ratePairs.set(rateKeyOf(cur, date), [cur, date]);
  });
  if (ratePairs.size) {
    await Promise.all([...ratePairs].map(async ([key, [cur, date]]) => {
      datedRates.set(key, await resolveExpenseRate(cur, date, baseCurUp).catch(() => 0));
    }));
  }

  // Bring the books up to date first — another device may have posted (or
  // counted early) a subscription charge since this one last looked, and the
  // auto-poster run on a stale copy would post it again — then post anything
  // due, so a receipt for it is kept with that charge below.
  await refreshRecurringCharges();
  if (!TAX_CENTER.businessExpenses) TAX_CENTER.businessExpenses = [];
  const expensesBefore = JSON.parse(JSON.stringify(TAX_CENTER.businessExpenses || []));
  const recurringBefore = Array.isArray(TAX_CENTER.recurring) ? JSON.parse(JSON.stringify(TAX_CENTER.recurring)) : undefined;

  let imported = 0, skippedDup = 0, relinked = 0, importedNeedsAmount = 0;
  let attached = 0, shippoAttached = 0, countedEarly = 0, attachFailed = 0;
  // Receipts that fit two subscriptions equally well wait for the owner to
  // say which — filing either way could count a cost twice or not at all.
  const held = [];
  let draftIdx = 0;
  const gmailSavedByMsg = {}; // msgId → [saved local:// paths] for that email
  // ⚡ Bolt Optimization: build the ledger index once instead of letting
  // _findDuplicateExpense fall back to an O(businessExpenses) linear scan on
  // every draft. Kept in sync as drafts are imported below (new expenses are
  // unshifted mid-loop) so a duplicate pair within the same import batch is
  // still caught, matching the old per-item full-rescan behavior exactly.
  const dupIndex = _buildDuplicateExpenseIndex();
  for (const item of drafts) {
    const currency = (item.currency || baseCur).toUpperCase();
    const amount = Number(item.amount || 0);
    // A checked row with no amount is a deliberate choice — the publisher
    // owns filing it and pricing it later, the same way a Canada Post label
    // filed with a blank amount gets flagged rather than skipped. Silently
    // no-op'ing here would be the exact "vanished with no trace" failure this
    // whole change exists to remove, just relocated from extraction to import.
    if (!amount && !item.amountUnknown) continue;

    const category = EXPENSE_CATEGORIES.includes(item.category) ? item.category : fallbackCat;
    const meta = {
      date: item.date || today(),
      vendor: item.vendor || '',
      desc: item.description || item.vendor || 'Email receipt',
      cat: category,
      amount,
      currency,
    };

    let cachedEmail = (item.msgId && typeof _emailContentCache !== 'undefined') ? _emailContentCache[item.msgId] : null;
    if (typeof isShippoInvoiceReceipt === 'function' && isShippoInvoiceReceipt(item, cachedEmail) && item.shippoMode !== 'separate') {
      if (!cachedEmail && item.msgId && hasBackend('gmail', typeof sheetsUrl === 'string' ? sheetsUrl : '') && typeof _fetchEmailContent === 'function' && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        try {
          const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined;
          cachedEmail = await _fetchEmailContent(item.msgId, signal);
          if (cachedEmail?.date && !item.emailDate) item.emailDate = cachedEmail.date;
        } catch (_) { /* best-effort hydration for Shippo matching */ }
      }
      const fxForMatch = currency === baseCur
        ? 1
        : (datedRates.get(rateKeyOf(currency, item.date || today())) || 0);
      const match = matchShippoReceiptDraftToExpenses(TAX_CENTER.businessExpenses || [], item, cachedEmail, { fxRate: fxForMatch });
      if (match.kind === 'already-attached') {
        skippedDup++;
        draftIdx++;
        continue;
      }
      if (match.kind === 'hold') {
        item._attachError = match.reason === 'ambiguous'
          ? 'This Shippo receipt could match more than one shipping label from around that day. Pick the label(s) below or choose “A separate Shippo charge”.'
          : match.reason === 'amount-mismatch'
            ? 'This Shippo receipt amount does not match the shipping label(s) from around that day. Pick the label(s) below or choose “A separate Shippo charge”.'
            : 'No matching Shippo shipping label was found in your books yet. Sync Shippo labels, pick a label, or choose “A separate Shippo charge”.';
        held.push(item);
        continue;
      }
      const receiptFiles = await _saveDraftReceiptFiles(item, {
        gmailSavedByMsg,
        savedReceiptPaths,
        draftIdx,
        meta: { ...meta, vendor: 'Shippo', cat: 'Shipping & Postage' },
        pastedText,
      });
      draftIdx++;
      if (!receiptFiles.length) {
        item._attachError = 'Could not save the receipt file locally or to cloud storage. Unlock your folder or reconnect and try again.';
        held.push(item);
        attachFailed++;
        continue;
      }
      delete item._attachError;
      await _attachShippoEmailToMatchedExpenses(match.expenses, receiptFiles, match);
      attached++;
      shippoAttached++;
      continue;
    }

    // A receipt for a charge a subscription already counts is that charge's
    // proof, not an expense of its own. A paused subscription's receipt is
    // filed as usual: nothing in the books counts it.
    const subMatch = _subscriptionMatch({ ...item, currency });
    if (subMatch && !subMatch.match.paused) {
      if (subMatch.match.covered) { skippedDup++; draftIdx++; continue; }
      // Which subscription, and what the receipt is, are the owner's to say.
      const choice = subMatch.ambiguous ? '' : _subscriptionAnswer(item, subMatch.match, amount);
      if (!choice) { held.push(item); continue; }
      const receiptFiles = await _saveDraftReceiptFiles(item, { gmailSavedByMsg, savedReceiptPaths, draftIdx, meta, pastedText });
      draftIdx++;
      if (!receiptFiles.length) {
        item._attachError = 'Could not save the receipt file locally or to cloud storage. Unlock your folder or reconnect and try again.';
        held.push(item);
        attachFailed++;
        continue;
      }
      delete item._attachError;
      const kept = _keepReceiptWithSubscription(item, subMatch.match, { currency, amount, receiptFiles, choice });
      if (kept === 'attached') { attached++; continue; }
      if (kept === 'counted') { countedEarly++; continue; }
      // The charge changed while the files were saving (a sync landed). Leave
      // the receipt waiting rather than guess: the next look matches it afresh.
      held.push(item);
      continue;
    }

    // If this draft matches an existing expense that already has a receipt,
    // there's nothing to do. If it matches one that has NO receipt yet, fall
    // through and attach the files we're about to save instead of skipping —
    // this is how a previously-imported expense gets its "View Local" link.
    const dup = _findDuplicateExpense({ ...item, currency }, dupIndex);
    if (dup && _expenseHasReceipt(dup)) {
      skippedDup++;
      draftIdx++;
      continue;
    }

    const receiptFiles = await _saveDraftReceiptFiles(item, { gmailSavedByMsg, savedReceiptPaths, draftIdx, meta, pastedText });
    const receiptPath = receiptFiles[0] || '';
    draftIdx++;

    if (!receiptFiles.length) {
      item._attachError = 'Could not save the receipt file locally or to cloud storage. Unlock your folder or reconnect and try again.';
      held.push(item);
      attachFailed++;
      continue;
    }
    delete item._attachError;

    if (dup) {
      // Existing receiptless expense — attach what we just saved.
      dup.receipt = receiptPath;
      dup.receiptFiles = receiptFiles;
      if (receiptFiles.some(isOurCloudReceipt)) dup.receiptCloudAt = new Date().toISOString();
      if (item.msgId && !dup.emailMsgId) dup.emailMsgId = item.msgId;
      relinked++;
      continue;
    }

    // Rates were warmed for the whole import above. None at all leaves the
    // converted value empty and flagged for the Tax Centre to fill in once
    // online, rather than booking a foreign amount 1:1.
    const fxRate = currency === baseCur ? 1 : (datedRates.get(rateKeyOf(currency, item.date || today())) || 0);

    const newExpense = {
      id: Date.now() + Math.floor(Math.random() * 100000),
      desc: item.description || item.vendor || 'Email receipt',
      vendor: item.vendor || '',
      cat: category,
      currency,
      amount,
      amountUnknown: !!item.amountUnknown,
      origCurrency: currency,
      origAmount: amount,
      fxRate: fxRate || null,
      baseAmount: fxRate ? roundCents(amount * fxRate) : null,
      ...(fxRate ? {} : { fxMissing: true }),
      date: item.date || today(),
      // The stable receipt-email:<id> ref computed at extraction time, not
      // Gemini's free-text reference guess — see receipt-drafts.js.
      ref: item.ref || item.reference || 'email-import',
      receipt: receiptPath,
      receiptFiles,
      emailMsgId: item.msgId || '',
      sourceSnippet: item.sourceSnippet || '',
      importedFromEmail: true,
      importedAt: new Date().toISOString(),
      // The owner said it is separate from the subscription it resembles, so
      // it is never raised as that charge counted twice.
      ...(item.notSubscription ? { notSubscriptionDouble: true } : {}),
      ...(item.shippoMode === 'separate' ? { notShippoLabelMatch: true } : {}),
    };
    // A receipt that could only be kept in the cloud is stamped so the Tax
    // Centre counts it as waiting to come down into the folder.
    if (receiptFiles.some(isOurCloudReceipt)) newExpense.receiptCloudAt = new Date().toISOString();
    TAX_CENTER.businessExpenses.unshift(newExpense);
    // Keep the index in step so a later draft in this same batch that matches
    // this brand-new expense is still recognized as a duplicate.
    if (!newExpense.amountUnknown) {
      const key = _duplicateExpenseKey(newExpense.date, newExpense.amount, newExpense.currency);
      if (!dupIndex.has(key)) dupIndex.set(key, newExpense);
    }
    imported++;
    if (item.amountUnknown) importedNeedsAmount++;
  }

  const saved = (await saveTaxCenter()) !== false;
  if (!saved) {
    TAX_CENTER.businessExpenses = expensesBefore;
    if (recurringBefore !== undefined) TAX_CENTER.recurring = recurringBefore;
  }
  // A held receipt is still waiting, so everything below leaves it alone.
  const done = drafts.filter(d => !held.includes(d));

  // Drafts that came from the Gmail add-on carry an _inboxId — remove those
  // Firestore docs now that they've been reviewed so the queue stays clean.
  // Only once the expenses are saved: until then the staged cloud files and the
  // inbox item are the only copy, and a failed save must leave them to retry.
  if (saved) {
    for (const d of done) {
      for (const url of (d._cloudToDelete || [])) {
        try { await window._fbDeleteReceipt(url); } catch (_) { /* a stray staging file is harmless */ }
      }
      delete d._cloudToDelete;
    }
  }
  const inboxIds = saved ? done.map(d => d._inboxId).filter(Boolean) : [];
  if (inboxIds.length && typeof window._fbDeleteInboxItem === 'function') {
    await Promise.all(inboxIds.map(id => window._fbDeleteInboxItem(id)));
    // ⚡ Bolt Optimization: Replace O(N) Array.includes with O(1) Set.has inside filter loop
    const inboxIdsSet = new Set(inboxIds);
    _emailInboxItems = _emailInboxItems.filter(i => !inboxIdsSet.has(i._inboxId));
  }

  // Every processed row — imported, relinked, or skipped as a settled
  // duplicate — is done with, whichever source found it. Left in place, a
  // just-imported sweep-found row would sit in _emailReceiptDrafts as a stale
  // duplicate of the real ledger entry the next time the modal opens, since
  // reopening now preserves auto-sourced rows instead of clearing everything.
  // (After a failed save the rows stay, so nothing is lost and Import can be retried.)
  const processed = new Set(saved ? done : []);
  _emailReceiptDrafts = _emailReceiptDrafts.filter(d => !processed.has(d));
  if (saved) _clearResolvedSweepPending(done);
  writePersistedEmailReceiptDrafts(_emailReceiptDrafts);
  updateEmailInboxBadge();

  if (typeof renderTaxCenter === 'function') renderTaxCenter();
  return { imported, importedNeedsAmount, relinked, skippedDup, attachedLost, saved, attached, shippoAttached, countedEarly, held: held.length, attachFailed };
}

/**
 * Fetch and physically attach receipt files (PDF/image + formatted HTML email,
 * or cloud fallback) for Gmail-imported expenses already in the ledger that
 * have no receipt file yet.
 */
async function backfillMissingGmailReceipts() {
  if (!window.IS_PUBLISHER || isAuthor()) { showToast('Publisher access required', 'warn'); return { attached: 0, failed: 0 }; }
  await ensureReceiptFolderPermission().catch(() => false);
  const missing = backfillableGmailExpenses(TAX_CENTER.businessExpenses || []);
  if (!missing.length) {
    showToast('✓ All Gmail expenses already have receipt files attached', 'ok');
    return { attached: 0, failed: 0 };
  }
  const gmailSavedByMsg = {};
  let attached = 0;
  let failed = 0;
  for (const exp of missing) {
    const msgId = gmailMessageIdOf(exp);
    const item = {
      msgId,
      vendor: exp.vendor || '',
      description: exp.desc || exp.vendor || 'Email receipt',
      date: exp.date || today(),
      reference: exp.ref || '',
      sourceSnippet: exp.sourceSnippet || '',
      emailSubject: exp.desc || '',
      selectedAtts: [],
    };
    const meta = {
      date: exp.date || today(),
      vendor: exp.vendor || '',
      desc: exp.desc || exp.vendor || 'Email receipt',
      cat: exp.cat || 'Other',
      amount: exp.origAmount ?? exp.amount ?? 0,
      currency: exp.origCurrency || exp.currency || (TAX_CENTER.settings?.baseCurrency || 'CAD'),
    };
    try {
      const files = await _saveDraftReceiptFiles(item, { gmailSavedByMsg, savedReceiptPaths: [], draftIdx: 0, meta });
      if (files.length) {
        writeReceiptRefs(exp, files);
        if (files.some(isOurCloudReceipt)) exp.receiptCloudAt = new Date().toISOString();
        else delete exp.receiptCloudAt;
        if (msgId && !exp.emailMsgId) exp.emailMsgId = msgId;
        attached++;
      } else {
        failed++;
      }
    } catch (_) {
      failed++;
    }
  }
  if (attached > 0) {
    const saved = (await saveTaxCenter()) !== false;
    if (!saved) {
      showToast('Attached files locally, but could not save Tax Centre — try again', 'err');
      return { attached: 0, failed: missing.length };
    }
    if (typeof renderTaxCenter === 'function') renderTaxCenter();
  }
  showToast(
    attached
      ? `✓ Attached receipt files to ${attached} Gmail expense${attached === 1 ? '' : 's'}${failed ? ` (${failed} could not be fetched)` : ''}`
      : 'Could not fetch receipt files for those Gmail expenses',
    attached ? 'ok' : 'warn'
  );
  return { attached, failed };
}

// ── The receipt inbox scans itself ──────────────────────────────────────
//
// Everything above is the manual path: open the modal, search, check boxes,
// press Extract. Every piece of it already works — reading a receipt's PDF or
// image with Gemini's document vision, grading it with a confidence score,
// landing it in an editable table before a cent reaches the ledger. What it
// never had was anyone to press the button.
//
// This runs that same pipeline on a timer instead. It is deliberately not
// given more trust than the manual path has: a found receipt lands in the
// same drafts table, checked or not, and nothing is filed until the owner
// looks at it and imports it herself — a receipt's category is a judgement
// call across eighteen buckets, not the one-right-answer a shipping label is,
// and that is not something to automate past a human.

const RECEIPT_SWEEP_INTERVAL_MS = 30 * 60 * 1000;
const RECEIPT_SWEEP_COLD_START_DAYS = 14;
const RECEIPT_SWEEP_LIST_LIMIT = 25;
const RECEIPT_SWEEP_EXTRACT_CAP = 8;
const RECEIPT_SWEEP_LAST_KEY = 'lm-receipt-sweep-last';
const RECEIPT_SWEEP_PENDING_KEY = 'lm-receipt-sweep-pending';
// The moment up to which every email in the window has actually been dealt
// with. Unlike the last-run stamp (which only paces the 30-minute check), it
// stays put on a run that was capped out or hit unreadable emails, so the next
// window still reaches back to them.
const RECEIPT_SWEEP_COVERED_KEY = 'lm-receipt-sweep-covered';
// Emails the sweep has already read once (found receipts, found none, or was
// dismissed), so a newsletter in the window isn't sent to the AI every run.
const RECEIPT_SWEEP_SEEN_KEY = 'lm-receipt-sweep-seen';
const RECEIPT_SWEEP_SEEN_MAX = 500;

let _receiptSweepStarted = false;
let _receiptSweeping = false;

function readReceiptSweepStamp() {
  try { return Number(localStorage.getItem(RECEIPT_SWEEP_LAST_KEY)) || 0; } catch (_) { return 0; }
}
function writeReceiptSweepStamp(at) {
  try { localStorage.setItem(RECEIPT_SWEEP_LAST_KEY, String(at)); } catch (_) { /* private mode */ }
}

function readReceiptSweepCovered() {
  try { return Number(localStorage.getItem(RECEIPT_SWEEP_COVERED_KEY)) || readReceiptSweepStamp(); } catch (_) { return 0; }
}
function writeReceiptSweepCovered(at) {
  try { localStorage.setItem(RECEIPT_SWEEP_COVERED_KEY, String(at)); } catch (_) { /* private mode */ }
}
// msgId → when it was read. Capped to the newest entries so it can't grow forever.
function readReceiptSweepSeen() {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECEIPT_SWEEP_SEEN_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (_) { return {}; }
}
function writeReceiptSweepSeen(seen) {
  try {
    const newest = Object.entries(seen || {}).sort((a, b) => b[1] - a[1]).slice(0, RECEIPT_SWEEP_SEEN_MAX);
    localStorage.setItem(RECEIPT_SWEEP_SEEN_KEY, JSON.stringify(Object.fromEntries(newest)));
  } catch (_) { /* private mode */ }
}

// Every message the sweep has drafted at least one row from that is not yet
// imported or dismissed. This is what receiptSweepWindowStart reads to make
// sure the search window never closes past a receipt still waiting for
// review — the drafts themselves live only in memory, so this persisted list
// is the one thing standing between a reload and losing one for good.
function readReceiptSweepPending() {
  try { return JSON.parse(localStorage.getItem(RECEIPT_SWEEP_PENDING_KEY) || '[]'); } catch (_) { return []; }
}
function writeReceiptSweepPending(list) {
  try { localStorage.setItem(RECEIPT_SWEEP_PENDING_KEY, JSON.stringify(list || [])); } catch (_) { /* private mode */ }
}

// Drop every resolved draft's msgId from the pending list, once anything has
// happened to it that the sweep no longer needs to remember — imported,
// relinked, skipped as a settled duplicate, or dismissed outright.
function _clearResolvedSweepPending(resolvedDrafts) {
  const resolvedMsgIds = new Set((resolvedDrafts || []).map(d => d.msgId).filter(Boolean));
  if (!resolvedMsgIds.size) return;
  const stillWaiting = new Set(_emailReceiptDrafts.map(d => d.msgId).filter(Boolean));
  const remaining = readReceiptSweepPending().filter(p => !resolvedMsgIds.has(p.msgId) || stillWaiting.has(p.msgId));
  writeReceiptSweepPending(remaining);
}

// The "Past 30 Days" preset, dated to the sweep's own window instead of a
// fixed 30 days. Kept as a mechanical swap of the one clause that changes —
// same senders, same subject terms, same -from:me — rather than a new query,
// the same way the shipping-email sweep dates its own preset.
function _receiptSweepQuery(sinceMs) {
  const preset = GMAIL_RECEIPT_PRESETS[1].query;
  const d = new Date(sinceMs);
  const day = `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
  return preset.replace('newer_than:30d', `after:${day}`);
}

/** Take the owner straight to the review inbox, on the receipts, from the card. */
function openReceiptSweepReviewFromAlert(event) {
  if (event) {
    if (typeof event.stopPropagation === 'function') event.stopPropagation();
    if (typeof event.preventDefault === 'function') event.preventDefault();
  }
  dismissAppAlert('receipt-sweep');
  openReviewInbox({ filter: 'receipt' });
}

/**
 * A row the owner decided doesn't belong here — a false positive, or a
 * receipt she isn't ready to price. Without this, an auto-sourced row has no
 * way to leave the table short of eventually being imported, and a broader,
 * noisier inbox search than the shipping sweeps run means more chances for
 * something irrelevant to show up. One click and it's gone for good, not
 * back on the next run.
 */
async function dismissEmailReceiptDraft(i) {
  const draft = _emailReceiptDrafts[i];
  if (!draft) return;
  if (!rememberDismissedReceipt(draft)) {
    showToast('Could not save your discard decision. Please try again.', 'err');
    return;
  }
  _emailReceiptDrafts.splice(i, 1);
  if (draft._inboxId && typeof window._fbDeleteInboxItem === 'function') {
    _emailInboxItems = _emailInboxItems.filter(it => it._inboxId !== draft._inboxId);
    try { await window._fbDeleteInboxItem(draft._inboxId); }
    catch (error) { console.error('[receipt-inbox] Could not remove discarded inbox item', error); }
  }
  _clearResolvedSweepPending([draft]);
  writePersistedEmailReceiptDrafts(_emailReceiptDrafts);
  renderEmailReceiptDrafts(_emailReceiptDrafts);
  updateEmailInboxBadge();
  showToast('Receipt discarded. It will stay out of this inbox.', 'ok');
}

// The receipts the last sweep judged complete enough to file in one tap, by
// their stable ref. Refs rather than the objects themselves, because the draft
// list is rebuilt when drafts merge and an old reference would file a stale copy.
let _sweepReadyRefs = [];

/**
 * The card for a run that found something.
 *
 * When some of what it found is complete — an amount read, a real category, a
 * confident reading, and no match already in the books — the card names them
 * and offers to file just those. Everything else stays in the review table.
 */
function _showReceiptSweepAlert(foundDrafts) {
  const dupIndex = _buildDuplicateExpenseIndex();
  const ready = foundDrafts.filter(d => {
    const shippo = _shippoMatchForReview(d);
    const shippoBlocked = Boolean(shippo && shippo.status !== 'matched' && shippo.status !== 'separate');
    return isReadyToFile(d, { duplicate: (!shippo || shippo.status === 'separate') && _isLikelyDuplicateExpense(d, dupIndex), shippoBlocked });
  });
  _sweepReadyRefs = ready.map(d => d.ref).filter(Boolean);
  const said = describeReceiptSweep({ found: foundDrafts, ready });
  pushAppAlert({
    id: 'receipt-sweep',
    icon: '🧾',
    title: said.title,
    detail: said.detail,
    actionLabel: `Review ${foundDrafts.length} receipt${foundDrafts.length === 1 ? '' : 's'}`,
    action: 'openReceiptSweepReviewFromAlert(event)',
  });
}

/**
 * The old one-tap "File it" on the alert. It never filed anything — it opened
 * the review table with the complete receipts ticked — so the button promised
 * more than it did. It now opens the review inbox, where filing is an explicit
 * press on a receipt the owner can see.
 */
function fileReadyReceiptsFromAlert(event) {
  openReceiptSweepReviewFromAlert(event);
}

/**
 * Ask Gmail whether anything receipt-shaped has arrived, and draft what it
 * finds — never file it. Runs the exact extraction pipeline the manual
 * "Extract" button runs: same search family, same Gemini call, same schema.
 *
 * Returns a count of what happened, so the caller (or a test) can see it
 * without re-deriving it from module state.
 */
async function sweepReceiptEmails({ force = false } = {}) {
  const apiKey = TAX_CENTER.settings?.geminiKey;
  const configured = !!(hasBackend('gmail', sheetsUrl) && anyAiReady(TAX_CENTER.settings));
  const { online, visible } = browserWatchState();
  const due = force
    ? configured && online && !_receiptSweeping
    : dueForCheck({
      lastCheckedAt: readReceiptSweepStamp(),
      now: Date.now(),
      intervalMs: effectiveInterval(
        RECEIPT_SWEEP_INTERVAL_MS,
        integrationBackoffMs('receipt-scan', RECEIPT_SWEEP_INTERVAL_MS),
      ),
      online, configured, visible, busy: _receiptSweeping,
    });
  if (!due) return null;

  _receiptSweeping = true;
  try {
    const runStartedAt = Date.now();
    const pending = readReceiptSweepPending();
    const coveredStamp = readReceiptSweepCovered();
    const since = receiptSweepWindowStart({
      lastStamp: coveredStamp,
      pendingFoundAts: pending.map(p => p.foundAt),
      coldStartDays: RECEIPT_SWEEP_COLD_START_DAYS,
    });

    const listData = await _gmailAction(
      'listreceiptemails',
      { q: _receiptSweepQuery(since), limit: RECEIPT_SWEEP_LIST_LIMIT },
      'action=listReceiptEmails&limit=' + RECEIPT_SWEEP_LIST_LIMIT
        + '&q=' + encodeURIComponent(_receiptSweepQuery(since)),
    );
    if (!listData || !listData.ok) throw new Error(listData?.error || 'Gmail search failed');

    const importedMsgIds = new Set(
      (TAX_CENTER.businessExpenses || []).map(e => e.emailMsgId).filter(Boolean)
    );
    const alreadyDrafted = new Set(_emailReceiptDrafts.map(d => d.msgId).filter(Boolean));
    const seen = readReceiptSweepSeen();
    const candidates = (listData.emails || [])
      .map(e => e.id)
      .filter(id => id && !importedMsgIds.has(id) && !alreadyDrafted.has(id) && !seen[id]);
    const todo = candidates.slice(0, RECEIPT_SWEEP_EXTRACT_CAP);
    const cappedOut = candidates.length - todo.length;
    let unreadable = 0;

    const foundDrafts = [];
    const newPendingEntries = [];
    if (todo.length) {
      const prompt = _buildReceiptPrompt();
      try {
        const caps = await fetchSheetsCapabilities();
        if (caps && caps.batchEmailContent) await _batchFetchEmailContents(todo);
      } catch (_) { /* fall back to per-message fetch below */ }

      const poolResults = await _runExtractionPool(todo, EMAIL_EXTRACT_CONCURRENCY, async (msgId) => {
        const email = await _fetchEmailContent(msgId);
        // A delivery ping or a message naming no amount can't hold a receipt —
        // remember it and don't pay for an AI read, now or on later runs.
        if (!receiptWorthReading(email)) { seen[msgId] = Date.now(); return []; }
        const selected = _selectedFileParts(msgId, email);
        await _hydrateSelectedAttachmentBytes(msgId, selected);
        await Promise.all(selected.map(f => _shrinkInlineAttachment(f)));
        const emailParts = [
          { text: prompt },
          {
            text: `--- SUBJECT: "${email.subject}" FROM: ${email.from} DATE: ${email.date} ---\n`
              + _trimEmailBodyForScan(email.body)
          }
        ];
        for (const f of selected) {
          if (f && f.base64) {
            emailParts.push({ inline_data: { mime_type: f.scanMime || f.mime, data: f.scanBase64 || f.base64 } });
          }
        }
        const out = await _callAiForReceipts(apiKey, emailParts, {
          schema: RECEIPT_EXTRACTION_SCHEMA,
          thinkingBudget: GEMINI_THINKING_SORT,
        });
        const rows = _parseReceiptJson(out.text || '{}').receipts || [];
        const { drafts } = _draftsFromReceiptRows(rows, msgId);
        const visibleDrafts = filterDismissedReceipts(drafts);
        if (visibleDrafts.length) {
          foundDrafts.push(...visibleDrafts.map(d => ({ ...d, _fromSweep: true })));
          newPendingEntries.push({ msgId, foundAt: Date.now() });
        }
        // Read successfully: even a read that found nothing (or only receipts
        // the owner already dismissed) is settled and isn't asked again.
        seen[msgId] = Date.now();
        return drafts;
      });
      unreadable = poolResults.filter(r => r && !r.ok).length;
      writeReceiptSweepSeen(seen);
    }

    if (foundDrafts.length) {
      _emailReceiptDrafts = mergeReceiptDrafts(_emailReceiptDrafts, foundDrafts);
      writePersistedEmailReceiptDrafts(_emailReceiptDrafts);
      writeReceiptSweepPending([...pending, ...newPendingEntries]);
      const autoRes = await autoAttachLearnedSubscriptionReceipts().catch(() => ({ attachedRefs: [] }));
      const autoSet = new Set(autoRes?.attachedRefs || []);
      const remainingFound = foundDrafts.filter(d => !autoSet.has(d.ref || d.msgId));
      if (_emailImportTabVisible() && !_emailDraftsHaveManualReview()) {
        renderEmailReceiptDrafts(_emailReceiptDrafts);
      }
      updateEmailInboxBadge();
      if (remainingFound.length) _showReceiptSweepAlert(remainingFound);
      void checkSubscriptionsLive({ force: true, syncBanks: false });
    }

    // The run time paces the next check; the covered time only moves when every
    // email in the window was dealt with — not when some were capped out or
    // couldn't be read, which the next window must still reach back to.
    writeReceiptSweepStamp(Date.now());
    const complete = cappedOut === 0 && unreadable === 0;
    writeReceiptSweepCovered(complete ? runStartedAt : (coveredStamp || since));
    if (unreadable > 0) {
      const failure = new Error(`${unreadable} receipt email${unreadable === 1 ? '' : 's'} could not be read`);
      noteIntegrationFailure('receipt-scan', failure, { online, configured });
    } else {
      noteIntegrationSuccess('receipt-scan');
    }
    return { found: foundDrafts.length, flagged: foundDrafts.filter(d => d.amountUnknown).length, unreadable, cappedOut };
  } catch (error) {
    console.warn('Receipt inbox sweep failed', error);
    noteIntegrationFailure('receipt-scan', error, { online, configured });
    return null;
  } finally {
    _receiptSweeping = false;
  }
}

function startReceiptEmailSweep() {
  if (_receiptSweepStarted || typeof window === 'undefined') return;
  _receiptSweepStarted = true;
  updateEmailInboxBadge(); // paint the persisted pending count before the first tick
  startWatch(() => { sweepReceiptEmails(); }, { intervalMs: RECEIPT_SWEEP_INTERVAL_MS });
  // The bank link runs through the same Sheet script: ask, twice a day,
  // whether a linked bank wants the publisher to log in again.
  startBankWatch(receiptFinderDependencies());
  // Keep subscriptions active and verified from connected bank feeds and receipts.
  startSubscriptionMonitorWatch({
    service: () => sheetsUrl,
    publisher: () => !!window.IS_PUBLISHER && !isAuthor(),
    ready: () => !TAX_CENTER._preview && Array.isArray(TAX_CENTER.recurring) && TAX_CENTER.recurring.length > 0,
    user: () => window._fbAuth?.currentUser,
    loadSetting: key => (typeof window._fbLoadSettings === 'function' ? window._fbLoadSettings(key) : null),
    saveSetting: (key, value) => (typeof window._fbSaveSettings === 'function' ? window._fbSaveSettings(key, value) : false),
    reconcileSubscriptions: reconcileSubscriptionsLive,
  });
  // The AI keys are only used when something is read, so a dead one used to
  // surface mid-scan. Test them quietly once a week instead.
  startAiKeyWatch(() => TAX_CENTER?.settings);
}

// ── EXPENSE FORM & LEDGER ───────────────────────────────────────────────
// The expense form and the ledger table that lists what it records. They live
// with the receipts because a receipt only exists as an attachment to one of
// these rows — keeping them apart meant a change to either could break the
// other with nothing to catch it.

let _expenseFxRate = null;
// Which currency _expenseFxRate belongs to, and a counter that lets a slow
// lookup for a currency the owner has since left be ignored when it lands.
let _expenseFxRateCur = '';
let _expenseFxReq = 0;
function updateExpenseForm() {
  const book = getBook();
  $('exp-date').value = today();
  populateExpenseCategoryDropdown();

  const native = getBookCurrencyCode(book);
  const curField = $('exp-cur');
  if (curField) {
    putCurrencyFirst(curField, native);
    setSelectCurrency(curField, storageRead('lastExpenseCurrency') || native);
  }
  if ($('exp-fx-inline-result')) $('exp-fx-inline-result').style.display = 'none';
  _expenseFxRate = null;
  _expenseFxRateCur = '';

  if (window.IS_PUBLISHER) {
    if ($('exp-ai-btn')) $('exp-ai-btn').style.display = '';
  } else {
    if ($('exp-ai-btn')) $('exp-ai-btn').style.display = 'none';
  }
}

// Fills #exp-cat from the canonical EXPENSE_CATEGORIES list (shared with
// email-receipt import & tax center) instead of the old hardcoded 8-option
// list, so manually-logged and AI-imported expenses land in the same
// categories. Defaults to whichever category was last used.
function populateExpenseCategoryDropdown() {
  const sel = $('exp-cat');
  if (!sel || sel.options.length) return;
  sel.innerHTML = EXPENSE_CATEGORIES.map(c => `<option>${escapeHtml(c)}</option>`).join('');
  const last = storageRead('lastExpenseCategory');
  if (last && EXPENSE_CATEGORIES.includes(last)) sel.value = last;
}

// Logging now waits for the expense date's exchange rate, so a second tap
// during that wait would log the same expense twice.
let _expenseSubmitting = false;
async function submitExpense() {
  if (_expenseSubmitting) return;
  _expenseSubmitting = true;
  try { return await _submitExpenseNow(); } finally { _expenseSubmitting = false; }
}

async function _submitExpenseNow() {
  if (!activeBook) { showToast('⚠ Error: No active book selected', 'err'); return; }
  const bookId = activeBook;
  const uid = window._fbAuth?.currentUser?.uid;
  const author = isAuthor();
  const publisher = window.IS_PUBLISHER;
  const desc = ($('exp-desc').value || '').trim();
  const cat = $('exp-cat').value;
  const date = $('exp-date').value || today();
  const ref = ($('exp-ref').value || '').trim();
  const book = getBook();

  const curField = $('exp-cur');
  const rawAmount = parseFloat($('exp-amount').value) || 0;
  const gst = typedGst($('exp-gst')?.value, rawAmount);
  const cur = curField ? curField.value : book.currency;
  const native = getBookCurrencyCode(book);

  function stillCurrent() {
    if (activeBook === bookId && BOOKS[bookId] && states[bookId] &&
        getBookCurrencyCode(BOOKS[bookId]) === native && uid === window._fbAuth?.currentUser?.uid &&
        author === isAuthor() && publisher === window.IS_PUBLISHER) return true;
    showToast('The book or account changed. Review the expense before trying again.', 'warn');
    return false;
  }

  let amount = rawAmount;
  let currency = native;
  let fxNote = "";

  // Only a rate that belongs to the currency now selected may convert the
  // amount — the previous currency's rate can still be sitting there while a
  // new lookup is in flight, and the form can open on a remembered foreign
  // currency without ever having fetched one. In that case look it up now.
  // The rate fetched while the form was open is today's, so it only stands in
  // for an expense dated today; a back-dated one is looked up for its own date.
  let expenseFxRate = (_expenseFxRateCur === cur && date >= today()) ? _expenseFxRate : null;
  if (cur !== native && !expenseFxRate && rawAmount) {
    try { expenseFxRate = (await resolveExpenseRate(cur, date, native)) || null; } catch (_) { expenseFxRate = null; }
  }

  if (cur !== native && expenseFxRate) {
    amount = rawAmount * expenseFxRate;
    fxNote = ` (Paid ${cur} ${rawAmount.toFixed(2)})`;
  } else {
    currency = cur; // If no FX used, use the selected currency (should match native anyway)
  }

  const finalDesc = desc + fxNote;

  if (!desc) { showToast('⚠ Please enter a description', 'warn'); $('exp-desc').focus(); return; }
  if (!rawAmount) { showToast('⚠ Please enter an amount', 'warn'); $('exp-amount').focus(); return; }

  if (!stillCurrent()) return;
  const matches = () => (states[bookId].expenses || []).filter(e =>
    e.date === date &&
    [desc, finalDesc].some(label => label.toLowerCase() === String(e.desc || '').trim().toLowerCase()) &&
    Math.abs((e.origAmount ?? e.amount) - rawAmount) < 0.005
  );
  const reviewed = new Set(matches().map(e => e.id ?? e));
  if (reviewed.size) {
    const proceed = await confirmDialog(
      `An expense dated ${fmtD(date)} for "${desc}" (${fmt(rawAmount, cur)}) already exists. Log it again anyway?`,
      { title: 'Possible duplicate expense' }
    );
    if (!proceed || !stillCurrent()) return;
  }

  const fileInput = $('exp-file');
  // Every picked receipt is saved; the first stays in `receipt` for the screens
  // and exports that only read that field (writeReceiptRefs keeps both shapes).
  const picks = _expReceiptPicks.length
    ? _expReceiptPicks.slice()
    : (fileInput && fileInput.files ? Array.from(fileInput.files) : []);
  const receiptRefs = [];
  let anyCloud = false;
  let lost = 0;
  if (picks.length) {
    const submitBtn = $('submit-exp-btn');
    const oldText = submitBtn.textContent;
    submitBtn.disabled = true;
    for (let i = 0; i < picks.length; i++) {
      if (!stillCurrent()) {
        submitBtn.textContent = oldText;
        submitBtn.disabled = false;
        return;
      }
      const file = picks[i];
      const of = picks.length > 1 ? ` ${i + 1} of ${picks.length}` : '';
      if (window.IS_PUBLISHER) {
        // Folder first, cloud as the safety net — same deal as the Tax Centre.
        // A publisher on a machine with no folder connected used to lose the
        // receipt here without a word.
        submitBtn.textContent = `Saving receipt${of}…`;
        const saved = await saveReceiptBestEffort(file, book.title, {
          date, desc: finalDesc, cat, amount: rawAmount, currency: cur, book: book.title, index: i,
        });
        if (saved.ref) receiptRefs.push(saved.ref); else lost++;
        if (saved.storage === 'cloud') anyCloud = true;
      } else {
        submitBtn.textContent = `Uploading receipt${of}…`;
        try {
          const url = await uploadReceiptToCloud(file, bookId);
          if (url) { receiptRefs.push(url); anyCloud = true; } else lost++;
        } catch (e) {
          console.error(e);
          lost++;
        }
      }
    }
    submitBtn.textContent = oldText; submitBtn.disabled = false;
    if (lost) {
      showToast(lost === picks.length
        ? `⚠ ${picks.length > 1 ? 'The receipts' : 'The receipt'} could not be saved — logging the expense without ${picks.length > 1 ? 'them' : 'it'}`
        : `⚠ ${lost} of ${picks.length} receipts could not be saved — logging the expense with the rest`, 'err', 5000);
    } else if (anyCloud && window.IS_PUBLISHER) {
      showToast('Receipt saved to the cloud — it moves to your folder when it\'s available', 'warn', 5000);
    }
  }

  // Store original payment info for ledger display
  const origAmount = rawAmount;
  const origCurrency = cur;

  // Calculate CAD equivalence for publisher reporting (only once, at submission time)
  // The CAD rate for the expense's own date — today's cached rate would value
  // a back-dated expense wrongly for good.
  let cadRate = 1;
  if (currency !== 'CAD') {
    try { cadRate = (await resolveExpenseRate(currency, date, 'CAD')) || null; } catch (_) { cadRate = null; }
  }
  // No CAD rate known: leave the CAD value empty (like the batch path) and flag
  // it so the Tax Centre fills it in at the expense's date's rate — never 1:1.
  const baseAmount = cadRate ? roundCents(amount * cadRate) : null;
  const newExpense = { id: Date.now(), desc: finalDesc, cat, amount, currency, origAmount, origCurrency, date, ref, fxRate: cur !== native ? expenseFxRate : null, baseAmount };
  if (!cadRate) newExpense.fxMissing = true;
  if (gst != null) newExpense.gst = gst;
  writeReceiptRefs(newExpense, receiptRefs);
  // Starts the clock the Tax Centre reads when it counts what's waiting.
  if (receiptRefs.some(isOurCloudReceipt)) newExpense.receiptCloudAt = new Date().toISOString();

  if (!stillCurrent()) return;
  if (matches().some(e => !reviewed.has(e.id ?? e))) {
    showToast('A matching expense arrived while you were saving. Check the ledger before trying again.', 'warn', 6000);
    return;
  }
  if (author) {
    try {
      await window._fbSubmitActivity(bookId, 'expenses', newExpense);
      if (activeBook !== bookId || uid !== window._fbAuth?.currentUser?.uid || !isAuthor()) return;
      addLog('log-expenses', `${cat}: ${desc} — ${fmt(amount, currency)} (Submitted)`, 'ok');
      showToast('✓ Expense submitted for approval');
      notifyPublisherSubmission('Expense', newExpense, `${cat}: ${desc} — ${fmt(amount, currency)}`);
    } catch (e) {
      console.error("Submission error:", e);
      reportClientError('submit-expense-failed', e && e.message, { stack: e && e.stack });
      showToast(isPermissionDenied(e)
        ? '⚠ Permission denied — this book is not linked to your account. Nothing was submitted.'
        : '⚠ Could not submit the expense — nothing was recorded. Check your connection and try again.', 'err', 6000);
    }
  } else {
    const s = states[bookId];
    if (!s.expenses) s.expenses = [];
    s.expenses.unshift(newExpense);
    saveState(bookId);
    addLog('log-expenses', `${cat}: ${desc} — ${fmt(amount, currency)}`, 'ok');
    showToast('✓ Expense logged');
  }

  storageSet('lastExpenseCategory', cat);
  storageSet('lastExpenseCurrency', cur);

  renderExpenses();
  updateDash();
  $('exp-desc').value = ''; $('exp-amount').value = ''; $('exp-ref').value = ''; $('exp-date').value = today(); $('exp-gst').value = '';
  resetCategoryAutofill('exp-cat', 'exp-cat-hint');
  expFileClear();
  $('exp-desc').focus();
}

// The ✕ on an expense is small and one stray tap used to delete it outright —
// a receipt needed at tax time simply vanished. Ask first, naming it.
async function voidExpense(id) {
  const s = getState();
  const target = (s.expenses || []).find(e => e.id === id);
  if (!target) return;
  const ok = await confirmDialog(
    `Remove “${target.desc || 'this expense'}” (${fmt(target.amount, target.currency)})? It comes off this book's expenses and totals.`,
    { title: 'Remove expense', okLabel: 'Remove', cancelLabel: 'Keep it', danger: true },
  );
  if (!ok) return;
  removeBookExpense(activeBook, id);
  showToast('Expense removed', 'warn');
}

/**
 * Take one expense off a book and save. The caller has already asked.
 * `sheetsId` also removes a Google Sheet row this device has not tracked yet.
 */
async function removeBookExpense(bookId, id, { sheetsId } = {}) {
  const s = states[bookId];
  if (!s) return;
  s.expenses = (s.expenses || []).filter(e => e.id !== id);
  if (bookId === activeBook) renderExpenses();
  updateDash();
  await saveState(bookId);
  if (sheetsId) await syncToSheets({ action: 'delete', type: 'expense', book: BOOKS[bookId]?.title, sheetsId });
}
// Rows the author can select for a bulk reimbursement request (unreceived,
// approved, non-gratuity expenses). Persists selection across re-renders.
// Plain module state rather than a window property: nothing outside this file
// reads it, and a column-0 `window.x = …` runs at import time, which a feature
// module may not do (see tests/features-boundary.test.js).
const _expReimburseSelection = new Set();

// "Show me only the expenses with nothing backing them up." Off by default, and
// reset automatically the moment the last gap is filled, so the filter can never
// leave the ledger looking emptier than it is.
let _expMissingReceiptOnly = false;

/**
 * The expense ledger's footer: one row per currency the ledger holds.
 *
 * Reuses the consignment ledger's `.ledger-total-row` furniture rather than the
 * one-off inline styling this footer used to carry, so the two money tables in
 * the app total themselves the same way — including the currency chip that
 * appears only once there is more than one bucket to tell apart.
 *
 * Renders nothing when there is nothing to total (a ledger of gratuity copies
 * only): a "CA$0.00 outstanding" line under rows that all say "Publisher
 * expense" states a total nobody asked for.
 */
function expenseTotalsFootHtml(totals, showSelectCol) {
  if (!totals || !totals.length) return '';
  // The missing-receipt filter hides rows but must never shrink the total — the
  // money is still owed whether or not its receipt has been filed. Saying which
  // set the figure covers is the difference between "I owe CA$40" and "I owe
  // CA$40 on the ones I haven't filed yet".
  const scopeTag = _expMissingReceiptOnly
    ? ' <span class="ledger-total-scope">whole ledger</span>'
    : '';
  const labelSpan = showSelectCol ? 6 : 5;
  const tailSpan = window.IS_PUBLISHER ? 3 : 2;
  return totals.map((t) => {
    const copy = expenseTotalsCopy(t);
    const valueClass = copy.status === 'outstanding' ? 'is-owed' : 'is-clear';
    const statusPill = copy.status === 'outstanding'
      ? '<span class="pill amber">● Outstanding</span>'
      : '<span class="pill green">✓ Clear</span>';
    const codeTag = totals.length > 1
      ? ` <span class="chip-status gray">${escapeHtml(copy.code)}</span>`
      : '';
    return `<tr class="ledger-total-row">
      <td colspan="${labelSpan}" class="ledger-total-label is-end">${escapeHtml(copy.label)}${scopeTag}<span class="ledger-total-sub">${escapeHtml(copy.sub)}</span></td>
      <td class="r mono-num ledger-total-val ${valueClass}">${fmt(copy.amount, copy.code)}</td>
      <td colspan="${tailSpan}">${statusPill}${codeTag}</td>
    </tr>`;
  }).join('');
}

// Every receipt on a ledger row, each openable on its own: "View" for one,
// "View 1 · View 2" once an expense carries several. Each link carries a small
// picture of the receipt where one can be shown (filled in after the row
// renders, see _hydrateReceiptThumbs) and its file name on hover, so an
// invoice and its packing slip can be told apart without opening both.
function _expenseReceiptLinks(refs) {
  return refs.map((r, i) => {
    const label = receiptLinkLabel(i, refs.length);
    const name = receiptRefName(r);
    const thumb = `<span class="exp-receipt-thumb" data-thumb-key="${_receiptThumbKey(r)}" aria-hidden="true">${receiptLooksLikeImage(r) || isLocalReceipt(r) ? '🧾' : '📄'}</span>`;
    if (isLocalReceipt(r)) {
      return `<a href="#" class="exp-receipt-link" title="${escapeHtml(name)}" onclick="event.preventDefault(); viewLocalReceipt(${escapeHtml(JSON.stringify(localRefPath(r)))})">${thumb}${refs.length > 1 ? label : 'View Local'}</a>`;
    }
    const href = followableUrl(r);
    return href
      ? `<a href="${escapeHtml(href)}" class="exp-receipt-link" title="${escapeHtml(name)}" target="_blank" rel="noopener">${thumb}${label}</a>`
      // Not local and not a followable address — a link here would look
      // ordinary and do nothing, which is how the shipping ledger's dead
      // reference link went unnoticed for so long.
      : `<span class="pill gray" style="font-size:var(--text-2xs);" title="This receipt reference cannot be opened">Unopenable ref</span>`;
  }).join(' · ');
}

// Pictures for receipts, kept for the session so a re-render never fetches or
// decodes the same one twice. A web image is used directly; a receipt in the
// folder only shows when this device already holds a copy (never prompting for
// folder access just to draw a list). PDFs keep their icon.
const _receiptThumbUrls = new Map();
// The page holds a number, not the reference: the reference comes back from
// this list, so nothing read out of the page ever becomes a picture source.
const _receiptThumbRefs = [];
function _receiptThumbKey(ref) {
  let i = _receiptThumbRefs.indexOf(ref);
  if (i < 0) { _receiptThumbRefs.push(ref); i = _receiptThumbRefs.length - 1; }
  return i;
}
async function _receiptThumbUrl(ref) {
  if (_receiptThumbUrls.has(ref)) return _receiptThumbUrls.get(ref);
  let url = '';
  if (isLocalReceipt(ref)) {
    const cached = await readCachedReceipt(localRefPath(ref)).catch(() => null);
    if (cached && cached.blob && /^image\//i.test(cached.type || cached.blob.type || '')) {
      try { url = URL.createObjectURL(cached.blob); } catch (_) { url = ''; }
    }
  } else if (followableUrl(ref) && (receiptLooksLikeImage(ref) || /^blob:/i.test(ref))) {
    url = followableUrl(ref);
  }
  _receiptThumbUrls.set(ref, url);
  return url;
}
function _hydrateReceiptThumbs(root) {
  if (!root) return;
  root.querySelectorAll('[data-thumb-key]').forEach(async (slot) => {
    const ref = _receiptThumbRefs[Number(slot.getAttribute('data-thumb-key'))];
    if (!ref) return;
    const url = await _receiptThumbUrl(ref);
    // Only a web address or this page's own object URL becomes a picture
    // source; anything else read back from the page keeps its icon.
    if (!url || !slot.isConnected || !/^(https?:\/\/|blob:)/i.test(url)) return;
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    // A blob link from an earlier session, or a file the browser can't draw:
    // the icon stays.
    img.onerror = () => { img.remove(); };
    img.onload = () => { slot.textContent = ''; slot.appendChild(img); };
    img.src = url;
  });
}

// Who may attach receipts to an expense already in the ledger. The publisher
// writes it straight in; an artist's request goes to the publisher to approve,
// since the ledger is the publisher's record.
function _canAddExpenseReceipt(e) {
  if (!e || e.pendingAuth || isGratuityExpense(e)) return false;
  if (receiptRefsOf(e).length >= MAX_RECEIPT_PICKS) return false;
  return (window.IS_PUBLISHER && !isAuthor()) || isAuthor();
}
function _canManageExpenseReceipts(e) {
  return !!(e && !e.pendingAuth && window.IS_PUBLISHER && !isAuthor() && receiptRefsOf(e).length);
}
function _addExpenseReceiptButton(id, missing = false) {
  return `<button type="button" class="btn sm outline exp-add-receipt${missing ? ' is-missing' : ''}" onclick="addReceiptsToExpense(${Number(id)})" title="${isAuthor() ? 'Send another receipt for this expense to the publisher' : 'Attach another receipt to this expense'}" aria-label="Add a receipt to this expense">${missing ? '＋ Add receipt' : '＋ Receipt'}</button>`;
}
function _manageExpenseReceiptsButton(id) {
  return `<button type="button" class="btn sm outline exp-add-receipt" onclick="openExpenseReceipts(${Number(id)})" title="See, add or remove this expense's receipts" aria-label="Manage this expense's receipts">Manage</button>`;
}

// Save picked files as receipts for an expense already logged. Folder first
// with the cloud as the fallback for the publisher; the cloud for an artist.
async function _saveReceiptsForExpense(target, files, startIndex) {
  const book = BOOKS[activeBook] || getBook();
  const refs = [];
  let cloud = false;
  const errors = [];
  for (let i = 0; i < files.length; i++) {
    if (window.IS_PUBLISHER && !isAuthor()) {
      const saved = await saveReceiptBestEffort(files[i], book.title, {
        date: target.date, desc: target.desc, cat: target.cat,
        amount: target.origAmount ?? target.amount, currency: target.origCurrency || target.currency,
        book: book.title, index: startIndex + i,
      });
      if (saved.ref) refs.push(saved.ref);
      else if (saved.error) errors.push(saved.error);
      if (saved.storage === 'cloud') cloud = true;
    } else {
      try {
        const url = await uploadReceiptToCloud(files[i], activeBook);
        if (url) { refs.push(url); cloud = true; }
      } catch (e) {
        console.error(e);
        if (e?.message) errors.push(e.message);
      }
    }
  }
  return { refs, cloud, error: errors[0] || '' };
}

function _pickReceiptFiles() {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*,.pdf';
    input.multiple = true;
    let done = false;
    const finish = (list) => {
      if (done) return;
      done = true;
      resolve(list);
    };
    input.onchange = () => finish(Array.from(input.files || []));
    input.addEventListener('cancel', () => finish([]), { once: true });
    input.click();
  });
}

// Attach one or more receipts to an expense already in the ledger. The
// publisher's go straight onto the expense; an artist's go to the publisher
// as a request, and join the expense once approved.
async function addReceiptsToExpense(id) {
  const bid = activeBook;
  const target = (getState().expenses || []).find(x => x.id === id);
  if (!target) return;
  const picked = await _pickReceiptFiles();
  const existing = receiptRefsOf(target);
  const room = Math.max(0, MAX_RECEIPT_PICKS - existing.length);
  const files = picked.slice(0, room);
  if (!files.length) return;
  const skipped = picked.length - files.length;

  const modalAddBtn = _openReceiptsExpenseId === id ? $('exp-receipts-add-btn') : null;
  const oldBtnText = modalAddBtn ? modalAddBtn.textContent : '';
  if (modalAddBtn) { modalAddBtn.disabled = true; modalAddBtn.textContent = 'Saving…'; }
  showToast(files.length > 1 ? `Saving ${files.length} receipts…` : 'Saving receipt…', 'ok', 4000);

  let added = [], cloud = false, error = '';
  try {
    ({ refs: added, cloud, error } = await _saveReceiptsForExpense(target, files, existing.length));
  } finally {
    if (modalAddBtn) {
      modalAddBtn.textContent = oldBtnText;
      const curExp = (states[bid]?.expenses || []).find(x => x.id === id);
      modalAddBtn.disabled = receiptRefsOf(curExp || target).length >= MAX_RECEIPT_PICKS;
    }
  }

  if (!added.length) {
    showToast(`⚠ ${error || 'The receipt could not be saved — nothing was attached'}`, 'err', 5000);
    return;
  }
  const over = skipped > 0 ? ` (${skipped} over the ${MAX_RECEIPT_PICKS}-receipt limit left off)` : '';

  if (isAuthor()) {
    const payload = receiptAdditionPayload(target, added);
    try {
      await window._fbSubmitActivity(bid, 'expenses', payload);
      showToast(`✓ ${added.length} receipt${added.length === 1 ? '' : 's'} sent to the publisher to add${over}`, 'ok');
      notifyPublisherSubmission('Expense receipts', payload, `${payload.desc} — ${added.length} receipt${added.length === 1 ? '' : 's'}`);
      renderExpenses();
    } catch (e) {
      console.error('Receipt request failed', e);
      showToast(isPermissionDenied(e)
        ? '⚠ Permission denied — this book is not linked to your account. Nothing was sent.'
        : '⚠ The receipts were not sent — try again once you are back online.', 'err', 6000);
    }
    return;
  }

  // Re-read: the ledger may have re-rendered (or synced) while files saved.
  const exp = (states[bid]?.expenses || []).find(x => x.id === id);
  if (!exp) { showToast('⚠ That expense was removed while the receipt saved', 'warn'); return; }
  writeReceiptRefs(exp, [...receiptRefsOf(exp), ...added]);
  if (cloud && added.some(isOurCloudReceipt) && !exp.receiptCloudAt) exp.receiptCloudAt = new Date().toISOString();
  await saveState(bid);
  if (bid === activeBook) renderExpenses();
  if (_openReceiptsExpenseId === id) _renderExpenseReceiptsModal();
  showToast(`✓ ${added.length} receipt${added.length === 1 ? '' : 's'} attached${over}`, 'ok');
}

// ── The receipts on one expense (publisher): see each one, add more, or take
// off one that was attached by mistake.
let _openReceiptsExpenseId = null;

function _renderExpenseReceiptsModal() {
  const body = $('exp-receipts-list'), sub = $('exp-receipts-sub'), addBtn = $('exp-receipts-add-btn');
  const exp = (getState().expenses || []).find(x => x.id === _openReceiptsExpenseId);
  if (!body) return;
  if (!exp) { body.innerHTML = '<div class="empty-state">This expense is no longer in the ledger.</div>'; return; }
  if (sub) sub.textContent = `${exp.desc || 'Expense'} · ${fmtD(exp.date) ?? ''} · ${fmt(exp.origAmount ?? exp.amount, exp.origCurrency || exp.currency)}`;
  const refs = receiptRefsOf(exp);
  if (addBtn) addBtn.disabled = refs.length >= MAX_RECEIPT_PICKS;
  body.innerHTML = refs.length ? refs.map((r, i) => {
    const name = receiptRefName(r);
    const open = isLocalReceipt(r)
      ? `<button type="button" class="btn sm" onclick="viewLocalReceipt(${escapeHtml(JSON.stringify(localRefPath(r)))})">Open</button>`
      : (followableUrl(r) ? `<a class="btn sm" href="${escapeHtml(followableUrl(r))}" target="_blank" rel="noopener">Open</a>` : '');
    return `<div class="exp-receipt-item">
      <span class="exp-receipt-thumb exp-receipt-thumb--lg" data-thumb-key="${_receiptThumbKey(r)}" aria-hidden="true">${receiptLooksLikeImage(r) || isLocalReceipt(r) ? '🧾' : '📄'}</span>
      <div class="exp-receipt-name"><strong>${refs.length > 1 ? `${i + 1}. ` : ''}${escapeHtml(name)}</strong><span>${isLocalReceipt(r) ? 'In your receipts folder' : (isOurCloudReceipt(r) ? 'Saved in the cloud' : 'Linked file')}</span></div>
      <div class="exp-receipt-actions">${open}<button type="button" class="btn sm danger-btn" onclick="removeReceiptFromExpense(${i})" aria-label="Remove receipt ${escapeHtml(name)}">Remove</button></div>
    </div>`;
  }).join('') : '<div class="exp-receipts-empty">No receipts on this expense yet.</div>';
  _hydrateReceiptThumbs(body);
}

function openExpenseReceipts(id) {
  _openReceiptsExpenseId = id;
  _renderExpenseReceiptsModal();
  openM('exp-receipts');
}

async function addReceiptsFromModal() {
  if (_openReceiptsExpenseId == null) return;
  await addReceiptsToExpense(_openReceiptsExpenseId);
}

// Unlinks only: the file itself stays in the folder or the cloud, so a receipt
// taken off by mistake is still there to attach again.
async function removeReceiptFromExpense(index) {
  const bid = activeBook;
  const exp = (states[bid]?.expenses || []).find(x => x.id === _openReceiptsExpenseId);
  if (!exp) return;
  const ref = receiptRefsOf(exp)[index];
  if (!ref) return;
  const ok = await confirmDialog(
    `Take "${receiptRefName(ref)}" off "${exp.desc}"? The file itself is kept — only its link to this expense is removed.`,
    { title: 'Remove receipt', okLabel: 'Remove', danger: true }
  );
  if (!ok) return;
  if (!removeExpenseReceipt(exp, ref)) return;
  await saveState(bid);
  renderExpenses();
  _renderExpenseReceiptsModal();
  showToast('Receipt removed from this expense', 'ok');
}

// A busy book has hundreds of expenses, and drawing every row made opening
// the tab take seconds on a phone. Fifty at a time, like History; the totals
// underneath still count every row.
const EXP_PAGE = 50;
let _expLimit = EXP_PAGE;
let _expPageSig = null;
function wireExpenseActions() {
  if (registeredActions().includes('exp.more')) return;
  registerActions({
    'exp.more': () => { _expLimit += EXP_PAGE; renderExpenses(); },
    'exp.all': () => { _expLimit = Infinity; renderExpenses(); },
  });
}

function renderExpenses() {
  showGstFields(TAX_CENTER);
  // The expense screen is where the single "AI Scan" button lives. Opening it
  // is the idle moment to find out whether a newer reader has appeared —
  // deliberately here rather than inside the scan itself, so nobody ever waits
  // on a housekeeping call to have a receipt read.
  if (TAX_CENTER?.settings?.geminiKey) _warmGeminiModelCache(TAX_CENTER.settings.geminiKey);
  const s = getState(), book = getBook(), cur = book.currency;
  const expenses = expensesWithSettlements(s);
  const body = $('exp-body');
  if (!body) return;
  const pbExp = window.authorSubmissions[activeBook]?.expenses || {};
  const pendingAuthExpenses = Object.keys(pbExp).map(k => {
    const raw = JSON.parse(pbExp[k].data);
    return { ...raw, _subKey: k, pendingAuth: true };
  });
  const combined = [...pendingAuthExpenses, ...expenses];
  const showSelectCol = isAuthor() && !window.IS_PUBLISHER;

  // Selection can only ever contain currently-eligible ids; drop anything
  // that got received/voided elsewhere since the last render.
  // Ones in an open Settle up come off that one net payment, so asking for
  // them on their own as well would get them paid back twice.
  const inSettle = expensesInSettleUp(book, s).ids;
  const eligibleIds = new Set(combined.filter(e => !e.received && !e.pendingAuth && !isGratuityExpense(e) && !inSettle.has(String(e.id))).map(e => e.id));
  for (const id of _expReimburseSelection) if (!eligibleIds.has(id)) _expReimburseSelection.delete(id);

  // The gap an accountant asks about: money out, nothing filed against it.
  // Author submissions awaiting approval are excluded — the publisher cannot
  // attach a receipt to a row that is not in the ledger yet.
  const missingReceipt = combined.filter(e => !e.pendingAuth && expenseMissingReceipt(e));
  if (!missingReceipt.length) _expMissingReceiptOnly = false;
  updateExpenseMissingReceiptButton(missingReceipt.length);
  const owedBack = authorExpensesOwed(s, cur);
  renderExpenseTiles({ expenses: expenses.filter(e => !e.voided), currency: cur, codeOf: c => normalizeCurrencyCode(c, 'CAD'), owed: moneyTotalText(owedBack.byCurrency), owedCount: owedBack.rows.length, money: fmt });

  if (!combined.length) {
    body.innerHTML = `
      <tr class="sys-empty-row">
        <td colspan="${window.IS_PUBLISHER ? 9 : (showSelectCol ? 9 : 8)}">
          <div class="empty-state exp-empty-state">
            <div class="e-icon" aria-hidden="true">🧾</div>
            <strong>No expenses yet</strong>
            <p>Printing, postage, ISBNs, fair tables: log what this book costs and its real profit shows up on the dashboard.</p>
            <button type="button" class="btn sm gold" onclick="openBatchExpenseModal('book')" title="Log several receipts and expenses at once">
              <span aria-hidden="true">📄</span>
              <span>Log several at once</span>
            </button>
          </div>
        </td>
      </tr>
    `;
    updateBulkReimburseButton();
    return;
  }

  const filtered = _expMissingReceiptOnly ? missingReceipt : combined;
  const pageSig = `${activeBook}|${_expMissingReceiptOnly}`;
  if (_expPageSig !== pageSig) { _expLimit = EXP_PAGE; _expPageSig = pageSig; }
  const visible = filtered.slice(0, _expLimit);
  const moreCount = filtered.length - visible.length;
  if (moreCount > 0) wireExpenseActions();
  const colCount = (showSelectCol ? 1 : 0) + 8 + (window.IS_PUBLISHER ? 1 : 0);
  const moreRow = moreCount > 0
    ? `<tr class="hist-more-row exp-more-row"><td colspan="${colCount}"><button type="button" class="btn sm" data-action="exp.more">Show ${Math.min(EXP_PAGE, moreCount)} more</button> <button type="button" class="btn sm quiet" data-action="exp.all">Show all ${filtered.length}</button> <span class="exp-more-count">Showing ${visible.length} of ${filtered.length}</span></td></tr>`
    : '';

  // One running total per currency the ledger actually holds, rather than one
  // raw sum printed in the book's currency. The form offers six currencies and
  // defaults to CAD whatever the book is priced in, so the old single figure
  // could carry a euro sign over dollars, or add the two together.
  // A queued request to add receipts carries an amount of zero, so it never
  // moves these totals.
  const expTotals = expenseLedgerTotals(combined, getBookCurrencyCode(book));

  $('exp-head-row').innerHTML = `<tr>${showSelectCol ? '<th class="exp-h-select"></th>' : ''}<th class="exp-h-date">Date</th><th class="exp-h-desc">Description</th><th class="exp-h-cat">Category</th><th class="exp-h-ref">Ref</th><th class="exp-h-receipt">Receipt</th><th class="r exp-h-amount">Amount</th>${window.IS_PUBLISHER ? '<th class="r exp-h-cad">Amount (CAD)</th>' : ''}<th class="exp-h-paid">Reimbursement</th><th></th></tr>`;

  body.innerHTML = visible.map(e => {
    if (e.pendingAuth) {
      const actionCell = window.IS_PUBLISHER
        ? `<div class="approval-actions"><button class="appr-btn approve" onclick="approveSubmission('expenses', ${jsArg(e._subKey)})" aria-label="Approve submission"><span class="ico">✓</span>Approve</button><button class="appr-btn reject" onclick="rejectSubmission('expenses', ${jsArg(e._subKey)})" title="Reject submission" aria-label="Reject submission">✕</button></div>`
        : `<span style="font-size:var(--text-2xs);color:var(--amber);">Awaiting Publisher</span>`;
      return `<tr class="is-awaiting">
        ${showSelectCol ? '<td></td>' : ''}
        <td class="date-cell">${costIconHtml(e.cat)}${fmtD(e.date) ?? '—'}</td>
        <td class="lead-cell exp-desc">${escapeHtml(e.desc)}${isReceiptAddition(e) ? ' <span class="pill amber" style="font-size:var(--text-2xs);" title="Approving adds these receipts to the existing expense — no new expense is logged">Adds receipts</span>' : ''}</td>
        <td><span class="pill gray" style="font-size:var(--text-2xs);">${escapeHtml(e.cat)}</span></td>
        <td class="exp-ref">${escapeHtml(e.ref) || '—'}</td>
        <td>${receiptRefsOf(e).length ? _expenseReceiptLinks(receiptRefsOf(e)) : '—'}</td>
        <td class="r money-cell">${isReceiptAddition(e) ? '—' : fmt(e.amount, e.currency)}</td>
        ${window.IS_PUBLISHER ? '<td class="r">—</td>' : ''}
        <td></td>
        <td class="r">${actionCell}</td>
      </tr>`;
    }

    const isGratuity = isGratuityExpense(e);
    const statusCell = isGratuity
      ? '<span class="pill gray" style="font-size:var(--text-2xs);" title="Gifted-copy cost — publisher absorbed, not reimbursed to author">Publisher expense</span>'
      : e.received
        ? `<span class="pill green" style="font-size:var(--text-2xs);"${e.settlementId ? ` title="Paid back in the author settlement of ${escapeHtml(fmtD(e.receivedDate))}"` : ''}>✓ Received</span>`
        : '<span style="font-size:var(--text-xs);color:var(--text3);">Pending</span>';
    const actionCell = (!e.received && !isAuthor() && !isGratuity)
      ? `<button class="edit-btn" onclick="voidExpense(${e.id})" title="Remove" aria-label="Remove" style="opacity:1;color:var(--red);">✕</button>` : '';
    const receiptRefs = receiptRefsOf(e);
    const baseReceiptLink = receiptRefs.length ? (
      _expenseReceiptLinks(receiptRefs)
        + (_canManageExpenseReceipts(e) ? ` ${_manageExpenseReceiptsButton(e.id)}`
          : (_canAddExpenseReceipt(e) ? ` ${_addExpenseReceiptButton(e.id)}` : ''))
    ) : isGratuity
      ? `<span class="pill gray" style="font-size:var(--text-2xs);" title="Gifted / promotional author copy (receipt exempt)">Gratuity copy</span>`
      : isRentExpense(e)
        ? `<span class="pill gray" style="font-size:var(--text-2xs);" title="Rent / lease payment (receipt exempt — verified via lease agreement & bank record)">Lease record</span>`
        // A gap in the paper trail is the one thing on this row that costs money
        // later, so its Add button is amber (or an amber pill when
        // this person can't add one).
        : (expenseMissingReceipt(e)
          ? _canAddExpenseReceipt(e) ? '' : `<span class="pill amber" style="font-size:var(--text-2xs);" title="No receipt attached — this is the expense an accountant will ask you to produce at tax time">⚠ No receipt</span>`
          : `<span class="pill gray" style="font-size:var(--text-2xs);" title="Backed by the reference in the Ref column">Ref on file</span>`)
          + (_canAddExpenseReceipt(e) ? ` ${_addExpenseReceiptButton(e.id, expenseMissingReceipt(e))}` : '');
    // A tracking URL can arrive straight from a carrier API response, so it is
    // external text reaching an href — allow-listed and escaped like any other.
    const trackHref = followableUrl(e.trackingUrl);
    const trackLink = trackHref
      ? ` <a href="${escapeHtml(trackHref)}" target="_blank" rel="noopener" style="font-size:var(--text-xs);color:var(--text3);" title="Track shipment">· Track</a>`
      : '';
    const receiptCell = baseReceiptLink + trackLink;

    // Calculate multi-currency stuff
    const eCur = e.currency || cur;
    const isBase = !eCur || eCur === 'CAD' || eCur === 'CA$' || normalizeCurrencyCode(eCur) === 'CAD';
    let baseAmountText = '';
    let baseAmountTitle = '';

    if (window.IS_PUBLISHER) {
      if (isBase) {
        baseAmountText = '<span class="exp-same-currency">-</span>';
      } else if (e.baseAmount) {
        baseAmountText = fmt(e.baseAmount, 'CAD');
      } else if (Number(e.fxRate) > 0) {
        baseAmountText = fmt(e.amount * Number(e.fxRate), 'CAD');
      } else if (_fxRateCache[`${eCur}_CAD`]) {
        baseAmountText = fmt(e.amount * _fxRateCache[`${eCur}_CAD`], 'CAD');
      } else {
        baseAmountText = '<span style="color:var(--amber);" title="Missing exchange rate">⚠️</span>';
      }
      // Audit trail: show the exact rate used and on which date.
      const usedRate = (Number(e.fxRate) > 0) ? Number(e.fxRate) : _fxRateCache[`${eCur}_CAD`];
      if (!isBase && usedRate > 0) {
        baseAmountTitle = `1 ${eCur} = ${usedRate.toFixed(4)} CAD${e.date ? ` on ${e.date}` : ''}`;
      }
    }

    const selectCell = showSelectCol
      ? (eligibleIds.has(e.id)
        ? `<td><input type="checkbox" onchange="toggleExpenseReimburseSelect(${e.id}, this.checked)" ${_expReimburseSelection.has(e.id) ? 'checked' : ''}></td>`
        : '<td></td>')
      : '';

    const isSettledReimbursable = e.received && !isGratuity;
    const trail = trailHtml(bookExpenseTrail(e, { bookId: activeBook, publisher: !!window.IS_PUBLISHER && !isAuthor(), inLedger: true }));
    return `<tr data-exp-id="${escapeHtml(String(e.id))}"${e.ref ? '' : ' data-no-ref'} style="${isSettledReimbursable ? 'opacity:.5;' : ''}">
      ${selectCell}
      <td class="date-cell">${costIconHtml(e.cat)}${fmtD(e.date) ?? '—'}</td>
      <td class="lead-cell exp-desc">${escapeHtml(e.desc)}${trail}</td>
      <td><span class="pill gray" style="font-size:var(--text-2xs);">${escapeHtml(e.cat)}</span></td>
      <td class="exp-ref">${escapeHtml(e.ref) || '—'}</td>
      <td>${receiptCell}</td>
      <td class="r money-cell" style="color:${isSettledReimbursable ? 'var(--text4)' : 'var(--red)'};">${fmt(e.amount, eCur)}</td>
      ${window.IS_PUBLISHER ? `<td class="r" style="font-family:var(--font-mono);color:var(--text3);"${baseAmountTitle ? ` title="${baseAmountTitle}"` : ''}>${baseAmountText}</td>` : ''}
      <td>${statusCell}</td>
      <td>${actionCell}</td>
    </tr>`;
  }).join('')
    + moreRow
    + expenseTotalsFootHtml(expTotals, showSelectCol);

  _hydrateReceiptThumbs(body);
  updateBulkReimburseButton();
}

/**
 * Pick out one expense on the Expenses tab (main.js has already opened its
 * book and the tab): the "no receipt" filter lifted, scrolled to, highlighted.
 * @returns {Promise<boolean>} false when it is not there
 */
async function focusExpenseRow(id) {
  _expMissingReceiptOnly = false;
  _expLimit = Infinity; _expPageSig = `${activeBook}|false`;
  renderExpenses();
  const el = await whenDrawn(() => findByData($('exp-body'), 'tr[data-exp-id]', 'expId', String(id)));
  if (!el) return false;
  spotlight(el);
  return true;
}

function toggleExpenseReimburseSelect(id, checked) {
  if (checked) _expReimburseSelection.add(id);
  else _expReimburseSelection.delete(id);
  updateBulkReimburseButton();
}

// Narrows the ledger to the expenses with no proof filed against them, so the
// list of things to chase is the list on screen. Purely a view toggle — nothing
// is written, so it works the same offline.
function toggleExpenseReceiptFilter() {
  _expMissingReceiptOnly = !_expMissingReceiptOnly;
  renderExpenses();
}

// Keeps the "no receipt" chip above the ledger honest: hidden when the paper
// trail is complete, otherwise labelled with the live count and carrying its
// own pressed state for screen readers.
function updateExpenseMissingReceiptButton(count) {
  const btn = $('exp-missing-receipt-btn');
  if (!btn) return;
  const labelEl = $('exp-missing-receipt-label');
  const n = Number(count) || 0;
  btn.style.display = n > 0 ? '' : 'none';
  if (labelEl) labelEl.textContent = `${n} without a receipt`;
  btn.classList.toggle('is-on', _expMissingReceiptOnly);
  btn.setAttribute('aria-pressed', _expMissingReceiptOnly ? 'true' : 'false');
  btn.title = _expMissingReceiptOnly
    ? 'Showing only expenses with no receipt — click to show every expense again'
    : `${n} expense${n === 1 ? ' has' : 's have'} no receipt attached. Click to show only those.`;
}

function updateBulkReimburseButton() {
  const btn = $('exp-bulk-reimburse-btn');
  const countEl = $('exp-bulk-reimburse-count');
  if (!btn) return;
  const n = _expReimburseSelection.size;
  if (countEl) countEl.textContent = n;
  btn.style.display = n > 0 ? '' : 'none';
}

// Sends one consolidated "please reimburse these" notification to the
// publisher for every expense the author checked, instead of chasing each
// one down individually.
async function requestBulkReimbursement() {
  const ids = Array.from(_expReimburseSelection);
  if (!ids.length) return;
  const s = getState(), book = getBook(), cur = book.currency;
  const idSet = new Set(ids);
  const items = (s.expenses || []).filter(e => idSet.has(e.id));
  if (!items.length) { _expReimburseSelection.clear(); updateBulkReimburseButton(); return; }

  // Expenses are kept in the currency they were paid in, so each currency is
  // totalled on its own rather than summed into one misleading figure.
  const total = totalsByCurrency(items, cur).map(t => fmt(t.total, t.code)).join(' + ');
  const summary = `Reimbursement requested for ${items.length} expense${items.length !== 1 ? 's' : ''} — ${total}`;
  const btn = $('exp-bulk-reimburse-btn');
  const oldText = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }
  try {
    await notifyPublisherSubmission('Reimbursement request', items, summary);
    showToast(`✓ Requested reimbursement for ${items.length} expense${items.length !== 1 ? 's' : ''}`);
    _expReimburseSelection.clear();
    renderExpenses();
  } catch (e) {
    console.error(e);
    showToast('⚠ Could not send reimbursement request', 'err');
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = oldText; }
  }
}

async function onExpenseCurrencyChange() {
  const resultSpan = $('exp-fx-inline-result');
  const cur = $('exp-cur').value;
  const book = getBook();
  const native = getBookCurrencyCode(book);

  // Whatever rate was held belongs to the previous currency. Drop it before any
  // await so a Submit pressed mid-lookup can't convert with it.
  _expenseFxRate = null;
  _expenseFxRateCur = '';
  const req = ++_expenseFxReq;

  if (cur === native) {
    if (resultSpan) resultSpan.style.display = 'none';
    return;
  }

  if (resultSpan) {
    resultSpan.style.display = 'inline';
    resultSpan.textContent = '(fetching rate...)';
    resultSpan.style.color = 'var(--text3)';
  }

  const key = `${cur}_${native}`;
  let rate = _fxRateCache[key];

  if (!rate) {
    try {
      const res = await fetchLiveRate(cur, native);
      if (res.rate) {
        rate = res.rate;
      }
    } catch (e) { }
  }

  // The owner has since picked another currency: that choice owns the display.
  if (req !== _expenseFxReq) return;
  if (rate) {
    _expenseFxRate = rate;
    _expenseFxRateCur = cur;
    calcExpenseFx();
  } else {
    if (resultSpan) {
      resultSpan.textContent = '(rate unavailable)';
      resultSpan.style.color = 'var(--red)';
    }
    _expenseFxRate = null;
    _expenseFxRateCur = '';
  }
}

function calcExpenseFx() {
  const resultSpan = $('exp-fx-inline-result');
  if (!resultSpan || !_expenseFxRate) return;

  const amt = parseFloat($('exp-amount').value) || 0;
  const book = getBook();
  const converted = amt * _expenseFxRate;

  resultSpan.textContent = `≈ ${fmt(converted, book.currency)}`;
  resultSpan.style.color = 'var(--gold)';
}

/**
 * Ask whichever AI the publisher set up (Claude, Gemini, then the OpenRouter
 * backup, in the order Settings › AI and receipts says) for one JSON answer.
 * Shared with Quick log, so a spoken sentence is read by the same chain and
 * with the same free-tier rules as a receipt.
 */
function readWithAppAi(parts, opts = {}) {
  return _callAiForReceipts(TAX_CENTER.settings?.geminiKey || '', parts, opts);
}

export {
  openGmailFinder,
  readWithAppAi,
  applyBatchScanFix,
  clearReceiptScanReview,
  reviewableReceiptDrafts,
  hydrateReviewedReceiptEmail,
  syncShippoForReview,
  editReviewedReceipt,
  fileReviewedReceipts,
  discardReviewedReceipt,
  copyOfReceipt,
  returnReviewedReceipt,
  openBankDesk,
  subscriptionDoubleEntries,
  settleSubscriptionDouble,
  _setExpenseAmount,
  calcExpenseFx,
  loadReceiptFileForScan,
  onExpenseCurrencyChange,
  readShippingFieldsFromReceipt,
  EXPENSE_CATEGORIES,
  RECEIPT_SCAN_SCHEMA,
  _applyScanCategory,
  _applyScanCurrency,
  _buildReceiptScanPrompt,
  _callGeminiForReceipts,
  _emailBodyToReceiptFile,
  _expenseFxRate,
  _expenseHasReceipt,
  _extractReceiptFromFile,
  _fileToBase64,
  _findDuplicateExpense,
  _inboxItemToDraft,
  _isLikelyDuplicateExpense,
  _localReceiptCell,
  _prepareReceiptUpload,
  warmReceiptScan,
  _warmGeminiModelCache,
  _receiptMimeFor,
  _runReceiptScan,
  _saveDraftReceiptFiles,
  _selectedFileParts,
  _setEmailAttExcluded,
  _setReceiptCamStatus,
  _stopReceiptCamStream,
  applyBatchExpenseBulk,
  applyBulkCategoryToEmailDrafts,
  applyDirectGmailPresetQuery,
  applyGmailPresetQuery,
  attachReceiptToExpenseRow,
  authorizeReceiptFolder,
  backfillMissingGmailReceipts,
  backfillReceiptCache,
  ensureReceiptFolderPermission,
  batchExpenseAddBlankRow,
  batchExpenseDestinations,
  batchExpenseDragLeave,
  batchExpenseDragOver,
  batchExpenseDrop,
  batchExpenseFilesChosen,
  batchScanAndRelinkReceipts,
  cacheAllReceiptsNow,
  cacheReceiptFile,
  cancelEmailReceiptExtraction,
  captureReceiptPhoto,
  checkReceiptFolderHealth,
  chooseOrganizerSource,
  closeBatchExpenseModal,
  closeCloudReceiptsModal,
  closeEmailReceiptImportModal,
  closeExportReceiptsModal,
  closeReceiptCameraModal,
  closeReceiptOrganizer,
  cloudReceiptOwners,
  cloudReceiptQueue,
  copyReceiptDiagnostic,
  deleteCachedReceipt,
  deselectDuplicateBatchExpenses,
  deselectDuplicateEmailDrafts,
  evictReceiptCacheToBudget,
  addReceiptsFromModal,
  addReceiptsToExpense,
  expFileChosen,
  expFileClear,
  openExpenseReceipts,
  removeReceiptFromExpense,
  expFileDragLeave,
  expFileDragOver,
  expFileDrop,
  collectReceiptFiles,
  exportReceiptsZip,
  extractReceiptsFromEmailText,
  formatReceiptDiagnostic,
  getPendingWebcamReceipt,
  importEmailReceiptDrafts,
  importDirectGmailEmails,
  inferReceiptCategory,
  listCachedReceiptMeta,
  listFilesRecursive,
  loadGmailInboxDrafts,
  loadReceiptFolderHandle,
  localizeInboxReceiptFiles,
  makeReceiptPreview,
  normalizeReceiptDate,
  openBatchExpenseModal,
  openBlobInTab,
  openCloudReceiptsModal,
  openEmailReceiptImportModal,
  openExportReceiptsModal,
  openReceiptCacheDb,
  openReceiptCameraModal,
  openReceiptHandleDb,
  openReceiptOrganizer,
  organizerCandidateExpenses,
  organizerReadUnclear,
  parseEmlOrText,
  readCachedReceipt,
  readReceiptBytes,
  readReceiptFiles,
  receiptExportYears,
  receiptFolderReachable,
  receiptWaitingDays,
  receiptsForExport,
  reclaimCloudReceipts,
  reclaimCloudReceiptsNow,
  reclaimOneReceipt,
  removeBatchExpenseRow,
  renderBatchExpenseModal,
  renderBatchExpenseRows,
  renderEmailPreviewContent,
  renderEmailReceiptDrafts,
  renderExpenses,
  renderGmailChips,
  renderGmailEmailsList,
  renderDirectGmailChips,
  renderDirectGmailEmailsList,
  renderOrganizerTable,
  renderReceiptCacheStatus,
  renderReceiptFolderAlert,
  closeReceiptFolderAlert,
  renderReceiptProblemPanel,
  requestBulkReimbursement,
  rescanBatchExpenseRow,
  resolveLocalReceiptFile,
  retakeReceiptPhoto,
  retryFailedEmailExtractions,
  runReceiptExport,
  runReceiptOrganizer,
  saveReceiptBestEffort,
  saveReceiptFolderHandle,
  saveReceiptToLocalFile,
  scanAllBatchExpenses,
  scanProjectReceiptWithAI,
  searchDirectGmailEmails,
  searchGmailEmails,
  setBatchExpenseDest,
  setPendingWebcamReceipt,
  setupReceiptFolder,
  startEmailInboxWatcher,
  submitBatchExpenses,
  submitExpense,
  summarizeReceiptProblems,
  switchEmailImportTab,
  openBankCheck,
  openBankCheckAt,
  focusExpenseRow,
  handleEmailImportPrimaryAction,
  toggleAllBatchExpenses,
  toggleAllEmailDrafts,
  toggleAllGmailSelections,
  toggleAllDirectGmailSelections,
  toggleDirectEmailPreview,
  toggleDirectGmailSelection,
  toggleEmailPreview,
  toggleEmailRowSelection,
  toggleExpenseReceiptFilter,
  toggleExpenseReimburseSelect,
  toggleOrganizerSkip,
  updateEmailInboxBadge,
  updateExpenseForm,
  uploadReceiptToCloud,
  useReceiptPhoto,
  viewLocalReceipt,
  voidExpense,
  removeBookExpense,
  dismissEmailReceiptDraft,
  openReceiptSweepReviewFromAlert,
  receiptInboxCounts,
  fileReadyReceiptsFromAlert,
  startReceiptEmailSweep,
  sweepReceiptEmails,
  getWaitingReceiptDrafts,
  autoAttachLearnedSubscriptionReceipts,
};
