// Which of the two cloud databases each book, and the app itself, is kept in: the first one it was built on, or the newer
// one every book was moved to. Kept in the cloud so every device agrees, with a copy on this device for the next start.
import { doc, fs, getDoc, setDoc } from './sdk.js';
import { storageRead, storageSet } from '../../lib/safe-storage.js';

// localStorage is used as a fast local cache only.
let _modeFlags = {}; // in-memory cache after loadStorageFlags() resolves

// While the flags are loading, the app can already be on screen (the startup
// preview in main.js) and a change made there must not be saved to the store
// the still-empty flags would pick. The writes below that choose a store by
// the flags wait for a load that is in progress; with none in progress they
// go ahead as before.
let _modeFlagsLoading = null;
export const modeFlagsSettled = () => _modeFlagsLoading || Promise.resolve();

export const loadStorageFlags = () => {
  _modeFlagsLoading = loadModeFlags().finally(() => { _modeFlagsLoading = null; });
  return _modeFlagsLoading;
};

async function loadModeFlags() {
  try {
    const snap = await getDoc(doc(fs, 'settings', 'modeFlags'));
    if (snap.exists()) {
      _modeFlags = snap.data() || {};
      // Write back to localStorage so the cache is warm for next startup. A
      // full device must not drop into the catch below, which would lay this
      // device's older flags over the ones just read from the server.
      try {
        Object.keys(_modeFlags).forEach(k => storageSet(k, String(_modeFlags[k])));
      } catch (e) { console.warn('[FB] Could not cache mode flags on this device', e); }
    } else {
      // First ever load — seed from whatever localStorage has (migration path)
      const keys = Object.keys(localStorage).filter(k => k.startsWith('fs_mode_'));
      keys.forEach(k => { _modeFlags[k] = storageRead(k) === 'true'; });
      if (keys.length > 0) {
        // Persist the local state to Firestore so other devices pick it up
        await setDoc(doc(fs, 'settings', 'modeFlags'), _modeFlags);
      }
    }
  } catch (e) {
    console.warn('[FB] Could not load mode flags from Firestore, using localStorage cache', e);
    // Fall back gracefully to localStorage
    const keys = Object.keys(localStorage).filter(k => k.startsWith('fs_mode_'));
    keys.forEach(k => { _modeFlags[k] = storageRead(k) === 'true'; });
  }
}

export const saveStorageFlags = async () => {
  try {
    await setDoc(doc(fs, 'settings', 'modeFlags'), _modeFlags);
  } catch (e) { console.error('[FB] Failed to save mode flags', e); }
};

export const bookIsMoved = (bookId) => {
  return _modeFlags['fs_mode_' + bookId] === true;
};

export const appIsMoved = () => {
  return _modeFlags['fs_mode_global'] === true;
};

export const moveApp = () => {
  _modeFlags['fs_mode_global'] = true;
  storageSet('fs_mode_global', 'true');
  saveStorageFlags();
};

export const moveAppBack = () => {
  _modeFlags['fs_mode_global'] = false;
  storageSet('fs_mode_global', 'false');
  saveStorageFlags();
};

export const setBookMoved = (bookId, enabled) => {
  _modeFlags['fs_mode_' + bookId] = enabled;
  storageSet('fs_mode_' + bookId, String(enabled));
  saveStorageFlags();
};

/** Another device, or the move itself, has put this book in the newer storage: this device follows. */
export function noteBookMoved(bookId) {
  _modeFlags['fs_mode_' + bookId] = true;
  storageSet('fs_mode_' + bookId, 'true'); // the flag in the cloud is what counts
}
