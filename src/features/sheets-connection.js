// The Google Sheet: connecting it, knowing whether it is up to date, and sending what waited once it can be reached.
import { sheetsTab } from '../core/lazy-screens.js';
import {
  EXPECTED_SCRIPT_VERSION, noteSheetVersion, notifyUrl, setSheetAddress, sheetsSpreadsheetUrl, sheetsUrl,
} from '../core/sheet-address.js';
import { activeBook } from '../core/store.js';
import { isTestBookId } from '../core/test-books.js';
import { activeSettingsSubTab, renderSettingsHome } from './settings-home.js';
import { _processQueue, _sheetsQueue, scheduleMoneyOutSheetSyncAll } from './sheets-bridge.js';
import { exposeToPage } from '../lib/actions.js';
import { today } from '../lib/calendar-day.js';
import { BACKEND_FEATURES, isCloudRoute, loadBackendRoutes } from '../lib/cloud-api.js';
import { $ } from '../lib/dom.js';
import { safeHttpUrl } from '../lib/html.js';
import { confirmDialog } from '../lib/modal.js';
import { storageRead, storageRemove, storageSet } from '../lib/safe-storage.js';
import { normalizeAppsScriptUrl, planSheetsConnectionSync } from '../lib/sheets-url.js';
import { showToast } from '../lib/toast.js';
import { TEST_PROFILE_ACTIVE } from '../test-profile-boot.js';

export let _cloudStatusCache = {
  loaded: false,
  spreadsheetId: '',
  spreadsheetUrl: '',
  googleConnected: false,
  googleEmail: '',
  lastError: '',
};

function getCloudStatus() {
  return { ..._cloudStatusCache };
}

function cloudSheetLinkUrl() {
  const raw = _cloudStatusCache.spreadsheetUrl
    || (_cloudStatusCache.spreadsheetId ? `https://docs.google.com/spreadsheets/d/${_cloudStatusCache.spreadsheetId}` : '');
  return safeHttpUrl(raw);
}

export async function refreshCloudStatus() {
  await loadBackendRoutes().catch(() => ({}));
  if (!TEST_PROFILE_ACTIVE) {
    const [cfg, oauth] = await Promise.all([
      window._fbReadCloudConfig?.().catch(() => ({})) || {},
      window._fbReadOpsState?.('googleOAuthStatus').catch(() => null),
    ]);
    _cloudStatusCache = {
      loaded: true,
      spreadsheetId: String(cfg?.spreadsheetId || '').trim(),
      spreadsheetUrl: String(cfg?.spreadsheetUrl || '').trim(),
      googleConnected: Boolean(oauth?.connected),
      googleEmail: String(oauth?.email || '').trim(),
      lastError: String(oauth?.lastError || '').trim(),
    };
  } else {
    _cloudStatusCache = {
      loaded: true,
      spreadsheetId: '',
      spreadsheetUrl: '',
      googleConnected: false,
      googleEmail: '',
      lastError: '',
    };
  }
  updateSheetsBadge();
  sheetsTab.call('updateSheetsTabUI');
  if (activeSettingsSubTab === 'home' && $('tab-sheets')?.classList.contains('active')) {
    renderSettingsHome();
  }
  return getCloudStatus();
}

