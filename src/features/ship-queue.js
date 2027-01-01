// Orders waiting to be posted, and the list of addresses the form can be filled
// in from.
import { BOOKS, getAllStores, states } from '../core/store.js';
import { dismissAddressVerification } from './address-check.js';
import { extractBigCartelAddress, getBigCartelIncluded, getBigCartelOrders } from './bigcartel.js';
import { closeCanadaPostLabelModal } from './canadapost-labels.js';
import { renderShippoIncotermHint, renderZonosDutyCard } from './customs.js';
import { onShippoPreFillDestChange, renderOrderPrefillSummary } from './order-prefill.js';
import { websiteLedgerRows } from './shipping-followups.js';
import { getFallbackShippingPhone } from './shipping-orders.js';
import { renderShippingWalkthroughSteps, setLastBoughtLabel } from './shipping-form.js';
import { renderShippoRateReadiness } from './shippo-rates.js';
import { bigCartelOrderLines, bigCartelOrderNumber } from '../lib/bigcartel-ledger-gap.js';
import { normalizeCountryCode, resolveCountryCode } from '../lib/countries.js';
import { folioIconFor } from '../lib/folio-icons.js';
import { escapeHtml } from '../lib/html.js';
import { withAutoLocalPickup } from '../lib/local-pickup.js';
import { _prefersReducedMotion } from '../lib/modal.js';
import { describeParcelPlan, orderParcelPlan, parcelLinesFromLedgerEntry } from '../lib/order-parcel-prefill.js';
import { storageRead } from '../lib/safe-storage.js';
import {
  bigCartelShipQueue, nextOrderToShip, ordersStillToShip, queueCardClosed, shippedOrderNumbers, storefrontSaysShipped,
  waitingPhrase,
} from '../lib/ship-queue.js';
import { normalizeShippingOrderNumber } from '../lib/shipping-reconciliation.js';
import { storeReversal } from '../lib/store-reversals.js';
import { isWebsiteFulfilled } from '../lib/website-link.js';
import { now, on } from '../lib/actions.js';
import { today } from '../lib/calendar-day.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { showToast } from '../lib/toast.js';

// The ship-to address for a consignment store, shared by the destination
// dropdown and the searchable picker so both fill the form the same way.
function storeShippingAddress(st) {
  const rawPhone = st.phone || st.contactPhone || st.mobile || st.telephone || '';
  return {
    name: st.contact || st.name,
    company: st.name,
    phone: getFallbackShippingPhone(rawPhone),
    street1: st.address || '',
    street2: '',
    city: st.city || '',
    state: st.region || '',
    zip: st.postal || '',
    country: st.country ? resolveCountryCode(st.country) : 'CA',
    countryRaw: st.country || '',
  };
}

// The ship-to address for a recent ledger order, with the books it carries,
// shared by the destination dropdown and the searchable picker.
function recentOrderShippingAddress(h, parcelLines) {
  const rawPhone = h.shipPhone || h.phone || h.contactPhone || h.buyerPhone || '';
  return {
    orderNumber: h.num,
    parcelLines,
    name: h.shipName,
    company: '',
    phone: getFallbackShippingPhone(rawPhone),
    street1: h.shipAddr1,
    street2: h.shipAddr2 || '',
    city: h.shipCity,
    state: h.shipProvince,
    zip: h.shipPostal,
    country: h.shipCountry ? resolveCountryCode(h.shipCountry) : 'CA',
    countryRaw: h.shipCountry || '',
  };
}

let _shippoDestMasterList = [];
let _shippoDestActiveCat = 'all';

