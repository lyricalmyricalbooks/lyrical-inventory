// Postage bought at a counter, matched to the order it was for: the worklist,
// reading a receipt for its name and tracking number, and the link itself.
import { orderLines } from '../core/order-lookup.js';
import { readShippingFieldsFromReceipt } from './receipts.js';
import { getShippingReconciliationOrders } from './shipping-orders.js';
import { anyAiReady } from '../lib/claude-chat.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { confirmDialog, promptDialog } from '../lib/modal.js';
import { fmt, fmtD } from '../lib/money.js';
import {
  autoMatchPostage, carrierFromTracking, findPostageByKey, formatTrackingNumber, isPostageExpense, isPostageLinked,
  mergeScannedPostageFields, normalizeTrackingNumber, postageExpenseKey, postageLinkPatch, postageRecipientName,
  postageScanCandidates, suggestPostageMatches, trackingUrlFor,
} from '../lib/postage-matching.js';
import { receiptLinkTarget } from '../lib/receipt-links.js';
import { normalizeShippingOrderNumber } from '../lib/shipping-reconciliation.js';
import { on } from '../lib/actions.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { isAuthor } from '../core/session.js';
import { changeOrders } from '../actions/change-orders.js';
import { showToast } from '../lib/toast.js';
import { screens } from '../core/screens.js';
import { renderTaxCenter } from './taxcentre-door.js';

// ── MATCHING COUNTER-BOUGHT POSTAGE TO ITS ORDER ────────────────────────
//
// Postage bought at a Canada Post counter arrives in the ledger as a plain
// expense: a price, a date, a carrier order number, and a receipt PDF. The
// name of the person it was posted to is on the receipt and nowhere else, so
// nothing in the app could tie it to a sale — the order sat on "Needs link"
// and its margin read as pure profit.
//
// This worklist closes that gap from the receipt's side. It lists every
// unlinked postage cost, lets the owner put in the recipient and the tracking
// number the receipt shows (or read them off the receipt with the AI scanner),
// ranks the orders by surname, and links the two together with the tracking
// number attached so the shipping ledger can show it.

const POSTAGE_MATCH_DOM_PREFIX = 'pm-';

function postageRowDomId(key, field) {
  return `${POSTAGE_MATCH_DOM_PREFIX}${field}-${String(key).replace(/[^A-Za-z0-9_-]/g, '-')}`;
}

function findPostageExpense(key) {
  return findPostageByKey(TAX_CENTER.businessExpenses || [], key);
}

/** Every postage cost still waiting to be tied to an order. */
function unlinkedPostageExpenses() {
  return (TAX_CENTER.businessExpenses || []).filter(expense =>
    isPostageExpense(expense) && !isPostageLinked(expense) && expense.shippingMatchStatus !== 'dismissed'
  );
}

/** Order numbers already carrying postage, so one label cannot claim two. */
function ordersAlreadyCarryingPostage() {
  return (TAX_CENTER.businessExpenses || [])
    .filter(expense => isPostageExpense(expense) && isPostageLinked(expense))
    .map(expense => expense.shippingOrderNumber);
}

/** The orders a postage cost most likely paid for, the best first. @param {any} expense */
function postageOrdersFor(expense) {
  return suggestPostageMatches(expense, getShippingReconciliationOrders(), { takenOrderNumbers: ordersAlreadyCarryingPostage(), limit: 6 });
}

/**
 * Every other order stays reachable below the ranked ones: a surname the
 * matcher could not read must never become an order the owner cannot pick.
 * Added when a list is about to open, not for every receipt at once: a few
 * hundred receipts times every order was most of the page, and froze Shipping.
 */
function addOtherPostageOrders(select) {
  if (!select.dataset.moreOrders) return;
  delete select.dataset.moreOrders;
  const shown = new Set(Array.from(select.options, option => option.value));
  const group = document.createElement('optgroup');
  group.label = 'All other orders';
  group.innerHTML = getShippingReconciliationOrders().map((order) => {
    const number = normalizeShippingOrderNumber(order.num);
    return number && !shown.has(number)
      ? `<option value="${escapeHtml(number)}">${escapeHtml(number)} · ${escapeHtml(order.shipName || order.customer || 'Customer')}</option>`
      : '';
  }).join('');
  if (group.childElementCount) select.append(group);
}

