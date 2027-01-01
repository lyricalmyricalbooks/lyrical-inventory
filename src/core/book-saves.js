// The one way a book reaches the cloud. saveState sends the book on screen, or leaves the change waiting on this device
// (waiting-changes.js) when the cloud can't be reached; sendWaitingChanges sends what waited. Either way the save is merged
// with whatever another device wrote meanwhile, and the joined result comes back to the screen.
import { BOOKS, activeBook, announceBookChanged, announceBookSaved, states } from './store.js';
import { cloudReady, forgetCloudCopy, lastSaveTimes, lastSavedHashes, liveBaseFor, noteScreenBase, screenBaseFor } from './cloud-copy.js';
import { completeBook, openBook } from './open-book.js';
import { recomputeAfters } from './recompute.js';
import { shown } from './saving-screen.js';
import {
  _syncQueueHeldInMemory, bookIsWaiting, changedParts, dropChange, forgetWaitingChanges, keptInLargerStorage, leaveToTheOtherTab, maybeArrived,
  queueSync, saveSyncQueueToDevice, setInFlight, showWaitingCount, syncQueue, takenByAnotherTab, takenFromLargerStorage, whenChangesWait,
} from './waiting-changes.js';
import { bookSizeMessage, bookSizeReport } from '../lib/book-size.js';
import { syncStoredStock } from '../lib/inventory.js';
import { partHashesOf } from '../lib/merge-state.js';
import { storageRead, storageSet } from '../data/device.js';
import { pickNextSyncItem } from '../lib/sync-queue-store.js';
import { cloud } from '../data/cloud.js';

/** @typedef {import('./waiting-changes.js').WaitingChange} WaitingChange */
/** @typedef {{ ok?: boolean, permanent?: boolean, code?: string, reason?: string, merged?: boolean, state?: any, conflicts?: any[] } | undefined} SaveAnswer what cloud.saveBook says */

const titleOf = (bookId) => (BOOKS[bookId] && BOOKS[bookId].title) || bookId;
const onScreen = (bookId) => activeBook === bookId || activeBook === 'all';

// ── When the cloud last heard from this device

const LAST_CLOUD_SYNC_KEY = 'lm-last-cloud-sync';
/** Epoch ms of the last confirmed cloud write, persisted so a reload while
 *  offline still knows how stale the cloud copy is. @type {number | null} */
export let lastCloudSyncAt = (() => {
  const raw = Number(storageRead(LAST_CLOUD_SYNC_KEY));
  return Number.isFinite(raw) && raw > 0 ? raw : null;   // private mode / blocked storage
})();

/** Stamp a confirmed cloud write. Storage failures are never worth throwing on. */
function markCloudSynced() {
  lastCloudSyncAt = Date.now();
  storageSet(LAST_CLOUD_SYNC_KEY, String(lastCloudSyncAt));
}

// ── Sending what waited

/** True once sending has failed and is backing off; cleared on success. */
export let _syncRetrying = false;
/** @type {ReturnType<typeof setTimeout> | undefined} */
let retryTimer;
let retryAttempt = 0;
let flushing = false;

/** @param {number} ms */
function sendAgainIn(ms) {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(sendWaitingChanges, ms);
}

/** Drop the backoff, so the next send starts at once: the connection is back, or someone who knows it is pressed the button. */
export function forgetBackoff() {
  clearTimeout(retryTimer);
  retryTimer = undefined;
  retryAttempt = 0;
  syncQueue.forEach(item => { delete item.retryAt; });
}

export function retrySyncNow() {
  forgetBackoff();
  sendWaitingChanges();
}

const someBackingOff = () => syncQueue.some(other => other.retryAt && other.retryAt > Date.now());

