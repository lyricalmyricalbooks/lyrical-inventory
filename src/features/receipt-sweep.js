/** The inbox sweep: looks through new email for receipts and keeps the ones it found for review. */
import { hasBackend } from '../lib/cloud-api.js';
import { startBankWatch } from '../lib/bank-watch.js';
import { startSubscriptionMonitorWatch, checkSubscriptionsLive } from '../lib/subscription-watch.js';
import { startAiKeyWatch } from '../lib/ai-key-check.js';
import { fetchSheetsCapabilities } from './sheets-bridge.js';
import { anyAiReady } from '../lib/claude-chat.js';
import { mergeReceiptDrafts, receiptSweepWindowStart } from '../lib/receipt-drafts.js';
import { dismissAppAlert, pushAppAlert } from '../lib/app-alert.js';
import { describeReceiptSweep, isReadyToFile } from '../lib/receipt-ready.js';
import { openReviewInbox } from './review-inbox.js';
import { filterDismissedReceipts, rememberDismissedReceipt } from '../lib/receipt-dismissals.js';
import { integrationBackoffMs, noteIntegrationFailure, noteIntegrationSuccess } from '../lib/integration-watch.js';
import { browserWatchState, dueForCheck, effectiveInterval, startWatch } from '../lib/watch-schedule.js';
import { taxCentre } from './taxcentre-door.js';
import { receiptWorthReading } from '../lib/receipt-finder.js';
import {
  _buildReceiptPrompt, _runExtractionPool, _fetchEmailContent, _batchFetchEmailContents, _shrinkInlineAttachment,
  _hydrateSelectedAttachmentBytes, _trimEmailBodyForScan, _draftsFromReceiptRows,
} from './email-receipt-read.js';
import { mail } from './email-receipt-state.js';
import {
  writePersistedEmailReceiptDrafts, _emailImportTabVisible, _emailDraftsHaveManualReview, doBankForYou,
  renderEmailReceiptDrafts,
} from './email-receipts.js';
import { GMAIL_RECEIPT_PRESETS, _selectedFileParts } from './gmail-receipts.js';
import { GEMINI_THINKING_SORT, _callAiForReceipts, RECEIPT_EXTRACTION_SCHEMA, _parseReceiptJson } from './receipt-ai.js';
import { EMAIL_EXTRACT_CONCURRENCY } from './receipt-batch.js';
import {
  _shippoMatchForReview, _gmailAction, autoAttachLearnedSubscriptionReceipts, updateEmailInboxBadge,
  _buildDuplicateExpenseIndex, _isLikelyDuplicateExpense,
} from './receipt-review.js';
import { receiptFinderDependencies } from './receipts.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { isAuthor } from '../core/session.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { showToast } from '../lib/toast.js';

// ── The receipt inbox scans itself ──────────────────────────────────────
//
// Everything above is the manual path: open the modal, search, check boxes,
// press Extract. Every piece of it already works — reading a receipt's PDF or
// image with Gemini's document vision, grading it with a confidence score,
// landing it in an editable table before a cent reaches the ledger. What it
// never had was anyone to press the button.
//
// This runs that same pipeline on a timer instead. It is deliberately not
// given more trust than the manual path has: a found receipt lands in the
// same drafts table, checked or not, and nothing is filed until the owner
// looks at it and imports it herself — a receipt's category is a judgement
// call across eighteen buckets, not the one-right-answer a shipping label is,
// and that is not something to automate past a human.

const RECEIPT_SWEEP_INTERVAL_MS = 30 * 60 * 1000;
const RECEIPT_SWEEP_COLD_START_DAYS = 14;
const RECEIPT_SWEEP_LIST_LIMIT = 25;
const RECEIPT_SWEEP_EXTRACT_CAP = 8;
const RECEIPT_SWEEP_LAST_KEY = 'lm-receipt-sweep-last';
const RECEIPT_SWEEP_PENDING_KEY = 'lm-receipt-sweep-pending';
// The moment up to which every email in the window has actually been dealt
// with. Unlike the last-run stamp (which only paces the 30-minute check), it
// stays put on a run that was capped out or hit unreadable emails, so the next
// window still reaches back to them.
const RECEIPT_SWEEP_COVERED_KEY = 'lm-receipt-sweep-covered';
// Emails the sweep has already read once (found receipts, found none, or was
// dismissed), so a newsletter in the window isn't sent to the AI every run.
const RECEIPT_SWEEP_SEEN_KEY = 'lm-receipt-sweep-seen';
const RECEIPT_SWEEP_SEEN_MAX = 500;

