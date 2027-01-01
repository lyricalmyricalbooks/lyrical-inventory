// Several orders in one pass: check the addresses, price each box, buy the labels
// and print them together.
import { BOOKS, states } from '../core/store.js';
import { onShippoDestCountryChange } from './customs.js';
import { ledgerOrderAddress, verifyOrderAddressRecord } from './shipping-ledger.js';
import { getFallbackShippingPhone } from './shipping-orders.js';
import { resolveBookPresetSpecs } from './parcel-size.js';
import {
  _shippoDestMasterList, hiddenQueueOrders, localPickupOrderNumbers, renderCustomShippoDestPicker,
  selectShippoDestCustomItem,
} from './ship-queue.js';
import { renderShippingWalkthroughSteps, savedShippingOrigin } from './shipping-form.js';
import { findOrderAcrossBooks, purchaseShippoRate } from './shippo-labels.js';
import { renderShippoRateReadiness } from './shippo-rates.js';
import { countryFallbackWarning } from '../lib/address-verification.js';
import {
  addressVerdictBlocker, BATCH_LOOKBACK_DAYS, batchCustomsDeclaration, buildLabelPrintPage, describeBatchTotal,
  isBatchCandidate, originBlocker, pickCheapestRate, preflightBlocker, printWhenLoaded, scaledParcel,
} from '../lib/batch-shipping.js';
import { findExistingLabel } from '../lib/carriers/label-duplicate-guard.js';
import { pendingShippoPurchases } from '../lib/carriers/shippo-recovery.js';
import { SHIPPO_RATE_MAX_AGE_MS, toShippoParcel } from '../lib/carriers/shippo-rules.js';
import { escapeHtml } from '../lib/html.js';
import { closeM, confirmDialog, openM } from '../lib/modal.js';
import { describeParcelPlan, orderParcelPlan, parcelLinesFromLedgerEntry } from '../lib/order-parcel-prefill.js';
import { normalizeShippingOrderNumber } from '../lib/shipping-reconciliation.js';
import { isShippoTestKey, isWebsiteFulfilled } from '../lib/website-link.js';
import { now, on } from '../lib/actions.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { normalizeCountryCode } from '../lib/countries.js';
import { saveState } from '../core/book-saves.js';
import { showToast } from '../lib/toast.js';

// ── BATCH SHIPPING ───────────────────────────────────────────────────────
// Several orders, one pass: check each address with Shippo, size each box from
// the catalogue, take the cheapest rate, and only then — after one clear
// confirmation showing the total — buy the labels. Anything the checks cannot
// vouch for is held back with the reason, to be done in the normal form.
// The rules live in lib/batch-shipping.js; this is the network and the dialog.

let _batch = { phase: 'idle', rows: [] };

function allOrderHistory() {
  return Object.values(states).flatMap(state => (Array.isArray(state?.hist) ? state.hist : []));
}

function batchRowPlace(entry) {
  return [entry.shipCity, entry.shipProvince, entry.shipCountry].filter(Boolean).join(', ');
}

/** Every order that is waiting to be sent, oldest first, once each. */
function batchCandidates() {
  const now = new Date();
  const rows = [];
  const hiddenOrders = hiddenQueueOrders();
  const pickupOrders = localPickupOrderNumbers();
  Object.entries(states).forEach(([bookId, state]) => {
    (state?.hist || []).forEach(entry => {
      if (!isBatchCandidate(entry, now, { hidden: hiddenOrders, includeWebsite: true })) return;
      if (pickupOrders.has(normalizeShippingOrderNumber(entry.num))) return;
      // Packed on the website as a rule, so listed for the odd time its postage
      // is bought here — but never ticked for you.
      const website = isWebsiteFulfilled(entry);
      rows.push({
        bookId,
        entry,
        orderNumber: normalizeShippingOrderNumber(entry.num),
        website,
        selected: !website,
        status: 'waiting',
        reason: '',
        rate: null,
        plan: null,
      });
    });
  });
  // One sale can be filed under two books (a mixed order); one label covers it.
  // The batch plans a parcel from one row, so an order filed under several
  // titles is flagged and held for the full form rather than bought part-sized.
  const rowsPerOrder = new Map();
  rows.forEach(row => rowsPerOrder.set(row.orderNumber, (rowsPerOrder.get(row.orderNumber) || 0) + 1));
  rows.forEach(row => { row.multiTitle = rowsPerOrder.get(row.orderNumber) > 1; });
  // ⚡ Bolt Optimization: read each sale's date once, not twice per comparison
  // (the sort used to build two Date objects on every one of its n·log n steps).
  const timeOf = new Map(rows.map(row => [row, new Date(row.entry.date || 0).getTime()]));
  const seen = new Set();
  return rows
    .sort((a, b) => timeOf.get(a) - timeOf.get(b))
    .filter(row => (seen.has(row.orderNumber) ? false : seen.add(row.orderNumber)));
}

