// The shop-wide records: the catalogue, the Tax Centre, and each screen's settings.
import { PERMANENT_WRITE_ERRORS, safeParse, withTimeout } from './records.js';
import { logClientError } from './reports.js';
import { auth, db, doc, fs, get, getDoc, getDocFromCache, getDocFromServer, ref, set, setDoc } from './sdk.js';
import { appIsMoved, modeFlagsSettled } from './which-storage.js';
import { settingLabel, settingSizeMessage, settingSizeReport } from '../../lib/book-size.js';
import { mergeSettingDoc, stableStringify } from '../../lib/merge-state.js';
import { showToast } from '../../lib/toast.js';

// Returns true when the write landed (or, for the merged settings, was kept on
// this device to merge and send once the cloud can be read — see
// writeMergedSetting), false when it didn't, and toasts on failure — the same
// contract saveBook has had all along.
//
// This is where production costs, payment links, the mailing list, campaigns,
// open calls, customer suppression and the notify endpoint are persisted. A
// failure used to be a console line nobody reads: the edit stayed on screen
// looking saved and was gone on the next load. Several callers wrap this in
// `try { … } catch (_) {}`, which was always dead code — it never threw — so
// there was nowhere else for the failure to surface either.
// Shared settings that are edited on more than one device and were written
// back whole: merge them against the copy this device last loaded instead (see
// mergeSettingDoc). `_settingsBase[key]` is that copy, as stored JSON.
const MERGED_SETTINGS = new Set(['catalog', 'taxCenter', 'booknetFeed', 'fairPlans']);

const _settingsBase = {};

function noteSettingsBase(key, json) {
  if (MERGED_SETTINGS.has(key) && typeof json === 'string') _settingsBase[key] = json;
}

// A merged setting whose cloud copy couldn't be read (offline, mostly) is not
// written blind: Firestore would queue the whole copy and send it on reconnect
// unmerged, wiping what other devices added meanwhile (their Tax Centre
// expenses, say), and the save would hang until then. It is kept here instead,
// with the base it was edited on, and merged and sent once the cloud can be
// read. A copy goes to localStorage too, so a reload offline doesn't lose it:
// the next load of that setting merges it back in (withPendingSetting).
const PENDING_SETTING_PREFIX = 'lm-pending-setting:';

const _pendingSettings = {};
let _settingsRetryTimer = null;

// Tied to the signed-in account, so another account signing in on this
// device never merges in (or sends with its own rights) a change it didn't make.
function pendingSettingKey(key) {
  const uid = (auth && auth.currentUser && auth.currentUser.uid) || 'anon';
  return `${PENDING_SETTING_PREFIX}${uid}:${key}`;
}

function keepPendingSetting(key, base, json) {
  _pendingSettings[key] = { base, json };
  try { localStorage.setItem(pendingSettingKey(key), JSON.stringify({ base, json })); } catch (_) { /* kept in memory */ }
}

function dropPendingSetting(key) {
  delete _pendingSettings[key];
  try { localStorage.removeItem(pendingSettingKey(key)); } catch (_) { /* nothing stored */ }
}

function scheduleSettingsRetry(ms = 30000) {
  clearTimeout(_settingsRetryTimer);
  _settingsRetryTimer = setTimeout(retryPendingSettings, ms);
}

// Writes to one merged setting run one after another, so a retry of a kept
// change and a fresh save can't both merge against the same base and land in
// the wrong order (the older copy overwriting the newer one in the cloud).
const _settingWrites = {};

function serialSettingWrite(key, fn) {
  const run = (_settingWrites[key] || Promise.resolve()).catch(() => {}).then(fn);
  _settingWrites[key] = run;
  return run;
}