function renderPostageMatchWorklist() {
  const host = $('postage-match-list');
  const count = $('postage-match-count');
  if (!host) return;
  if (isAuthor()) { host.innerHTML = ''; return; }

  const expenses = unlinkedPostageExpenses();
  if (count) count.textContent = `${expenses.length} to match`;

  const autoBtn = $('postage-match-auto');
  const orders = getShippingReconciliationOrders();
  const taken = ordersAlreadyCarryingPostage();
  const autoCount = autoMatchPostage(expenses, orders, { takenOrderNumbers: taken }).length;
  if (autoBtn) {
    autoBtn.disabled = autoCount === 0;
    autoBtn.textContent = autoCount ? `Match ${autoCount} by name` : 'Nothing to auto-match';
  }

  // Both header buttons say how much they would actually do, so neither is a
  // guess about whether pressing it is worth the wait or the API allowance.
  const scanAllBtn = $('postage-match-scan-all');
  if (scanAllBtn && !_postageBatchScan) {
    const scanCount = anyAiReady(TAX_CENTER.settings) ? postageScanCandidates(expenses).length : 0;
    scanAllBtn.disabled = scanCount === 0;
    scanAllBtn.textContent = scanCount
      ? `Read ${scanCount} receipt${scanCount === 1 ? '' : 's'}`
      : (anyAiReady(TAX_CENTER.settings) ? 'Nothing left to read' : 'Add an AI key to read receipts');
  }

  if (!expenses.length) {
    host.innerHTML = `<div class="empty-state sys-empty postage-match-empty">
      <div class="e-icon" aria-hidden="true">📮</div>
      <strong>Every postage receipt is linked to an order</strong>
      <span>Log a counter receipt in the Tax Centre under Shipping &amp; Postage and it will appear here to match.</span>
    </div>`;
    return;
  }

  const canScan = anyAiReady(TAX_CENTER.settings);

  if (!host.dataset.wired) {
    host.dataset.wired = '1';
    const fill = event => {
      const select = event.target?.closest?.('select[data-more-orders]');
      if (select) addOtherPostageOrders(select);
    };
    host.addEventListener('pointerdown', fill);
    host.addEventListener('focusin', fill);
  }

  draw(host, expenses.map(expense => {
    const key = postageExpenseKey(expense);
    const reference = String(expense.ref || '').replace(/^shippo:/, '');
    const recipient = postageRecipientName(expense);
    const tracking = normalizeTrackingNumber(expense.trackingNumber);
    const matches = suggestPostageMatches(expense, orders, { takenOrderNumbers: taken, limit: 6 });
    const best = matches[0];

    const options = matches.map(match => {
      const label = `${match.orderNumber} · ${match.orderName || 'Customer'}`;
      return `<option value="${escapeHtml(match.orderNumber)}"${match === best ? ' selected' : ''}>${escapeHtml(label)}</option>`;
    }).join('');
    const tierPill = best
      ? `<span class="postage-match-tier ${best.tier}">${best.tier === 'confident' ? 'Strong match' : best.tier === 'likely' ? 'Likely match' : 'Weak match'}</span>`
      : '<span class="postage-match-tier none">No name match yet</span>';
    const reason = best
      ? `<span class="postage-match-reason">${escapeHtml(best.reason)}</span>`
      : `<span class="postage-match-reason">${recipient
        ? 'No order found for that name in the weeks around this receipt.'
        : 'Add the recipient from the receipt and a match will be suggested.'}</span>`;

    const receiptTarget = receiptLinkTarget(expense.receipt);
    const receiptLink = receiptTarget.kind === 'local'
      ? `<button type="button" class="postage-match-receipt" ${on.click('viewLocalReceipt', String(receiptTarget.path))}>View receipt</button>`
      : receiptTarget.kind === 'url'
        ? `<a class="postage-match-receipt" href="${escapeHtml(receiptTarget.href)}" target="_blank" rel="noopener">View receipt</a>`
        : '<span class="postage-match-noreceipt">No receipt attached</span>';

    const scanBtn = (canScan && expense.receipt)
      ? `<button type="button" class="btn sm ghost" id="${postageRowDomId(key, 'scan')}" ${on.click('scanPostageReceipt', String(key))} title="Read the recipient and tracking number off the receipt">✨ Read receipt</button>`
      : '';

    return `<div class="postage-match-row" data-key="${escapeHtml(key)}">
      <div class="postage-match-cost">
        <strong>${fmt(expense.amount || 0, expense.currency || 'CAD')}</strong>
        <span>${escapeHtml(fmtD(expense.date) || expense.date || 'No date')}</span>
        <span class="postage-match-desc">${escapeHtml(expense.desc || 'Postage')}</span>
        <span class="postage-match-ref">${escapeHtml(reference || 'No reference')}</span>
        ${receiptLink}
      </div>

      <div class="postage-match-fields">
        <div class="postage-match-field">
          <label for="${postageRowDomId(key, 'name')}">Recipient on receipt</label>
          <input type="text" id="${postageRowDomId(key, 'name')}" value="${escapeHtml(recipient)}"
            placeholder="e.g. Daniela Dawson" autocomplete="off" spellcheck="false"
            ${on.input('onPostageRecipientInput', String(key))}>
        </div>
        <div class="postage-match-field">
          <label for="${postageRowDomId(key, 'track')}">Tracking number</label>
          <input type="text" id="${postageRowDomId(key, 'track')}" value="${escapeHtml(formatTrackingNumber(tracking))}"
            placeholder="e.g. LE 055 214 725 CA" autocomplete="off" spellcheck="false">
        </div>
      </div>

      <div class="postage-match-suggest">
        ${tierPill}
        ${reason}
        <label class="sr-only" for="${postageRowDomId(key, 'order')}">Order for this postage</label>
        <select id="${postageRowDomId(key, 'order')}" data-more-orders="1" ${on.change('$mark', 'userPicked')}>
          <option value="">Select an order</option>
          ${options}
        </select>
      </div>

      <div class="postage-match-actions">
        ${scanBtn}
        <button type="button" class="btn gold sm" ${on.click('linkPostageExpense', String(key))}>Link postage</button>
        <button type="button" class="btn sm ghost" ${on.click('dismissPostageExpense', String(key))} title="Hide this receipt from the list; it stays in your ledger" aria-label="Hide this receipt from the list; it stays in your ledger">✕</button>
      </div>
    </div>`;
  }).join(''));
}

