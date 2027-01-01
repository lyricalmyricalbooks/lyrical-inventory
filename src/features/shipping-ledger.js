// The shipping ledger: one row an order, with its postage, its tracking and the
// address check that can be run on it or on all of them.
import { BOOK_LIST, states } from '../core/store.js';
import { labelRefundControlHtml } from './label-refunds.js';
import { fetchShippoAddressVerification } from './address-check.js';
import {
  addressFromOrder, addressSignature, addressValidationBlocker, countryFallbackWarning, isDeliverable,
  orderAddressPatch, persistableVerification, storedVerificationIsCurrent, verificationVerdict,
} from '../lib/address-verification.js';
import { normalizeCountryCode, REGION_LABELS } from '../lib/countries.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { confirmDialog } from '../lib/modal.js';
import {
  formatTrackingNumber, normalizeTrackingNumber, postageExpenseKey, trackingUrlFor,
} from '../lib/postage-matching.js';
import { receiptLinkTarget } from '../lib/receipt-links.js';
import { normalizeShippingOrderNumber } from '../lib/shipping-reconciliation.js';
import { now, on } from '../lib/actions.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { changeBook } from '../actions/change-book.js';
import { changeOrders } from '../actions/change-orders.js';
import { showToast } from '../lib/toast.js';
import { screens } from '../core/screens.js';
import { guessCarrier, parseCarrierInfo, parseTrackingNumber } from '../lib/postage-facts.js';
import {
  SHIP_ANALYSIS_PAGE_SIZE, passesShipAnalysisFilters, shipAnalysisCarrierFilter, shipAnalysisCurrentPage, shipAnalysisMarginFilter,
  shipAnalysisRecentlySavedOrderId, shipAnalysisRegionFilter, shipAnalysisSearchQuery, shipAnalysisWeightFilter,
} from './shipping-filters.js';

// ─── Address verification from the shipping ledger ────────────────────────
//
// The same Shippo check as the Destination card, reachable from the worklist
// where undeliverable addresses actually surface. Two differences from the
// rate-form verifier, both because a ledger row is a stored order rather than
// a scratch form:
//
//   1. The verdict is persisted on the history entry, so it survives a reload
//      and the worklist can be worked through over days rather than in one
//      sitting. persistableVerification decides what is small enough to store.
//   2. Corrections write back to the order's own shipAddr* fields, which is
//      what makes the fix stick — the rate form's copy is discarded on reload.
//
// A stored verdict is keyed to the address it was produced from, so editing an
// order silently reverts it to unverified rather than leaving a stale ✓.

/**
 * A ledger order's address, with the country resolved to the ISO code Shippo's
 * country_code enum requires.
 *
 * Orders store whatever the Gmail parser or Big Cartel gave them — "Canada",
 * "United Kingdom" — while the Destination card normalizes on the way in. That
 * asymmetry is what made the ledger verifier 422 on real orders. Every read of
 * a ledger address goes through here so the signature that is stored, the one
 * that is compared, and the one that is sent are the same string.
 */
function ledgerOrderAddress(order) {
  const address = addressFromOrder(order);
  address.country = normalizeCountryCode(address.country);
  return address;
}

/** Finds the live history entry behind a ledger row. */
function findLedgerOrder(bookId, orderIdentifier) {
  const state = states[bookId];
  if (!state || !Array.isArray(state.hist)) return null;
  return state.hist.find(h => h.id === orderIdentifier || h.num === orderIdentifier) || null;
}

/**
 * Asks Shippo about one order's address. Writes nothing.
 * @param {string} token
 * @param {any} order
 * @returns {Promise<{ skipped: boolean, blocker?: string, result?: any, verdict?: any }>}
 */
async function checkOrderAddress(token, order) {
  const address = ledgerOrderAddress(order);
  const blocker = countryFallbackWarning(order.shipCountry, address.country)
    || addressValidationBlocker(address);
  if (blocker) return { skipped: true, blocker };

  const result = await fetchShippoAddressVerification(token, address);
  return { skipped: false, result, verdict: persistableVerification(result, addressSignature(address)) };
}

/** Checks one order's address and keeps the verdict on the order. */
async function verifyOrderAddressRecord(token, order, bookId) {
  const outcome = await checkOrderAddress(token, order);
  if (!outcome.skipped) await changeBook(bookId, 'Address checked', () => { order.addrVerify = outcome.verdict; }).saved;
  return outcome;
}

