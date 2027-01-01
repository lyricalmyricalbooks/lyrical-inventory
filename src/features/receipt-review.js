/** Receipts waiting for a yes: what is a duplicate, and what belongs to a subscription or a postage label already filed. */
import { callCloud, hasBackend, isCloudRoute } from '../lib/cloud-api.js';
import { findAutoAttachableSubscriptionReceipts } from '../lib/subscription-monitor.js';
import { escapeHtml } from '../lib/html.js';
import { needsReceiptAmount } from '../lib/receipt-drafts.js';
import { pushAppAlert } from '../lib/app-alert.js';
import { dismissalKey, filterDismissedReceipts, forgetDismissedReceipt } from '../lib/receipt-dismissals.js';
import { fmtCode, roundCents } from '../lib/money.js';
import { confirmDialog } from '../lib/modal.js';
import { renderTaxCenter } from './taxcentre-door.js';
import { postSubscriptionChargeEarly, subscriptionDoubleEntries } from './tax-records.js';
import { learnedSenders, matchReceiptToSubscription, priceChangeFrom, receiptProofFields } from '../lib/subscription-receipts.js';
import { isOurCloudReceipt } from '../lib/receipt-storage.js';
import {
  isShippoInvoiceReceipt, matchShippoReceiptDraftToExpenses, shippoLabelCandidates, shippoTxIdFromRef,
} from '../lib/carriers/shippo-invoices.js';
import { shippingScreen } from './shipping-door.js';
import { datedCadRate } from '../lib/sale-fx.js';
import { _fetchEmailContent } from './email-receipt-read.js';
import { mail } from './email-receipt-state.js';
import {
  readPersistedEmailReceiptDrafts, writePersistedEmailReceiptDrafts, _filterAlreadyImportedDrafts,
  loadGmailInboxDrafts, _fileReceiptDrafts,
} from './email-receipts.js';
import { normalizeReceiptDate } from './receipt-ai.js';
import { ensureReceiptFolderPermission } from './receipt-folder.js';
import { readReceiptSweepPending, dismissEmailReceiptDraft } from './receipt-sweep.js';
import { receiptFinderDependencies } from './receipts.js';
import { today } from '../lib/calendar-day.js';
import { _fxRateCache } from '../core/exchange-rates.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { sheetsUrl } from '../core/sheet-address.js';

// ── The review inbox's view of the receipt queue ───────────────────────────
//
// The review inbox (features/review-inbox.js) shows one receipt at a time
// instead of the table. These four are its only way in: they read and change
// the same drafts the table does, through the same filing routine, so a receipt
// reviewed there and one reviewed in the table can never end up different.

function _shippoFormatLabelEntry(exp) {
  if (!exp) return null;
  const money = fmtCode(exp.origAmount ?? exp.amount, exp.origCurrency || exp.currency || 'CAD');
  const desc = String(exp.desc || 'Shippo label').trim();
  return {
    ref: exp.ref || '',
    date: exp.date || '',
    desc,
    money,
    label: `${exp.date || '—'} · ${money} · ${desc}`,
  };
}