// Re-rank as the owner types a surname, so the suggestion tracks what they are
// entering instead of waiting for a save to catch up.
let _postageRecipientDebounce = null;
function onPostageRecipientInput(key) {
  clearTimeout(_postageRecipientDebounce);
  _postageRecipientDebounce = setTimeout(() => refreshPostageRowSuggestion(key), 220);
}

function refreshPostageRowSuggestion(key) {
  const expense = findPostageExpense(key);
  if (!expense) return;
  const row = document.querySelector(`.postage-match-row[data-key="${CSS.escape(String(key))}"]`);
  const select = $(postageRowDomId(key, 'order'));
  if (!row || !select) return;

  const typed = ($(postageRowDomId(key, 'name'))?.value || '').trim();
  const matches = suggestPostageMatches(expense, getShippingReconciliationOrders(), {
    takenOrderNumbers: ordersAlreadyCarryingPostage(),
    recipientOverride: typed,
    limit: 6,
  });
  const best = matches[0];

  const tierEl = row.querySelector('.postage-match-tier');
  if (tierEl) {
    tierEl.className = `postage-match-tier ${best ? best.tier : 'none'}`;
    tierEl.textContent = best
      ? (best.tier === 'confident' ? 'Strong match' : best.tier === 'likely' ? 'Likely match' : 'Weak match')
      : 'No name match yet';
  }
  const reasonEl = row.querySelector('.postage-match-reason');
  if (reasonEl) {
    reasonEl.textContent = best
      ? best.reason
      : (typed ? 'No order found for that name in the weeks around this receipt.' : 'Add the recipient from the receipt and a match will be suggested.');
  }
  // Only move the selection while it is still a suggestion. Once the owner has
  // deliberately chosen an order, typing must not silently steer it elsewhere.
  const untouched = select.dataset.userPicked !== '1';
  if (untouched && best) {
    addOtherPostageOrders(select);   // the new best may not be in the short list
    select.value = best.orderNumber;
  }
}

