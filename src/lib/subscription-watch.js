// Live background monitoring for Tax Centre → Recurring Subscriptions.
//
// Keeps subscriptions verified and adjusted automatically without waiting for
// the owner to open Bank Check first:
//   1. When connected Plaid banks are configured and due (every 3 hours, or on
//      "Check now"), fetches new transactions into Bank Check storage so
//      verified charges and price changes are seen promptly.
//   2. Triggers live subscription reconciliation against bank charges and Gmail
//      receipts, applying safe adjustments for `auto` subscriptions and raising
//      one notification card when changes land.

import { plaidCall, syncBank } from './bank-link-client.js';
import { BANK_LOCAL_KEY, mergeLines } from './bank-match.js';
import { forgetGone } from './bank-ledger.js';
import { loadBankCloud, saveBankCloud } from './bank-store.js';
import { mergeBankData } from './bank-sort.js';
import { bankHealthAlert, banksNeedingYou, bankWantsLogin } from './bank-health.js';
import { dismissAppAlert, pushAppAlert } from './app-alert.js';
import { integrationBackoffMs, noteIntegrationFailure, noteIntegrationSuccess } from './integration-watch.js';
import { browserWatchState, dueForCheck, effectiveInterval, startWatch } from './watch-schedule.js';

export const SUB_MONITOR_INTERVAL_MS = 3 * 60 * 60 * 1000;
const SUB_MONITOR_TICK_MS = 30 * 60 * 1000;
const SUB_MONITOR_STATE_KEY = 'lm-sub-monitor-state';
const MAX_LINES = 3000;

let deps = null;
let busy = false;
let started = false;

function readLocalJson(key) {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || 'null');
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_) {
    return null;
  }
}

function writeLocalJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (_) { /* private mode or quota full */ }
}

/** Last recorded live monitoring status on this device. */
export function readSubscriptionMonitorState() {
  return readLocalJson(SUB_MONITOR_STATE_KEY) || {
    lastCheckedAt: 0,
    lastBankSyncAt: 0,
    sources: [],
    lastError: '',
    lastAutoCount: 0,
    bankConfigured: false,
  };
}

function writeSubscriptionMonitorState(state) {
  writeLocalJson(SUB_MONITOR_STATE_KEY, state);
}

function cleanBankObject(saved) {
  const obj = value => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  return {
    lines: Array.isArray(saved?.lines) ? saved.lines.slice(0, MAX_LINES) : [],
    links: obj(saved?.links),
    linkTimes: obj(saved?.linkTimes),
    answers: obj(saved?.answers),
    who: obj(saved?.who),
    rules: Array.isArray(saved?.rules) ? saved.rules.slice(0, 500) : [],
    cursors: obj(saved?.cursors),
    gone: obj(saved?.gone),
    ai: obj(saved?.ai),
    combos: obj(saved?.combos),
    parts: obj(saved?.parts),
    refunds: obj(saved?.refunds),
    recon: obj(saved?.recon),
    prefs: obj(saved?.prefs),
  };
}

/**
 * Quietly pull new transactions from connected Plaid banks into Bank Check
 * storage so live subscription monitoring sees fresh charges automatically.
 */
export async function syncConnectedBanksInBackground({
  endpoint = '',
  idToken = '',
  uid = '',
  loadSetting = null,
  saveSetting = null,
  now = Date.now(),
} = {}) {
  if (!endpoint || !uid) {
    return { synced: false, configured: false, added: 0, needsLogin: [], data: null };
  }
  const status = await plaidCall({ endpoint, idToken, op: 'status' });
  const items = Array.isArray(status?.items) ? status.items : [];
  if (!status?.configured || !items.length) {
    return { synced: false, configured: !!status?.configured, added: 0, needsLogin: [], data: null };
  }

  const localKey = `${BANK_LOCAL_KEY}:${uid}`;
  let data = cleanBankObject(readLocalJson(localKey));
  if (typeof loadSetting === 'function') {
    try {
      const remote = await loadBankCloud(loadSetting);
      if (remote && typeof remote === 'object') {
        data = cleanBankObject(mergeBankData(cleanBankObject(remote), data));
      }
    } catch (_) { /* offline or unreadable cloud copy: keep local */ }
  }

  const needs = banksNeedingYou(items, now);
  const needsById = new Set(needs.filter(n => n.kind === 'login').map(n => n.itemId));
  const beforeCount = data.lines.length;
  let mutated = false;
  const loginNeeded = [...needs];

  for (const item of items) {
    if (!item?.itemId || item.needsLogin || needsById.has(item.itemId)) continue;
    let got;
    try {
      got = await syncBank({
        endpoint,
        idToken,
        item,
        cursor: data.cursors[item.itemId] || '',
        lines: data.lines,
      });
    } catch (error) {
      if (!bankWantsLogin(error)) throw error;
      loginNeeded.push({
        itemId: item.itemId,
        institution: String(item.institution || '').trim() || 'Your bank',
        kind: 'login',
        days: 0,
        code: '',
      });
      continue;
    }

    const prevCursor = data.cursors[item.itemId] || '';
    const prevGoneCount = Object.keys(data.gone || {}).length;
    data.lines = mergeLines([], got.lines).slice(0, MAX_LINES);
    data.gone = forgetGone(data.gone, got.gone, now);
    data.cursors[item.itemId] = got.cursor;
    if (got.cursor !== prevCursor || data.lines.length !== beforeCount || Object.keys(data.gone).length !== prevGoneCount || got.lines.length > 0) {
      mutated = true;
    }
  }

  if (loginNeeded.length) {
    const card = bankHealthAlert(loginNeeded);
    if (card) pushAppAlert(card);
  } else {
    dismissAppAlert('bank-health');
  }

  const added = Math.max(0, data.lines.length - beforeCount);
  if (mutated) {
    writeLocalJson(localKey, data);
    if (typeof saveSetting === 'function') {
      await saveBankCloud(data, saveSetting).catch(() => false);
    }
  }

  return { synced: true, configured: true, added, needsLogin: loginNeeded, data };
}