function _shippoMatchForReview(draft, email = null) {
  if (!draft) return null;
  const resolvedEmail = email || mail.contents[draft.msgId || draft.messageId] || null;
  if (!isShippoInvoiceReceipt(draft, resolvedEmail)) return null;
  if (draft.shippoMode === 'separate') return null;
  const expenses = TAX_CENTER.businessExpenses || [];
  const baseCur = String(TAX_CENTER.settings?.baseCurrency || 'CAD').toUpperCase();
  const draftCur = String(draft.currency || baseCur).toUpperCase();
  let fxRate = 0;
  if (draftCur && draftCur === baseCur) fxRate = 1;
  else if (baseCur === 'CAD' && draftCur && typeof datedCadRate === 'function') {
    const fx = datedCadRate(draftCur, draft.date || today(), _fxRateCache);
    if (fx && !fx.missing && fx.rate > 0) fxRate = fx.rate;
  }
  const match = matchShippoReceiptDraftToExpenses(expenses, draft, resolvedEmail, { fxRate });
  const { candidates, totalUnreceipted, hasOlder } = shippoLabelCandidates(expenses, draft);
  const status = match.kind === 'match'
    ? 'matched'
    : (match.kind === 'already-attached' ? 'already-attached' : (match.reason || 'unmatched'));
  return {
    status,
    manual: !!match.manual,
    reason: match.reason || '',
    expenses: (match.expenses || []).map(_shippoFormatLabelEntry).filter(Boolean),
    candidates: candidates.map(_shippoFormatLabelEntry).filter(Boolean),
    totalUnreceipted,
    hasOlder,
    selectedRefs: Array.isArray(draft.shippoTargetRefs) ? draft.shippoTargetRefs.slice() : [],
    canSyncShippo: !!String(TAX_CENTER.settings?.shippoKey || '').trim(),
  };
}

function _findWaitingDraft(draft) {
  if (!draft) return null;
  if (mail.drafts.includes(draft)) return draft;
  return mail.drafts.find(d =>
    (draft.ref && d.ref === draft.ref)
    || (draft._inboxId && d._inboxId === draft._inboxId)
    || (!draft.ref && !draft._inboxId && draft.msgId && d.msgId === draft.msgId)
  ) || null;
}

/**
 * Ask Gmail for something, through our own server or the owner's Sheet script.
 * @param {string} cloudOp
 * @param {object} cloudPayload
 * @param {string} querySuffix
 * @param {{signal?: AbortSignal}} [opts]
 */
async function _gmailAction(cloudOp, cloudPayload, querySuffix, { signal } = {}) {
  if (isCloudRoute('gmail')) {
    return callCloud('gmail', cloudOp, cloudPayload);
  }
  const destUrl = sheetsUrl + (sheetsUrl.includes('?') ? '&' : '?') + querySuffix;
  const res = await fetch(destUrl, { method: 'GET', mode: 'cors', ...(signal ? { signal } : {}) });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.retryable = res.status >= 500;
    throw err;
  }
  return res.json();
}

async function hydrateReviewedReceiptEmail(draft) {
  const msgId = draft?.msgId || '';
  if (!msgId || mail.contents[msgId] || !hasBackend('gmail', sheetsUrl)) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  try {
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined;
    const email = await _fetchEmailContent(msgId, signal);
    if (email?.date && !draft.emailDate) {
      draft.emailDate = email.date;
      writePersistedEmailReceiptDrafts(mail.drafts);
    }
    return !!email;
  } catch (_) {
    return false;
  }
}

/** Pull recent Shippo shipping labels so an unmatched Shippo receipt can match right inside the review flow. */
async function syncShippoForReview() {
  const token = String(TAX_CENTER.settings?.shippoKey || '').trim();
  if (!token) return { ok: false, imported: 0, reason: 'no-key' };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { ok: false, imported: 0, reason: 'offline' };
  try {
    const res = await shippingScreen.call('importShippoShippingFromApi', { silent: true, maxPages: 3 });
    if (!res) return { ok: false, imported: 0, reason: 'unavailable' };
    (mail.drafts || []).forEach(d => {
      if (d && d._attachError && isShippoInvoiceReceipt(d, mail.contents[d.msgId])) {
        delete d._attachError;
      }
    });
    writePersistedEmailReceiptDrafts(mail.drafts);
    return { ok: true, imported: Number(res.imported || 0) };
  } catch (err) {
    console.warn('[review-inbox] Shippo sync failed', err);
    return { ok: false, imported: 0, reason: 'error' };
  }
}

