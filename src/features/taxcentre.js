/**
 * The Tax Centre: the on-demand front door, its tabs, and the overview it draws.
 *
 * Every other part is a file of its own; this one passes their functions on, so a button or another screen only
 * ever asks for taxcentre.js. It loads when it is first needed: start-up code goes through taxcentre-door.js.
 * Nothing in any of these files runs while it loads, which is what lets them use each other.
 */
import { states } from '../core/store.js';
import { openArtistPayoutEditor, renderExpenseRules, showGstFields } from './tax-entries.js';
import { draw } from '../lib/draw.js';
import { _warmGeminiModelCache } from '../lib/gemini-quota.js';
import { loadReceiptFolderHandle } from './receipts.js';
import { renderShippingReconciliationWorklist } from './shipping-orders.js';
import { renderStripeFeesReport } from './stripe-fees.js';
import { escapeHtml } from '../lib/html.js';
import { updateLedgerChecksBadge } from './ledger-checks.js';
import { lazyFeature } from '../lib/lazy-feature.js';
import { VERTEX_DEFAULT_LOCATION, VERTEX_DEFAULT_MODEL } from '../lib/vertex-chat.js';
import { migrateCanadaPostCredentials, readCanadaPostCredentialSet } from '../lib/carriers/canadapost.js';
import { _tcRenderCashFlowSummary } from './cash-flow.js';
import { _tcRenderCategoryPanel, renderDeductionGaps } from './cost-gaps.js';
import { renderMoneyStrip } from './money-nav.js';
import { _tcRenderPendingPanel } from './pending-expenses.js';
import { _tcRenderReceiptStorage, _tcVaultViewMode, _tcRenderReceiptGallery } from './receipt-vault.js';
import { _tcRenderRecurringSubscriptions } from './subscriptions.js';
import {
  refreshIntegrationStatusPills, wireIntegrationStatusPills, noteCanadaPostMigration, renderCanadaPostKeySets,
  hydrateCredentialField, refreshClaudeSettings, syncVertexModelSelect,
} from './tax-connections.js';
import {
  TC_LEDGER_PAGE_SIZE, _tcRefreshYearOptions, _tcRestoreLedgerPrefs, _tcClampLedgerPage, _tcApplyLedgerFilter,
  _tcRenderLedgerPagination, _tcRenderLedgerFilterChip, _tcRenderLedgerFoot, _tcRenderLedgerTable, _tcBuildLedger,
} from './tax-ledger.js';
import { _tcRenderTripsPanel, tcSelectTripOption } from './trips.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { isAuthor } from '../core/session.js';
import { showToast } from '../lib/toast.js';
import { offerScreens } from '../core/screens.js';
import { openRecurringEditor, toggleRecurringPause, updateRecurringPreview } from './subscription-editor.js';

