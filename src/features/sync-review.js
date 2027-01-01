// Edits made on two devices at once. A merge is normal and needs no alarm; a conflict means the same record was edited in
// two places and one version was dropped, which the user should hear about rather than discover in the ledger later. The
// dropped version is kept on this device (lib/sync-conflicts.js) and can be compared and brought back from the "Edits made
// on two devices" card on the Backups tab. Publisher-only: authors can't open that tab, and restoring rewrites a ledger.
import { BOOKS, activeBook, states } from '../core/store.js';
import { saveState } from '../core/book-saves.js';
import { recomputeAfters } from '../core/recompute.js';
import { exposeToPage } from '../lib/actions.js';
import { confirmDialog, openM } from '../lib/modal.js';
import { getBookCurrencyCode } from '../lib/money.js';
import {
  SYNC_CONFLICTS_KEY, applyConflictRestore, describeConflictCount, describeRecord, dismissConflict, listConflicts,
  locateConflictTarget, recordConflicts, renderConflictListHtml,
} from '../lib/sync-conflicts.js';
import { showToast } from '../lib/toast.js';
import { renderCurrent } from '../core/navigation.js';
import { isPublisherSession } from '../core/session.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { invalidateAppliedIds } from '../core/applied-orders.js';

/** @param {string} id */
const $ = (id) => document.getElementById(id);

function storage() {
  try { return window.localStorage; } catch { return null; }
}

/** The records two devices changed at once and that still wait for a choice. */
export const openSyncClashes = () => listConflicts(storage());

/** @param {string} bookId @param {any[]} [conflicts] */
export function reportMergeOutcome(bookId, conflicts) {
  const all = Array.isArray(conflicts) ? conflicts : [];
  if (all.length) console.warn('[sync] merge conflicts — this device\'s version was kept:', all);
  let added = [];
  let unsaved = 0;
  try {
    const book = BOOKS[bookId];
    ({ added, unsaved = 0 } = recordConflicts(storage(), {
      bookId,
      bookTitle: (book && book.title) || bookId,
      cur: book ? getBookCurrencyCode(book) : '',
      conflicts: all,
    }));
  } catch (e) {
    // Recording is a safety net; it must never turn a successful save into an error.
    console.warn('[sync] could not record merge conflicts', e);
  }
  refreshSyncConflictUi();
  // Only conflicts a person can act on are counted. Two devices disagreeing
  // about a running balance the app has already recomputed is not news.
  const n = added.length;
  if (unsaved) {
    showToast(
      `⚠ ${n + unsaved} record${n + unsaved === 1 ? ' was' : 's were'} changed on two devices at once — this device's version was kept. This device is out of storage, so ${unsaved === 1 ? 'the other version' : `${unsaved} of the other versions`} couldn't be kept for review.`,
      'warn', 10000
    );
    return;
  }
  if (!n) {
    showToast('↩ Merged in changes from another device', 'ok', 4000);
    return;
  }
  const where = isPublisherSession() ? ' Compare them under Backups → Needs review.' : '';
  showToast(
    `⚠ ${n} record${n === 1 ? ' was' : 's were'} changed on two devices at once — this device's version was kept.${where}`,
    'warn', 9000
  );
}

// ── The card, the badge and the list

/** @param {number} n */
function paintBackupsBadge(n) {
  const nav = document.querySelector('#pub-sidebar .snav[title="Backups"]');
  if (!nav) return;
  /** @type {HTMLElement | null} */
  let badge = nav.querySelector('.sync-review-badge');
  if (!badge) {
    if (!n) return;
    badge = document.createElement('span');
    badge.className = 'sync-review-badge pill red';
    nav.appendChild(badge);
  }
  badge.hidden = n === 0;
  badge.textContent = String(n);
  badge.setAttribute('aria-label', `${n} record${n === 1 ? '' : 's'} changed on two devices need${n === 1 ? 's' : ''} review`);
}

// Paints the Backups card, the sidebar badge and (if open) the review list
// from what is stored. Cheap — a localStorage read and a few text writes.
export function refreshSyncConflictUi() {
  try {
    const n = openSyncClashes().length;
    $('sync-review-card')?.classList.toggle('has-items', n > 0);
    const kicker = $('sync-review-kicker');
    if (kicker) kicker.textContent = n ? 'Needs review' : 'All clear';
    const status = $('sync-review-status');
    if (status) status.textContent = describeConflictCount(n);
    const open = $('sync-review-open');
    if (open) open.hidden = n === 0;
    paintBackupsBadge(n);
    if ($('m-sync-conflicts')?.style.display === 'flex') renderList();
  } catch (e) {
    console.warn('[sync] could not paint the review card', e);
  }
}

function renderList() {
  const body = $('sync-conflicts-body');
  if (!body) return;
  const entries = openSyncClashes();
  body.innerHTML = renderConflictListHtml(entries);
  const count = $('sync-conflicts-count');
  if (count) count.textContent = entries.length ? `${entries.length} to review` : '';
}

export function openSyncConflicts() {
  renderList();
  openM('sync-conflicts');
}