async function verifyLedgerOrderAddress(bookId, orderIdentifier) {
  const token = TAX_CENTER.settings?.shippoKey || '';
  if (!token) {
    showToast('⚠️ Please configure your Shippo API Key first', 'warn');
    return;
  }
  const order = findLedgerOrder(bookId, orderIdentifier);
  if (!order) { showToast('That order could not be found', 'err'); return; }

  const cell = document.querySelector(`[data-verify-cell="${CSS.escape(`${bookId}|${orderIdentifier}`)}"]`);
  if (cell) draw(cell, '<span class="ship-verify-pill checking">Checking…</span>');

  try {
    const { skipped, blocker, result } = await verifyOrderAddressRecord(token, order, bookId);
    if (skipped) {
      showToast(`⚠️ ${order.num || 'Order'}: ${blocker}`, 'warn', 6000);
      screens.renderShippingAnalysisHub();
      return;
    }
    const verdict = verificationVerdict(result.status);
    showToast(`${verdict.icon} ${order.num || 'Order'}: ${verdict.label}`, verdict.tone, result.status === 'valid' ? 4000 : 7000);
  } catch (error) {
    console.error('Ledger address verification failed', error);
    showToast(`❌ Could not verify ${order.num || 'this order'}: ${error.message}`, 'err', 7000);
  }
  screens.renderShippingAnalysisHub();
}

/**
 * Verifies every selected row.
 *
 * Chunked rather than fired all at once: Shippo rate-limits, and a worklist
 * selection can easily be fifty orders. Failures are counted and reported
 * instead of aborting the run — one unreachable address should not cost the
 * publisher the other forty-nine verdicts.
 */
async function batchVerifyLedgerAddresses() {
  const token = TAX_CENTER.settings?.shippoKey || '';
  if (!token) {
    showToast('⚠️ Please configure your Shippo API Key first', 'warn');
    return;
  }

  const selected = Array.from(document.querySelectorAll('.ship-order-checkbox:checked'))
    .map(checkbox => {
      const [bookId, orderIdentifier] = checkbox.value.split('|');
      return { bookId, order: findLedgerOrder(bookId, orderIdentifier) };
    })
    .filter(entry => entry.order);
  if (!selected.length) { showToast('Select the orders you want to verify first', 'warn'); return; }

  const status = $('ship-analysis-batch-verify');
  const priorLabel = status?.innerHTML;
  if (status) { status.disabled = true; }

  const checked = [];
  let skipped = 0;
  let failed = 0;
  let undeliverable = 0;
  const CHUNK_SIZE = 5;

  for (let i = 0; i < selected.length; i += CHUNK_SIZE) {
    if (status) draw(status, `Verifying ${Math.min(i + CHUNK_SIZE, selected.length)}/${selected.length}…`);
    const chunk = selected.slice(i, i + CHUNK_SIZE);
    // Sequential by design: the awaits are the rate limiter.
    const outcomes = await Promise.all(chunk.map(async ({ bookId, order }) => {
      try {
        return { bookId, entry: order, ...await checkOrderAddress(token, order) };
      } catch (error) {
        console.warn(`Address verification failed for ${order.num}`, error);
        return null;
      }
    }));
    outcomes.forEach(outcome => {
      if (!outcome) { failed++; return; }
      if (outcome.skipped) { skipped++; return; }
      checked.push(outcome);
      if (!isDeliverable(outcome.result)) undeliverable++;
    });
  }

  try {
    await changeOrders(checked, 'Addresses checked', (sale, { verdict }) => { sale.addrVerify = verdict; });
  } catch (error) {
    console.error('Saving batch address verifications failed', error);
    showToast('Verified, but the results could not be saved. Please try again.', 'err');
  }

  if (status) { status.disabled = false; draw(status, priorLabel ?? '⌖ Verify addresses'); }

  const notes = [
    `Verified ${checked.length} address${checked.length === 1 ? '' : 'es'}`,
    undeliverable ? `${undeliverable} undeliverable` : '',
    skipped ? `${skipped} missing an address` : '',
    failed ? `${failed} failed` : '',
  ].filter(Boolean);
  showToast(notes.join(' · '), undeliverable || failed ? 'warn' : 'ok', 7000);
  screens.renderShippingAnalysisHub();
}