/** Currently waiting email receipt drafts (from memory or persisted storage). */
function getWaitingReceiptDrafts() {
  if (!mail.drafts.length) mail.drafts = readPersistedEmailReceiptDrafts();
  return mail.drafts.filter(d => d && (d._inboxId || d._fromSweep)).slice();
}

/**
 * Automatically attach waiting email receipts when they match an `auto`
 * subscription cleanly from a previously-learned sender at its scheduled price.
 */
async function autoAttachLearnedSubscriptionReceipts() {
  if (!mail.drafts.length) mail.drafts = readPersistedEmailReceiptDrafts();
  const eligible = findAutoAttachableSubscriptionReceipts({
    receiptDrafts: mail.drafts,
    subscriptions: TAX_CENTER.recurring || [],
    expenses: TAX_CENTER.businessExpenses || [],
  });
  if (!eligible.length) return { attached: 0, attachedRefs: [], names: [] };

  const targetDrafts = eligible.map(e => e.draft);
  const counts = await _fileReceiptDrafts(targetDrafts, { fallbackCat: 'Other' });
  const attached = (counts?.attached || 0) + (counts?.countedEarly || 0);
  if (counts?.saved === false || attached <= 0) {
    return { attached: 0, attachedRefs: [], names: [] };
  }
  const stillWaiting = new Set(mail.drafts);
  const settled = eligible.filter(e => !stillWaiting.has(e.draft));
  const names = [...new Set(settled.map(e => e.match?.sub?.desc).filter(Boolean))];
  const attachedRefs = settled.map(e => e.draft?.ref || e.draft?.msgId).filter(Boolean);
  if (attached > 0 && names.length) {
    pushAppAlert({
      id: 'subscription-auto-receipts',
      icon: '🧾',
      source: 'Subscriptions',
      title: `Attached ${attached} learned subscription receipt${attached === 1 ? '' : 's'}`,
      detail: `Saved proof automatically for ${names.join(', ')} without counting charges twice.`,
    });
  }
  return { attached, attachedRefs, names };
}

/** The drafted receipts waiting for a person, brought up to date, plus the ledger's duplicate check. */
function reviewableReceiptDrafts({ refresh = true } = {}) {
  if (!mail.drafts.length) mail.drafts = readPersistedEmailReceiptDrafts();
  // Merging the add-on's queue rewrites saved drafts, so the frequent, read-only
  // callers (the landing page's counts) skip it and only the inbox itself asks.
  if (refresh) loadGmailInboxDrafts();
  mail.drafts = filterDismissedReceipts(_filterAlreadyImportedDrafts(mail.drafts));
  mail.drafts = mail.drafts.filter(d => d._inboxId || d._fromSweep);
  const dupIndex = _buildDuplicateExpenseIndex();
  return {
    drafts: mail.drafts.slice(),
    isDuplicate: (draft) => _isLikelyDuplicateExpense(draft, dupIndex),
    subscriptionMatch: _subscriptionMatch,
    shippoMatch: _shippoMatchForReview,
  };
}

