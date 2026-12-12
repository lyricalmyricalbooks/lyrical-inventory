// Room for the app on this device.
//
// The app keeps a lot on the device so it works with no signal: the books'
// copy from the cloud, changes waiting to upload, receipt photos, the app
// itself. A phone that is nearly full can refuse to keep any more, and the
// first sign used to be a change that silently didn't stick while offline.
//
// Check the browser quota separately from quick saves. Browsers account for
// strings differently, so test spare capacity before warning about quick saves.

import { readNotificationLog, removeNotification } from './notification-log.js';
import { dismissAppAlert, pushAppAlert } from './app-alert.js';
import { startWatch } from './watch-schedule.js';

export const SPACE_TIGHT = 0.8;
export const SPACE_FULL = 0.95;
// Browsers give a site about 5 MB of localStorage (counted in UTF-16 units).
export const QUICK_SAVE_LIMIT_BYTES = 5 * 1024 * 1024;
const CHECK_EVERY_MS = 12 * 60 * 60 * 1000;


/** A size in words: "640 MB", "1.2 GB". */
export function sizeWords(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  const MB = 1024 * 1024, GB = 1024 * MB;
  if (n >= GB) return `${(n / GB).toFixed(n < 10 * GB ? 1 : 0)} GB`;
  if (n >= MB) return `${Math.round(n / MB)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

/** Bytes this site's localStorage holds (two per character, conservative estimate). */
export function quickSaveBytes(store = typeof localStorage === 'undefined' ? null : localStorage) {
  if (!store) return 0;
  let chars = 0;
  try {
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      chars += String(key || '').length + String(store.getItem(key) || '').length;
    }
  } catch (_) { return 0; }
  return chars * 2;
}

// A temporary write tests room for another save without touching user keys.
// Only quota failures indicate pressure. Restricted storage is inconclusive.
function quickSavePressure(store) {
  if (!store?.removeItem || quickSaveBytes(store) < SPACE_TIGHT * QUICK_SAVE_LIMIT_BYTES) return null;
  const key = 'lm-space-probe-' + Math.random().toString(36).slice(2);
  try {
    if (store.getItem(key) !== null) return null;
    for (const chars of [256 * 1024, 8192]) {
      try {
        store.setItem(key, 'x'.repeat(chars));
      } catch (error) {
        if (error?.name !== 'QuotaExceededError' && error?.code !== 22) return null;
        continue;
      }
      store.removeItem(key);
      return chars === 8192 ? 'low' : null;
    }
    return 'critical';
  } catch (_) { return null; }
}

export function describeDeviceSpace({ usage = 0, quota = 0, pressure = null } = {}) {
  const overall = quota > 0 ? usage / quota : 0;
  if (pressure === 'critical' || (pressure === 'low' && overall < SPACE_FULL)) {
    const critical = pressure === 'critical';
    return {
      id: 'device-space',
      icon: '⚠',
      tone: critical ? 'failed' : 'offline',
      title: critical ? 'Very little room for quick saves' : 'Room for quick saves is running low',
      detail: 'This browser has limited room for offline changes. Stay online and check that changes have synced before closing the app. Avoid clearing site data while changes are pending.',
    };
  }
  if (overall < SPACE_TIGHT) return null;
  const full = overall >= SPACE_FULL;
  const pct = Math.min(100, Math.round(overall * 100));
  const where = `The app is using ${sizeWords(usage)} of the ${sizeWords(quota)} this browser lets it keep here (${pct}%).`;
  return {
    id: 'device-space',
    icon: '⚠',
    tone: full ? 'failed' : 'offline',
    title: full ? 'This device is out of room for the app' : 'This device is running low on room for the app',
    detail: `${where} ${full
      ? 'New changes may not be kept here while you’re offline. Connect to the internet so they upload, and free up space on the device.'
      : 'Everything is still saved. To stay safe offline, free up some space on the device (old photos, videos or downloads).'}`,
  };
}

/** One look. Returns the card it showed, or null. Never throws. */
export async function checkDeviceSpace({
  nav = typeof navigator === 'undefined' ? null : navigator,
  store = typeof localStorage === 'undefined' ? null : localStorage,
} = {}) {
  let usage = 0, quota = 0;
  try {
    const est = nav?.storage?.estimate ? await nav.storage.estimate() : null;
    usage = Number(est?.usage) || 0;
    quota = Number(est?.quota) || 0;
  } catch (_) { /* unsupported: judge on the quick-save space alone */ }
  const card = describeDeviceSpace({ usage, quota, pressure: quickSavePressure(store) });
  // The home screen also reads persisted notifications after a reload.
  const stale = readNotificationLog().filter(item => item.kind === 'device-space'
    && (!card || item.title !== card.title || item.detail !== card.detail));
  for (const item of stale) removeNotification(item.uid);
  if (card) {
    pushAppAlert(card);
    // Ask the browser not to clear the app's data when the device runs out.
    try { if (nav?.storage?.persist) await nav.storage.persist(); } catch (_) { /* not granted */ }
  } else {
    dismissAppAlert('device-space');
    if (stale.length) {
      try { globalThis.window?.onNotificationLogged?.(); } catch (_) { /* optional repaint */ }
    }
  }
  return card;
}

/** Look now and then twice a day while the app is open. */
export function startDeviceSpaceWatch({ store = typeof localStorage === 'undefined' ? null : localStorage, now = () => Date.now() } = {}) {
  // Always revalidate on startup, even if another tab checked recently.
  let last = -Infinity;
  return startWatch(() => {
    if (now() - last < CHECK_EVERY_MS) return;
    last = now();
    void checkDeviceSpace({ store });
  }, { intervalMs: 60 * 60 * 1000 });
}
