// Reading the books from the cloud, and following what other devices change in them.
import { bookInSyncWithCloud, saveState } from '../core/book-saves.js';
import { cloudReady, lastSaveTimes, lastSavedHashes, liveBaseFor, noteScreenBase } from '../core/cloud-copy.js';
import { openCallScreen, shopBoxes, taxDatesFeature } from '../core/lazy-screens.js';
import { recomputeAfters } from '../core/recompute.js';
import { isAuthor, isPublisherSession } from '../core/session.js';
import { noteDeviceCopyFresh, noteStartupFinished } from '../core/startup-state.js';
import { BOOKS, activeBook, announceBookChanged, defaultState, isSafeKey, states } from '../core/store.js';
import { loadTaxCenter } from '../core/tax-book.js';
import { syncQueue } from '../core/waiting-changes.js';
import { renderCurrent, scheduleRender, scheduleTodoBadgeRefresh } from './repaint.js';
import { exposeToPage } from '../lib/actions.js';
import { reportClientError } from '../lib/client-errors.js';
import { deriveOnHand } from '../lib/inventory.js';
import { restoreRecords } from '../lib/storage-mode.js';
import { readableSubmissions } from '../lib/submissions.js';
import { showToast } from '../lib/toast.js';
import { appSwitchBooksReady } from '../features/app-switch.js';
import { noteBooksReady } from '../features/attention.js';
import { whenReceiptsLoad } from '../features/receipts-door.js';
import { updateSubheader } from '../features/role-view.js';
import { scheduleMoneyOutSheetSyncAll } from '../features/sheets-bridge.js';
import { setSyncState } from '../features/sync-status.js';
import { refreshAttentionSurfaces } from '../features/todo-screens.js';
import { startWebsiteLink } from '../features/website-link.js';
import { invalidateAppliedIds } from '../core/applied-orders.js';
import { cloud } from '../data/cloud.js';

const _unreadableSubsTold = new Set(); // books whose unreadable submissions were already mentioned

