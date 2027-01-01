// The changes this device has made that the cloud doesn't have yet, kept so none is ever lost: in localStorage, in IndexedDB
// when that is full, and taken over from a tab that closed before its own were sent. Sending them is book-saves.js.
//
// Each open tab keeps its own queue under its own key (lib/sync-queue-store.js): two tabs sharing one key erased each other's
// offline sales. A reload of the same tab keeps its id, so it picks its own queue straight back up.
import { TEST_PROFILE_ACTIVE } from '../test-profile-boot.js';
import { BOOKS } from './store.js';
import { liveBaseFor } from './cloud-copy.js';
import { shown } from './saving-screen.js';
import { getLocalStorage, getSessionStorage } from '../data/device.js';
import { partHashesOf } from '../lib/merge-state.js';
import { createSyncOverflowStore } from '../lib/sync-queue-overflow.js';
import {
  getSyncTabId, isOrphanQueueKey, loadSyncQueue, markTabAlive, markTabGone, persistSyncQueue, queueKeyFor,
  readOrphanQueues, releaseOrphanKeys, SYNC_TAB_HEARTBEAT_MS,
} from '../lib/sync-queue-store.js';

/** @typedef {{ bookId: string, state: any, ts: number, base?: any, qid?: string, after?: string, adopted?: boolean, retryAt?: number, tried?: boolean, sent?: Record<string, string>[] }} WaitingChange */

const SYNC_TAB_ID = getSyncTabId(getSessionStorage(), getLocalStorage());
const QUEUE_KEY = queueKeyFor(SYNC_TAB_ID);
// Loaded through a guard: an unreadable stored queue (or storage that throws on
// access) used to throw right here, at module load, and the app never started.
// Anything unreadable is copied aside to 'lm-sync-queue-corrupt' first.
const loaded = loadSyncQueue(getLocalStorage(), QUEUE_KEY);

/** @type {WaitingChange[]} */
export let syncQueue = loaded.queue;
/** True while the latest queue could not be written to device storage (full or
 *  blocked), i.e. some queued change exists only in this open tab. Drives the
 *  one-per-streak warning toast and the chip's "keep the app open" wording;
 *  cleared by the next successful write or by the queue draining. */
export let _syncQueueHeldInMemory = false;
/** The change being uploaded right now, if any. queueSync never replaces it. @type {WaitingChange | null} */
let inFlight = null;
/** @param {WaitingChange | null} item */
export function setInFlight(item) { inFlight = item; }

/** Sends what is waiting; book-saves.js puts itself here. */
let send = () => {};
/** @param {() => void} fn */
export function whenChangesWait(fn) { send = fn; }

// ── Kept on the device

// The queue kept in IndexedDB when localStorage is full (sync-queue-overflow.js).
// The Test Profile gets its own, as it gets its own localStorage.
const overflow = createSyncOverflowStore(undefined, TEST_PROFILE_ACTIVE ? 'lm-sync-overflow-test' : 'lm-sync-overflow');
/** Where this tab's queue lives in IndexedDB: 'none', 'pending' (a write is on
 *  its way) or 'stored' (localStorage was full, so it is kept there instead). */
let overflowState = 'none';
/** Whether this tab has ever written to (or read its own) IndexedDB record. */
let overflowUsed = false;
let saveSeq = 0;
/** Resolves true once the latest save of the queue has landed somewhere. */
let overflowWrite = Promise.resolve(true);
// Every IndexedDB step runs after the one before it, so a clear made after a
// write can't land before it, and a later write always has the last word.
let overflowChain = Promise.resolve();
/** @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
function overflowStep(fn) {
  const step = overflowChain.then(fn, fn);
  overflowChain = step.then(() => {}, () => {});
  return step;
}

/**
 * Mirror the in-memory queue to device storage. Never throws — a full or
 * blocked storage must not stop the upload from being attempted (the change is
 * still in memory and can still be sent). Instead the publisher is told, once
 * per failure streak, to keep the app open until it uploads.
 * Same precedent as persistSheetsQueue().
 * @returns {boolean} whether the write landed
 */
