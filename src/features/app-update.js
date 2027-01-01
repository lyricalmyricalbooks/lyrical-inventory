// New versions of the app: offering one, switching to it, and "What's new".
//
// Two separate signals. The prompt appears when a new version is waiting to
// take over. The badge appears after it has, until the publisher looks.
import { registerSW } from 'virtual:pwa-register';
import { isAuthor, isPublisherSession } from '../core/session.js';
import { exposeToPage } from '../lib/actions.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { openM } from '../lib/modal.js';
import { storageRead, storageSet } from '../data/device.js';
import { showToast } from '../lib/toast.js';
import { startUpdateChecks } from '../lib/update-check.js';
import { dayHeading, kindLabel, parseBuildDate, plainChanges, relativeWhen } from '../lib/whats-new.js';

// ── The waiting version ──

/** Switches to the waiting version, once there is one. */
let useNewVersion = null;
// When "Later" was last pressed on the prompt, and how long until the same
// waiting version is offered again.
let dismissedAt = 0;
const OFFER_AGAIN_MS = 6 * 60 * 60 * 1000;
// How long the "Updating…" screen may wait for the new version to take over
// before the page reloads anyway. If that news never comes (another tab already
// switched, the browser paused it) the screen used to stay up forever.
const RELOAD_FAILSAFE_MS = 3000;

const updatePrompt = () => $('pwa-update-prompt');

function revealUpdatingScreen() {
  const screen = $('updating-screen');
  if (!screen) return;
  screen.setAttribute('aria-hidden', 'false');
  screen.classList.add('is-visible');
}

function hideUpdatePrompt() {
  updatePrompt()?.classList.remove('is-visible');
}

// The whole prompt is a button, apart from the buttons inside it.
function bindUpdatePrompt(prompt) {
  if (prompt.dataset.bound === 'true') return;
  prompt.dataset.bound = 'true';
  prompt.addEventListener('click', (event) => {
    if (!event.target.closest('button')) triggerPwaUpdate();
  });
  prompt.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    if (event.target.closest('button')) return;
    event.preventDefault();
    triggerPwaUpdate();
  });
}

export function applyPwaUpdate(updateSW, { reload = () => window.location.reload(), failsafeMs = RELOAD_FAILSAFE_MS } = {}) {
  hideUpdatePrompt();
  revealUpdatingScreen();
  let done = false;
  const reloadOnce = () => {
    if (done) return;
    done = true;
    reload();
  };
  // Reload the moment the new version takes control, not after a fixed delay.
  navigator.serviceWorker?.addEventListener?.('controllerchange', reloadOnce, { once: true });
  setTimeout(reloadOnce, failsafeMs);
  try {
    Promise.resolve(updateSW(true)).catch(reloadOnce);
  } catch (_) {
    reloadOnce();
  }
}

function triggerPwaUpdate() {
  useNewVersion?.();
}

function dismissPwaUpdate(event) {
  event?.stopPropagation();
  dismissedAt = Date.now();
  hideUpdatePrompt();
}

function watchForNewVersions() {
  const updateSW = registerSW({
    onNeedRefresh() {
      useNewVersion = () => applyPwaUpdate(updateSW);
      const prompt = updatePrompt();
      if (!prompt) return;
      bindUpdatePrompt(prompt);
      prompt.classList.add('is-visible');
    },
    onOfflineReady() {
      showToast('✓ App is ready to work offline', 'ok');
    },
    // An app left open for days still hears about new versions: look hourly and
    // when it comes back to the screen (lib/update-check.js). Never reloads.
    onRegisteredSW(_url, registration) {
      startUpdateChecks(registration, {
        // A version set aside with "Later" is offered again after a while, so a
        // device doesn't stay on the old one for good.
        onStillWaiting(now) {
          const prompt = updatePrompt();
          if (!prompt || !useNewVersion || prompt.classList.contains('is-visible')) return;
          if (now - dismissedAt < OFFER_AGAIN_MS) return;
          prompt.classList.add('is-visible');
        },
      });
    },
  });
}

// ── What changed since the publisher last looked ──

const SEEN_KEY = 'lm-last-seen-version';
const thisVersion = () => (typeof __GIT_COMMIT_DATE__ !== 'undefined' ? __GIT_COMMIT_DATE__ : 'Unknown');
const publisherIsLooking = () => isPublisherSession() && !isAuthor();

/** The badge beside the version stamp: on while there is news, for the publisher only. */
export function refreshUpdateBadge() {
  const lastSeen = storageRead(SEEN_KEY);
  const unseen = Boolean(lastSeen && lastSeen !== thisVersion() && publisherIsLooking());
  const badge = $('pub-update-badge');
  if (badge) {
    badge.hidden = !unseen;
    badge.classList.toggle('is-visible', unseen);
  }
  $('pub-updated')?.classList.toggle('has-unseen-update', unseen);
}

/** After sign-in: say once that the app is newer than it was last time. */
export function checkAppUpdate() {
  if (!publisherIsLooking()) return;
  const lastSeen = storageRead(SEEN_KEY);
  if (!lastSeen) {
    // First time on this device: nothing to compare with.
    storageSet(SEEN_KEY, thisVersion());
    return;
  }
  if (lastSeen === thisVersion()) return;
  refreshUpdateBadge();
  showToast('✨ The app has been updated. Click "What\'s new" at the bottom of the side menu to see what changed.', 'ok', 6000);
}