export async function sendWaitingChanges() {
  if (flushing) return;
  if (!navigator.onLine || !cloudReady || !syncQueue.length) return;
  /** @type {boolean | null} */
  let gone = false;
  if (keptInLargerStorage()) {
    // Nothing may run between the answer and the send below, or two sends could start at once.
    flushing = true;
    try { gone = await takenFromLargerStorage(); } finally { flushing = false; }
  }
  // An aborted read tells us nothing about ownership. Keep the queue
  // intact and recheck before either uploading or dropping these rows.
  if (gone === null) { sendAgainIn(5000); return; }
  if (gone || takenByAnotherTab()) {
    leaveToTheOtherTab();
    if (!syncQueue.length) return;
  }
  // A change for a book that isn't in the catalogue (deleted on another device,
  // say) is held, not sent: uploading it would bring the book's data back.
  const item = pickNextSyncItem(syncQueue.filter(i => BOOKS[i.bookId]));
  if (!item) {
    // Everything left is backing off after a failure (or waiting behind a
    // change that is); wake for the soonest retry.
    const now = Date.now();
    const waits = syncQueue.map(i => i.retryAt).filter(t => t && t > now);
    if (waits.length) sendAgainIn(Math.min(...waits) - now);
    return;
  }
  flushing = true;
  setInFlight(item);
  try {
    // An item saved by an older build has no base: an empty one makes the merge a
    // union, which may keep a row another device deleted but never drops one.
    const sent = maybeArrived(item);
    // Noted on the device first: if the app closes before the answer, the next start asks whether this got there.
    const first = !item.tried;
    if (first) { item.tried = true; saveSyncQueueToDevice(); }
    /** @type {SaveAnswer} */
    const res = await cloud.saveBook(item.bookId, JSON.stringify(item.state), { base: item.base || {}, ...(sent.length ? { sent } : {}) });
    if (res && res.ok === false && res.permanent) { changeRefused(item, res); return; }
    // The server copy couldn't be read, so nothing was written and the queued
    // change is still pending. Treat it exactly like a failed write: keep it
    // queued and let the backoff retry rather than dropping it.
    if (res && res.ok === false) {
      if (first && res.reason !== 'write-failed') item.tried = false; // nothing was written
      throw new Error(res.reason || 'save-unverified');
    }
    changeLanded(item, res);
  } catch (e) {
    changeFailed(item, e);
  }
}

// Permanent Firestore rejections (permission-denied, invalid-argument, etc.)
// will never succeed on retry — drop the poison-pill item from the retry loop
// instead of spinning every 30s forever.
function changeRefused(item, res) {
  console.error('[sync] permanently rejected by cloud, stopping retries for', item.bookId, res.code);
  setInFlight(null);
  dropChange(item);
  saveSyncQueueToDevice();
  flushing = false;
  _syncRetrying = someBackingOff();
  showWaitingCount();
  shown.status('error', `<b>Firestore</b> · save rejected (${res.code || 'error'})`);
  shown.chip();
  if (syncQueue.length) sendWaitingChanges();
}

/** @param {WaitingChange} item @param {SaveAnswer} res */
function changeLanded(item, res) {
  setInFlight(null);
  dropChange(item);
  // An edit queued while this was uploading was made on top of this snapshot,
  // so this snapshot (not the base this one carried) is its merge base.
  if (item.qid) {
    syncQueue.forEach(next => {
      if (next.after === item.qid) { next.base = partHashesOf(item.state); delete next.after; }
    });
  }
  // This is the path that matters after a stretch offline: whatever the other
  // device wrote while we were away is now merged in, so adopt the reconciled
  // state instead of leaving the screen on our pre-merge copy — unless a newer
  // change to this book is still queued: the screen already shows it, and its
  // own upload merges and adopts the result.
  const newerPending = bookIsWaiting(item.bookId);
  if (res && res.merged && res.state) {
    if (!newerPending) adoptMergedState(item.bookId, res);
    else shown.merged(item.bookId, res.conflicts);
    lastSaveTimes[item.bookId] = Date.now();
  } else {
    matchScreenToLanded(item, newerPending);
  }
  // Cannot throw. This item IS uploaded; a storage error here used to be taken
  // for a failed upload, report a false "Save failed" and stall the queue.
  saveSyncQueueToDevice();
  // Still backing off on another book's change? Keep the retry state (and the
  // chip saying so) until that one lands too.
  if (!someBackingOff()) {
    retryAttempt = 0;
    _syncRetrying = false;
  }
  flushing = false;
  markCloudSynced();
  announceBookSaved(item.bookId);
  if (syncQueue.length) {
    showWaitingCount();
    sendWaitingChanges();
  } else {
    shown.status('ok', '<b>Firestore</b> · connected · live sync on');
    shown.say('✅ All changes synced');
    shown.chip();
  }
}