// Asked for by their buttons and by other screens through this file, which loads on demand.
export {
  applySubscriptionIdea, dismissSubscriptionIdea, forgetSubscriptionLinks, openSubscriptionFromElsewhere,
  reconcileSubscriptionsLive, subscriptionIdeas, tcCloseSubscriptionDoublesNote, tcKeepRecurringDay,
  tcMoveRecurringDay, tcOpenSubscriptionsFromAlert, tcReviewSubscriptionDoubles, undoSubscriptionChange,
} from './subscription-ideas.js';
export {
  tcExpFileChosen, tcExpFileClear, tcExpFileDragLeave, tcExpFileDragOver, tcExpFileDrop, tcExpenseRowDragLeave,
  tcExpenseRowDragOver, tcExpenseRowDrop,
} from './cost-drop.js';
export {
  _tcApplyLedgerFilter, _tcBuildLedger, _tcRenderLedgerFilterChip, _tcRenderLedgerFoot, _tcRenderLedgerPagination,
  _tcRenderLedgerTable, _tcRestoreLedgerPrefs, _tcSaveLedgerPrefs, downloadTaxLedgerCSV, downloadTaxReport,
  setTcLedgerPage, tcClearLedgerFilters, tcFilterLedgerByReceiptStorage, tcLedgerSearchInput, tcLedgerTypeFilter,
  tcLedgerYearChange, tcOpenLedgerEntry, tcYearChange,
} from './tax-ledger.js';
export { _tcRenderRecurringSubscriptions, tcSetRecurringFilter, tcShowRecurringCharges } from './subscriptions.js';
export {
  _tcRenderCategoryPanel, categoriesOf, dismissDeductionGap, openCostGaps, renderDeductionGaps, restoreDeductionGaps,
  snoozeDeductionGap,
} from './cost-gaps.js';
export {
  _tcRenderTripsPanel, tripsOf, deleteTripRecord, logExpenseForTrip, openEditTripDetails, openNewTrip, saveNewTrip,
  tcClearSelectedTrip, tcFilterTripDropdown, tcNewTripValidate, tcOpenTripDropdown, tcRenderQuickTripChips,
  tcSelectTripOption, tcSetTripsView, tcToggleTripDropdown, tcUpdateTripSelectedPreview,
} from './trips.js';
export {
  _tcClearConfirmedPending, _tcPendingList, _tcRenderPendingPanel, confirmPendingExpense, deletePendingExpense,
  openPendingExpense, openPendingForTrip, savePendingExpense, snoozePendingExpense, tcPendingRemindIn,
  tcPendingValidate,
} from './pending-expenses.js';
export {
  _tcBlobToDataUrl, _tcIsPdfName, _tcPdfToImages, _tcResolveReceiptImages, _tcTripReportReceipts, exportTripPDF,
} from './trip-report.js';
export {
  claudeSettingsActions, diagnoseCanadaPostHandler, renderCanadaPostKeySets, saveTaxCenterSettings,
  testCanadaPostConnectionHandler, testChitChatsConnectionHandler, testGeminiKeyFromSettings,
  testOpenRouterConnectionFromSettings, testShippoConnectionHandler, testZonosConnectionHandler,
} from './tax-connections.js';
export {
  DISMISSED_NOTICES_KEY, _tcAllReceiptItems, _tcRenderReceiptGallery, dismissReceiptNotice,
  getDismissedReceiptNotices, isReceiptNoticeDismissed, openReceiptLightbox, resetDismissedReceiptNotices,
  setTcGalleryPage, tcGalleryFilterChange, tcGallerySearchInput, tcLightboxNav, tcLightboxReset, tcLightboxRotate,
  tcLightboxZoom, tcSetVaultView,
} from './receipt-vault.js';
export { findReceiptsInEmail } from './find-receipts.js';
export { showEveryMissingReceipt } from './receipt-overview.js';
export { executeFullTaxSeasonExport, openTaxSeasonPreflightModal, tcJumpToFixPreflightIssues } from './tax-preflight.js';
export {
  _tcBuildCashFlowChart, _tcCashFlowBucketRows, _tcDeltaChip, _tcRenderCashFlowSummary,
  _tcRenderSelectedCashFlowBucket, tcClearCashFlowBucket, tcSelectCashFlowBucket, tcSetCashFlowDetailType,
} from './cash-flow.js';
export {
  addRecurringRateChange, openRecurringEditor, removeRecurring, removeRecurringRateChange, saveRecurringEditor,
  toggleRecurringPause, updateRecurringPreview,
} from './subscription-editor.js';