function renderCustomShippoDestPicker() {
  const wrapper = $('custom-ship-dest-wrapper');
  if (!wrapper) return;

  const items = [];

  // 1. Big Cartel Orders
  const bcOrders = getBigCartelOrders();

  const bcIncluded = getBigCartelIncluded();

  bcOrders.forEach(o => {
    const addrObj = extractBigCartelAddress(o, o.id, bcIncluded);
    // The order's books travel with its address, so one pick fills the whole
    // form rather than just the half of it that says where the parcel goes.
    const parcelLines = bigCartelOrderLines(o, bcIncluded, BOOKS);

    items.push({
      category: 'bc',
      catLabel: 'Big Cartel',
      icon: '🛒',
      title: `Order #${o.id} · ${addrObj.name}`,
      sub: `${addrObj.street1 ? addrObj.street1 + ', ' : ''}${addrObj.city || 'Local'}${addrObj.state ? ', ' + addrObj.state : ''} ${addrObj.country}`,
      parcelSummary: describeParcelPlan(orderParcelPlan(parcelLines, BOOKS)),
      value: JSON.stringify({ ...addrObj, parcelLines }),
      orderNumber: o.id,
      placedAt: Date.parse(o.attributes?.created_at || '') || 0,
      storefrontShipped: storefrontSaysShipped(o),
      // Cancelled or refunded in the store: nothing to send.
      skipQueue: Boolean(storeReversal(o)),
      missingPhone: !getFallbackShippingPhone(addrObj.phone),
      searchText: `order #${o.id} ${addrObj.name} ${addrObj.city} ${addrObj.state} ${addrObj.country} ${addrObj.street1}`.toLowerCase()
    });
  });

  // 2. Consignment Stores
  const stores = typeof getAllStores === 'function' ? getAllStores() : [];
  stores.forEach(st => {
    const addrObj = storeShippingAddress(st);

    items.push({
      category: 'stores',
      catLabel: 'Store',
      icon: '🏬',
      title: st.name,
      sub: `${st.address ? st.address + ', ' : ''}${st.city || ''} ${st.country || ''}`,
      value: JSON.stringify(addrObj),
      orderNumber: '',
      missingPhone: !getFallbackShippingPhone(addrObj.phone),
      searchText: `${st.name} ${st.contact || ''} ${st.city || ''} ${st.region || ''} ${st.country || ''}`.toLowerCase()
    });
  });

  // 3. Ledger Orders
  const recentOrders = typeof getRecentShippingOrders === 'function' ? getRecentShippingOrders() : [];
  recentOrders.slice(0, 20).forEach(h => {
    const parcelLines = recentOrderParcelLines(h);
    const addrObj = recentOrderShippingAddress(h, parcelLines);

    // A website order stays pickable — the owner sometimes buys its postage
    // here — but it is the website's to pack, so it never counts as waiting.
    const websiteOrder = isWebsiteFulfilled(h);
    items.push({
      category: 'orders',
      catLabel: websiteOrder ? 'Website order' : 'Order',
      icon: '📦',
      title: `${h.num ? 'Order #' + String(h.num).replace(/^#/, '') + ' · ' : ''}${h.shipName}`,
      sub: `${h.shipAddr1 ? h.shipAddr1 + ', ' : ''}${h.shipCity || ''} ${h.shipCountry || ''}`,
      parcelSummary: describeParcelPlan(orderParcelPlan(parcelLines, BOOKS)),
      value: JSON.stringify(addrObj),
      orderNumber: h.num,
      websiteOrder,
      missingPhone: !getFallbackShippingPhone(addrObj.phone),
      searchText: `${h.num || ''} ${h.shipName} ${h.shipCity || ''} ${h.shipCountry || ''}${websiteOrder ? ' website' : ''}`.toLowerCase()
    });
  });

  // Orders already sent sink below the ones still waiting, and say so, so the
  // top of the list is always the next parcel to pack.
  const shipped = shippedOrderNumbers(websiteLedgerRows(), normalizeShippingOrderNumber);
  const pickups = localPickupOrderNumbers();
  const hiddenNums = hiddenQueueOrders();
  items.forEach(item => {
    const num = normalizeShippingOrderNumber(item.orderNumber);
    item.shipped = Boolean(item.storefrontShipped || (num && shipped.has(num)));
    if (num && (pickups.has(num) || hiddenNums.has(num))) item.skipQueue = true;
    if (item.websiteOrder) item.skipQueue = true;
  });
  // Big Cartel orders waiting to ship come first, oldest at the top, so the
  // picker and "Ship next order" follow the same queue as the Ready to ship card.
  const rank = item => {
    if (item.shipped || item.skipQueue) return 3;
    if (item.category === 'bc') return 0;
    return item.orderNumber ? 1 : 2;
  };
  items.sort((a, b) => rank(a) - rank(b) || (rank(a) === 0 ? (a.placedAt || Infinity) - (b.placedAt || Infinity) : 0));

  _shippoDestMasterList = items;

  const countBadge = $('ship-dest-count-badge');
  const waiting = ordersStillToShip(items.filter(i => !i.shipped && !i.skipQueue), shipped, normalizeShippingOrderNumber).length;
  if (countBadge) {
    countBadge.textContent = waiting
      ? `${waiting} order${waiting === 1 ? '' : 's'} to ship`
      : `${items.length} destination${items.length === 1 ? '' : 's'}`;
  }

  filterShippoDestMenu();
  renderBigCartelShipQueue();
}