export function saveSyncQueueToDevice() {
  const seq = ++saveSeq;
  const res = persistSyncQueue(getLocalStorage(), syncQueue, QUEUE_KEY);
  if (res.ok || !syncQueue.length) {
    // Landed, or there is nothing left that could be lost.
    _syncQueueHeldInMemory = false;
    overflowState = 'none';
    // Clear any IndexedDB copy, after any write to it still on its way, so a
    // restart can't replay changes that have since uploaded.
    if (overflowUsed) overflowStep(() => overflow.remove(QUEUE_KEY));
    overflowWrite = Promise.resolve(res.ok);
    return res.ok;
  }
  console.warn(`Could not store the offline sync queue (${res.reason}), keeping it in the device's larger storage`, res.error);
  // localStorage is full (or refused): keep the queue in IndexedDB, which has
  // far more room. Only if that fails too is the change at risk. Marked
  // pending straight away, so nothing mistakes the missing localStorage copy
  // for another tab having taken the queue over.
  overflowUsed = true;
  overflowState = 'pending';
  const snapshot = JSON.parse(JSON.stringify(syncQueue));
  overflowWrite = overflowStep(() => overflow.put(QUEUE_KEY, snapshot)).then(ok => {
    // A later save has already decided where the queue lives, and its own
    // step runs after this one.
    if (seq !== saveSeq) return ok;
    if (ok) {
      overflowState = 'stored';
      _syncQueueHeldInMemory = false;
      // Drop the older, smaller copy so a restart doesn't replay it. Removing
      // can't hit the quota.
      try { getLocalStorage()?.removeItem(QUEUE_KEY); } catch (_) { /* left; qids dedupe it */ }
      shown.chip();
      return true;
    }
    overflowState = 'none';
    if (!_syncQueueHeldInMemory) {
      _syncQueueHeldInMemory = true;
      shown.chip();
      shown.say(
        res.reason === 'quota'
          ? '⚠ This device is out of storage, so your change couldn\'t be saved on it. Keep the app open until it uploads, or it could be lost.'
          : '⚠ This device wouldn\'t let the app save your change. Keep the app open until it uploads, or it could be lost.',
        'err',
        9000,
      );
    }
    return false;
  });
  return false;
}

// Ask the browser not to clear this site's storage when the device runs low,
// once, the first time a change waits to upload. Installed apps are usually
// granted this without a prompt.
let persistStorageAsked = false;
function askToKeepDeviceStorage() {
  if (persistStorageAsked) return;
  persistStorageAsked = true;
  try {
    const st = typeof navigator !== 'undefined' ? navigator.storage : null;
    if (!st || typeof st.persist !== 'function') return;
    Promise.resolve(typeof st.persisted === 'function' ? st.persisted() : false)
      .then(already => (already ? true : st.persist()))
      .catch(() => { /* not granted; storage behaves as before */ });
  } catch (_) { /* unsupported */ }
}

// ── Added, sent, set aside

// Reflects the number of pending (queued, not-yet-saved) book states in the
// sync status bar so an optimistic change that hasn't reached the cloud yet
// is always visible to the user.
export function showWaitingCount() {
  const n = syncQueue.length;
  if (n > 0) shown.status('syncing', `<b>Firestore</b> · ${n} change${n === 1 ? '' : 's'} pending…`);
  shown.chip();
}

/** The parts of a book that a save made on `base` changes, as they are stored. @param {any} state @param {Record<string, string>} [base] */
export const changedParts = (state, base = {}) => Object.fromEntries(Object.entries(partHashesOf(state)).filter(([part, text]) => text !== base[part]));

/** Everything of this change the cloud may already have: sent, but the answer was never heard. Newest first, and no more than three. @param {WaitingChange} item */
export const maybeArrived = (item) => [...(item.tried ? [changedParts(item.state, item.base)] : []), ...(item.sent || [])].slice(0, 3);

/**
 * Persist a not-yet-saved book state so an optimistic UI change is never
 * lost. Only the LATEST snapshot per book is kept — a newer edit supersedes
 * an older queued one, so rapid edits don't grow the queue unbounded.
 * @param {string} bookId @param {any} state @param {any} [baseOverride] the cloud copy the change was made on
 * @param {Record<string, string>[]} [sent] what was on its way to the cloud, which may have it already, newest first
 */