async function linkPostageExpense(key) {
  const expense = findPostageExpense(key);
  if (!expense) { showToast('That postage receipt was not found', 'err'); return; }

  const orderNumber = normalizeShippingOrderNumber($(postageRowDomId(key, 'order'))?.value);
  if (!orderNumber) { showToast('Choose the order this postage paid for', 'warn'); return; }

  const recipientName = ($(postageRowDomId(key, 'name'))?.value || '').trim();
  const trackingInput = ($(postageRowDomId(key, 'track'))?.value || '').trim();
  const tracking = normalizeTrackingNumber(trackingInput);
  if (trackingInput && tracking.length < 6) {
    showToast('That tracking number looks too short — check it against the receipt', 'warn');
    return;
  }

  await savePostageLink(expense, orderNumber, { recipientName, tracking });
}

/** Tie one postage receipt to an order. True once it is saved. */
async function savePostageLink(expense, orderNumber, { recipientName = '', tracking = '' } = {}) {
  const patch = postageLinkPatch(orderNumber, {
    recipientName,
    trackingNumber: tracking,
    method: 'recipient-name',
  });

  // Snapshot every key the patch touches so a failed save leaves the receipt
  // exactly as it was, rather than half-linked with no order behind it.
  const keys = new Set([...Object.keys(patch), 'shippingSuggestedOrderNumber', 'shippingCandidateOrderNumbers']);
  const prior = new Map(Array.from(keys).map(key => [
    key, { present: Object.prototype.hasOwnProperty.call(expense, key), value: expense[key] },
  ]));

  Object.assign(expense, patch);
  delete expense.shippingSuggestedOrderNumber;
  delete expense.shippingCandidateOrderNumbers;

  try {
    await saveTaxCenter({ rethrow: true });
  } catch (error) {
    prior.forEach((snapshot, key) => {
      if (snapshot.present) expense[key] = snapshot.value;
      else delete expense[key];
    });
    console.error('Postage link save failed', error);
    showToast('Could not save that link. Please try again.', 'err');
    return false;
  }

  // The tracking number belongs on the order too: that is where the customer
  // record lives and where a "where is my book" email gets answered from.
  if (tracking) await storeTrackingOnOrder(orderNumber, tracking, patch.trackingUrl || '');

  renderPostageMatchWorklist();
  screens.renderShippingAnalysisHub();
  renderTaxCenter();
  showToast(`✓ ${fmt(expense.amount || 0, expense.currency || 'CAD')} postage linked to ${orderNumber}`);
  return true;
}

/**
 * Write the tracking number onto the website order's history entry.
 *
 * Best-effort by design: the postage link is already saved by this point, so a
 * failure here must warn rather than roll the link back — the money is
 * correctly attributed either way, and only the tracking display is missing.
 */
async function storeTrackingOnOrder(orderNumber, tracking, trackingUrl) {
  const carrier = carrierFromTracking(tracking);
  const url = trackingUrl || trackingUrlFor(tracking, carrier);
  try {
    await changeOrders(orderLines(orderNumber), 'Tracking number added', (sale) => {
      sale.trackingNumber = tracking;
      if (carrier) sale.trackingCarrier = carrier;
      if (url) sale.trackingUrl = url;
      sale.shipped = true;
    });
  } catch (error) {
    console.error('Tracking save on order failed', error);
    showToast('Postage linked, but the tracking number did not save to the order', 'warn');
  }
}

/**
 * Link every receipt whose surname match is unambiguous, in one pass.
 *
 * autoMatchPostage() is deliberately strict — a confident top match, a clear
 * gap to the runner-up, and no two receipts wanting the same order — so this
 * button never has to guess. Anything it skips stays in the list.
 */
