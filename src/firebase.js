import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import { getDatabase, ref, set, onValue, get, push, remove } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-database.js";
import { getAuth, signInWithPopup, reauthenticateWithPopup, GoogleAuthProvider, signOut, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import { getStorage, ref as sRef, uploadBytesResumable, getDownloadURL } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-storage.js";
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, doc, setDoc, getDoc, getDocs, getDocFromServer, getDocsFromServer, getDocFromCache, getDocsFromCache, collection, onSnapshot, deleteDoc, writeBatch, runTransaction, query, where, limit, deleteField } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { getFunctions, httpsCallable, connectFunctionsEmulator } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-functions.js";
import { receiptDuplicate } from './lib/receipt-finder.js';
import { ALL_PARTS, LIST_PARTS, assembleParts, emptyPart, splitState, stitchState, mergePart, mergeSettingDoc, mergeStoresOwed, partsToCompare, stableStringify } from './lib/merge-state.js';
import { readOldCopyCached, oldCopyCache } from './lib/old-copy-cache.js';
import { findOldOnly } from './lib/old-storage.js';
import { planWebsitePublish } from './lib/website-link.js';
import { adoptDecision, compareCopies, movedElsewhere } from './lib/storage-mode.js';
import { isTestProfileActive, installSandboxBackend } from './lib/test-profile.js';
import { storageSet, storageRead } from './lib/safe-storage.js';
import { chunkCount, joinStored, pieceId, textsFromDocs, writesFor } from './lib/stored-chunks.js';
import { settingSizeMessage, settingSizeReport, settingLabel } from './lib/book-size.js';

const firebaseConfig = {
  apiKey:"AIzaSyB0BTOjfUFZKCVth9eR8iN0mvfkpRIFKSI",
  authDomain:"lyricalmyrical-37c46.firebaseapp.com",
  databaseURL:"https://lyricalmyrical-37c46-default-rtdb.firebaseio.com",
  projectId:"lyricalmyrical-37c46",
  storageBucket:"lyricalmyrical-37c46.firebasestorage.app",
  messagingSenderId:"448719824639",
  appId:"1:448719824639:web:2aa79291b13bf6716ececa"
};
const app = initializeApp(firebaseConfig);
const db = getDatabase(app);
const auth = getAuth(app);
const storage = getStorage(app);
const fns = getFunctions(app, 'us-central1');
if (typeof location !== 'undefined' && (location.hostname === 'localhost' || location.hostname === '127.0.0.1') && window.localStorage?.getItem('lm-use-fn-emulator') === '1') {
  try { connectFunctionsEmulator(fns, '127.0.0.1', 5001); } catch (_) { /* already connected */ }
}
// Enable IndexedDB-backed offline persistence so Firestore reads/writes keep
// working without a connection and sync when it returns — essential for the POS
// at markets on flaky signal. Multi-tab manager keeps several open tabs in sync
// and avoids the single-tab persistence lock error. Falls back to the default
// in-memory cache if IndexedDB is unavailable (e.g. private browsing).
let fs;
try {
  fs = initializeFirestore(app, {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
  });
} catch (e) {
  console.warn('[FB] Firestore persistent cache unavailable, using memory cache', e);
  fs = initializeFirestore(app, {});
}
const googleProvider = new GoogleAuthProvider();

window._fbAuth = auth;
window._fbStorage = storage;
window._firestore = fs;

// ─────────────────────────────────────────────
// MODE FLAGS
// ─────────────────────────────────────────────
// ─────────────────────────────────────────────
// MODE FLAGS — stored in Firestore so ALL devices stay in sync.
// localStorage is used as a fast local cache only.
// ─────────────────────────────────────────────
let _modeFlags = {}; // in-memory cache after _fbLoadModeFlags() resolves

// While the flags are loading, the app can already be on screen (the startup
// preview in main.js) and a change made there must not be saved to the store
// the still-empty flags would pick. The writes below that choose a store by
// the flags wait for a load that is in progress; with none in progress they
// go ahead as before.
let _modeFlagsLoading = null;
const modeFlagsSettled = () => _modeFlagsLoading || Promise.resolve();