function _tcRenderStatusHeaders() {
  const vertexEnabledEl = $('tc-vertex-enabled');
  const vertexModelEl = $('tc-vertex-model');
  const vertexLocEl = $('tc-vertex-location');
  const vertexPdfEl = $('tc-vertex-pdf-fallback');
  const savedVertexModel = String(TAX_CENTER.settings?.vertexModel || VERTEX_DEFAULT_MODEL).trim() || VERTEX_DEFAULT_MODEL;
  const savedVertexLoc = String(TAX_CENTER.settings?.vertexLocation || VERTEX_DEFAULT_LOCATION).trim() || VERTEX_DEFAULT_LOCATION;
  if (vertexEnabledEl) vertexEnabledEl.checked = TAX_CENTER.settings?.aiProvider !== 'legacy';
  if (vertexModelEl) vertexModelEl.value = savedVertexModel;
  if (vertexLocEl) vertexLocEl.value = savedVertexLoc;
  if (vertexPdfEl) vertexPdfEl.checked = TAX_CENTER.settings?.vertexPdfFallback !== false;
  syncVertexModelSelect(savedVertexModel);
  if ($('tc-api-key') && TAX_CENTER.settings?.geminiKey) $('tc-api-key').value = TAX_CENTER.settings.geminiKey;
  hydrateCredentialField('tc-backup-key', TAX_CENTER.settings?.openRouterKey);
  if ($('tc-backup-model') && TAX_CENTER.settings?.openRouterModel) $('tc-backup-model').value = TAX_CENTER.settings.openRouterModel;
  if ($('tc-claude-on')) $('tc-claude-on').checked = TAX_CENTER.settings?.claudeOn === true;
  if ($('tc-claude-first')) $('tc-claude-first').checked = TAX_CENTER.settings?.claudeFirst === true;
  refreshClaudeSettings();
  if ($('stripe-fees-key') && TAX_CENTER.settings?.stripeKey) $('stripe-fees-key').value = TAX_CENTER.settings.stripeKey;
  const _stripeStatusEl = $('stripe-fees-status');
  if (_stripeStatusEl && !_stripeStatusEl.textContent && TAX_CENTER.settings?.stripeFeesLastImportAt) {
    const last = new Date(TAX_CENTER.settings.stripeFeesLastImportAt);
    if (!isNaN(last)) {
      const days = Math.floor((Date.now() - last.getTime()) / 86400000);
      const ago = days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
      _stripeStatusEl.textContent = `Fees last filed in your ledger ${ago} (${last.toISOString().slice(0, 10)}). Fetch again to refresh.`;
    }
  }
  // The saved report, so the section opens on the last figures (and their
  // ledger status against the ledger just loaded) without a fetch.
  renderStripeFeesReport();
  hydrateCredentialField('tc-shippo-key', TAX_CENTER.settings?.shippoKey);
  const _shippoStatusEl = $('tc-shippo-status');
  if (_shippoStatusEl && TAX_CENTER.settings?.shippoLastImportAt) {
    const last = new Date(TAX_CENTER.settings.shippoLastImportAt);
    if (!isNaN(last)) {
      const days = Math.floor((Date.now() - last.getTime()) / 86400000);
      const ago = days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
      _shippoStatusEl.textContent = `Last synced ${ago} (${last.toISOString().slice(0, 10)}). Imports non-refunded transaction rates as Shipping & Postage expenses.`;
    }
  }
  hydrateCredentialField('tc-zonos-key', TAX_CENTER.settings?.zonosApiKey);
  hydrateCredentialField('tc-cc-client-id', TAX_CENTER.settings?.ccClientId);
  hydrateCredentialField('tc-cc-token', TAX_CENTER.settings?.ccToken);
  if ($('tc-cc-test-mode')) $('tc-cc-test-mode').checked = !!TAX_CENTER.settings?.ccTestMode;
  if ($('tc-cc-enabled') && TAX_CENTER.settings?.ccEnabled !== undefined) $('tc-cc-enabled').checked = TAX_CENTER.settings.ccEnabled !== false;

  hydrateCredentialField('tc-zonos-account-key', TAX_CENTER.settings?.zonosAccountKey);
  if ($('tc-zonos-enabled') && TAX_CENTER.settings?.zonosEnabled !== undefined) $('tc-zonos-enabled').checked = TAX_CENTER.settings.zonosEnabled !== false;
  if ($('tc-zonos-strict-prepay') && TAX_CENTER.settings?.requireZonosUsPrepay !== undefined) $('tc-zonos-strict-prepay').checked = TAX_CENTER.settings.requireZonosUsPrepay !== false;
  const _zonosStatusEl = $('tc-zonos-status');
  if (_zonosStatusEl && TAX_CENTER.settings?.zonosLastTestAt) {
    const last = new Date(TAX_CENTER.settings.zonosLastTestAt);
    if (!isNaN(last)) {
      draw(_zonosStatusEl, `<span class="tc-status-ok">✓ API connection active</span> <span class="tc-status-meta">(tested ${last.toLocaleDateString()} ${last.toLocaleTimeString()})</span>`);
    }
  }

  // A pre-split configuration is moved into the set it belongs to before the
  // boxes are filled, so the key appears where it will actually be used rather
  // than vanishing from a card that now has two homes for it.
  const migration = migrateCanadaPostCredentials(TAX_CENTER.settings || {});
  for (const mode of ['live', 'test']) {
    const set = readCanadaPostCredentialSet(TAX_CENTER.settings || {}, mode);
    hydrateCredentialField(`tc-cp-${mode}-key`, set.apiKey);
    hydrateCredentialField(`tc-cp-${mode}-secret`, set.apiSecret);
    hydrateCredentialField(`tc-cp-${mode}-customer-number`, set.customerNumber);
    hydrateCredentialField(`tc-cp-${mode}-contract-id`, set.contractId);
  }
  if (migration.migrated) noteCanadaPostMigration(migration.mode);
  renderCanadaPostKeySets();
  if ($('tc-cp-test-mode') && TAX_CENTER.settings?.cpTestMode !== undefined) $('tc-cp-test-mode').checked = !!TAX_CENTER.settings.cpTestMode;
  if ($('tc-cp-enabled') && TAX_CENTER.settings?.cpEnabled !== undefined) $('tc-cp-enabled').checked = TAX_CENTER.settings.cpEnabled !== false;
  const _cpStatusEl = $('tc-cp-status');
  if (_cpStatusEl && TAX_CENTER.settings?.cpLastTestAt) {
    const last = new Date(TAX_CENTER.settings.cpLastTestAt);
    if (!isNaN(last)) {
      draw(_cpStatusEl, `<span class="tc-status-ok">✓ API connection active</span> <span class="tc-status-meta">(tested ${last.toLocaleDateString()} ${last.toLocaleTimeString()})</span>`);
    }
  }

  wireIntegrationStatusPills();
  refreshIntegrationStatusPills();

  // Update the receipt storage status shown inline next to the Receipt
  // input on Log Business Expense.
  loadReceiptFolderHandle().then(async handle => {
    const inlineStatus = $('tc-exp-storage-status');
    const inlineAuthBtn = $('tc-exp-storage-auth-btn');
    const setInline = (text, color, showAuth) => {
      if (inlineStatus) {
        draw(inlineStatus, text);
        inlineStatus.style.color = color || 'var(--os-muted)';
      }
      if (inlineAuthBtn) inlineAuthBtn.style.display = showAuth ? '' : 'none';
    };
    if (!handle) {
      setInline('Storage: <strong>Cloud</strong> — receipts are kept safely online until you pick a folder to file them in', 'var(--os-muted)', false);
      _tcRenderReceiptStorage();
      return;
    }
    const perm = typeof handle.queryPermission === 'function'
      ? await handle.queryPermission({ mode: 'readwrite' })
      : 'prompt';
    if (perm === 'granted') {
      // Says what will actually be created: the chosen folder, then a year and
      // a category. It used to claim "receipts/General", which was both an
      // extra folder level and a stray one.
      setInline(`Saving to: <strong>${escapeHtml(handle.name)}</strong> › ${new Date().getFullYear()} › category`, 'var(--os-text-good)', false);
    } else {
      setInline(`⚠ Access needed for folder: <strong>${escapeHtml(handle.name)}</strong> — receipts go to the cloud until you allow it`, 'var(--os-text-warn)', true);
    }
    _tcRenderReceiptStorage();
  }).catch(e => {
    // A browser with no IndexedDB (private mode) or no folder API rejects here.
    // The backlog prompt is the one thing that must still render — it is what
    // tells the owner receipts are piling up somewhere other than their folder.
    console.warn('Receipt folder status unavailable', e);
    _tcRenderReceiptStorage();
  });
}