async function retryPendingSettings() {
  clearTimeout(_settingsRetryTimer);
  _settingsRetryTimer = null;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  for (const key of Object.keys(_pendingSettings)) {
    try {
      await serialSettingWrite(key, () => {
        // Whatever is kept by the time this runs: a save queued ahead of it
        // may already have sent (and dropped) it.
        const kept = _pendingSettings[key];
        const local = kept && safeParse(kept.json);
        if (!kept) return null;
        if (!local) { dropPendingSetting(key); return null; }
        return writeMergedSetting(key, local);
      });
    } catch (e) {
      if (e && PERMANENT_WRITE_ERRORS.has(e.code)) {
        console.error(`[FB] settings/${key}: the cloud refused the kept change`, e);
        dropPendingSetting(key);
        showToast(`⚠ Could not save ${key === 'catalog' ? 'the book list' : key === 'taxCenter' ? 'the Tax Centre' : `your ${settingLabel(key)}`} to the cloud (${e.code}). Your last change was not uploaded.`, 'err', 8000);
        continue;
      }
      console.warn(`[FB] settings/${key}: retry failed`, e);
      scheduleSettingsRetry();
    }
  }
}

if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('online', () => { retryPendingSettings(); });

// The value to show for a merged setting just read as `cloudJson`: the cloud
// copy, with any change this device kept from an earlier session merged in.
function withPendingSetting(key, cloudJson) {
  let stored = null;
  try { stored = safeParse(localStorage.getItem(pendingSettingKey(key))); } catch (_) { /* none */ }
  const pending = _pendingSettings[key] || stored;
  if (!pending || typeof pending.json !== 'string') return safeParse(cloudJson);
  const local = safeParse(pending.json);
  if (!local) { dropPendingSetting(key); return safeParse(cloudJson); }
  const res = mergeSettingDoc(pending.base, cloudJson, local);
  const value = res.merged ? res.value : local;
  // Now made on top of the copy just read, and still to be sent.
  keepPendingSetting(key, cloudJson, JSON.stringify(value));
  scheduleSettingsRetry(0);
  return value;
}

// Returns 'pending' when the change was kept on this device to send later.
async function writeMergedSetting(key, data) {
  const target = doc(fs, 'settings', key);
  const localJson = JSON.stringify(data);
  // Unchanged since this device loaded it or last saved it: the merge below
  // would keep whatever the cloud holds now and write it straight back, so
  // skip the read and the write. Several background checks (postage sweeps,
  // start-up repairs) save the Tax Centre whether or not they changed it.
  if (_settingsBase[key] === localJson) { dropPendingSetting(key); return data; }
  const deferPending = (reason, err) => {
    console.warn(`[FB] settings/${key}: ${reason}`, err);
    const already = Object.prototype.hasOwnProperty.call(_pendingSettings, key);
    keepPendingSetting(key, _settingsBase[key], localJson);
    if (typeof navigator === 'undefined' || navigator.onLine !== false) scheduleSettingsRetry();
    if (!already) {
      showToast('Saved on this device. It uploads when the connection is back.', 'ok', 4000);
    }
    return 'pending';
  };
  if (typeof navigator !== 'undefined' && navigator.onLine === false && Object.prototype.hasOwnProperty.call(_settingsBase, key)) {
    return deferPending('offline, kept to send later');
  }
  let value = data;
  if (Object.prototype.hasOwnProperty.call(_settingsBase, key)) {
    try {
      const snap = await withTimeout(getDocFromServer(target), 10000, 'cloud read timed out');
      const res = mergeSettingDoc(_settingsBase[key], snap.exists() ? snap.data().data : null, data);
      if (res.merged) {
        value = res.value;
        if (res.conflicts.length) console.warn(`[FB] settings/${key}: changed on two devices, this device's version kept`, res.conflicts);
      }
    } catch (e) {
      // Offline or unreadable: keep it to merge and send later (see above).
      return deferPending('could not read the cloud copy to merge, kept to send later', e);
    }
  }
  try {
    await withTimeout(setDoc(target, { data: JSON.stringify(value), ts: Date.now() }), 12000, 'cloud save timed out');
  } catch (e) {
    if (e && PERMANENT_WRITE_ERRORS.has(e.code)) throw e;
    if (Object.prototype.hasOwnProperty.call(_settingsBase, key)) {
      return deferPending('could not write to cloud yet, kept to send later', e);
    }
    throw e;
  }
  // The base is this device's copy, not the merged result: the screen still shows
  // this copy, so the next save must treat whatever the other device added as
  // theirs to keep, not as something this device deleted.
  _settingsBase[key] = localJson;
  // Sent. Anything kept from an earlier failed save is in it: each save sends
  // the whole setting as this device holds it.
  dropPendingSetting(key);
  return value;
}

