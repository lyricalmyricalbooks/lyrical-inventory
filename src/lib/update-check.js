// Asking for a new version of the app while it stays open.
//
// The browser looks for a new service worker when a page is loaded, and on
// its own only about once a day. A phone or laptop that keeps the app open for
// days (the register at a fair, the shop computer) could therefore run an old
// copy for a long time, missing fixes, and talk to the cloud with code that is
// older than the security rules it meets.
//
// This asks the browser to look again every hour while the app is open, and
// whenever the app comes back to the screen or the connection returns, with
// at most one look per quarter hour. It never reloads anything: a new version
// still shows the "New version" prompt, which the publisher presses when they
// are between sales.

export const UPDATE_CHECK_EVERY_MS = 60 * 60 * 1000;
export const UPDATE_CHECK_GAP_MS = 15 * 60 * 1000;

/** Whether to ask now. Pure. */
export function updateCheckDue({ lastAt = 0, now = Date.now(), online = true, visible = true, gapMs = UPDATE_CHECK_GAP_MS } = {}) {
  if (!online || !visible) return false;
  return !(now - (Number(lastAt) || 0) < gapMs);
}

/**
 * Start asking. `registration` is the service worker registration
 * (registerSW's onRegisteredSW gives it). Returns a stop function.
 */
export function startUpdateChecks(registration, {
  win = typeof window === 'undefined' ? null : window,
  doc = typeof document === 'undefined' ? null : document,
  nav = typeof navigator === 'undefined' ? null : navigator,
  clock = () => Date.now(),
  everyMs = UPDATE_CHECK_EVERY_MS,
  gapMs = UPDATE_CHECK_GAP_MS,
  onStillWaiting = null,
} = {}) {
  if (!registration || typeof registration.update !== 'function' || !win) return () => {};
  // The load that registered the worker has just looked.
  let lastAt = clock();
  const check = () => {
    const now = clock();
    const due = updateCheckDue({
      lastAt, now, gapMs,
      online: !nav || nav.onLine !== false,
      visible: !doc || doc.visibilityState !== 'hidden',
    });
    if (!due) return false;
    lastAt = now;
    // A version already downloaded and set aside earlier: let the caller
    // offer it again rather than leave the device on the old one for good.
    if (registration.waiting && typeof onStillWaiting === 'function') onStillWaiting(now);
    // A failed look (offline after all, server busy) is simply tried again later.
    Promise.resolve().then(() => registration.update()).catch(() => {});
    return true;
  };
  const onVisible = () => { if (!doc || doc.visibilityState !== 'hidden') check(); };
  const timer = win.setInterval(check, everyMs);
  doc?.addEventListener?.('visibilitychange', onVisible);
  win.addEventListener?.('online', check);
  win.addEventListener?.('focus', check);
  return () => {
    win.clearInterval(timer);
    doc?.removeEventListener?.('visibilitychange', onVisible);
    win.removeEventListener?.('online', check);
    win.removeEventListener?.('focus', check);
  };
}
