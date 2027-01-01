// What the receipt finder holds: the receipts found, what was read, and saving both.
import { isCloudRoute } from '../lib/cloud-api.js';
import { createReceiptFinderStore } from '../lib/receipt-finder-store.js';
import { emailDay, receiptReviewStatus } from '../lib/receipt-finder.js';
import { normalizeSenderRules, sameOrderElsewhere } from '../lib/receipt-signals.js';

/** What the page is showing and doing. Every file of the page reads and changes it here. */
export const finder = {
  deps: undefined,
  host: undefined,
  state: emptyState(),
  uid: '',
  accessToken: '',
  tokenExpiresAt: 0,
  cloudGmailEmail: '',
  controller: null,
  busy: false,
  flushing: false,
  flushAgain: false,
  scanTotal: 0,
  scanDone: 0,
  scanSkipped: 0,
  scanCached: 0,
  scanFiled: 0,
  // Message ids this scan must not pay to read: already filed as an expense by
  // any route (this finder, the no-AI Gmail import, the Gmail add-on), or
  // already holding a found receipt. Built once per scan, not once per email.
  knownMessages: null,
  filter: 'auto',
  resultQuery: '',
  saveChain: Promise.resolve(),
  saveScheduled: false,
  initialized: false,
  restore: Promise.resolve(),
  serviceReadyFor: '',
  serviceProblem: null,
  statusCache: null,
  cachedExpenses: null,
  renderTimer: 0,
  haltReason: '',
  dailySweep: null,
  // Inbox or settings; which receipt fills the panel; whether the panel may pick
  // the first receipt itself (until the publisher closes one on purpose).
  view: 'inbox',
  autoPick: true,
  bankMatches: null,
  // The "never read" and "always read" sender lists live in Firestore so the
  // hourly check in the Sheet script follows them too; a copy is kept with the
  // mailbox so they still apply offline.
  senderRulesLoaded: '',
  readingTicker: 0,
  // What happened to every email the last scan looked at, so a scan that ends
  // with nothing ready says why instead of looking broken. Kept in memory and
  // saved with the mailbox; only the latest scan's.
  scanReport: null,
  asideOpen: false,
  asideAll: false,
  labelling: false,
};

export const LABELS = { all: 'All', ready: 'Ready', review: 'Needs review', duplicate: 'Duplicates', queued: 'Waiting to file', imported: 'Filed', ignored: 'Dismissed' };
// The three piles the screen is organised around. Each receipt status belongs
// to exactly one, so a receipt is never shown in two places or in none.
export const PILES = {
  ready: { label: 'Ready to file', statuses: ['ready', 'queued'] },
  needs: { label: 'Needs you', statuses: ['review', 'duplicate'] },
  aside: { label: 'Not receipts', statuses: ['ignored'] },
  filed: { label: 'Filed', statuses: ['imported'] },
};

export function emptyState() {
  return { drafts: [], emails: {}, scans: {}, endpoint: '', account: '', lastScan: '', pageToken: '', lastQuery: '', lastEndpoint: '', lastHalt: '', lastReport: null, senderRules: { never: [], always: [] }, linksDone: [] };
}

// Emails are read a few at a time rather than one after another. The AI call
// dominates each one, so this is the difference between a scan that takes a
// couple of minutes and one that takes twenty. Kept low on purpose: the script
// allows 30 extractions a minute and a burst would simply hit that wall.
export const SCAN_CONCURRENCY = 3;

// Bumped whenever what decides "this email holds no receipt" changes — the
// search, the pre-check or the reading instructions. An email an older reader
// found nothing in is read once more under the new one instead of being skipped
// for good as "already checked"; one that did yield a receipt never is.
// 4: the subject, sender and date were never read before (every email came
// through blank), so the quick set-aside check judged each one on its body alone.
export const READER_VERSION = 4;
export const RENDER_INTERVAL_MS = 200;
// Keys deleted since the last write. The saved copy is merged rather than
// replaced (two open tabs must not undo each other), so a deletion has to be
// named to reach storage — see mergeFinderSnapshot.
const removedEmails = new Set();
const removedScans = new Set();
export const store = createReceiptFinderStore();
export const usingCloudGmail = () => isCloudRoute('gmail') && Boolean(finder.cloudGmailEmail);
export const active = () => finder.uid && finder.deps?.user()?.uid === finder.uid && finder.deps.publisher();
export const tokenLive = () => usingCloudGmail() || (!!finder.accessToken && finder.tokenExpiresAt > Date.now());

// The receipt reader now lives in the same Apps Script the app already uses for
// Google Sheets, so there is normally nothing to paste: fall back to that
// address, and only use a separately saved one when the publisher set it.
export const activeEndpoint = () => finder.state.endpoint || finder.deps?.service?.() || '';

