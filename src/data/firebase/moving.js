// Moving a book from the first database to the newer one, and comparing the two copies (Website orders > Storage check).
import { bookPartRef, bookTexts, safeParse, savedCopies, stageRecord } from './records.js';
import { collection, db, doc, documentId, fs, get, getCountFromServer, getDocsFromServer, isPublisher, mustBePublisher, query, ref, runTransaction, setDoc, where, writeBatch } from './sdk.js';
import { loadSettings } from './settings.js';
import { appIsMoved, bookIsMoved, modeFlagsSettled, noteBookMoved, setBookMoved } from './which-storage.js';
import { ALL_PARTS, assembleParts, LIST_PARTS, splitState, stitchState } from '../../lib/merge-state.js';
import { oldCopyCache, readOldCopyCached } from '../../lib/old-copy-cache.js';
import { findOldOnly } from '../../lib/old-storage.js';
import { adoptDecision, compareCopies } from '../../lib/storage-mode.js';
import { writesFor } from '../../lib/stored-chunks.js';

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
export const adoptBook = async (bookId) => {
  const base = {
    publisher: isPublisher(),
    global: appIsMoved(),
    flagged: bookIsMoved(bookId),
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
      setBookMoved(bookId, true);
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
    savedCopies[bookId] = Object.fromEntries(ALL_PARTS.map(p => [p, raw[p]]));
    // Switch over durably (throws if the flag can't be saved, so the unflagged
    // copy is removed below), and only then switch this device.
    await setDoc(doc(fs, 'settings', 'modeFlags'), { ['fs_mode_' + bookId]: true }, { merge: true });
    noteBookMoved(bookId);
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
export const readNewBookCopy = async (bookId) => {
  const snap = await getDocsFromServer(collection(fs, 'books', bookId, 'data'));
  if (snap.empty) return null;
  return stitchState(assembleParts(bookTexts(snap)).parts);
};

// A book's old-storage (Realtime Database) copy, parsed, or null. Read-only:
// the storage check compares it with the copy the app now uses. Only the
// record's `ts` stamp is downloaded when this device already holds the copy
// with that stamp (lib/old-copy-cache.js) — the whole record otherwise.
// With { withStamp: true } it returns { state, ts }: `ts` is when the old copy
// was last written, which says whether it has changed since the owner looked.
export const readOldBookCopy = async (bookId, { withStamp = false } = {}) => {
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

// What the old storage still holds that the new one doesn't, besides the books'
// own records (lib/old-storage.js). Read-only, and a failed read throws. Null
// while the app itself still runs on the old storage: nothing has moved yet.
export const readOldExtras = async (bookIds) => {
  await modeFlagsSettled();
  if (!appIsMoved()) return null;
  // Counted on the server: it ignores this device's copies and saves still
  // waiting to upload, and downloads no record.
  const onServer = async (kind, id) => (await getCountFromServer(query(collection(fs, kind), where(documentId(), '==', id)))).data().count > 0;
  return findOldOnly({
    bookIds,
    // Every old record carries its save time: ask for that, not the record.
    oldHas: async (kind, id) => (await get(ref(db, `lyrical/${kind}/${id}/ts`))).exists(),
    newHas: onServer,
    backupIds: async () => {
      const list = await loadSettings('systemBackups', { strict: true });
      return (Array.isArray(list) ? list : []).map(b => b && b.id).filter(Boolean);
    },
    oldEntries: async (bookId, type) => (await get(ref(db, `lyrical/submissions/${bookId}/${type}`))).val(),
    newEntryIds: async (bookId, type) => (await getDocsFromServer(collection(fs, 'submissions', bookId, type))).docs.map(d => d.id),
  });
};

// Copy settings and backups the new storage lacks out of the old one. Never
// replaces anything: each is written in a transaction that leaves it alone when
// the new storage has it by then. The old copy stays. Returns how many were copied.
export const copyOldExtras = async ({ settings = [], backups = [] } = {}) => {
  mustBePublisher();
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

export const moveEverything = async (BOOKS) => {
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