let activeTaxCenterSubTab = 'ledger';

const TC_SUB_TABS = ['ledger', 'deductions', 'yearend'];
const yearEndScreen = lazyFeature(() => import('./year-end.js'), [], {
  onError: () => showToast('⚠ Year end couldn’t load. Check your connection and try again.', 'err', 7000),
});
function switchTaxCenterSubTab(subTabName) {
  const subTabs = TC_SUB_TABS;
  activeTaxCenterSubTab = subTabs.includes(subTabName) ? subTabName : 'ledger';
  subTabs.forEach(tab => {
    const btn = document.getElementById('btn-tctab-' + tab);
    const sec = document.getElementById('tc-sec-' + tab);
    if (btn && sec) {
      if (tab === activeTaxCenterSubTab) {
        btn.classList.add('active');
        btn.setAttribute('aria-selected', 'true');
        btn.setAttribute('tabindex', '0');
        sec.style.display = '';
      } else {
        btn.classList.remove('active');
        btn.setAttribute('aria-selected', 'false');
        btn.setAttribute('tabindex', '-1');
        sec.style.display = 'none';
      }
    }
  });
  if (activeTaxCenterSubTab === 'deductions') renderDeductionGaps();
  if (activeTaxCenterSubTab === 'yearend' && !isAuthor()) yearEndScreen.call('renderYearEndTab');
}