/** Applies Shippo's standardized fields to the order record itself. */
async function applyLedgerAddressCorrections(bookId, orderIdentifier, { asked = false } = {}) {
  const order = findLedgerOrder(bookId, orderIdentifier);
  const stored = order?.addrVerify;
  if (!order || !stored?.corrections?.length) {
    showToast('There are no corrections to apply for that order', 'warn');
    return;
  }
  // The verdict is only about the address it was produced from. If the order
  // was edited since, the stored corrections describe text that is no longer
  // there, and applying them would reintroduce it.
  if (!storedVerificationIsCurrent(stored, ledgerOrderAddress(order))) {
    showToast('That address changed since it was checked — verify it again', 'warn');
    screens.renderShippingAnalysisHub();
    return;
  }

  const preview = stored.corrections.map(c => `  ${c.label}: ${c.from || '—'} → ${c.to}`).join('\n');
  const accepted = asked || await confirmDialog(
    `Apply Shippo's standardized address to ${order.num || 'this order'}?\n\n${preview}`,
    { title: 'Apply address corrections', okLabel: 'Apply to order' },
  );
  if (!accepted) return;

  const patch = orderAddressPatch(stored.corrections);
  try {
    await changeBook(bookId, 'Address corrected', () => {
      Object.assign(order, patch);
      // The address now matches what Shippo recommended, so the verdict is re-pinned
      // to it and the corrections are spent rather than offered again.
      order.addrVerify = {
        ...stored,
        signature: addressSignature(ledgerOrderAddress(order)),
        corrections: [],
      };
    }).saved;
  } catch (error) {
    console.error('Saving corrected order address failed', error);
    showToast('Could not save the corrected address. Please try again.', 'err');
    return;
  }
  screens.renderHist();
  screens.renderShippingAnalysisHub();
  showToast(`✓ Updated ${Object.keys(patch).length} field${Object.keys(patch).length === 1 ? '' : 's'} on ${order.num || 'the order'}`);
  return true;
}

/** The verify affordance for one ledger row: button, verdict pill, or both. */
function renderLedgerVerifyCell(order) {
  const key = `${order.bookId}|${order.id || order.num}`;
  const args = [String(order.bookId), String(order.id || order.num)];
  const stored = order.addrVerify;
  const address = ledgerOrderAddress(order);
  const current = storedVerificationIsCurrent(stored, address);
  // aria-label as well as title: the re-check control is a bare ↻ glyph, which
  // a screen reader would otherwise announce as nothing useful.
  const verifyBtn = (label, title) =>
    `<button type="button" class="ship-verify-mini" ${on.click('verifyLedgerOrderAddress', ...args)} title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}">${escapeHtml(label)}</button>`;

  // Always inside .ship-verify-cell: the Recipient cell styles bare <span>s as
  // truncating block lines, which would flatten a pill into an ellipsised row.
  if (order.localPickup) {
    return `<div class="ship-verify-cell" data-verify-cell="${escapeHtml(key)}"><span class="ship-verify-pill none" title="Collected in person — no address needed">Local pick-up</span></div>`;
  }
  if (!address.street1) {
    return `<div class="ship-verify-cell" data-verify-cell="${escapeHtml(key)}"><span class="ship-verify-pill none" title="This order has no street address to check">No address</span></div>`;
  }

  let body;
  if (!stored || !current) {
    body = verifyBtn(
      stored ? '⌖ Re-verify address' : '⌖ Verify address',
      stored ? 'The address changed since it was last checked' : 'Check this address with Shippo',
    );
  } else {
    const verdict = verificationVerdict(stored.status);
    const tone = { ok: 'ok', warn: 'warn', err: 'err' }[verdict.tone] || 'warn';
    const reasons = (stored.reasons || []).map(reason => reason.description).join(' · ');
    const pill = `<span class="ship-verify-pill ${tone}" title="${escapeHtml(reasons || verdict.summary)}">${escapeHtml(verdict.icon)} ${escapeHtml(verdict.label)}</span>`;
    const fixBtn = stored.corrections?.length
      ? `<button type="button" class="ship-verify-mini fix" ${on.click('applyLedgerAddressCorrections', ...args)} aria-label="Apply ${stored.corrections.length} address correction${stored.corrections.length === 1 ? '' : 's'}" title="${escapeHtml(stored.corrections.map(c => `${c.label}: ${c.from || '—'} → ${c.to}`).join('\n'))}">Fix ${stored.corrections.length}</button>`
      : '';
    body = `${pill}${fixBtn}${verifyBtn('↻', 'Check this address with Shippo again')}`;
  }
  return `<div class="ship-verify-cell" data-verify-cell="${escapeHtml(key)}">${body}</div>`;
}

