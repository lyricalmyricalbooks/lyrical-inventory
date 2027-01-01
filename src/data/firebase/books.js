// A book's records: saving them without losing what another device saved, loading, watching and deleting them.
import { bookPartRef, bookTexts, PERMANENT_WRITE_ERRORS, readRecordTx, safeParse, savedCopies, stageRecord } from './records.js';
import { reportWatchError } from './reports.js';
import { collection, db, deleteDoc, doc, fs, get, getDocFromServer, getDocs, getDocsFromCache, onSnapshot, onValue, ref, remove, runTransaction, set, writeBatch } from './sdk.js';
import { stopWatchingSubmissions } from './submissions.js';
import { appIsMoved, bookIsMoved, noteBookMoved } from './which-storage.js';
import { cloud } from '../cloud.js';
import { ALL_PARTS, assembleParts, emptyPart, mergePart, mergeStoresOwed, partsToCompare, splitState, stitchState } from '../../lib/merge-state.js';
import { saveArrived } from '../../lib/save-arrived.js';
import { movedElsewhere } from '../../lib/storage-mode.js';
import { chunkCount, pieceId } from '../../lib/stored-chunks.js';
import { showToast } from '../../lib/toast.js';

// Saves a book's state, merging rather than clobbering when another device got
// there first.
//
// savedCopies[bookId][part] holds the last per-part JSON this device knows
// the server had (set by loadBook, refreshed by the watchBook snapshots and after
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
export const baseFor = (bookId) => ({ ...(savedCopies[bookId] || {}) });

