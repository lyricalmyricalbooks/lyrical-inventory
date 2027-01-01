/** The inbox sweep: looks through new email for receipts and keeps the ones it found for review. */
import { hasBackend } from '../lib/cloud-api.js';
import { startBankWatch } from '../lib/bank-watch.js';
import { startSubscriptionMonitorWatch, checkSubscriptionsLive } from '../lib/subscription-watch.js';
import { startAiKeyWatch } from '../lib/ai-key-check.js';
import { fetchSheetsCapabilities } from './sheets-bridge.js';
import { anyAiReady } from '../lib/claude-chat.js';
import { mergeReceiptDrafts, receiptSweepWindowStart } from '../lib/receipt-drafts.js';
import { anyJobOn } from '../lib/money-jobs.js';
import { dismissAppAlert, pushAppAlert } from '../lib/app-alert.js';
import { describeReceiptSweep, isReadyToFile } from '../lib/receipt-ready.js';
import { openReviewInbox } from './review-inbox.js';
import { filterDismissedReceipts, rememberDismissedReceipt } from '../lib/receipt-dismissals.js';
import { integrationBackoffMs, noteIntegrationFailure, noteIntegrationSuccess } from '../lib/integration-watch.js';
import { browserWatchState, dueForCheck, effectiveInterval, startWatch } from '../lib/watch-schedule.js';
import { taxCentre } from './taxcentre-door.js';
import { receiptWorthReading } from '../lib/receipt-finder.js';
import {
  _batchFetchEmailContents, _buildReceiptPrompt, _draftsFromReceiptRows, EMAIL_EXTRACT_CONCURRENCY, _fetchEmailContent,
  _hydrateSelectedAttachmentBytes, _runExtractionPool, _shrinkInlineAttachment, _trimEmailBodyForScan,
} from './email-receipt-read.js';
import { mail } from './email-receipt-state.js';
import { _emailImportTabVisible, _emailDraftsHaveManualReview, doBankForYou } from './email-receipts.js';
import { GMAIL_RECEIPT_PRESETS } from './gmail-receipts.js';
import { GEMINI_THINKING_SORT, _callAiForReceipts, RECEIPT_EXTRACTION_SCHEMA, _parseReceiptJson } from './receipt-ai.js';
import { _shippoMatchForReview, autoAttachLearnedSubscriptionReceipts } from './receipt-review.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { isAuthor } from '../core/session.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { showToast } from '../lib/toast.js';
import { _gmailAction } from '../core/gmail-call.js';
import {
  _clearResolvedSweepPending, readReceiptSweepPending, writePersistedEmailReceiptDrafts, writeReceiptSweepPending,
} from './receipt-waiting.js';
import { _selectedFileParts } from './email-parts.js';
import { _buildDuplicateExpenseIndex, _isLikelyDuplicateExpense } from './receipt-duplicates.js';
import { fileOnTheirOwn } from './receipt-jobs.js';
import { screens } from '../core/screens.js';
import { cloud } from '../data/cloud.js';
import { readJson, storageRead, storageSet, writeJson } from '../data/device.js';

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
  return Number(storageRead(RECEIPT_SWEEP_LAST_KEY)) || 0;
}
function writeReceiptSweepStamp(at) {
  storageSet(RECEIPT_SWEEP_LAST_KEY, String(at));
}

function readReceiptSweepCovered() {
  return Number(storageRead(RECEIPT_SWEEP_COVERED_KEY)) || readReceiptSweepStamp();
}
function writeReceiptSweepCovered(at) {
  storageSet(RECEIPT_SWEEP_COVERED_KEY, String(at));
}
// msgId → when it was read. Capped to the newest entries so it can't grow forever.
function readReceiptSweepSeen() {
  const parsed = readJson(RECEIPT_SWEEP_SEEN_KEY, {});
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
}
function writeReceiptSweepSeen(seen) {
  const newest = Object.entries(seen || {}).sort((a, b) => b[1] - a[1]).slice(0, RECEIPT_SWEEP_SEEN_MAX);
  writeJson(RECEIPT_SWEEP_SEEN_KEY, Object.fromEntries(newest));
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
export function openReceiptSweepReviewFromAlert(event) {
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
export async function dismissEmailReceiptDraft(i, { quiet = false } = {}) {
  const draft = mail.drafts[i];
  if (!draft) return;
  if (!rememberDismissedReceipt(draft)) {
    showToast('Could not save your discard decision. Please try again.', 'err');
    return;
  }
  mail.drafts.splice(i, 1);
  if (draft._inboxId && typeof cloud.deleteInboxItem === 'function') {
    mail.inboxItems = mail.inboxItems.filter(it => it._inboxId !== draft._inboxId);
    try { await cloud.deleteInboxItem(draft._inboxId); }
    catch (error) { console.error('[receipt-inbox] Could not remove discarded inbox item', error); }
  }
  _clearResolvedSweepPending([draft]);
  writePersistedEmailReceiptDrafts(mail.drafts);
  screens.renderEmailReceiptDrafts(mail.drafts);
  screens.updateEmailInboxBadge();
  if (!quiet) showToast('Receipt discarded. It will stay out of this inbox.', 'ok');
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
export function fileReadyReceiptsFromAlert(event) {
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
export async function sweepReceiptEmails({ force = false } = {}) {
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
      const filedRefs = await fileOnTheirOwn().catch(error => { console.warn('[receipts] by itself', error); return []; });
      const autoSet = new Set([...(autoRes?.attachedRefs || []), ...filedRefs]);
      const remainingFound = foundDrafts.filter(d => !autoSet.has(d.ref || d.msgId));
      if (_emailImportTabVisible() && !_emailDraftsHaveManualReview()) {
        screens.renderEmailReceiptDrafts(mail.drafts);
      }
      screens.updateEmailInboxBadge();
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

export function startReceiptEmailSweep() {
  if (_receiptSweepStarted || typeof window === 'undefined') return;
  _receiptSweepStarted = true;
  screens.updateEmailInboxBadge(); // paint the persisted pending count before the first tick
  startWatch(() => { sweepReceiptEmails(); }, { intervalMs: RECEIPT_SWEEP_INTERVAL_MS });
  // The bank link runs through the same Sheet script: ask, twice a day,
  // whether a linked bank wants the publisher to log in again.
  startBankWatch(screens.receiptFinderDependencies());
  // Keep subscriptions active and verified from connected bank feeds and receipts.
  startSubscriptionMonitorWatch({
    service: () => sheetsUrl,
    publisher: () => !!window.IS_PUBLISHER && !isAuthor(),
    ready: () => !TAX_CENTER._preview && Array.isArray(TAX_CENTER.recurring) && TAX_CENTER.recurring.length > 0,
    user: () => cloud.auth?.currentUser,
    loadSetting: key => (typeof cloud.loadSettings === 'function' ? cloud.loadSettings(key) : null),
    saveSetting: (key, value) => (typeof cloud.saveSettings === 'function' ? cloud.saveSettings(key, value) : false),
    reconcileSubscriptions: opts => taxCentre.call('reconcileSubscriptionsLive', opts),
    // Costs and payments file themselves once the owner has said so on the Bank check.
    onBankDataSynced: bank => { if (anyJobOn(bank?.prefs)) doBankForYou(); },
  });
  // The AI keys are only used when something is read, so a dead one used to
  // surface mid-scan. Test them quietly once a week instead.
  startAiKeyWatch(() => TAX_CENTER?.settings);
}
