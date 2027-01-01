// Copies of everything (Settings, Backups): the file saved to this computer once a day, the online copy made once a day, and
// putting everything or one book back from either. Putting the catalogue and the Tax Centre back goes through main.js, which
// holds them. The assistant's steps (src/agent/steps/app-saves.js) use the same functions as the buttons.
import { TEST_PROFILE_ACTIVE } from '../test-profile-boot.js';
import { BOOKS, defaultState, states } from '../core/store.js';
import { coverHtml } from './bento.js';
import {
  MAILING_LIST, _custEmailKey, _customerSuppress, _persistCustomerSuppression, _persistMailingList, _setCustomerSuppress,
  _setMailingList
} from './customers.js';
import { whenReceiptsLoad } from './receipts-door.js';
import { localDay } from '../lib/calendar-day.js';
import { downloadText } from '../lib/download.js';
import { escapeHtml } from '../lib/html.js';
import { closeM, confirmDialog, openM } from '../lib/modal.js';
import { storageGet, storageRead, storageRemove, storageSet } from '../lib/safe-storage.js';
import { unionById } from '../lib/unread-settings.js';
import { on } from '../lib/actions.js';
import { putBackTaxCenter, saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { posExtraBooks, putBackCatalog, putBackCatalogBook } from '../core/catalogue.js';
import { $ } from '../lib/dom.js';
import { isAuthor, isPublisherSession } from '../core/session.js';
import { showToast } from '../lib/toast.js';
import { withButtonLoading } from '../lib/busy-button.js';
import { getInvoiceSettings, saveInvoiceSettingsObj } from '../core/invoice-records.js';

let systemBackups = [];
const SYSTEM_BACKUP_KEY = 'systemBackups';
const SYSTEM_BACKUP_LIMIT = 30;
const BACKUP_FOLDER_DB = 'lm-backup-folder-db';
const BACKUP_FOLDER_STORE = 'handles';
const BACKUP_FOLDER_KEY = 'preferred-folder';

// ── The file on this computer ──────────────────────────────────────────────
function backupFileName() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return `lyrical-backup-${stamp}.json`;
}

