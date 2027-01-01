// What went wrong on a device, kept where the publisher can read it later.
//
// Imported before the rest of the app, so a fault during start-up is caught
// too. An exception inside an async handler becomes a rejected promise and
// disappears: that is how a "Relink" button calling a dialog that did not
// exist stayed broken, rendering fine and doing nothing.
//
// Silent on purpose. Showing every scripting error would be worse than the
// fault; these go to a publisher-only collection to be read after the fact.
import { cloud } from '../data/cloud.js';

const MAX_PER_SESSION = 25;
const seen = new Set();
let count = 0;
let pending = [];   // held until the database is ready (start-up errors)
let sending = false;

/** What the app knows about itself. Handed over at start-up, so this file needs nothing from it. */
let describe = { role: () => undefined, book: () => '', changes: () => '' };

/** @param {{ role: () => string | undefined, book: () => string | null, changes?: () => string }} app `changes` is what was last done to a book, in words */
export function describeAppInErrors(app) {
  describe = { changes: () => '', ...app };
}

const signature = (entry) => [entry.kind, entry.message, entry.source, entry.line].join('|');

export function sendClientErrors() {
  if (sending || !pending.length) return;
  if (typeof cloud.logClientError !== 'function') return;
  sending = true;
  const batch = pending;
  pending = [];
  Promise.allSettled(batch.map(e => cloud.logClientError(e)))
    .catch(() => { })
    .finally(() => {
      sending = false;
      // Anything that arrived mid-flight goes out on the next tick.
      if (pending.length) setTimeout(sendClientErrors, 0);
    });
}

// Each field is gathered behind its own guard: during start-up any of them can
// throw, and a start-up error is precisely the one worth keeping. Lose the
// field, never the report.
function field(read, fallback) {
  try { const v = read(); return v == null ? fallback : v; } catch (_) { return fallback; }
}

// Nothing in here may throw: a reporter that raises its own error would call
// itself again through the very listeners below.
export function reportClientError(kind, message, extra = {}) {
  try {
    if (count >= MAX_PER_SESSION) return;
    const entry = {
      kind,
      message: String(message ?? 'unknown').slice(0, 500),
      stack: [field(() => describe.changes() && `After: ${describe.changes()}`, ''), String(extra.stack || '')].filter(Boolean).join('\n').slice(0, 2000),
      source: String(extra.source || '').slice(0, 300),
      line: Number(extra.line) || 0,
      // Enough to act on, without book data, customer details or anything else private.
      tab: field(() => (document.querySelector('.tab-panel.active') || {}).id, ''),
      role: field(() => (window.IS_PUBLISHER ? 'publisher' : describe.role()), 'unknown'),
      book: field(() => { const b = describe.book(); return typeof b === 'string' ? b : ''; }, ''),
      online: field(() => !!navigator.onLine, false),
      build: field(() => (typeof __GIT_COMMIT_DATE__ === 'string' ? __GIT_COMMIT_DATE__ : ''), ''),
      ua: field(() => String(navigator.userAgent || '').slice(0, 300), ''),
      ts: Date.now(),
    };

    // One report per distinct fault per session: a failure inside a redraw
    // loop would otherwise write thousands of identical rows.
    const sig = signature(entry);
    if (seen.has(sig)) return;
    seen.add(sig);
    count++;

    if (pending.length < 50) pending.push(entry);
    sendClientErrors();
  } catch (_) {
    // Reporting is best-effort by definition.
  }
}

window.addEventListener('error', (e) => {
  reportClientError('error', e && e.message, {
    stack: e && e.error && e.error.stack,
    source: e && e.filename,
    line: e && e.lineno,
  });
});

// The important one: `await somethingUndefined()` inside a click lands here and nowhere else.
window.addEventListener('unhandledrejection', (e) => {
  const r = e && e.reason;
  reportClientError('unhandledrejection', (r && r.message) || r, { stack: r && r.stack });
});

document.addEventListener('firebase-ready', sendClientErrors);
window.addEventListener('online', sendClientErrors);