export async function loadBook(bookId) {
  if (!isSafeKey(bookId)) return;
  setSyncState('syncing', '<b>Firestore</b> · loading…');
  try {
    if (!cloudReady) throw new Error('not ready');
    // A book added after the move to the new storage still lives in the old one,
    // out of the website link's reach: move it over before reading it.
    let lateRecords = [];
    if (window.IS_PUBLISHER && typeof cloud.adoptBook === 'function') {
      try {
        const moved = await cloud.adoptBook(bookId);
        if (moved && Array.isArray(moved.late)) lateRecords = moved.late;
        // Moved, and the copy was checked record by record against the old one.
        if (moved && moved.decision === 'adopted' && moved.state) {
          const title = (BOOKS[bookId] && BOOKS[bookId].title) || bookId;
          const sales = (moved.state.hist || []).filter(h => h && !h.voided).length;
          const onHand = deriveOnHand(moved.state, BOOKS[bookId]);
          showToast(`✓ ${title} moved to the new storage — ${sales} sale${sales === 1 ? '' : 's'} and ${onHand} on hand, checked against the old copy`, 'ok', 7000);
        }
      } catch (e) { console.warn('Could not move book to the new storage', bookId, e); }
    }
    const json = await cloud.loadBook(bookId);
    // What the screen is about to be built on: the copy just read.
    noteScreenBase(bookId, liveBaseFor(bookId));
    const book = BOOKS[bookId];
    if (json) {
      const loaded = JSON.parse(json);
      states[bookId] = { ...defaultState(book), ...loaded };
    } else {
      states[bookId] = defaultState(book);
    }
    // A change made here that hasn't uploaded yet (say, a sale recorded offline
    // before a reload) isn't in the cloud copy. Show it: the next edit is built
    // on the screen and supersedes the queued change, so a screen without it
    // made that edit silently drop it. lastSavedHashes stays on the cloud copy
    // below, so the book still reads as having something to send.
    const pending = [...syncQueue].reverse().find(item => item.bookId === bookId && !item.adopted);
    if (pending) states[bookId] = { ...defaultState(book), ...JSON.parse(JSON.stringify(pending.state)) };
    if (!states[bookId].doneIds) states[bookId].doneIds = [];
    if (!states[bookId].artistTransfers) states[bookId].artistTransfers = [];
    if (!states[bookId].artistPayouts) states[bookId].artistPayouts = [];
    if (!states[bookId].expenses) states[bookId].expenses = [];
    // Sync artist payment link to book object so publisher can read it in reimbursements
    if (states[bookId].artistPaymentLink) BOOKS[bookId].artistPaymentLink = states[bookId].artistPaymentLink;
    recomputeAfters(states[bookId], BOOKS[bookId]);
    lastSavedHashes[bookId] = pending && json ? json : JSON.stringify(states[bookId]);
    // Sales another device saved to the old storage while this book was moving:
    // add them through the normal save, which only adds to the cloud copy.
    if (lateRecords.length && restoreRecords(states[bookId], lateRecords)) {
      recomputeAfters(states[bookId], BOOKS[bookId]);
      saveState(bookId).catch(e => console.warn('Could not save records found during the move', bookId, e));
    }
    // Watch for live updates
    cloud.watchSubmissions(bookId, data => {
      // Cleaned once here so no screen that lists them can trip over one
      // unreadable document (see lib/submissions.js).
      const { clean, dropped } = readableSubmissions(data);
      if (dropped.length) {
        reportClientError('submission-unreadable', `${bookId}: ${dropped.slice(0, 5).join(', ')}`);
        // Hidden, so say so once: otherwise the artist thinks it is waiting
        // for approval and nobody ever sees it.
        if (!_unreadableSubsTold.has(bookId)) {
          _unreadableSubsTold.add(bookId);
          showToast(`⚠ ${dropped.length === 1 ? 'One pending artist entry' : `${dropped.length} pending artist entries`} for ${(BOOKS[bookId] && BOOKS[bookId].title) || 'a book'} could not be read and ${dropped.length === 1 ? 'is' : 'are'} hidden. Ask for ${dropped.length === 1 ? 'it' : 'them'} to be sent again.`, 'warn', 9000);
        }
      }
      window.authorSubmissions[bookId] = clean;
      if (activeBook === bookId || activeBook === 'all') scheduleRender();
      else scheduleTodoBadgeRefresh();
    });

    cloud.watchBook(bookId, json2 => {
      noteDeviceCopyFresh();
      if (json2 === lastSavedHashes[bookId]) return;
      // This book has an unsent change. Replacing the screen with the cloud
      // copy would hide it until the flush; the flush merges the two and
      // adopts the result instead. Same while a save is in flight: the snapshot
      // may be that save's own echo, older than an edit made since, and the
      // save already reads and merges the server copy.
      if (!bookInSyncWithCloud(bookId)) return;
      // A copy that can't be read is skipped, not applied: the screen keeps
      // what it has and the next good copy replaces it.
      let loaded;
      try { loaded = JSON.parse(json2); } catch (e) { reportClientError('watch-unreadable', `${bookId}: ${e && e.message}`); return; }
      states[bookId] = { ...defaultState(book), ...loaded };
      if (!states[bookId].doneIds) states[bookId].doneIds = [];
      if (!states[bookId].artistTransfers) states[bookId].artistTransfers = [];
      if (!states[bookId].artistPayouts) states[bookId].artistPayouts = [];
      recomputeAfters(states[bookId], BOOKS[bookId]);
      lastSavedHashes[bookId] = json2;
      noteScreenBase(bookId, liveBaseFor(bookId));
      // Another device saved this book. Its expense rows reach the sheet even if
      // that device has no sheet connected, and the website's stock follows the
      // cloud copy (wireBookEvents, startWebsiteLink).
      announceBookChanged(bookId, 'remote');
      invalidateAppliedIds();
      if (activeBook === bookId || activeBook === 'all') scheduleRender();
      // Suppress the echo-toast that fires right after a local save is written to Firestore
      const timeSinceLastSave = Date.now() - (lastSaveTimes[bookId] || 0);
      if (timeSinceLastSave > 3000) {
        showToast('↺ ' + book.title + ' updated from Firestore');
      }
    });
  } catch (e) {
    // A book that failed to load and a book with no data render identically —
    // both are an empty ledger — so say which happened. The error itself was
    // discarded entirely before this: no console line, no report, just a
    // status pill reading "connection failed" next to what looks like a book
    // with no sales in it.
    console.error('loadBook failed', bookId, e);
    reportClientError('load-book-failed', e && e.message, { stack: e && e.stack });
    const priorState = states[bookId];
    // A copy shown from the device while starting up was never loaded: a
    // failed first load says so, the same as with nothing on screen.
    if (priorState && !priorState._loadFailed && !priorState._preview) {
      // A reload that failed leaves the book already on screen untouched; the
      // real data is still there, so don't swap it for an empty ledger.
      setSyncState('error', '<b>Firestore</b> · reload failed');
      showToast(`⚠ Could not refresh ${(BOOKS[bookId] && BOOKS[bookId].title) || bookId} — still showing the last copy loaded.`, 'err', 5000);
      return;
    }
    states[bookId] = defaultState(BOOKS[bookId]);
    // Mark the state so a later save can tell it apart from a genuinely empty
    // book. Non-enumerable so it never reaches Firestore via JSON.stringify.
    Object.defineProperty(states[bookId], '_loadFailed', { value: true, enumerable: false, configurable: true });
    setSyncState('error', '<b>Firestore</b> · connection failed');
    const title = (BOOKS[bookId] && BOOKS[bookId].title) || bookId;
    showToast(`⚠ Could not load ${title} — showing an empty book, not real data. Reload once you're back online.`, 'err', 7000);
  }
}

