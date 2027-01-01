/** What the bank says about subscriptions: keeping them in step, and the ones it thinks are missing. */
import { BANK_LOCAL_KEY } from '../lib/bank-match.js';
import { cleanBankData, mergeBankData } from '../lib/bank-sort.js';
import { loadBankCloud, onBankDataWritten, persistBankData } from '../lib/bank-store.js';
import { on, registerActions, registeredActions } from '../lib/actions.js';
import { subscriptionFromSeries } from '../lib/bank-recurring.js';
import { buildSubscriptionSuggestions } from '../lib/subscription-suggestions.js';
import { checkSubscriptionsLive, readSubscriptionMonitorState } from '../lib/subscription-watch.js';
import { runLiveSubscriptionPass, undoSubscriptionLogEntry } from '../lib/subscription-monitor.js';
import { dismissAppAlert, pushAppAlert } from '../lib/app-alert.js';
import { autoAttachLearnedSubscriptionReceipts, getWaitingReceiptDrafts } from './receipts.js';
import { openReviewInbox } from './review-inbox.js';
import { doubleKey } from '../lib/review-queue.js';
import { findSubscriptionDoubles, ordinalDay, priceChangeFrom, receiptDayHint } from '../lib/subscription-receipts.js';
import { escapeHtml } from '../lib/html.js';
import { fmt } from '../lib/money.js';
import { bankSnapshot } from './money-links.js';
import { localYmd, normalizeRecurring } from '../lib/recurring.js';
import { _tcEnsureRecurringIds, _tcFindRecurring, addSubscriptionFromBank, processRecurringExpenses } from './tax-records.js';
import { openRecurringEditor, updateRecurringPreview, toggleRecurringPause } from './subscription-editor.js';
import { _tcRenderRecurringSubscriptions } from './subscriptions.js';
import { switchTaxCenterSubTab, renderTaxCenter } from './taxcentre.js';
import { today } from '../lib/calendar-day.js';
import { _fxRateCache } from '../core/exchange-rates.js';
import { loadTaxCenter, saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { isAuthor } from '../core/session.js';
import { showToast } from '../lib/toast.js';
import { calculateFinancials } from '../core/financials.js';

/** Open one subscription in the Tax Centre, in its editor. */
function openSubscriptionFromElsewhere(id) {
  if (!_tcFindRecurring(id)) return false;
  if (typeof window.switchTab === 'function') window.switchTab('taxcenter');
  switchTaxCenterSubTab('ledger');
  openRecurringEditor(id);
  return true;
}

let _tcDoublesNoteClosed = false;
let _tcBankCheckCache = null;
let _tcBankCheckUid = '';
let _tcBankCheckFetching = false;
let _tcRecurringSuggestions = [];
let _tcRecSugExpanded = false;
let _tcMonitorBusy = false;
let _tcLogHistoryExpanded = false;

function _tcOnBankDataWritten(uid, next) {
  const cur = window._fbAuth?.currentUser?.uid || '';
  if (uid && uid === cur) {
    _tcBankCheckCache = cleanBankData(next);
    _tcBankCheckUid = uid;
  }
}
function _tcEnsureBankSyncSubscribed() {
  onBankDataWritten(_tcOnBankDataWritten);
}

/**
 * Offline-first Bank Check reader: returns the local device snapshot
 * synchronously, and lazily merges the cloud copy once per signed-in session.
 */
function _tcGetBankCheckData() {
  _tcEnsureBankSyncSubscribed();
  const local = bankSnapshot();
  const uid = window._fbAuth?.currentUser?.uid || '';
  if (uid && _tcBankCheckUid !== uid && !_tcBankCheckFetching && typeof window._fbLoadSettings === 'function') {
    _tcBankCheckFetching = true;
    loadBankCloud(key => window._fbLoadSettings(key))
      .then(saved => {
        if (saved && typeof saved === 'object') {
          _tcBankCheckCache = cleanBankData(mergeBankData(cleanBankData(saved), cleanBankData(bankSnapshot() || {})));
        } else {
          const snap = bankSnapshot();
          _tcBankCheckCache = snap ? cleanBankData(snap) : null;
        }
        _tcBankCheckUid = uid;
        if ($('tc-recurring-suggestions')) _tcRenderRecurringSubscriptions();
      })
      .catch(() => { /* offline: device copy stays active */ })
      .finally(() => { _tcBankCheckFetching = false; });
  }
  return (_tcBankCheckCache && _tcBankCheckUid === uid)
    ? (local ? cleanBankData(mergeBankData(cleanBankData(_tcBankCheckCache), cleanBankData(local))) : cleanBankData(_tcBankCheckCache))
    : (local ? cleanBankData(local) : local);
}

async function _tcPersistBankUpdates({ updates = null, releaseIds = [], freshBankData = null } = {}) {
  _tcEnsureBankSyncSubscribed();
  const uid = window._fbAuth?.currentUser?.uid || '';
  const hasRelease = Array.isArray(releaseIds) && releaseIds.length > 0;
  const hasUpdates = !!(updates && (Object.keys(updates.links || {}).length || Object.keys(updates.answers || {}).length));

  const incomingFresh = freshBankData && typeof freshBankData === 'object' ? cleanBankData(freshBankData) : null;
  if (!hasUpdates && !hasRelease) {
    if (incomingFresh && uid) {
      _tcBankCheckCache = cleanBankData(mergeBankData(cleanBankData(_tcBankCheckCache || {}), incomingFresh));
      _tcBankCheckUid = uid;
    }
    return false;
  }

  const baseSeed = (_tcBankCheckCache && _tcBankCheckUid === uid) ? cleanBankData(_tcBankCheckCache) : null;
  const initialData = baseSeed && incomingFresh
    ? cleanBankData(mergeBankData(baseSeed, incomingFresh))
    : (incomingFresh || baseSeed);

  const res = await persistBankData({
    uid,
    localKey: BANK_LOCAL_KEY,
    data: initialData,
    mutate: (draft) => {
      if (updates) {
        Object.assign(draft.answers, updates.answers || {});
        Object.assign(draft.links, updates.links || {});
        Object.assign(draft.linkTimes, updates.linkTimes || {});
      }
      if (hasRelease) {
        const nowMs = Date.now();
        for (const rawId of releaseIds) {
          const id = String(rawId || '');
          if (!id) continue;
          delete draft.links[id];
          draft.linkTimes[id] = nowMs;
          draft.answers[id] = { as: '', at: nowMs };
        }
      }
    },
    loadSetting: typeof window._fbLoadSettings === 'function' ? key => window._fbLoadSettings(key) : null,
    saveSetting: typeof window._fbSaveSettings === 'function' ? (k, v) => window._fbSaveSettings(k, v) : null,
  });

  if (uid) {
    _tcBankCheckCache = res.data;
    _tcBankCheckUid = uid;
  }
  return res.ok !== false;
}

/**
 * Bring every subscription up to date with what the bank and the ledger show.
 * @param {{force?: boolean, now?: number | Date, freshBankData?: object | null, autoAttach?: boolean}} [opts]
 */
async function reconcileSubscriptionsLive({ force = false, now = Date.now(), freshBankData = null, autoAttach = true } = {}) {
  _tcEnsureBankSyncSubscribed();
  if (isAuthor() || TAX_CENTER._preview) return null;
  if (!force && !(Array.isArray(TAX_CENTER.recurring) && TAX_CENTER.recurring.length)) {
    return { changed: false, bankChanged: false, newLogs: [], linkedBankCount: 0, saved: true };
  }
  if (!Array.isArray(TAX_CENTER.recurring)) TAX_CENTER.recurring = [];
  if (!Array.isArray(TAX_CENTER.businessExpenses)) TAX_CENTER.businessExpenses = [];
  if (!Array.isArray(TAX_CENTER.subscriptionLog)) TAX_CENTER.subscriptionLog = [];
  _tcEnsureRecurringIds();

  const uid = window._fbAuth?.currentUser?.uid || '';
  const localBank = bankSnapshot();
  let bankData = (_tcBankCheckCache && _tcBankCheckUid === uid)
    ? (localBank ? cleanBankData(mergeBankData(cleanBankData(_tcBankCheckCache), cleanBankData(localBank))) : cleanBankData(_tcBankCheckCache))
    : (localBank ? cleanBankData(localBank) : localBank);
  if (freshBankData && typeof freshBankData === 'object') {
    bankData = cleanBankData(mergeBankData(cleanBankData(bankData || {}), cleanBankData(freshBankData)));
    _tcBankCheckCache = bankData;
    _tcBankCheckUid = uid;
  } else if ((force || !_tcBankCheckCache || _tcBankCheckUid !== uid) && uid && typeof window._fbLoadSettings === 'function') {
    const cloudBank = await loadBankCloud(key => window._fbLoadSettings(key)).catch(() => null);
    if (cloudBank && typeof cloudBank === 'object') {
      bankData = cleanBankData(mergeBankData(cleanBankData(cloudBank), cleanBankData(localBank || {})));
      _tcBankCheckCache = bankData;
      _tcBankCheckUid = uid;
    } else if (force && localBank) {
      bankData = cleanBankData(localBank);
      _tcBankCheckCache = bankData;
      _tcBankCheckUid = uid;
    }
  }

  if (autoAttach && typeof autoAttachLearnedSubscriptionReceipts === 'function') {
    await autoAttachLearnedSubscriptionReceipts().catch(() => ({ attached: 0 }));
  }

  const atDate = now instanceof Date ? now : new Date(now || Date.now());
  const pass = runLiveSubscriptionPass({
    subscriptions: TAX_CENTER.recurring,
    expenses: TAX_CENTER.businessExpenses,
    bankData,
    receiptDrafts: getWaitingReceiptDrafts(),
    subscriptionLog: TAX_CENTER.subscriptionLog,
    dismissedSeries: TAX_CENTER.settings?.dismissedRecurringSeries || {},
    baseCurrency: TAX_CENTER.settings?.baseCurrency || 'CAD',
    fxRates: _fxRateCache,
    now: atDate,
  });

  if (pass.changed) {
    const prevRecurring = TAX_CENTER.recurring;
    const prevExpenses = TAX_CENTER.businessExpenses;
    const prevLog = TAX_CENTER.subscriptionLog;
    TAX_CENTER.recurring = pass.subscriptions;
    TAX_CENTER.businessExpenses = pass.expenses;
    TAX_CENTER.subscriptionLog = pass.subscriptionLog;
    const saved = await saveTaxCenter();
    if (saved === false) {
      TAX_CENTER.recurring = prevRecurring;
      TAX_CENTER.businessExpenses = prevExpenses;
      TAX_CENTER.subscriptionLog = prevLog;
      return { ...pass, saved: false, newLogs: [] };
    }
    if (pass.bankChanged) {
      await _tcPersistBankUpdates({ updates: pass.bankUpdates, freshBankData });
    }
    if (typeof calculateFinancials === 'function') calculateFinancials();
    if (pass.newLogs.length) {
      const count = pass.newLogs.length;
      const summary = pass.newLogs.slice(0, 2).map(l => l.title).join(' · ')
        + (count > 2 ? ` (+${count - 2} more)` : '')
        + ' — review or undo anytime.';
      pushAppAlert({
        id: 'subscription-auto-adjust',
        icon: '🔄',
        title: count === 1 ? pass.newLogs[0].title : `Updated ${count} subscriptions automatically`,
        detail: count === 1 ? `${pass.newLogs[0].detail} You can undo this anytime.` : summary,
        tone: '',
        actionLabel: 'Review',
        action: [['$stop'], ['tcOpenSubscriptionsFromAlert']],
      });
    }
  } else if (freshBankData) {
    await _tcPersistBankUpdates({ freshBankData });
  }

  if ($('tc-recurring-body')) renderTaxCenter();
  return { ...pass, saved: true };
}

function tcOpenSubscriptionsFromAlert(event) {
  if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
  dismissAppAlert('subscription-auto-adjust');
  if (typeof window.switchTab === 'function') window.switchTab('taxcenter');
  switchTaxCenterSubTab('ledger');
  const logEl = $('tc-recurring-log');
  const target = (logEl && !logEl.hidden) ? logEl : $('tc-recurring-monitor-bar');
  target?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
}

function _tcFormatRelativeCheckTime(ms) {
  const at = Number(ms);
  if (!(at > 0)) return 'Not checked yet';
  const diffMin = Math.max(0, Math.round((Date.now() - at) / 60000));
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return localYmd(new Date(at));
}

function _tcRenderRecurringMonitorBar(subs, monitorState, sugResult) {
  const el = $('tc-recurring-monitor-bar');
  if (!el) return;
  if (!subs.length) {
    el.hidden = true;
    el.innerHTML = '';
    return;
  }
  el.hidden = false;
  const normalized = subs.map(normalizeRecurring);
  const autoCount = normalized.filter(s => s.monitorMode === 'auto').length;
  const alertCount = normalized.filter(s => s.monitorMode === 'alert').length;
  const manualCount = normalized.length - autoCount - alertCount;
  const activeCount = autoCount + alertCount;
  const lastErr = String(monitorState?.lastError || '').trim();
  const dotCls = lastErr ? ' is-warn' : (!activeCount ? ' is-off' : '');
  const headline = !activeCount
    ? 'Live monitor paused (all subscriptions manual)'
    : lastErr
      ? 'Live monitor active · bank check needs attention'
      : 'Live monitor active';

  const sourceNames = [];
  const rawSources = Array.isArray(monitorState?.sources) ? monitorState.sources : [];
  if (rawSources.includes('bank') || monitorState?.bankConfigured || sugResult?.bankCoverageDate) sourceNames.push('Bank');
  if (rawSources.includes('gmail')) sourceNames.push('Email receipts');
  sourceNames.push('Ledger');

  const counts = [];
  if (autoCount) counts.push(`${autoCount} auto`);
  if (alertCount) counts.push(`${alertCount} alert-only`);
  if (manualCount) counts.push(`${manualCount} manual`);
  const checkedStr = _tcFormatRelativeCheckTime(monitorState?.lastCheckedAt);
  const errNote = lastErr ? ` · <span class="rec-dim">${escapeHtml(lastErr)}</span>` : '';

  el.innerHTML = `
    <div class="rec-monitor-left">
      <span class="rec-monitor-dot${dotCls}" aria-hidden="true"></span>
      <div>
        <strong>${escapeHtml(headline)}</strong>
        <div class="rec-monitor-meta">${escapeHtml(counts.join(' · '))} · ${escapeHtml(sourceNames.join(' + '))} · Last checked ${escapeHtml(checkedStr)}${errNote}</div>
      </div>
    </div>
    <button type="button" class="btn sm" data-action="tc.rec.checkNow"${_tcMonitorBusy ? ' disabled' : ''}>${_tcMonitorBusy ? 'Checking…' : 'Check now'}</button>`;
}

function _tcRenderRecurringLog(logEntries) {
  const el = $('tc-recurring-log');
  if (!el) return;
  const entries = (Array.isArray(logEntries) ? logEntries : []).filter(Boolean);
  const active = entries.filter(e => !e.undone && !e.acknowledged);
  const history = entries.filter(e => e.undone || e.acknowledged);
  if (!active.length && !history.length) {
    el.hidden = true;
    el.innerHTML = '';
    return;
  }
  el.hidden = false;

  if (!active.length && !_tcLogHistoryExpanded) {
    el.innerHTML = `
      <div class="rec-log-head" style="border-bottom:none;">
        <div class="rec-log-head-left">
          <strong>Recent app adjustments</strong>
          <span class="rec-meta rec-dim">${history.length} reviewed in history</span>
        </div>
        <button type="button" class="btn sm" data-action="tc.rec.toggleLogHistory">Show history (${history.length})</button>
      </div>`;
    return;
  }

  const shown = _tcLogHistoryExpanded ? entries.slice(0, 20) : active;
  const rowsHtml = shown.map(entry => `
    <div class="rec-log-item${entry.undone ? ' is-undone' : ''}">
      <div class="rec-log-main">
        <div class="rec-log-title">${escapeHtml(entry.title || 'Updated subscription')}</div>
        <div class="rec-log-detail">${escapeHtml(entry.detail || '')}${entry.at ? ` · ${escapeHtml(_tcFormatRelativeCheckTime(entry.at))}` : ''}</div>
      </div>
      <div class="rec-log-actions">
        ${entry.undone
          ? '<span class="pill gray">Undone</span>'
          : `<button type="button" class="btn sm" data-action="tc.rec.undoLog" data-log-id="${escapeHtml(entry.id)}">Undo</button>${!entry.acknowledged ? `<button type="button" class="btn sm" data-action="tc.rec.ackLog" data-log-id="${escapeHtml(entry.id)}">Got it</button>` : ''}`}
      </div>
    </div>`).join('');

  el.innerHTML = `
    <div class="rec-log-head">
      <div class="rec-log-head-left">
        <strong>Recent app adjustments</strong>
        ${active.length ? `<span class="pill blue">${active.length} new</span>` : ''}
      </div>
      ${history.length ? `<button type="button" class="btn sm" data-action="tc.rec.toggleLogHistory">${_tcLogHistoryExpanded ? 'Hide history' : `Show history (${history.length})`}</button>` : ''}
    </div>
    <div class="rec-log-list">${rowsHtml}</div>`;
}

function _tcRenderRecurringSignals(sub) {
  const el = $('rec-edit-signals');
  if (!el) return;
  const senders = Array.isArray(sub?.receiptSenders) ? sub.receiptSenders.filter(Boolean) : [];
  const bankMatch = String(sub?.bankMatch || '').trim();
  if (!sub?.id || (!bankMatch && !senders.length)) {
    el.hidden = true;
    el.innerHTML = '';
    return;
  }
  el.hidden = false;
  const parts = [];
  if (bankMatch) parts.push(`<strong>Bank link:</strong> ${escapeHtml(bankMatch)}`);
  if (senders.length) parts.push(`<strong>Email senders:</strong> ${senders.map(escapeHtml).join(', ')}`);
  el.innerHTML = `<div>${parts.join(' · ')}</div><button type="button" class="btn sm" data-action="tc.rec.clearSignals" data-sub-id="${escapeHtml(sub.id)}">Clear learned links</button>`;
}

function _tcFindSuggestion(id) {
  return _tcRecurringSuggestions.find(s => s && s.id === id) || null;
}

/** Do what one suggestion about a subscription says. True when it is saved. */
async function applySubscriptionIdea(id) {
  const sug = _tcFindSuggestion(id);
  if (!sug) return false;
  await loadTaxCenter();
  if (!TAX_CENTER.recurring) TAX_CENTER.recurring = [];
  _tcEnsureRecurringIds();

  if (sug.kind === 'new-subscription') {
    const record = subscriptionFromSeries(sug.payload?.series);
    if (!record) return false;
    const created = addSubscriptionFromBank(record);
    if (!created) { showToast('⚠ Could not add subscription', 'err'); return false; }
    if ((await saveTaxCenter()) === false) { showToast('⚠ Could not save subscription', 'err'); return false; }
    renderTaxCenter();
    showToast(`✓ Added ${created.desc} to subscriptions`);
    return true;
  }

  const sub = _tcFindRecurring(sug.subId);
  if (!sub) { showToast('⚠ Subscription not found', 'err'); return false; }

  if (sug.kind === 'price-change' || sug.kind === 'price-drift') {
    const { effectiveFrom, newAmount, note } = sug.payload || {};
    const patch = priceChangeFrom(sub, effectiveFrom, newAmount);
    if (!patch) { showToast('⚠ Could not build price change', 'err'); return false; }
    if (patch.rateChanges && note) {
      patch.rateChanges = patch.rateChanges.map(r => (r.effectiveFrom === effectiveFrom ? { ...r, note } : r));
    }
    const prevAmount = sub.amount;
    const prevRates = sub.rateChanges;
    Object.assign(sub, patch);
    if ((await saveTaxCenter()) === false) {
      sub.amount = prevAmount; sub.rateChanges = prevRates;
      showToast('⚠ Could not save price update', 'err');
      return false;
    }
    renderTaxCenter();
    showToast(`✓ ${sub.desc} updated to ${fmt(newAmount, sub.currency || 'CAD')}`);
    return true;
  }

  if (sug.kind === 'stop') {
    const prev = sub.paused;
    sub.paused = true;
    if ((await saveTaxCenter()) === false) {
      sub.paused = prev;
      showToast('⚠ Could not pause subscription', 'err');
      return false;
    }
    renderTaxCenter();
    showToast(`⏸ ${sub.desc} paused`);
    return true;
  }

  if (sug.kind === 'resume') {
    if (sub.endDate) {
      const prevEnd = sub.endDate;
      sub.endDate = '';
      if (!sub.paused) {
        processRecurringExpenses();
        if ((await saveTaxCenter()) === false) {
          sub.endDate = prevEnd;
          showToast('⚠ Could not resume subscription', 'err');
          return false;
        }
        renderTaxCenter();
        showToast(`▶ ${sub.desc} resumed`);
        return true;
      }
    }
    await toggleRecurringPause(sub.id);
    return true;
  }

  if (sug.kind === 'day-shift') {
    if (sug.payload?.canAutoApply && Array.isArray(sug.payload.rateChanges)) {
      const prev = sub.rateChanges;
      sub.rateChanges = sug.payload.rateChanges;
      if ((await saveTaxCenter()) === false) {
        sub.rateChanges = prev;
        showToast('⚠ Could not save the new charge day', 'err');
        return false;
      }
      renderTaxCenter();
      showToast(`✓ ${sub.desc} now charges on ${ordinalDay(sug.payload.day)}, from ${sug.payload.nextDate}`);
    } else {
      openRecurringEditor(sub.id);
      return false;
    }
    return true;
  }

  if (sug.kind === 'cadence') {
    openRecurringEditor(sub.id);
    showToast(`Check the cadence and amount for ${sub.desc}`);
  }
  return false;
}

/** Stop showing one suggestion. True when that is saved. */
async function dismissSubscriptionIdea(id) {
  const sug = _tcFindSuggestion(id);
  if (!sug) return false;
  await loadTaxCenter();
  if (sug.kind === 'new-subscription') {
    if (!TAX_CENTER.settings) TAX_CENTER.settings = {};
    const prev = TAX_CENTER.settings.dismissedRecurringSeries;
    TAX_CENTER.settings.dismissedRecurringSeries = { ...(prev || {}), [sug.fingerprint]: Date.now() };
    if ((await saveTaxCenter()) === false) {
      TAX_CENTER.settings.dismissedRecurringSeries = prev;
      showToast('⚠ Could not save dismissal', 'err');
      return false;
    }
    renderTaxCenter();
    return true;
  }
  const sub = _tcFindRecurring(sug.subId);
  if (!sub) return false;
  const prev = sub.suggestionDismissals;
  const prevDay = sub.dayHintDismissed;
  sub.suggestionDismissals = { ...(prev || {}), [sug.fingerprint]: Date.now() };
  if (sug.kind === 'day-shift' && sug.payload?.day) sub.dayHintDismissed = Number(sug.payload.day);
  if ((await saveTaxCenter()) === false) {
    sub.suggestionDismissals = prev;
    sub.dayHintDismissed = prevDay;
    showToast('⚠ Could not save dismissal', 'err');
    return false;
  }
  renderTaxCenter();
  return true;
}

/** Put back something the app changed on a subscription by itself. True when it is saved. */
async function undoSubscriptionChange(entryId) {
  if (!entryId) return false;
  await loadTaxCenter({ ratesInBackground: true });
  const res = undoSubscriptionLogEntry({
    entryId,
    subscriptions: TAX_CENTER.recurring || [],
    expenses: TAX_CENTER.businessExpenses || [],
    subscriptionLog: TAX_CENTER.subscriptionLog || [],
    baseCurrency: TAX_CENTER.settings?.baseCurrency || 'CAD',
    fxRates: _fxRateCache,
  });
  if (!res?.ok) return false;
  const prevRecurring = TAX_CENTER.recurring;
  const prevExpenses = TAX_CENTER.businessExpenses;
  const prevLog = TAX_CENTER.subscriptionLog;
  TAX_CENTER.recurring = res.subscriptions;
  TAX_CENTER.businessExpenses = res.expenses;
  TAX_CENTER.subscriptionLog = res.subscriptionLog;
  if ((await saveTaxCenter()) === false) {
    TAX_CENTER.recurring = prevRecurring;
    TAX_CENTER.businessExpenses = prevExpenses;
    TAX_CENTER.subscriptionLog = prevLog;
    showToast('⚠ Could not save undo', 'err');
    return false;
  }
  await _tcPersistBankUpdates({ releaseIds: res.bankReleaseIds });
  if (typeof calculateFinancials === 'function') calculateFinancials();
  renderTaxCenter();
  showToast(`↩ Undid automatic adjustment on ${res.entry?.subName || 'subscription'}`);
  return true;
}

/** Forget the bank words and email senders a subscription has learned. True when it is saved. */
async function forgetSubscriptionLinks(subId) {
  if (!subId) return false;
  await loadTaxCenter({ ratesInBackground: true });
  const sub = _tcFindRecurring(subId);
  if (!sub) return false;
  const prevBankMatch = sub.bankMatch;
  const prevSenders = sub.receiptSenders;
  delete sub.bankMatch;
  delete sub.receiptSenders;
  if ((await saveTaxCenter()) === false) {
    if (prevBankMatch !== undefined) sub.bankMatch = prevBankMatch;
    if (prevSenders !== undefined) sub.receiptSenders = prevSenders;
    showToast('⚠ Could not clear learned links', 'err');
    return false;
  }
  _tcRenderRecurringSignals(sub);
  _tcRenderRecurringSubscriptions();
  showToast('Cleared learned bank & email links');
  return true;
}

function _tcWireRecurringSuggestionActions() {
  if (registeredActions().includes('tc.rec.apply')) return;
  registerActions({
    'tc.rec.toggleMore': () => {
      _tcRecSugExpanded = !_tcRecSugExpanded;
      _tcRenderRecurringSubscriptions();
    },
    'tc.rec.apply': (el) => applySubscriptionIdea(el.dataset.sugId),
    'tc.rec.secondary': (el) => {
      const sug = _tcFindSuggestion(el.dataset.sugId);
      if (!sug) return;
      if (sug.kind === 'price-change' || sug.kind === 'price-drift') {
        openRecurringEditor(sug.subId, 'rates', {
          date: sug.payload?.effectiveFrom || '',
          amount: sug.payload?.newAmount || '',
          note: sug.payload?.note || '',
        });
        return;
      }
      if (sug.kind === 'stop') {
        void (async () => {
          await loadTaxCenter();
          const sub = _tcFindRecurring(sug.subId);
          if (!sub) return;
          const prev = sub.endDate;
          sub.endDate = sug.payload?.lastConfirmedDate || today();
          if ((await saveTaxCenter()) === false) {
            sub.endDate = prev;
            showToast('⚠ Could not save end date', 'err');
            return;
          }
          renderTaxCenter();
          showToast(`✓ ${sub.desc} ended on ${sub.endDate}`);
        })();
      }
    },
    'tc.rec.dismiss': (el) => dismissSubscriptionIdea(el.dataset.sugId),
    'tc.rec.preview': () => updateRecurringPreview(),
    'tc.rec.checkNow': async () => {
      if (_tcMonitorBusy) return;
      _tcMonitorBusy = true;
      _tcRenderRecurringSubscriptions();
      let res = null;
      let rec = null;
      try {
        if (!TAX_CENTER._preview) await loadTaxCenter({ ratesInBackground: true });
        res = await checkSubscriptionsLive({ force: true, syncBanks: true });
        rec = res ? res.reconciled : await reconcileSubscriptionsLive({ force: true });
        if (!res && rec && rec.saved !== false) {
          try {
            const prev = readSubscriptionMonitorState();
            localStorage.setItem('lm-sub-monitor-state', JSON.stringify({
              ...prev,
              lastCheckedAt: Date.now(),
              sources: [...new Set(['ledger', ...(Array.isArray(prev?.sources) ? prev.sources : [])])],
              lastError: '',
              lastAutoCount: Array.isArray(rec?.newLogs) ? rec.newLogs.length : 0,
            }));
          } catch (_) { /* ignore */ }
        }
      } finally {
        _tcMonitorBusy = false;
        _tcRenderRecurringSubscriptions();
      }
      const count = rec?.newLogs?.length || 0;
      const linked = rec?.linkedBankCount || 0;
      const bankErr = res?.bankError || '';
      if (rec?.saved === false) {
        showToast('⚠ Checked live, but could not save updates', 'err');
      } else if (bankErr && !count && !linked) {
        showToast(`⚠ Checked receipts & ledger · ${bankErr}`, 'warn', 4500);
      } else if (count > 0) {
        showToast(`✓ Checked live · ${count} automatic update${count === 1 ? '' : 's'} applied`);
      } else if (linked > 0 || res?.bankAdded > 0) {
        showToast('✓ Checked live · verified recent bank charges');
      } else {
        showToast('✓ Checked live · all subscriptions up to date');
      }
    },
    'tc.rec.undoLog': (el) => undoSubscriptionChange(el.dataset.logId),
    'tc.rec.ackLog': async (el) => {
      const entryId = el.dataset.logId;
      if (!entryId) return;
      await loadTaxCenter({ ratesInBackground: true });
      const list = Array.isArray(TAX_CENTER.subscriptionLog) ? TAX_CENTER.subscriptionLog : [];
      const entry = list.find(e => e && String(e.id) === String(entryId));
      if (!entry || entry.acknowledged) return;
      const prevAck = entry.acknowledged;
      entry.acknowledged = true;
      if ((await saveTaxCenter()) === false) {
        entry.acknowledged = prevAck;
        showToast('⚠ Could not save confirmation', 'err');
        return;
      }
      _tcRenderRecurringSubscriptions();
    },
    'tc.rec.toggleLogHistory': () => {
      _tcLogHistoryExpanded = !_tcLogHistoryExpanded;
      _tcRenderRecurringSubscriptions();
    },
    'tc.rec.clearSignals': (el) => forgetSubscriptionLinks(el.dataset.subId),
  });
}

function _tcBuildSuggestions(subs, now) {
  return buildSubscriptionSuggestions({
    subscriptions: subs,
    expenses: TAX_CENTER.businessExpenses || [],
    bankData: _tcGetBankCheckData(),
    receiptDrafts: getWaitingReceiptDrafts(),
    dismissedSeries: TAX_CENTER.settings?.dismissedRecurringSeries || {},
    now,
  });
}
/** What the app suggests about the subscriptions right now, whether or not their panel is drawn. */
function subscriptionIdeas() {
  _tcRecurringSuggestions = _tcBuildSuggestions(TAX_CENTER.recurring || [], new Date()).suggestions || [];
  return _tcRecurringSuggestions;
}

function _tcRenderRecurringSuggestions(result) {
  const el = $('tc-recurring-suggestions');
  if (!el) return;
  const list = result?.suggestions || [];
  _tcRecurringSuggestions = list;
  if (!list.length) {
    el.hidden = true;
    el.innerHTML = '';
    return;
  }

  const limit = _tcRecSugExpanded ? list.length : 3;
  const visible = list.slice(0, limit);
  const extra = list.length - visible.length;
  const coverageNote = result.bankCoverageDate
    ? `From bank checks through ${escapeHtml(result.bankCoverageDate)} and attached receipts`
    : 'From attached receipts and ledger history';

  el.innerHTML = `
    <div class="rec-sug-head">
      <div class="rec-sug-head-left">
        <span class="rec-sug-title">Suggested adjustments</span>
        <span class="pill gold">${list.length}</span>
        <span class="rec-sug-cov">${coverageNote}</span>
      </div>
      ${list.length > 3 ? `<button type="button" class="rec-charge-link" data-action="tc.rec.toggleMore">${_tcRecSugExpanded ? 'Show fewer' : `Show ${extra} more →`}</button>` : ''}
    </div>
    <div class="rec-sug-list">
      ${visible.map(sug => `
        <div class="rec-sug-item is-${escapeHtml(sug.kind)}">
          <div class="rec-sug-main">
            <div class="rec-sug-top">
              <span class="pill ${escapeHtml(sug.pillTone)}">${escapeHtml(sug.pillGlyph)} ${escapeHtml(sug.pillLabel)}</span>
              <strong class="rec-sug-name">${escapeHtml(sug.title)}</strong>
            </div>
            <div class="rec-sug-detail">${escapeHtml(sug.detail)}</div>
          </div>
          <div class="rec-sug-actions">
            <button type="button" class="btn sm ${sug.kind === 'resume' || sug.kind === 'price-change' || sug.kind === 'new-subscription' ? 'gold' : ''}" data-action="tc.rec.apply" data-sug-id="${escapeHtml(sug.id)}">${escapeHtml(sug.primaryLabel)}</button>
            ${sug.secondaryLabel ? `<button type="button" class="btn sm" data-action="tc.rec.secondary" data-sug-id="${escapeHtml(sug.id)}">${escapeHtml(sug.secondaryLabel)}</button>` : ''}
            <button type="button" class="btn sm" data-action="tc.rec.dismiss" data-sug-id="${escapeHtml(sug.id)}" aria-label="Dismiss suggestion for ${escapeHtml(sug.title)}">Dismiss</button>
          </div>
        </div>
      `).join('')}
    </div>`;
  el.hidden = false;
}

/**
 * A note above the subscriptions when a receipt was filed on its own for a
 * charge a subscription already counts, so that cost is in the books twice.
 * The pairs themselves are settled one at a time in the Review inbox.
 */
function _tcRenderSubscriptionDoublesNote(subs) {
  const el = $('tc-recurring-doubles');
  if (!el) return;
  const doubles = subs.length && !_tcDoublesNoteClosed ? findSubscriptionDoubles(subs, TAX_CENTER.businessExpenses || []) : [];
  if (!doubles.length) { el.hidden = true; el.innerHTML = ''; return; }
  const n = doubles.length;
  el.innerHTML = `<div class="rec-alert-inner">
      <span class="rec-alert-icon" aria-hidden="true">📑</span>
      <div class="rec-alert-text"><strong>${n === 1 ? 'One cost looks' : `${n} costs look`} counted twice.</strong>
        A receipt was filed as its own expense for a charge a subscription already counts.</div>
      <button type="button" class="btn sm gold" ${on.click('tcReviewSubscriptionDoubles')}>Review ${n === 1 ? 'it' : 'them'}</button>
      <button class="card-x" type="button" ${on.click('tcCloseSubscriptionDoublesNote')} aria-label="Close this note"
        title="Close for now — ${n === 1 ? 'it stays' : 'they stay'} in the Review inbox, and this note comes back next time the app opens">✕</button>
    </div>`;
  el.hidden = false;
}

/** Open the Review inbox on the first of those pairs. */
function tcReviewSubscriptionDoubles() {
  const first = findSubscriptionDoubles(TAX_CENTER.recurring || [], TAX_CENTER.businessExpenses || [])[0];
  openReviewInbox({ filter: 'receipt', key: first ? doubleKey(first.expense) : '' });
}

function tcCloseSubscriptionDoublesNote() {
  _tcDoublesNoteClosed = true;
  _tcRenderSubscriptionDoublesNote(TAX_CENTER.recurring || []);
}

/**
 * Move a subscription's charge day to the one its receipts show, from the next
 * charge on. Posted charges keep their dates; the move is recorded as a dated
 * change, the same as one made in the editor.
 */
async function tcMoveRecurringDay(id, day) {
  await loadTaxCenter();
  const sub = _tcFindRecurring(id);
  const hint = sub ? receiptDayHint(sub, TAX_CENTER.businessExpenses || []) : null;
  if (!hint || hint.day !== Number(day)) { showToast('That suggestion no longer applies.', 'warn'); renderTaxCenter(); return; }
  const previous = sub.rateChanges;
  sub.rateChanges = hint.rateChanges;
  if ((await saveTaxCenter()) === false) {
    sub.rateChanges = previous;
    showToast('⚠ Could not save the new charge day', 'err');
    return;
  }
  renderTaxCenter();
  showToast(`✓ ${sub.desc} now charges on ${ordinalDay(hint.day)}, from ${hint.nextDate}`);
}

/** Leave the charge day where it is; the suggestion for this day stops showing. */
async function tcKeepRecurringDay(id, day) {
  await loadTaxCenter();
  const sub = _tcFindRecurring(id);
  if (!sub) return false;
  const previous = sub.dayHintDismissed;
  sub.dayHintDismissed = Number(day);
  if ((await saveTaxCenter()) === false) {
    sub.dayHintDismissed = previous;
    showToast('⚠ Could not save that', 'err');
    return false;
  }
  renderTaxCenter();
  return true;
}

export {
  _tcBuildSuggestions, _tcRenderRecurringLog, _tcRenderRecurringMonitorBar, _tcRenderRecurringSignals,
  _tcRenderRecurringSuggestions, _tcRenderSubscriptionDoublesNote, _tcWireRecurringSuggestionActions,
  applySubscriptionIdea, dismissSubscriptionIdea, forgetSubscriptionLinks, openSubscriptionFromElsewhere,
  reconcileSubscriptionsLive, subscriptionIdeas, tcCloseSubscriptionDoublesNote, tcKeepRecurringDay,
  tcMoveRecurringDay, tcOpenSubscriptionsFromAlert, tcReviewSubscriptionDoubles, undoSubscriptionChange,
};
