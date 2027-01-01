/** Where a receipt's file is kept: this device, the receipt folder and the cloud, and opening it again. */
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { localDay } from '../lib/calendar-day.js';
import { followableUrl } from '../lib/receipt-links.js';
import { isGratuityExpense, isRentExpense, receiptOwners, receiptRefsOf, uniqueFileName } from '../lib/receipt-storage.js';
import {
  PREVIEW_MAX_EDGE, PREVIEW_QUALITY, cacheKeyFor, cachePlanFor, cacheStats, formatCacheSize, planEviction,
  previewDimensions, uncachedRefs,
} from '../lib/receipt-cache.js';
import { receiptFileName, receiptFolderPath, _receiptMimeFor } from '../lib/receipt-naming.js';
import { isExpiringLabelUrl, isLabelUrlExpired, shippoTxIdFromRef } from '../lib/carriers/shippo-invoices.js';
import {
  RECEIPT_CACHE_META_STORE, RECEIPT_CACHE_STORE, _cacheMetaFrom, _cacheTx, _reqPromise, _txPromise,
  openReceiptCacheDb, readCachedReceipt,
} from './book-expenses.js';
import { now, on } from '../lib/actions.js';
import { loadReceiptFolderHandle, findFileHandleInDir, handleFolderError } from './receipt-folder.js';
import { $ } from '../lib/dom.js';
import { showToast } from '../lib/toast.js';
import { BOOKS, states } from '../core/store.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { renderTaxCenter } from './taxcentre-door.js';
import { cloud } from '../data/cloud.js';

/**
 * Shrink an oversized receipt photo to something worth keeping as a standby.
 * Returns null when the image can't be decoded or is already small enough, in
 * which case the caller decides whether to store the original or skip it.
 */
