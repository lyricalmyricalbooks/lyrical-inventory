/** The receipt folder on this computer: connecting it, asking for permission again, and relinking files it lost. */
import { isTestProfileActive } from '../lib/test-profile.js';
import { confirmDialog } from '../lib/modal.js';
import { renderTaxCenter, taxCentre } from './taxcentre-door.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { showToast } from '../lib/toast.js';
import { screens } from '../core/screens.js';

// IndexedDB names for the folder handle and the on-device receipt cache.
// They moved out of main.js with this domain; nothing else uses them.
const RECEIPT_FOLDER_DB = 'lm-receipt-folder-db';
const RECEIPT_FOLDER_STORE = 'handles';
const RECEIPT_FOLDER_KEY = 'preferred-receipt-folder';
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
      screens.reclaimCloudReceipts({ interactive: false }).catch(e => console.warn('Receipt folder sync failed', e));
    }
    return dirHandle;
  } catch (e) {
    if (e?.name !== 'AbortError') showToast('Could not save folder', 'err');
    return null;
  }
}

async function authorizeReceiptFolder() {
  const handle = await loadReceiptFolderHandle();
  if (!handle) return;
  try {
    if (await handle.requestPermission({ mode: 'readwrite' }) === 'granted') {
      renderTaxCenter();
      showToast('✓ Folder access authorized');
      screens.reclaimCloudReceipts({ interactive: false }).catch(e => console.warn('Receipt folder sync failed', e));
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
    await taxCentre.call('tcExpenseRowDrop', fakeEvent, null, sourceType, sourceId, itemId);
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

export {
  attachReceiptToExpenseRow, authorizeReceiptFolder, batchScanAndRelinkReceipts, ensureReceiptFolderPermission,
  findFileHandleInDir, handleFolderError, loadReceiptFolderHandle, openReceiptHandleDb, saveReceiptFolderHandle,
  setupReceiptFolder,
};