// Warn once per session per shared record when it passes 70% of one cloud
// record, and again if it goes over (see settingSizeReport).
const _settingSizeWarned = new Map();

function checkSettingSize(key, data) {
  let report;
  try { report = settingSizeReport(JSON.stringify(data)); } catch (_) { return; }
  if (report.level === 'ok' || _settingSizeWarned.get(key) === report.level) return;
  _settingSizeWarned.set(key, report.level);
  showToast(settingSizeMessage(report, key), report.level === 'over' ? 'err' : 'warn', 9000);
  logClientError({ kind: 'setting-size', message: `${key} ${report.bytes}/${report.limit} bytes (${report.level})` });
}

export const saveSettings = async (key, data) => {
  checkSettingSize(key, data);
  // A Tax Centre still showing the device's copy from startup (main.js marks
  // it _preview) is not saved: it may be missing what another device added.
  if (key === 'taxCenter' && data && data._preview) {
    showToast('Kept on this device. It uploads as soon as the latest Tax Centre has loaded.', 'ok', 4000);
    return false;
  }
  try {
    await modeFlagsSettled();
    if (appIsMoved()) {
      if (MERGED_SETTINGS.has(key)) {
        await serialSettingWrite(key, () => writeMergedSetting(key, data));
        return true;
      }
      const write = setDoc(doc(fs, 'settings', key), { data: JSON.stringify(data), ts: Date.now() });
      // Offline, Firestore keeps the write on this device and sends it when
      // the connection returns, but its promise only settles once the server
      // answers. Awaiting it left Save buttons and the book form stuck until
      // then, so offline the write is left to finish in the background.
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        write.catch(e => {
          console.error('fbSaveSettings (sent after reconnect) failed', e);
          showToast(`⚠ Your ${settingLabel(key)} couldn’t be saved online, so this change may be gone after a reload. Check your connection and try again.`, 'err', 5000);
        });
        return true;
      }
      await withTimeout(write, 12000, 'settings save timed out');
      return true;
    }
    await set(ref(db, `lyrical/settings/${key}`), { data: JSON.stringify(data), ts: Date.now() });
    return true;
  } catch (e) {
    console.error("fbSaveSettings failed", e);
    showToast(`⚠ Your ${settingLabel(key)} couldn’t be saved online, so this change may be gone after a reload. Check your connection and try again.`, 'err', 5000);
    return false;
  }
};

// `opts.global` reads from the store a startup read guessed before the mode
// flags arrived (see initStartup in main.js); left out, the loaded flags decide.
const useGlobalStore = (opts) => (opts && typeof opts.global === 'boolean' ? opts.global : appIsMoved());

export const loadSettings = async (key, opts) => {
  try {
    if (useGlobalStore(opts)) {
      const s = await getDoc(doc(fs, 'settings', key));
      if (s.exists()) {
        noteSettingsBase(key, s.data().data);
        return MERGED_SETTINGS.has(key) ? withPendingSetting(key, s.data().data) : safeParse(s.data().data);
      }
      // Transparent fallback: Firestore doc missing — read from RTDB
      console.warn(`[FB] settings/${key} not in Firestore, reading from RTDB`);
      const rtSnap = await get(ref(db, `lyrical/settings/${key}`));
      return rtSnap.exists() ? safeParse(rtSnap.val().data) : null;
    }
    const s = await get(ref(db, `lyrical/settings/${key}`));
    return s.exists() ? safeParse(s.val().data) : null;
  } catch (e) {
    console.error("fbLoadSettings failed", e);
    // `strict` callers need to tell "couldn't read it" apart from "there is
    // none yet": saving an empty list over one that was never read wipes it.
    if (opts && opts.strict) throw e;
    return null;
  }
};

