// Saying when something went wrong: live updates that stopped, and the faults a device reports (Settings > Problems).
import { auth, collection, doc, fs, getDocs, limit, query, setDoc, where, writeBatch } from './sdk.js';
import { appIsMoved } from './which-storage.js';
import { showToast } from '../../lib/toast.js';

// Surface live-sync listener failures to the user instead of dying silently in
// the console. A failed watcher means edits from other devices stop arriving
// while the UI keeps looking healthy — the user should know. Rate-limited so
// the eight per-part listeners failing at once produce one toast, not eight.
let _lastWatchErrToast = 0;

export function reportWatchError(scope, err) {
  console.error(`${scope} failed`, err);
  const now = Date.now();
  if (now - _lastWatchErrToast < 30000) return;
  _lastWatchErrToast = now;
  const denied = err && (err.code === 'permission-denied' || err.code === 'PERMISSION_DENIED');
  showToast(denied
    ? '⚠ Live sync stopped: no permission for this book — changes from other devices won\'t appear'
    : '⚠ Live sync interrupted — changes from other devices may not appear until you reload', 'err', 6000);
}

// Append-only sink for the window.onerror / unhandledrejection handlers in
// lib/client-errors.js. Any signed-in user can create a row (an author's broken screen is
// exactly as worth knowing about as the publisher's) but only the publisher can
// read or clear them — see the clientErrors rule in firestore.rules.
//
// Never throws and never toasts: this runs on the failure path, so a reporting
// problem must stay invisible rather than becoming a second visible fault.
// Fire-and-forget on purpose; the caller does not await a diagnostic write.
export const logClientError = async (entry) => {
  try {
    if (!entry || !appIsMoved()) return;
    await setDoc(doc(collection(fs, 'clientErrors')), {
      ...entry,
      email: (auth.currentUser && auth.currentUser.email) || '',
      ts: entry.ts || Date.now(),
    });
  } catch (e) {
    // Swallowed deliberately — see above. console only, no re-report.
    console.warn('[FB] client error report failed', e);
  }
};

// The publisher's read of the reports since `sinceMs` (Settings › Problems
// this week). At most 500, newest kept: enough to see what keeps happening.
export const readClientErrors = async (sinceMs) => {
  if (!appIsMoved()) return [];
  const snap = await getDocs(query(collection(fs, 'clientErrors'), where('ts', '>=', Number(sinceMs) || 0), limit(500)));
  const rows = [];
  snap.forEach(d => rows.push(d.data()));
  return rows;
};

// Reports older than `beforeMs` are deleted, up to 400 a run (one batch), so
// the collection never grows without end. Run at most daily by the caller.
export const pruneClientErrors = async (beforeMs) => {
  if (!appIsMoved()) return 0;
  const snap = await getDocs(query(collection(fs, 'clientErrors'), where('ts', '<', Number(beforeMs) || 0), limit(400)));
  if (snap.empty) return 0;
  const batch = writeBatch(fs);
  snap.forEach(d => batch.delete(d.ref));
  await batch.commit();
  return snap.size;
};