async function openBackupHandleDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(BACKUP_FOLDER_DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(BACKUP_FOLDER_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveBackupFolderHandle(handle) {
  const db = await openBackupHandleDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(BACKUP_FOLDER_STORE, 'readwrite');
    tx.objectStore(BACKUP_FOLDER_STORE).put(handle, BACKUP_FOLDER_KEY);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

async function loadBackupFolderHandle() {
  const db = await openBackupHandleDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BACKUP_FOLDER_STORE, 'readonly');
    const req = tx.objectStore(BACKUP_FOLDER_STORE).get(BACKUP_FOLDER_KEY);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

function updateBackupFolderDisplay(text) {
  const el = $('backup-folder-display');
  if (el) el.textContent = text;
}

async function writeBackupToChosenFolder(data, filename) {
  if (!('showDirectoryPicker' in window)) return false;
  try {
    const dirHandle = await loadBackupFolderHandle();
    if (!dirHandle) return false;
    const permission = await dirHandle.queryPermission({ mode: 'readwrite' });
    const result = permission === 'granted' ? permission : await dirHandle.requestPermission({ mode: 'readwrite' });
    if (result !== 'granted') return false;

    const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(JSON.stringify(data, null, 2));
    await writable.close();
    updateBackupFolderDisplay(`Backup folder: ${dirHandle.name}`);
    return true;
  } catch (e) {
    console.warn('Direct backup write failed', e);
    return false;
  }
}

async function chooseBackupFolder() {
  if (!('showDirectoryPicker' in window)) {
    showToast('Folder selection is not supported in this browser', 'warn');
    return;
  }
  try {
    const dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
    await saveBackupFolderHandle(dirHandle);
    updateBackupFolderDisplay(`Backup folder: ${dirHandle.name}`);
    showToast('✓ Backup folder saved');
  } catch (e) {
    if (e?.name !== 'AbortError') showToast('Could not save backup folder', 'err');
  }
}

async function initializeBackupFolderDisplay() {
  if (!('showDirectoryPicker' in window)) {
    updateBackupFolderDisplay('Backup folder: Browser Downloads (folder picker not supported)');
    return;
  }
  try {
    const dirHandle = await loadBackupFolderHandle();
    updateBackupFolderDisplay(dirHandle ? `Backup folder: ${dirHandle.name}` : 'Backup folder: Browser Downloads (default)');

    // Bring any cloud-parked receipts down to the folder now that we're back on
    // the publisher's machine. Quiet on the way through — a startup pass that
    // finds nothing should say nothing.
    if (window.IS_PUBLISHER) {
      setTimeout(() => whenReceiptsLoad(async (m) => {
        // Health first: it sets the banner, and both passes below need to know
        // whether the folder is answering before they touch it.
        await m.checkReceiptFolderHealth();
        await m.reclaimCloudReceipts({ interactive: false });
        // Then give anything filed before the cache existed a standby copy, a
        // batch at a time — those are the receipts a folder move would strand.
        await m.backfillReceiptCache({ interactive: false });
        m.renderReceiptFolderAlert();
        m.renderReceiptCacheStatus();
      }), 2000); // Wait for initial app load
    }
  } catch (e) {
    updateBackupFolderDisplay('Backup folder: Browser Downloads (default)');
  }
}

async function exportToJSON(ev) {
  return withButtonLoading(ev, 'Saving…', async () => {
    const data = await withBookNetDetails(buildBackupPayload());
    const filename = backupFileName();
    // The chosen backup folder is shared with the real books: sample data
    // is only ever downloaded, never put next to the real backups.
    const savedToFolder = TEST_PROFILE_ACTIVE ? false : await writeBackupToChosenFolder(data, filename);

    if (!savedToFolder) {
      downloadText(JSON.stringify(data, null, 2), filename, 'application/json');
    }

    storageSet('lm-last-backup-ts', Date.now().toString());
    updateLastBackupDisplay();
    if ($('backup-reminder')) $('backup-reminder').style.display = 'none';
    showToast(savedToFolder ? '✓ JSON backup saved to your selected folder' : '✓ JSON backup downloaded');
  });
}

let _autoBackupDay = '';
function maybeAutoDownloadDailyBackup() {
  // A backup of sample data dropped in the real backup folder is a trap.
  if (TEST_PROFILE_ACTIVE) return;
  // Auto-download once per calendar day (local time) when app is opened.
  // This still requires the app to be open on that day.
  const todayKey = new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD
  // Also kept in memory: on a full device the stored day can't be written,
  // and without this every return to the app downloaded another backup.
  if (_autoBackupDay === todayKey) return;
  const lastAutoDay = storageGet('lm-last-auto-backup-day');
  if (lastAutoDay === todayKey) return;

  const lastManualOrAutoTs = parseInt(storageGet('lm-last-backup-ts', '0'), 10);
  if (Number.isFinite(lastManualOrAutoTs) && lastManualOrAutoTs > 0) {
    const lastDate = new Date(lastManualOrAutoTs).toLocaleDateString('sv-SE');
    if (lastDate === todayKey) {
      _autoBackupDay = todayKey;
      storageSet('lm-last-auto-backup-day', todayKey);
      return;
    }
  }

  _autoBackupDay = todayKey;
  storageSet('lm-last-auto-backup-day', todayKey);
  exportToJSON();
}

function updateLastBackupDisplay() {
  const ts = storageRead('lm-last-backup-ts');
  const el = $('last-backup-display');
  if (!el) return;
  if (!ts) { el.textContent = 'Last backup: Never'; return; }
  const date = new Date(parseInt(ts));
  el.textContent = `Last backup: ${date.toLocaleDateString()} at ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}

function checkDailyBackup() {
  const ts = storageRead('lm-last-backup-ts');
  const now = Date.now();
  const ONE_DAY = 24 * 60 * 60 * 1000;

  if (!ts || (now - parseInt(ts)) > ONE_DAY) {
    if ($('backup-reminder')) $('backup-reminder').style.display = 'flex';
  } else {
    if ($('backup-reminder')) $('backup-reminder').style.display = 'none';
  }
}

// ── What a copy holds ──────────────────────────────────────────────────────
// BookNet's details live in their own settings record, read when a backup is
// made rather than kept in memory. Unreadable: the backup says nothing about
// them, and restoring it then leaves the live ones alone.
async function withBookNetDetails(payload) {
  const booknetFeed = await window._fbLoadSettings?.('booknetFeed').catch(() => null);
  return booknetFeed ? { ...payload, booknetFeed } : payload;
}

function buildBackupPayload() {
  // Every field added here MUST be restored in applyBackupData(). A snapshot is
  // only "full" if it carries every piece of durable business data the app
  // persists — not just the catalog and per-book states. v2.6 added POS-only
  // books, the mailing/unsubscribe lists, invoice settings, and integration
  // config. (Receipt image blobs live in Firebase Storage, referenced by URL
  // inside states/TAX_CENTER — they cannot be inlined into a JSON snapshot.)
  return {
    version: '2.6',
    timestamp: new Date().toISOString(),
    BOOKS: BOOKS,
    posExtra: posExtraBooks,                          // POS-only books + their sold/revenue tally (not in BOOKS)
    states: states,
    TAX_CENTER: TAX_CENTER,
    productionCosts: JSON.parse(storageRead('lm-production-costs') || '{}'),
    paymentLinks: JSON.parse(storageRead('lm-payment-links') || '{}'),
    mailingList: MAILING_LIST,                         // curated subscriber list
    customerSuppress: Array.from(_customerSuppress),   // unsubscribe / opt-out emails (compliance)
    invoiceSettings: getInvoiceSettings(),             // invoice template, bank details, Stripe key
    integrations: {                                    // Sheets / notify endpoint (localStorage-only config)
      notifyUrl: storageRead('lm-notify-url') || '',
      sheetsUrl: storageRead('lm-sheets-url') || '',
      sheetsSpreadsheetUrl: storageRead('lm-sheets-spreadsheet-url') || '',
      sheetsSecret: storageRead('lm-sheets-secret') || ''
    }
  };
}

// ── The online copies ──────────────────────────────────────────────────────
// True while the backup list couldn't be read from the cloud. Saving then
// would write only the backups made since, dropping every older one from the
// list (and from Restore), so the list is read again and merged first.
let _systemBackupsUnread = false;

async function saveSystemBackups() {
  if (_systemBackupsUnread) {
    let cloud;
    try {
      cloud = await window._fbLoadSettings(SYSTEM_BACKUP_KEY, { strict: true });
    } catch (e) {
      console.warn('Backup list still unread; not saving it over the cloud copy', e);
      return;
    }
    _systemBackupsUnread = false;
    systemBackups = unionById(Array.isArray(cloud) ? cloud : [], systemBackups)
      .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0))
      .slice(0, SYSTEM_BACKUP_LIMIT);
  }
  // Persist only the lean manifest — never inline snapshots (that's what blew
  // Firestore's 1 MiB doc limit). Each snapshot lives in its own backups doc.
  const manifest = systemBackups.map(b => {
    const { snapshot: _snapshot, ...meta } = b;
    return meta;
  });
  await window._fbSaveSettings(SYSTEM_BACKUP_KEY, manifest);
}

async function loadSystemBackups() {
  try {
    const stored = await window._fbLoadSettings(SYSTEM_BACKUP_KEY, { strict: true });
    systemBackups = Array.isArray(stored) ? stored : [];
    _systemBackupsUnread = false;
  } catch (e) {
    systemBackups = [];
    _systemBackupsUnread = true;
  }

  // One-time migration: older manifests inlined the full snapshot in every
  // entry (the 1 MiB-doc bug). Move any inlined snapshot into its own backups
  // doc, capture its book count, then drop it so the next save writes a lean
  // index. Only rewrite the manifest once EVERY snapshot is safely in its own
  // doc — otherwise (e.g. backup rules not yet deployed) we'd lose the ones
  // that failed to migrate.
  const inlined = systemBackups.filter(b => b && b.id && b.snapshot);
  if (inlined.length) {
    let allMigrated = true;
    for (const b of inlined) {
      try {
        await window._fbSaveBackupSnapshot(b.id, b.snapshot);
        if (b.bookCount == null) b.bookCount = Object.keys(b.snapshot.BOOKS || {}).length;
        delete b.snapshot;
      } catch (e) {
        console.error('Backup migration failed for', b.id, e);
        allMigrated = false;
      }
    }
    if (allMigrated) {
      try { await saveSystemBackups(); } catch (e) { console.error('Backup manifest migration save failed', e); }
    }
  }

  renderSystemBackups();
}

let _sysBackupPage = 0;
function renderSystemBackups() {
  const body = $('system-backup-list');
  const status = $('system-backup-status');
  if (!body) return;

  if (!systemBackups.length) {
    body.innerHTML = `
      <tr class="sys-empty-row">
        <td colspan="4">
          <div class="empty-state sys-backup-empty-state">
            <div class="e-icon" aria-hidden="true">💾</div>
            <strong>No online copies yet</strong>
            <p>The app saves everything once a day. You can also save a copy right now.</p>
            <button type="button" class="btn sm gold" ${on.click('createSystemBackup', 'manual')} title="Save a copy of everything now">
              <span aria-hidden="true">💾</span>
              <span>Save a copy now</span>
            </button>
          </div>
        </td>
      </tr>
    `;
    if (status) status.textContent = 'No automatic backups yet.';
    return;
  }

  const sorted = [...systemBackups].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const PAGE_SIZE = 10;
  const totalPages = Math.ceil(sorted.length / PAGE_SIZE);
  if (_sysBackupPage >= totalPages) _sysBackupPage = Math.max(0, totalPages - 1);
  const pageItems = sorted.slice(_sysBackupPage * PAGE_SIZE, (_sysBackupPage + 1) * PAGE_SIZE);

  let html = pageItems.map(b => `
    <tr>
      <td class="tnum">${new Date(b.createdAt).toLocaleString()}</td>
      <td><span class="pill ${b.type === 'manual' ? 'gold' : 'gray'}">${b.type === 'manual' ? 'Manual' : 'Auto daily'}</span></td>
      <td class="r tnum" style="font-family:var(--os-font);font-weight:600;">${b.bookCount ?? Object.keys(b.snapshot?.BOOKS || {}).length}</td>
      <td class="r" style="white-space:nowrap;">
        <button class="btn sm outline" ${on.click('restoreBookFromBackup', String(b.id))} style="min-height:44px;margin-right:4px;" title="Restore just one book from this snapshot — leaves your other books untouched">Restore 1 book</button>
        <button class="btn sm danger-btn" ${on.click('restoreSystemBackup', String(b.id))} style="min-height:44px;" title="Restore the ENTIRE database from this snapshot — overwrites everything">Restore all</button>
      </td>
    </tr>
  `).join('');

  if (totalPages > 1) {
    html += `<tr><td colspan="4" style="text-align:center;padding:1rem;background:var(--os-inset);">
      <button class="btn sm" ${on.click('gotoSysBackupPage', -1)} ${_sysBackupPage === 0 ? 'disabled' : ''}>← Prev</button>
      <span style="margin:0 15px;font-size:13px;color:var(--os-second);font-family:var(--os-font);">Page ${_sysBackupPage + 1} of ${totalPages}</span>
      <button class="btn sm" ${on.click('gotoSysBackupPage', 1)} ${_sysBackupPage === totalPages - 1 ? 'disabled' : ''}>Next →</button>
    </td></tr>`;
  }
  body.innerHTML = html;

  const latest = sorted[0];
  if (status) status.textContent = `Latest system backup: ${new Date(latest.createdAt).toLocaleString()}`;
}

// Pagination handler. A button looks its function up on window, so it can't see the
// module-scoped _sysBackupPage / renderSystemBackups — this exported shim does.
function gotoSysBackupPage(delta) {
  _sysBackupPage = Math.max(0, _sysBackupPage + delta);
  renderSystemBackups(); // re-clamps the upper bound against totalPages
}

async function createSystemBackup(type = 'auto') {
  const dayKey = localDay();
  // Dedup against each existing backup's LOCAL creation day (not today()'s UTC
  // date), so a backup made in the evening (past UTC midnight) doesn't create a
  // second row for the same calendar day. Derive from createdAt so legacy
  // UTC-keyed entries dedup too.
  if (type === 'auto' && systemBackups.some(b => b.createdAt && localDay(b.createdAt) === dayKey)) return false;

  const id = `sb-${Date.now()}`;
  const snapshot = await withBookNetDetails(buildBackupPayload());

  // Write the heavy snapshot to its own doc FIRST; only record it in the
  // manifest if that succeeds, so the index never points at a missing backup.
  try {
    await window._fbSaveBackupSnapshot(id, snapshot);
  } catch (e) {
    console.error('System backup snapshot write failed', e);
    showToast('⚠ Backup failed to save — your data was NOT backed up', 'err', 5000);
    return false;
  }

  const entry = {
    id,
    dayKey,
    type,
    createdAt: Date.now(),
    bookCount: Object.keys(snapshot.BOOKS || {}).length
  };
  systemBackups.unshift(entry);

  // Prune snapshots beyond the limit — delete their docs too so they don't orphan.
  if (systemBackups.length > SYSTEM_BACKUP_LIMIT) {
    const dropped = systemBackups.slice(SYSTEM_BACKUP_LIMIT);
    systemBackups = systemBackups.slice(0, SYSTEM_BACKUP_LIMIT);
    await Promise.all(dropped.filter(d => d.id).map(d => window._fbDeleteBackupSnapshot(d.id)));
  }

  await saveSystemBackups();
  renderSystemBackups();
  return true;
}

async function ensureDailySystemBackup() {
  if (!isPublisherSession() || isAuthor()) return;
  await loadSystemBackups();
  const created = await createSystemBackup('auto');
  if (created) showToast('✓ Daily system backup created');
}

// The app is a PWA/POS that's often left open for days, so triggering the daily
// backup only once on load means days with no fresh load get skipped. Re-check
// when the tab regains focus and on a timer (throttled so we don't hammer
// Firestore), so a backup lands on every day the app is actually used.
let _lastDailyBackupCheck = 0;
const DAILY_BACKUP_CHECK_MS = 30 * 60 * 1000; // 30 min between checks
async function maybeRunDailyBackup(force = false) {
  if (!isPublisherSession() || isAuthor()) return;
  const now = Date.now();
  if (!force && now - _lastDailyBackupCheck < DAILY_BACKUP_CHECK_MS) return;
  _lastDailyBackupCheck = now;
  await ensureDailySystemBackup();
}

let _dailyBackupWatcherStarted = false;
function startDailyBackupWatcher() {
  if (_dailyBackupWatcherStarted) return;
  _dailyBackupWatcherStarted = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') maybeRunDailyBackup();
  });
  window.addEventListener('focus', () => maybeRunDailyBackup());
  setInterval(() => maybeRunDailyBackup(), DAILY_BACKUP_CHECK_MS);
}

async function createSystemBackupNow() {
  await loadSystemBackups();
  await createSystemBackup('manual');
  showToast('✓ System backup created');
}

// ── Putting everything back ────────────────────────────────────────────────
async function applyBackupData(data) {
  // 1. Restore Catalog, and the books sold only at the till
  await putBackCatalog(data.BOOKS, data.posExtra);

  // 2. Restore individual book states
  // ⚡ Bolt Optimization: Parallelize Asynchronous I/O
  // Replaced sequential `for...in` loop with `Promise.all` to save book states concurrently.
  await Promise.all(Object.keys(data.states).map(bid => window._fbSave(bid, JSON.stringify(data.states[bid]))));

  // 3. Tax Center
  if (data.TAX_CENTER) {
    putBackTaxCenter(data.TAX_CENTER);
    await saveTaxCenter();
  }

  // 4. Metadata
  if (data.productionCosts) {
    await window._fbSaveSettings('productionCosts', data.productionCosts);
    storageSet('lm-production-costs', JSON.stringify(data.productionCosts));
  }
  if (data.paymentLinks) {
    await window._fbSaveSettings('paymentLinks', data.paymentLinks);
    storageSet('lm-payment-links', JSON.stringify(data.paymentLinks));
  }

  // 5. Customer/marketing data (v2.6+). Each is guarded so older snapshots
  //    restore cleanly. Reuse the feature's own persist helpers so both the
  //    Firestore doc and the localStorage mirror are written in their expected
  //    shapes. The caller reloads right after, re-hydrating in-memory state.
  if (data.mailingList && typeof data.mailingList === 'object') {
    _setMailingList({
      subs: (data.mailingList.subs && typeof data.mailingList.subs === 'object') ? data.mailingList.subs : {},
      autoAdd: !!data.mailingList.autoAdd,
      removed: (data.mailingList.removed && typeof data.mailingList.removed === 'object') ? data.mailingList.removed : {}
    });
    await _persistMailingList();
  }
  // Accept both the v2.6 array shape and the {emails:[...]} settings shape.
  const supp = Array.isArray(data.customerSuppress)
    ? data.customerSuppress
    : (data.customerSuppress && Array.isArray(data.customerSuppress.emails) ? data.customerSuppress.emails : null);
  if (supp) {
    _setCustomerSuppress(new Set(supp.map(_custEmailKey)));
    await _persistCustomerSuppression();
  }

  // BookNet's details. The file number never goes back: BookNet has seen the later ones.
  if (Array.isArray(data.booknetFeed?.records)) {
    const live = await window._fbLoadSettings('booknetFeed', { strict: true });
    await window._fbSaveSettings('booknetFeed', { ...data.booknetFeed, messageNumber: Math.max(Number(live?.messageNumber) || 0, Number(data.booknetFeed.messageNumber) || 0) });
  }

  // 6. Invoice template + integration config (v2.6+).
  if (data.invoiceSettings && typeof data.invoiceSettings === 'object') {
    saveInvoiceSettingsObj(data.invoiceSettings);
  }
  if (data.integrations && typeof data.integrations === 'object') {
    const ig = data.integrations;
    const setOrClear = (key, val) => { if (val) storageSet(key, val); else storageRemove(key); };
    setOrClear('lm-notify-url', ig.notifyUrl);
    setOrClear('lm-sheets-url', ig.sheetsUrl);
    setOrClear('lm-sheets-spreadsheet-url', ig.sheetsSpreadsheetUrl);
    setOrClear('lm-sheets-secret', ig.sheetsSecret);
    if (ig.sheetsSpreadsheetUrl) storageSet('lm-last-spreadsheet-url', ig.sheetsSpreadsheetUrl);
    if (ig.sheetsUrl) storageSet('lm-last-sheets-url', ig.sheetsUrl);
    await window._fbSaveSettings('notifyEndpoint', { url: ig.notifyUrl || '' });
  }
}

/** The copies kept online, newest first; `read` asks for the list again. */
const onlineCopies = () => systemBackups;
const readOnlineCopies = () => loadSystemBackups();
/** Everything in one copy, or null when it can not be found. */
async function openOnlineCopy(id) {
  const backup = systemBackups.find(b => b.id === id);
  return backup ? backup.snapshot || await window._fbLoadBackupSnapshot(id) || null : null;
}
/** Put a whole copy back over everything, then open the app afresh. The caller has asked and made a safety copy. */
async function putBackEverything(snapshot) {
  await applyBackupData(snapshot);
  setTimeout(() => location.reload(), 1500);
}

async function restoreSystemBackup(id) {
  const backup = systemBackups.find(b => b.id === id);
  if (!backup) return;
  if (!(await confirmDialog('Restore this system backup? This will OVERWRITE your current database and reload the app. A safety backup of the current state is saved first, so you can undo it.', { title: 'Restore backup', okLabel: 'Restore', danger: true }))) return;
  try {
    // New backups keep the snapshot in its own doc; older ones inlined it.
    const snapshot = await openOnlineCopy(id);
    if (!snapshot) {
      showToast('Backup data could not be found', 'err');
      return;
    }
    // Safety net — snapshot the CURRENT state before overwriting everything.
    let safetyOk = false;
    try { safetyOk = await createSystemBackup('manual'); }
    catch (e) { console.error('Pre-restore safety backup failed', e); }
    await putBackEverything(snapshot);
    showToast(`✓ System backup restored${safetyOk ? ' (safety backup saved)' : ''}! Reloading...`);
  } catch (e) {
    console.error('System restore failed', e);
    showToast('Error restoring system backup', 'err');
  }
}

// ── SELECTIVE (single-book) restore from a system backup ───────────────────
// restoreSystemBackup() above OVERWRITES the ENTIRE database. When only one
// book's data was lost, that's far too blunt — it would clobber every other
// book too. This flow restores JUST the chosen book (its catalog entry plus
// inventory, history and consignment ledger, and its production-cost / payment
// -link settings) and leaves every other book and all global settings exactly
// as they are right now.
let _bookRestoreCtx = null;

// Compact stats for a book state — used by both the picker and the
// before/after diff in the restore confirmation.
function _restoreBookStats(st) {
  st = st || {};
  return {
    sales: (st.hist || []).filter(h => !h.voided).length,
    ledger: (st.ledger || []).length,
    stock: st.stock,
    hasData: !!((st.hist && st.hist.length) || (st.ledger && st.ledger.length) || (st.sold > 0))
  };
}

function _restoreStatLine(s) {
  return `${s.sales} sale${s.sales === 1 ? '' : 's'} · ${s.ledger} consignment record${s.ledger === 1 ? '' : 's'} · stock ${s.stock ?? '—'}`;
}

async function restoreBookFromBackup(id) {
  const backup = systemBackups.find(b => b.id === id);
  if (!backup) return;
  let snapshot;
  try {
    // New backups keep the snapshot in its own doc; older ones inlined it.
    snapshot = backup.snapshot || await window._fbLoadBackupSnapshot(id);
  } catch (e) {
    console.error('Backup snapshot load failed', e);
  }
  if (!snapshot || !snapshot.BOOKS) {
    showToast('Backup data could not be found', 'err');
    return;
  }
  _bookRestoreCtx = { id, snapshot };
  const sub = $('restore-book-subtitle');
  if (sub) sub.innerHTML = `From the copy made ${escapeHtml(new Date(backup.createdAt).toLocaleString('en-CA', { dateStyle: 'medium', timeStyle: 'short' }))}`;
  renderBookRestorePicker();
  openM('restore-book');
}

function renderBookRestorePicker() {
  const host = $('restore-book-list');
  if (!host || !_bookRestoreCtx) return;
  const { snapshot } = _bookRestoreCtx;
  const ids = Object.keys(snapshot.BOOKS);
  if (!ids.length) {
    host.innerHTML = '<div class="empty-state">There are no books in this backup.</div>';
    return;
  }

  // Rank for sorting: a book missing from the live catalog is the likely
  // recovery target → top. Then books that actually carry data. Empty /
  // no-activity books sink to the bottom and are greyed out, so the one you
  // lost stands out at a glance.
  const meta = {};
  ids.forEach(bid => {
    const s = _restoreBookStats(snapshot.states?.[bid]);
    const missing = !BOOKS[bid];
    meta[bid] = { s, missing, rank: missing ? 0 : (s.hasData ? 1 : 2) };
  });
  const sorted = [...ids].sort((a, b) => meta[a].rank - meta[b].rank || meta[b].s.sales - meta[a].s.sales);

  host.innerHTML = sorted.map(bid => {
    const book = snapshot.BOOKS[bid] || {};
    const { s, missing, rank } = meta[bid];
    const empty = rank === 2;
    const badge = missing
      ? '<span class="rb-tag is-missing">Not in your books now · will be added back</span>'
      : '<span class="rb-tag">In your books now · will be replaced</span>';
    return `
      <div class="rb-row${missing ? ' is-missing' : ''}${empty ? ' is-empty' : ''}">
        ${coverHtml({ title: book.title || bid, author: book.author }, Math.max(0, ids.indexOf(bid)))}
        <div class="rb-main">
          <strong>${escapeHtml(book.title || bid)}</strong>
          <span>${empty ? 'No sales or stock in this backup' : escapeHtml(_restoreStatLine(s))}</span>
          ${badge}
        </div>
        <button type="button" class="btn" ${on.click('applyBookRestore', String(bid))} aria-label="Restore ${escapeHtml(book.title || bid)}">Restore</button>
      </div>`;
  }).join('');
}

async function applyBookRestore(bid) {
  if (!_bookRestoreCtx) return;
  const { snapshot } = _bookRestoreCtx;
  const book = snapshot.BOOKS?.[bid];
  if (!book) { showToast('That book is not in this backup', 'err'); return; }

  const title = book.title || bid;
  const exists = !!BOOKS[bid];

  // Before/after diff so you can't silently restore from a too-new snapshot
  // that's already missing the data you're trying to get back.
  const backupStats = _restoreBookStats(snapshot.states?.[bid]);
  const currentLine = exists
    ? _restoreStatLine(_restoreBookStats(states[bid]))
    : 'not in catalog — this book was deleted';
  if (!(await confirmDialog(
    `Restore only "${title}"?\n\n` +
    `This backup brings back:\n  • ${_restoreStatLine(backupStats)}\n\n` +
    `Currently in the app:\n  • ${currentLine}\n\n` +
    `This ${exists ? 'OVERWRITES' : 're-adds'} this one book's catalog entry, inventory, history and consignment ledger from the backup. A safety backup of the current state is saved first, so you can undo it.\n\n` +
    `Every other book and all your settings stay exactly as they are now.`,
    { title: 'Restore one book', okLabel: exists ? 'Overwrite this book' : 'Re-add this book', danger: true }
  ))) return;

  try {
    // 0. Safety net — snapshot the CURRENT state before we overwrite anything,
    //    so a wrong pick (or restoring from a too-new backup) is never fatal.
    let safetyOk = false;
    try { safetyOk = await createSystemBackup('manual'); }
    catch (e) { console.error('Pre-restore safety backup failed', e); }

    await putBackOneBook(snapshot, bid);
    closeM('restore-book');
    showToast(`✓ "${title}" restored${safetyOk ? ' (safety backup saved)' : ''}! Reloading…`);
  } catch (e) {
    console.error('Single-book restore failed', e);
    showToast('Error restoring book', 'err');
  }
}

