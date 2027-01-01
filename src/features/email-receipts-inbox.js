// Receipts the Gmail add-on sent over: watching for new ones and turning each into a draft.
import { screens } from '../core/screens.js';
import { isAuthor } from '../core/session.js';
import { cloud } from '../data/cloud.js';
import { today } from '../lib/calendar-day.js';
import { $ } from '../lib/dom.js';
import { filterDismissedReceipts } from '../lib/receipt-dismissals.js';
import { mergeReceiptDrafts } from '../lib/receipt-drafts.js';
import { showToast } from '../lib/toast.js';
import { EXPENSE_CATEGORIES } from './book-expenses.js';
import { mail } from './email-receipt-state.js';
import { renderEmailReceiptDrafts } from './email-receipts-drafts.js';
import { inferReceiptCategory, normalizeReceiptDate } from './receipt-ai.js';
import { saveReceiptToLocalFile } from './receipt-files.js';
import { startReceiptFinder } from './receipt-finder.js';
import { readReceiptSweepPending, writePersistedEmailReceiptDrafts } from './receipt-waiting.js';

let _emailInboxSeen = null; // Set of seen ids; null until the first snapshot.

// ── Gmail add-on inbox ───────────────────────────────────────────────
// The add-on writes draft expenses to Firestore `emailReceiptInbox`; we watch
// that collection live and feed items into the existing review/import flow.
export function startEmailInboxWatcher() {
  if (window.IS_PUBLISHER && !isAuthor()) {
    startReceiptFinder(screens.receiptFinderDependencies()).catch(error => console.error('[receipt-finder] Could not restore outbox', error));
  }
  if (isAuthor() || typeof cloud.watchEmailInbox !== 'function') return;
  cloud.watchEmailInbox(items => {
    mail.inboxItems = filterDismissedReceipts(Array.isArray(items) ? items : []);
    const ids = new Set(mail.inboxItems.map(i => i._inboxId));
    // Only toast for items that landed after the first snapshot, so we don't
    // shout on every page load about a backlog the user already knows about.
    if (_emailInboxSeen) {
      const fresh = mail.inboxItems.filter(i => !_emailInboxSeen.has(i._inboxId));
      if (fresh.length) {
        showToast(`📥 ${fresh.length} receipt${fresh.length > 1 ? 's' : ''} sent from Gmail — open Import from Email to review`, 'ok', 6000);
      }
    }
    _emailInboxSeen = ids;
    screens.updateEmailInboxBadge();
    // If the owner is already looking at the Email Receipt Import tab, refresh
    // the loaded drafts live.
    if (_emailImportTabVisible()) loadGmailInboxDrafts();
  });
}

// The Email Receipt Import page no longer hides itself when the owner
// switches to a different Tax Centre sub-tab (it's an inline page now, not a
// dialog that gets dismissed) — so the section's own display, not the
// workspace div inside it, is what says whether the owner is looking at it.
export function _emailImportTabVisible() {
  const sec = $('recp-sec-email-import');
  return !!sec && sec.style.display !== 'none';
}

// One count on the "Import from Email" button covers both auto sources — the
// Gmail add-on's staged queue and the background sweep's own finds — rather
// than two competing numbers on the same button.
/** How many receipts are waiting to be filed, and how many of those are complete. For the To-do list. */
export function receiptInboxCounts() {
  const sweepDrafts = (mail.drafts || []).filter(d => d._fromSweep).length;
  const persistedPending = sweepDrafts ? 0 : readReceiptSweepPending().length;
  return {
    waiting: mail.inboxItems.length + sweepDrafts + persistedPending,
    ready: (mail.sweepReadyRefs || []).length,
  };
}