function tcSubNavKeydown(e) {
  const subTabs = TC_SUB_TABS;
  const currentIdx = subTabs.indexOf(activeTaxCenterSubTab);
  if (currentIdx === -1) return;

  let nextIdx = -1;
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
    nextIdx = (currentIdx + 1) % subTabs.length;
  } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
    nextIdx = (currentIdx - 1 + subTabs.length) % subTabs.length;
  } else if (e.key === 'Home') {
    nextIdx = 0;
  } else if (e.key === 'End') {
    nextIdx = subTabs.length - 1;
  }

  if (nextIdx !== -1) {
    e.preventDefault();
    const nextTab = subTabs[nextIdx];
    switchTaxCenterSubTab(nextTab);
    const targetBtn = document.getElementById('btn-tctab-' + nextTab);
    if (targetBtn) targetBtn.focus();
  }
}

let activeReceiptsSubTab = 'vault';

function switchReceiptsSubTab(subTabName) {
  const subTabs = ['vault', 'email-import', 'bank'];
  const leavingEmailImport = activeReceiptsSubTab === 'email-import' && subTabName !== 'email-import';
  activeReceiptsSubTab = subTabs.includes(subTabName) ? subTabName : 'vault';
  subTabs.forEach(tab => {
    const btn = document.getElementById('btn-recptab-' + tab);
    const sec = document.getElementById('recp-sec-' + tab);
    if (btn && sec) {
      if (tab === activeReceiptsSubTab) {
        btn.classList.add('active');
        btn.setAttribute('aria-selected', 'true');
        btn.setAttribute('tabindex', '0');
        sec.style.display = '';
      } else {
        btn.classList.remove('active');
        btn.setAttribute('aria-selected', 'false');
        btn.setAttribute('tabindex', '-1');
        sec.style.display = 'none';
      }
    }
  });
  renderMoneyStrip();
  if (activeReceiptsSubTab === 'vault') {
    if (_tcVaultViewMode === 'gallery') {
      _tcRenderReceiptGallery();
    } else {
      _tcRenderReceiptStorage();
    }
  }
  // Navigating away must actually stop an in-flight Gmail search/extraction,
  // otherwise it keeps running against a tab the owner can no longer see.
  if (leavingEmailImport && typeof window.closeEmailReceiptImportModal === 'function') {
    window.closeEmailReceiptImportModal();
  }
  if (activeReceiptsSubTab === 'email-import' && typeof window.openEmailReceiptImportModal === 'function') {
    window.openEmailReceiptImportModal();
  }
  if (activeReceiptsSubTab === 'bank' && typeof window.openBankCheck === 'function') window.openBankCheck();
}

function receiptsSubNavKeydown(e) {
  const subTabs = ['vault', 'email-import', 'bank'];
  const currentIdx = subTabs.indexOf(activeReceiptsSubTab);
  if (currentIdx === -1) return;

  let nextIdx = -1;
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
    nextIdx = (currentIdx + 1) % subTabs.length;
  } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
    nextIdx = (currentIdx - 1 + subTabs.length) % subTabs.length;
  } else if (e.key === 'Home') {
    nextIdx = 0;
  } else if (e.key === 'End') {
    nextIdx = subTabs.length - 1;
  }

  if (nextIdx !== -1) {
    e.preventDefault();
    const nextTab = subTabs[nextIdx];
    switchReceiptsSubTab(nextTab);
    const targetBtn = document.getElementById('btn-recptab-' + nextTab);
    if (targetBtn) targetBtn.focus();
  }
}

function renderReceiptsPage() {
  if (isAuthor()) return;
  if (TAX_CENTER?.settings?.geminiKey) _warmGeminiModelCache(TAX_CENTER.settings.geminiKey);
  switchReceiptsSubTab(activeReceiptsSubTab);
}