/** Change one field of a drafted receipt, the way editing it in the table would. */
function editReviewedReceipt(draft, field, value) {
  const target = _findWaitingDraft(draft);
  if (!target) return false;
  delete target._attachError;
  if (field === 'shippoMode') {
    const mode = String(value || '');
    if (mode === 'separate') {
      target.shippoMode = 'separate';
      delete target.shippoTargetRefs;
    } else if (mode === 'attach') {
      target.shippoMode = 'attach';
    } else if (mode === '') {
      delete target.shippoMode;
      delete target.shippoTargetRefs;
    } else {
      return false;
    }
    writePersistedEmailReceiptDrafts(mail.drafts);
    return true;
  }
  if (field === 'shippoTargetRefs') {
    const refs = (Array.isArray(value) ? value : String(value || '').split(','))
      .map(v => String(v || '').trim())
      .filter(Boolean);
    if (refs.length) {
      target.shippoMode = 'attach';
      target.shippoTargetRefs = [...new Set(refs)];
    } else {
      delete target.shippoTargetRefs;
      if (target.shippoMode === 'attach') delete target.shippoMode;
    }
    writePersistedEmailReceiptDrafts(mail.drafts);
    return true;
  }
  let v = value;
  if (field === 'amount') v = Number(v) || 0;
  if (field === 'currency') v = String(v).toUpperCase();
  if (field === 'date') v = normalizeReceiptDate(v) || v;
  if (field === 'notSubscription') v = v === true || v === 'true';
  if (field === 'subscriptionAmount') {
    // "A separate purchase" is one of the answers to "what this receipt is".
    if (v === 'separate') {
      target.notSubscription = true;
      delete target.subscriptionAmount;
      writePersistedEmailReceiptDrafts(mail.drafts);
      return true;
    }
    if (!['keep', 'receipt', 'price'].includes(v)) return false;
  }
  // An answer was given about the subscription it was asked about; a new
  // subscription asks again.
  if (field === 'subscriptionId' && v !== target.subscriptionId) delete target.subscriptionAmount;
  if (field === 'notSubscription' && !v) delete target.subscriptionAmount;
  target[field] = v;
  if (field === 'amount') target.amountUnknown = needsReceiptAmount(target);
  writePersistedEmailReceiptDrafts(mail.drafts);
  return true;
}

/** File drafted receipts into the books. Returns what happened, or null if none of them is still waiting. */
async function fileReviewedReceipts(drafts) {
  await ensureReceiptFolderPermission().catch(() => false);
  const waiting = (drafts || []).map(_findWaitingDraft).filter(Boolean);
  if (!waiting.length) return null;
  return _fileReceiptDrafts(waiting, { fallbackCat: 'Other' });
}

/** A plain copy of a waiting receipt, small enough for the assistant's journal: no pictures or files in it. */
function copyOfReceipt(draft) {
  const target = _findWaitingDraft(draft);
  if (!target) return null;
  const light = (v) => (Array.isArray(v) ? v.map(light) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k, x]) => !/base64|dataUrl|selectedAtts/i.test(k) && typeof x !== 'function').map(([k, x]) => [k, light(x)])) : v);
  return JSON.parse(JSON.stringify(light(target)));
}

/** Put a filed or discarded receipt back in the list to review (the assistant's Undo). */
function returnReviewedReceipt(copy, savedFiles = []) {
  if (!mail.drafts.length) mail.drafts = readPersistedEmailReceiptDrafts();
  forgetDismissedReceipt(copy);
  const { _inboxId, _cloudToDelete: _gone, ...draft } = copy;
  // Its place in the inbox went when it was answered, so it waits here as a found one, under the name it had.
  if (!draft.ref) draft.ref = dismissalKey(copy);
  const waiting = _findWaitingDraft(copy);
  if (waiting) {
    // It never left: only what was filled in for it goes back.
    for (const field of ['vendor', 'description', 'amount', 'amountUnknown', 'currency', 'date', 'category', 'notSubscription', 'shippoMode', 'shippoTargetRefs', 'subscriptionAmount', 'subscriptionId']) {
      if (field in copy) waiting[field] = copy[field]; else delete waiting[field];
    }
  } else mail.drafts.unshift({ ...draft, ...(savedFiles.length ? { savedFiles } : {}), _fromSweep: true });
  writePersistedEmailReceiptDrafts(mail.drafts);
  updateEmailInboxBadge();
}

/** The bank check's own working, ready without its screen (bank-check.js bankDesk), or null. */
async function openBankDesk() {
  const { bankDesk } = await import('./bank-check.js');
  return (await bankDesk.open({ ...receiptFinderDependencies(), confirm: confirmDialog })) ? bankDesk : null;
}

/**
 * Settle one of those: merge the extra expense into the subscription's charge
 * (its receipt moves onto the charge, the extra line goes), or keep the two
 * apart for good. Re-finds the pair from the books first, so a stale screen
 * can never remove an expense that is no longer a copy of anything.
 * Returns false when the pair is gone or the save fails.
 */