function markVersionSeen() {
  storageSet(SEEN_KEY, thisVersion());
  const badge = $('pub-update-badge');
  if (badge) {
    badge.classList.remove('is-visible');
    window.setTimeout(() => { badge.hidden = true; }, 260);
  }
  $('pub-updated')?.classList.remove('has-unseen-update');
}

export function dismissAppUpdate(event) {
  event?.stopPropagation();
  markVersionSeen();
  showToast('✓ Update notification dismissed');
}

// "Updated 3 hours ago" rather than a raw build timestamp: the owner wants to
// know whether the app is fresh, not the second it was built. The exact time
// stays in the tooltip.
export function renderUpdatedStamps() {
  const isPub = publisherIsLooking();
  const built = parseBuildDate(typeof __GIT_COMMIT_DATE__ === 'string' ? __GIT_COMMIT_DATE__ : '');
  const when = built ? relativeWhen(built) : '';
  const exact = built ? built.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '';

  const upd = $('tab-updated');
  if (upd) {
    // Only the publisher sees the stamp (it opens What's new); authors don't
    // need to know when the app was last updated.
    upd.textContent = when && isPub ? `Updated ${when}` : '';
    upd.hidden = !isPub;
    upd.classList.toggle('is-clickable', isPub);
    upd.title = isPub ? `Last updated ${exact} — click to see what changed` : (exact ? `Last updated ${exact}` : '');
    upd.onclick = isPub ? (e) => showWhatsNew(e) : null;
  }

  // The publisher's side menu carries the card, since it hides the tab bar.
  const whenEl = $('pub-updated-when');
  if (whenEl) whenEl.textContent = when ? `Updated ${when}` : 'Up to date';
  const pubUpd = $('pub-updated');
  if (pubUpd) pubUpd.title = exact ? `Last updated ${exact}` : '';
}

// ── The What's new window ──

const RECENT_CHANGES = 'https://api.github.com/repos/lyricalmyricalbooks/lyrical-inventory/commits?per_page=20';
const ONE_CHANGE = 'https://github.com/lyricalmyricalbooks/lyrical-inventory/commit/';
const KIND_PILL = { new: 'green', fixed: 'blue', faster: 'gold' };

async function fetchRecentChanges() {
  try {
    const res = await fetch(RECENT_CHANGES);
    if (!res.ok) throw new Error('GitHub API request failed');
    const commits = await res.json();
    return commits.map(c => ({
      message: c.commit.message,
      date: c.commit.author.date,
      sha: c.sha.substring(0, 7),
      fullSha: c.sha,
    }));
  } catch (e) {
    console.error('Failed to fetch changes from GitHub', e);
    return null;
  }
}

function changeHtml(c) {
  const link = c.fullSha
    ? `<a class="wn-tech" href="${ONE_CHANGE}${encodeURIComponent(c.fullSha)}" target="_blank" rel="noopener">Technical details ↗</a>`
    : '';
  return `
        <article class="commit-item wn-item">
          <span class="pill ${KIND_PILL[c.kind] || 'gray'} wn-kind">${escapeHtml(kindLabel(c.kind))}</span>
          <h4 class="wn-title">${escapeHtml(c.title)}</h4>
          ${c.detail ? `<p class="wn-detail">${escapeHtml(c.detail)}</p>` : ''}
          ${c.tryIt ? `<p class="wn-try"><strong>How to use it:</strong> ${escapeHtml(c.tryIt)}</p>` : ''}
          ${link}
        </article>`;
}

/** The changes, newest first, under a heading for each day. */
function changesHtml(changes) {
  let lastHeading = '';
  return changes.map(c => {
    const heading = dayHeading(new Date(c.date));
    const head = heading !== lastHeading ? `<h3 class="wn-day">${escapeHtml(heading)}</h3>` : '';
    lastHeading = heading;
    return head + changeHtml(c);
  }).join('');
}

export async function showWhatsNew(event) {
  if (!publisherIsLooking()) {
    showToast(`⚠️ Role verification failed (Publisher: ${!!window.IS_PUBLISHER}, Author: ${isAuthor()})`, 'warn');
    return;
  }
  event?.stopPropagation();
  try {
    openM('whats-new');
  } catch (err) {
    showToast(`❌ Failed to open Whats New: ${err.message}`, 'err');
    console.error('Failed to open Whats New modal:', err);
  }

  const container = $('whats-new-list');
  if (!container) return;
  draw(container, '<div class="wn-state">Loading the latest changes…</div>');
  markVersionSeen();

  try {
    const commits = await fetchRecentChanges();
    const changes = commits ? plainChanges(commits) : null;
    draw(container, changes?.length ? changesHtml(changes) : `
        <div class="wn-state">
          <strong>Couldn't load the list of changes.</strong>
          You may be offline. Your app is still up to date — try again when you're connected.
        </div>`);
  } catch (err) {
    showToast(`❌ Error displaying changes: ${err.message}`, 'err');
    console.error('Error in showWhatsNew mapping:', err);
  }
}

export function startAppUpdates() {
  watchForNewVersions();
  exposeToPage({ triggerPwaUpdate, dismissPwaUpdate, dismissAppUpdate, showWhatsNew });
  setInterval(renderUpdatedStamps, 5 * 60 * 1000);
}