export function queueSync(bookId, state, baseOverride, sent = []) {
  // Keep the merge base of the change this one supersedes: the newer snapshot
  // was still made on top of it, not on whatever the cloud holds now. Without
  // it the flush can't tell another device's edits from our own starting point.
  //
  // Never supersede the change that is uploading right now (removing the wrong
  // item when it landed dropped this edit), nor one adopted from another tab
  // (this tab's screen never showed it, so this snapshot doesn't contain it).
  const replaceable = (/** @type {WaitingChange} */ item) => item.bookId === bookId && !item.adopted && item !== inFlight;
  const prior = syncQueue.find(replaceable);
  const uploading = !prior && inFlight && inFlight.bookId === bookId && !inFlight.adopted ? inFlight : null;
  const base = prior?.base || uploading?.base || baseOverride || liveBaseFor(bookId);
  // Made on top of the uploading snapshot: once that lands, this merges against
  // it (changeLanded swaps the base in). Until then it waits behind it.
  const after = prior?.after || uploading?.qid || undefined;
  const unheard = prior ? maybeArrived(prior) : sent;
  syncQueue = syncQueue.filter(item => !replaceable(item));
  // A copy, not the live object: later edits mutate states[bookId] in place,
  // and the queued snapshot has to stay the one this base describes.
  syncQueue.push({
    bookId, state: JSON.parse(JSON.stringify(state)), ts: Date.now(), base,
    qid: `${SYNC_TAB_ID}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    ...(after ? { after } : {}),
    ...(unheard.length ? { sent: unheard } : {}),
  });
  // Must not throw: the upload below is attempted whether or not the device
  // copy landed, so a full storage can't strand the change with no retry.
  saveSyncQueueToDevice();
  askToKeepDeviceStorage();
  showWaitingCount();
  send();
}

/**
 * Take exactly this change out of the queue. Removing whatever was at the head
 * would be wrong by now: an edit queued during the upload could have changed it.
 * @param {WaitingChange} item
 */
export function dropChange(item) {
  const at = syncQueue.indexOf(item);
  if (at !== -1) syncQueue.splice(at, 1);
}

/** @param {string} bookId */
export const bookIsWaiting = (bookId) => syncQueue.some(item => item.bookId === bookId);

/** A removed book's waiting changes would write it back. @param {string} bookId */
export function forgetWaitingChanges(bookId) {
  if (!bookIsWaiting(bookId)) return;
  syncQueue = syncQueue.filter(item => item.bookId !== bookId);
  saveSyncQueueToDevice();
  showWaitingCount();
}

// Changes held because their book left the catalogue (deleted on another
// device, or its id renamed). Once the cloud's catalogue has loaded and still
// lacks the book, they can never be sent, so they move out of the queue and
// the "changes pending" note can clear. They are kept on this device rather
// than thrown away, in case one is ever needed again.
const PARKED_KEY = 'lyrical_parked_sync_v1';
const PARKED_LIMIT = 20;
export function parkSyncItemsForMissingBooks() {
  const held = syncQueue.filter(item => !BOOKS[item.bookId]);
  if (!held.length) return 0;
  const ls = getLocalStorage();
  try {
    const prev = JSON.parse((ls && ls.getItem(PARKED_KEY)) || '[]');
    const parked = (Array.isArray(prev) ? prev : []).concat(held.map(item => ({ ...item, parkedAt: Date.now() })));
    if (ls) ls.setItem(PARKED_KEY, JSON.stringify(parked.slice(-PARKED_LIMIT)));
  } catch (e) {
    console.warn('Could not keep the parked changes on this device', e);
  }
  console.warn(`[sync] ${held.length} change(s) for books no longer in the catalogue were set aside: ${[...new Set(held.map(i => i.bookId))].join(', ')}`);
  syncQueue = syncQueue.filter(item => BOOKS[item.bookId]);
  saveSyncQueueToDevice();
  showWaitingCount();
  return held.length;
}

// ── Other tabs

// Changes kept in IndexedDB by this tab before a reload, or by a tab that is
// gone, are taken back into this tab's queue: stored here first, and only then
// removed from where they were. Marked `adopted` so a new edit on this screen,
// which never showed them, can't supersede them.
let ownOverflowRead = false;
export async function adoptOverflowSyncChanges() {
  // This tab's own record is read back once, at startup (it is what a reload
  // left behind). After that this tab writes and clears it itself, and a read
  // racing that clear must not bring back changes that already uploaded.
  const readOwn = !ownOverflowRead;
  const storage = getLocalStorage();
  const take = await overflowStep(async () => {
    const now = Date.now();
    const records = await overflow.readMatching(key => key === QUEUE_KEY
      ? readOwn && !ownOverflowRead
      : isOrphanQueueKey(storage, key, SYNC_TAB_ID, now));
    if (records !== null) ownOverflowRead = true;
    return records || [];
  });
  if (take.some(r => r.key === QUEUE_KEY)) overflowUsed = true;
  if (!take.length) return;
  const have = new Set(syncQueue.map(item => item.qid).filter(Boolean));
  /** @type {WaitingChange[]} */
  const fresh = [];
  take.forEach(r => r.queue.forEach((item, i) => {
    if (!item || typeof item.bookId !== 'string' || !item.state || typeof item.state !== 'object') return;
    const qid = item.qid || `${r.key}#${item.ts || 0}#${i}`;
    if (have.has(qid)) return;
    have.add(qid);
    fresh.push({ ...item, qid, adopted: true });
  }));
  syncQueue.push(...fresh);
  saveSyncQueueToDevice();
  const stored = await overflowWrite;
  if (!stored) {
    syncQueue = syncQueue.filter(item => !fresh.includes(item));
    return;
  }
  // Stored under this tab's key now (in localStorage, or as this tab's own
  // overflow record): the old records can go.
  await Promise.all(take.filter(r => r.key !== QUEUE_KEY || overflowState === 'none')
    .map(r => overflowStep(() => overflow.remove(r.key))));
  if (fresh.length) {
    console.info(`[sync] took back ${fresh.length} change(s) kept in the device's larger storage`);
    showWaitingCount();
    send();
  }
}