function buildShippingLedgerHtml(allOrders, shippoExpenses) {
  // Index matched postage by order number and books by id once, so the
  // filters and rows below don't rescan every expense (a regex each) and
  // every book for each order. Buckets keep the expenses' original order and
  // the first book with an id wins, exactly as the old filter()/find() did.
  const matchedByOrder = new Map();
  const { linkedExpensesFor, bookFor, totalOrders, totalPages, currentPage, startIndex, endIndex, paginatedOrders } = pageOfOrders(allOrders, shippoExpenses, matchedByOrder);

  let ledgerRowsHtml = '';
  paginatedOrders.forEach(o => {
    const orderNumber = normalizeShippingOrderNumber(o.num);
    const linked = linkedExpensesFor(orderNumber);

    const isLinked = linked.length > 0;

    // Find if there's a suggested match
    const { suggested, isSuggested, postageCostCAD, margin, marginClass, status } = rowStanding({ o, orderNumber, linked, isLinked });

    const book = bookFor(o.bookId);
    const isSavedSuccess = (o.id === shipAnalysisRecentlySavedOrderId || o.num === shipAnalysisRecentlySavedOrderId);

    const { linkBtn, trackingLinkHtml, expenseRefHtml, actionBtn } = rowControls({ o, linked, isLinked, suggested, isSuggested });

    const checkboxHtml = !o.excludeFromShipping
      ? `<label class="ship-check-hit"><input type="checkbox" class="ship-order-checkbox" value="${escapeHtml(o.bookId + '|' + (o.id || o.num))}" aria-label="Select order ${escapeHtml(o.num)}" ${on.change('updateShipAnalysisBatchActionUI')} /></label>`
      : '';

    ledgerRowsHtml += `
      <tr id="shipping-ledger-row-${escapeHtml(o.num)}" class="shipping-pnl-ledger-row ${status.className}">
        <td style="text-align: center; vertical-align: middle;">${checkboxHtml}</td>
        <td class="shipping-pnl-order" data-label="Order">${escapeHtml(o.num)}</td>
        <td class="shipping-pnl-recipient" data-label="Recipient">
          <strong>${escapeHtml(o.shipName || o.name || 'Anonymous')}</strong>
          <span>${escapeHtml(book?.title || 'Unknown book')} (qty: ${o.qty || 1})</span>
          ${renderLedgerVerifyCell(o)}
        </td>
        <td data-label="Status">
          <div style="display:flex; flex-direction:column; gap:4px; align-items:flex-start;">
            <span class="shipping-pnl-status ${status.className}">${escapeHtml(status.label)}</span>
            ${linkBtn}
          </div>
        </td>
        <td class="shipping-pnl-money" data-label="Customer paid">
          <div style="display:flex; align-items:center; justify-content:flex-end; gap:6px;">
            ${o.manualShippingPaid ? `<button class="btn sm ghost" ${on.click('unlinkManualShippingPaid', String(o.bookId), String(o.id || o.num))} title="Clear manual override" aria-label="Clear manual shipping override" style="padding:0 4px; font-size:12.5px; opacity:0.6; min-width: unset; height: auto;">✕</button>` : ''}
            <input type="number" inputmode="decimal" step="0.01" min="0"
              class="inline-postage-input"
              value="${(Number(o.shippingPaid) || 0).toFixed(2)}"
              data-book-id="${escapeHtml(o.bookId)}"
              data-order-id="${escapeHtml(o.id || o.num)}"
              ${on.change('onInlineShippingPaidChange', now('this'))}
            />
            <span style="font-size:12.5px; color: var(--os-muted); font-weight: 600;">CAD</span>
          </div>
        </td>
        <td class="shipping-pnl-money" data-label="Postage">
          <div style="display:flex; align-items:center; justify-content:flex-end; gap:6px;">
            <input type="number" inputmode="decimal" step="0.01" min="0"
              class="inline-postage-input ${isSavedSuccess ? 'saved-success' : ''}"
              value="${postageCostCAD.toFixed(2)}"
              data-book-id="${escapeHtml(o.bookId)}"
              data-order-id="${escapeHtml(o.id || o.num)}"
              ${on.change('onInlinePostageChange', now('this'))}
            />
            <span style="font-size:12.5px; color: var(--os-muted); font-weight: 600;">CAD</span>
          </div>
        </td>
        <td class="shipping-pnl-money ${marginClass}" data-label="Margin">
          <strong>${margin >= 0 ? '+' : ''}${margin.toFixed(2)} CAD</strong>
        </td>
        <td class="shipping-pnl-reference" data-label="Shippo reference">
          ${expenseRefHtml}
          ${actionBtn}
        </td>
        <td class="shipping-pnl-tracking" data-label="Tracking">
          ${trackingLinkHtml}
        </td>
      </tr>
    `;
  });

  const paginationHtml = paginationFor({ totalOrders, totalPages, currentPage, startIndex, endIndex });

  const ledgerTableHtml = ledgerRowsHtml
    ? `
      <div class="shipping-pnl-table-wrap">
        <div id="ship-analysis-batch-actions" style="display:none; padding:8px 12px; background:var(--os-tile); border-bottom:1px solid var(--os-hair); align-items:center; justify-content:space-between; gap:12px;">
          <span style="font-size:13px; font-weight:600; color:var(--os-ink);"><span id="ship-analysis-batch-count">0</span> orders selected</span>
          <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
            <button class="btn sm" id="ship-analysis-batch-verify" ${on.click('batchVerifyLedgerAddresses')} title="Check every selected address with Shippo">⌖ Verify addresses</button>
            <button class="btn sm ghost" ${on.click('batchDismissShippingAnalysisOrders')} style="color:var(--os-muted); border:1px solid var(--os-hair);">✕ Leave the chosen ones out</button>
          </div>
        </div>
        <table class="shipping-pnl-ledger-table">
          <thead>
            <tr>
              <th style="width: 40px; text-align: center;"><label class="ship-check-hit"><input type="checkbox" id="selectAllShipOrders" aria-label="Select all orders" ${on.change('toggleAllShipAnalysisOrders', now('checked'))} /></label></th>
              <th>Order</th>
              <th>Recipient</th>
              <th>Status</th>
              <th>Customer paid</th>
              <th>Postage</th>
              <th>Margin</th>
              <th>Shippo reference</th>
              <th>Tracking</th>
            </tr>
          </thead>
          <tbody>
            ${ledgerRowsHtml}
          </tbody>
        </table>
      </div>
      ${paginationHtml}
    `
    : `<div class="shipping-pnl-empty">No direct website orders are available for shipping analysis yet.</div>`;

  const hasActiveFilters = (shipAnalysisCarrierFilter !== 'all' || shipAnalysisRegionFilter !== 'all' || shipAnalysisWeightFilter !== 'all');
  const activeFiltersBannerHtml = activeFiltersBanner(hasActiveFilters);


  return { ledgerTableHtml, activeFiltersBannerHtml };
}