async function settleSubscriptionDouble(expenseId, { merge }) {
  const pair = subscriptionDoubleEntries().find(p => String(p.expense.id) === String(expenseId));
  if (!pair) return false;
  const { expense, line, sub } = pair;
  const before = TAX_CENTER.businessExpenses.slice();
  const lineBefore = { ...line };
  if (merge) {
    Object.assign(line, receiptProofFields(line, {
      receipt: expense.receipt,
      receiptFiles: expense.receiptFiles,
      receiptCloudAt: expense.receiptCloudAt,
      emailMsgId: expense.emailMsgId,
      receiptRef: expense.ref && expense.ref.startsWith('receipt-email:') ? expense.ref : '',
      receiptDate: expense.date,
      receiptAmount: expense.origAmount ?? expense.amount,
      receiptCurrency: expense.origCurrency || expense.currency,
    }));
    TAX_CENTER.businessExpenses = TAX_CENTER.businessExpenses.filter(e => e !== expense);
  } else {
    expense.notSubscriptionDouble = sub.id || true;
  }
  if ((await saveTaxCenter()) === false) {
    TAX_CENTER.businessExpenses = before;
    Object.keys(line).forEach(k => { if (!(k in lineBefore)) delete line[k]; });
    Object.assign(line, lineBefore);
    if (!merge) delete expense.notSubscriptionDouble;
    return false;
  }
  if (typeof renderTaxCenter === 'function') renderTaxCenter();
  return true;
}

/** Discard one drafted receipt for good. */
async function discardReviewedReceipt(draft) {
  const target = _findWaitingDraft(draft);
  const i = target ? mail.drafts.indexOf(target) : -1;
  if (i < 0) return false;
  await dismissEmailReceiptDraft(i);
  return true;
}

function _updateReviewTabBadge(count) {
  const reviewBadge = $('email-review-tab-badge');
  if (!reviewBadge) return;
  reviewBadge.textContent = count ? String(count) : '';
  reviewBadge.style.display = count ? '' : 'none';
}

function updateEmailInboxBadge() {
  const badge = $('email-inbox-badge');
  const sweepDrafts = (mail.drafts || []).filter(d => d._fromSweep).length;
  // A sweep-found draft lives only in memory, so right after a reload — before
  // the next tick repopulates the real drafts — there is nothing in
  // _emailReceiptDrafts to count yet. The persisted pending list from before
  // the reload is the best available stand-in until then: a fault recorded
  // before the last reload is still a fault, painted here the same way
  // renderIntegrationBadges() already does for the health marks.
  const persistedPending = sweepDrafts ? 0 : readReceiptSweepPending().length;
  const n = mail.inboxItems.length + sweepDrafts + persistedPending;
  if (badge) {
    badge.textContent = n ? String(n) : '';
    badge.style.display = n ? '' : 'none';
  }
  _updateReviewTabBadge((mail.drafts || []).length || n);
}

// The existing expense a draft would duplicate (same date, amount, currency),
// or null. Used both to flag duplicates and to attach receipt files to an
// already-imported expense that has none yet.
function _duplicateExpenseKey(date, amount, currency) {
  return `${date}|${Number(amount).toFixed(2)}|${String(currency || 'CAD').toUpperCase()}`;
}

// One pass over the ledger, keyed by the same date+amount+currency triple the
// linear scan compared. Rebuilt per render rather than cached: the drafts
// screen is opened against whatever the ledger holds right now.
function _buildDuplicateExpenseIndex() {
  const index = new Map();
  for (const e of (TAX_CENTER.businessExpenses || [])) {
    const key = _duplicateExpenseKey(e.date, e.amount, e.currency);
    if (!index.has(key)) index.set(key, e);
  }
  return index;
}

