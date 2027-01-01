// How one record is kept in the newer database: as JSON text, in pieces when it is too big for one (lib/stored-chunks.js).
// Everything above reads and writes the same single text either way.
import { doc, fs } from './sdk.js';
import { chunkCount, joinStored, textsFromDocs, writesFor } from '../../lib/stored-chunks.js';

/** What the cloud was last known to hold of each book, part by part, as its stored text. The starting point of every merge. @type {Record<string, Record<string, string>>} */
export const savedCopies = {};

export const safeParse = (str) => {
  if (!str || typeof str !== 'string') return null;
  try { return JSON.parse(str); } catch (e) { return null; }
};

// RECORDS IN PIECES (lib/stored-chunks.js)
// A book part or a backup too big for one Firestore document is kept as a
// marker record plus `<name>@1`, `<name>@2`… pieces. These read and write
// that form; everything above them sees the same single JSON text as before.
export const bookPartRef = (bookId, name) => doc(fs, 'books', bookId, 'data', name);

// A book's `data` collection as { part: text }, pieces joined. Throws when a
// piece is missing, like an unreadable part does: never read half a history.
export const bookTexts = (snap) => textsFromDocs(snap.docs.map(d => ({ id: d.id, fields: d.data() || {} })));

// Reads one record and its pieces inside a transaction, so the merge sees
// the whole text and the commit is refused if any piece changes meanwhile.
export async function readRecordTx(tx, recordRef, pieceRefFor) {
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
export function stageRecord(writer, refFor, name, text, oldChunks = 0) {
  const { sets, deletes } = writesFor(name, text, { oldChunks });
  sets.forEach(([id, fields]) => writer.set(refFor(id), fields));
  deletes.forEach(id => writer.delete(refFor(id)));
  return sets.map(([id]) => id);
}

// The cloud refused the write for good (no permission, too big): retrying
// every 30 seconds would never land and bills a read each time.
export const PERMANENT_WRITE_ERRORS = new Set(['permission-denied', 'invalid-argument', 'resource-exhausted', 'failed-precondition']);

export function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(label), { code: 'deadline-exceeded', timedOut: true })), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