/** The receipts whose name fits a single order clearly enough to link. */
function postageNameMatches() {
  return autoMatchPostage(unlinkedPostageExpenses(), getShippingReconciliationOrders(), { takenOrderNumbers: ordersAlreadyCarryingPostage() });
}
async function autoMatchPostageReceipts({ asked = false } = {}) {
  const proposals = postageNameMatches();
  if (!proposals.length) {
    showToast('No receipts match a single order clearly enough to link on their own', 'warn');
    return;
  }

  const preview = proposals.slice(0, 6)
    .map(({ expense, match }) => `• ${match.orderName || match.orderNumber} — ${fmt(expense.amount || 0, expense.currency || 'CAD')} → ${match.orderNumber}`)
    .join('\n');
  const more = proposals.length > 6 ? `\n…and ${proposals.length - 6} more` : '';
  const accepted = asked || await confirmDialog(
    `Link ${proposals.length} postage receipt${proposals.length === 1 ? '' : 's'} to the order with the same name?\n\n${preview}${more}\n\nYou can unlink any of them afterwards.`,
    { title: 'Match postage by name', okLabel: `Link ${proposals.length}` },
  );
  if (!accepted) return;

  const applied = [];
  proposals.forEach(({ expense, match }) => {
    const snapshot = { ...expense };
    Object.assign(expense, postageLinkPatch(match.orderNumber, {
      recipientName: postageRecipientName(expense),
      trackingNumber: expense.trackingNumber || '',
      method: 'recipient-name-auto',
    }));
    applied.push({ expense, snapshot });
  });

  try {
    await saveTaxCenter({ rethrow: true });
  } catch (error) {
    applied.forEach(({ expense, snapshot }) => {
      Object.keys(expense).forEach(key => { if (!(key in snapshot)) delete expense[key]; });
      Object.assign(expense, snapshot);
    });
    console.error('Auto-match save failed', error);
    showToast('Could not save those links. Please try again.', 'err');
    return;
  }

  for (const { expense, match } of applied) {
    const tracking = normalizeTrackingNumber(expense.trackingNumber);
    if (tracking) await storeTrackingOnOrder(match.orderNumber, tracking, expense.trackingUrl || '');
  }

  renderPostageMatchWorklist();
  screens.renderShippingAnalysisHub();
  renderTaxCenter();
  showToast(`✓ Linked ${applied.length} postage receipt${applied.length === 1 ? '' : 's'} by name`);
  return applied.length;
}

async function dismissPostageExpense(key) {
  const expense = findPostageExpense(key);
  if (!expense) return;
  const hadStatus = Object.prototype.hasOwnProperty.call(expense, 'shippingMatchStatus');
  const priorStatus = expense.shippingMatchStatus;
  expense.shippingMatchStatus = 'dismissed';
  try {
    await saveTaxCenter({ rethrow: true });
  } catch (error) {
    if (hadStatus) expense.shippingMatchStatus = priorStatus;
    else delete expense.shippingMatchStatus;
    console.error('Postage dismiss failed', error);
    showToast('Could not hide that receipt. Please try again.', 'err');
    return;
  }
  renderPostageMatchWorklist();
  showToast('Receipt hidden — it stays in your Shipping & Postage ledger');
  return true;
}

/**
 * Write what a scan read onto the receipt, and refresh its row.
 *
 * Deliberately saves. Filling the inputs and leaving it there was fine for one
 * receipt the owner is looking at, but a fifteen-receipt batch that evaporates
 * on refresh is worse than not offering the batch at all. Recording a name and
 * a tracking number attributes no money — the link is still a separate,
 * deliberate act — so persisting it costs nothing and survives a closed tab.
 *
 * Returns the list of field names actually written, so the caller can report
 * what changed rather than claiming a blanket success.
 */
function applyScannedPostageFields(expense, fields) {
  const patch = mergeScannedPostageFields(expense, fields);
  const written = [];
  if (patch.recipientName) written.push('recipient');
  if (patch.trackingNumber) written.push('tracking');
  if (!written.length) return { written, patch };
  Object.assign(expense, patch);
  return { written, patch };
}

/** Push a scanned expense's stored values back into its visible inputs. */
function syncPostageRowInputs(key, expense) {
  const nameEl = $(postageRowDomId(key, 'name'));
  if (nameEl) nameEl.value = postageRecipientName(expense);
  const trackEl = $(postageRowDomId(key, 'track'));
  if (trackEl) trackEl.value = formatTrackingNumber(expense.trackingNumber || '');
  refreshPostageRowSuggestion(key);
}