function renderTaxCenter() {
  if (isAuthor()) return;
  // The Tax Centre holds the key and the other "AI Scan" button, and opening it
  // is idle time. Checking here — rather than inside a scan — means a newer
  // reader is found without anyone ever waiting on the lookup.
  if (TAX_CENTER?.settings?.geminiKey) _warmGeminiModelCache(TAX_CENTER.settings.geminiKey);
  // Preserve active subtab state
  switchTaxCenterSubTab(activeTaxCenterSubTab);
  showGstFields(TAX_CENTER);
  // The Checks tab's count, worked out after this paint so it never slows it.
  setTimeout(updateLedgerChecksBadge, 0);
  if ($('tab-receipts')?.classList.contains('active') && activeReceiptsSubTab === 'vault') {
    if (_tcVaultViewMode === 'gallery') _tcRenderReceiptGallery();
    else _tcRenderReceiptStorage();
  }
  // Populate years before restoring a saved selection such as next year.
  _tcRefreshYearOptions();
  // Restore the saved ledger view (year + search + type) before reading the year.
  _tcRestoreLedgerPrefs();
  _tcRenderStatusHeaders();

  const baseCurrency = TAX_CENTER.settings?.baseCurrency || 'CAD';
  const yearSelect = $('tc-year');
  const selectedYear = yearSelect ? yearSelect.value : 'all';

  const { totalGrossSales, totalOperatingExpenses, allLedger } = _tcBuildLedger(selectedYear);

  const netCashFlow = totalGrossSales - totalOperatingExpenses;

  // Render the redesigned Cash Flow Summary card (headline stats + deltas +
  // secondary KPIs + monthly mini-chart + FX-staleness banner). Pass the
  // already-built ledger so the chart and counts never re-iterate or drift.
  _tcRenderCashFlowSummary({
    selectedYear, baseCurrency, allLedger,
    totalGrossSales, totalOperatingExpenses, netCashFlow,
  });

  // Trips panel + autocomplete suggestions
  _tcRenderTripsPanel(selectedYear, baseCurrency);

  _tcRenderPendingPanel();

  _tcRenderCategoryPanel(allLedger, baseCurrency);

  // ⚡ Bolt Optimization: Use string comparison instead of parsing to Date for sorting "YYYY-MM-DD" formatted dates
  allLedger.sort((a, b) => {
    const dateA = a.date || '';
    const dateB = b.date || '';
    return dateA > dateB ? -1 : dateA < dateB ? 1 : 0;
  });

  // Apply the search + type filter; everything below (pagination, totals footer,
  // CSV export) operates on this filtered view. Stash it so the CSV export covers
  // the WHOLE filtered year — not just the visible page.
  const filteredLedger = _tcApplyLedgerFilter(allLedger);
  window._tcLedgerExport = { rows: filteredLedger, baseCurrency };

  // Clamp page to valid range
  const { totalPages, pageStart } = _tcClampLedgerPage(filteredLedger.length);
  const pageLedger = filteredLedger.slice(pageStart, pageStart + TC_LEDGER_PAGE_SIZE);

  _tcRenderLedgerTable(pageLedger, baseCurrency);

  // Filtered totals footer — reacts to the year + search + type filter.
  _tcRenderLedgerFoot(filteredLedger, baseCurrency);

  // Active-filter chip (search + type) — makes it obvious why the table shows
  // fewer rows than the year-scoped summary cards, with one-click reset.
  _tcRenderLedgerFilterChip();

  // Pagination controls
  _tcRenderLedgerPagination(filteredLedger, pageStart, totalPages);

  _tcRenderRecurringSubscriptions();
  renderExpenseRules();

  // Keep BOTH year selects in agreement with the period that was just rendered,
  // regardless of which control triggered the change (or a restored pref).
  [$('tc-year'), $('tc-year-ledger')].forEach(el => {
    if (el && el.value !== selectedYear &&
      Array.from(el.options).some(o => o.value === selectedYear)) {
      el.value = selectedYear;
    }
  });
  renderShippingReconciliationWorklist();
}

// Artist payouts are editable in their own right now, so this opens the payout
// itself on the book's dashboard. It used to search `artistTransfers` — the
// wrong array, which never matched — and offer to edit the originating sale
// instead, which could not change the payout at all.
function openEditArtistPayout(bid, itemId) {
  const s = states[bid];
  if (!s || !Array.isArray(s.artistPayouts)) return;
  const p = s.artistPayouts.find(x => String(x.id) === String(itemId));
  if (!p) {
    showToast('⚠ Payout record not found', 'err');
    return;
  }
  openArtistPayoutEditor(bid, itemId);
}

export {
  _tcRenderStatusHeaders, openEditArtistPayout, receiptsSubNavKeydown, renderReceiptsPage, renderTaxCenter,
  switchReceiptsSubTab, switchTaxCenterSubTab, tcSubNavKeydown,
};

// What other files may ask of these screens once they are loaded (see core/screens.js).
offerScreens({
  openRecurringEditor, toggleRecurringPause, updateRecurringPreview, _tcRenderRecurringSubscriptions,
  switchTaxCenterSubTab, tcSelectTripOption,
});
