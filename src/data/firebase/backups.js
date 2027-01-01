// The daily copy of everything, one record for each day.
//
// Each has its own record, not a place inside the settings list, so a growing catalogue can't push that list past what one
// record may hold. Saving THROWS when it fails, so the caller can say so instead of losing the backup silently.
import { safeParse } from './records.js';
import { db, doc, fs, get, getDoc, ref, remove, set, writeBatch } from './sdk.js';
import { appIsMoved, modeFlagsSettled } from './which-storage.js';
import { chunkCount, joinStored, pieceId, writesFor } from '../../lib/stored-chunks.js';

// SYSTEM BACKUP SNAPSHOTS
// Each snapshot lives in its OWN doc/node instead of being inlined into the
// settings manifest, so a growing catalog can't push the manifest past
// Firestore's 1 MiB per-document limit. Mirrors the global Firestore/RTDB mode
// used for settings. The SAVE intentionally THROWS on failure so callers can
// surface a toast instead of losing the backup silently.
// A backup holds every book at once, so it outgrows one Firestore document
// long before any single book does. Past that it is kept in pieces
// (`sb-…@1`, `sb-…@2`…, see lib/stored-chunks.js).
export const saveBackupSnapshot = async (id, snapshot) => {
  const text = JSON.stringify(snapshot);
  await modeFlagsSettled();
  if (appIsMoved()) {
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

export const loadBackupSnapshot = async (id) => {
  try {
    if (appIsMoved()) {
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

export const deleteBackupSnapshot = async (id) => {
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