// Map an inbox doc to the editable-draft shape the import table expects.
export function _inboxItemToDraft(item) {
  return {
    vendor: item.vendor || '',
    description: item.description || item.vendor || 'Email receipt',
    date: normalizeReceiptDate(item.date) || today(),
    amount: Number(item.amount || 0),
    currency: String(item.currency || 'CAD').toUpperCase().slice(0, 3),
    reference: item.reference || '',
    category: EXPENSE_CATEGORIES.includes(item.category)
      ? item.category
      : inferReceiptCategory(item.vendor, item.description),
    sourceSnippet: item.sourceSnippet || '',
    // The hourly check leaves an unread currency blank rather than guessing.
    // The table still needs one, so CAD is shown — but as a low-confidence
    // row, so it is checked before filing.
    confidence: !item.currency && item.source === 'hourly-sweep'
      ? Math.min(0.5, typeof item.confidence === 'number' ? item.confidence : 0.5)
      : (typeof item.confidence === 'number' ? item.confidence : 1),
    include: true,
    // Receipt file(s) the add-on uploaded to Firebase Storage.
    receipt: item.receipt || '',
    receiptUrls: Array.isArray(item.receiptUrls) ? item.receiptUrls : (item.receipt ? [item.receipt] : []),
    msgId: item.msgId || String(item.gmailMessageId || '').replace(/-\d+$/, ''),
    emailSubject: item.emailSubject || '',
    emailFrom: item.emailFrom || '',
    emailDate: item.emailDate || '',
    _inboxId: item._inboxId
  };
}

export function _emailDraftsHaveManualReview() {
  return mail.drafts.some(d => !d._inboxId && !d._fromSweep);
}

// Fold add-on receipts into the import modal's draft table. A live Firestore
// snapshot calls this on every change to the inbox queue — including while
// the owner is mid-review of a Gemini extraction. This used to unconditionally
// overwrite _emailReceiptDrafts, silently discarding any edits to a batch that
// didn't come from the inbox queue; merging instead of replacing makes that
// destructive case impossible, so the banner that used to defer to it is gone.
export function loadGmailInboxDrafts() {
  if (!mail.inboxItems.length) return;
  mail.drafts = mergeReceiptDrafts(mail.drafts, filterDismissedReceipts(mail.inboxItems.map(_inboxItemToDraft)));
  writePersistedEmailReceiptDrafts(mail.drafts);
  if (_emailImportTabVisible() && !_emailDraftsHaveManualReview()) {
    renderEmailReceiptDrafts(mail.drafts);
  }
  screens.updateEmailInboxBadge();
}

// Pull the receipt file(s) the Gmail add-on staged in Firebase Storage into the
// local receipts folder — the same place manually-attached email receipts go —
// and return EVERY file's reference, in order: the local:// path for each one
// that landed in the folder, and the cloud URL for any that couldn't (no folder
// connected, a failed download), so no staged file is ever dropped from the
// expense.
//
// The cloud staging copies of the files that did land locally are NOT deleted
// here: they are listed on item._cloudToDelete for the caller to remove once
// the expense that points at the local copies has been saved. Deleting first
// would leave nothing to retry from if that save failed.
export async function localizeInboxReceiptFiles(item, meta = null) {
  const urls = (Array.isArray(item.receiptUrls) && item.receiptUrls.length)
    ? item.receiptUrls
    : (item.receipt && /^https?:/i.test(item.receipt) ? [item.receipt] : []);
  if (!urls.length) return [];
  item._cloudToDelete = [];
  if (typeof saveReceiptToLocalFile !== 'function') return urls.slice();

  const downloadedFiles = await Promise.all(urls.map(async (url) => {
    try {
      const res = await fetch(url);
      if (!res.ok) return { url, blob: null };
      const blob = await res.blob();
      // Filename from the Storage object path: …/o/receipts%2Femail-imports%2F<id>%2F<name>?…
      let name = decodeURIComponent((url.split('/o/')[1] || '').split('?')[0] || '').split('/').pop();
      name = (name || 'receipt').replace(/[^a-zA-Z0-9.\-_]/g, '') || 'receipt';
      return { url, blob, name };
    } catch (_) {
      return { url, blob: null };
    }
  }));

  const refs = [];
  for (const dl of downloadedFiles) {
    const { url, blob, name } = dl;
    if (!blob) { refs.push(url); continue; }
    try {
      const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
      const fileMeta = meta ? { ...meta, index: refs.length } : null;
      const local = await saveReceiptToLocalFile(file, 'email-imports', fileMeta);
      if (local) {
        refs.push(local);
        item._cloudToDelete.push(url);
        continue;
      }
    } catch (_) { /* keep the cloud link below */ }
    refs.push(url);
  }
  return refs;
}
