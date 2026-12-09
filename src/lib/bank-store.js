// Bank check cloud copy, kept in pieces.
//
// One cloud record holds at most 1 MiB. A year of bank lines is bigger than
// that (3,000 Plaid lines are about 1.5 MB), and a save over the limit is
// refused: "Could not save … to the cloud" on every change. So the lines go in
// pieces of their own (settings/bankCheckLines1, 2, …) and settings/bankCheck
// keeps the answers, rules and the number of pieces.
//
// An older copy with every line inside settings/bankCheck still loads as before;
// the first save after that writes it in the new shape.

export const BANK_KEY = 'bankCheck';
export const BANK_LINES_KEY = 'bankCheckLines';
/** Bytes of lines per piece: well under one record, room for long shop names. */
export const PIECE_BYTES = 600 * 1024;

const utf8 = new TextEncoder();
const bytesOf = text => utf8.encode(text).length;

/**
 * Split the lines into pieces that each fit one cloud record.
 * @param {object[]} lines
 * @param {number} [limit] bytes per piece
 * @returns {object[][]}
 */
export function linePieces(lines, limit = PIECE_BYTES) {
  const pieces = [];
  let piece = [], size = 2;
  for (const line of Array.isArray(lines) ? lines : []) {
    const bytes = bytesOf(JSON.stringify(line)) + 1;
    if (piece.length && size + bytes > limit) { pieces.push(piece); piece = []; size = 2; }
    piece.push(line);
    size += bytes;
  }
  if (piece.length) pieces.push(piece);
  return pieces;
}

/**
 * Save the bank check: the line pieces first, then the main record naming how
 * many there are, so a device never reads a count of pieces not yet written.
 * Stops at the first refused write (the app already said it could not save).
 * @param {object} data
 * @param {(key: string, value: object) => Promise<boolean>} saveSetting
 * @returns {Promise<boolean>}
 */
export async function saveBankCloud(data, saveSetting) {
  const { lines = [], ...rest } = data || {};
  const pieces = linePieces(lines);
  for (let i = 0; i < pieces.length; i++) {
    if (await saveSetting(`${BANK_LINES_KEY}${i + 1}`, { lines: pieces[i] }) === false) return false;
  }
  return (await saveSetting(BANK_KEY, { ...rest, linePieces: pieces.length })) !== false;
}

/**
 * Read the bank check back as one object with every line. A piece that can't be
 * read is skipped: its lines are still on this device and merge back in.
 * @param {(key: string) => Promise<object|null>} loadSetting
 * @returns {Promise<object|null>}
 */
export async function loadBankCloud(loadSetting) {
  const head = await loadSetting(BANK_KEY);
  if (!head || typeof head !== 'object') return null;
  const count = Number(head.linePieces);
  const { linePieces: _count, ...rest } = head;
  if (!Number.isInteger(count) || count < 0 || Array.isArray(head.lines)) return rest;   // the older one-record copy
  const pieces = await Promise.all(Array.from({ length: Math.min(count, 50) }, (_, i) =>
    Promise.resolve(loadSetting(`${BANK_LINES_KEY}${i + 1}`)).catch(() => null)));
  const lines = [];
  for (const piece of pieces) if (Array.isArray(piece?.lines)) lines.push(...piece.lines);
  return { ...rest, lines };
}