/** Ledger orders marked (or recognised) as picked up in person — no parcel. */
function localPickupOrderNumbers() {
  const out = new Set();
  websiteLedgerRows().forEach(({ entry }) => {
    const num = normalizeShippingOrderNumber(entry.num);
    if (num && withAutoLocalPickup(entry)?.localPickup) out.add(num);
  });
  return out;
}

/** Big Cartel orders still waiting for a parcel, oldest first. */
function getBigCartelShipQueue() {
  return bigCartelShipQueue(getBigCartelOrders(), {
    shipped: shippedOrderNumbers(websiteLedgerRows(), normalizeShippingOrderNumber),
    pickups: localPickupOrderNumbers(),
    orderNumber: order => normalizeShippingOrderNumber(order.id) || bigCartelOrderNumber(order),
    reversed: order => Boolean(storeReversal(order)),
    normalize: normalizeShippingOrderNumber,
    hidden: hiddenQueueOrders(),
  });
}

// Orders the owner removed from "Ready to ship" (sent some other way, or not
// being sent). Kept in settings so it follows them to every device.
function hiddenQueueOrders() {
  return new Set(Object.keys(TAX_CENTER.settings?.shipQueueHidden || {}));
}

function saveShipQueueSettings() {
  saveTaxCenter().catch(e => console.warn('Could not save the shipping queue choice', e));
}

/** The X on one order: take it out of the queue (it can be put back). */
function hideQueuedOrder(orderNumber) {
  const num = normalizeShippingOrderNumber(orderNumber);
  if (!num) return;
  if (!TAX_CENTER.settings) TAX_CENTER.settings = {};
  TAX_CENTER.settings.shipQueueHidden = { ...(TAX_CENTER.settings.shipQueueHidden || {}), [num]: today() };
  saveShipQueueSettings();
  renderCustomShippoDestPicker();
  showToast(`Removed ${num} from Ready to ship — "Show removed" puts it back`);
}

/** Undo for the X: put one removed order back in the queue. */
function unhideQueuedOrder(orderNumber) {
  const num = normalizeShippingOrderNumber(orderNumber);
  const hidden = { ...(TAX_CENTER.settings?.shipQueueHidden || {}) };
  delete hidden[num];
  TAX_CENTER.settings.shipQueueHidden = hidden;
  saveShipQueueSettings();
  _shipQueueShowHidden = Object.keys(hidden).length > 0 && _shipQueueShowHidden;
  renderCustomShippoDestPicker();
}

let _shipQueueShowAll = false;
function toggleShipQueueShowAll() {
  _shipQueueShowAll = !_shipQueueShowAll;
  renderBigCartelShipQueue();
}

function reopenShipQueueCard() {
  if (!TAX_CENTER.settings) TAX_CENTER.settings = {};
  TAX_CENTER.settings.shipQueueClosedFor = null;
  saveShipQueueSettings();
  renderBigCartelShipQueue();
}