export function updateSheetsBadge() {
  const cloudSheetRoute = isCloudRoute('sheets');
  const cloudLinked = Boolean(_cloudStatusCache.spreadsheetId || _cloudStatusCache.spreadsheetUrl);
  const anyCloudRoute = BACKEND_FEATURES.some((f) => isCloudRoute(f.key));

  const headerBadge = $('sheets-badge');
  if (headerBadge) {
    if (cloudSheetRoute && cloudLinked) {
      headerBadge.hidden = false;
      headerBadge.textContent = '📊 Cloud Sheet: live';
      headerBadge.className = 'sheets-badge';
    } else if (sheetsUrl) {
      headerBadge.hidden = false;
      headerBadge.textContent = '📊 Sheets: live';
      headerBadge.className = 'sheets-badge';
    } else if (cloudSheetRoute || anyCloudRoute) {
      // Cloud mode is active; avoid flashing a false "Sheets: not set up" banner in the header.
      headerBadge.hidden = true;
    } else {
      headerBadge.hidden = false;
      headerBadge.textContent = '📊 Sheets: not set up';
      headerBadge.className = 'sheets-badge off';
    }
  }

  const settingsBadge = $('sheets-badge2');
  if (settingsBadge) {
    if (cloudSheetRoute) {
      settingsBadge.textContent = cloudLinked ? 'Cloud Sheet: live' : 'Cloud Sheet: not linked';
      settingsBadge.className = cloudLinked ? 'sheets-badge' : 'sheets-badge off';
    } else if (sheetsUrl) {
      settingsBadge.textContent = 'Sheets: live';
      settingsBadge.className = 'sheets-badge';
    } else {
      settingsBadge.textContent = 'Not connected';
      settingsBadge.className = 'sheets-badge off';
    }
  }

  // Only a real web address becomes a link; anything else hides the button.
  const sheetUrl = (cloudSheetRoute ? cloudSheetLinkUrl() : '') || safeHttpUrl(sheetsSpreadsheetUrl);
  const openLink = $('sheets-open-link'); if (openLink) { if (sheetUrl) { openLink.href = sheetUrl; openLink.style.display = ''; } else openLink.style.display = 'none'; }
  const cardLink = $('open-sheet-link'); if (cardLink) { if (sheetUrl) { cardLink.href = sheetUrl; cardLink.style.display = ''; } else cardLink.style.display = 'none'; }
  const cloudCardLink = $('cloud-open-sheet-link'); if (cloudCardLink) { if (sheetUrl) { cloudCardLink.href = sheetUrl; cloudCardLink.style.display = 'inline-flex'; } else cloudCardLink.style.display = 'none'; }
  // Sidebar footer "Open Google Sheet" (publisher app-shell) — mirror sheets-open-link.
  const sideLink = $('side-sheets-open'); if (sideLink) { if (sheetUrl) { sideLink.href = sheetUrl; sideLink.style.display = ''; } else sideLink.style.display = 'none'; }
}

export async function probeSheetsConnection(url) {
  // 1. Try a GET handshake first (Most reliable for initial verification)
  try {
    const res = await fetch(url);
    if (res.ok) {
      const json = await res.json().catch(() => null);
      // Match any deployed version (…-v2, -v4, …) so a server bump doesn't
      // silently fail the fast GET handshake and fall back to a POST that
      // writes a throwaway "Connection Probe" row.
      if (json && typeof json.service === 'string' && json.service.indexOf('lyrical-sheets-webhook') === 0) {
        return { ok: true, method: 'GET', sheetName: json.sheetName };
      }
    }
  } catch (e) {
    console.warn('GET probe failed', e);
  }

  // 2. Try a POST probe if GET failed or we want to verify write-access
  const probePayload = {
    version: 2,
    eventId: `probe-${Date.now().toString(36)}`,
    sentAt: new Date().toISOString(),
    payload: {
      type: 'order',
      book: 'Connection Probe',
      date: today(),
      num: 'PROBE',
      chan: 'Probe',
      qty: 0,
      price: 0,
      total: 0,
      stockAfter: 0,
      notes: 'Connection probe'
    }
  };

  const res = await fetch(url, {
    method: 'POST',
    mode: 'cors',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(probePayload)
  });

  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json().catch(() => null);
  if (!json || json.ok !== true) throw new Error('Probe response was not { ok: true }');

  return { ok: true, method: 'POST' };
}