/**
 * Read the recipient and tracking number off one receipt already on file.
 *
 * Fills and saves the two fields, then re-ranks the suggestion — but never
 * links. A reader that misreads "DAWSON" must cost a correction, not money
 * attributed to the wrong customer.
 */
async function scanPostageReceipt(key) {
  const expense = findPostageExpense(key);
  if (!expense) { showToast('That postage receipt was not found', 'err'); return; }
  if (!expense.receipt) { showToast('There is no receipt attached to this expense', 'warn'); return; }

  const btn = $(postageRowDomId(key, 'scan'));
  const original = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Reading…'; }

  try {
    const fields = await readShippingFieldsFromReceipt(expense.receipt);
    const snapshot = { ...expense };
    const { written } = applyScannedPostageFields(expense, fields);

    if (!written.length) {
      showToast('Could not find a recipient or tracking number on that receipt — type them in instead', 'warn', 4200);
      return;
    }
    try {
      await saveTaxCenter({ rethrow: true });
    } catch (error) {
      Object.keys(expense).forEach(key => { if (!(key in snapshot)) delete expense[key]; });
      Object.assign(expense, snapshot);
      throw error;
    }
    syncPostageRowInputs(key, expense);
    showToast(`✓ Read ${written.join(' and ')} from the receipt — check it, then link`);
  } catch (error) {
    console.error('Postage receipt scan failed', error);
    showToast(`Could not read that receipt — ${error.message || error}`, 'err', 4600);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = original; }
  }
}

// The in-flight batch, so the same button can cancel it. A stack of receipts
// is a minute or more of API calls; without a way out, a batch started by
// mistake has to be waited through or the tab closed.
let _postageBatchScan = null;

/**
 * Read a whole stack of receipts in one pass.
 *
 * Sequential rather than parallel: these are the publisher's own rate-limited
 * API credits, and fifteen simultaneous requests is how a batch gets throttled
 * into failure halfway through. Each receipt is saved as it is read, so a
 * cancel — or a failure on receipt twelve — keeps the eleven already done.
 */
async function scanAllPostageReceipts({ asked = false, only = null } = {}) {
  if (_postageBatchScan) {
    _postageBatchScan.cancelled = true;
    showToast('Stopping after the receipt being read now…');
    return;
  }
  if (!anyAiReady(TAX_CENTER.settings)) {
    showToast('Add your Gemini or OpenRouter key in Settings › AI and receipts to read receipts', 'warn', 4200);
    return;
  }

  const candidates = postageScanCandidates(unlinkedPostageExpenses()).filter(e => !only || only.includes(postageExpenseKey(e)));
  if (!candidates.length) {
    const anyUnlinked = unlinkedPostageExpenses().length;
    showToast(anyUnlinked
      ? 'Every receipt here has already been read — nothing left to scan'
      : 'No postage receipts are waiting to be matched', 'warn', 4200);
    return;
  }

  const accepted = asked || await confirmDialog(
    `Read ${candidates.length} receipt${candidates.length === 1 ? '' : 's'} and fill in the recipient and tracking number on each?\n\n`
    + 'This uses one AI read per receipt — Gemini first, then your OpenRouter backup if Gemini has run out — and takes a few seconds each. '
    + 'Nothing is linked to an order — you still confirm every match afterwards.',
    { title: 'Read all receipts', okLabel: `Read ${candidates.length}` },
  );
  if (!accepted) return;

  const batch = { cancelled: false };
  _postageBatchScan = batch;
  const btn = $('postage-match-scan-all');
  const original = btn ? btn.textContent : '';

  let read = 0;
  let blank = 0;
  const failed = [];

  try {
    for (let i = 0; i < candidates.length; i++) {
      if (batch.cancelled) break;
      const expense = candidates[i];
      const key = postageExpenseKey(expense);
      if (btn) btn.textContent = `Reading ${i + 1} of ${candidates.length}… (tap to stop)`;

      const row = document.querySelector(`.postage-match-row[data-key="${CSS.escape(key)}"]`);
      if (row) row.classList.add('is-scanning');

      try {
        const fields = await readShippingFieldsFromReceipt(expense.receipt);
        const { written } = applyScannedPostageFields(expense, fields);
        if (written.length) { read++; syncPostageRowInputs(key, expense); }
        else blank++;
      } catch (error) {
        console.error('Batch scan failed on', key, error);
        failed.push(key);
      } finally {
        if (row) row.classList.remove('is-scanning');
      }
    }

    // One save for the whole run rather than one per receipt: this is the
    // publisher's Firestore write budget, and a batch of fifteen would
    // otherwise be fifteen round trips for data that is only useful together.
    if (read) {
      try {
        await saveTaxCenter({ rethrow: true });
      } catch (error) {
        console.error('Batch scan save failed', error);
        showToast('Read the receipts, but could not save what they said. Please try again.', 'err', 4600);
        return;
      }
    }
  } finally {
    _postageBatchScan = null;
    if (btn) { btn.textContent = original; btn.disabled = false; }
  }

  renderPostageMatchWorklist();

  const parts = [];
  if (read) parts.push(`read ${read}`);
  if (blank) parts.push(`${blank} had nothing readable`);
  if (failed.length) parts.push(`${failed.length} could not be opened`);
  if (batch.cancelled) parts.push('stopped early');
  const tone = (failed.length || blank) ? 'warn' : 'ok';
  showToast(
    read
      ? `✓ Receipts ${parts.join(', ')} — check the names, then Match by name`
      : `No receipts could be read — ${parts.join(', ') || 'nothing to report'}`,
    tone,
    5200,
  );
  return { read, blank, failed: failed.length };
}