function _findDuplicateExpense(draft, index) {
  // An unpriced draft's amount is a placeholder, not a real figure — two
  // different unread receipts from the same day would otherwise share a key
  // and read as duplicates of each other. At import time that would merge one
  // receipt's file onto the other's expense row instead of filing its own,
  // silently dropping a receipt rather than merely flagging it.
  if (draft?.amountUnknown) return null;
  const key = _duplicateExpenseKey(draft.date, draft.amount, draft.currency);
  const list = TAX_CENTER.businessExpenses || [];
  const match = index ? (index.get(key) || null) : (list.find(e => _duplicateExpenseKey(e.date, e.amount, e.currency) === key) || null);
  if (match && draft?.shippoMode === 'separate' && typeof shippoTxIdFromRef === 'function' && shippoTxIdFromRef(match.ref)) {
    return list.find(e => !shippoTxIdFromRef(e.ref) && _duplicateExpenseKey(e.date, e.amount, e.currency) === key) || null;
  }
  return match;
}

function _isLikelyDuplicateExpense(draft, index) {
  return !!_findDuplicateExpense(draft, index);
}

/**
 * The subscription charge a drafted receipt belongs to, from what the books
 * hold right now, or null — see lib/subscription-receipts.js. The owner's
 * answers ride on the draft: which subscription (`subscriptionId`) when two
 * fit, and `notSubscription` when it is a separate purchase.
 */
function _subscriptionMatch(draft) {
  if (!draft || draft.notSubscription) return null;
  return matchReceiptToSubscription(
    draft,
    TAX_CENTER.recurring || [],
    TAX_CENTER.businessExpenses || [],
    { chosenId: draft.subscriptionId || '' },
  );
}

/**
 * What the owner said this receipt is, against the charge it was matched to:
 * 'keep' (the charge stays as it is, with the receipt as its proof), 'receipt'
 * (this charge takes the receipt's amount), 'price' (and every charge after
 * it), or '' when they have not said.
 *
 * A receipt at the charge's amount needs no answer. One from the right company
 * at another amount always does — rent counted at the business share against
 * the whole rent, or an Amazon order beside Prime — and nothing is assumed.
 */
function _subscriptionAnswer(item, match, amount) {
  if (match.amountMatches) return 'keep';
  const comparable = match.sameCurrency && amount > 0 && !item.amountUnknown;
  const answer = item.subscriptionAmount;
  if (answer === 'keep') return 'keep';
  if (comparable && (answer === 'receipt' || answer === 'price')) return answer;
  return '';
}

/**
 * Keep a receipt with the subscription charge it pays for, instead of filing
 * it as an expense of its own. A posted charge gets the receipt as its proof;
 * the next charge, when its bill arrives early, is posted now on its own due
 * date (never the bill's, which can sit in the year before). Returns
 * 'attached', 'counted', or '' when the charge is no longer there to keep it
 * with. `choice` is from _subscriptionAnswer.
 */