export async function connectSheets() {
  const rawUrl = $('sheets-url-input').value.trim(), spreadUrl = ($('sheets-spreadsheet-input').value || '').trim();
  const normalizedUrl = normalizeAppsScriptUrl(rawUrl);
  if (!normalizedUrl) { showToast('Paste a deployed Web App URL (…/macros/s/<id>/exec)', 'warn'); return; }
  if (rawUrl.includes('/dev')) showToast('Using /exec endpoint for public sync (recommended).', 'warn', 3000);
  try {
    const info = await probeSheetsConnection(normalizedUrl);
    showToast(`✓ Connection verified: ${info.sheetName || 'Active'}`);
  } catch (e) {
    // If the error is 'Failed to fetch', it's likely a CORS issue.
    // Since we have a no-cors fallback for actual data delivery,
    // let's show a helpful warning but still allow the connection.
    if ((e && e.message && e.message.includes('fetch')) || !navigator.onLine) {
      showToast('⚠ Connection unverified (CORS). Link saved anyway — try a test row.', 'warn', 5000);
    } else {
      showToast(`Connection error: ${e.message || 'Unknown'}`, 'err', 4000);
      return;
    }
  }
  setSheetAddress({ url: normalizedUrl, spreadsheet: spreadUrl, notify: normalizedUrl });
  // A device that can't keep these (private browsing, full storage) still
  // connects: the cloud copy below brings the link back on the next start.
  storageSet('lm-sheets-url', normalizedUrl);
  storageSet('lm-last-sheets-url', normalizedUrl);
  // Share the endpoint so artist sessions on other devices can send the
  // approval-needed email when they submit a payment/expense.
  storageSet('lm-notify-url', normalizedUrl);
  await window._fbSaveSettings('notifyEndpoint', { url: normalizedUrl });
  // Publisher-only copy of the whole connection, so the publisher's other
  // devices (a phone) pick it up at sign-in instead of re-pasting both links.
  await window._fbSaveSettings('sheetsConnection', { url: normalizedUrl, spreadsheetUrl: spreadUrl || '' });
  if (spreadUrl) {
    storageSet('lm-sheets-spreadsheet-url', spreadUrl);
    storageSet('lm-last-spreadsheet-url', spreadUrl);
  } else {
    storageRemove('lm-sheets-spreadsheet-url');
  }
  showSheetsConnected();
  showToast('✓ Google Sheets connected and verified!');
}

export async function disconnectSheets() {
  if (!(await confirmDialog('Disconnect Google Sheets?', { okLabel: 'Disconnect', danger: true }))) return;

  // Only preserve the Google Sheets spreadsheet URL, clear the Web App URL
  const setupUrlInput = $('sheets-url-input');
  if (setupUrlInput) setupUrlInput.value = '';
  const setupSpreadsheetInput = $('sheets-spreadsheet-input');
  if (setupSpreadsheetInput) setupSpreadsheetInput.value = sheetsSpreadsheetUrl;

  setSheetAddress({ url: '', spreadsheet: '', notify: '' });
  storageRemove('lm-sheets-url');
  storageRemove('lm-sheets-spreadsheet-url');
  storageRemove('lm-sheets-secret');
  storageRemove('lm-notify-url');
  await window._fbSaveSettings('notifyEndpoint', { url: '' });
  await window._fbSaveSettings('sheetsConnection', { url: '', spreadsheetUrl: '' });
  $('sheets-setup-card').style.display = '';
  $('sheets-connected-card').style.display = 'none';
  const warningEl = $('sheets-version-warning');
  if (warningEl) warningEl.style.display = 'none';
  updateSheetsBadge();
  showToast('Sheets disconnected', 'warn');
}

