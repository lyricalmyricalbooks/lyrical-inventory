// Saving a text bigger than one cloud record can hold.
//
// Firestore caps a document at 1 MiB. A book's sales history and the daily
// system backup are each saved as one JSON text, and both grow with every
// sale, so given time each one passes the cap. Past it the whole save is
// refused: the book stops saving everywhere, the register included, and the
// daily backup quietly stops being made.
//
// The fix keeps every record exactly as it is while it fits. Once a text is
// too big, it is cut into pieces that each fit, kept in sibling documents
// named `<name>@1`, `<name>@2`…, and the record itself keeps only a marker and
// the number of pieces:
//
//   hist     { data: '@chunked', chunks: 3, ts }
//   hist@1   { data: '[{"id":1,…', ts }
//   hist@2   { data: '…', ts }
//   hist@3   { data: '…}]', ts }
//
// Reading joins the pieces back into the very same text, character for
// character, so everything that compares saved texts (the merge base, the
// "did this change?" checks) works unchanged.
//
// The marker is deliberately not JSON. An older copy of the app that doesn't
// know about pieces fails to read the record, which it already treats as "the
// book didn't load, don't save over it", instead of reading the first piece as
// the whole history. firestore.rules also refuses an older copy's write over a
// record that is in pieces (it can't name `chunks`).
//
// Pure: no Firestore here. data/firebase/records.js does the reading and writing.

/** What a record in pieces holds instead of its text. Not valid JSON on purpose. */
export const CHUNKED = '@chunked';

/** Bytes one record may hold: Firestore's 1 MiB, less room for the name and fields. */
export const ONE_RECORD_BYTES = 1024 * 1024 - 16 * 1024;

/**
 * Characters per piece. A character is at most 3 bytes in UTF-8 (a pair that
 * makes one emoji is 4 bytes for 2 characters), so a piece this long is under
 * 900 KB whatever it holds.
 */
export const PIECE_CHARS = 300_000;

const utf8 = new TextEncoder();

/** The UTF-8 size of a text, as Firestore counts it. */
export function utf8Bytes(text) {
  return utf8.encode(String(text)).length;
}

/** The document a piece is kept in: `hist@2`. Counted from 1. */
export function pieceId(name, i) {
  return `${name}@${i}`;
}

/** True for a piece's document id (`hist@2`), false for a record's (`hist`). */
export function isPieceId(id) {
  return /@\d+$/.test(String(id));
}

/** True when the record's text fits in one document. */
export function fitsOneRecord(text, limit = ONE_RECORD_BYTES) {
  const s = String(text);
  // Cheap answer first: even at 3 bytes a character it fits.
  return s.length * 3 <= limit || utf8Bytes(s) <= limit;
}

/**
 * Cuts a text into pieces of at most `size` characters, never between the
 * two halves of an emoji (a lone half can't be stored as valid UTF-8).
 */
export function cutPieces(text, size = PIECE_CHARS) {
  const s = String(text);
  const out = [];
  let at = 0;
  while (at < s.length) {
    let end = Math.min(at + size, s.length);
    if (end < s.length) {
      const last = s.charCodeAt(end - 1);
      if (last >= 0xd800 && last <= 0xdbff) end -= 1;
    }
    out.push(s.slice(at, end));
    at = end;
  }
  return out;
}

/**
 * How to store `text`: the record's own `data` and `chunks`, and the pieces
 * (empty when it fits in one record).
 */
export function storedForm(text, { limit = ONE_RECORD_BYTES, size = PIECE_CHARS } = {}) {
  const s = String(text);
  if (fitsOneRecord(s, limit)) return { data: s, chunks: 0, pieces: [] };
  const pieces = cutPieces(s, size);
  return { data: CHUNKED, chunks: pieces.length, pieces };
}

/** How many pieces a stored record says it has (0 for one that holds its own text). */
export function chunkCount(fields) {
  const n = Number(fields && fields.chunks);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/**
 * The text a record holds, joining its pieces when it is in pieces. `pieceText(i)`
 * gives piece i (from 1) or undefined. A missing piece throws: a history read
 * with a piece missing would look like sales were deleted, and the next save
 * would make that true.
 */
export function joinStored(fields, pieceText) {
  if (!fields) return undefined;
  const n = chunkCount(fields);
  if (!n) return fields.data;
  if (fields.data !== CHUNKED) throw new Error('A record in pieces is missing its marker');
  let out = '';
  for (let i = 1; i <= n; i++) {
    const piece = pieceText(i);
    if (typeof piece !== 'string') throw new Error(`Piece ${i} of ${n} is missing`);
    out += piece;
  }
  return out;
}

/**
 * The stored texts of a whole collection read at once (a book's `data`
 * documents), keyed by record name, pieces joined. `docs` is a list of
 * { id, fields }. Pieces with no record that points at them (left over from
 * a record that has since shrunk) are ignored.
 */
export function textsFromDocs(docs) {
  const byId = new Map();
  for (const d of docs || []) byId.set(String(d.id), d.fields || {});
  const out = {};
  for (const [id, fields] of byId) {
    if (isPieceId(id)) continue;
    out[id] = joinStored(fields, i => {
      const piece = byId.get(pieceId(id, i));
      return piece ? piece.data : undefined;
    });
  }
  return out;
}

/**
 * The writes that store `text` as record `name`: the documents to set (the
 * record and each piece, as [id, fields]) and the leftover pieces to delete
 * when the text needs fewer than `oldChunks` pieces now.
 */
export function writesFor(name, text, /** @type {{ oldChunks?: number, ts?: any, limit?: any, size?: any }} */ { oldChunks = 0, ts = Date.now(), limit, size } = {}) {
  const form = storedForm(text, { limit, size });
  const sets = [[name, { data: form.data, chunks: form.chunks, ts }]];
  form.pieces.forEach((piece, i) => sets.push([pieceId(name, i + 1), { data: piece, ts }]));
  const deletes = [];
  for (let i = form.chunks + 1; i <= oldChunks; i++) deletes.push(pieceId(name, i));
  return { sets, deletes };
}
