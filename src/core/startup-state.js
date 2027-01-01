// How far this start has got: whether the figures on screen are still this device's own copy, and how long it took.
import { catalogueCopyShown } from './catalogue.js';
import { DEVICE_COPY_KEY } from '../lib/device-copy.js';
import { $ } from '../lib/dom.js';
import { STARTUP_HISTORY_KEY, describeStartup, recordStartup } from '../lib/startup-timing.js';
import { getLocalStorage } from '../lib/sync-queue-store.js';

// When this device last held the latest copy of everything: a full load, or
// a live update since. The startup preview says how old its copy is from this
// (lib/device-copy.js). Written at most once a minute.
let _deviceCopyNotedAt = 0;

export function noteDeviceCopyFresh() {
  const now = Date.now();
  if (now - _deviceCopyNotedAt < 60 * 1000) return;
  _deviceCopyNotedAt = now;
  try { getLocalStorage()?.setItem(DEVICE_COPY_KEY, String(now)); } catch (_) { /* storage unavailable */ }
}

// True while the startup preview's copy is still what's on screen.
export function startupPreviewActive() {
  return catalogueCopyShown() && !_startupNoted;
}

// How long this start took to reach real figures, kept per device (see
// lib/startup-timing.js) and shown in the account menu. Once per page load:
// a later Refresh sync is not a start.
let _startupNoted = false;

export function noteStartupFinished() {
  if (_startupNoted) return;
  _startupNoted = true;
  let history = [];
  try {
    const ms = typeof performance !== 'undefined' && performance.now ? performance.now() : NaN;
    const ls = getLocalStorage();
    try { history = JSON.parse(ls?.getItem(STARTUP_HISTORY_KEY) || '[]'); } catch (_) { history = []; }
    history = recordStartup(history, ms, Date.now());
    ls?.setItem(STARTUP_HISTORY_KEY, JSON.stringify(history));
  } catch (_) { /* storage unavailable: show this start only */ }
  const line = $('acct-startup');
  if (line) {
    const text = describeStartup(history);
    line.textContent = text;
    line.hidden = !text;
  }
}