function _keepReceiptWithSubscription(item, match, { currency, amount, receiptFiles, choice }) {
  const sub = (TAX_CENTER.recurring || []).find(s => s.id === match.subId);
  if (!sub || !choice) return '';
  const baseCur = (TAX_CENTER.settings?.baseCurrency || 'CAD').toUpperCase();
  const useReceipt = choice === 'receipt' || choice === 'price';
  const value = roundCents(amount);

  let line = match.line;
  let outcome = 'attached';
  if (!match.posted) {
    line = postSubscriptionChargeEarly(sub.id, match.charge.monthKey, {
      amount: useReceipt ? value : match.amount,
    });
    if (!line) return '';
    outcome = 'counted';
  } else {
    if (!(TAX_CENTER.businessExpenses || []).includes(line)) return '';
    if (useReceipt) {
      line.amount = value;
      line.amountFromReceipt = true;
      if (line.fxRate) line.baseAmount = roundCents(value * line.fxRate);
      else if (String(line.currency || baseCur).toUpperCase() === baseCur) line.baseAmount = value;
      else { line.baseAmount = null; line.fxMissing = true; }
    }
  }

  // A new price only from the newest charge on: from an older one it would
  // leave the charges posted since at the old price, which isn't "from here on".
  if (choice === 'price' && (!match.posted || match.charge.monthKey >= (sub.lastInjected || ''))) {
    Object.assign(sub, priceChangeFrom(sub, match.charge.date, value) || {});
  }

  Object.assign(line, receiptProofFields(line, {
    receiptFiles,
    receiptCloudAt: receiptFiles.some(isOurCloudReceipt) ? new Date().toISOString() : '',
    emailMsgId: item.msgId || '',
    receiptRef: item.ref || '',
    receiptDate: item.date,
    receiptAmount: item.amountUnknown ? null : value,
    receiptCurrency: currency,
  }));
  // The Gmail finder knows the receipts it filed by this id (its duplicate check).
  if (item.receiptImportId && !line.receiptImportId) line.receiptImportId = item.receiptImportId;
  // Only a receipt at the charge's own amount teaches the subscription its
  // sender: learning from one the owner had to vouch for would let every later
  // email from that address (every Amazon order) pass as the subscription's.
  if (match.amountMatches) {
    const senders = learnedSenders(sub, item.emailFrom);
    if (senders.length) sub.receiptSenders = senders;
  }
  return outcome;
}

// True when an expense already has at least one viewable receipt on file.
function _expenseHasReceipt(e) {
  return !!(e && ((Array.isArray(e.receiptFiles) && e.receiptFiles.length) || e.receipt));
}

/**
 * For a row that belongs to a subscription charge, the same answers the Review
 * inbox asks for: keep it as that charge's proof (which charge, when two fit),
 * use its amount for the charge, or file it on its own. A receipt filed from
 * this table is never kept with a charge without a visible choice — the one-off
 * purchase from a subscription's company has to be able to stay an expense.
 */
function _subscriptionPickHtml(r, i) {
  const result = _subscriptionMatch({ ...r, notSubscription: false });
  const m = result?.match;
  if (!m || m.paused) return '';
  const receiptAmount = !r.amountUnknown && Number(r.amount) > 0;
  // One value carries both answers — which subscription, and what the receipt
  // is against its charge — as "sub:<id>:<answer>".
  const opts = [];
  result.candidates.forEach(c => {
    const when = c.posted ? `on ${c.line.date}` : `due ${c.charge.date}`;
    const charge = `${c.sub.desc} — ${fmtCode(c.amount, c.currency)} ${when}`;
    if (c.covered) { opts.push([`sub:${c.subId}:keep`, `Already in my books (${charge} has its receipt) — skip it`]); return; }
    if (c.amountMatches) { opts.push([`sub:${c.subId}:keep`, `Proof for ${charge}`]); return; }
    opts.push([`sub:${c.subId}:keep`, `Proof for ${charge} — keep ${fmtCode(c.amount, c.currency)}`]);
    if (c.sameCurrency && receiptAmount) opts.push([`sub:${c.subId}:receipt`, `Proof for ${charge} — use ${fmtCode(r.amount, r.currency)} this time`]);
  });
  opts.push(['separate', 'A separate purchase — file it on its own']);

  // Only a receipt at the charge's own amount (or a plain second copy) has an
  // answer to start from; anything else waits for the owner to choose.
  let chosen = '';
  if (r.notSubscription) chosen = 'separate';
  else if (!result.ambiguous && (m.amountMatches || m.covered)) chosen = `sub:${m.subId}:keep`;
  else if (!result.ambiguous && r.subscriptionAmount) chosen = `sub:${m.subId}:${r.subscriptionAmount}`;
  if (chosen && !opts.some(([value]) => value === chosen)) chosen = '';
  if (!chosen) opts.unshift(['', 'What is this receipt? Choose before filing']);
  return `<select data-erd-field="subscriptionPick" data-erd-i="${i}" aria-label="What this receipt is" style="font-size:12.5px;width:100%;margin-top:4px;">${opts
    .map(([value, label]) => `<option value="${escapeHtml(value)}"${value === chosen ? ' selected' : ''}${value ? '' : ' disabled'}>${escapeHtml(label)}</option>`)
    .join('')}</select>`;
}

