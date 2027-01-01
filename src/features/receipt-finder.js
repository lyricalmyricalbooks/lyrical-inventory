// Receipts found in Gmail: opening the page, and the services other screens ask it for. Each part of the page is in a receipt-finder-*.js file.
import { cloud } from '../data/cloud.js';
import { announce, refreshCloudGmailStatus, report, restoreToken } from './receipt-finder-connection.js';
import { resumeReceiptImports } from './receipt-finder-file.js';
import { onChange, onClick, onToggle } from './receipt-finder-press.js';
import { scan } from './receipt-finder-scan.js';
import { toggleConnection } from './receipt-finder-setup.js';
import { active, emptyState, finder, resetRemovals, store } from './receipt-finder-state.js';
import { finderPage, markPeriod, render } from './receipt-finder-view.js';

export { addFoundReceipt, dropFoundReceipt, foundReceiptEmail, foundReceiptsFor, resumeReceiptImports } from './receipt-finder-file.js';

export async function startReceiptFinder(dependencies) {
  finder.deps = dependencies;
  const nextUid = finder.deps.user()?.uid || '';
  // An empty user here means "not resolved yet", not "signed out" — this runs
  // on every modal open and on every book reload, and treating a momentary gap
  // as a sign-out aborted whatever scan was running and wiped the mailbox view.
  // Real sign-out arrives on the auth callback below, which still clears both.
  if (!nextUid && finder.uid) return;
  if (nextUid !== finder.uid) {
    finder.controller?.abort(); finder.accessToken = ''; finder.tokenExpiresAt = 0; finder.cloudGmailEmail = ''; finder.state = emptyState(); finder.uid = nextUid; resetRemovals();
    finder.serviceReadyFor = ''; finder.host?.replaceChildren(); finder.host = null;
    if (active()) {
      finder.restore = store.load(finder.uid).then(async saved => {
        if (active() && finder.deps.user()?.uid === nextUid && saved) finder.state = { ...emptyState(), ...saved };
        await restoreToken();
      });
    }
  }
  if (!finder.initialized) {
    finder.initialized = true;
    window.addEventListener('online', () => { resumeReceiptImports(); });
    window.addEventListener('offline', () => announce('Offline. Saved receipts can be reviewed and queued for import.'));
    // Reset immediately on auth changes; a former publisher must not keep a
    // token or mailbox view while an author is signed in on the same browser.
    cloud.watchSignIn?.(user => {
      if (user?.uid !== finder.uid) {
        const owner = finder.uid;
        finder.controller?.abort(); finder.accessToken = ''; finder.tokenExpiresAt = 0; finder.cloudGmailEmail = ''; finder.uid = ''; finder.state = emptyState(); resetRemovals();
        finder.serviceReadyFor = ''; finder.host?.replaceChildren(); finder.host = null;
        // Signing out must also drop the saved Gmail token from this device,
        // not just from memory.
        if (owner) store.clearToken?.(owner).catch(() => {});
      }
    });
  }
  await finder.restore;
  // Restoring the outbox is cheap; uploading a backlog must not delay opening.
  resumeReceiptImports();
}

export async function mountReceiptFinder(element, dependencies) {
  await startReceiptFinder(dependencies);
  if (!active()) throw new Error('Publisher access required');
  await refreshCloudGmailStatus();
  if (finder.host === element && element.querySelector('[data-finder-list]')) { render(); return; }
  finder.host = element;
  finder.host.removeEventListener('click', onClick);
  finder.host.removeEventListener('change', onChange);
  finder.host.removeEventListener('toggle', onToggle, true);
  finder.host.innerHTML = finderPage();
  finder.host.addEventListener('click', onClick);
  finder.host.addEventListener('change', onChange);
  finder.host.addEventListener('toggle', onToggle, true);
  const accountPill = document.getElementById('email-account-pill');
  if (accountPill && accountPill.dataset.rfConnectWired !== '1') {
    accountPill.dataset.rfConnectWired = '1';
    accountPill.addEventListener('click', () => {
      if (!finder.busy && active()) toggleConnection().catch(report);
    });
  }
  finder.host.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const row = event.target.closest?.('details[data-draft][open]');
    if (row?.querySelector(':scope > .finder-review:popover-open')) { row.open = false; row.querySelector('summary')?.focus(); }
  });
  finder.host.querySelector('[data-result-search]').addEventListener('input', event => {
    finder.resultQuery = event.target.value.toLowerCase(); render();
  });
  // Enter in any search field runs the search, as it would anywhere else.
  finder.host.querySelectorAll('#finder-query, #finder-sender').forEach(input => input.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); scan(false).catch(report); }
  }));
  // Typing an exact date means the quick period no longer describes the search.
  finder.host.querySelectorAll('#finder-from, #finder-to').forEach(input => input.addEventListener('input', () => markPeriod('custom')));
  render();
}

export function stopReceiptFinder() { finder.controller?.abort(); }