/**
 * Run one live subscription check pass: optionally syncs connected Plaid banks
 * when due or forced, reconciles active subscriptions, and records status.
 */
export async function checkSubscriptionsLive({ force = false, syncBanks = true, now = Date.now() } = {}) {
  if (!deps || !deps.publisher?.() || busy) return null;
  const { online, visible } = browserWatchState();
  if (!force && !visible) return null;
  if (!force && typeof deps.ready === 'function' && !deps.ready()) return null;

  const prevState = readSubscriptionMonitorState();
  if (!force && (now - Number(prevState.lastCheckedAt || 0)) < SUB_MONITOR_TICK_MS) return null;

  busy = true;
  const endpoint = deps.service?.() || '';
  const configured = !!endpoint;
  const uid = deps.user?.()?.uid || '';

  let bankSyncAt = Number(prevState.lastBankSyncAt) || 0;
  let bankConfigured = !!prevState.bankConfigured;
  let bankError = '';
  let bankResult = null;

  try {
    const bankDue = syncBanks && configured && online && (force || dueForCheck({
      lastCheckedAt: bankSyncAt,
      now,
      intervalMs: effectiveInterval(SUB_MONITOR_INTERVAL_MS, integrationBackoffMs('bank', SUB_MONITOR_INTERVAL_MS)),
      online,
      configured,
      visible: force ? true : visible,
      busy: false,
    }));

    if (bankDue && uid) {
      try {
        const idToken = await deps.user?.()?.getIdToken?.();
        bankResult = await syncConnectedBanksInBackground({
          endpoint,
          idToken,
          uid,
          loadSetting: deps.loadSetting,
          saveSetting: deps.saveSetting,
          now,
        });
        if (bankResult.synced) {
          bankSyncAt = now;
          bankConfigured = true;
          noteIntegrationSuccess('bank');
          if (bankResult.data) deps.onBankDataSynced?.(bankResult.data);
        } else {
          bankConfigured = !!bankResult.configured;
        }
      } catch (err) {
        noteIntegrationFailure('bank', err, { online, configured });
        bankError = String(err?.message || 'Bank sync unavailable right now.');
      }
    }

    const rec = await deps.reconcileSubscriptions?.({
      syncBanks: !!bankResult?.synced,
      force,
      now,
      freshBankData: bankResult?.data || null,
    });

    const sources = ['ledger'];
    if (bankConfigured || bankResult?.synced || (prevState.sources || []).includes('bank')) {
      sources.unshift('bank');
    }
    if (configured) sources.push('gmail');

    const nextState = {
      lastCheckedAt: now,
      lastBankSyncAt: bankSyncAt,
      sources: [...new Set(sources)],
      lastError: bankError,
      lastAutoCount: Array.isArray(rec?.newLogs) ? rec.newLogs.length : 0,
      bankConfigured,
    };
    writeSubscriptionMonitorState(nextState);
    deps.onStateChange?.(nextState, rec || null);
    return {
      ok: true,
      bankSynced: !!bankResult?.synced,
      bankAdded: Number(bankResult?.added || 0),
      bankError,
      reconciled: rec || null,
    };
  } finally {
    busy = false;
  }
}

/** Start the repeating live subscription monitor once. */
export function startSubscriptionMonitorWatch(dependencies) {
  deps = dependencies;
  if (started || typeof window === 'undefined') return;
  started = true;
  startWatch(() => { checkSubscriptionsLive({ force: false, syncBanks: true }); }, { intervalMs: SUB_MONITOR_TICK_MS });
}

/** For tests: forget started state and clear dependency hooks. */
export function _resetSubscriptionMonitorWatch() {
  deps = null;
  busy = false;
  started = false;
}
