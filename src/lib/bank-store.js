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

import { BANK_LOCAL_KEY } from './bank-match.js';
import { cleanBankData, mergeBankData } from './bank-sort.js';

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
 * @param {{ skipLines?: boolean, pieceCount?: number }} [opts]
 * @returns {Promise<boolean>}
 */
export async function saveBankCloud(data, saveSetting, { skipLines = false, pieceCount = null } = {}) {
  const { lines = [], ...rest } = data || {};
  const pieces = skipLines ? null : linePieces(lines);
  const count = skipLines && Number.isInteger(pieceCount) ? pieceCount : pieces.length;
  if (!skipLines) {
    for (let i = 0; i < pieces.length; i++) {
      if (await saveSetting(`${BANK_LINES_KEY}${i + 1}`, { lines: pieces[i] }) === false) return false;
    }
  }
  return (await saveSetting(BANK_KEY, { ...rest, linePieces: count })) !== false;
}

async function loadBankCloudMeta(loadSetting) {
  const head = await loadSetting(BANK_KEY);
  if (!head || typeof head !== 'object') return { data: null, chunked: false, pieceCount: 0 };
  const count = Number(head.linePieces);
  const { linePieces: _count, ...rest } = head;
  if (!Number.isInteger(count) || count < 0 || Array.isArray(head.lines)) {
    return { data: rest, chunked: false, pieceCount: 0 }; // older one-record copy
  }
  const capped = Math.min(count, 50);
  const pieces = await Promise.all(Array.from({ length: capped }, (_, i) =>
    Promise.resolve(loadSetting(`${BANK_LINES_KEY}${i + 1}`)).catch(() => null)));
  const lines = [];
  let allLoaded = capped === count;
  for (const piece of pieces) {
    if (Array.isArray(piece?.lines)) lines.push(...piece.lines);
    else allLoaded = false;
  }
  return { data: { ...rest, lines }, chunked: allLoaded, pieceCount: count };
}

/**
 * Read the bank check back as one object with every line. A piece that can't be
 * read is skipped: its lines are still on this device and merge back in.
 * @param {(key: string) => Promise<object|null>} loadSetting
 * @returns {Promise<object|null>}
 */
export async function loadBankCloud(loadSetting) {
  const { data } = await loadBankCloudMeta(loadSetting);
  return data;
}

const _writeListeners = new Set();
let _bankWriteChain = Promise.resolve();

/** Subscribe to canonical Bank Check local/cloud writes across modules. */
export function onBankDataWritten(listener) {
  if (typeof listener !== 'function') return () => {};
  _writeListeners.add(listener);
  return () => { _writeListeners.delete(listener); };
}

export function notifyBankDataWritten(uid, data) {
  for (const fn of [..._writeListeners]) {
    try { fn(uid, data); } catch (e) { console.warn('[bank-store] listener error', e); }
  }
}

function readLocalBank(storageKey) {
  try {
    if (typeof localStorage === 'undefined') return null;
    const parsed = JSON.parse(localStorage.getItem(storageKey) || 'null');
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function writeLocalBank(storageKey, value) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(storageKey, JSON.stringify(value));
  } catch { /* private mode or quota full */ }
}

/**
 * Single serialized persistence gateway for Bank Check across bank-check.js,
 * taxcentre.js, and subscription-watch.js:
 *   1. Synchronously merges & normalizes all 22 fields onto localStorage and
 *      notifies active listeners.
 *   2. Serializes cloud read-merge-write so concurrent tabs/monitors never
 *      overwrite newer answers or Enterprise metadata.
 *   3. Skips re-uploading unchanged `bankCheckLines1..N` chunks.
 */
export async function persistBankData({
  uid = '',
  localKey = BANK_LOCAL_KEY,
  data = null,
  mutate = null,
  loadSetting = null,
  saveSetting = null,
  replace = false,
  dropCursor = '',
  maxLines = 3000,
} = {}) {
  const storageKey = `${localKey || BANK_LOCAL_KEY}:${uid || ''}`;
  const onDisk = replace ? null : readLocalBank(storageKey);

  let localDraft;
  if (data) {
    const cleanIncoming = cleanBankData(data, { maxLines });
    localDraft = onDisk
      ? cleanBankData(mergeBankData(cleanIncoming, cleanBankData(onDisk, { maxLines })), { maxLines })
      : cleanIncoming;
  } else {
    localDraft = cleanBankData(onDisk, { maxLines });
  }
  if (typeof mutate === 'function') {
    const res = mutate(localDraft);
    if (res && typeof res === 'object') localDraft = res;
  }
  if (dropCursor && localDraft.cursors) delete localDraft.cursors[dropCursor];
  const localResult = cleanBankData(localDraft, { maxLines });

  writeLocalBank(storageKey, localResult);
  notifyBankDataWritten(uid, localResult);

  if (typeof saveSetting !== 'function') {
    return { ok: true, data: localResult };
  }

  const run = _bankWriteChain.catch(() => {}).then(async () => {
    let cloud = { data: null, chunked: false, pieceCount: 0 };
    const online = typeof navigator === 'undefined' || navigator.onLine !== false;
    if (!replace && typeof loadSetting === 'function' && online) {
      try {
        cloud = await loadBankCloudMeta(loadSetting);
      } catch (err) {
        console.warn('[bank-store] cloud read before merge failed', err);
        return { ok: false, data: localResult };
      }
    }

    const latestDisk = replace ? null : readLocalBank(storageKey);
    let merged = replace
      ? cleanBankData(localResult, { maxLines })
      : cleanBankData(
        latestDisk ? mergeBankData(cleanBankData(latestDisk, { maxLines }), localResult) : localResult,
        { maxLines },
      );

    if (!replace && cloud.data) {
      merged = cleanBankData(mergeBankData(merged, cleanBankData(cloud.data, { maxLines })), { maxLines });
    }
    if (typeof mutate === 'function') {
      const res = mutate(merged);
      if (res && typeof res === 'object') merged = res;
    }
    if (dropCursor && merged.cursors) delete merged.cursors[dropCursor];
    merged = cleanBankData(merged, { maxLines });

    if (!replace && JSON.stringify(merged) !== JSON.stringify(latestDisk)) {
      writeLocalBank(storageKey, merged);
      notifyBankDataWritten(uid, merged);
    }

    const nextPieces = linePieces(merged.lines);
    const skipLines = Boolean(
      !replace
      && cloud.chunked
      && cloud.pieceCount === nextPieces.length
      && Array.isArray(cloud.data?.lines)
      && JSON.stringify(cloud.data.lines) === JSON.stringify(merged.lines),
    );

    try {
      const ok = await saveBankCloud(merged, saveSetting, skipLines ? { skipLines: true, pieceCount: cloud.pieceCount } : {});
      return { ok: ok !== false, data: merged };
    } catch (err) {
      console.warn('[bank-store] cloud save failed', err);
      return { ok: false, data: merged };
    }
  });

  _bankWriteChain = run;
  return run;
}

export function _resetBankStoreForTests() {
  _writeListeners.clear();
  _bankWriteChain = Promise.resolve();
}