// Status is derived from every saved expense, so it is far too costly to
// recompute six times per draft per render. One map per render pass, thrown
// away immediately after, keeps it correct without the repeated scans.
export function statusOf(draft) {
  if (!finder.statusCache) return reviewStatus(draft, finder.deps.expenses());
  let value = finder.statusCache.get(draft);
  if (value === undefined) { value = reviewStatus(draft, finder.cachedExpenses); finder.statusCache.set(draft, value); }
  return value;
}

// A store's order confirmation and its receipt for the same order are two
// emails. With the same order number, only the earlier one is filed.
function reviewStatus(draft, expenses) {
  const status = receiptReviewStatus(draft, expenses);
  if ((status === 'ready' || status === 'review') && sameOrderElsewhere(draft, finder.state.drafts)) return 'duplicate';
  return status;
}

// Runs `fn` with one shared status map, for the bulk actions that would
// otherwise rescan every saved expense once per draft.
export function withStatusCache(fn) {
  if (finder.statusCache) return fn();
  finder.statusCache = new Map(); finder.cachedExpenses = finder.deps.expenses();
  try { return fn(); } finally { finder.statusCache = null; finder.cachedExpenses = null; }
}

// Saves used to deep-clone the whole mailbox — every saved email body and every
// attachment's bytes — on each call, and a scan calls this twice per email. The
// clone grew with the mailbox, so scanning got slower the more it found. The
// write itself already snapshots, and a save that is merely scheduled can carry
// any later edit, so overlapping calls collapse into one write.
export function persist() {
  if (!active()) return Promise.reject(new Error('Sign in as the same publisher to continue'));
  const savedUid = finder.uid;
  if (finder.saveScheduled) return finder.saveChain;
  finder.saveScheduled = true;
  finder.saveChain = finder.saveChain.catch(() => {}).then(async () => {
    finder.saveScheduled = false;
    if (!active() || finder.uid !== savedUid) return undefined;
    const removed = { emails: [...removedEmails], scans: [...removedScans] };
    await store.save(savedUid, removed.emails.length || removed.scans.length ? { ...finder.state, removed } : finder.state);
    // Only what this write carried is settled; anything removed meanwhile
    // stays pending for the next one.
    removed.emails.forEach(key => removedEmails.delete(key));
    removed.scans.forEach(key => removedScans.delete(key));
    return undefined;
  });
  return finder.saveChain;
}

export function dropEmail(key) {
  delete finder.state.emails[key];
  removedEmails.add(key);
}

export function dropScan(key) {
  delete finder.state.scans[key];
  removedScans.add(key);
}

// A different publisher's pending deletions must never be applied to this one's
// saved mailbox.
export function resetRemovals() {
  removedEmails.clear(); removedScans.clear();
}
export const senderRules = () => normalizeSenderRules(finder.state.senderRules);

// What the set-aside list shows for an email it no longer keeps a copy of.
export const emailLabel = email => ({ subject: email.subject || '', from: email.from || '', date: emailDay(email.date) });

// How long one email may take before it is set aside as "took too long" and
// the scan moves on. Without a limit, one Gmail call or AI answer that never
// came back froze the whole scan on "Reading 1 of 3" with no way to tell.
export const GMAIL_LIMIT_MS = 30 * 1000;
export const AI_LIMIT_MS = 2 * 60 * 1000;
export const TOO_SLOW_GMAIL = 'Gmail took more than 30 seconds to send this email. Read it again.';
export const TOO_SLOW_AI = 'The AI took more than 2 minutes to read this email, so it was skipped. Read it again, or check the reader with “Test the reader”.';

// What each reader is doing right now, for the live line under the progress
// bar. Keyed by email so three parallel readers each get their own line.
export const reading = new Map();

export function note(key, outcome, label, detail = '') {
  if (!finder.scanReport) return;
  finder.scanReport.rows = finder.scanReport.rows.filter(row => row.key !== key);
  finder.scanReport.rows.push({ key, outcome, label: String(label || '').slice(0, 160), detail: String(detail || '').slice(0, 300) });
}

// Runs `worker` over `items` a few at a time. One rejection (only an abort can
// reach here — readCandidate records its own failures) stops the batch without
// leaving the other runners' rejections unhandled.
export async function runPool(items, limit, worker) {
  let index = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) await worker(items[index++]);
  });
  const settled = await Promise.allSettled(runners);
  const failed = settled.find(entry => entry.status === 'rejected');
  if (failed) throw failed.reason;
}
export const gmailLink = key => {
  const at = key.lastIndexOf(':');
  const account = key.slice(0, at), id = key.slice(at + 1);
  return `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(account)}#all/${encodeURIComponent(id)}`;
};

export const dismissedCount = () => finder.state.drafts.filter(draft => draft.status === 'ignored').length;

// Emails set aside before the subject, sender and date were read show no
// subject at all. Those three headers are a tiny, AI-free Gmail read, so they
// are filled in once Gmail is connected, a few at a time and once per session.
export const labelTried = new Set();

export function setJoined(draft, status, joinedTo) {
  Object.assign(draft, { status, joinedTo, selected: false, error: '', updatedAt: Date.now() });
}