// A tab closed (or frozen) before its offline changes uploaded leaves them under
// its own key. Any live tab adopts them: stored under this tab's key first, and
// only then removed from the old one, so a failed write leaves them where they
// were. Web Locks (where the browser has them) stop two tabs adopting the same
// change at once and uploading it twice.
export async function adoptOrphanedSyncChanges() {
  const storage = getLocalStorage();
  if (!storage) return;
  const adopt = async () => {
    const { items, keys } = readOrphanQueues(storage, SYNC_TAB_ID);
    if (!keys.length) return;
    const have = new Set(syncQueue.map(item => item.qid).filter(Boolean));
    const fresh = items.filter(item => !have.has(item.qid));
    syncQueue.push(...fresh);
    const stored = saveSyncQueueToDevice() || await overflowWrite;
    if (!stored) {
      // Couldn't store them here: leave them under the old key for a later pass.
      syncQueue = syncQueue.filter(item => !fresh.includes(item));
      return;
    }
    releaseOrphanKeys(storage, keys);
    if (fresh.length) {
      console.info(`[sync] adopted ${fresh.length} change(s) left by another tab`);
      showWaitingCount();
      send();
    }
  };
  try {
    if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') {
      await navigator.locks.request('lm-sync-adopt', adopt);
    } else {
      await adopt();
    }
  } catch (e) {
    console.warn('[sync] could not adopt another tab\'s changes', e);
  }
}

/**
 * True when another tab has adopted this tab's queue (this tab was frozen long
 * enough to look closed, e.g. restored from the back-forward cache). Its key is
 * gone though the last write here landed, so uploading the in-memory copy would
 * send those changes a second time.
 */
export function takenByAnotherTab() {
  if (!syncQueue.some(item => !item.adopted) || _syncQueueHeldInMemory || overflowState !== 'none') return false;
  const storage = getLocalStorage();
  if (!storage) return false;
  try { return storage.getItem(QUEUE_KEY) === null; } catch (_) { return false; }
}

/** The queue is in the device's larger storage, where only asking can tell whether another tab took it. */
export const keptInLargerStorage = () => overflowState === 'stored';

/**
 * The same question while the queue lives in IndexedDB: a tab that took it over
 * (this one looked closed: frozen in the background, or its heartbeat couldn't
 * be written on a full device) removed the record.
 * @returns {Promise<boolean | null>} null when the read was refused, which tells us nothing
 */
export async function takenFromLargerStorage() {
  if (!keptInLargerStorage() || !syncQueue.some(item => !item.adopted)) return false;
  const seq = saveSeq;
  const present = await overflowStep(() => overflow.has(QUEUE_KEY));
  if (seq !== saveSeq || !keptInLargerStorage()) return false;
  if (present === null) return null;
  if (!present) overflowState = 'none';
  return !present;
}

/** Another tab has these now and uploads them; sending them too would record them twice. Keep only what was adopted here. */
export function leaveToTheOtherTab() {
  syncQueue = syncQueue.filter(item => item.adopted);
  saveSyncQueueToDevice();
  showWaitingCount();
}

/** Once, as the app starts. */
export function startWaitingChanges() {
  markTabAlive(getLocalStorage(), SYNC_TAB_ID);
  if (loaded.discarded) {
    console.warn('Offline sync queue was unreadable and was set aside', loaded);
    // Deferred so the rest of the app has loaded.
    setTimeout(() => shown.say(
      loaded.queue.length
        ? '⚠ Some changes waiting on this device to upload couldn\'t be read. The rest will still upload — check your latest sales reached the cloud.'
        : '⚠ Changes waiting on this device to upload couldn\'t be read. Check your latest sales reached the cloud.',
      'err',
      9000,
    ), 0);
  }
  setInterval(() => {
    markTabAlive(getLocalStorage(), SYNC_TAB_ID);
    adoptOrphanedSyncChanges();
    adoptOverflowSyncChanges();
  }, SYNC_TAB_HEARTBEAT_MS);
  window.addEventListener('pagehide', () => markTabGone(getLocalStorage(), SYNC_TAB_ID));
  window.addEventListener('pageshow', (e) => {
    if (!e.persisted) return;
    markTabAlive(getLocalStorage(), SYNC_TAB_ID);
    send();
  });
  setTimeout(adoptOrphanedSyncChanges, 0);
  setTimeout(adoptOverflowSyncChanges, 0);
}