/** The cloud now holds exactly this change. Does the screen? @param {WaitingChange} item @param {boolean} newerPending */
function matchScreenToLanded({ bookId, state }, newerPending) {
  const json = JSON.stringify(state);
  const screen = states[bookId];
  if (!screen) return;
  const screenJson = JSON.stringify(screen);
  if (screenJson === json) {
    // Mark this exact snapshot as saved so saveState won't re-send it.
    lastSavedHashes[bookId] = json;
    lastSaveTimes[bookId] = Date.now();
    noteScreenBase(bookId, partHashesOf(state));
    return;
  }
  if (newerPending) return;
  // A change this screen never showed (queued in an earlier session or by
  // another tab) is now the cloud copy. Untouched since it was loaded:
  // show that copy. Otherwise merge the two, against the copy the screen
  // was built on, so the sale appears and nothing on screen is lost.
  if (screenJson === lastSavedHashes[bookId]) {
    const book = BOOKS[bookId];
    states[bookId] = book ? openBook(book, JSON.parse(json)) : JSON.parse(json);
    lastSavedHashes[bookId] = json;
    noteScreenBase(bookId, partHashesOf(state));
    if (onScreen(bookId)) shown.redraw();
  } else {
    Promise.resolve().then(() => saveState(bookId))
      .catch(e => console.warn('[sync] could not merge an uploaded change into the screen', e));
  }
}

/** @param {WaitingChange} item @param {unknown} e */
function changeFailed(item, e) {
  console.error('Queue sync failed', e);
  flushing = false;
  setInFlight(null);
  // Schedule an automatic retry with exponential backoff (capped at 30s)
  // so a transient failure reconciles itself without user action.
  retryAttempt++;
  _syncRetrying = true;
  const delay = Math.min(30000, 2000 * Math.pow(2, retryAttempt - 1));
  // This change backs off on its own, so one book the cloud keeps refusing
  // (a permission error, an oversized record) can't hold up every other book.
  item.retryAt = Date.now() + delay;
  shown.status('error', `<b>Firestore</b> · ${syncQueue.length} pending · retrying…`);
  if (retryAttempt === 1) {
    // Don't claim "saved locally" when the device just refused to store it.
    if (_syncQueueHeldInMemory) shown.say('⚠ Save failed — keep the app open; your change will retry but isn\'t stored on this device', 'err', 8000);
    else shown.say('⚠ Save failed — your change is saved locally and will retry', 'err', 4000);
  }
  shown.chip();
  sendAgainIn(delay);
  // Other books' changes needn't wait out this one's backoff.
  if (pickNextSyncItem(syncQueue)) setTimeout(sendWaitingChanges, 0);
}

// ── Saving the book on screen

// One save per book at a time. Two overlapping saves both took the merge base
// from before either landed, so the second saw the first's new sales as another
// device's additions and the merge kept them twice. A save asked for while one
// is in flight now waits and runs once, afterwards, with whatever the book holds
// by then; callers awaiting it resolve when that later save is done.
/** @type {Map<string, Promise<void>>} */
const saveRuns = new Map();
/** @type {Set<string>} */
const saveAgain = new Set();

/** @param {string} bookId */
export async function saveState(bookId) {
  // The count on hand is what the records add up to, set here before anything
  // is saved or redrawn, so no screen can show a hand-adjusted figure.
  // Only a book this device actually holds: a name like "__proto__" must never
  // reach an object it doesn't own.
  if (Object.hasOwn(states, bookId) && Object.hasOwn(BOOKS, bookId)) syncStoredStock(states[bookId], BOOKS[bookId]);
  // Whatever changed the book, it is being saved: everything that follows a
  // change (the Google Sheet's expense rows, the header counts) hears it here.
  // See wireBookEvents.
  announceBookChanged(bookId);
  const running = saveRuns.get(bookId);
  if (running) {
    saveAgain.add(bookId);
    return running;
  }
  const run = (async () => {
    let base;
    do {
      saveAgain.delete(bookId);
      base = await saveStateNow(bookId, base);
    } while (saveAgain.has(bookId) || base);
  })();
  saveRuns.set(bookId, run);
  try {
    await run;
  } finally {
    saveRuns.delete(bookId);
  }
}

/** What each running save sent, and the cloud copy it was made on. @type {Map<string, { json: string, base?: Record<string, string> }>} */
const onTheirWay = new Map();

/** Settles once the running save of this book has reached the cloud, or waits on this device. @param {string} bookId */
export const whenSaved = (bookId) => saveRuns.get(bookId) || Promise.resolve();

/**
 * The app is closing. A save still on its way is only in memory, so on a slow line a sale closed straight after was gone.
 * Leave a copy waiting on this device, with what had been sent: if the cloud got that after all, it isn't added again.
 */