/** The orders that pass the filters, and the page of them to show. */
function pageOfOrders(allOrders, shippoExpenses, matchedByOrder) {
  for (const e of shippoExpenses) {
    if (e.shippingMatchStatus !== 'matched') continue;
    const key = normalizeShippingOrderNumber(e.shippingOrderNumber);
    if (!key) continue;
    const bucket = matchedByOrder.get(key);
    if (bucket) bucket.push(e); else matchedByOrder.set(key, [e]);
  }
  const linkedExpensesFor = (orderNumber) => (orderNumber && matchedByOrder.get(orderNumber)) || [];
  const booksById = new Map();
  for (const b of BOOK_LIST) if (!booksById.has(b.id)) booksById.set(b.id, b);
  const bookFor = (id) => booksById.get(id);
  // ── 5. Side-by-Side Shipping Ledger Pagination ──
  // Apply all interactive filters before pagination
  const filteredLedgerOrders = allOrders.filter(o => {
    if (shipAnalysisMarginFilter === 'dismissed') return o.excludeFromShipping === true;
    if (o.excludeFromShipping) return false;

    return passesShipAnalysisFilters(o, linkedExpensesFor, bookFor);
  }).filter(o => {
    if (!shipAnalysisSearchQuery) return true;
    const orderNum = String(o.num || '').toLowerCase();
    const name = String(o.shipName || o.name || '').toLowerCase();
    return orderNum.includes(shipAnalysisSearchQuery) || name.includes(shipAnalysisSearchQuery);
  });

  const totalOrders = filteredLedgerOrders.length;
  const totalPages = Math.ceil(totalOrders / SHIP_ANALYSIS_PAGE_SIZE) || 1;
  const currentPage = Math.min(shipAnalysisCurrentPage, totalPages);
  const startIndex = (currentPage - 1) * SHIP_ANALYSIS_PAGE_SIZE;
  const endIndex = Math.min(startIndex + SHIP_ANALYSIS_PAGE_SIZE, totalOrders);
  const paginatedOrders = filteredLedgerOrders.slice(startIndex, endIndex);
  return { linkedExpensesFor, bookFor, totalOrders, totalPages, currentPage, startIndex, endIndex, paginatedOrders };
}

