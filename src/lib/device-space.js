// Room for the app on this device.
//
// The app keeps a lot on the device so it works with no signal: the books'
// copy from the cloud, changes waiting to upload, receipt photos, the app
// itself. A phone that is nearly full can refuse to keep any more, and the
// first sign used to be a change that silently didn't stick while offline.
//
// Twice a day this asks the browser how much room the app has and how much it
// uses, and how full the small quick-save space (localStorage, about 5 MB in
// every browser) is. Past four-fifths of either, one calm card says so in
// plain words, and the browser is asked to keep the app's data rather than
// clear it when space runs low. The card goes away by itself once there is
// room again.

import { dismissAppAlert, pushAppAlert } from './app-alert.js';
import { startWatch } from './watch-schedule.js';

export const SPACE_TIGHT = 0.8;
export const SPACE_FULL = 0.95;
// Browsers give a site about 5 MB of localStorage (counted in UTF-16 units).
export const QUICK_SAVE_LIMIT_BYTES = 5 * 1024 * 1024;
const CHECK_EVERY_MS = 12 * 60 * 60 * 1000;
const STAMP_KEY = 'lm-device-space-checked';

/** A size in words: "640 MB", "1.2 GB". */
export function sizeWords(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  const MB = 1024 * 1024, GB = 1024 * MB;
  if (n >= GB) return `${(n / GB).toFixed(n < 10 * GB ? 1 : 0)} GB`;
  if (n >= MB) return `${Math.round(n / MB)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

/** Bytes this site's localStorage holds (two per character, as browsers count it). */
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

/**
 * What to say about the room left, or null when there's plenty.
 * `usage`/`quota` from navigator.storage.estimate() (either may be missing);
 * `quickSave` from quickSaveBytes().
 */
export function describeDeviceSpace({ usage = 0, quota = 0, quickSave = 0 } = {}) {
  const overall = quota > 0 ? usage / quota : 0;
  const quick = quickSave / QUICK_SAVE_LIMIT_BYTES;
  const worst = Math.max(overall, quick);
  if (worst < SPACE_TIGHT) return null;
  const full = worst >= SPACE_FULL;
  const pct = Math.min(100, Math.round(worst * 100));
  const where = overall >= quick
    ? `The app is using ${sizeWords(usage)} of the ${sizeWords(quota)} this browser lets it keep here (${pct}%).`
    : `The app’s quick-save space on this device is ${pct}% full.`;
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
  const card = describeDeviceSpace({ usage, quota, quickSave: quickSaveBytes(store) });
  if (card) {
    pushAppAlert(card);
    // Ask the browser not to clear the app's data when the device runs out.
    try { if (nav?.storage?.persist) await nav.storage.persist(); } catch (_) { /* not granted */ }
  } else {
    dismissAppAlert('device-space');
  }
  return card;
}

/** Look now and then twice a day while the app is open. */
export function startDeviceSpaceWatch({ store = typeof localStorage === 'undefined' ? null : localStorage, now = () => Date.now() } = {}) {
  return startWatch(() => {
    try {
      const last = Number(store?.getItem(STAMP_KEY)) || 0;
      if (now() - last < CHECK_EVERY_MS) return;
      store?.setItem(STAMP_KEY, String(now()));
    } catch (_) { /* blocked storage: still look */ }
    void checkDeviceSpace({ store });
  }, { intervalMs: 60 * 60 * 1000 });
}