/** The X on the whole card: close it until a new order comes in. */
function closeShipQueueCard() {
  if (!TAX_CENTER.settings) TAX_CENTER.settings = {};
  TAX_CENTER.settings.shipQueueClosedFor = getBigCartelShipQueue().map(q => q.orderNumber);
  saveShipQueueSettings();
  renderBigCartelShipQueue();
}

let _shipQueueShowHidden = false;
function toggleShipQueueHidden() {
  _shipQueueShowHidden = !_shipQueueShowHidden;
  renderBigCartelShipQueue();
}

function shipQueueCloseButton() {
  return `<button class="ship-queue-x" type="button" ${on.click('closeShipQueueCard')} aria-label="Close Ready to ship" title="Close — comes back when a new order arrives">✕</button>`;
}

/** The "Show removed (n)" link and, when open, each removed order with Put back. */
function shipQueueHiddenHtml() {
  const hidden = Object.keys(TAX_CENTER.settings?.shipQueueHidden || {});
  if (!hidden.length) return '';
  const list = _shipQueueShowHidden ? `
    <ul class="ship-queue-hidden-list">
      ${hidden.map(num => `
        <li><span>${escapeHtml(num)}</span>
          <button class="btn sm tag" type="button" ${on.click('unhideQueuedOrder', String(num))}>Put back</button></li>`).join('')}
    </ul>` : '';
  return `
    <button class="ship-queue-hidden-toggle" type="button" ${on.click('toggleShipQueueHidden')} aria-expanded="${_shipQueueShowHidden}">
      ${_shipQueueShowHidden ? 'Hide removed' : `Show removed (${hidden.length})`}
    </button>${list}`;
}

/**
 * The "Ready to ship" card at the top of the Shipping tab: every Big Cartel
 * order still waiting for a parcel, oldest first, one tap each to load it.
 */