/** Put one book back as it was in a copy, every other book untouched, then open the app afresh. */
async function putBackOneBook(snapshot, bid) {
  const book = snapshot.BOOKS[bid];
  // 1. Catalog entry — restore just this book, leaving the rest of BOOKS as-is.
  await putBackCatalogBook(bid, book);

  // 2. Per-book state (inventory, history, ledger, …).
  const st = snapshot.states?.[bid] || defaultState(book);
  states[bid] = JSON.parse(JSON.stringify(st));
  await window._fbSave(bid, JSON.stringify(states[bid]));

  // 3. This book's entries in the global per-book settings maps, so its
  //    production cost / payment link come back too — other books untouched.
  if (snapshot.productionCosts && bid in snapshot.productionCosts) {
    const pc = JSON.parse(storageRead('lm-production-costs') || '{}');
    pc[bid] = snapshot.productionCosts[bid];
    storageSet('lm-production-costs', JSON.stringify(pc));
    await window._fbSaveSettings('productionCosts', pc);
  }
  if (snapshot.paymentLinks && bid in snapshot.paymentLinks) {
    const pl = JSON.parse(storageRead('lm-payment-links') || '{}');
    pl[bid] = snapshot.paymentLinks[bid];
    storageSet('lm-payment-links', JSON.stringify(pl));
    await window._fbSaveSettings('paymentLinks', pl);
  }
  setTimeout(() => location.reload(), 1500);
}