/** How one order stands: linked, suggested, and what it made or lost. */
function rowStanding({ o, orderNumber, linked, isLinked }) {
  const suggested = orderNumber ? (TAX_CENTER.businessExpenses || []).filter(e =>
    String(e?.ref || '').startsWith('shippo:') &&
    e.shippingMatchStatus !== 'matched' &&
    normalizeShippingOrderNumber(e.shippingOrderNumber) === orderNumber
  ) : [];
  const isSuggested = suggested.length > 0;

  const postageCostCAD = o.manualPostagePaid
    ? (Number(o.postagePaid) || 0)
    : linked.reduce((sum, e) => sum + (Number(e.baseAmount) || Number(e.amount) || 0), 0);

  const customerPaidBase = (Number(o.shippingPaid) || 0);
  const margin = customerPaidBase - postageCostCAD;

  const isUndercharged = isLinked && (margin < 0);
  const marginClass = margin >= 0 ? 'positive' : 'negative';

  const status = o.excludeFromShipping
    ? { label: 'Dismissed', className: 'neutral' }
    : o.localPickup
      ? { label: 'Local pick-up', className: 'matched' }
    : o.manualPostagePaid
      ? { label: 'Manual', className: 'matched' }
      : (!isLinked && !isSuggested
        ? { label: 'Needs link', className: 'needs-link' }
        : isSuggested
          ? { label: 'Suggested', className: 'suggested' }
          : isUndercharged
            ? { label: 'Undercharged', className: 'undercharged' }
            : { label: 'Matched', className: 'matched' });
  return { suggested, isSuggested, postageCostCAD, margin, marginClass, status };
}