function renderBigCartelShipQueue() {
  const host = $('ship-bc-queue');
  if (!host) return;
  const queue = getBigCartelShipQueue();
  if (queueCardClosed(queue.map(q => q.orderNumber), TAX_CENTER.settings?.shipQueueClosedFor ?? null)) {
    host.innerHTML = queue.length
      ? `<div style="margin-bottom:0.75rem;"><button class="btn sm outline" type="button" data-action="ship.reopenQueue">Show Ready to ship (${queue.length})</button></div>`
      : '';
    return;
  }
  if (!queue.length) {
    // Only worth saying once the store is connected and has orders at all.
    host.innerHTML = getBigCartelOrders().length ? `
      <div class="card ship-queue-card is-empty" role="status">
        <span aria-hidden="true">✓</span>
        <span class="ship-queue-empty-text"><strong>All caught up.</strong> No Big Cartel orders are waiting to ship. ${shipQueueHiddenHtml()}</span>
        ${shipQueueCloseButton()}
      </div>` : '';
    return;
  }
  const included = getBigCartelIncluded();
  const MAX_ROWS = 8;
  const visibleRows = _shipQueueShowAll ? queue : queue.slice(0, MAX_ROWS);
  const rows = visibleRows.map(({ order, orderNumber, daysWaiting }) => {
    const addr = extractBigCartelAddress(order, order.id, included);
    const parcel = describeParcelPlan(orderParcelPlan(bigCartelOrderLines(order, included, BOOKS), BOOKS));
    const place = [addr.city, addr.state || addr.country].filter(Boolean).join(', ');
    const late = daysWaiting !== null && daysWaiting >= 3;
    return `
      <li class="ship-queue-row">
        <div class="ship-queue-main">
          <strong class="ship-queue-name">${escapeHtml(addr.name || 'Customer')}</strong>
          <span class="ship-queue-meta">${escapeHtml(orderNumber)}${place ? ` · ${escapeHtml(place)}` : ''}</span>
          ${parcel ? `<span class="ship-queue-meta">📦 ${escapeHtml(parcel)}</span>` : ''}
        </div>
        ${daysWaiting !== null ? `<span class="ship-queue-wait${late ? ' is-late' : ''}">${daysWaiting <= 0 ? 'Ordered today' : `Waiting ${escapeHtml(waitingPhrase(daysWaiting))}`}</span>` : ''}
        <button class="btn sm outline ship-queue-btn" type="button" ${on.click('shipQueuedOrder', String(orderNumber))}>Ship</button>
        <button class="ship-queue-x" type="button" ${on.click('hideQueuedOrder', String(orderNumber))} aria-label="Remove ${escapeHtml(orderNumber)} from Ready to ship" title="Already sent or not shipping — remove from this list">✕</button>
      </li>`;
  }).join('');
  const more = queue.length - MAX_ROWS;
  host.innerHTML = `
    <section class="card ship-queue-card" aria-labelledby="ship-queue-title">
      <div class="ship-queue-head">
        <div>
          <h3 id="ship-queue-title" class="ship-queue-title">Ready to ship</h3>
          <p class="ship-queue-sub">${queue.length} Big Cartel order${queue.length === 1 ? ' is' : 's are'} waiting for a parcel. Oldest first.</p>
        </div>
        <div class="ship-queue-head-actions">
          <button class="btn gold ship-queue-start" type="button" ${on.click('shipQueuedOrder', String(queue[0].orderNumber))}>
            Start with the oldest <span aria-hidden="true">→</span>
          </button>
          ${shipQueueCloseButton()}
        </div>
      </div>
      <ul class="ship-queue-list">${rows}</ul>
      ${more > 0 ? `<p class="ship-queue-more"><button class="btn sm outline" type="button" data-action="ship.toggleQueueAll">${_shipQueueShowAll ? 'Show fewer' : `Show all ${queue.length} orders`}</button></p>` : ''}
      <div class="ship-queue-foot">${shipQueueHiddenHtml()}</div>
    </section>`;
}