// ── Putting back from a file ───────────────────────────────────────────────
// Single-book restore from a LOCAL backup file (the JSON snapshots the user
// downloads to their computer). Same format as system backups, so it reuses
// the same picker + applyBookRestore — just sources the snapshot from a file.
async function handleBookRestoreImportFile(e) {
  const file = e.target.files[0];
  if (!file) return;
  e.target.value = ''; // let the same file be re-picked later

  const info = $('import-one-info');
  if (info) info.textContent = `Reading ${file.name}…`;

  const reader = new FileReader();
  reader.onload = (event) => {
    try {
      const data = JSON.parse(event.target.result);
      if (!data.BOOKS || typeof data.BOOKS !== 'object' || !Object.keys(data.BOOKS).length) {
        throw new Error('Invalid backup format: no books found');
      }
      _bookRestoreCtx = { id: null, snapshot: data, source: 'file' };
      const sub = $('restore-book-subtitle');
      if (sub) {
        const when = data.timestamp ? new Date(data.timestamp).toLocaleString() : 'unknown date';
        sub.innerHTML = `From file <strong>${escapeHtml(file.name)}</strong> · saved ${escapeHtml(when)}`;
      }
      if (info) info.textContent = `Loaded ${Object.keys(data.BOOKS).length} book(s) from ${file.name}`;
      renderBookRestorePicker();
      openM('restore-book');
    } catch (err) {
      console.error('Single-book file import failed', err);
      showToast('Error: Invalid backup file', 'err');
      if (info) info.textContent = 'Import failed (invalid file)';
    }
  };
  reader.readAsText(file);
}