/** Add or correct a tracking number from the shipping ledger row. */
async function promptLedgerTracking(key) {
  const expense = findPostageExpense(key);
  if (!expense) { showToast('That postage receipt was not found', 'err'); return; }
  const entered = await promptDialog(
    'Type the tracking number printed on the receipt or label.',
    formatTrackingNumber(expense.trackingNumber || ''),
    { title: 'Add tracking number', okLabel: 'Save', placeholder: 'e.g. LE 055 214 725 CA' },
  );
  if (entered !== null) await savePostageTracking(expense, entered);
}

/** Keep the tracking number of one postage receipt, or take it off with ''. True once it is saved. */
async function savePostageTracking(expense, entered) {
  const tracking = normalizeTrackingNumber(entered);
  if (entered.trim() && tracking.length < 6) {
    showToast('That tracking number looks too short — check it against the receipt', 'warn');
    return false;
  }

  const snapshot = {
    trackingNumber: expense.trackingNumber, trackingCarrier: expense.trackingCarrier, trackingUrl: expense.trackingUrl,
  };
  if (tracking) {
    const patch = postageLinkPatch(expense.shippingOrderNumber || '#NONE-0', { trackingNumber: tracking });
    expense.trackingNumber = patch.trackingNumber;
    if (patch.trackingCarrier) expense.trackingCarrier = patch.trackingCarrier;
    if (patch.trackingUrl) expense.trackingUrl = patch.trackingUrl;
  } else {
    delete expense.trackingNumber; delete expense.trackingCarrier; delete expense.trackingUrl;
  }

  try {
    await saveTaxCenter({ rethrow: true });
  } catch (error) {
    Object.assign(expense, snapshot);
    console.error('Tracking save failed', error);
    showToast('Could not save the tracking number. Please try again.', 'err');
    return false;
  }
  if (tracking && expense.shippingOrderNumber) {
    await storeTrackingOnOrder(expense.shippingOrderNumber, tracking, expense.trackingUrl || '');
  }
  screens.renderShippingAnalysisHub();
  renderPostageMatchWorklist();
  showToast(tracking ? '✓ Tracking number saved' : 'Tracking number cleared');
  return true;
}

export {
  autoMatchPostageReceipts,
  dismissPostageExpense,
  linkPostageExpense,
  onPostageRecipientInput,
  postageNameMatches,
  postageOrdersFor,
  postageExpenseKey as postageKey,
  promptLedgerTracking,
  renderPostageMatchWorklist,
  savePostageLink,
  savePostageTracking,
  scanAllPostageReceipts,
  scanPostageReceipt,
  unlinkedPostageExpenses,
};