// Same contract as saveSettings. A dropped catalog write loses a book's
// title, price, print run or artist split, so it must not fail quietly either.
export const saveCatalog = async (catalog) => {
  try {
    await modeFlagsSettled();
    if (appIsMoved()) {
      await serialSettingWrite('catalog', () => writeMergedSetting('catalog', catalog));
      return true;
    }
    await set(ref(db, `lyrical/settings/catalog`), { data: JSON.stringify(catalog), ts: Date.now() });
    return true;
  } catch (e) {
    console.error("fbSaveCatalog failed", e);
    showToast('⚠ Could not save the catalog to the cloud — your change may be lost on reload', 'err', 5000);
    return false;
  }
};

// Rules-readable ownership map: { bookId: authorEmailLower }. Stored as PLAIN
// fields (not the usual { data: <stringified JSON> } blob) so the security
// rules — which cannot parse JSON strings — can verify an author only writes
// their own book. Written to BOTH backends so ownership resolves whichever
// store a book lives in. Publisher-only; the rules reject author settings writes.
export const saveBookOwners = async (owners) => {
  const clean = {};
  Object.keys(owners || {}).forEach(id => {
    const email = String(owners[id] || '').toLowerCase().trim();
    if (email) clean[id] = email;
  });
  // authorEmails: { <email, dots as commas>: true } — lets the settings read
  // rules ask "is the caller an author of ANY book?" (RTDB keys can't hold '.').
  const authorEmails = {};
  Object.keys(clean).forEach(id => { authorEmails[clean[id].replace(/\./g, ',')] = true; });
  if (Object.keys(authorEmails).length) clean.authorEmails = authorEmails;
  try { await set(ref(db, 'lyrical/settings/bookOwners'), clean); }
  catch (e) { console.error('fbSaveBookOwners (RTDB) failed', e); }
  // Sent on every publisher sign-in and every catalog save, but the owners
  // rarely change: check the server's copy and only write when it differs. A
  // read costs a third of a write. Offline or unreadable: write, as before.
  try {
    let same = false;
    try {
      const current = await getDocFromServer(doc(fs, 'settings', 'bookOwners'));
      same = current.exists() && stableStringify(current.data()) === stableStringify(clean);
    } catch (_) { /* can't see the server copy */ }
    if (!same) await setDoc(doc(fs, 'settings', 'bookOwners'), clean);
  }
  catch (e) { console.error('fbSaveBookOwners (Firestore) failed', e); }
};

export const loadCatalog = async (opts) => {
  try {
    if (useGlobalStore(opts)) {
      const s = await getDoc(doc(fs, 'settings', 'catalog'));
      if (s.exists()) { noteSettingsBase('catalog', s.data().data); return withPendingSetting('catalog', s.data().data); }
      // Transparent fallback: Firestore doc missing — read from RTDB
      console.warn('[FB] catalog not in Firestore, reading from RTDB');
      const rtSnap = await get(ref(db, `lyrical/settings/catalog`));
      return rtSnap.exists() ? safeParse(rtSnap.val().data) : null;
    }
    const s = await get(ref(db, `lyrical/settings/catalog`));
    return s.exists() ? safeParse(s.val().data) : null;
  } catch (e) {
    // Rethrow: null means "no catalog exists"; a failed read must stay distinct
    // so the caller never writes the default books over the real catalog.
    console.error("fbLoadCatalog failed", e); throw e;
  }
};

// What this device's Firestore cache holds for the catalogue and for one book,
// read without the network, or null. Only for the startup preview in main.js
// (showStartupPreview), which paints it while the server copy loads and never
// saves it.
export const peekCachedCatalog = async () => {
  try {
    const s = await getDocFromCache(doc(fs, 'settings', 'catalog'));
    return s.exists() ? safeParse(s.data().data) : null;
  } catch (_) { return null; } // not cached on this device
};

export const peekCachedSetting = async (key) => {
  try {
    const s = await getDocFromCache(doc(fs, 'settings', key));
    return s.exists() ? safeParse(s.data().data) : null;
  } catch (_) { return null; }
};