let _receiptSweepStarted = false;
let _receiptSweeping = false;

function readReceiptSweepStamp() {
  try { return Number(localStorage.getItem(RECEIPT_SWEEP_LAST_KEY)) || 0; } catch (_) { return 0; }
}
function writeReceiptSweepStamp(at) {
  try { localStorage.setItem(RECEIPT_SWEEP_LAST_KEY, String(at)); } catch (_) { /* private mode */ }
}

function readReceiptSweepCovered() {
  try { return Number(localStorage.getItem(RECEIPT_SWEEP_COVERED_KEY)) || readReceiptSweepStamp(); } catch (_) { return 0; }
}
function writeReceiptSweepCovered(at) {
  try { localStorage.setItem(RECEIPT_SWEEP_COVERED_KEY, String(at)); } catch (_) { /* private mode */ }
}
// msgId → when it was read. Capped to the newest entries so it can't grow forever.
function readReceiptSweepSeen() {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECEIPT_SWEEP_SEEN_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (_) { return {}; }
}
function writeReceiptSweepSeen(seen) {
  try {
    const newest = Object.entries(seen || {}).sort((a, b) => b[1] - a[1]).slice(0, RECEIPT_SWEEP_SEEN_MAX);
    localStorage.setItem(RECEIPT_SWEEP_SEEN_KEY, JSON.stringify(Object.fromEntries(newest)));
  } catch (_) { /* private mode */ }
}

// Every message the sweep has drafted at least one row from that is not yet
// imported or dismissed. This is what receiptSweepWindowStart reads to make
// sure the search window never closes past a receipt still waiting for
// review — the drafts themselves live only in memory, so this persisted list
// is the one thing standing between a reload and losing one for good.
function readReceiptSweepPending() {
  try { return JSON.parse(localStorage.getItem(RECEIPT_SWEEP_PENDING_KEY) || '[]'); } catch (_) { return []; }
}
function writeReceiptSweepPending(list) {
  try { localStorage.setItem(RECEIPT_SWEEP_PENDING_KEY, JSON.stringify(list || [])); } catch (_) { /* private mode */ }
}

// Drop every resolved draft's msgId from the pending list, once anything has
// happened to it that the sweep no longer needs to remember — imported,
// relinked, skipped as a settled duplicate, or dismissed outright.
function _clearResolvedSweepPending(resolvedDrafts) {
  const resolvedMsgIds = new Set((resolvedDrafts || []).map(d => d.msgId).filter(Boolean));
  if (!resolvedMsgIds.size) return;
  const stillWaiting = new Set(mail.drafts.map(d => d.msgId).filter(Boolean));
  const remaining = readReceiptSweepPending().filter(p => !resolvedMsgIds.has(p.msgId) || stillWaiting.has(p.msgId));
  writeReceiptSweepPending(remaining);
}