/** The buttons and links on one order's row. */
function rowControls({ o, linked, isLinked, suggested, isSuggested }) {
  let linkBtn = '';
  let trackingLinkHtml = '';
  let expenseRefHtml = '';

  if (linked.length > 0) {
    const primary = linked[0];
    const parsedCarrier = parseCarrierInfo(primary.desc).provider;
    // A tracking number stored on the expense wins over one scraped out of
    // the description: the stored one was typed off the receipt or read from
    // the label, while the scrape is a guess at a "#…" in free text.
    const tracking = normalizeTrackingNumber(primary.trackingNumber)
      || parseTrackingNumber(primary.desc)
      || normalizeTrackingNumber(o.trackingNumber)
      || '';
    const carrier = primary.trackingCarrier || guessCarrier(tracking, primary.trackingUrl, parsedCarrier);
    const url = primary.trackingUrl || trackingUrlFor(tracking, carrier) || '';
    const refLabel = String(primary.ref || '').replace(/^shippo:/, '') || 'No reference';

    // `local://…` is a path into the connected folder, not a URL. Rendering
    // it as an href produced a link that looked ordinary and did nothing at
    // all when clicked — which is every counter receipt, since those are
    // saved to the folder rather than to a carrier's website.
    const refTarget = receiptLinkTarget(primary.receipt);
    const refLink = refTarget.kind === 'local'
      ? `<button type="button" class="shipping-pnl-tracking-link as-link" ${on.click('viewLocalReceipt', String(refTarget.path))} title="Open the receipt saved in your folder">${escapeHtml(refLabel)}</button>`
      : refTarget.kind === 'url'
        ? `<a href="${escapeHtml(refTarget.href)}" target="_blank" rel="noopener" class="shipping-pnl-tracking-link" title="Open the label or receipt">${escapeHtml(refLabel)}</a>`
        : `<div style="font-weight:600; color:var(--os-ink);">${escapeHtml(refLabel)}</div>`;

    expenseRefHtml = `
        ${refLink}
        <div style="font-size:12.5px; color:var(--os-muted); margin-top:2px;">
          ${escapeHtml(primary.desc || 'Postage')}
        </div>`;

    if (tracking) {
      const shown = formatTrackingNumber(tracking) || tracking;
      trackingLinkHtml = url
        ? `<a href="${escapeHtml(url)}" target="_blank" class="shipping-pnl-tracking-link">${escapeHtml(carrier || 'Tracking')}: ${escapeHtml(shown)}</a>`
        : `${escapeHtml(carrier || 'Tracking')}: ${escapeHtml(shown)}`;
    } else {
      // Actionable rather than a dead dash: this is the one place the owner
      // can put the number in, and every other row already offers it.
      trackingLinkHtml = `<button class="btn sm ghost" style="font-size:12.5px; padding:3px 8px;" ${on.click('promptLedgerTracking', String(postageExpenseKey(primary)))}>+ Add tracking</button>`;
    }
  } else if (o.localPickup) {
    expenseRefHtml = `<span style="color:var(--os-muted); font-style:italic;" title="${o.autoLocalPickup ? `Recognised from the checkout option “${escapeHtml(o.shippingMethod)}”` : 'Marked as picked up'}">Picked up in person${o.autoLocalPickup ? ' · from checkout' : ''}</span>`;
    trackingLinkHtml = `<span style="color:var(--os-muted); font-style:italic;">—</span>`;
  } else {
    expenseRefHtml = `<span style="color:var(--os-muted); font-style:italic;">Unlinked</span>`;
    trackingLinkHtml = `<span style="color:var(--os-muted); font-style:italic;">—</span>`;

    if (isSuggested) {
      const suggestedItem = suggested[0];
      linkBtn = `
          <button class="btn sm" ${on.click('confirmSuggestedShippoLink', String(o.num), String(postageExpenseKey(suggestedItem)))} style="font-size:12.5px; padding:3px 8px; background:var(--os-text-good); border-color:var(--os-text-good); color:var(--os-on-ink);">
            Confirm Match
          </button>`;
    }
  }

  let actionBtn = '';
  if (!o.excludeFromShipping && !isLinked && !isSuggested && !o.localPickup) {
    actionBtn = `
        <div style="margin-top:6px; display:flex; gap:4px; align-items:center; flex-wrap:wrap;">
          <button class="btn sm" ${on.click('openManualShippoLinkModal', String(o.num))} style="font-size:12.5px; padding:3px 8px;">Link</button>
          <button class="btn sm ghost" ${on.click('markShippingOrderLocalPickup', String(o.bookId), String(o.id || o.num))} style="font-size:12.5px; padding:3px 8px; min-width:unset;" title="The customer collected this in person — no postage to link">Pick-up</button>
          <button class="btn sm ghost" ${on.click('dismissShippingAnalysisOrder', String(o.bookId), String(o.id || o.num))} style="font-size:12.5px; padding:3px 8px; color:var(--os-muted); min-width:unset;" title="Dismiss order from calculations">✕ Dismiss</button>
        </div>`;
  } else if (isLinked || o.manualPostagePaid) {
    const mainBtn = o.localPickup
      ? `<button class="btn sm ghost" ${on.click('unmarkShippingOrderLocalPickup', String(o.bookId), String(o.id || o.num))} style="font-size:12.5px; padding:3px 8px; opacity:0.7;" title="This order was shipped after all">Not pick-up</button>`
      : o.manualPostagePaid
      ? `<button class="btn sm ghost" ${on.click('unlinkManualPostage', String(o.bookId), String(o.id || o.num))} style="font-size:12.5px; padding:3px 8px; opacity:0.7;">Clear manual</button>`
      : `<button class="btn sm ghost" ${on.click('unlinkShippoExpense', String(postageExpenseKey(linked[0])))} style="font-size:12.5px; padding:3px 8px; opacity:0.7;">Unlink</button>`;
    const refundHtml = (!o.localPickup && !o.manualPostagePaid) ? labelRefundControlHtml(linked[0]) : '';
    actionBtn = `
        <div style="margin-top:6px; display:flex; gap:4px; align-items:center; flex-wrap:wrap;">
          ${mainBtn}
          ${refundHtml}
          <button class="btn sm ghost" ${on.click('dismissShippingAnalysisOrder', String(o.bookId), String(o.id || o.num))} style="font-size:12.5px; padding:3px 8px; color:var(--os-muted); min-width:unset;" title="Dismiss order from calculations">✕ Dismiss</button>
        </div>`;
  }
  return { linkBtn, trackingLinkHtml, expenseRefHtml, actionBtn };
}