function openBatchShipping() {
  if (!TAX_CENTER.settings?.shippoKey) {
    showToast('⚠️ Please configure your Shippo API Key first', 'warn');
    return;
  }
  if (_batch.phase === 'checking' || _batch.phase === 'buying') {
    openM('batch-ship');
    return;
  }
  _batch = { phase: 'idle', rows: batchCandidates() };
  renderBatchShipping();
  openM('batch-ship');
}

const BATCH_STATUS_PILLS = {
  waiting: '<span class="pill gray">● Not checked</span>',
  checking: '<span class="pill blue">● Checking…</span>',
  ready: '<span class="pill green">✓ Ready</span>',
  held: '<span class="pill amber">● Do by hand</span>',
  buying: '<span class="pill blue">● Buying…</span>',
  bought: '<span class="pill green">✓ Label bought</span>',
  failed: '<span class="pill red">✕ Not bought</span>',
};

function renderBatchShipping() {
  const body = $('batch-ship-body');
  const footer = $('batch-ship-footer');
  if (!body || !footer) return;
  const { rows, phase } = _batch;

  if (!rows.length) {
    body.innerHTML = `<div class="empty-state"><div class="e-icon">📦</div>No orders are waiting to ship. Orders from the last ${BATCH_LOOKBACK_DAYS} days that aren't marked shipped will show up here.</div>`;
    footer.innerHTML = `<button class="btn" type="button" ${on.click('attemptCloseModal', 'batch-ship')}>Close</button>`;
    return;
  }

  const locked = phase === 'checking' || phase === 'buying';
  const canTick = row => (phase === 'idle' && row.status === 'waiting') || (phase === 'review' && row.status === 'ready');
  const rowHtml = rows.map((row, i) => {
    const { entry } = row;
    const tickable = canTick(row) && !locked;
    const price = row.rate
      ? `${escapeHtml(row.rate.provider)} ${escapeHtml(row.rate.servicelevel?.name || '')}<br><strong>$${parseFloat(row.rate.amount).toFixed(2)} ${escapeHtml(row.rate.currency || '')}</strong>`
      : '<span style="color:var(--os-muted);">—</span>';
    let action = '';
    if (row.status === 'held' || row.status === 'failed') {
      action = `<button class="btn sm ink" type="button" ${on.click('openBatchRowInForm', i)}>Open in form</button>`;
    } else if (row.status === 'bought' && row.labelUrl) {
      action = `<a class="btn sm gold" href="${escapeHtml(row.labelUrl)}" target="_blank" rel="noopener">Print label</a>`
        + (row.transactionId ? ` <button class="btn sm ghost" type="button" ${on.click('requestLabelRefund', `shippo:${row.transactionId}`)} title="Cancel this label and get the postage back">↩ Refund</button>` : '');
    }
    return `<tr>
      <td><input type="checkbox" aria-label="Include order ${escapeHtml(row.orderNumber)}" ${row.selected && (tickable || row.status === 'bought' || row.status === 'buying') ? 'checked' : ''} ${tickable ? '' : 'disabled'} ${on.change('toggleBatchRow', i, now('checked'))} style="width:20px;height:20px;"></td>
      <td><strong>${escapeHtml(row.orderNumber)}</strong> · ${escapeHtml(entry.shipName || '')}${row.website ? ' <span class="chip-status sm gray" title="Packed on the website as a rule — tick it only if you are buying its postage here">Website order</span>' : ''}<br><span style="color:var(--os-muted);font-size:13px;">${escapeHtml(batchRowPlace(entry))}</span></td>
      <td>${BATCH_STATUS_PILLS[row.status] || ''}${row.reason ? `<div style="font-size:13px;color:var(--os-second);margin-top:4px;line-height:1.4;">${escapeHtml(row.reason)}</div>` : ''}${row.tracking ? `<div style="font-size:13px;margin-top:4px;">Tracking ${escapeHtml(row.tracking)}</div>` : ''}</td>
      <td class="r" style="font-family:inherit;">${price}</td>
      <td>${action}</td>
    </tr>`;
  }).join('');

  const intro = {
    idle: 'Untick anything you don’t want to send yet, then press <strong>Check orders</strong>. Nothing is bought at this step — the app checks each address with Shippo, works out the box from your catalogue, and finds the cheapest rate.',
    checking: 'Checking each order… nothing is being bought.',
    review: 'Only orders that passed every check can be bought here. Anything marked <strong>Do by hand</strong> needs a person to look at it first — open it in the normal form.',
    buying: 'Buying labels one at a time. Keep this window open.',
    done: 'Done. Print each label from its row — they’re also saved with the expense in your Tax Centre.',
  }[phase];

  const tickableRows = rows.filter(canTick);
  const allTicked = tickableRows.length > 0 && tickableRows.every(r => r.selected);
  body.innerHTML = `<p style="margin:0 0 12px;line-height:1.5;">${intro}</p>
    <div style="overflow-x:auto;"><table class="tbl"><thead><tr><th><input type="checkbox" id="batch-select-all-cb" aria-label="Select all orders" ${allTicked ? 'checked' : ''} ${tickableRows.length ? '' : 'disabled'} style="width:18px;height:18px;"></th><th>Order</th><th>Check</th><th class="r">Cheapest</th><th></th></tr></thead><tbody>${rowHtml}</tbody></table></div>`;
  const selectAllCb = $('batch-select-all-cb');
  if (selectAllCb) {
    selectAllCb.addEventListener('change', (e) => toggleAllBatchRows(e.target.checked));
  }

  const picked = rows.filter(r => r.selected && canTick(r));
  if (phase === 'idle') {
    footer.innerHTML = `<button class="btn" type="button" ${on.click('attemptCloseModal', 'batch-ship')}>Cancel</button>
      <button class="btn gold" type="button" ${picked.length ? '' : 'disabled'} ${on.click('checkBatchOrders')}>Check ${picked.length} order${picked.length === 1 ? '' : 's'}</button>`;
  } else if (phase === 'review') {
    footer.innerHTML = `<button class="btn" type="button" ${on.click('attemptCloseModal', 'batch-ship')}>Not now</button>
      <button class="btn gold" type="button" ${picked.length ? '' : 'disabled'} ${on.click('buyBatchLabels')}>Buy ${picked.length} label${picked.length === 1 ? '' : 's'} · ${escapeHtml(describeBatchTotal(picked))}</button>`;
  } else if (phase === 'done') {
    const printable = rows.filter(r => r.status === 'bought' && r.labelUrl).length;
    footer.innerHTML = `<button class="btn" type="button" ${on.click('attemptCloseModal', 'batch-ship')}>Close</button>`
      + (printable ? `<button class="btn gold" type="button" ${on.click('printBatchLabels')}><span aria-hidden="true">🖨️</span> Print all ${printable} label${printable === 1 ? '' : 's'}</button>` : '');
  } else {
    footer.innerHTML = `<button class="btn" type="button" disabled>${phase === 'buying' ? 'Buying…' : 'Checking…'}</button>`;
  }
}

