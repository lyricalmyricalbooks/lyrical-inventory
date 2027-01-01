// The one door to what is kept on this device. Nothing else in the app touches localStorage, sessionStorage or IndexedDB.
//
//   storageSet('lm-theme', 'dark')        kept until it is cleared; false when it could not be kept
//   readJson('lm-campaigns', [])          the fallback when it is missing or damaged
//   visitSet('lm-unlocked', 'publisher')  kept for this visit only: gone when the tab closes
//   openDatabase('lm-sync-overflow', 1, { queues: null })   for files, and anything too big for the two above
//
// Reading and saving here never throws. Two everyday things make the browser's own calls throw: site data blocked (even
// looking at localStorage raises an error) and a full device (the Big Cartel order copy alone can run to megabytes). A
// throw used to stop the app from starting, or turn a successful cloud save into an error halfway through.
//
// The practice profile swaps what is underneath for its own copy before anything else runs (test-profile-boot.js).

/** This device's storage as the browser gives it, for code that is handed a Storage; null when site data is blocked. @returns {Storage | null} */
export function getLocalStorage() {
  try {
    const s = globalThis.localStorage;
    return s && typeof s.getItem === 'function' ? s : null;
  } catch (_) {
    return null;
  }
}

/** The same for this visit: each tab has its own, and it goes when the tab closes. @returns {Storage | null} */
export function getSessionStorage() {
  try {
    const s = globalThis.sessionStorage;
    return s && typeof s.getItem === 'function' ? s : null;
  } catch (_) {
    return null;
  }
}

/** @param {Storage | null} store @param {string} key @returns {string | null} */
function readFrom(store, key) {
  try { return store ? store.getItem(key) : null; } catch (_) { return null; }
}

/** @param {Storage | null} store @param {string} key @param {string} value */
function keepIn(store, key, value) {
  try {
    if (!store) return false;
    store.setItem(key, value);
    return true;
  } catch (_) { return false; }
}

/** @param {Storage | null} store @param {string} key */
function dropFrom(store, key) {
  try {
    if (!store) return false;
    store.removeItem(key);
    return true;
  } catch (_) { return false; }
}

/** What was kept, or null when there is nothing. @param {string} key @returns {string | null} */
export function storageRead(key) { return readFrom(getLocalStorage(), key); }

/** What was kept, or `fallback`. @param {string} key @param {string} [fallback] @returns {string} */
export function storageGet(key, fallback = '') { return storageRead(key) ?? fallback; }

/** Keep this on the device. @param {string} key @param {string} value @returns {boolean} whether it was kept */
export function storageSet(key, value) { return keepIn(getLocalStorage(), key, value); }

/** @param {string} key @returns {boolean} whether it is gone */
export function storageRemove(key) { return dropFrom(getLocalStorage(), key); }

/** Every key that starts with this. @param {string} prefix @returns {string[]} */
export function storageKeys(prefix) {
  try { return Object.keys(getLocalStorage() || {}).filter((k) => k.startsWith(prefix)); } catch (_) { return []; }
}

/**
 * A list or record kept as JSON; `fallback` when it is missing, damaged, or something else altogether.
 * @template T
 * @param {string} key
 * @param {T} fallback
 * @returns {T | any}
 */
export function readJson(key, fallback) {
  try {
    const value = JSON.parse(storageRead(key) || 'null');
    return value && typeof value === 'object' ? value : fallback;
  } catch (_) { return fallback; }
}

/** @param {string} key @param {any} value @returns {boolean} whether it was kept */
export function writeJson(key, value) { return storageSet(key, JSON.stringify(value)); }

/**
 * A list kept as JSON, always safe to filter, map or spread. What is read back can be anything by then: cut short, edited by
 * hand, or kept as something other than a list by an older version of the app. Each of those reads as an empty list.
 * @param {string} key
 * @returns {any[]}
 */
export function readStoredList(key) {
  const value = readJson(key, []);
  return Array.isArray(value) ? value : [];
}

/** @param {string} key @returns {string | null} */
export function visitRead(key) { return readFrom(getSessionStorage(), key); }

/** @param {string} key @param {string} value @returns {boolean} whether it was kept */
export function visitSet(key, value) { return keepIn(getSessionStorage(), key, value); }

/** @param {string} key @returns {boolean} whether it is gone */
export function visitRemove(key) { return dropFrom(getSessionStorage(), key); }

/**
 * Open one of the device's databases, making whichever of `stores` it does not have yet. Rejects when the browser has none
 * or refuses.
 * @param {string} name
 * @param {number} version
 * @param {Record<string, string | null>} stores each store, and the field its rows are found by (null: a key given with each)
 * @param {IDBFactory | undefined} [idb]
 * @returns {Promise<IDBDatabase>}
 */
export function openDatabase(name, version, stores, idb = globalThis.indexedDB) {
  return new Promise((resolve, reject) => {
    if (!idb || typeof idb.open !== 'function') { reject(new Error('This browser keeps no files')); return; }
    const req = idb.open(name, version);
    req.onupgradeneeded = () => {
      for (const [store, keyPath] of Object.entries(stores)) {
        if (!req.result.objectStoreNames?.contains(store)) req.result.createObjectStore(store, keyPath ? { keyPath } : undefined);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