export async function makeReceiptPreview(blob) {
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
export async function cacheReceiptFile(ref, file, { kindHint = '' } = {}) {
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

/** Entry metadata without the blobs, for eviction planning and the readout. */
export async function listCachedReceiptMeta() {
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

export async function evictReceiptCacheToBudget() {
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

export async function deleteCachedReceipt(ref) {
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

export async function saveReceiptToLocalFile(file, subfolderName = '', meta = null, { promptOnError = true } = {}) {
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
    await handleFolderError(e, 'The receipt wasn’t saved', 'Receipt file save failed. The folder may have been moved or disconnected.');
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
 *
 * @param {File} file
 * @param {string} [subfolderName]
 * @param {{onProgress?: (progress: {bytesTransferred: number, totalBytes: number}) => void}} [opts]
 */
export async function uploadReceiptToCloud(file, subfolderName = 'General', { onProgress } = {}) {
  if (typeof cloud.uploadReceipt !== 'function') {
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
    return await cloud.uploadReceipt(uploadFile, `${safeFolder}/${stamp}_${cleanName}`, {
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
 *
 * @param {File} file
 * @param {string} [subfolderName]
 * @param {Record<string, any> | null} [meta]
 * @param {{onProgress?: (progress: {bytesTransferred: number, totalBytes: number}) => void}} [opts]
 */
export async function saveReceiptBestEffort(file, subfolderName = 'General', meta = null, { onProgress } = {}) {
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
export function _localReceiptCell(item) {
  const files = (Array.isArray(item.receiptFiles) && item.receiptFiles.length)
    ? item.receiptFiles
    : (item.receipt ? [item.receipt] : []);
  if (!files.length) {
    if (isGratuityExpense(item)) {
      return '<span class="pill gray" style="font-size:12.5px;" title="Gifted / promotional author copy (receipt exempt)">Gratuity copy</span>';
    }
    if (isRentExpense(item)) {
      return '<span class="pill gray" style="font-size:12.5px;" title="Rent / lease payment (receipt exempt — documented via tenancy lease & bank statement)">Lease record</span>';
    }
    if (item.sourceType === 'businessExpense' || item.sourceType === 'bookExpense') {
      return `<button class="btn sm outline" type="button" ${on.click('attachReceiptToExpenseRow', String(item.sourceType || ''), String(item.sourceId || ''), String(item.itemId || ''))} style="font-size:12.5px;padding:1px 6px;color:var(--os-ink);" title="Attach receipt file">📎 Attach</button>`;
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
        : (multi ? `View ${idx + 1}` : 'View local');
      return `<a href="#" title="${escapeHtml(base)}" ${on.click(['$prevent'], ['viewLocalReceipt', fn])} style="color:var(--os-ink);text-decoration:underline;">${label}</a>`;
    }
    // A stored Shippo label link is signed and expires a year after the label
    // was created, so linking to it directly hands the owner a link that dies
    // on its own. The transaction id is on the expense, so mint a fresh one
    // when they actually click.
    const shippoTx = shippoTxIdFromRef(item.ref);
    if (shippoTx && isExpiringLabelUrl(r)) {
      const expired = isLabelUrlExpired(r);
      const label = multi && !shippoRow ? `Label ${idx + 1}` : 'Label';
      return `<a href="#" title="${expired ? 'This saved link has expired — opens a fresh one from Shippo' : 'Opens a fresh link from Shippo'}" ${on.click(['$prevent'], ['openShippoLabel', String(item.ref)])} style="color:var(--os-ink);text-decoration:underline;">${label}${expired ? ' ↻' : ''}</a>`;
    }
    const label = multi && !shippoRow ? `Receipt ${idx + 1}` : 'Receipt';
    const href = followableUrl(r);
    return href
      ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener" style="color:var(--os-ink);">${label}</a>`
      : `<span style="color:var(--os-muted);" title="This receipt reference cannot be opened">${label}</span>`;
  });
  if (shippoRow && !hasShippoReceipt) {
    cells.push(`<a href="#" data-ref="${escapeHtml(String(item.ref))}" title="Look up the Shippo invoice that paid for this label and attach it" ${on.click(['$prevent'], ['findShippoReceipts', now('this')])} style="color:var(--os-ink);text-decoration:underline;">Find receipt</a>`);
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

export async function resolveLocalReceiptFile(dirHandle, path) {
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

export function _noteReceiptFolderHealth(reachable) {
  if (_receiptFolderReachable === reachable) return;
  _receiptFolderReachable = reachable;
  renderReceiptFolderAlert();
}

export function receiptFolderReachable() {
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
export function closeReceiptFolderAlert() {
  _receiptFolderAlertClosed = true;
  renderReceiptFolderAlert();
}

export function renderReceiptFolderAlert() {
  const el = $('tc-folder-alert');
  if (!el) return;
  if (_receiptFolderReachable || _receiptFolderAlertClosed) {
    el.style.display = 'none';
    el.innerHTML = '';
    return;
  }
  draw(el, `<div class="tc-folder-alert-inner">`
    + `<span class="tc-folder-alert-icon">⚠️</span>`
    + `<div class="tc-folder-alert-text">`
    + `<strong>Your receipts folder can't be found.</strong> It was probably moved or renamed. `
    + `Receipts still open from offline device cache, and new uploads save to cloud until you reconnect.`
    + `</div>`
    + `<button class="btn sm gold" type="button" ${on.click('setupReceiptFolder')}>Reconnect folder</button>`
    + `<button class="card-x" type="button" ${on.click('closeReceiptFolderAlert')} aria-label="Close this warning" title="Close until you next open the app">✕</button>`
    + `</div>`);
  el.style.display = '';
}

/** How many receipts have a standby copy on this device, and how much space. */
export async function renderReceiptCacheStatus() {
  const el = $('tc-cache-status');
  if (!el) return;
  const { count, bytes, previews } = cacheStats(await listCachedReceiptMeta());
  if (!count) {
    draw(el, `<div class="tc-cache-bar"><span class="tc-cache-badge">On this device</span> <span class="tc-cache-desc">No copies saved here yet. Use “Keep copies on this device” below so receipts still open without internet.</span></div>`);
    el.style.display = '';
    return;
  }
  draw(el, `<div class="tc-cache-bar is-cached">`
    + `<span class="tc-cache-badge">On this device</span> `
    + `<span class="tc-cache-desc"><strong>${count} receipt${count === 1 ? '' : 's'}</strong> (${escapeHtml(formatCacheSize(bytes))}) saved on this device`
    + (previews ? ` · ${previews} stored as compact previews` : '')
    + ` — these open even without internet.</span>`
    + `</div>`);
  el.style.display = '';
}

/**
 * Ask the folder whether it is still there.
 *
 * A stale handle usually still reports its permission happily and only fails
 * when something is actually read, so this opens the `receipts/` directory —
 * cheap, and it is the one directory the app knows it created.
 */
export async function checkReceiptFolderHealth() {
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
export async function backfillReceiptCache({ limit = 40, interactive = false } = {}) {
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
export async function cacheAllReceiptsNow() {
  return backfillReceiptCache({ limit: 500, interactive: true });
}

/** Open a blob in a new tab, revoking the object URL once it has loaded. */
export function openBlobInTab(blob) {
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
export async function viewLocalReceipt(path) {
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
    'Receipt not found',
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
export function cloudReceiptOwners() {
  return receiptOwners(TAX_CENTER.businessExpenses, states, BOOKS);
}