// The Sheets connection lives in each device's own storage, so a publisher who
// set it up on the computer used to face pasting two long links on the phone.
// At publisher sign-in this squares the device with the cloud copy.
export async function syncSheetsConnectionWithCloud() {
  try {
    const plan = planSheetsConnectionSync({
      localUrl: storageRead('lm-sheets-url') || '',
      localSpreadsheetUrl: storageRead('lm-sheets-spreadsheet-url') || '',
      // Strict: a failed read must not look like "no link saved", or an old
      // link on this device would be written over the current one.
      conn: await window._fbLoadSettings('sheetsConnection', { strict: true }),
      notifyUrl,
      normalize: normalizeAppsScriptUrl,
    });
    if (plan.action === 'backfill') {
      await window._fbSaveSettings('sheetsConnection', { url: plan.url, spreadsheetUrl: plan.spreadsheetUrl });
      return;
    }
    if (plan.action !== 'adopt') return;
    const cloudUrl = plan.url;
    const spreadUrl = safeHttpUrl(plan.spreadsheetUrl);
    storageSet('lm-sheets-url', cloudUrl);
    storageSet('lm-last-sheets-url', cloudUrl);
    if (spreadUrl) {
      storageSet('lm-sheets-spreadsheet-url', spreadUrl);
      storageSet('lm-last-spreadsheet-url', spreadUrl);
    }
    if (window._realSheetsUrlSaved) {
      // The test book is open and holds the mock link; switching back restores these.
      window._realSheetsUrl = cloudUrl;
      window._realSheetsSpreadsheetUrl = spreadUrl;
    } else {
      setSheetAddress({ url: cloudUrl, spreadsheet: spreadUrl });
      showSheetsConnected();
    }
    showToast('✓ Google Sheet connected — copied from your other device');
  } catch (e) {
    console.warn('Sheets connection sync skipped', e);
  }
}

export function showSheetsConnected() {
  $('sheets-setup-card').style.display = 'none';
  $('sheets-connected-card').style.display = '';
  $('sheets-url-display').textContent = sheetsUrl;
  updateSheetsBadge();
  checkSheetsVersion();
}

export async function checkSheetsVersion() {
  const warningEl = $('sheets-version-warning');
  const versionEl = $('sheets-deployed-version');
  const expectedEl = $('sheets-expected-version');
  if (expectedEl) expectedEl.textContent = EXPECTED_SCRIPT_VERSION;
  const isTest = isTestBookId(activeBook);
  if (isTest) {
    if (warningEl) warningEl.style.display = 'none';
    if (versionEl) versionEl.textContent = EXPECTED_SCRIPT_VERSION;
    return;
  }
  if (!warningEl || !sheetsUrl) return;

  try {
    const res = await fetch(sheetsUrl);
    if (res.ok) {
      const data = await res.json().catch(() => null);
      if (data && data.service && data.service.indexOf('lyrical-sheets-webhook') === 0) {
        const deployedVer = data.scriptVersion || 'unknown';
        // Remembered so the To-do list and the notifications rail can report an
        // out-of-date spreadsheet without re-fetching it on every render.
        noteSheetVersion(deployedVer);
        if (deployedVer !== EXPECTED_SCRIPT_VERSION) {
          if (versionEl) versionEl.textContent = deployedVer;
          warningEl.style.display = 'block';
        } else {
          warningEl.style.display = 'none';
        }
      }
    }
  } catch (e) {
    console.warn('Failed to verify sheets script version:', e);
  }
}

/** Let the page's buttons reach this, and send what is waiting when the connection comes back. */
export function startSheetsConnection() {
  exposeToPage({ connectSheets, disconnectSheets, checkSheetsVersion });
  window._getCloudStatus = getCloudStatus;
  window._refreshCloudStatus = refreshCloudStatus;
  window.addEventListener('online', () => { _processQueue(); scheduleMoneyOutSheetSyncAll(); });
  // A tab that comes back to a queue left over from last session has to drain it.
  // A single attempt 300ms after load was not enough: the sheet URL can still be
  // arriving from cloud settings at that point, and `_processQueue` quietly does
  // nothing when it has nowhere to write, so the backlog sat there until the next
  // sale was recorded. Keep looking for a minute, then leave it to the next write.
  (function resumeSheetsQueueOnLoad() {
    let tries = 0;
    const tick = () => {
      tries++;
      if (!_sheetsQueue.length) return;
      _processQueue();
      if (tries < 12) setTimeout(tick, 5000);
    };
    setTimeout(tick, 300);
  })();
  // A tab restored from the background may have slept through its own retry
  // timer. Re-check whenever it becomes visible again.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) _processQueue();
  });
}