function keepRunningSaves() {
  for (const [bookId, { json, base = liveBaseFor(bookId) || {} }] of onTheirWay) {
    if (states[bookId]) queueSync(bookId, states[bookId], base, [changedParts(JSON.parse(json), base)]);
  }
}

/** True while a save of this book is running (the live listener stands aside). @param {string} bookId */
const saveInFlight = (bookId) => saveRuns.has(bookId);

/**
 * True when this device holds the book as the cloud has it: nothing waiting to
 * upload and no save running. While a change is waiting, the live listener
 * ignores other devices' updates to the book, so this device's copy may be
 * missing their newest records — the Google Sheet tidy-up leaves such a book
 * alone rather than remove rows for records it simply hasn't seen yet.
 * @param {string} bookId
 */
export function bookInSyncWithCloud(bookId) {
  return !bookIsWaiting(bookId) && !saveInFlight(bookId);
}

/**
 * @param {string} bookId
 * @param {any} [rebase] the merge base for a save that follows a merged one: the snapshot that save sent
 * @returns {Promise<any>} such a base, when this save merged but the book was edited while it ran, so the follow-up save
 *   merges those edits in rather than writing over what the other device added
 */
async function saveStateNow(bookId, rebase) {
  const state = states[bookId];
  if (!state) {
    console.warn(`saveState: No local state found for bookId: ${bookId}`);
    shown.status('error', '<b>Firestore</b> · missing state object');
    return undefined;
  }
  // This book's load failed, so `state` is the empty default standing in for
  // data we never saw — not the book. Writing it would push an empty ledger
  // over the real one. The three-way merge in saveBook would treat the unknown
  // base as empty and union the two, so nothing would actually be lost, but a
  // save here still can't mean what the user intends: they are looking at a
  // blank screen and any edit is reasoning about the wrong data.
  //
  // Self-clearing: watchBook replaces states[bookId] wholesale when real data
  // arrives, and the marker is a property of the object it replaces.
  if (state._loadFailed) {
    shown.say(`⚠ Not saving — ${titleOf(bookId)} never loaded, so this screen isn't its real data. Reload first.`, 'err', 6000);
    shown.status('error', '<b>Firestore</b> · not saving · book failed to load');
    return undefined;
  }

  const json = JSON.stringify(state);
  if (json === lastSavedHashes[bookId]) return undefined;
  const size = checkBookSize(bookId, state, json);
  shown.status('syncing', '<b>Firestore</b> · saving…');
  // Merged against the cloud copy this screen was built on (cloud-copy.js),
  // not whatever the cloud holds by now.
  const base = rebase || screenBaseFor(bookId);
  try {
    // A change for this book is already waiting in the queue: this edit was
    // made on top of it, so it must go out after it and merge against the
    // same base, not race it with a direct write.
    if (!cloudReady || !navigator.onLine || bookIsWaiting(bookId)) {
      queueSync(bookId, state, base);
      shown.status('ok', '<b>Firestore</b> · changes queued (offline)');
      return undefined;
    }
    onTheirWay.set(bookId, { json, base });
    /** @type {SaveAnswer} */
    const res = await cloud.saveBook(bookId, json, base ? { base } : undefined);
    onTheirWay.delete(bookId);
    // Couldn't read the server copy, so saveBook declined to overwrite it rather
    // than risk erasing a change made on another device. Queue and retry.
    if (res && res.ok === false) {
      queueSync(bookId, JSON.parse(json), base, res.reason === 'write-failed' ? [changedParts(JSON.parse(json), base)] : []);
      shown.status('error', '<b>Firestore</b> · could not verify cloud copy · retrying…');
      return undefined;
    }
    return bookLanded(bookId, state, json, res);
  } catch (e) {
    onTheirWay.delete(bookId);
    console.error('Firebase Save Error [%s]:', bookId, e);
    // The optimistic UI already shows this change, but the cloud write
    // failed. Queue it (with backoff retry) so the change is never lost
    // and reconciles automatically instead of silently diverging.
    queueSync(bookId, states[bookId] || state, base);
    // Too big for one cloud record: say that, not a generic retry, since
    // retrying alone won't get it through.
    if (size.level === 'over') shown.status('error', '<b>Firestore</b> · book too big to save · kept on this device');
    return undefined;
  }
}