async function handleBackupImportFile(e) {
  const file = e.target.files[0];
  if (!file) return;

  const info = $('import-info');
  if (info) info.textContent = `Reading ${file.name}...`;

  const reader = new FileReader();
  reader.onload = async (event) => {
    try {
      const data = JSON.parse(event.target.result);
      if (!data.BOOKS || !data.states) throw new Error('Invalid backup format: Missing core data');

      if (!(await confirmDialog('Are you sure? This will OVERWRITE your entire existing database and reload the app.', { title: 'Restore from file', okLabel: 'Overwrite & restore', danger: true }))) {
        if (info) info.textContent = 'Import cancelled';
        return;
      }

      await applyBackupData(data);

      showToast('✓ Restore successful! Reloading...');
      setTimeout(() => location.reload(), 1500);

    } catch (err) {
      console.error('Import failed', err);
      showToast('Error: Invalid backup file', 'err');
      if (info) info.textContent = 'Import failed (invalid file)';
    }
  };
  reader.readAsText(file);
}

export {
  _restoreBookStats,
  _restoreStatLine,
  applyBackupData,
  applyBookRestore,
  backupFileName,
  buildBackupPayload,
  checkDailyBackup,
  chooseBackupFolder,
  createSystemBackup,
  createSystemBackupNow,
  ensureDailySystemBackup,
  exportToJSON,
  gotoSysBackupPage,
  handleBackupImportFile,
  handleBookRestoreImportFile,
  initializeBackupFolderDisplay,
  loadBackupFolderHandle,
  loadSystemBackups,
  maybeAutoDownloadDailyBackup,
  maybeRunDailyBackup,
  onlineCopies,
  openBackupHandleDb,
  openOnlineCopy,
  putBackEverything,
  putBackOneBook,
  readOnlineCopies,
  renderBookRestorePicker,
  renderSystemBackups,
  restoreBookFromBackup,
  restoreSystemBackup,
  saveBackupFolderHandle,
  saveSystemBackups,
  startDailyBackupWatcher,
  updateBackupFolderDisplay,
  updateLastBackupDisplay,
  writeBackupToChosenFolder,
};