// `settingsLoaded` is boot's read of the shared settings, running alongside the
// books; the open-call migration and the render wait for it.
/** @param {{ settingsLoaded?: Promise<unknown> }} [waits] */
export async function loadAllBooks({ settingsLoaded } = {}) {
  setSyncState('syncing', '<b>Firestore</b> · loading all books.');
  // Receipts are fetched while the books are on their way, so the first page can count the ones waiting.
  whenReceiptsLoad(() => {});
  // The Tax Centre is read alongside the books (it needs nothing from them),
  // and the day's exchange-rate download finishes after the first render
  // instead of before it — see loadTaxCenter.
  await Promise.all([
    Promise.all(Object.keys(BOOKS).map(id => loadBook(id))),
    loadTaxCenter({ ratesInBackground: true }),
    settingsLoaded,
  ]);
  // Open-call contributors older builds kept on the book itself move to their
  // own project, from the books just loaded (no extra reads).
  if (isPublisherSession()) await openCallScreen.get().then(m => m.migrateLegacyOpenCalls(states, saveState)).catch(e => console.warn('Open call migration failed', e));
  // Catch the sheet up on expenses and artist payments — the first time after
  // this update that is every one of them; afterwards only what changed.
  scheduleMoneyOutSheetSyncAll();
  noteBooksReady();
  whenReceiptsLoad(m => { m.startEmailInboxWatcher(); refreshAttentionSurfaces(); });
  // Orders from the shop's website, once every book is here to match them against.
  startWebsiteLink();
  // A link from the website to one of its orders can open now.
  appSwitchBooksReady();
  setSyncState('ok', '<b>Firestore</b> · connected · live sync on');
  updateSubheader();
  renderCurrent();
  if (isPublisherSession()) void shopBoxes.get().then((m) => m.startShopBoxes(), () => undefined);
  if (isPublisherSession()) void taxDatesFeature.get().then((m) => { refreshAttentionSurfaces(); m.renderTodayTax(); }, () => undefined);
  noteStartupFinished();
  noteDeviceCopyFresh();
}

export async function forceSync() {
  // Still starting up: the first load is already on its way.
  if (!cloudReady) { showToast('Still loading — the latest copy is on its way'); return; }
  if (isAuthor() && activeBook) { await loadBook(activeBook); renderCurrent(); }
  else {
    // loadAllBooks() already awaits loadTaxCenter(). Calling it again here
    // re-read the settings document, and on the first sync of a day it also
    // re-fetched the FX rates: refreshDailyRates() marks the day done by
    // calling saveTaxCenter() WITHOUT awaiting it, so the second read raced
    // that write, usually won, and came back without lastRateSync set.
    await loadAllBooks();
  }
}

/** Nothing has been sent in by an author yet. */
export function startLoadBooks() {
  exposeToPage({ forceSync });
  // ── PER-BOOK STATE
  // states[bookId] = { stock, sold, revenue, chStats, hist, stores, ledger, doneIds }
  window.authorSubmissions = {}; // Tracks pending expenses/sales by Authors
}