/** @param {string} bookId @param {any} state what was on screen @param {string} json what was sent @param {SaveAnswer} res */
function bookLanded(bookId, state, json, res) {
  // Edited while the save was in flight? Then the screen holds more than was
  // sent, and the follow-up save (saveState runs one) must carry it.
  const editedSince = states[bookId] !== state || JSON.stringify(states[bookId]) !== json;
  const merged = !!(res && res.merged && res.state);
  if (merged && editedSince) {
    // Adopting would wipe the new edit off the screen. Leave it, mark the
    // book dirty against what the cloud now holds, and have the follow-up
    // merge it with the snapshot just sent as base.
    lastSavedHashes[bookId] = JSON.stringify(res.state);
    shown.merged(bookId, res.conflicts);
    saveAgain.add(bookId);
  } else if (merged) {
    // Another device had written since we last synced and saveBook merged the
    // two. Adopt the reconciled state locally so the screen matches the cloud
    // instead of the version we tried to push.
    adoptMergedState(bookId, res);
  } else {
    lastSavedHashes[bookId] = json;
    // The cloud now holds exactly what was sent.
    noteScreenBase(bookId, partHashesOf(JSON.parse(json)));
  }
  lastSaveTimes[bookId] = Date.now();
  // A confirmed cloud write — this is what "Last upload …" on the sync chip
  // measures from, so the next offline stretch can say how stale the cloud is.
  markCloudSynced();
  // The cloud now holds this book as saved: the stock number the website
  // follows is published from that saved copy (see features/website-link.js).
  announceBookSaved(bookId);
  if (merged && editedSince) return partHashesOf(JSON.parse(json));
  shown.status('ok', '<b>Firestore</b> · saved · live sync on');
  shown.saved();
  return undefined;
}

// Warn once per session per book when its fullest cloud record passes 70% of
// the size cap, and again if it goes over. A save past the cap is refused
// whole (see lib/book-size.js), so this is the only notice the owner gets
// before a book stops saving.
/** @type {Map<string, string>} */
const sizeWarned = new Map();
function checkBookSize(bookId, state, json) {
  const firestore = typeof cloud.bookIsMoved === 'function' ? !!cloud.bookIsMoved(bookId) : true;
  const report = bookSizeReport(state, { firestore, json });
  if (report.level === 'ok' || sizeWarned.get(bookId) === report.level) return report;
  sizeWarned.set(bookId, report.level);
  shown.say(bookSizeMessage(report, titleOf(bookId)), report.level === 'over' ? 'err' : 'warn', 9000);
  shown.problem('book-size', `${report.part} ${report.bytes}/${report.limit} bytes (${report.level})`, { source: bookId });
  return report;
}

// ── Joining two devices' changes

// Take on the state saveBook reconciled with another device's copy, so the
// screen shows what the cloud actually holds rather than the version this
// device tried to push.
function adoptMergedState(bookId, res) {
  const book = BOOKS[bookId];
  // Backfill any key the merge dropped (deleted on both sides) the same way
  // loadBook does, so a renderer can't trip over a missing array.
  states[bookId] = book ? completeBook(book, res.state) : res.state;
  // Track the server's version, not the defaults-filled local one — if they
  // differ, the next saveState writes the difference instead of skipping it.
  lastSavedHashes[bookId] = JSON.stringify(res.state);
  noteScreenBase(bookId, partHashesOf(res.state));
  if (onScreen(bookId)) shown.redraw();
  shown.merged(bookId, res.conflicts);
}

/** Forget how a book that is being removed was last saved, and anything of it still waiting to upload. @param {string} bookId */
export function forgetBookSync(bookId) {
  forgetCloudCopy(bookId);
  forgetWaitingChanges(bookId);
}

/** Once, as the app starts. */
export function startSaving() {
  whenChangesWait(sendWaitingChanges);
  window.addEventListener('pagehide', keepRunningSaves);
  // Called by saveBook once a three-way merge has produced a combined state, before
  // any of it is written. stock, revenue, per-channel stats and each history row's
  // running balance are all derived from hist/ledger, so after rows from two
  // devices are interleaved they have to be recomputed — otherwise the merged blob
  // would carry one device's totals against both devices' rows.
  cloud.finishMerge = (bookId, merged) => {
    try {
      const book = BOOKS[bookId];
      if (book && merged) recomputeAfters(merged, book);
    } catch (e) {
      console.error('[sync] could not recompute merged state', e);
    }
    return merged;
  };
}