/**
 * For a row that is a Shippo invoice receipt, let the owner confirm the matched
 * label, pick one of the unreceipted Shippo labels, or mark it as a separate
 * Shippo charge (fee/adjustment/external label) — mirroring _subscriptionPickHtml.
 */
function _shippoPickHtml(r, i) {
  const shippo = _shippoMatchForReview({ ...r, shippoMode: '' });
  if (!shippo) return '';
  const opts = [];
  if (shippo.status === 'already-attached') {
    opts.push(['auto', 'Already in my books (attached to Shippo label) — skip it']);
  } else if (shippo.status === 'matched' && !shippo.manual) {
    const labelText = shippo.expenses.map(e => e.label).join(', ');
    opts.push(['auto', `Proof for Shippo label (${labelText})`]);
  }
  if (r.shippoMode === 'attach' && Array.isArray(r.shippoTargetRefs) && r.shippoTargetRefs.length > 1) {
    opts.push(['manual-multi', `Proof for ${r.shippoTargetRefs.length} selected Shippo labels`]);
  }
  const seenRefs = new Set();
  (shippo.candidates || []).forEach(c => {
    if (!c?.ref || seenRefs.has(c.ref)) return;
    seenRefs.add(c.ref);
    opts.push([`ref:${c.ref}`, `Attach to ${c.label}`]);
  });
  opts.push(['separate', 'A separate Shippo charge — file it on its own']);

  let chosen = '';
  if (r.shippoMode === 'separate') chosen = 'separate';
  else if (r.shippoMode === 'attach' && Array.isArray(r.shippoTargetRefs) && r.shippoTargetRefs.length > 1) chosen = 'manual-multi';
  else if (r.shippoMode === 'attach' && Array.isArray(r.shippoTargetRefs) && r.shippoTargetRefs.length === 1) {
    chosen = `ref:${r.shippoTargetRefs[0]}`;
  } else if (shippo.status === 'matched' || shippo.status === 'already-attached') {
    chosen = 'auto';
  }
  if (chosen && !opts.some(([value]) => value === chosen)) chosen = '';
  if (!chosen) opts.unshift(['', 'What is this Shippo receipt? Choose before filing']);
  return `<select data-erd-field="shippoPick" data-erd-i="${i}" aria-label="What this Shippo receipt is" style="font-size:12.5px;width:100%;margin-top:4px;">${opts
    .map(([value, label]) => `<option value="${escapeHtml(value)}"${value === chosen ? ' selected' : ''}${value ? '' : ' disabled'}>${escapeHtml(label)}</option>`)
    .join('')}</select>`;
}

export {
  _buildDuplicateExpenseIndex, _duplicateExpenseKey, _expenseHasReceipt, _findDuplicateExpense, _gmailAction,
  _isLikelyDuplicateExpense, _keepReceiptWithSubscription, _shippoMatchForReview, _shippoPickHtml,
  _subscriptionAnswer, _subscriptionMatch, _subscriptionPickHtml, _updateReviewTabBadge,
  autoAttachLearnedSubscriptionReceipts, copyOfReceipt, discardReviewedReceipt, editReviewedReceipt,
  fileReviewedReceipts, getWaitingReceiptDrafts, hydrateReviewedReceiptEmail, openBankDesk, returnReviewedReceipt,
  reviewableReceiptDrafts, settleSubscriptionDouble, syncShippoForReview, updateEmailInboxBadge,
};