window._fbLoadModeFlags = () => {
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

window._fbSaveModeFlags = async () => {
  try {
    await setDoc(doc(fs, 'settings', 'modeFlags'), _modeFlags);
  } catch (e) { console.error('[FB] Failed to save mode flags', e); }
};

window._useFirestoreForBook = (bookId) => {
  return _modeFlags['fs_mode_' + bookId] === true;
};

window._useFirestoreGlobal = () => {
  return _modeFlags['fs_mode_global'] === true;
};

window._enableFirestoreGlobal = () => {
  _modeFlags['fs_mode_global'] = true;
  storageSet('fs_mode_global', 'true');
  window._fbSaveModeFlags();
};

window._disableFirestoreGlobal = () => {
  _modeFlags['fs_mode_global'] = false;
  storageSet('fs_mode_global', 'false');
  window._fbSaveModeFlags();
};

window._setBookFirestoreMode = (bookId, enabled) => {
  _modeFlags['fs_mode_' + bookId] = enabled;
  storageSet('fs_mode_' + bookId, String(enabled));
  window._fbSaveModeFlags();
};

// A book added after the one-time move to Firestore was never flagged, so it
// kept saving to the old Realtime Database, where the website link can't read
// it. When it loads, move it over — copy, check, then switch:
//   1. copy its old-storage records into Firestore, in one transaction that
//      refuses if any Firestore part appeared meanwhile;
//   2. read the copy back from the server and compare it with the old copy
//      (storage-mode.js compareCopies) — it must be identical;
//   3. only then flag the book, so nothing ever reads a half-made copy.
// Anything short of an identical copy removes what was written and leaves the
// book where it was, to try again next time. The old copy is never deleted.
// Returns { decision, state? }: 'adopted' (state = the checked copy), 'kept',
// 'skip' or 'unknown'.
window._fbAdoptBook = async (bookId) => {
  const base = {
    publisher: !!(auth.currentUser && window.IS_PUBLISHER),
    global: window._useFirestoreGlobal(),
    flagged: window._useFirestoreForBook(bookId),
  };
  if (adoptDecision({ ...base, hasFirestoreData: false }) === 'skip') return { decision: 'skip' };
  let hasFirestoreData = null;
  try {
    const snap = await getDocsFromServer(collection(fs, 'books', bookId, 'data'));
    hasFirestoreData = !snap.empty;
  } catch (e) {
    console.warn('[FB] could not check the new storage for %s; trying next time', bookId, e);
  }
  const decision = adoptDecision({ ...base, hasFirestoreData });
  if (decision !== 'adopt') return { decision };
  const partRefs = ALL_PARTS.map(p => bookPartRef(bookId, p));
  let wrote = false;
  let written = [];
  try {
    const old = await get(ref(db, `lyrical/books/${bookId}`));
    const oldJson = old.exists() ? (old.val() || {}).data : null;
    if (!oldJson) {
      // A new book with nothing saved anywhere yet: its first save goes to Firestore.
      window._setBookFirestoreMode(bookId, true);
      return { decision: 'adopted', state: null };
    }
    const oldState = JSON.parse(oldJson);
    const parts = splitState(oldState);
    wrote = await runTransaction(fs, async (tx) => {
      const snaps = await Promise.all(partRefs.map(r => tx.get(r)));
      if (snaps.some(s => s.exists())) return false;
      written = ALL_PARTS.flatMap(name => stageRecord(tx, id => bookPartRef(bookId, id), name, JSON.stringify(parts[name])));
      return true;
    });
    if (!wrote) return { decision: 'unknown' };
    const back = await getDocsFromServer(collection(fs, 'books', bookId, 'data'));
    const raw = bookTexts(back);
    const copy = stitchState(assembleParts(raw).parts);
    if (!compareCopies(oldState, copy).identical) throw new Error('the copy did not match the old records');
    if (!window._fsHashes) window._fsHashes = {};
    window._fsHashes[bookId] = Object.fromEntries(ALL_PARTS.map(p => [p, raw[p]]));
    // Switch over durably (throws if the flag can't be saved, so the unflagged
    // copy is removed below), and only then switch this device.
    await setDoc(doc(fs, 'settings', 'modeFlags'), { ['fs_mode_' + bookId]: true }, { merge: true });
    _modeFlags['fs_mode_' + bookId] = true;
    try { localStorage.setItem('fs_mode_' + bookId, 'true'); } catch (_) { /* the server flag is what counts */ }
    // Another device that read the flags before the switch may have saved a
    // sale to the old storage after it was read above. Read it again now the
    // switch is on the server: anything new is handed back (`late`) for the
    // caller to add through the normal save. Later stragglers still show up
    // in the Storage check.
    let late = [];
    try {
      const again = await get(ref(db, `lyrical/books/${bookId}`));
      const againJson = again.exists() ? (again.val() || {}).data : null;
      if (againJson && againJson !== oldJson) late = compareCopies(JSON.parse(againJson), copy).onlyInOld;
    } catch (e) { console.warn('[FB] could not re-read the old storage for %s; the Storage check will compare it', bookId, e); }
    console.info('[FB] %s moved to the new storage and checked', bookId);
    return { decision: 'adopted', state: copy, late };
  } catch (e) {
    console.warn('[FB] could not move %s to the new storage; it stays where it was', bookId, e);
    if (wrote) {
      try {
        const batch = writeBatch(fs);
        written.forEach(id => batch.delete(bookPartRef(bookId, id)));
        await batch.commit();
      } catch (cleanup) { console.warn('[FB] could not remove the unchecked copy of %s', bookId, cleanup); }
    }
    return { decision: 'unknown' };
  }
};

// A book's new-storage (Firestore) copy as the SERVER holds it, or null when
// it has none. Read-only: the storage check must not trust this device's cache
// or a save still waiting to upload.
window._fbReadNewBookCopy = async (bookId) => {
  const snap = await getDocsFromServer(collection(fs, 'books', bookId, 'data'));
  if (snap.empty) return null;
  return stitchState(assembleParts(bookTexts(snap)).parts);
};

// Record, once, when website orders started coming in. Read from the server in
// a transaction, so a device whose cache hasn't seen the saved day yet can't
// overwrite it. Returns the day that is on record.
window._fbMarkLinkSwitchedOn = async (at) => {
  if (!auth.currentUser || !window.IS_PUBLISHER) throw new Error('Publisher access required');
  const r = doc(fs, 'websiteLink', 'app');
  return runTransaction(fs, async (tx) => {
    const snap = await tx.get(r);
    const existing = snap.exists() ? (snap.data() || {}).importConsentAt : '';
    if (typeof existing === 'string' && existing) return existing;
    tx.set(r, { importConsentAt: String(at) }, { merge: true });
    return String(at);
  });
};

// Settings › Cloud costs: the summary the website writes each morning
// (websiteLink/cloudCosts, which the publisher can already read), or null before the first one. Read-only here.
window._fbReadCloudCosts = async () => {
  if (!auth.currentUser || !window.IS_PUBLISHER) return null;
  const snap = await getDoc(doc(fs, 'websiteLink', 'cloudCosts'));
  return snap.exists() ? snap.data() : null;
};

// A book's old-storage (Realtime Database) copy, parsed, or null. Read-only:
// the storage check compares it with the copy the app now uses. Only the
// record's `ts` stamp is downloaded when this device already holds the copy
// with that stamp (lib/old-copy-cache.js) — the whole record otherwise.
// With { withStamp: true } it returns { state, ts }: `ts` is when the old copy
// was last written, which says whether it has changed since the owner looked.
window._fbReadOldBookCopy = async (bookId, { withStamp = false } = {}) => {
  const path = `lyrical/books/${bookId}`;
  let stamp = null;
  const json = await readOldCopyCached(bookId, {
    readTs: async () => {
      const s = await get(ref(db, `${path}/ts`));
      const ts = s.exists() ? s.val() : null;
      stamp = typeof ts === 'number' ? ts : null;
      return stamp;
    },
    readFull: async () => {
      const s = await get(ref(db, path));
      const v = s.exists() ? (s.val() || {}) : {};
      if (typeof v.ts === 'number') stamp = v.ts;
      return v.data ? { json: v.data, ts: v.ts } : null;
    },
    cache: oldCopyCache,
  });
  const state = json ? JSON.parse(json) : null;
  return withStamp ? { state, ts: stamp } : state;
};

// ─────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────
const safeParse = (str) => {
  if (!str || typeof str !== 'string') return null;
  try { return JSON.parse(str); } catch (e) { return null; }
};

// ─────────────────────────────────────────────
// RECORDS IN PIECES (lib/stored-chunks.js)
// A book part or a backup too big for one Firestore document is kept as a
// marker record plus `<name>@1`, `<name>@2`… pieces. These read and write
// that form; everything above them sees the same single JSON text as before.
// ─────────────────────────────────────────────
const bookPartRef = (bookId, name) => doc(fs, 'books', bookId, 'data', name);

// A book's `data` collection as { part: text }, pieces joined. Throws when a
// piece is missing, like an unreadable part does: never read half a history.
const bookTexts = (snap) => textsFromDocs(snap.docs.map(d => ({ id: d.id, fields: d.data() || {} })));

// Reads one record and its pieces inside a transaction, so the merge sees
// the whole text and the commit is refused if any piece changes meanwhile.
async function readRecordTx(tx, recordRef, pieceRefFor) {
  const head = await tx.get(recordRef);
  if (!head.exists()) return { exists: false, text: null, chunks: 0 };
  const fields = head.data() || {};
  const n = chunkCount(fields);
  const pieces = n ? await Promise.all(Array.from({ length: n }, (_, i) => tx.get(pieceRefFor(i + 1)))) : [];
  const text = joinStored(fields, i => {
    const p = pieces[i - 1];
    return p && p.exists() ? (p.data() || {}).data : undefined;
  });
  return { exists: true, text, chunks: n };
}

// Queues the writes that store `text` as record `name` on a transaction or a
// write batch (both have set/delete): the record, its pieces, and the delete
// of pieces it no longer needs. Returns the ids it touched.
function stageRecord(writer, refFor, name, text, oldChunks = 0) {
  const { sets, deletes } = writesFor(name, text, { oldChunks });
  sets.forEach(([id, fields]) => writer.set(refFor(id), fields));
  deletes.forEach(id => writer.delete(refFor(id)));
  return sets.map(([id]) => id);
}

// ─────────────────────────────────────────────
// FILE STORAGE (Receipts)
// ─────────────────────────────────────────────
window._fbUploadReceipt = async (file, path, opts = {}) => {
  const storageRef = sRef(storage, `receipts/${path}`);
  const metadata = opts && opts.contentType ? { contentType: opts.contentType } : undefined;
  return new Promise((resolve, reject) => {
    const signal = opts && opts.signal;
    if (signal && signal.aborted) {
      reject(signal.reason || new Error('Upload cancelled'));
      return;
    }
    const uploadTask = metadata
      ? uploadBytesResumable(storageRef, file, metadata)
      : uploadBytesResumable(storageRef, file);
    let settled = false;
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener('abort', onAbort);
      fn(val);
    };
    const onAbort = () => {
      try { uploadTask.cancel(); } catch (_) { /* ignore */ }
      finish(reject, signal.reason || new Error('Upload cancelled'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    uploadTask.on('state_changed',
      (snap) => {
        if (typeof opts?.onProgress === 'function' && snap) {
          try { opts.onProgress(snap); } catch (_) { /* ignore */ }
        }
      },
      (err) => finish(reject, err),
      async () => {
        try {
          const url = await getDownloadURL(uploadTask.snapshot.ref);
          finish(resolve, url);
        } catch (err) {
          finish(reject, err);
        }
      }
    );
  });
};

window._fbDeleteReceipt = async (url) => {
  if (!url || !url.includes('firebasestorage')) return;
  try {
    const { getStorage: gStorage, ref: gRef, deleteObject } = await import("https://www.gstatic.com/firebasejs/13.4.0/firebase-storage.js");
    const st = gStorage();
    const fileRef = gRef(st, url);
    await deleteObject(fileRef);
  } catch (e) {
    console.error("Firebase deletion failed", e);
    if (typeof window.showToast === 'function') {
      window.showToast('⚠ Could not delete cloud file — it may still exist in storage', 'warn', 4000);
    }
  }
};

// ─────────────────────────────────────────────
// AUTH
// ─────────────────────────────────────────────
window._fbSignInWithGoogle = () => signInWithPopup(auth, googleProvider);
window._fbSignOut = () => signOut(auth);
window._fbOnAuthStateChanged = (cb) => onAuthStateChanged(auth, cb);
// The signed-in user's ID token, for the Apps Script webhook (see lib/gas-auth.js).
window._fbGetIdToken = async () => (auth.currentUser ? auth.currentUser.getIdToken() : '');

// Gmail permission is incremental, separate from normal app sign-in.
//
// `prompt: 'consent'` used to be forced here, which made Google re-run the full
// consent screen on every single connect — the reason the publisher had to
// grant Gmail access again every time they opened the finder. Google only
// prompts when a scope has not been granted yet, so dropping it turns a repeat
// connect into a popup that opens and closes on its own.
//
// Returns the expiry alongside the token so the caller can reuse a live token
// and reconnect exactly once it has actually lapsed, rather than guessing.
window._fbConnectReceiptGmail = async () => {
  if (!auth.currentUser || !window.IS_PUBLISHER) throw new Error('Sign in as publisher first');
  const provider = new GoogleAuthProvider();
  provider.addScope('https://www.googleapis.com/auth/gmail.readonly');
  provider.setCustomParameters({ login_hint: auth.currentUser.email });
  const result = await reauthenticateWithPopup(auth.currentUser, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  if (!credential?.accessToken) throw new Error('Google did not grant Gmail access');
  // Google's tokens last an hour. Expire ours a few minutes early so a scan
  // never starts on a token that dies halfway through it.
  const seconds = Number(result?._tokenResponse?.oauthExpireIn);
  const lifetime = Number.isFinite(seconds) && seconds > 0 ? seconds : 3600;
  return { token: credential.accessToken, expiresAt: Date.now() + Math.max(60, lifetime - 300) * 1000 };
};

// Append against the latest global ledger, atomically. The finder outbox
// handles offline retry; an imported receipt is acknowledged only after commit.
window._fbCommitFoundReceipt = async (expense, draft) => {
  if (!auth.currentUser || !window.IS_PUBLISHER) throw new Error('Publisher access required');
  if (!window._useFirestoreGlobal()) throw new Error('Enable global Firestore storage before importing receipts');
  return runTransaction(fs, async transaction => {
    const target = doc(fs, 'settings', 'taxCenter');
    const snapshot = await transaction.get(target);
    if (!snapshot.exists()) throw new Error('Save Tax Centre settings to Firestore before importing receipts');
    const current = JSON.parse(snapshot.data().data);
    const expenses = current.businessExpenses || [];
    const duplicate = receiptDuplicate(draft, expenses);
    if (!duplicate) {
      current.businessExpenses = [expense, ...expenses];
      transaction.set(target, { data: JSON.stringify(current), ts: Date.now() });
    }
    return { expense: duplicate || expense, duplicate: !!duplicate };
  });
};

// ─────────────────────────────────────────────
// PER-BOOK DATA
// ─────────────────────────────────────────────
// Saves a book's state, merging rather than clobbering when another device got
// there first.
//
// window._fsHashes[bookId][part] holds the last per-part JSON this device knows
// the server had (set by _fbLoad, refreshed by the _fbWatch snapshots and after
// each write). That makes it the merge base. Before overwriting a dirty part
// this now reads the server copy: if it still matches the base, nothing else
// has touched it and the write is a plain overwrite exactly as before. If it
// has moved on, the two versions are three-way merged against the base instead
// of one silently replacing the other.
//
// Returns { ok, merged, state, conflicts }. `state` is the stitched result and
// is only meaningful when `merged` is true — saveState() writes it back into
// the local state so the UI shows the reconciled data rather than the version
// it tried to save. ok:false means the server copy could not be read, so
// nothing was written and the caller should queue and retry rather than risk
// overwriting a change it cannot see.
// A copy of the merge base for a book, so a change queued offline can carry it.
window._fbBaseFor = (bookId) => ({ ...((window._fsHashes || {})[bookId] || {}) });

window._fbSave = async (bookId, json, opts = {}) => {
  try {
    if (window._useFirestoreForBook(bookId)) {
      const parts = splitState(JSON.parse(json));

      if (!window._fsHashes) window._fsHashes = {};
      if (!window._fsHashes[bookId]) window._fsHashes[bookId] = {};
      const hashes = window._fsHashes[bookId];

      const partNames = Object.keys(parts);
      const changed = partNames.filter(p => hashes[p] !== JSON.stringify(parts[p]));
      if (!changed.length) return { ok: true, merged: false };
      const dirty = partsToCompare(changed);
      // The merge base is what this edit was made on top of, fixed NOW, before
      // the server read below. The live listener moves `hashes` to the newest
      // server copy, so reading it after the await (or, for a change queued
      // offline, at flush time) made another device's edit look like our own
      // starting point and the write overwrote it. A queued change carries the
      // base it was made on in `opts.base`.
      const base = opts.base || { ...hashes };

      // The merge, as a pure step over the server's copies (`snaps`, in the
      // order of `dirty`, each { exists, text } with any pieces joined): which
      // parts to write, and the merged state if another device's change had
      // to be folded in.
      const hasMetaDirty = dirty.includes('metadata');
      const readParts = hasMetaDirty ? dirty : [...dirty, 'metadata'];

      const mergeForSave = (snaps) => {
        const emptyFor = emptyPart;
        const merged = { ...parts };
        const conflicts = [];
        let didMerge = false;
        const snapByPart = Object.fromEntries(readParts.map((p, i) => [p, snaps[i]]));

        dirty.forEach((p) => {
          const snap = snapByPart[p];
          const remoteJson = snap.exists ? snap.text : null;
          const baseJson = Object.prototype.hasOwnProperty.call(base, p) ? base[p] : null;
          if (remoteJson === baseJson) return; // nobody else touched it

          // Diverged. A null base (this device never read the part — a fresh tab
          // that wrote before loading, or a change queued by an older build) is
          // treated as empty and flagged as unknown, which makes the merge a
          // union: it may keep a row the other device deleted, but it will never
          // drop one (dropping loses money) or count a sale both sides already
          // hold twice (doubling invents it).
          didMerge = true;
          const remoteVal = remoteJson != null ? (safeParse(remoteJson) ?? emptyFor(p)) : emptyFor(p);
          const baseVal = baseJson != null ? (safeParse(baseJson) ?? emptyFor(p)) : emptyFor(p);
          const res = mergePart(p, baseVal, remoteVal, parts[p], { baseKnown: baseJson != null });
          merged[p] = res.value;
          res.conflicts.forEach(c => conflicts.push(c));
        });

        // What each store owes, from both devices' sales and payments. Needs a known starting point for both parts.
        if (didMerge && base.stores != null && base.ledger != null && dirty.includes('stores')) {
          const at = (texts) => ({ stores: safeParse(texts.stores) ?? [], ledger: safeParse(texts.ledger) ?? [] });
          const textOf = (p) => (snapByPart[p].exists ? snapByPart[p].text : '[]');
          mergeStoresOwed({ base: at(base), remote: at({ stores: textOf('stores'), ledger: textOf('ledger') }), local: parts, merged, conflicts });
        }

        // If another part diverged and metadata wasn't in `dirty`, three-way merge
        // metadata too before _normalizeMergedState recomputes derived totals,
        // so we never overwrite another device's invoices/payoutRequests/invoiceSeq.
        if (didMerge && !hasMetaDirty) {
          const metaSnap = snapByPart.metadata;
          const remoteMetaJson = metaSnap && metaSnap.exists ? metaSnap.text : null;
          const baseMetaJson = Object.prototype.hasOwnProperty.call(base, 'metadata') ? base.metadata : null;
          if (remoteMetaJson !== baseMetaJson && remoteMetaJson != null) {
            const remoteMetaVal = safeParse(remoteMetaJson) ?? emptyFor('metadata');
            const baseMetaVal = baseMetaJson != null ? (safeParse(baseMetaJson) ?? emptyFor('metadata')) : emptyFor('metadata');
            const metaRes = mergePart('metadata', baseMetaVal, remoteMetaVal, parts.metadata, { baseKnown: baseMetaJson != null });
            merged.metadata = metaRes.value;
            metaRes.conflicts.forEach(c => conflicts.push(c));
          }
        }

        let stitched = stitchState(merged);

        // Let the app recompute the values derived from the merged rows (stock,
        // revenue, per-entry running balance) before any of it is persisted, so
        // the stored blob is self-consistent in a single write.
        if (didMerge && typeof window._normalizeMergedState === 'function') {
          try { stitched = window._normalizeMergedState(bookId, stitched) || stitched; }
          catch (e) { console.error('[FB] merge normalize failed', e); }
        }

        // A part just read from the server is compared with what the server
        // holds, not with this device's last-known copy: when the merge happens
        // to land back on that copy (say the totals came out as they were
        // before the other device's change), comparing with it skipped the
        // write and left the server's part out of step with the rest.
        const serverJson = {};
        readParts.forEach((p, i) => { serverJson[p] = snaps[i].exists ? snaps[i].text : null; });
        const finalParts = splitState(stitched);
        const pending = [];
        Object.keys(finalParts).forEach(p => {
          const partJson = JSON.stringify(finalParts[p]);
          const known = Object.prototype.hasOwnProperty.call(serverJson, p) ? serverJson[p] : hashes[p];
          if (known !== partJson) pending.push({ part: p, partJson });
        });
        return { pending, didMerge, stitched, conflicts };
      };

      // Read the server's current copy of every part we're about to change,
      // merge, and write, as ONE transaction. Reading first and writing in a
      // separate step left a gap: another device's save landing between the
      // read and the write was overwritten without being merged, and its sale
      // was gone. A transaction's reads always go to the server (never this
      // device's cache), and if any part it read changes before the commit,
      // Firestore refuses the commit and runs the whole merge again on the
      // newer copy. So everything below runs once per attempt and must not
      // change anything outside the transaction until it has committed.
      let readDone = false;
      let result;
      try {
        result = await runTransaction(fs, async (tx) => {
          const refFor = id => bookPartRef(bookId, id);
          const read = p => readRecordTx(tx, refFor(p), i => refFor(pieceId(p, i)));
          const snaps = await Promise.all(readParts.map(read));
          const outcome = mergeForSave(snaps);
          // A part the merge changed without this device having changed it
          // (say the recomputed totals) wasn't read above. Its piece count is
          // needed to drop pieces it no longer uses, and every read has to
          // come before the first write.
          const pieceCounts = Object.fromEntries(readParts.map((p, i) => [p, snaps[i].chunks]));
          const unread = outcome.pending.map(x => x.part).filter(p => !(p in pieceCounts));
          const heads = await Promise.all(unread.map(p => tx.get(refFor(p))));
          unread.forEach((p, i) => { pieceCounts[p] = heads[i].exists() ? chunkCount(heads[i].data()) : 0; });
          readDone = true;
          outcome.pending.forEach(({ part, partJson }) => {
            stageRecord(tx, refFor, part, partJson, pieceCounts[part]);
          });
          return outcome;
        });
      } catch (txErr) {
        if (readDone) throw txErr; // the write itself failed: handled below as before
        // Can't see the server, so we can't know what we'd be overwriting.
        // Leave the write unmade; saveState queues it and retries with backoff.
        console.warn('[FB] pre-write read failed, not overwriting', txErr);
        return { ok: false, merged: false, reason: 'read-failed' };
      }
      const { pending, didMerge, stitched, conflicts } = result;

      // Advance the base only once the server has actually taken the write.
      // Updating it alongside the setDoc call (as this did before) meant a
      // failed write still marked the part clean, so the next save skipped it
      // and the change was never retried — it just stopped existing anywhere
      // but this tab.
      pending.forEach(({ part, partJson }) => { hashes[part] = partJson; });

      return { ok: true, merged: didMerge, state: didMerge ? stitched : null, conflicts };
    }
    // Another device may have moved this book to Firestore since this one read
    // its flags (_fbAdoptBook). Writing here then would strand the change in the
    // old storage: switch this device over and let the queue send it to
    // Firestore instead (an ok:false save is kept and retried, never dropped).
    if (window._useFirestoreGlobal()) {
      let serverFlags = null;
      try { serverFlags = (await getDocFromServer(doc(fs, 'settings', 'modeFlags'))).data() || {}; } catch (_) { /* offline: the old path as before */ }
      if (movedElsewhere({ global: true, flaggedHere: false, serverFlags, bookId })) {
        _modeFlags['fs_mode_' + bookId] = true;
        try { localStorage.setItem('fs_mode_' + bookId, 'true'); } catch (_) { /* the server flag is what counts */ }
        if (typeof window.showToast === 'function') {
          window.showToast('This book moved to the new storage on another device. Your change is saved and will upload; reload the app to see live updates.', 'warn', 7000);
        }
        return { ok: false, merged: false, reason: 'moved' };
      }
    }
    await set(ref(db, `lyrical/books/${bookId}`), { data: json, ts: Date.now() });
    return { ok: true, merged: false };
  } catch (e) {
    console.error("fbSave failed", e);
    const permanent = !!(e && PERMANENT_WRITE_ERRORS.has(e.code));
    if (typeof window.showToast === 'function') {
      window.showToast(
        permanent
          ? `⚠ Cloud save rejected (${e.code}) — check your permissions or data size`
          : '⚠ Save to cloud failed — check connection',
        'err',
        permanent ? 6000 : 4000
      );
    }
    return { ok: false, merged: false, permanent, code: e?.code || '', reason: permanent ? e.code : 'write-failed' };
  }
};

window._fbLoad = async (bookId) => {
  try {
    if (window._useFirestoreForBook(bookId)) {
      // One collection read instead of a getDoc per part. Every part is needed
      // on every load, so this bills the same number of document reads but
      // costs one round trip instead of eight — and loadAllBooks() fires this
      // for every book at once, so the saving multiplies by the catalog size.
      const snaps = await getDocs(collection(fs, 'books', bookId, 'data'));

      // Pieces joined: a part too big for one record is stored in pieces.
      const raw = bookTexts(snaps);

      const { parts, present } = assembleParts(raw);
      const hasData = present.length > 0;

      if (!window._fsHashes) window._fsHashes = {};
      if (!window._fsHashes[bookId]) window._fsHashes[bookId] = {};

      // Seed the merge base for every part, including the ones with no stored
      // document: those are known-empty rather than unknown, which is what lets
      // the next _fbSave tell "nothing there yet" apart from "never read it".
      ALL_PARTS.forEach(name => {
        window._fsHashes[bookId][name] = present.includes(name)
          ? raw[name]
          : JSON.stringify(parts[name]);
      });

      if (!hasData) {
        // Transparent fallback: this book is flagged for Firestore but NONE of
        // its per-part docs exist there — almost always because it was never
        // migrated and its data still lives in the Realtime Database. Returning
        // null here would surface as an empty book (lost sales, payouts, ledger)
        // and could overwrite the real data on the next save. So read the RTDB
        // copy instead — mirroring the settings/catalog fallback.
        console.warn(`[FB] book ${bookId} has no Firestore data, reading from RTDB`);
        const rt = await get(ref(db, `lyrical/books/${bookId}`));
        if (!rt.exists()) return null; // genuinely empty book — let caller seed defaults
        const rtData = rt.val().data;
        // Self-heal: copy the RTDB state into Firestore NOW. Without this the
        // live watcher (_fbWatch) attached right after load would read the still
        // -empty Firestore docs, stitch an empty state, and immediately clobber
        // the data we just recovered. _fbSave slices + writes the parts (this
        // book is flagged Firestore, so it targets Firestore) and refreshes the
        // part hashes, so the watcher's first snapshot carries real data.
        try { await window._fbSave(bookId, rtData); }
        catch (e) { console.error(`[FB] RTDB→Firestore self-heal failed for ${bookId}`, e); }
        return rtData;
      }

      return JSON.stringify(stitchState(parts));
    }
    const s = await get(ref(db, `lyrical/books/${bookId}`));
    return s.exists() ? s.val().data : null;
  } catch (e) {
    // Rethrow: a failed read is not an empty book. Returning null made callers
    // seed defaults over the real ledger on the next save.
    console.error("fbLoad failed", e); throw e;
  }
};

let _fsWatchUnsubs = {};

// Surface live-sync listener failures to the user instead of dying silently in
// the console. A failed watcher means edits from other devices stop arriving
// while the UI keeps looking healthy — the user should know. Rate-limited so
// the eight per-part listeners failing at once produce one toast, not eight.
let _lastWatchErrToast = 0;
function _reportWatchError(scope, err) {
  console.error(`${scope} failed`, err);
  const now = Date.now();
  if (now - _lastWatchErrToast < 30000) return;
  _lastWatchErrToast = now;
  if (typeof window.showToast === 'function') {
    const denied = err && (err.code === 'permission-denied' || err.code === 'PERMISSION_DENIED');
    window.showToast(denied
      ? '⚠ Live sync stopped: no permission for this book — changes from other devices won\'t appear'
      : '⚠ Live sync interrupted — changes from other devices may not appear until you reload', 'err', 6000);
  }
}

window._fbWatch = (bookId, cb) => {
  try {
    if (window._useFirestoreForBook(bookId)) {
      if (_fsWatchUnsubs[bookId]) {
        _fsWatchUnsubs[bookId].forEach(u => u());
      }
      _fsWatchUnsubs[bookId] = [];

      if (!window._fsHashes) window._fsHashes = {};
      if (!window._fsHashes[bookId]) window._fsHashes[bookId] = {};

      // A single collection listener replaces the eight per-document ones this
      // used to open. With every book watched at startup that was 8×N live
      // listeners for data that always has to be applied together anyway.
      //
      // It also removes the "wait until all eight have reported once" dance:
      // a collection snapshot is already a complete, consistent view, so the
      // first one can be handed straight to the callback. Deleted parts simply
      // stop appearing in the snapshot and assembleParts restores their empty
      // default, which is what the old per-document !exists() branch did.
      const collRef = collection(fs, 'books', bookId, 'data');
      const unsub = onSnapshot(collRef, (snap) => {
        try {
          const raw = bookTexts(snap);

          const { parts, present } = assembleParts(raw);

          // Only advance the merge base for parts that actually have a stored
          // document — same as before. A part with no document keeps whatever
          // base it already had rather than being marked clean-and-empty.
          present.forEach(name => { window._fsHashes[bookId][name] = raw[name]; });

          // stitchState keeps a fixed key order so JSON.stringify is stable —
          // prevents false-positive hash mismatches vs _fbLoad output.
          cb(JSON.stringify(stitchState(parts)));
        } catch (err) {
          // One unparseable document used to break only its own listener and
          // leave the other seven live. Now they share a callback, so an
          // uncaught throw here would kill live sync for the whole book —
          // report it the same way a listener failure is reported instead.
          _reportWatchError('Watch book data', err);
        }
      }, err => _reportWatchError('Watch book data', err));
      _fsWatchUnsubs[bookId].push(unsub);
      return;
    }
    onValue(ref(db, `lyrical/books/${bookId}`), s => { if (s.exists()) cb(s.val().data); },
      err => _reportWatchError('RTDB watch', err));
  } catch (e) { console.error("fbWatch setup failed", e); }
};

// ─────────────────────────────────────────────
// CLIENT ERROR REPORTING
// ─────────────────────────────────────────────
// Append-only sink for the window.onerror / unhandledrejection handlers in
// main.js. Any signed-in user can create a row (an author's broken screen is
// exactly as worth knowing about as the publisher's) but only the publisher can
// read or clear them — see the clientErrors rule in firestore.rules.
//
// Never throws and never toasts: this runs on the failure path, so a reporting
// problem must stay invisible rather than becoming a second visible fault.
// Fire-and-forget on purpose; the caller does not await a diagnostic write.
window._fbLogClientError = async (entry) => {
  try {
    if (!entry || !window._useFirestoreGlobal()) return;
    await setDoc(doc(collection(fs, 'clientErrors')), {
      ...entry,
      email: (auth.currentUser && auth.currentUser.email) || '',
      ts: entry.ts || Date.now(),
    });
  } catch (e) {
    // Swallowed deliberately — see above. console only, no re-report.
    console.warn('[FB] client error report failed', e);
  }
};

// The publisher's read of the reports since `sinceMs` (Settings › Problems
// this week). At most 500, newest kept: enough to see what keeps happening.
window._fbReadClientErrors = async (sinceMs) => {
  if (!window._useFirestoreGlobal()) return [];
  const snap = await getDocs(query(collection(fs, 'clientErrors'), where('ts', '>=', Number(sinceMs) || 0), limit(500)));
  const rows = [];
  snap.forEach(d => rows.push(d.data()));
  return rows;
};

// Reports older than `beforeMs` are deleted, up to 400 a run (one batch), so
// the collection never grows without end. Run at most daily by the caller.
window._fbPruneClientErrors = async (beforeMs) => {
  if (!window._useFirestoreGlobal()) return 0;
  const snap = await getDocs(query(collection(fs, 'clientErrors'), where('ts', '<', Number(beforeMs) || 0), limit(400)));
  if (snap.empty) return 0;
  const batch = writeBatch(fs);
  snap.forEach(d => batch.delete(d.ref));
  await batch.commit();
  return snap.size;
};

// ─────────────────────────────────────────────
// AUTHOR SUBMISSIONS
// ─────────────────────────────────────────────
// Throws on failure — deliberately, and this is the whole point.
//
// This used to swallow the error and return normally. Both callers in main.js
// wrap it in a try/catch that inspects the error and shows "⚠ Failed to submit
// order" or a permission-denied message, and none of that could ever run: the
// author saw "✓ Order submitted for approval", the log recorded a success, an
// email went to the publisher announcing the submission, and the sale did not
// exist anywhere. Author submissions do not go through the offline sync queue,
// so nothing else was going to notice either.
window._fbSubmitActivity = async (bookId, type, data) => {
  try {
    if (window._useFirestoreForBook(bookId)) {
      const collRef = collection(fs, 'submissions', bookId, type);
      await setDoc(doc(collRef), { data: JSON.stringify(data), ts: Date.now() });
      return;
    }
    const newRef = push(ref(db, `lyrical/submissions/${bookId}/${type}`));
    await set(newRef, { data: JSON.stringify(data), ts: Date.now() });
  } catch (e) {
    console.error("fbSubmit failed", e);
    throw e;
  }
};

let _fsSubUnsubs = {};
window._fbWatchSubmissions = (bookId, cb) => {
  try {
    if (window._useFirestoreForBook(bookId)) {
      if (_fsSubUnsubs[bookId]) _fsSubUnsubs[bookId].forEach(unsub => unsub());
      _fsSubUnsubs[bookId] = [];
      let combinedData = {};
      // Track which sub-collections have delivered at least one snapshot so we
      // don't call notify() with half-populated data on slow mobile connections.
      const initializedTypes = new Set();
      const TYPES = ['expenses', 'sales'];
      const notify = () => cb((combinedData.expenses || combinedData.sales) ? combinedData : null);
      TYPES.forEach(type => {
        const collRef = collection(fs, 'submissions', bookId, type);
        const unsub = onSnapshot(collRef, (snapshot) => {
          if (!combinedData[type]) combinedData[type] = {};
          snapshot.docChanges().forEach(change => {
            if (change.type === 'removed') delete combinedData[type][change.doc.id];
            else combinedData[type][change.doc.id] = change.doc.data();
          });
          if (Object.keys(combinedData[type]).length === 0) delete combinedData[type];
          initializedTypes.add(type);
          // Only notify once both sub-collections have had their first snapshot
          if (initializedTypes.size === TYPES.length) notify();
        }, (err) => _reportWatchError('Sub watch', err));
        _fsSubUnsubs[bookId].push(unsub);
      });
      return;
    }
    onValue(ref(db, `lyrical/submissions/${bookId}`), s => cb(s.exists() ? s.val() : null),
      err => _reportWatchError('RTDB sub watch', err));
  } catch (e) { console.error("fbWatchSub failed", e); }
};

// Permanently delete every Firebase artifact for a book: per-book state
// (Firestore parts + RTDB), submissions, and any live watchers. Called from
// deleteBook() so removed books don't reappear when their data is re-watched.
window._fbDeleteBook = async (bookId) => {
  try {
    // Tear down active watchers so onSnapshot callbacks can't reinstate state.
    if (_fsWatchUnsubs[bookId]) {
      _fsWatchUnsubs[bookId].forEach(u => { try { u(); } catch (_) {} });
      delete _fsWatchUnsubs[bookId];
    }
    if (_fsSubUnsubs[bookId]) {
      _fsSubUnsubs[bookId].forEach(u => { try { u(); } catch (_) {} });
      delete _fsSubUnsubs[bookId];
    }
    if (window._fsHashes && window._fsHashes[bookId]) delete window._fsHashes[bookId];

    const subTypes = ['expenses', 'sales'];

    if (window._useFirestoreForBook(bookId)) {
      // Atomic, so a deleted book can't come back half-alive: the old
      // per-document deletes could drop `hist` and leave `metadata` behind,
      // which is enough for the book to reappear with its stock counts intact
      // and no sales to explain them. Deleting a missing document is a no-op in
      // Firestore, so parts that were never written don't need tolerating.
      // A part kept in pieces has more documents than ALL_PARTS names, so
      // delete whatever the collection holds as well.
      const ids = new Set(ALL_PARTS);
      const stored = await getDocs(collection(fs, 'books', bookId, 'data')).catch(() => null);
      if (stored) stored.forEach(d => ids.add(d.id));
      const batch = writeBatch(fs);
      ids.forEach(id => batch.delete(bookPartRef(bookId, id)));
      await batch.commit().catch(e => console.error('fbDeleteBook parts failed', e));
      for (const type of subTypes) {
        // A Firestore book's submissions live in Firestore, so list them there.
        const snap = await getDocs(collection(fs, 'submissions', bookId, type)).catch(() => null);
        if (snap && !snap.empty) {
          await Promise.all(snap.docs.map(d => deleteDoc(d.ref).catch(() => {})));
        }
      }
    }
    // Always wipe RTDB copies too — books may have lived there before migration.
    await remove(ref(db, `lyrical/books/${bookId}`)).catch(() => {});
    await remove(ref(db, `lyrical/submissions/${bookId}`)).catch(() => {});
  } catch (e) {
    console.error('fbDeleteBook failed', e);
  }
};

window._fbDeleteSubmission = async (bookId, type, subId) => {
  try {
    if (window._useFirestoreForBook(bookId)) {
      await deleteDoc(doc(fs, 'submissions', bookId, type, subId));
      return true;
    }
    await remove(ref(db, `lyrical/submissions/${bookId}/${type}/${subId}`));
    return true;
  } catch (e) { console.error("fbDeleteSub failed", e); return false; }
};

// ─────────────────────────────────────────────
// GLOBAL SETTINGS
// ─────────────────────────────────────────────
// Returns true when the write landed (or, for the merged settings, was kept on
// this device to merge and send once the cloud can be read — see
// writeMergedSetting), false when it didn't, and toasts on failure — the same
// contract _fbSave has had all along.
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
// The cloud refused the write for good (no permission, too big): retrying
// every 30 seconds would never land and bills a read each time.
const PERMANENT_WRITE_ERRORS = new Set(['permission-denied', 'invalid-argument', 'resource-exhausted', 'failed-precondition']);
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
        if (typeof window.showToast === 'function') {
          window.showToast(`⚠ Could not save ${key === 'catalog' ? 'the book list' : key === 'taxCenter' ? 'the Tax Centre' : `your ${settingLabel(key)}`} to the cloud (${e.code}). Your last change was not uploaded.`, 'err', 8000);
        }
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

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(label), { code: 'deadline-exceeded', timedOut: true })), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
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
    if (!already && typeof window.showToast === 'function') {
      window.showToast('Saved on this device. It uploads when the connection is back.', 'ok', 4000);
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
  if (typeof window.showToast === 'function') window.showToast(settingSizeMessage(report, key), report.level === 'over' ? 'err' : 'warn', 9000);
  window._fbLogClientError?.({ kind: 'setting-size', message: `${key} ${report.bytes}/${report.limit} bytes (${report.level})` });
}

window._fbSaveSettings = async (key, data) => {
  checkSettingSize(key, data);
  // A Tax Centre still showing the device's copy from startup (main.js marks
  // it _preview) is not saved: it may be missing what another device added.
  if (key === 'taxCenter' && data && data._preview) {
    if (typeof window.showToast === 'function') window.showToast('Kept on this device. It uploads as soon as the latest Tax Centre has loaded.', 'ok', 4000);
    return false;
  }
  try {
    await modeFlagsSettled();
    if (window._useFirestoreGlobal()) {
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
          if (typeof window.showToast === 'function') {
            window.showToast(`⚠ Your ${settingLabel(key)} couldn’t be saved online, so this change may be gone after a reload. Check your connection and try again.`, 'err', 5000);
          }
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
    if (typeof window.showToast === 'function') {
      window.showToast(`⚠ Your ${settingLabel(key)} couldn’t be saved online, so this change may be gone after a reload. Check your connection and try again.`, 'err', 5000);
    }
    return false;
  }
};

// `opts.global` reads from the store a startup read guessed before the mode
// flags arrived (see initStartup in main.js); left out, the loaded flags decide.
const useGlobalStore = (opts) => (opts && typeof opts.global === 'boolean' ? opts.global : window._useFirestoreGlobal());

window._fbLoadSettings = async (key, opts) => {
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

// ─────────────────────────────────────────────
// EMAIL RECEIPT INBOX  (Gmail add-on → app)
// The Gmail add-on writes draft expenses here as { data: JSON, ts, source }.
// The app watches the collection live and surfaces them in the existing
// "Import Receipts from Email" review screen.
// ─────────────────────────────────────────────
let _inboxUnsub = null;
window._fbWatchEmailInbox = (cb) => {
  try {
    if (_inboxUnsub) { try { _inboxUnsub(); } catch (_) {} _inboxUnsub = null; }
    const collRef = collection(fs, 'emailReceiptInbox');
    _inboxUnsub = onSnapshot(collRef, (snap) => {
      const items = [];
      snap.forEach(d => {
        const raw = d.data() || {};
        const draft = safeParse(raw.data) || {};
        items.push({ ...draft, _inboxId: d.id, _ts: raw.ts || 0 });
      });
      items.sort((a, b) => (b._ts || 0) - (a._ts || 0));
      cb(items);
    }, (err) => console.error('inbox watch failed', err));
  } catch (e) { console.error('fbWatchEmailInbox failed', e); }
};

window._fbDeleteInboxItem = async (id) => {
  try { await deleteDoc(doc(fs, 'emailReceiptInbox', id)); }
  catch (e) { console.error('fbDeleteInboxItem failed', e); }
};

// ─────────────────────────────────────────────
// WEBSITE LINK  (website ↔ inventory app — docs/website-link.md)
// The website's Cloud Functions write each paid order into websiteOrders/{id}
// and set `pending`. This app turns it into ledger rows through its normal
// save path, then — in ONE transaction that re-reads the server's copy of the
// books — publishes the stock feed, marks the orders it brought in, and sends
// back any label bought here. Nothing outside writes into a book's own data.
// ─────────────────────────────────────────────
let _webOrdersUnsub = null;
window._fbWatchWebsiteOrders = (cb, onErr) => {
  try {
    if (_webOrdersUnsub) { try { _webOrdersUnsub(); } catch (_) {} _webOrdersUnsub = null; }
    const pendingOrders = query(collection(fs, 'websiteOrders'), where('pending', '==', true));
    _webOrdersUnsub = onSnapshot(pendingOrders, (snap) => {
      const docs = [];
      snap.forEach(d => docs.push({ id: d.id, ...(d.data() || {}) }));
      cb(docs, { fromCache: !!(snap.metadata && snap.metadata.fromCache) });
    }, (err) => {
      console.error('website orders watch failed', err);
      if (typeof onErr === 'function') onErr(err);
    });
    return () => { if (_webOrdersUnsub) { try { _webOrdersUnsub(); } catch (_) {} _webOrdersUnsub = null; } };
  } catch (e) {
    console.error('fbWatchWebsiteOrders failed', e);
    if (typeof onErr === 'function') onErr(e);
    return null;
  }
};

// websiteLink/website is the website's heartbeat; websiteLink/app is ours.
let _webLinkUnsub = null;
window._fbWatchWebsiteLinkStatus = (cb, onErr) => {
  try {
    if (_webLinkUnsub) { try { _webLinkUnsub(); } catch (_) {} _webLinkUnsub = null; }
    // With metadata changes, so the caller also hears when this device's saved copy is confirmed by
    // the server (the website's heartbeat in a saved copy can be hours old).
    _webLinkUnsub = onSnapshot(collection(fs, 'websiteLink'), { includeMetadataChanges: true }, (snap) => {
      const out = { website: null, app: null, catalog: null };
      snap.forEach(d => { if (d.id === 'website' || d.id === 'app' || d.id === 'catalog') out[d.id] = d.data() || {}; });
      cb(out, { fromCache: !!(snap.metadata && snap.metadata.fromCache) });
    }, (err) => {
      console.error('website link status watch failed', err);
      if (typeof onErr === 'function') onErr(err);
    });
    return () => { if (_webLinkUnsub) { try { _webLinkUnsub(); } catch (_) {} _webLinkUnsub = null; } };
  } catch (e) {
    console.error('fbWatchWebsiteLinkStatus failed', e);
    if (typeof onErr === 'function') onErr(e);
    return null;
  }
};

// This app's to-do list for the website (websiteLink/app.todo), replaced whole.
// Like every Firestore write it is kept on this device while offline and sent
// when the connection is back; the promise settles once the server answers.
window._fbWriteAppTodo = async (todo) => {
  if (!auth.currentUser || !window.IS_PUBLISHER) throw new Error('Publisher access required');
  await setDoc(doc(fs, 'websiteLink', 'app'), { todo }, { mergeFields: ['todo'] });
  return true;
};

// "Add to the app" saved a book: ask the website to link its edition `key` to
// it (websiteLink/app.linkRequests[key]). Other keys are kept (a merge), and
// `drop` lists old requests to remove so the map stays within the rules' bound.
window._fbRequestWebsiteLink = async (key, value, drop = []) => {
  if (!auth.currentUser || !window.IS_PUBLISHER) throw new Error('Publisher access required');
  const linkRequests = { [String(key)]: { inventoryBookId: String(value.inventoryBookId), at: String(value.at) } };
  (drop || []).forEach(k => { if (k !== key) linkRequests[String(k)] = deleteField(); });
  await setDoc(doc(fs, 'websiteLink', 'app'), { linkRequests }, { merge: true });
  return true;
};

// "Not a book for the app" (at = ISO) or its undo (at = null) for one website edition.
window._fbSetShopBookDismissed = async (key, at, drop = []) => {
  if (!auth.currentUser || !window.IS_PUBLISHER) throw new Error('Publisher access required');
  const dismissedShopBooks = { [String(key)]: at ? String(at) : deleteField() };
  (drop || []).forEach(k => { if (k !== key) dismissedShopBooks[String(k)] = deleteField(); });
  await setDoc(doc(fs, 'websiteLink', 'app'), { dismissedShopBooks }, { merge: true });
  return true;
};

const WEB_LINK_PARTS = ['hist', 'ledger', 'metadata'];

// One transaction:
//   reads   settings/catalog, the involved websiteOrders docs, and the hist /
//           ledger / metadata parts of every book involved — all from the
//           SERVER, so a device holding a stale copy can't send the stock feed
//           backwards or mark an order it never actually saved
//   decides with planWebsitePublish (src/lib/website-link.js, unit-tested)
//   writes  websiteStockFeed/{book}, websiteOrders/{id} (imported, pending,
//           app.* only) and websiteLink/app
// Books still in the Realtime Database can't be read inside a Firestore
// transaction; they come back in `blocked` and nothing is published for them.
window._fbPublishWebsiteLink = async ({ bookIds = [], marks = [], shipments = [], testShipments = [], heldOrders = [], build = '', device = '' } = {}) => {
  if (!auth.currentUser || !window.IS_PUBLISHER) throw new Error('Publisher access required');
  const empty = { feeds: 0, accepted: [], refused: [], sent: [], current: [], blocked: [], unavailable: [], unreadable: [] };
  if (!window._useFirestoreGlobal()) return { ok: false, reason: 'old-storage', ...empty };
  const orderIds = [...new Set([
    ...marks.map(m => m && m.orderId),
    ...shipments.map(s => s && s.orderId),
    ...testShipments.map(t => t && t.orderId),
  ].filter(Boolean).map(String))];
  const requested = [...new Set((bookIds || []).filter(Boolean).map(String))];

  return runTransaction(fs, async (tx) => {
    const now = new Date().toISOString();
    const orderSnaps = await Promise.all(orderIds.map(id => tx.get(doc(fs, 'websiteOrders', id))));
    const orderDocs = {};
    orderIds.forEach((id, i) => { orderDocs[id] = orderSnaps[i].exists() ? orderSnaps[i].data() : null; });

    const involved = new Set(requested);
    marks.forEach(m => Object.keys((m && m.effect) || {}).forEach(id => involved.add(id)));
    Object.values(orderDocs).forEach(d => {
      if (d && d.web && d.web.books && typeof d.web.books === 'object') Object.keys(d.web.books).forEach(id => involved.add(id));
    });
    const blocked = [...involved].filter(id => !window._useFirestoreForBook(id));
    const readable = [...involved].filter(id => window._useFirestoreForBook(id));

    const catalogSnap = await tx.get(doc(fs, 'settings', 'catalog'));
    // Each part with its pieces joined (a big sales history is kept in
    // pieces, see lib/stored-chunks.js). A piece that can't be read leaves
    // the book out, like an unreadable part always has.
    const readPart = async (id, p) => {
      try {
        return await readRecordTx(tx, bookPartRef(id, p), i => bookPartRef(id, pieceId(p, i)));
      } catch (e) {
        console.warn(`[FB] website link: ${id}/${p} could not be read`, e);
        return { exists: true, text: null, chunks: 0 };
      }
    };
    const partSnaps = await Promise.all(readable.flatMap(id => WEB_LINK_PARTS.map(p => readPart(id, p))));
    const books = {};
    const unreadable = [];
    readable.forEach((id, i) => {
      const snaps = partSnaps.slice(i * WEB_LINK_PARTS.length, (i + 1) * WEB_LINK_PARTS.length);
      // No documents at all: this book's data still lives in the old storage
      // (see _fbLoad's fallback), so the server has nothing trustworthy yet.
      if (!snaps.some(s => s.exists)) return;
      const parts = {};
      let ok = true;
      WEB_LINK_PARTS.forEach((p, j) => {
        const s = snaps[j];
        if (!s.exists) { parts[p] = emptyPart(p); return; }
        const value = safeParse(s.text);
        if (value == null) ok = false; else parts[p] = value;
      });
      if (ok) books[id] = parts; else unreadable.push(id);
    });
    const catalog = catalogSnap.exists() ? (safeParse((catalogSnap.data() || {}).data) || {}) : {};

    const plan = planWebsitePublish({ bookIds: requested, books, catalog, orderDocs, marks, shipments, testShipments, heldOrders, now, build, device });
    plan.feeds.forEach(f => tx.set(doc(fs, 'websiteStockFeed', f.bookId), f.doc));
    plan.orderUpdates.forEach(u => tx.update(doc(fs, 'websiteOrders', u.orderId), u.data));
    const app = { build: String(build || '') };
    if (plan.feeds.length) app.lastFeedAt = now;
    if (plan.accepted.length) app.lastImportAt = now;
    tx.set(doc(fs, 'websiteLink', 'app'), app, { merge: true });
    return {
      ok: true,
      at: now,
      feeds: plan.feeds.length,
      accepted: plan.accepted,
      refused: plan.refused,
      sent: plan.sent,
      current: plan.current,
      blocked,
      unavailable: readable.filter(id => !books[id]),
      // Of those, the books whose saved copy is there but couldn't be read
      // (not merely not moved to this storage yet): their stock isn't sent.
      unreadable,
    };
  });
};

// Same contract as _fbSaveSettings. A dropped catalog write loses a book's
// title, price, print run or artist split, so it must not fail quietly either.
window._fbSaveCatalog = async (catalog) => {
  try {
    await modeFlagsSettled();
    if (window._useFirestoreGlobal()) {
      await serialSettingWrite('catalog', () => writeMergedSetting('catalog', catalog));
      return true;
    }
    await set(ref(db, `lyrical/settings/catalog`), { data: JSON.stringify(catalog), ts: Date.now() });
    return true;
  } catch (e) {
    console.error("fbSaveCatalog failed", e);
    if (typeof window.showToast === 'function') {
      window.showToast('⚠ Could not save the catalog to the cloud — your change may be lost on reload', 'err', 5000);
    }
    return false;
  }
};

// Rules-readable ownership map: { bookId: authorEmailLower }. Stored as PLAIN
// fields (not the usual { data: <stringified JSON> } blob) so the security
// rules — which cannot parse JSON strings — can verify an author only writes
// their own book. Written to BOTH backends so ownership resolves whichever
// store a book lives in. Publisher-only; the rules reject author settings writes.
window._fbSaveBookOwners = async (owners) => {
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

// ─────────────────────────────────────────────
// SYSTEM BACKUP SNAPSHOTS
// Each snapshot lives in its OWN doc/node instead of being inlined into the
// settings manifest, so a growing catalog can't push the manifest past
// Firestore's 1 MiB per-document limit. Mirrors the global Firestore/RTDB mode
// used for settings. The SAVE intentionally THROWS on failure so callers can
// surface a toast instead of losing the backup silently.
// ─────────────────────────────────────────────
// A backup holds every book at once, so it outgrows one Firestore document
// long before any single book does. Past that it is kept in pieces
// (`sb-…@1`, `sb-…@2`…, see lib/stored-chunks.js).
window._fbSaveBackupSnapshot = async (id, snapshot) => {
  const text = JSON.stringify(snapshot);
  await modeFlagsSettled();
  if (window._useFirestoreGlobal()) {
    // One batch, so a backup is never half-saved: its pieces and its record
    // land together or not at all (a batch carries up to 10 MiB).
    const batch = writeBatch(fs);
    writesFor(id, text).sets.forEach(([docId, fields]) => batch.set(doc(fs, 'backups', docId), fields));
    await batch.commit();
  } else {
    await set(ref(db, `lyrical/backups/${id}`), { data: text, ts: Date.now() });
  }
};

// A backup's text from Firestore, pieces joined, or undefined when it has none.
async function readBackupText(id) {
  const s = await getDoc(doc(fs, 'backups', id));
  if (!s.exists()) return undefined;
  const fields = s.data() || {};
  const n = chunkCount(fields);
  const pieces = n ? await Promise.all(Array.from({ length: n }, (_, i) => getDoc(doc(fs, 'backups', pieceId(id, i + 1))))) : [];
  return joinStored(fields, i => {
    const p = pieces[i - 1];
    return p && p.exists() ? (p.data() || {}).data : undefined;
  });
}

window._fbLoadBackupSnapshot = async (id) => {
  try {
    if (window._useFirestoreGlobal()) {
      const text = await readBackupText(id);
      if (text !== undefined) return safeParse(text);
      // Fallback in case the snapshot predates a Firestore mode switch.
      const rt = await get(ref(db, `lyrical/backups/${id}`));
      return rt.exists() ? safeParse(rt.val().data) : null;
    }
    const s = await get(ref(db, `lyrical/backups/${id}`));
    return s.exists() ? safeParse(s.val().data) : null;
  } catch (e) { console.error('fbLoadBackupSnapshot failed', e); return null; }
};

window._fbDeleteBackupSnapshot = async (id) => {
  // Best-effort delete from both stores so a pruned/old snapshot never orphans.
  try {
    let n = 0;
    try {
      const s = await getDoc(doc(fs, 'backups', id));
      n = s.exists() ? chunkCount(s.data()) : 0;
    } catch (_) { /* unread: delete the record anyway, and look for pieces below */ }
    // Record and pieces in one batch, so none can be left behind unfindable.
    // When the record couldn't be read, check for pieces one by one instead.
    const batch = writeBatch(fs);
    batch.delete(doc(fs, 'backups', id));
    if (n) for (let i = 1; i <= n; i++) batch.delete(doc(fs, 'backups', pieceId(id, i)));
    else {
      for (let i = 1; i <= 64; i++) {
        const p = await getDoc(doc(fs, 'backups', pieceId(id, i))).catch(() => null);
        if (!p || !p.exists()) break;
        batch.delete(doc(fs, 'backups', pieceId(id, i)));
      }
    }
    await batch.commit();
  } catch (e) { /* missing / RTDB-only */ }
  try { await remove(ref(db, `lyrical/backups/${id}`)); } catch (e) { /* ignore */ }
};

// What the old storage still holds that the new one doesn't, besides the books'
// own records (lib/old-storage.js). Read-only, and a failed read throws. Null
// while the app itself still runs on the old storage: nothing has moved yet.
window._fbReadOldExtras = async (bookIds) => {
  await modeFlagsSettled();
  if (!window._useFirestoreGlobal()) return null;
  const inCacheOrServer = async (r) => {
    // A record this device already holds needs no download to know it exists.
    try { if ((await getDocFromCache(r)).exists()) return true; } catch (_) { /* not on this device */ }
    return (await getDocFromServer(r)).exists();
  };
  return findOldOnly({
    bookIds,
    // Every old record carries its save time: ask for that, not the record.
    oldHas: async (kind, id) => (await get(ref(db, `lyrical/${kind}/${id}/ts`))).exists(),
    newHas: (kind, id) => inCacheOrServer(doc(fs, kind, id)),
    backupIds: async () => {
      const list = await window._fbLoadSettings('systemBackups', { strict: true });
      return (Array.isArray(list) ? list : []).map(b => b && b.id).filter(Boolean);
    },
    oldEntries: async (bookId, type) => (await get(ref(db, `lyrical/submissions/${bookId}/${type}`))).val(),
    newEntryIds: async (bookId, type) => (await getDocsFromServer(collection(fs, 'submissions', bookId, type))).docs.map(d => d.id),
  });
};

// Copy settings and backups the new storage lacks out of the old one. Never
// replaces anything: each is written in a transaction that leaves it alone when
// the new storage has it by then. The old copy stays. Returns how many were copied.
window._fbCopyOldExtras = async ({ settings = [], backups = [] } = {}) => {
  if (!auth.currentUser || !window.IS_PUBLISHER) throw new Error('Publisher access required');
  let copied = 0;
  for (const [kind, id] of [...settings.map(k => ['settings', k]), ...backups.map(k => ['backups', k])]) {
    const old = (await get(ref(db, `lyrical/${kind}/${id}`))).val();
    if (!old || typeof old.data !== 'string') continue;
    const wrote = await runTransaction(fs, async (tx) => {
      if ((await tx.get(doc(fs, kind, id))).exists()) return false;
      if (kind === 'backups') writesFor(id, old.data).sets.forEach(([docId, fields]) => tx.set(doc(fs, kind, docId), fields));
      else tx.set(doc(fs, kind, id), { data: old.data, ts: old.ts || Date.now() });
      return true;
    });
    if (wrote) copied += 1;
  }
  return copied;
};

window._fbLoadCatalog = async (opts) => {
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
window._fbPeekCachedCatalog = async () => {
  try {
    const s = await getDocFromCache(doc(fs, 'settings', 'catalog'));
    return s.exists() ? safeParse(s.data().data) : null;
  } catch (_) { return null; } // not cached on this device
};

window._fbPeekCachedSetting = async (key) => {
  try {
    const s = await getDocFromCache(doc(fs, 'settings', key));
    return s.exists() ? safeParse(s.data().data) : null;
  } catch (_) { return null; }
};

window._fbPeekCachedBook = async (bookId) => {
  try {
    const snap = await getDocsFromCache(collection(fs, 'books', bookId, 'data'));
    if (snap.empty) return null;
    const { parts, present } = assembleParts(bookTexts(snap));
    return present.length ? stitchState(parts) : null;
  } catch (_) { return null; }
};

// ─────────────────────────────────────────────
// MASS MIGRATION UTILITY
// ─────────────────────────────────────────────
window._fbMassMigrate = async (BOOKS) => {
  const promises = [];

  // 1. Migrate Books
  // ⚡ Bolt Optimization: Parallelize Asynchronous I/O
  // Replaced sequential `for...of` loops with `Promise.all` to fetch book data concurrently.
  await Promise.all(Object.keys(BOOKS).map(async bookId => {
    const snap = await get(ref(db, `lyrical/books/${bookId}`));
    if (snap.exists()) {
      const bookObj = snap.val();
      if (bookObj && bookObj.data) {
        const stateJson = safeParse(bookObj.data);
        if (stateJson) {
          const s = { ...stateJson };
          const parts = {};
          LIST_PARTS.forEach(k => {
            parts[k] = s[k] || [];
            delete s[k];
          });
          parts.metadata = s;

          Object.keys(parts).forEach(partName => {
            // Big parts go in pieces, like every other save (lib/stored-chunks.js).
            const batch = writeBatch(fs);
            stageRecord(batch, id => bookPartRef(bookId, id), partName, JSON.stringify(parts[partName]));
            promises.push(batch.commit());
          });
        }
      }
    }
  }));

  // 2. Migrate Submissions
  // ⚡ Bolt Optimization: Parallelize Asynchronous I/O
  // Replaced sequential `for...of` loops with `Promise.all` to fetch submission data concurrently.
  await Promise.all(Object.keys(BOOKS).map(async bookId => {
    await Promise.all(['expenses', 'sales'].map(async type => {
      const typeSnap = await get(ref(db, `lyrical/submissions/${bookId}/${type}`));
      if (typeSnap.exists()) {
        const subData = typeSnap.val();
        Object.keys(subData).forEach(subId => {
           const subObj = subData[subId];
           const dRef = doc(fs, 'submissions', bookId, type, subId);
           promises.push(setDoc(dRef, { data: subObj.data, ts: subObj.ts || Date.now() }));
        });
      }
    }));
  }));

  // 3. Migrate Settings
  // ⚡ Bolt Optimization: Parallelize Asynchronous I/O
  // Replaced sequential `for...of` loops with `Promise.all` to fetch settings concurrently.
  const settingsKeys = ['catalog', 'taxCenter', 'productionCosts', 'paymentLinks', 'systemBackups'];
  await Promise.all(settingsKeys.map(async key => {
    const setSnap = await get(ref(db, `lyrical/settings/${key}`));
    if (setSnap.exists()) {
       const settingObj = setSnap.val();
       const dRef = doc(fs, 'settings', key);
       promises.push(setDoc(dRef, { data: settingObj.data, ts: settingObj.ts || Date.now() }));
    }
  }));

  await Promise.all(promises);
  return true;
};

// ─────────────────────────────────────────────
// CLOUD FUNCTIONS v2 & OUTBOX HELPERS
// ─────────────────────────────────────────────
window._fbCallCloud = async (fnName, data = {}) => {
  // The AI thinks before it answers, so `money` waits as long as the server allows (120 s).
  const callable = httpsCallable(fns, fnName, fnName === 'money' ? { timeout: 125000 } : undefined);
  const res = await callable(data);
  return res.data;
};

window._fbWriteSheetsOutbox = async (sheetsId, payload) => {
  if (!auth.currentUser || !window.IS_PUBLISHER) return { skipped: true };
  const id = String(sheetsId || '').trim();
  if (!id) throw new Error('Missing sheetsId for outbox');
  const now = Date.now();
  await setDoc(doc(fs, 'sheetsOutbox', id), {
    sheetsId: id,
    payload,
    status: 'pending',
    attempts: 0,
    nextTryAt: now,
    lastError: '',
    updatedAt: now,
    createdAt: now,
    source: 'client',
  });
  return { ok: true, id };
};

// A sent row is deleted from the outbox, so a missing one has reached the Sheet.
// Read from the server: an offline cache cannot tell "sent" from "never seen".
window._fbSheetsOutboxState = async (sheetsId) => {
  if (!auth.currentUser || !window.IS_PUBLISHER) return null;
  const snap = await getDocFromServer(doc(fs, 'sheetsOutbox', String(sheetsId)));
  if (!snap.exists()) return 'sent';
  return snap.data()?.status === 'failed' ? 'failed' : 'pending';
};

window._fbReadOpsState = async (docId) => {
  if (!auth.currentUser || !window.IS_PUBLISHER) return null;
  const snap = await getDoc(doc(fs, 'opsState', docId));
  return snap.exists() ? (snap.data() || null) : null;
};

window._fbReadBackendRoutes = async () => {
  if (!auth.currentUser || !window.IS_PUBLISHER) return {};
  const snap = await getDoc(doc(fs, 'settings', 'backendRoutes'));
  return snap.exists() ? (snap.data() || {}) : {};
};

window._fbSaveBackendRoutes = async (routes) => {
  if (!auth.currentUser || !window.IS_PUBLISHER) throw new Error('Publisher access required');
  await setDoc(doc(fs, 'settings', 'backendRoutes'), { ...routes, updatedAt: Date.now() }, { merge: true });
  return true;
};

window._fbReadCloudConfig = async () => {
  if (!auth.currentUser || !window.IS_PUBLISHER) return {};
  const snap = await getDoc(doc(fs, 'settings', 'cloudConfig'));
  return snap.exists() ? (snap.data() || {}) : {};
};

window._fbSaveCloudConfig = async (cfg) => {
  if (!auth.currentUser || !window.IS_PUBLISHER) throw new Error('Publisher access required');
  await setDoc(doc(fs, 'settings', 'cloudConfig'), { ...cfg, updatedAt: Date.now() }, { merge: true });
  return true;
};

window._fbUploadReceiptImport = async (file, messageId = 'upload') => {
  if (!auth.currentUser || !window.IS_PUBLISHER) throw new Error('Publisher access required');
  const safeMsg = String(messageId).replace(/[^A-Za-z0-9_-]/g, '_');
  const safeName = String(file.name || 'receipt.pdf').replace(/[\\/]/g, '_');
  const path = `receipts/email-imports/${safeMsg}/${Date.now()}_${safeName}`;
  const refObj = sRef(storage, path);
  await uploadBytesResumable(refObj, file, { contentType: file.type || 'application/pdf' });
  return path;
};

// The Test Profile never reads or writes the real cloud: every function above
// (sign-in aside) is swapped for a copy kept on this device. Installed last so
// it covers everything defined in this file, including anything added later.
if (isTestProfileActive()) installSandboxBackend(window, window.localStorage);

window._fbReady = true;
document.dispatchEvent(new Event('firebase-ready'));

// Keep task records independent of the book and settings merge queues.
if (!isTestProfileActive()) window.agentCloud = {
  async pull(uid) {
    if (auth.currentUser?.uid !== uid || !window.IS_PUBLISHER) throw Error('Publisher required');
    const result = await getDocsFromServer(collection(fs, 'agentDesks', uid, 'records'));
    return result.docs.map(d => d.data());
  },
  async push(uid, record, proposal) {
    if (auth.currentUser?.uid !== uid || !window.IS_PUBLISHER) throw Error('Publisher required');
    const ref = doc(fs, 'agentDesks', uid, 'records', record.id);
    return runTransaction(fs, async tx => {
      const current = (await tx.get(ref)).data();
      if ((current?.revision || 0) !== record.revision) return current;
      if (proposal) {
        const target = doc(fs, 'agentDesks', uid, 'records', proposal.id);
        const live = (await tx.get(target)).data();
        if (!live || live.revision !== proposal.revision || live.payload !== proposal.payload)
          throw Error('Another device changed this proposal. Review the latest version.');
      }
      const next = { id: record.id, revision: record.revision + 1, payload: record.payload };
      tx.set(ref, next);
      return next;
    });
  },
  async commitBookExpense({ uid, bookId, record, expense }) {
    if (auth.currentUser?.uid !== uid || !window.IS_PUBLISHER) throw Object.assign(Error('Publisher required'), { definite: true });
    if (!window._useFirestoreForBook(bookId)) throw Object.assign(Error('Atomic save requires a Firestore-backed book.'), { definite: true });
    if (!record?.id || !expense?.operationId || typeof record.payload !== 'string') {
      throw Object.assign(Error('Missing expense operation identity.'), { definite: true });
    }
    if (new Blob([record.payload]).size > 290000) {
      throw Object.assign(Error('Expense operation record is too large.'), { definite: true });
    }
    const execRef = doc(fs, 'agentDesks', uid, 'records', record.id);
    const refFor = id => bookPartRef(bookId, id);
    return runTransaction(fs, async tx => {
      const execSnap = await tx.get(execRef);
      const expSnap = await readRecordTx(tx, refFor('expenses'), i => refFor(pieceId('expenses', i)));
      const existingList = expSnap.exists ? (safeParse(expSnap.text) ?? []) : [];
      if (!Array.isArray(existingList)) {
        throw Object.assign(Error('Book expenses record could not be read cleanly.'), { definite: true });
      }
      const existingExp = existingList.find(e => e && e.operationId === expense.operationId) || null;
      if (execSnap.exists()) {
        return { alreadyCommitted: true, record: execSnap.data(), expense: existingExp };
      }
      const nextRecord = { id: record.id, revision: 1, payload: record.payload };
      if (existingExp) {
        tx.set(execRef, nextRecord);
        return { alreadyCommitted: true, record: nextRecord, expense: existingExp };
      }
      const nextList = [expense, ...existingList];
      stageRecord(tx, refFor, 'expenses', JSON.stringify(nextList), expSnap.chunks);
      tx.set(execRef, nextRecord);
      return { alreadyCommitted: false, record: nextRecord, expense };
    });
  },
  async verifyBookExpense(uid, bookId, operationId) {
    if (auth.currentUser?.uid !== uid || !window.IS_PUBLISHER) throw Error('Publisher required');
    const execSnap = await getDocFromServer(doc(fs, 'agentDesks', uid, 'records', 'execution-' + operationId));
    const head = await getDocFromServer(bookPartRef(bookId, 'expenses'));
    let expText = null;
    if (head.exists()) {
      const fields = head.data() || {};
      const n = chunkCount(fields);
      const pieces = n
        ? await Promise.all(Array.from({ length: n }, (_, i) => getDocFromServer(bookPartRef(bookId, pieceId('expenses', i + 1)))))
        : [];
      expText = joinStored(fields, i => {
        const p = pieces[i - 1];
        return p && p.exists() ? (p.data() || {}).data : undefined;
      });
    }
    const list = expText != null ? (safeParse(expText) ?? []) : [];
    const expense = Array.isArray(list) ? (list.find(e => e && e.operationId === operationId) || null) : null;
    const record = execSnap.exists() ? execSnap.data() : null;
    return { found: !!(record && expense), record, expense };
  },
};
