// What the app says about saving: the dot and word in the header and the side menu, the "not uploaded yet" chip, and the
// pill on the register and the phone home. What is true comes from core/waiting-changes.js and core/book-saves.js; the
// wording lives in lib/sync-status.js.
import { _syncRetrying, forgetBackoff, lastCloudSyncAt, retrySyncNow, sendWaitingChanges, startSaving } from '../core/book-saves.js';
import { connectSavingScreen } from '../core/saving-screen.js';
import { _syncQueueHeldInMemory, startWaitingChanges, syncQueue } from '../core/waiting-changes.js';
import { exposeToPage } from '../lib/actions.js';
import { draw } from '../lib/draw.js';
import { fairSyncPill } from '../lib/fair-mode.js';
import { describeSyncStatus } from '../lib/sync-status.js';
import { showToast } from '../lib/toast.js';

/** @param {string} id */
const $ = (id) => document.getElementById(id);
const online = () => typeof navigator === 'undefined' || navigator.onLine !== false;

/** Draws whatever else follows the queue (Today's "waiting to upload" line). */
let drawFollowers = () => {};

/** @param {'ok' | 'syncing' | 'error'} status @param {string} msg */
export function setSyncState(status, msg) {
  // saveState() reports the offline/queued case as status 'ok' with a "queued
  // (offline)" message; collapsing that to "Live" would falsely read as fully
  // synced — dangerous in the publisher shell where #side-sync-text is the only
  // visible status. Detect it and surface "Offline" + an amber (syncing) dot.
  const offline = status === 'ok' && (/queued|offline/i.test(msg || '') || !online());
  // Derive the short word + dot class ONCE so header and sidebar can't drift.
  const word = status === 'syncing' ? 'Saving…' : status === 'error' ? 'Sync error' : offline ? 'Offline' : 'Live';
  const dotCls = 'sync-dot' + (status === 'syncing' || offline ? ' syncing' : status === 'error' ? ' error' : '');

  const dot = $('sync-dot'), label = $('sync-label'), time = $('sync-time');
  if (dot) dot.className = dotCls;
  if (label) draw(label, msg);
  if (time) time.textContent = new Date().toLocaleTimeString();
  // Mirror the live state into the publisher app-shell sidebar footer account
  // (desktop shell only; ids are guarded so authors/mobile are unaffected).
  const sideDot = $('side-sync-dot'), sideText = $('side-sync-text');
  if (sideDot) sideDot.className = dotCls;
  if (sideText) sideText.textContent = word;
  // The phone side menu carries the same word.
  const drawerSync = $('more-sheet-sync');
  if (drawerSync) drawerSync.textContent = word;
  // The chip reads the same three facts this function is reacting to, so keep
  // the two in lockstep rather than letting a caller update one and not the
  // other. It is a no-op whenever there is nothing outstanding to say.
  renderSyncChip();
}

/** The register's words for it, which its end-of-day summary repeats. */
export const registerSyncView = () => fairSyncPill({
  online: online(), pending: syncQueue.length, retrying: _syncRetrying, atRisk: _syncQueueHeldInMemory,
});

// The register's pill and the phone home's strip say the same thing.
export function renderFairSyncPill() {
  const view = registerSyncView();
  for (const id of ['fm-sync', 'today-sync']) {
    const pill = $(id);
    if (!pill) continue;
    pill.textContent = view.text;
    pill.dataset.tone = view.tone;
    pill.setAttribute('aria-label', view.srText);
  }
}

/** @type {ReturnType<typeof setInterval> | undefined} */
let chipTimer;

/**
 * Paint the persistent offline / not-yet-uploaded chip. Idempotent and cheap —
 * safe to call from every sync transition. The wording and the decision to show
 * anything at all live in the pure describeSyncStatus(); this only writes DOM.
 */
export function renderSyncChip() {
  const host = $('sync-chip');
  if (!host) return;
  const view = describeSyncStatus({
    online: online(),
    pending: syncQueue.length,
    retrying: _syncRetrying,
    lastSyncedAt: lastCloudSyncAt,
    heldInMemory: _syncQueueHeldInMemory,
  });

  renderFairSyncPill();
  drawFollowers();
  host.hidden = !view.visible;
  for (const tone of ['offline', 'pending', 'failed']) host.classList.toggle(`is-${tone}`, view.tone === tone);

  const words = { ico: view.icon, title: view.title, detail: view.detail, meta: view.meta };
  for (const [part, text] of Object.entries(words)) {
    const el = $(`sync-chip-${part}`);
    if (el) el.textContent = text ?? '';
  }
  host.setAttribute('aria-label', view.srText ?? '');

  const action = $('sync-chip-action');
  if (action) {
    action.hidden = !view.action;
    if (view.action) {
      action.textContent = view.action.label;
      action.title = view.action.title;
    }
  }

  // "Last upload 14 min ago" goes stale on its own, so keep a slow tick running
  // only while the chip is actually on screen.
  clearInterval(chipTimer);
  chipTimer = view.visible && view.meta ? setInterval(renderSyncChip, 60_000) : undefined;
}

/** The little "Saved" beside the page's title. */
function flashSaved() {
  const mark = $('save-ind');
  if (!mark) return;
  mark.classList.add('show');
  setTimeout(() => mark.classList.remove('show'), 2000);
}

/**
 * Once, as the app starts.
 * @param {Pick<import('../core/saving-screen.js').SavingScreen, 'redraw' | 'merged' | 'problem'> & { follow: () => void }} parts
 *   what the rest of the app does when a save changes something; `follow` draws whatever else shows the queue
 */
export function startSyncStatus({ follow, ...parts }) {
  drawFollowers = follow;
  connectSavingScreen({ status: setSyncState, chip: renderSyncChip, say: showToast, saved: flashSaved, ...parts });
  startSaving();
  startWaitingChanges();

  // Connection changes are reflected the INSTANT they happen, not at the next
  // save attempt. Before this, walking out of Wi-Fi range at a market changed
  // nothing on screen — the status still read "Live" until something was sold.
  window.addEventListener('online', () => {
    // A restored connection means the backoff clock is stale: drain now.
    forgetBackoff();
    if (!syncQueue.length) setSyncState('ok', '<b>Firestore</b> · connected · live sync on');
    renderSyncChip();
    sendWaitingChanges();
  });
  window.addEventListener('offline', () => {
    // setSyncState detects "offline" in the message and shows the amber dot; the
    // chip carries the part that explains what happens to the work in the queue.
    setSyncState('ok', '<b>Firestore</b> · offline · changes save on this device');
    renderSyncChip();
  });

  exposeToPage({ retrySyncNow });
  // Paint the chip on boot. This is the case a reload used to lose entirely:
  // open the app already offline, or with writes still queued from last session,
  // and nothing on screen said so until the next save was attempted.
  renderSyncChip();
}