// The "Past 30 Days" preset, dated to the sweep's own window instead of a
// fixed 30 days. Kept as a mechanical swap of the one clause that changes —
// same senders, same subject terms, same -from:me — rather than a new query,
// the same way the shipping-email sweep dates its own preset.
function _receiptSweepQuery(sinceMs) {
  const preset = GMAIL_RECEIPT_PRESETS[1].query;
  const d = new Date(sinceMs);
  const day = `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
  return preset.replace('newer_than:30d', `after:${day}`);
}

/** Take the owner straight to the review inbox, on the receipts, from the card. */
function openReceiptSweepReviewFromAlert(event) {
  if (event) {
    if (typeof event.stopPropagation === 'function') event.stopPropagation();
    if (typeof event.preventDefault === 'function') event.preventDefault();
  }
  dismissAppAlert('receipt-sweep');
  openReviewInbox({ filter: 'receipt' });
}

/**
 * A row the owner decided doesn't belong here — a false positive, or a
 * receipt she isn't ready to price. Without this, an auto-sourced row has no
 * way to leave the table short of eventually being imported, and a broader,
 * noisier inbox search than the shipping sweeps run means more chances for
 * something irrelevant to show up. One click and it's gone for good, not
 * back on the next run.
 */
async function dismissEmailReceiptDraft(i) {
  const draft = mail.drafts[i];
  if (!draft) return;
  if (!rememberDismissedReceipt(draft)) {
    showToast('Could not save your discard decision. Please try again.', 'err');
    return;
  }
  mail.drafts.splice(i, 1);
  if (draft._inboxId && typeof window._fbDeleteInboxItem === 'function') {
    mail.inboxItems = mail.inboxItems.filter(it => it._inboxId !== draft._inboxId);
    try { await window._fbDeleteInboxItem(draft._inboxId); }
    catch (error) { console.error('[receipt-inbox] Could not remove discarded inbox item', error); }
  }
  _clearResolvedSweepPending([draft]);
  writePersistedEmailReceiptDrafts(mail.drafts);
  renderEmailReceiptDrafts(mail.drafts);
  updateEmailInboxBadge();
  showToast('Receipt discarded. It will stay out of this inbox.', 'ok');
}

/**
 * The card for a run that found something.
 *
 * When some of what it found is complete — an amount read, a real category, a
 * confident reading, and no match already in the books — the card names them
 * and offers to file just those. Everything else stays in the review table.
 */
function _showReceiptSweepAlert(foundDrafts) {
  const dupIndex = _buildDuplicateExpenseIndex();
  const ready = foundDrafts.filter(d => {
    const shippo = _shippoMatchForReview(d);
    const shippoBlocked = Boolean(shippo && shippo.status !== 'matched' && shippo.status !== 'separate');
    return isReadyToFile(d, { duplicate: (!shippo || shippo.status === 'separate') && _isLikelyDuplicateExpense(d, dupIndex), shippoBlocked });
  });
  mail.sweepReadyRefs = ready.map(d => d.ref).filter(Boolean);
  const said = describeReceiptSweep({ found: foundDrafts, ready });
  pushAppAlert({
    id: 'receipt-sweep',
    icon: '🧾',
    title: said.title,
    detail: said.detail,
    actionLabel: `Review ${foundDrafts.length} receipt${foundDrafts.length === 1 ? '' : 's'}`,
    action: [['$stop'], ['openReceiptSweepReviewFromAlert']],
  });
}

/**
 * The old one-tap "File it" on the alert. It never filed anything — it opened
 * the review table with the complete receipts ticked — so the button promised
 * more than it did. It now opens the review inbox, where filing is an explicit
 * press on a receipt the owner can see.
 */
function fileReadyReceiptsFromAlert(event) {
  openReceiptSweepReviewFromAlert(event);
}

/**
 * Ask Gmail whether anything receipt-shaped has arrived, and draft what it
 * finds — never file it. Runs the exact extraction pipeline the manual
 * "Extract" button runs: same search family, same Gemini call, same schema.
 *
 * Returns a count of what happened, so the caller (or a test) can see it
 * without re-deriving it from module state.
 */
async function sweepReceiptEmails({ force = false } = {}) {
  const apiKey = TAX_CENTER.settings?.geminiKey;
  const configured = !!(hasBackend('gmail', sheetsUrl) && anyAiReady(TAX_CENTER.settings));
  const { online, visible } = browserWatchState();
  const due = force
    ? configured && online && !_receiptSweeping
    : dueForCheck({
      lastCheckedAt: readReceiptSweepStamp(),
      now: Date.now(),
      intervalMs: effectiveInterval(
        RECEIPT_SWEEP_INTERVAL_MS,
        integrationBackoffMs('receipt-scan', RECEIPT_SWEEP_INTERVAL_MS),
      ),
      online, configured, visible, busy: _receiptSweeping,
    });
  if (!due) return null;

  _receiptSweeping = true;
  try {
    const runStartedAt = Date.now();
    const pending = readReceiptSweepPending();
    const coveredStamp = readReceiptSweepCovered();
    const since = receiptSweepWindowStart({
      lastStamp: coveredStamp,
      pendingFoundAts: pending.map(p => p.foundAt),
      coldStartDays: RECEIPT_SWEEP_COLD_START_DAYS,
    });

    const listData = await _gmailAction(
      'listreceiptemails',
      { q: _receiptSweepQuery(since), limit: RECEIPT_SWEEP_LIST_LIMIT },
      'action=listReceiptEmails&limit=' + RECEIPT_SWEEP_LIST_LIMIT
        + '&q=' + encodeURIComponent(_receiptSweepQuery(since)),
    );
    if (!listData || !listData.ok) throw new Error(listData?.error || 'Gmail search failed');

    const importedMsgIds = new Set(
      (TAX_CENTER.businessExpenses || []).map(e => e.emailMsgId).filter(Boolean)
    );
    const alreadyDrafted = new Set(mail.drafts.map(d => d.msgId).filter(Boolean));
    const seen = readReceiptSweepSeen();
    const candidates = (listData.emails || [])
      .map(e => e.id)
      .filter(id => id && !importedMsgIds.has(id) && !alreadyDrafted.has(id) && !seen[id]);
    const todo = candidates.slice(0, RECEIPT_SWEEP_EXTRACT_CAP);
    const cappedOut = candidates.length - todo.length;
    let unreadable = 0;

    const foundDrafts = [];
    const newPendingEntries = [];
    if (todo.length) {
      const prompt = _buildReceiptPrompt();
      try {
        const caps = await fetchSheetsCapabilities();
        if (caps && caps.batchEmailContent) await _batchFetchEmailContents(todo);
      } catch (_) { /* fall back to per-message fetch below */ }

      const poolResults = await _runExtractionPool(todo, EMAIL_EXTRACT_CONCURRENCY, async (msgId) => {
        const email = await _fetchEmailContent(msgId);
        // A delivery ping or a message naming no amount can't hold a receipt —
        // remember it and don't pay for an AI read, now or on later runs.
        if (!receiptWorthReading(email)) { seen[msgId] = Date.now(); return []; }
        const selected = _selectedFileParts(msgId, email);
        await _hydrateSelectedAttachmentBytes(msgId, selected);
        await Promise.all(selected.map(f => _shrinkInlineAttachment(f)));
        /** @type {import('../lib/vertex-chat.js').AiPart[]} */
        const emailParts = [
          { text: prompt },
          {
            text: `--- SUBJECT: "${email.subject}" FROM: ${email.from} DATE: ${email.date} ---\n`
              + _trimEmailBodyForScan(email.body)
          }
        ];
        for (const f of selected) {
          if (f && f.base64) {
            emailParts.push({ inline_data: { mime_type: f.scanMime || f.mime, data: f.scanBase64 || f.base64 } });
          }
        }
        const out = await _callAiForReceipts(apiKey, emailParts, {
          schema: RECEIPT_EXTRACTION_SCHEMA,
          thinkingBudget: GEMINI_THINKING_SORT,
        });
        const rows = _parseReceiptJson(out.text || '{}').receipts || [];
        const { drafts } = _draftsFromReceiptRows(rows, msgId);
        const visibleDrafts = filterDismissedReceipts(drafts);
        if (visibleDrafts.length) {
          foundDrafts.push(...visibleDrafts.map(d => ({ ...d, _fromSweep: true })));
          newPendingEntries.push({ msgId, foundAt: Date.now() });
        }
        // Read successfully: even a read that found nothing (or only receipts
        // the owner already dismissed) is settled and isn't asked again.
        seen[msgId] = Date.now();
        return drafts;
      });
      unreadable = poolResults.filter(r => r && !r.ok).length;
      writeReceiptSweepSeen(seen);
    }

    if (foundDrafts.length) {
      mail.drafts = mergeReceiptDrafts(mail.drafts, foundDrafts);
      writePersistedEmailReceiptDrafts(mail.drafts);
      writeReceiptSweepPending([...pending, ...newPendingEntries]);
      const autoRes = await autoAttachLearnedSubscriptionReceipts().catch(() => ({ attachedRefs: [] }));
      const autoSet = new Set(autoRes?.attachedRefs || []);
      const remainingFound = foundDrafts.filter(d => !autoSet.has(d.ref || d.msgId));
      if (_emailImportTabVisible() && !_emailDraftsHaveManualReview()) {
        renderEmailReceiptDrafts(mail.drafts);
      }
      updateEmailInboxBadge();
      if (remainingFound.length) _showReceiptSweepAlert(remainingFound);
      void checkSubscriptionsLive({ force: true, syncBanks: false });
    }

    // The run time paces the next check; the covered time only moves when every
    // email in the window was dealt with — not when some were capped out or
    // couldn't be read, which the next window must still reach back to.
    writeReceiptSweepStamp(Date.now());
    const complete = cappedOut === 0 && unreadable === 0;
    writeReceiptSweepCovered(complete ? runStartedAt : (coveredStamp || since));
    if (unreadable > 0) {
      const failure = new Error(`${unreadable} receipt email${unreadable === 1 ? '' : 's'} could not be read`);
      noteIntegrationFailure('receipt-scan', failure, { online, configured });
    } else {
      noteIntegrationSuccess('receipt-scan');
    }
    return { found: foundDrafts.length, flagged: foundDrafts.filter(d => d.amountUnknown).length, unreadable, cappedOut };
  } catch (error) {
    console.warn('Receipt inbox sweep failed', error);
    noteIntegrationFailure('receipt-scan', error, { online, configured });
    return null;
  } finally {
    _receiptSweeping = false;
  }
}

function startReceiptEmailSweep() {
  if (_receiptSweepStarted || typeof window === 'undefined') return;
  _receiptSweepStarted = true;
  updateEmailInboxBadge(); // paint the persisted pending count before the first tick
  startWatch(() => { sweepReceiptEmails(); }, { intervalMs: RECEIPT_SWEEP_INTERVAL_MS });
  // The bank link runs through the same Sheet script: ask, twice a day,
  // whether a linked bank wants the publisher to log in again.
  startBankWatch(receiptFinderDependencies());
  // Keep subscriptions active and verified from connected bank feeds and receipts.
  startSubscriptionMonitorWatch({
    service: () => sheetsUrl,
    publisher: () => !!window.IS_PUBLISHER && !isAuthor(),
    ready: () => !TAX_CENTER._preview && Array.isArray(TAX_CENTER.recurring) && TAX_CENTER.recurring.length > 0,
    user: () => window._fbAuth?.currentUser,
    loadSetting: key => (typeof window._fbLoadSettings === 'function' ? window._fbLoadSettings(key) : null),
    saveSetting: (key, value) => (typeof window._fbSaveSettings === 'function' ? window._fbSaveSettings(key, value) : false),
    reconcileSubscriptions: opts => taxCentre.call('reconcileSubscriptionsLive', opts),
    // Costs and payments file themselves once the owner has said so on the Bank check.
    onBankDataSynced: bank => { if (bank?.prefs?.auto?.choice === 'on') doBankForYou(); },
  });
  // The AI keys are only used when something is read, so a dead one used to
  // surface mid-scan. Test them quietly once a week instead.
  startAiKeyWatch(() => TAX_CENTER?.settings);
}

export {
  _clearResolvedSweepPending, dismissEmailReceiptDraft, fileReadyReceiptsFromAlert, openReceiptSweepReviewFromAlert,
  readReceiptSweepPending, startReceiptEmailSweep, sweepReceiptEmails,
};
