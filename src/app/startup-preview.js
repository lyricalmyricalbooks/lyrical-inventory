// The first thing on screen on a device that has opened the app before: the copy it already holds, marked as updating.
import { DEFAULT_BOOKS, applyStoredCatalog, catalogueStillToCome, noteCatalogueCopyShown } from '../core/catalogue.js';
import { recomputeAfters } from '../core/recompute.js';
import { startAuthorSession, startPublisherSession } from '../core/session.js';
import { BOOKS, defaultState, setActiveBook, states } from '../core/store.js';
import { showTaxCenterCopy } from '../core/tax-book.js';
import { showAppShell, showAuthorBookFrame } from './app-frame.js';
import { renderCurrent } from './repaint.js';
import { DEVICE_COPY_KEY, describeCopyAge } from '../lib/device-copy.js';
import { storageRead } from '../lib/safe-storage.js';
import { getLocalStorage } from '../lib/sync-queue-store.js';
import { setSyncState } from '../features/sync-status.js';
import { cloud } from '../data/cloud.js';

// A device that has opened the app before keeps the last copy of the catalogue,
// the books and the Tax Centre in Firestore's on-device cache. Reading that
// takes a moment, where the server can take seconds on a weak signal, so the
// screen is painted from it first, marked as updating (with how old the copy
// is), and the normal startup then replaces every figure with the server's.
//
// For the publisher (every book, and the Tax Centre) and for an artist (their
// own book, found by their email in the cached catalogue). Only when this
// device's flags put the catalogue and those books in Firestore, and only when
// the device holds a copy of every book shown — one missing would read as an
// empty ledger. It writes nothing, and the copies it shows can't be written
// back: the register waits (posPreparePendingSale), and the catalogue and Tax
// Centre refuse to save (saveCatalogWithDeletions, saveSettings) until the
// server's copies are in. Shown book copies are marked `_preview`, so a first
// load that then fails reports it rather than keeping them as if loaded.
export async function showStartupPreview(user, publisherAccount) {
  const stored = await cloud.peekCachedCatalog();
  if (!stored || typeof stored !== 'object' || !catalogueStillToCome()) return false;
  const deleted = Array.isArray(stored._deletedDefaults) ? stored._deletedDefaults : [];
  const allIds = [...new Set([
    ...Object.keys(DEFAULT_BOOKS).filter(id => !deleted.includes(id)),
    ...Object.keys(stored).filter(k => k !== '_deletedDefaults' && k !== '_posExtra'),
  ])];
  let authorBookId = null;
  if (!publisherAccount) {
    const email = (user.email || '').toLowerCase().trim();
    authorBookId = allIds.find(id => {
      const entry = stored[id] || DEFAULT_BOOKS[id];
      return !!email && ((entry && entry.authorEmail) || '').toLowerCase().trim() === email;
    }) || null;
    if (!authorBookId) return false;
  }
  const ids = publisherAccount ? allIds : [authorBookId];
  let flagged = false;
  try { flagged = ids.every(id => storageRead('fs_mode_' + id) === 'true'); } catch (_) { }
  if (!ids.length || !flagged) return false;
  const [copies, taxCenter] = await Promise.all([
    Promise.all(ids.map(id => cloud.peekCachedBook(id))),
    publisherAccount ? cloud.peekCachedSetting('taxCenter') : null,
  ]);
  if (copies.some(c => !c || typeof c !== 'object')) return false;
  // The server's catalogue may have arrived while the device was being read.
  if (!catalogueStillToCome()) return false;

  applyStoredCatalog(stored);
  ids.forEach((id, i) => {
    if (states[id]) return;
    const book = BOOKS[id];
    const st = { ...defaultState(book), ...copies[i] };
    ['doneIds', 'artistTransfers', 'artistPayouts', 'expenses'].forEach(k => { if (!st[k]) st[k] = []; });
    recomputeAfters(st, book);
    Object.defineProperty(st, '_preview', { value: true, enumerable: false, configurable: true });
    states[id] = st;
  });
  // The Tax Centre's own load replaces this object, and the mark with it,
  // merging in anything logged while it showed (keepPreviewEdits).
  if (taxCenter && typeof taxCenter === 'object') {
    showTaxCenterCopy(taxCenter);
  }
  noteCatalogueCopyShown();
  if (publisherAccount) {
    startPublisherSession();
    setActiveBook('all');
    showAppShell('publisher', null);
  } else {
    startAuthorSession(authorBookId);
    setActiveBook(authorBookId);
    showAppShell('author', authorBookId);
    showAuthorBookFrame(authorBookId);
  }
  let age = '';
  try { age = describeCopyAge(getLocalStorage()?.getItem(DEVICE_COPY_KEY), Date.now()); } catch (_) { }
  setSyncState('syncing', `<b>Firestore</b> · showing this device's copy${age ? ' ' + age : ''} · updating…`);
  renderCurrent();
  return true;
}

// Which database this device's mode flags chose last time (loadStorageFlags
// keeps a copy in localStorage): true/false, or null when it has never loaded
// them and startup has no guess to make.
export function startupCachedGlobalMode() {
  try {
    const v = storageRead('fs_mode_global');
    return v === 'true' ? true : v === 'false' ? false : null;
  } catch (_) { return null; }
}