// The live region is permanent markup in the dialog, so it survives the list
// being rebuilt and still gets announced.
/** @param {string} msg */
function announce(msg) {
  const live = $('sync-conflicts-live');
  if (live) live.textContent = msg;
}

// After a card goes away, put keyboard focus on the next one's first button
// (or the dialog's Close button) instead of dropping it on <body>.
/** @param {number} index */
function moveOn(index) {
  refreshSyncConflictUi();
  const items = document.querySelectorAll('#sync-conflicts-body .sc-item');
  const next = items[Math.min(index, items.length - 1)];
  const target = (next && next.querySelector('button')) || $('sync-conflicts-close');
  if (target) { try { target.focus(); } catch { /* focus is best-effort */ } }
}

/** @param {string} id */
const placeOf = (id) => Math.max(0, openSyncClashes().findIndex(e => e.id === id));

// ── The two choices

/** @param {string} id */
export function keepSyncConflict(id) {
  const entries = openSyncClashes();
  const index = entries.findIndex(e => e.id === id);
  if (index === -1) { moveOn(0); return; }
  dismissConflict(storage(), id);
  announce(`Kept this device's version: ${describeRecord(entries[index])}.`);
  moveOn(index);
}

/**
 * Use the other device's version of a record.
 * @param {string} id
 * @param {{ asked?: boolean }} [opts] `asked` is the helper's card, which said what is replaced
 */
export async function restoreSyncConflict(id, { asked = false } = {}) {
  if (!isPublisherSession()) { showToast('Only the publisher can change these records.', 'err'); return; }
  const entry = openSyncClashes().find(e => e.id === id);
  if (!entry) { moveOn(0); return; }
  const summary = describeRecord(entry);
  const book = BOOKS[entry.bookId];
  if (!book) {
    showToast(`“${entry.bookTitle || 'That book'}” is no longer in your catalogue, so this can't be put back. Choose “Keep this device's version” to clear it.`, 'warn', 7000);
    return;
  }
  const loaded = () => { const s = states[entry.bookId]; return s && !s._loadFailed ? s : null; };
  if (!loaded()) {
    showToast(`${book.title} hasn't loaded on this device yet. Open it — or reload once you're back online — then try again.`, 'warn', 7000);
    return;
  }

  let target = locateConflictTarget(loaded(), entry);
  if (target.status === 'restored') {
    dismissConflict(storage(), id);
    announce(`Already using the other device's version: ${summary}.`);
    moveOn(placeOf(id));
    return;
  }
  if (target.status === 'changed' || target.status === 'missing') {
    const ok = asked || await confirmDialog(
      target.status === 'missing'
        ? `“${summary}” has been deleted on this device since the two versions clashed. Using the other device's version will add it back to ${book.title}.`
        : `“${summary}” has been edited again on this device since the two versions clashed. Using the other device's version will replace those newer edits as well.`,
      { title: 'This record has changed since', okLabel: "Use the other device's version", cancelLabel: 'Leave it as it is', danger: true }
    );
    if (!ok) return;
    // The dialog was open for a while; look again rather than trust the old answer.
    if (!loaded()) { showToast(`${book.title} is reloading — try again in a moment.`, 'warn', 5000); return; }
    target = locateConflictTarget(loaded(), entry);
  }

  const index = placeOf(id);
  const s = loaded();
  applyConflictRestore(s, entry, target);
  // loadBook copies this one setting onto the book object; keep them agreeing.
  if (target.loc.kind === 'value' && target.loc.field === 'artistPaymentLink') book.artistPaymentLink = s.artistPaymentLink;
  // Same recompute the merge path runs, so stock, revenue, store counts and
  // every running balance reflect the restored record before it is saved.
  recomputeAfters(s, book);
  invalidateAppliedIds();
  dismissConflict(storage(), id);
  if (activeBook === entry.bookId || activeBook === 'all') renderCurrent();
  saveState(entry.bookId).catch(e => console.error('[sync] save after restore failed', e));

  announce(`Now using the other device's version: ${summary}.`);
  const list = target.loc.kind === 'row' ? target.loc.list : '';
  // Expenses reach the sheet by themselves on the next save; sales and
  // consignment rows are only rewritten by Sync all data.
  const sheetNote = sheetsUrl && ['hist', 'ledger'].includes(list)
    ? ' Your Google Sheet isn’t updated automatically — use “Sync all data” on the Sheets tab.'
    : '';
  showToast(`✓ Restored the other device's version.${sheetNote}`, 'ok', sheetNote ? 7000 : 3500);
  moveOn(index);
}

/** Once, as the app starts. */
export function startSyncReview() {
  // Another tab on this device recorded or cleared one — keep this tab's badge honest.
  window.addEventListener('storage', (e) => { if (e.key === SYNC_CONFLICTS_KEY) refreshSyncConflictUi(); });
  exposeToPage({ openSyncConflicts, keepSyncConflict, restoreSyncConflict, refreshSyncConflictUi });
  // First paint, so a conflict recorded in an earlier session is flagged on load.
  refreshSyncConflictUi();
}