export const saveBook = async (bookId, json, opts = {}) => {
  try {
    if (bookIsMoved(bookId)) {
      const parts = splitState(JSON.parse(json));

      if (!savedCopies[bookId]) savedCopies[bookId] = {};
      const hashes = savedCopies[bookId];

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
      const sent = opts.sent; // what was on its way when the app closed, newest first: it may be in the cloud already

      // The merge, as a pure step over the server's copies (`snaps`, in the
      // order of `dirty`, each { exists, text } with any pieces joined): which
      // parts to write, and the merged state if another device's change had
      // to be folded in.
      const hasMetaDirty = dirty.includes('metadata');
      const readParts = hasMetaDirty ? dirty : [...dirty, 'metadata'];

      const mergeForSave = mergerFor({ bookId, parts, hashes, dirty, base, hasMetaDirty, readParts, sent });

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
    // its flags (adoptBook). Writing here then would strand the change in the
    // old storage: switch this device over and let the queue send it to
    // Firestore instead (an ok:false save is kept and retried, never dropped).
    if (appIsMoved()) {
      let serverFlags = null;
      try { serverFlags = (await getDocFromServer(doc(fs, 'settings', 'modeFlags'))).data() || {}; } catch (_) { /* offline: the old path as before */ }
      if (movedElsewhere({ global: true, flaggedHere: false, serverFlags, bookId })) {
        noteBookMoved(bookId);
        showToast('This book moved to the new storage on another device. Your change is saved and will upload; reload the app to see live updates.', 'warn', 7000);
        return { ok: false, merged: false, reason: 'moved' };
      }
    }
    await set(ref(db, `lyrical/books/${bookId}`), { data: json, ts: Date.now() });
    return { ok: true, merged: false };
  } catch (e) {
    console.error("fbSave failed", e);
    const permanent = !!(e && PERMANENT_WRITE_ERRORS.has(e.code));
    showToast(
      permanent
        ? `⚠ Cloud save rejected (${e.code}) — check your permissions or data size`
        : '⚠ Save to cloud failed — check connection',
      'err',
      permanent ? 6000 : 4000
    );
    return { ok: false, merged: false, permanent, code: e?.code || '', reason: permanent ? e.code : 'write-failed' };
  }
};

/** Joins this device's changes with what another device saved. */
function mergerFor({ bookId, parts, hashes, dirty, base: before, hasMetaDirty, readParts, sent }) {
  const mergeForSave = (snaps) => {
    let base = before;
    if (sent) {
      const there = { ...hashes, ...Object.fromEntries(readParts.map((p, i) => [p, snaps[i].exists ? snaps[i].text : null])) };
      const arrived = sent.find((one) => {
        const valuesOf = (texts) => Object.fromEntries(Object.keys(one).map((p) => [p, safeParse(texts[p]) ?? emptyPart(p)]));
        return saveArrived(valuesOf(before), valuesOf(one), valuesOf(there));
      });
      // It got there, so this device's changes start from it: only what was changed after it is still to be sent.
      if (arrived) base = { ...before, ...arrived };
    }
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
    if (didMerge && cloud.finishMerge) {
      try { stitched = cloud.finishMerge(bookId, stitched) || stitched; }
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
  return mergeForSave;
}

export const loadBook = async (bookId) => {
  try {
    if (bookIsMoved(bookId)) {
      // One collection read instead of a getDoc per part. Every part is needed
      // on every load, so this bills the same number of document reads but
      // costs one round trip instead of eight — and loadAllBooks() fires this
      // for every book at once, so the saving multiplies by the catalog size.
      const snaps = await getDocs(collection(fs, 'books', bookId, 'data'));

      // Pieces joined: a part too big for one record is stored in pieces.
      const raw = bookTexts(snaps);

      const { parts, present } = assembleParts(raw);
      const hasData = present.length > 0;

      if (!savedCopies[bookId]) savedCopies[bookId] = {};

      // Seed the merge base for every part, including the ones with no stored
      // document: those are known-empty rather than unknown, which is what lets
      // the next saveBook tell "nothing there yet" apart from "never read it".
      ALL_PARTS.forEach(name => {
        savedCopies[bookId][name] = present.includes(name)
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
        // live watcher (watchBook) attached right after load would read the still
        // -empty Firestore docs, stitch an empty state, and immediately clobber
        // the data we just recovered. saveBook slices + writes the parts (this
        // book is flagged Firestore, so it targets Firestore) and refreshes the
        // part hashes, so the watcher's first snapshot carries real data.
        try { await saveBook(bookId, rtData); }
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
export const watchBook = (bookId, cb) => {
  try {
    if (bookIsMoved(bookId)) {
      if (_fsWatchUnsubs[bookId]) {
        _fsWatchUnsubs[bookId].forEach(u => u());
      }
      _fsWatchUnsubs[bookId] = [];

      if (!savedCopies[bookId]) savedCopies[bookId] = {};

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
          present.forEach(name => { savedCopies[bookId][name] = raw[name]; });

          // stitchState keeps a fixed key order so JSON.stringify is stable —
          // prevents false-positive hash mismatches vs loadBook output.
          cb(JSON.stringify(stitchState(parts)));
        } catch (err) {
          // One unparseable document used to break only its own listener and
          // leave the other seven live. Now they share a callback, so an
          // uncaught throw here would kill live sync for the whole book —
          // report it the same way a listener failure is reported instead.
          reportWatchError('Watch book data', err);
        }
      }, err => reportWatchError('Watch book data', err));
      _fsWatchUnsubs[bookId].push(unsub);
      return;
    }
    onValue(ref(db, `lyrical/books/${bookId}`), s => { if (s.exists()) cb(s.val().data); },
      err => reportWatchError('RTDB watch', err));
  } catch (e) { console.error("fbWatch setup failed", e); }
};

// Permanently delete every Firebase artifact for a book: per-book state
// (Firestore parts + RTDB), submissions, and any live watchers. Called from
// deleteBook() so removed books don't reappear when their data is re-watched.
export const deleteBook = async (bookId) => {
  try {
    // Tear down active watchers so onSnapshot callbacks can't reinstate state.
    if (_fsWatchUnsubs[bookId]) {
      _fsWatchUnsubs[bookId].forEach(u => { try { u(); } catch (_) {} });
      delete _fsWatchUnsubs[bookId];
    }
    stopWatchingSubmissions(bookId);
    delete savedCopies[bookId];

    const subTypes = ['expenses', 'sales'];

    if (bookIsMoved(bookId)) {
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

export const peekCachedBook = async (bookId) => {
  try {
    const snap = await getDocsFromCache(collection(fs, 'books', bookId, 'data'));
    if (snap.empty) return null;
    const { parts, present } = assembleParts(bookTexts(snap));
    return present.length ? stitchState(parts) : null;
  } catch (_) { return null; }
};