/** Loads one queued Big Cartel order into the form: address, box and rates. */
async function shipQueuedOrder(orderNumber) {
  const key = normalizeShippingOrderNumber(orderNumber);
  const idx = _shippoDestMasterList.findIndex(item => item.category === 'bc'
    && normalizeShippingOrderNumber(item.orderNumber) === key);
  if (idx < 0) { showToast('That order is no longer in the list — refresh Big Cartel and try again', 'warn'); return; }
  const panel = $('cp-purchased-label-panel');
  if (panel) { panel.innerHTML = ''; panel.style.display = 'none'; }
  const postPanel = $('ship-post-purchase-panel');
  if (postPanel) { postPanel.innerHTML = ''; postPanel.style.display = 'none'; }
  setLastBoughtLabel(null);
  $('custom-ship-dest-trigger')?.scrollIntoView({ behavior: _prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
  await selectShippoDestCustomItem(idx);
}

function setShippoDestMenuOpenState(isOpen) {
  const menu = $('custom-ship-dest-menu');
  const trigger = $('custom-ship-dest-trigger');
  const arrow = $('custom-ship-dest-arrow');
  const wrapper = $('custom-ship-dest-wrapper');
  const card = wrapper?.closest('.card');

  if (isOpen) {
    if (menu) menu.style.display = 'flex';
    if (trigger) {
      trigger.classList.add('active');
      trigger.setAttribute('aria-expanded', 'true');
    }
    if (arrow) arrow.style.transform = 'rotate(180deg)';
    if (card) {
      card.style.position = 'relative';
      card.style.zIndex = '9999';
    }
    if (wrapper) wrapper.style.zIndex = '10000';
    const searchInput = $('custom-ship-dest-search');
    if (searchInput) searchInput.focus();
  } else {
    if (menu) menu.style.display = 'none';
    if (trigger) {
      trigger.classList.remove('active');
      trigger.setAttribute('aria-expanded', 'false');
    }
    if (arrow) arrow.style.transform = 'rotate(0deg)';
    if (card) card.style.zIndex = '10';
    if (wrapper) wrapper.style.zIndex = '1000';
  }
}

function toggleShippoDestDropdown(e) {
  if (e) e.stopPropagation();
  const menu = $('custom-ship-dest-menu');
  if (!menu) return;
  const isOpen = menu.style.display === 'flex' || menu.style.display === 'block';
  setShippoDestMenuOpenState(!isOpen);
}

function setShippoDestCategoryFilter(cat, e) {
  if (e) e.stopPropagation();
  _shippoDestActiveCat = cat;
  const chips = document.querySelectorAll('#custom-ship-dest-chips .dest-chip');
  chips.forEach(chip => {
    if (chip.dataset.cat === cat) chip.classList.add('active');
    else chip.classList.remove('active');
  });
  filterShippoDestMenu();
}

function filterShippoDestMenu() {
  const searchInput = $('custom-ship-dest-search');
  const query = (searchInput?.value || '').toLowerCase().trim();
  const listContainer = $('custom-ship-dest-list');
  if (!listContainer) return;

  const filtered = _shippoDestMasterList.filter(item => {
    if (_shippoDestActiveCat !== 'all' && item.category !== _shippoDestActiveCat) return false;
    if (query && !item.searchText.includes(query)) return false;
    return true;
  });

  if (filtered.length === 0) {
    listContainer.innerHTML = `
      <div style="padding:16px;text-align:center;color:var(--os-muted);font-size:13px;">
        No matching addresses found.
      </div>`;
    return;
  }

  const selectedVal = $('ship-prefill-dest')?.value || '';
  const originCountry = normalizeCountryCode(storageRead('lm-shippo-origin-country') || 'CA');

  listContainer.innerHTML = filtered.map(item => {
    const isSelected = selectedVal === item.value;
    const masterIdx = _shippoDestMasterList.indexOf(item);
    // Carriers reject international labels without a recipient phone, so flag those rows up front.
    let destCountry = '';
    let destCountryRaw = '';
    try {
      const parsed = JSON.parse(item.value);
      destCountry = parsed.country || '';
      destCountryRaw = parsed.countryRaw || '';
    } catch (_) { destCountry = ''; }
    const phoneWarning = (item.missingPhone && destCountry && destCountry !== originCountry)
      ? ' <span class="custom-dest-item-warn" title="No recipient phone on file — required for international labels">⚠ no phone</span>'
      : '';
    // No country means no label. Said here, in the picker, rather than at the
    // rate call — the row is where someone is choosing who to ship to.
    const countryWarning = (!destCountry && destCountryRaw)
      ? ` <span class="custom-dest-item-warn" title="${escapeHtml(destCountryRaw)} is not a country we recognize — set the destination country before buying a label">⚠ check country</span>`
      : '';
    return `
      <div class="custom-dest-item ${isSelected ? 'selected' : ''}${item.shipped ? ' is-shipped' : ''}" ${on.click('selectShippoDestCustomItem', masterIdx, now('event'))}>
        <div class="custom-dest-item-header">
          <span class="custom-dest-item-title">${item.icon} ${escapeHtml(item.title)}</span>
          <span class="custom-dest-item-badge ${item.category}">${escapeHtml(item.catLabel)}</span>
        </div>
        <div class="custom-dest-item-sub">${escapeHtml(item.sub)}${item.shipped ? ' <span class="custom-dest-item-done">✓ shipped</span>' : ''}${countryWarning}${phoneWarning}</div>
        ${item.parcelSummary ? `<div class="custom-dest-item-parcel">📦 ${escapeHtml(item.parcelSummary)}</div>` : ''}
      </div>`;
  }).join('');
}

/**
 * The "next order" card shown once a label is bought, so a stack of orders is
 * one click each instead of reopening the picker every time.
 */
function nextOrderCardHtml(justShipped) {
  // Rebuilt first so the order that was just labelled drops out of the queue.
  renderCustomShippoDestPicker();
  const shipped = shippedOrderNumbers(websiteLedgerRows(), normalizeShippingOrderNumber);
  const left = ordersStillToShip(_shippoDestMasterList.filter(i => !i.shipped && !i.skipQueue), shipped, normalizeShippingOrderNumber)
    .filter(item => normalizeShippingOrderNumber(item.orderNumber) !== normalizeShippingOrderNumber(justShipped));
  const next = left[0];
  if (!next) {
    return `
      <div class="cp-next-order is-done" role="status">
        <span aria-hidden="true">🎉</span>
        <span><strong>That's every order.</strong> Nothing else is waiting to ship.</span>
        <button class="ship-queue-x cp-next-order-x" type="button" data-action="ship.closeNext" aria-label="Close">✕</button>
      </div>`;
  }
  return `
    <div class="cp-next-order">
      <div class="cp-next-order-text">
        <span class="cp-next-order-kicker">Up next · ${left.length} order${left.length === 1 ? '' : 's'} left</span>
        <strong>${escapeHtml(next.title)}</strong>
        ${next.parcelSummary ? `<span class="cp-next-order-sub">📦 ${escapeHtml(next.parcelSummary)}</span>` : ''}
      </div>
      <button class="btn gold cp-label-action-btn" type="button" ${on.click('shipNextOrder', String(justShipped || ''))}>
        <span>Ship next order</span><span aria-hidden="true">→</span>
      </button>
      <button class="ship-queue-x cp-next-order-x" type="button" data-action="ship.closeNext" aria-label="Close Up next">✕</button>
    </div>`;
}

/** Loads the next unsent order into the form and scrolls back up to it. */
async function shipNextOrder(justShipped = '') {
  closeCanadaPostLabelModal();
  const shipped = shippedOrderNumbers(websiteLedgerRows(), normalizeShippingOrderNumber);
  const next = nextOrderToShip(_shippoDestMasterList.filter(i => !i.shipped && !i.skipQueue), shipped, justShipped, normalizeShippingOrderNumber);
  if (!next) {
    showToast("✓ That's every order — nothing left to ship");
    return;
  }
  const panel = $('cp-purchased-label-panel');
  if (panel) { panel.innerHTML = ''; panel.style.display = 'none'; }
  const trigger = $('custom-ship-dest-trigger');
  trigger?.scrollIntoView({ behavior: _prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
  await selectShippoDestCustomItem(_shippoDestMasterList.indexOf(next));
}

function selectShippoDestCustomItem(idx, e) {
  if (e) e.stopPropagation();
  const item = _shippoDestMasterList[idx];
  if (!item) return;

  const nativeSelect = $('ship-prefill-dest');
  if (nativeSelect) {
    nativeSelect.value = item.value;
    nativeSelect.dataset.orderNumber = normalizeShippingOrderNumber(item.orderNumber);
  }

  const label = $('custom-ship-dest-label');
  const icon = $('custom-ship-dest-icon');
  const clearBtn = $('custom-ship-dest-clear');

  if (label) {
    label.textContent = item.title;
    label.style.color = 'var(--os-ink)';
    label.style.fontWeight = '600';
  }
  if (icon) {
    const icName = folioIconFor(item.icon);
    icon.innerHTML = icName ? `<svg class="ic" aria-hidden="true" focusable="false"><use href="#ic-${icName}"/></svg>` : '';
    if (!icName) icon.textContent = item.icon;
  }
  if (clearBtn) clearBtn.style.display = 'inline-block';

  // Close the dropdown first: the fill that follows reaches out for rates, and
  // an open menu sitting over the results for the length of that call reads as
  // the click not having registered.
  setShippoDestMenuOpenState(false);

  return onShippoPreFillDestChange();
}

function clearShippoDestSelection(e) {
  if (e) e.stopPropagation();
  const nativeSelect = $('ship-prefill-dest');
  if (nativeSelect) {
    nativeSelect.value = '';
    nativeSelect.dataset.orderNumber = '';
  }

  const label = $('custom-ship-dest-label');
  const icon = $('custom-ship-dest-icon');
  const clearBtn = $('custom-ship-dest-clear');

  if (label) {
    label.textContent = '— Search or select an address —';
    label.style.color = 'var(--os-muted)';
    label.style.fontWeight = 'normal';
  }
  if (icon) icon.innerHTML = '<svg class="ic" aria-hidden="true" focusable="false"><use href="#ic-search"/></svg>';
  if (clearBtn) clearBtn.style.display = 'none';

  // Clear inputs
  $('st-name').value = '';
  $('st-company').value = '';
  $('st-phone').value = '';
  $('st-street1').value = '';
  $('st-street2').value = '';
  $('st-city').value = '';
  $('st-state').value = '';
  $('st-zip').value = '';
  if ($('sp-order-num')) $('sp-order-num').value = '';
  $('st-country').value = 'CA';
  renderZonosDutyCard();
  renderShippoIncotermHint();
  dismissAddressVerification();
  renderOrderPrefillSummary(null);
  renderShippoRateReadiness();
  renderShippingWalkthroughSteps();
}

/** Every title on a picker order, as parcel lines (the first row plus any other rows of the same order). */
function recentOrderParcelLines(h) {
  return [
    ...parcelLinesFromLedgerEntry(h, h._bookId, BOOKS),
    ...(h._otherRows || []).flatMap(({ bookId, entry }) => parcelLinesFromLedgerEntry(entry, bookId, BOOKS)),
  ];
}

/**
 * Recent website orders for the picker, one per ORDER. A customer who orders
 * twice has two orders; a two-book order is two ledger rows with one order
 * number. Rows without an order number fall back to name + street.
 */
function getRecentShippingOrders() {
  const orders = [];
  const byKey = new Map();
  Object.entries(states).forEach(([bookId, s]) => {
    if (s && Array.isArray(s.hist)) {
      s.hist.forEach(h => {
        if (h && h.shipName && h.shipAddr1 && !h.voided) {
          const num = normalizeShippingOrderNumber(h.num);
          const key = num
            ? `order:${num}`
            : `${h.shipName.trim()}|${h.shipAddr1.trim()}`.toLowerCase();
          const existing = byKey.get(key);
          if (existing) {
            // Another title on the same order: carried so the parcel is sized
            // for everything in it, not just the first book.
            existing._otherRows.push({ bookId, entry: h });
            return;
          }
          // A history row does not record which book it sold — the book is
          // the state it is filed under — so the id is carried alongside it
          // for the parcel prefill. A shallow copy rather than a tag on the
          // stored row, so nothing here can write into saved ledger state.
          const copy = { ...h, _bookId: bookId, _otherRows: [] };
          byKey.set(key, copy);
          orders.push(copy);
        }
      });
    }
  });
  orders.sort((a, b) => {
    const da = a.date ? new Date(a.date) : new Date(0);
    const db = b.date ? new Date(b.date) : new Date(0);
    return db - da;
  });
  return orders;
}

export {
  _shippoDestMasterList,
  clearShippoDestSelection,
  closeShipQueueCard,
  filterShippoDestMenu,
  getRecentShippingOrders,
  hiddenQueueOrders,
  hideQueuedOrder,
  localPickupOrderNumbers,
  nextOrderCardHtml,
  recentOrderParcelLines,
  recentOrderShippingAddress,
  renderBigCartelShipQueue,
  renderCustomShippoDestPicker,
  reopenShipQueueCard,
  selectShippoDestCustomItem,
  setShippoDestCategoryFilter,
  setShippoDestMenuOpenState,
  shipNextOrder,
  shipQueuedOrder,
  storeShippingAddress,
  toggleShippoDestDropdown,
  toggleShipQueueHidden,
  toggleShipQueueShowAll,
  unhideQueuedOrder,
};