function toggleBatchRow(index, checked) {
  const row = _batch.rows[index];
  if (!row) return;
  row.selected = !!checked;
  renderBatchShipping();
}

function toggleAllBatchRows(checked) {
  const canTick = r => r.status === 'waiting' || r.status === 'ready';
  for (const row of _batch.rows) {
    if (canTick(row)) row.selected = !!checked;
  }
  renderBatchShipping();
}

function batchHold(row, reason) {
  row.status = 'held';
  row.reason = reason;
  row.selected = false;
}

async function fetchBatchRates(shippoKey, origin, row, address) {
  const { specs } = resolveBookPresetSpecs(BOOKS[row.plan.presetBookId]);
  const parcel = scaledParcel(specs, row.plan.totalQty);
  const originCountry = normalizeCountryCode(origin.country || 'CA') || 'CA';
  const payload = {
    address_from: { ...origin, country: originCountry },
    address_to: {
      ...address,
      phone: getFallbackShippingPhone(row.entry.shipPhone || row.entry.phone || ''),
    },
    parcels: [toShippoParcel(parcel)],
    metadata: `order_number:${row.orderNumber.slice(0, 100)}`,
    async: false,
  };
  if (address.country !== originCountry) {
    payload.customs_declaration = batchCustomsDeclaration({
      signer: origin.name,
      originCountry,
      destCountry: address.country,
      parcel,
      qty: row.plan.totalQty,
      unitValue: row.plan.customsUnitValue,
      description: row.plan.customsDescription,
    });
  }
  const resp = await fetch('https://api.goshippo.com/shipments/', {
    method: 'POST',
    headers: { 'Authorization': `ShippoToken ${shippoKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!resp.ok) throw new Error(`Shippo couldn’t quote this parcel (error ${resp.status}).`);
  const data = await resp.json();
  return data.rates || [];
}

/** Check one order and find its cheapest rate. The row ends up ready, or held with the reason. Buys nothing. */
async function checkBatchRow(row, { shippoKey, origin, history }) {
  const originCountry = normalizeCountryCode(origin.country || 'CA') || 'CA';
  row.status = 'checking';
  try {
    if (row.multiTitle) {
      batchHold(row, 'This order has more than one title, so one parcel size can’t be worked out here. Ship it from the Shipping form.');
      return;
    }
    const address = ledgerOrderAddress(row.entry);
    const countryProblem = countryFallbackWarning(row.entry.shipCountry, address.country);
    row.plan = orderParcelPlan(parcelLinesFromLedgerEntry(row.entry, row.bookId, BOOKS), BOOKS);
    const existing = findExistingLabel(row.orderNumber, { hist: history, expenses: TAX_CENTER.businessExpenses || [] });
    const early = countryProblem || preflightBlocker({
      address,
      plan: row.plan,
      existing,
      originCountry,
      phone: row.entry.shipPhone || row.entry.phone || '',
    });
    if (early) { batchHold(row, early); return; }

    const verified = await verifyOrderAddressRecord(shippoKey, row.entry, { save: false });
    row.touched = true;
    const addressProblem = verified.skipped ? verified.blocker : addressVerdictBlocker(verified.result);
    if (addressProblem) { batchHold(row, addressProblem); return; }

    const rate = pickCheapestRate(await fetchBatchRates(shippoKey, origin, row, address));
    if (!rate) { batchHold(row, 'No carrier offered a rate for this parcel.'); return; }
    row.rate = rate;
    row.quotedAt = Date.now();
    row.status = 'ready';
    row.reason = describeParcelPlan(row.plan);
  } catch (err) {
    console.error('Batch shipping check failed', row.orderNumber, err);
    batchHold(row, err.message || 'The check didn’t finish.');
  }
}

/** The address verdicts are kept on each order, same as the ledger checker. */
const saveBatchAddresses = (rows) => Promise.all([...new Set(rows.filter(r => r.touched).map(r => r.bookId))].map(bookId => saveState(bookId).catch(() => {})));

async function checkBatchOrders() {
  if (_batch.phase !== 'idle') return;
  const shippoKey = TAX_CENTER.settings?.shippoKey || '';
  if (!navigator.onLine) {
    showToast('⚠️ You’re offline — batch shipping needs a connection to check addresses and rates', 'warn');
    return;
  }
  const origin = savedShippingOrigin();
  const originProblem = originBlocker(origin);
  if (originProblem) {
    showToast(`⚠️ ${originProblem}`, 'warn', 8000);
    return;
  }

  _batch.phase = 'checking';
  const history = allOrderHistory();
  for (const row of _batch.rows) {
    if (!row.selected || row.status !== 'waiting') continue;
    const checking = checkBatchRow(row, { shippoKey, origin, history });
    renderBatchShipping();
    await checking;
  }

  await saveBatchAddresses(_batch.rows);
  _batch.phase = 'review';
  renderBatchShipping();
  const ready = _batch.rows.filter(r => r.status === 'ready').length;
  const held = _batch.rows.filter(r => r.status === 'held').length;
  showToast(`✓ ${ready} ready to buy${held ? ` · ${held} to do by hand` : ''}`, held ? 'warn' : 'ok', 6000);
}

/** Buy one checked order's label. The row says what came of it; true when a label was bought. */
async function buyBatchRow(row) {
  const skip = (reason) => { row.status = 'failed'; row.reason = reason; return false; };
  if (row.quotedAt && (Date.now() - row.quotedAt >= SHIPPO_RATE_MAX_AGE_MS)) return skip('Skipped — this quote expired (older than 7 days). Re-check rates first.');
  row.status = 'buying';
  // Checked again right before spending: another device may have shipped it
  // since the check ran.
  if (findExistingLabel(row.orderNumber, { hist: allOrderHistory(), expenses: TAX_CENTER.businessExpenses || [] })) return skip('Skipped — this order got a label while the batch was open.');
  if (!navigator.onLine) return skip('Skipped — you went offline. Nothing was charged for this one.');
  try {
    const result = await purchaseShippoRate({
      rateId: row.rate.object_id,
      provider: row.rate.provider,
      serviceName: row.rate.servicelevel?.name || '',
      amount: parseFloat(row.rate.amount),
      currency: row.rate.currency,
      orderNumber: row.orderNumber,
      // Pictures rather than PDFs, so every label in the batch can go on one
      // printable page.
      labelFileType: 'PNG',
    });
    row.status = 'bought';
    row.reason = '';
    row.labelUrl = result.labelUrl || '';
    row.tracking = result.trackingNumber || '';
    row.transactionId = result.transactionId || '';
    return true;
  } catch (err) {
    console.error('Batch label purchase failed', row.orderNumber, err);
    return skip(`Shippo didn’t sell this label: ${err.message}`);
  }
}

/**
 * For the assistant's own button (agent/press-saves.js): the same checks and the same purchase as the batch window,
 * without the window. `orders` empty means every order this app ships.
 */
function ordersToShip() {
  return batchCandidates();
}
async function quoteOrderLabels(orders = []) {
  const shippoKey = TAX_CENTER.settings?.shippoKey || '';
  if (!shippoKey) throw new Error('Shippo is not connected. It is set up in Shipping, Settings.');
  if (!navigator.onLine) throw new Error('You are offline. Prices come from Shippo, so this needs a connection.');
  const origin = savedShippingOrigin();
  const originProblem = originBlocker(origin);
  if (originProblem) throw new Error(originProblem);
  const wanted = new Set(orders.map(normalizeShippingOrderNumber));
  const rows = batchCandidates().filter(r => (wanted.size ? wanted.has(r.orderNumber) : r.selected));
  const history = allOrderHistory();
  for (const row of rows) await checkBatchRow(row, { shippoKey, origin, history });
  await saveBatchAddresses(rows);
  return {
    test: isShippoTestKey(shippoKey),
    ready: rows.filter(r => r.status === 'ready').map(({ orderNumber, bookId, rate, quotedAt }) => ({ orderNumber, bookId, quotedAt, rate: { object_id: rate.object_id, provider: rate.provider, servicelevel: { name: rate.servicelevel?.name || '' }, amount: rate.amount, currency: rate.currency } })),
    held: rows.filter(r => r.status !== 'ready').map(({ orderNumber, reason }) => ({ orderNumber, reason })),
  };
}
/** Why a quoted label can't be bought any more, or "". */
function quotedLabelProblem(quote) {
  if (Date.now() - quote.quotedAt >= SHIPPO_RATE_MAX_AGE_MS) return 'Its price has run out.';
  if (findExistingLabel(quote.orderNumber, { hist: allOrderHistory(), expenses: TAX_CENTER.businessExpenses || [] })) return 'It has a label already.';
  return findOrderAcrossBooks(quote.orderNumber) ? '' : 'It is not in your orders any more.';
}
async function buyQuotedLabels(quotes, onStep) {
  const rows = [];
  // Unfinished purchases of other orders from before this run are not this run's doubt.
  const unfinished = () => pendingShippoPurchases(TAX_CENTER.settings).length;
  const before = unfinished();
  for (const quote of quotes) {
    const row = { ...quote };
    rows.push(row);
    await buyBatchRow(row);
    onStep?.(rows.length);
    // One that may or may not have been bought stops the rest: Shippo has to be asked about it first.
    if (unfinished() > before) break;
  }
  return { rows, unsure: unfinished() > before };
}

async function buyBatchLabels() {
  if (_batch.phase !== 'review') return;
  const picked = _batch.rows.filter(r => r.selected && r.status === 'ready' && r.rate);
  if (!picked.length) return;

  _batch.phase = 'buying';
  const shippoKey = TAX_CENTER.settings?.shippoKey || '';
  const isTest = isShippoTestKey(shippoKey);
  const hasUsOrder = picked.some(r => normalizeCountryCode(r.entry?.shipCountry || '') === 'US');
  const details = picked.slice(0, 8).map(r => [
    r.orderNumber,
    `${r.entry.shipName || ''} · ${r.rate.provider} ${r.rate.servicelevel?.name || ''} · $${parseFloat(r.rate.amount).toFixed(2)} ${r.rate.currency || ''}`,
  ]);
  if (picked.length > 8) details.push(['', `…and ${picked.length - 8} more`]);
  details.push(['Mode', isTest ? 'TEST KEY (practice only)' : 'LIVE ACCOUNT (charges real postage)']);
  if (hasUsOrder) details.push(['U.S. customs', 'DDP declared via Shippo; Canada Post Direct Zonos IDs are not used in batch']);
  details.push(['Total', describeBatchTotal(picked)]);

  const confirmed = await confirmDialog(
    isTest
      ? 'This uses your Shippo TEST key for practice labels.'
      : 'This charges your Shippo account for every label below. A label bought by mistake has to be refunded through Shippo.',
    {
      title: `Buy ${picked.length} shipping label${picked.length === 1 ? '' : 's'}?`,
      details,
      okLabel: `Buy · ${describeBatchTotal(picked)}`,
      cancelLabel: 'Go back',
    },
  );
  if (!confirmed) {
    _batch.phase = 'review';
    return;
  }

  let bought = 0;
  let failed = 0;
  for (const row of picked) {
    const buying = buyBatchRow(row);
    renderBatchShipping();
    if (await buying) bought++; else failed++;
  }
  _batch.phase = 'done';
  renderBatchShipping();
  showToast(
    `✓ ${bought} label${bought === 1 ? '' : 's'} bought${failed ? ` · ${failed} not bought — see the list` : ''}`,
    failed ? 'warn' : 'ok',
    8000,
  );
}

/** Opens every label bought in this batch on one page and prints it. */
function printBatchLabels() {
  const labels = _batch.rows
    .filter(r => r.status === 'bought' && r.labelUrl)
    .map(r => ({ url: r.labelUrl, orderNumber: r.orderNumber }));
  if (!labels.length) return;
  const win = window.open('', '_blank');
  if (!win) {
    showToast('⚠️ Your browser blocked the print window — allow pop-ups for this app, then try again', 'warn', 8000);
    return;
  }
  win.document.open();
  win.document.write(buildLabelPrintPage(labels));
  win.document.close();
  printWhenLoaded(win);
}

/** Hands a held-back order to the normal one-order form. */
function openBatchRowInForm(index) {
  const row = _batch.rows[index];
  if (row) return openOrderInShippingForm(row.orderNumber);
}
/** Put an order's address and parcel in the shipping form. */
async function openOrderInShippingForm(orderNumber) {
  const row = { orderNumber };
  renderCustomShippoDestPicker();
  const idx = _shippoDestMasterList.findIndex(item =>
    (item.category === 'orders' || item.category === 'bc') && normalizeShippingOrderNumber(item.orderNumber) === row.orderNumber);
  closeM('batch-ship');
  if (idx >= 0) {
    await selectShippoDestCustomItem(idx);
    return;
  }
  const found = findOrderAcrossBooks(row.orderNumber);
  if (found?.entry) {
    const h = found.entry;
    if ($('st-name')) $('st-name').value = h.shipName || '';
    if ($('st-company')) $('st-company').value = '';
    if ($('st-phone')) $('st-phone').value = h.shipPhone || h.phone || '';
    if ($('st-street1')) $('st-street1').value = h.shipAddr1 || '';
    if ($('st-street2')) $('st-street2').value = h.shipAddr2 || '';
    if ($('st-city')) $('st-city').value = h.shipCity || '';
    if ($('st-state')) $('st-state').value = h.shipProvince || '';
    if ($('st-zip')) $('st-zip').value = h.shipPostal || '';
    if ($('st-country')) $('st-country').value = normalizeCountryCode(h.shipCountry || 'CA') || 'CA';
    if ($('sp-order-num')) $('sp-order-num').value = row.orderNumber;
    onShippoDestCountryChange();
    renderShippoRateReadiness();
    renderShippingWalkthroughSteps();
    showToast(`Loaded order ${row.orderNumber} into the shipping form`);
  } else {
    showToast(`Pick order ${row.orderNumber} from the Destination list to finish it by hand`, 'warn', 7000);
  }
}

export {
  allOrderHistory,
  buyBatchLabels,
  buyQuotedLabels,
  checkBatchOrders,
  openBatchRowInForm,
  openBatchShipping,
  openOrderInShippingForm,
  ordersToShip,
  printBatchLabels,
  quotedLabelProblem,
  quoteOrderLabels,
  toggleAllBatchRows,
  toggleBatchRow,
};
