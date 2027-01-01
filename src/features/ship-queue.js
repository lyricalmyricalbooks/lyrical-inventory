// Orders waiting to be posted, and the list of addresses the form can be filled
// in from.
import { BOOKS, getAllStores, states } from '../core/store.js';
import { dismissAddressVerification } from './address-check.js';
import { renderShippoIncotermHint, renderZonosDutyCard } from './customs.js';
import { websiteLedgerRows } from './shipping-followups.js';
import { getFallbackShippingPhone } from './shipping-orders.js';
import { normalizeCountryCode, resolveCountryCode } from '../lib/countries.js';
import { draw } from '../lib/draw.js';
import { folioIconFor } from '../lib/folio-icons.js';
import { escapeHtml } from '../lib/html.js';
import { withAutoLocalPickup } from '../lib/local-pickup.js';
import { _prefersReducedMotion } from '../lib/modal.js';
import { describeParcelPlan, orderParcelPlan, parcelLinesFromLedgerEntry } from '../lib/order-parcel-prefill.js';
import { storageRead } from '../data/device.js';
import { nextOrderToShip, ordersStillToShip, shippedOrderNumbers } from '../lib/ship-queue.js';
import { normalizeShippingOrderNumber } from '../lib/shipping-reconciliation.js';
import { isWebsiteFulfilled } from '../lib/website-link.js';
import { now, on } from '../lib/actions.js';
import { today } from '../lib/calendar-day.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { showToast } from '../lib/toast.js';
import { screens } from '../core/screens.js';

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

  // 1. Consignment stores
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

  // 2. Orders in the books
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
    item.shipped = Boolean(num && shipped.has(num));
    if (num && (pickups.has(num) || hiddenNums.has(num))) item.skipQueue = true;
    if (item.websiteOrder) item.skipQueue = true;
  });
  // Orders waiting to ship come first, so the top of the list is the next parcel.
  const rank = item => {
    if (item.shipped || item.skipQueue) return 2;
    return item.orderNumber ? 0 : 1;
  };
  items.sort((a, b) => rank(a) - rank(b));

  _shippoDestMasterList = items;

  const countBadge = $('ship-dest-count-badge');
  const waiting = ordersStillToShip(items.filter(i => !i.shipped && !i.skipQueue), shipped, normalizeShippingOrderNumber).length;
  if (countBadge) {
    countBadge.textContent = waiting
      ? `${waiting} order${waiting === 1 ? '' : 's'} to ship`
      : `${items.length} destination${items.length === 1 ? '' : 's'}`;
  }

  filterShippoDestMenu();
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

// Orders the owner took off the list of parcels to send (sent some other way, or not
// being sent). Kept in settings so it follows them to every device.
function hiddenQueueOrders() {
  return new Set(Object.keys(TAX_CENTER.settings?.shipQueueHidden || {}));
}

function saveHiddenOrders(hidden) {
  if (!TAX_CENTER.settings) TAX_CENTER.settings = {};
  TAX_CENTER.settings.shipQueueHidden = hidden;
  saveTaxCenter().catch(e => console.warn('Could not save the shipping queue choice', e));
  renderCustomShippoDestPicker();
}

/** Take one order off the list of parcels to send (it can be put back). */
function hideQueuedOrder(orderNumber) {
  const num = normalizeShippingOrderNumber(orderNumber);
  if (!num) return;
  saveHiddenOrders({ ...(TAX_CENTER.settings?.shipQueueHidden || {}), [num]: today() });
  showToast(`${num} no longer counts as waiting to ship`);
}

/** Put one removed order back on that list. */
function unhideQueuedOrder(orderNumber) {
  const hidden = { ...(TAX_CENTER.settings?.shipQueueHidden || {}) };
  delete hidden[normalizeShippingOrderNumber(orderNumber)];
  saveHiddenOrders(hidden);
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
    draw(listContainer, `
      <div style="padding:16px;text-align:center;color:var(--os-muted);font-size:13px;">
        No matching addresses found.
      </div>`);
    return;
  }

  const selectedVal = $('ship-prefill-dest')?.value || '';
  const originCountry = normalizeCountryCode(storageRead('lm-shippo-origin-country') || 'CA');

  draw(listContainer, filtered.map(item => {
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
  }).join(''));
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
  screens.closeCanadaPostLabelModal();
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
    draw(icon, icName ? `<svg class="ic" aria-hidden="true" focusable="false"><use href="#ic-${icName}"/></svg>` : '');
    if (!icName) icon.textContent = item.icon;
  }
  if (clearBtn) clearBtn.style.display = 'inline-block';

  // Close the dropdown first: the fill that follows reaches out for rates, and
  // an open menu sitting over the results for the length of that call reads as
  // the click not having registered.
  setShippoDestMenuOpenState(false);

  return screens.onShippoPreFillDestChange();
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
  if (icon) draw(icon, '<svg class="ic" aria-hidden="true" focusable="false"><use href="#ic-search"/></svg>');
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
  screens.renderOrderPrefillSummary(null);
  screens.renderShippoRateReadiness();
  screens.renderShippingWalkthroughSteps();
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
    return Number(db) - Number(da);
  });
  return orders;
}

export {
  _shippoDestMasterList,
  clearShippoDestSelection,
  filterShippoDestMenu,
  getRecentShippingOrders,
  hiddenQueueOrders,
  hideQueuedOrder,
  localPickupOrderNumbers,
  nextOrderCardHtml,
  recentOrderParcelLines,
  recentOrderShippingAddress,
  renderCustomShippoDestPicker,
  selectShippoDestCustomItem,
  setShippoDestCategoryFilter,
  setShippoDestMenuOpenState,
  shipNextOrder,
  storeShippingAddress,
  toggleShippoDestDropdown,
  unhideQueuedOrder,
};