/** Previous and next. */
function paginationFor({ totalOrders, totalPages, currentPage, startIndex, endIndex }) {
  let paginationHtml = '';
  if (totalPages > 1) {
    let pageButtons = '';
    const maxVisible = 5;
    let startPage = Math.max(1, currentPage - Math.floor(maxVisible / 2));
    let endPage = Math.min(totalPages, startPage + maxVisible - 1);
    if (endPage - startPage + 1 < maxVisible) {
      startPage = Math.max(1, endPage - maxVisible + 1);
    }
    for (let p = startPage; p <= endPage; p++) {
      pageButtons += `
        <button class="btn sm ${p === currentPage ? 'primary' : 'ghost'}"
                ${on.click('changeShipAnalysisPage', p)}
                style="min-width:32px; padding:4px 8px;">${p}</button>
      `;
    }

    paginationHtml = `
      <div style="display:flex; align-items:center; justify-content:space-between; padding:12px 16px; border-top:1px solid var(--os-hair); font-size:13px; color:var(--os-muted); flex-wrap:wrap; gap:12px;">
        <div>Showing ${startIndex + 1} - ${endIndex} of ${totalOrders} orders</div>
        <div style="display:flex; gap:4px; align-items:center;">
          <button class="btn sm" ${on.click('changeShipAnalysisPage', currentPage - 1)} ${currentPage === 1 ? 'disabled' : ''}>Prev</button>
          ${pageButtons}
          <button class="btn sm" ${on.click('changeShipAnalysisPage', currentPage + 1)} ${currentPage === totalPages ? 'disabled' : ''}>Next</button>
        </div>
      </div>
    `;
  }
  return paginationHtml;
}

/** Which filters are on, with a way to clear them. */
function activeFiltersBanner(hasActiveFilters) {
  let activeFiltersBannerHtml = '';
  if (hasActiveFilters) {
    let filterBadges = '';
    if (shipAnalysisCarrierFilter !== 'all') {
      filterBadges += `
        <span class="shipping-filter-badge">
          Carrier: ${escapeHtml(shipAnalysisCarrierFilter)}
          <span class="shipping-filter-badge-close" ${on.click('toggleShipAnalysisCarrierFilter', String(shipAnalysisCarrierFilter))} title="Remove filter">✕</span>
        </span>
      `;
    }
    if (shipAnalysisRegionFilter !== 'all') {
      filterBadges += `
        <span class="shipping-filter-badge">
          Region: ${REGION_LABELS[shipAnalysisRegionFilter] || shipAnalysisRegionFilter}
          <span class="shipping-filter-badge-close" ${on.click('toggleShipAnalysisRegionFilter', String(shipAnalysisRegionFilter))} title="Remove filter">✕</span>
        </span>
      `;
    }
    if (shipAnalysisWeightFilter !== 'all') {
      filterBadges += `
        <span class="shipping-filter-badge">
          Weight: ${escapeHtml(shipAnalysisWeightFilter)}
          <span class="shipping-filter-badge-close" ${on.click('toggleShipAnalysisWeightFilter', String(shipAnalysisWeightFilter))} title="Remove filter">✕</span>
        </span>
      `;
    }

    activeFiltersBannerHtml = `
      <div class="shipping-active-filters-bar">
        <span class="shipping-active-filters-label">Active Drill-down:</span>
        <div class="shipping-active-filters-badges">
          ${filterBadges}
        </div>
        <button class="btn sm ghost" ${on.click('clearAllShipAnalysisFilters')} style="color:var(--os-text-bad); font-size:12.5px; padding:2px 8px; border:1px solid var(--os-text-bad); border-radius:var(--os-r-field); background:transparent; font-weight:600; cursor:pointer; display:inline-flex; align-items:center; gap:4px; margin-left:auto;">
          ✕ Clear All
        </button>
      </div>
    `;
  }
  return activeFiltersBannerHtml;
}

export {
  applyLedgerAddressCorrections,
  batchVerifyLedgerAddresses,
  buildShippingLedgerHtml,
  ledgerOrderAddress,
  renderLedgerVerifyCell,
  verifyLedgerOrderAddress,
  verifyOrderAddressRecord,
};
