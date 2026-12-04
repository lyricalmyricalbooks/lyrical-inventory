// Asking, twice a day, whether a linked bank needs the publisher.
//
// "Get new charges" is pressed by hand, so a bank that wants its login again
// was only found out the next time someone pressed it, by a failure. This asks
// the Sheet script for the banks' status in the background (lib/bank-health.js
// decides what is worth saying) and raises one card, "<bank> needs you to log
// in again", with a button straight to the bank check.

import { plaidCall } from './bank-link-client.js';
import { BANK_CHECK_INTERVAL_MS, bankHealthAlert, banksNeedingYou } from './bank-health.js';
import { dismissAppAlert, pushAppAlert } from './app-alert.js';
import { integrationBackoffMs, noteIntegrationFailure, noteIntegrationSuccess } from './integration-watch.js';
import { browserWatchState, dueForCheck, effectiveInterval, startWatch } from './watch-schedule.js';

const STAMP_KEY = 'lm-bank-health-checked';
let deps = null;
let busy = false;
let started = false;

const readStamp = () => { try { return Number(localStorage.getItem(STAMP_KEY)) || 0; } catch (_) { return 0; } };
const writeStamp = (at) => { try { localStorage.setItem(STAMP_KEY, String(at)); } catch (_) { /* private mode */ } };

/**
 * One check. Returns the banks that need the publisher, or null when it didn't
 * run (not due, offline, no Sheet script, or not the publisher).
 */
export async function checkBankHealth({ force = false, now = Date.now() } = {}) {
  if (!deps) return null;
  const endpoint = deps.service?.();
  const configured = !!endpoint && !!deps.publisher?.();
  const { online, visible } = browserWatchState();
  const due = force
    ? configured && online && !busy
    : dueForCheck({
      lastCheckedAt: readStamp(), now,
      intervalMs: effectiveInterval(BANK_CHECK_INTERVAL_MS, integrationBackoffMs('bank', BANK_CHECK_INTERVAL_MS)),
      online, configured, visible, busy,
    });
  if (!due) return null;
  busy = true;
  try {
    writeStamp(now);
    const status = await plaidCall({ endpoint, idToken: await deps.user?.()?.getIdToken?.(), op: 'status' });
    noteIntegrationSuccess('bank');
    const needs = status && status.configured ? banksNeedingYou(status.items, now) : [];
    const card = bankHealthAlert(needs);
    if (card) pushAppAlert(card);
    else dismissAppAlert('bank-health');
    return needs;
  } catch (error) {
    noteIntegrationFailure('bank', error, { online, configured });
    return null;
  } finally {
    busy = false;
  }
}

/** Starts the background check once. `dependencies`: { service, publisher, user }. */
export function startBankWatch(dependencies) {
  deps = dependencies;
  if (started || typeof window === 'undefined') return;
  started = true;
  startWatch(() => { checkBankHealth(); }, { intervalMs: 30 * 60 * 1000 });
}

/** For tests: forget the started state. */
export function _resetBankWatch() { deps = null; busy = false; started = false; }
