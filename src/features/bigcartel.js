// Big Cartel — the storefront integration: connection settings, product and
// order sync, order-to-catalog matching, the address preview and copy tools,
// and the shipping-paid sync back into the ledger.
//
// The third feature lifted out of src/main.js, after Open Call and Shipping.
// Functions moved verbatim; no logic changed.
//
// This module owns the four shipping-named functions the Shipping extraction
// deliberately left behind — prefillShippingFromBigCartelOrder,
// hydrateShippingDestinationPhone, syncBigCartelShippingPaid and
// triggerBigCartelShippingSync. They read the storefront's API and cache, so
// they belong to the storefront, not to shipping. Shipping now imports the
// handful it needs from here rather than from main.js.
//
// Cycles with both main.js and shipping.js. Safe for the reason asserted in
// tests/features-boundary.test.js: nothing here runs at module-evaluation
// time, so no import is read before it is initialised.
import { BOOKS, states } from '../core/store.js';
import { deviceNotifyPrefOn, notifyDevice, renderDeviceNotifySwitches, toggleDeviceNotify } from '../lib/device-notify.js';
import { _reconFindPayment, _reconSession } from './payments-list.js';
import { syncToSheets } from '../core/sheet-queue.js';
import { classifyStripePayment } from './stripe-payments.js';
import { callCloud, hasBackend, isCloudRoute } from '../lib/cloud-api.js';
import { applyOne, commitRecoveredWebsiteOrder, getScanMemory, saveScanMemory } from './website-orders.js';
import { openM, closeM, confirmDialog } from '../lib/modal.js';
import { getFallbackShippingPhone, getShippingReconciliationOrders } from './shipping-orders.js';
import { shippingScreen } from './shipping-door.js';
import { describeParcelPlan, orderParcelPlan } from '../lib/order-parcel-prefill.js';
import {
  integrationBackoffMs,
  noteIntegrationFailure,
  noteIntegrationSuccess,
} from '../lib/integration-watch.js';
import { browserWatchState, effectiveInterval, startWatch } from '../lib/watch-schedule.js';
import {
  autoRecordBlocker,
  describeOrderOutcomes,
  dueForRefresh,
  mergeSeenOrders,
  newOrdersSince,
  seedSeenOrders,
} from '../lib/order-watch.js';
import { escapeHtml } from '../lib/html.js';
import { legacyCopy } from '../lib/clipboard.js';
import { pushAppAlert } from '../lib/app-alert.js';
import { logNotification } from '../lib/notification-log.js';
import { STORE_REVERSAL_PENDING_KEY, storeReversalsToRaise } from '../lib/store-reversals.js';
import { readStoredList } from '../lib/stored-list.js';
import { resolveCountryCode } from '../lib/countries.js';
import { fmt, getBookCurrencyCode } from '../lib/money.js';
import { normalizeShippingOrderNumber } from '../lib/shipping-reconciliation.js';
import {
  bigCartelOrderLines,
  bigCartelOrderNumber,
  buildBigCartelOrderEntry,
  splitGapByBook,
  describeGapSummary,
  findLedgerGaps,
  findRecoveredOrderConflicts,
  pendingGaps,
  sameOrderNumber,
} from '../lib/bigcartel-ledger-gap.js';
import { scheduleRender, switchTab } from '../core/navigation.js';
import { $ } from '../lib/dom.js';
import { isAuthor } from '../core/session.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { showToast } from '../lib/toast.js';
import { getReconMemory, saveReconMemory } from '../core/stripe-memory.js';
import { shippingPurchaseRowPayload } from '../lib/shipping-row.js';
import { screens } from '../core/screens.js';
import { cloud } from '../data/cloud.js';

function reconcileApplyBigCartel(idSafe) {
  const p = _reconFindPayment(idSafe);
  if (!p) return;
  const c = classifyStripePayment(p);
  if (c.scanned && typeof applyOne === 'function') {
    applyOne(c.scanned.id);
    const mem = getReconMemory();
    mem.recorded[p.id] = { bookId: c.scanned.bookId || '', num: c.ref, at: Date.now() };
    saveReconMemory(mem);
    _reconSession.logged++;
    screens.renderReconcile();
  } else {
    showToast('Order not found in scan — record it manually below', 'warn');
  }
}

function extractBigCartelAddress(orderOrAttr = {}, orderId = '', included = []) {
  const attr = orderOrAttr.attributes || orderOrAttr;
  const relationships = orderOrAttr.relationships || {};

  // Big Cartel exposes the recipient phone under a dozen different keys depending on
  // whether we are reading a flat order, a nested address object, or an included resource.
  const pickPhone = (source) => {
    if (!source || typeof source !== 'object') return '';
    const candidates = [
      source.shipping_phone, source.shipping_phone_number, source.shipping_telephone,
      source.phone, source.phone_number, source.telephone, source.mobile,
      source.customer_phone, source.customer_phone_number,
      source.buyer_phone, source.buyer_phone_number,
      source.billing_phone, source.contact_phone
    ];
    const hit = candidates.find(v => v !== null && v !== undefined && String(v).trim() !== '');
    return hit ? String(hit).trim() : '';
  };

  // Check JSON:API included lookup
  let incName = '';
  let incPhone = '';
  let incCompany = '';
  let incStreet1 = '';
  let incStreet2 = '';
  let incCity = '';
  let incState = '';
  let incZip = '';
  let incCountry = '';

  const incList = Array.isArray(included) && included.length > 0
    ? included
    : ((typeof bigCartelData !== 'undefined' && bigCartelData && bigCartelData.included) || (typeof cachedBigCartelIncluded === 'function' ? cachedBigCartelIncluded() : []));

  // Collect every relationship that can carry contact details, not just the first one:
  // the phone usually lives on shipping_address while the name lives on customer.
  const contactRefs = [];
  ['shipping_address', 'customer', 'buyer', 'billing_address', 'contact'].forEach(key => {
    const ref = relationships[key] && relationships[key].data;
    if (Array.isArray(ref)) ref.forEach(r => { if (r && r.id) contactRefs.push(r); });
    else if (ref && ref.id) contactRefs.push(ref);
  });

  if (incList.length > 0 && contactRefs.length > 0) {
    contactRefs.forEach(ref => {
      // JSON:API ids are only unique per type, so match on type as well when both sides declare it.
      const matchInc = incList.find(i => i && String(i.id) === String(ref.id)
        && (!ref.type || !i.type || String(i.type) === String(ref.type)));
      if (!matchInc || !matchInc.attributes) return;
      const iA = matchInc.attributes;
      incName = incName || iA.name || iA.recipient_name || `${iA.first_name || ''} ${iA.last_name || ''}`.trim();
      incPhone = incPhone || pickPhone(iA);
      incCompany = incCompany || iA.company || iA.company_name || '';
      incStreet1 = incStreet1 || iA.address_1 || iA.street1 || iA.address1 || '';
      incStreet2 = incStreet2 || iA.address_2 || iA.street2 || iA.address2 || '';
      incCity = incCity || iA.city || '';
      incState = incState || iA.state || iA.province || '';
      incZip = incZip || iA.zip || iA.postal_code || '';
      incCountry = incCountry || iA.country_code || iA.country || '';
    });
  }

  // Last resort: an included customer/address resource that points back at this order.
  if (!incPhone && incList.length > 0) {
    const orderKey = String(orderId || orderOrAttr.id || '');
    const related = incList.find(i => {
      if (!i || !i.attributes || !pickPhone(i.attributes)) return false;
      if (!/customer|address|buyer|contact/i.test(String(i.type || ''))) return false;
      const orderRef = i.relationships && i.relationships.order && i.relationships.order.data;
      return !orderRef || !orderKey || String(orderRef.id) === orderKey;
    });
    if (related) incPhone = pickPhone(related.attributes);
  }

  const shippingAddrObj = attr.shipping_address || {};
  const customerObj = attr.customer || {};
  const buyerObj = attr.buyer || {};
  const billingAddrObj = attr.billing_address || {};

  const nameParts = [
    attr.shipping_name,
    shippingAddrObj.name,
    shippingAddrObj.recipient_name,
    (attr.shipping_first_name || attr.shipping_last_name) ? `${attr.shipping_first_name || ''} ${attr.shipping_last_name || ''}`.trim() : '',
    (shippingAddrObj.first_name || shippingAddrObj.last_name) ? `${shippingAddrObj.first_name || ''} ${shippingAddrObj.last_name || ''}`.trim() : '',
    attr.customer_name,
    attr.buyer_name,
    (attr.buyer_first_name || attr.buyer_last_name) ? `${attr.buyer_first_name || ''} ${attr.buyer_last_name || ''}`.trim() : '',
    (attr.customer_first_name || attr.customer_last_name) ? `${attr.customer_first_name || ''} ${attr.customer_last_name || ''}`.trim() : '',
    customerObj.name,
    (customerObj.first_name || customerObj.last_name) ? `${customerObj.first_name || ''} ${customerObj.last_name || ''}`.trim() : '',
    buyerObj.name,
    (buyerObj.first_name || buyerObj.last_name) ? `${buyerObj.first_name || ''} ${buyerObj.last_name || ''}`.trim() : '',
    attr.billing_name,
    billingAddrObj.name,
    (attr.billing_first_name || attr.billing_last_name) ? `${attr.billing_first_name || ''} ${attr.billing_last_name || ''}`.trim() : '',
    (attr.first_name || attr.last_name) ? `${attr.first_name || ''} ${attr.last_name || ''}`.trim() : '',
    attr.name,
    incName
  ].filter(Boolean);

  const recipientName = (nameParts[0] || attr.buyer_email || attr.customer_email || attr.email || 'Customer').trim();

  const phoneParts = [
    pickPhone(attr),
    pickPhone(shippingAddrObj),
    pickPhone(buyerObj),
    pickPhone(customerObj),
    pickPhone(billingAddrObj),
    incPhone
  ].filter(Boolean);

  const recipientPhone = (phoneParts[0] || '').toString().trim();

  const street1 = (attr.shipping_address_1 || attr.address_1 || attr.street1 || shippingAddrObj.address_1 || shippingAddrObj.street1 || incStreet1 || '').trim();
  const street2 = (attr.shipping_address_2 || attr.address_2 || attr.street2 || shippingAddrObj.address_2 || shippingAddrObj.street2 || incStreet2 || '').trim();
  const city = (attr.shipping_city || attr.city || shippingAddrObj.city || incCity || '').trim();
  const state = (attr.shipping_state || attr.state || attr.province || shippingAddrObj.state || incState || '').trim();
  const zip = (attr.shipping_zip || attr.zip || attr.postal_code || shippingAddrObj.zip || incZip || '').trim();
  const company = (attr.shipping_company || attr.company || shippingAddrObj.company || incCompany || '').trim();

  // Big Cartel spreads the country across several fields and not every order
  // carries the same ones, so each candidate is tried until one actually
  // resolves rather than taking the first that is merely non-empty. That
  // ordering mattered: `shipping_country_id` is a Big Cartel row number, and
  // preferring it meant a real country name sitting in the next field was never
  // read — which is how a Serbian order arrived with no usable country at all.
  const countryCandidates = [
    attr.shipping_country_code,
    attr.shipping_country_name,
    attr.shipping_country,
    shippingAddrObj.country_code,
    shippingAddrObj.country,
    incCountry,
    attr.shipping_country_id,
  ];
  let country = '';
  let rawCountry = '';
  for (const candidate of countryCandidates) {
    if (!candidate) continue;
    const resolved = resolveCountryCode(candidate);
    if (!rawCountry) rawCountry = typeof candidate === 'object' ? (candidate.name || candidate.code || '') : String(candidate);
    if (resolved) { country = resolved; break; }
  }

  return {
    orderNumber: orderId || orderOrAttr.id || '',
    name: recipientName,
    company: company,
    phone: recipientPhone,
    street1,
    street2,
    city,
    state,
    zip,
    country,
    // What the storefront actually said, kept even when it could not be placed
    // — the pickers show it so an unshippable order names its own problem
    // instead of quietly presenting as a US address.
    countryRaw: rawCountry,
  };
}

let bigCartelConfig = null;
let bigCartelData = { store: null, products: [], orders: [] };
let activeBigCartelSubTab = 'products';

async function loadBigCartelConfig() {
  if (bigCartelConfig) return bigCartelConfig;
  try {
    bigCartelConfig = await cloud.loadSettings('bigCartelConfig') || { subdomain: '', username: '', password: '' };
    return bigCartelConfig;
  } catch (e) {
    console.error('Error loading Big Cartel settings:', e);
    return { subdomain: '', username: '', password: '' };
  }
}

async function renderBigCartelTab() {
  const config = await loadBigCartelConfig();
  $('bc-subdomain').value = config.subdomain || '';
  $('bc-username').value = config.username || '';
  $('bc-password').value = config.password || '';

  if (config.subdomain && config.username && config.password) {
    updateBigCartelConnectionUI(true, 'Configured (Test to Verify)');
    // Saved but never tested is neither connected nor disconnected. This used
    // to reach for `sync-dot amber` — a different component's class, plus an
    // amber modifier that was never written — so it painted plain green and
    // claimed a connection nobody had verified.
    $('bc-status-dot').className = 'bc-dot unverified';
  } else {
    updateBigCartelConnectionUI(false, 'Disconnected');
  }

  if (config.subdomain && config.username && config.password) {
    $('bc-dashboard-content').style.display = 'block';
    if (!bigCartelData.products.length && !bigCartelData.orders.length) {
      loadBigCartelData();
    } else {
      renderBigCartelStoreDetails(bigCartelData.store);
      renderBigCartelProducts(bigCartelData.products);
      renderBigCartelOrders(bigCartelData.orders);
    }
    // Paint whatever the last check found straight away, then refresh it in the
    // background. Opening this tab is the moment the publisher is asking "what
    // does the storefront say?", so a stale answer now beats a blank panel.
    renderBigCartelLedgerGaps();
    renderBigCartelGapBadge();
    autoCheckBigCartelLedgerGaps({ opened: true });
  } else {
    $('bc-dashboard-content').style.display = 'none';
  }
}

// When no Big Cartel store is saved, its menu entries, the Orders-screen
// strip and the Shipping shortcuts are hidden (the \`bc-off\` class on body).
// Past Big Cartel orders stay in the history either way. Only a settings read
// that worked decides this, so a failed read never hides it from a shop that
// still sells there.
// Big Cartel is retired for this shop (2026-11-24): it stays out of the menus
// even while an old store is still saved. Settings › All settings keeps the
// row that opens the screen, and past orders stay in history and totals.
async function refreshBigCartelVisibility() {
  document.body.classList.add('bc-off');
}

// For a shop that has left Big Cartel: forget the saved store and what the
// app had cached from it, and hide it. Typing the details in again brings
// it all back (Settings › All settings › Big Cartel).
async function stopUsingBigCartel() {
  const ok = await confirmDialog(
    'The saved store details are removed and Big Cartel is hidden from the menus. Your past Big Cartel orders stay in your history and totals. You can connect it again from Settings at any time.',
    { title: 'Stop using Big Cartel?', okLabel: 'Stop using it' },
  );
  if (!ok) return;
  try {
    const empty = { subdomain: '', username: '', password: '' };
    await cloud.saveSettings('bigCartelConfig', empty);
    bigCartelConfig = empty;
  } catch (e) {
    showToast('Couldn’t save that just now: ' + e.message, 'err');
    return;
  }
  [BC_GAP_CACHE_KEY, BC_SEEN_ORDERS_KEY, 'lm-bigcartel-orders-cache'].forEach(k => {
    try { localStorage.removeItem(k); } catch (_) { /* storage blocked */ }
  });
  bigCartelData = { store: null, products: [], orders: [] };
  _bcGapResult = null;
  renderBigCartelGapBadge();
  document.body.classList.add('bc-off');
  renderBigCartelTab();
  showToast('Big Cartel is switched off. Your past orders are still in your history.', 'ok', 5000);
}

function updateBigCartelConnectionUI(isConnected, statusText = '') {
  const dot = $('bc-status-dot');
  const txt = $('bc-status-text');

  if (isConnected) {
    dot.className = 'bc-dot connected';
    txt.textContent = statusText || 'Connected';
  } else {
    dot.className = 'bc-dot disconnected';
    txt.textContent = statusText || 'Disconnected';
  }
}

async function fetchBigCartel(endpoint, accountId = '') {
  const config = await loadBigCartelConfig();
  if (!config.subdomain || !config.username || !config.password) {
    throw new Error('Big Cartel credentials are not fully configured.');
  }

  if (!isCloudRoute('shipping') && !sheetsUrl) {
    throw new Error('Google Sheets Connection is required to proxy Big Cartel API requests.');
  }

  if (endpoint && !accountId) {
    throw new Error('Big Cartel account ID is unavailable; reload the connected store and try again.');
  }

  const url = endpoint
    ? `https://api.bigcartel.com/v1/accounts/${encodeURIComponent(accountId)}/${endpoint}`
    : `https://api.bigcartel.com/v1/accounts`;

  let data;
  if (isCloudRoute('shipping')) {
    data = await callCloud('shipping', 'bigcartel', {
      url,
      username: config.username,
      password: config.password,
      method: 'GET',
    });
  } else {
    const payload = {
      version: 2,
      action: 'proxybigcartel',
      eventId: 'bigcartel-' + Date.now(),
      payload: {
        url: url,
        username: config.username,
        password: config.password,
        method: 'GET'
      }
    };

    const res = await fetch(sheetsUrl, {
      method: 'POST',
      mode: 'cors',
      body: JSON.stringify(payload)
    });

    if (!res.ok) {
      throw new Error(`HTTP error! status: ${res.status}`);
    }

    data = await res.json();
  }
  if (data.error) {
    throw new Error(data.error);
  }

  if (data.code === undefined) {
    throw new Error(isCloudRoute('shipping')
      ? 'Could not reach the Firebase Cloud shipping proxy. Check Settings › Cloud services.'
      : "Your legacy Google Sheet script is out of date. Open Settings › Google Sheet › Legacy Apps Script setup & code, copy the latest script, and deploy a new version.");
  }

  if (data.code !== 200) {
    let apiError = '';
    try {
      const parsed = JSON.parse(data.content || '{}');
      apiError = (parsed.errors || [])
        .map(error => error.detail || error.title || error.code)
        .filter(Boolean)
        .join('; ');
    } catch (_) {
      // Keep the HTTP status when Big Cartel returns a non-JSON error body.
    }
    // The status travels as a property as well as in the sentence. The proxy
    // fetches with muteHttpExceptions, so a storefront 401 arrives here intact
    // as data.code — and without it on the Error, telling "your password
    // changed" from "you are on a train" would mean reading message text.
    const bcError = new Error(`Big Cartel API returned status ${data.code}${apiError ? `: ${apiError}` : ''}`);
    bcError.status = Number(data.code) || 0;
    throw bcError;
  }

  return JSON.parse(data.content);
}

async function testBigCartelConnection() {
  const subdomain = $('bc-subdomain').value.trim();
  const username = $('bc-username').value.trim();
  const password = $('bc-password').value.trim();

  if (!subdomain || !username || !password) {
    showToast('All credentials are required to test connection.', 'warn');
    return;
  }

  const testBtn = $('bc-test-btn');
  testBtn.disabled = true;
  testBtn.textContent = 'Testing...';
  updateBigCartelConnectionUI(false, 'Testing connection...');

  try {
    const url = `https://api.bigcartel.com/v1/accounts`;
    let data;
    if (isCloudRoute('shipping')) {
      data = await callCloud('shipping', 'bigcartel', { url, username, password, method: 'GET' });
    } else {
      const payload = {
        version: 2,
        action: 'proxybigcartel',
        eventId: 'bigcartel-test-' + Date.now(),
        payload: {
          url: url,
          username: username,
          password: password,
          method: 'GET'
        }
      };

      if (!sheetsUrl) {
        throw new Error('Google Sheets Connection URL is not set in Settings -> Sheets.');
      }

      const res = await fetch(sheetsUrl, {
        method: 'POST',
        mode: 'cors',
        body: JSON.stringify(payload)
      });

      if (!res.ok) throw new Error(`Webhook error: ${res.status}`);

      data = await res.json();
    }
    if (!data || data.error) throw new Error(data ? data.error : 'Connection failed');
    if (data.code !== 200) throw new Error(`API error ${data.code}`);

    const content = JSON.parse(data.content);
    if (content.data && content.data.length > 0) {
      showToast('✓ Connection successful!', 'ok');
      updateBigCartelConnectionUI(true, 'Connection Successful');

      const storeInfo = content.data.find(acc => acc.attributes.subdomain === subdomain) || content.data[0];
      renderBigCartelStoreDetails(storeInfo);
    } else {
      throw new Error('No account found for credentials');
    }
  } catch (e) {
    console.error('Test connection failed:', e);
    showToast('Connection failed: ' + e.message, 'err');
    updateBigCartelConnectionUI(false, 'Connection Failed');
  } finally {
    testBtn.disabled = false;
    testBtn.textContent = 'Test Connection';
  }
}

async function saveBigCartelSettings() {
  const subdomain = $('bc-subdomain').value.trim();
  const username = $('bc-username').value.trim();
  const password = $('bc-password').value.trim();

  if (!subdomain || !username || !password) {
    showToast('All credentials are required to save.', 'warn');
    return;
  }

  const saveBtn = $('bc-save-btn');
  saveBtn.disabled = true;
  saveBtn.textContent = 'Saving...';

  try {
    const config = { subdomain, username, password };
    await cloud.saveSettings('bigCartelConfig', config);
    bigCartelConfig = config;
    showToast('✓ Big Cartel credentials saved & synced', 'ok');

    $('bc-dashboard-content').style.display = 'block';
    updateBigCartelConnectionUI(true, 'Connected');

    loadBigCartelData();
  } catch (e) {
    console.error('Save failed:', e);
    showToast('Save failed: ' + e.message, 'err');
  } finally {
    saveBtn.disabled = false;
    saveBtn.textContent = 'Save Settings';
  }
}

async function loadBigCartelData() {
  const container = $('bc-products-grid');
  const list = $('bc-orders-list');

  // Load cached orders for instant render
  if (activeBigCartelSubTab === 'orders') {
    const cached = loadCachedBigCartelOrders();
    if (cached && cached.orders && cached.orders.length > 0) {
      bigCartelData.orders = cached.orders;
      bigCartelData.included = cached.included || [];
      renderBigCartelOrders(bigCartelData.orders, bigCartelData.included);
    } else {
      list.innerHTML = [1, 2, 3, 4].map(() => `
        <tr class="bc-skeleton-row">
          <td><div class="skeleton-line" style="height:14px;width:70px;"></div></td>
          <td><div class="skeleton-line" style="height:14px;width:80px;"></div></td>
          <td><div class="skeleton-line" style="height:14px;width:120px;"></div></td>
          <td><div class="skeleton-line" style="height:14px;width:140px;"></div></td>
          <td><div class="skeleton-line" style="height:14px;width:50px;"></div></td>
          <td><div class="skeleton-line" style="height:14px;width:60px;"></div></td>
          <td><div class="skeleton-line" style="height:14px;width:60px;"></div></td>
          <td><div class="skeleton-line" style="height:20px;width:75px;border-radius:var(--os-r-pill);"></div></td>
          <td><div class="skeleton-line" style="height:32px;width:90px;border-radius:var(--os-r-field);"></div></td>
        </tr>
      `).join('');
    }
  } else {
    container.innerHTML = '<div style="grid-column:1/-1; text-align:center; padding:3rem; color:var(--os-muted);">Loading products from Big Cartel...</div>';
  }

  try {
    if (!bigCartelData.store) {
      const accountsRes = await fetchBigCartel('');
      if (accountsRes.data && accountsRes.data.length > 0) {
        const subdomain = (await loadBigCartelConfig()).subdomain;
        bigCartelData.store = accountsRes.data.find(acc => acc.attributes.subdomain === subdomain) || accountsRes.data[0];
        renderBigCartelStoreDetails(bigCartelData.store);
      }
    }

    if (activeBigCartelSubTab === 'products') {
      const productsRes = await fetchBigCartel('products', bigCartelData.store.id);
      bigCartelData.products = productsRes.data || [];
      renderBigCartelProducts(bigCartelData.products, productsRes.included);
    } else {
      const ordersRes = await fetchAllBigCartelOrders(bigCartelData.store.id);
      bigCartelData.orders = ordersRes.data || [];
      bigCartelData.included = ordersRes.included || [];
      cacheBigCartelOrders(bigCartelData.orders, bigCartelData.included);
      shippingScreen.get().then(m => m.applyBigCartelTracking(bigCartelData.orders, bigCartelData.included)).catch(e => console.warn('Big Cartel tracking sync failed', e));
      renderBigCartelOrders(bigCartelData.orders, bigCartelData.included);
      await syncBigCartelShippingPaid(bigCartelData.orders);
    }
  } catch (e) {
    console.error('Error loading Big Cartel data:', e);
    showToast('Failed to load Big Cartel data: ' + e.message, 'err');
    const msg = e.message === 'Failed to fetch'
      ? 'CORS error: Check Big Cartel API or browser extensions.'
      : e.message;
    if (activeBigCartelSubTab === 'products') {
      container.innerHTML = `<div style="grid-column:1/-1; text-align:center; padding:3rem; color:var(--os-text-bad);">Failed to load products: ${escapeHtml(msg)}</div>`;
    } else {
      if (!bigCartelData.orders || bigCartelData.orders.length === 0) {
        list.innerHTML = `
          <tr>
            <td colspan="9" style="padding:0;border:none;">
              <div class="empty-state sys-empty bc-empty-state is-error">
                <div class="e-icon" aria-hidden="true">⚠️</div>
                <strong>Big Cartel orders didn't load</strong>
                <span>${escapeHtml(msg)}</span>
                <div class="sys-empty-actions">
                  <button type="button" class="btn sm outline" data-action="bc.load" style="min-height:44px;display:inline-flex;align-items:center;gap:6px;">
                    <span aria-hidden="true">🔄</span>
                    <span>Retry Connection</span>
                  </button>
                </div>
              </div>
            </td>
          </tr>
        `;
      }
    }
  }
}

function renderBigCartelStoreDetails(store) {
  if (!store) return;
  $('bc-store-card').style.display = 'block';
  $('bc-store-name').textContent = store.attributes.store_name || store.attributes.subdomain;
  const planName = store.relationships?.plan?.data?.id || 'Platinum';
  const planClass = planName.toLowerCase();
  $('bc-store-plan').innerHTML = `<span class="plan-badge ${planClass}">${planName}</span>`;
  $('bc-store-currency').textContent = store.relationships?.currency?.data?.id || 'CAD';
  $('bc-store-email').textContent = store.attributes.contact_email || '—';

  const link = $('bc-store-url');
  link.href = store.attributes.url || `https://${store.attributes.subdomain}.bigcartel.com`;
  link.textContent = store.attributes.url || `${store.attributes.subdomain}.bigcartel.com`;
}

function renderBigCartelProducts(products, included = []) {
  const container = $('bc-products-grid');
  container.innerHTML = '';

  if (!products || products.length === 0) {
    container.innerHTML = '<div style="grid-column:1/-1; text-align:center; padding:3rem; color:var(--os-muted);">No products found in this store.</div>';
    return;
  }

  const imgLookup = {};
  const optLookup = {};
  if (included && included.length > 0) {
    included.forEach(item => {
      if (item.type === 'product_images') {
        imgLookup[item.id] = item.attributes.url;
      }
      if (item.type === 'product_options') {
        optLookup[item.id] = item.attributes;
      }
    });
  }

  products.forEach(p => {
    const attr = p.attributes || {};
    let imgUrl = attr.primary_image_url;
    if (!imgUrl && p.relationships?.images?.data?.length > 0) {
      const primaryImgId = p.relationships.images.data[0].id;
      imgUrl = imgLookup[primaryImgId];
    }
    imgUrl = imgUrl || 'public/logo.png';

    let statusClass = 'bc-badge active';
    let statusLabel = attr.status || 'active';
    if (attr.status === 'hidden') statusClass = 'bc-badge hidden';
    if (attr.status === 'sold_out') statusClass = 'bc-badge sold_out';

    let optionsListHtml = '';
    let totalStock = 0;
    let hasStockTracking = false;

    if (p.relationships?.options?.data?.length > 0) {
      p.relationships.options.data.forEach(optRef => {
        const opt = optLookup[optRef.id];
        if (opt) {
          const price = parseFloat(opt.price || attr.default_price || 0).toFixed(2);
          const quantity = opt.quantity != null ? opt.quantity : '∞';
          const sold = opt.sold || 0;
          if (opt.quantity != null) {
            totalStock += opt.quantity;
            hasStockTracking = true;
          }
          optionsListHtml += `
            <div style="display:flex; justify-content:space-between; font-size:12.5px; color:var(--os-second); margin-top:2px; font-family:var(--os-font);">
              <span>${escapeHtml(opt.name || 'Default')}</span>
              <span>$${price} (Stock: ${quantity} | Sold: ${sold})</span>
            </div>
          `;
        }
      });
    }

    const price = parseFloat(attr.default_price || 0).toFixed(2);

    const card = document.createElement('div');
    card.className = 'bc-card';
    card.innerHTML = `
      <div class="bc-img-wrap">
        <img class="bc-img" src="${imgUrl}" alt="${escapeHtml(attr.name)}" loading="lazy">
      </div>
      <div class="bc-info">
        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
          <h3 class="bc-title">${escapeHtml(attr.name)}</h3>
          <span class="${statusClass}">${statusLabel}</span>
        </div>
        <div class="bc-price">$${price} CAD</div>
        <div style="border-top:1px dashed var(--os-hair); padding-top:6px; margin-top:4px;">
          <div style="font-size:12.5px; font-weight:700;  color:var(--os-muted); margin-bottom:4px;">Pricing & Options</div>
          ${optionsListHtml}
        </div>
        <div class="bc-meta-row" style="margin-top:10px; font-size:12.5px;">
          <span>Category: ${escapeHtml((attr.category_names && attr.category_names[0]) || 'Books')}</span>
          <span>Stock: ${hasStockTracking ? totalStock : '∞'}</span>
        </div>
      </div>
    `;
    container.appendChild(card);
  });
}

function extractBigCartelCustomerName(attr) {
  if (!attr) return '—';
  if (attr.customer_name && attr.customer_name.trim()) return attr.customer_name.trim();
  if (attr.buyer_name && attr.buyer_name.trim()) return attr.buyer_name.trim();
  if (attr.shipping_name && attr.shipping_name.trim()) return attr.shipping_name.trim();
  if (attr.billing_name && attr.billing_name.trim()) return attr.billing_name.trim();
  if (attr.name && attr.name.trim()) return attr.name.trim();

  const first = attr.buyer_first_name || attr.customer_first_name || attr.first_name || attr.shipping_first_name || '';
  const last = attr.buyer_last_name || attr.customer_last_name || attr.last_name || attr.shipping_last_name || '';
  const fullName = `${first} ${last}`.trim();
  if (fullName) return fullName;

  return attr.buyer_email || attr.customer_email || attr.email || '—';
}

function extractBigCartelOrderItems(order, included = [], customBooks = null) {
  if (!order) return '—';
  const attr = order.attributes || order;
  const items = [];

  const formatItemObj = (item) => {
    if (!item) return null;
    const itemAttr = item.attributes || item;
    const name = itemAttr.product_name ||
                 itemAttr.item_option_name ||
                 itemAttr.option_name ||
                 itemAttr.product_title ||
                 (itemAttr.product && (itemAttr.product.name || itemAttr.product.title)) ||
                 itemAttr.name ||
                 itemAttr.title ||
                 itemAttr.description;
    const qty = itemAttr.quantity || itemAttr.qty || 1;
    if (name) return `${escapeHtml(name)} x${qty}`;
    return null;
  };

  // 1. Direct array embedded on attributes or order object
  const rawItems = attr.line_items || attr.items || attr.order_items || attr.order_lines || attr.cart || attr.products;
  if (Array.isArray(rawItems) && rawItems.length > 0) {
    rawItems.forEach(item => {
      const formatted = formatItemObj(item);
      if (formatted) items.push(formatted);
    });
    if (items.length > 0) return items.join('<br>');
  }

  // 2. Build lookup index from JSON:API included array
  const itemLookup = {};
  if (Array.isArray(included) && included.length > 0) {
    included.forEach(inc => {
      if (inc && inc.id) {
        itemLookup[String(inc.id)] = inc;
      }
    });
  }

  const relItems = order.relationships?.items?.data ||
                   order.relationships?.line_items?.data ||
                   order.relationships?.order_items?.data ||
                   order.relationships?.products?.data || [];
  if (Array.isArray(relItems) && relItems.length > 0) {
    relItems.forEach(ref => {
      const incItem = itemLookup[String(ref.id)];
      if (incItem) {
        const formatted = formatItemObj(incItem);
        if (formatted) items.push(formatted);
      }
    });
    if (items.length > 0) return items.join('<br>');
  }

  // 3. Fallback: match order ID in included items attributes or relationships
  if (Array.isArray(included) && included.length > 0) {
    included.forEach(inc => {
      const orderRef = inc.relationships?.order?.data?.id || inc.attributes?.order_id || inc.order_id;
      if (String(orderRef) === String(order.id)) {
        const formatted = formatItemObj(inc);
        if (formatted) items.push(formatted);
      }
    });
    if (items.length > 0) return items.join('<br>');
  }

  // 4. Smart Price-Based Catalog Deduction Fallback
  const total = parseFloat(attr.total || 0);
  const tax = parseFloat(attr.tax_total || 0);
  const shipping = parseFloat(attr.shipping_total || 0);
  const netMerch = Math.max(0, total - tax - shipping);

  if (netMerch > 0) {
    const booksMap = customBooks || (typeof BOOKS !== 'undefined' ? BOOKS : {});
    const catalogBooks = Object.values(booksMap).filter(b => b && b.listPrice && parseFloat(b.listPrice) > 0);

    for (const book of catalogBooks) {
      const price = parseFloat(book.listPrice);
      if (price > 0) {
        const qtyRatio = netMerch / price;
        const roundedQty = Math.round(qtyRatio);
        if (Math.abs(qtyRatio - roundedQty) < 0.05 && roundedQty > 0) {
          items.push(`${escapeHtml(book.title)} x${roundedQty}`);
          break;
        }
      }
    }
    if (items.length > 0) return items.join('<br>');
  }

  return '—';
}

// Each catalogue title once, lowercased for matching. The orders table builds
// this a single time per render and hands it to every row, instead of every
// row lowercasing the whole catalogue (twice) for itself.
function bigCartelCatalogTitles(booksMap) {
  const catalog = [];
  for (const b of Object.values(booksMap || {})) {
    const lower = (b.title || '').toLowerCase().trim();
    if (lower) catalog.push({ title: b.title, lower });
  }
  return catalog;
}

// `itemsText` lets a caller that already ran extractBigCartelOrderItems() for
// the same order and catalogue pass the result in. That extraction re-indexes
// the whole `included` payload on every call, so the orders table would
// otherwise do it twice per row. `catalog` is the same idea for
// bigCartelCatalogTitles().
function matchBigCartelOrderToCatalog(order, included = [], customBooks = null, itemsText = null, catalog = null) {
  const booksMap = customBooks || (typeof BOOKS !== 'undefined' ? BOOKS : {});
  if (!catalog) catalog = bigCartelCatalogTitles(booksMap);

  if (catalog.length === 0) {
    return { matched: false, matchedBooks: [] };
  }

  const matchedBooks = [];

  if (itemsText == null) itemsText = extractBigCartelOrderItems(order, included, booksMap);
  if (itemsText && itemsText !== '—') {
    const itemsLower = itemsText.toLowerCase();
    const seen = new Set();
    for (const { title, lower } of catalog) {
      if (itemsLower.includes(lower) && !seen.has(title)) {
        seen.add(title);
        matchedBooks.push(title);
      }
    }
  }

  return {
    matched: matchedBooks.length > 0,
    matchedBooks: matchedBooks
  };
}

function formatBigCartelOrderAddress(order, included = []) {
  if (!order) return 'No address data available';
  const addr = extractBigCartelAddress(order, order.id, included);

  const lines = [addr.name];
  if (addr.company) lines.push(addr.company);
  if (addr.street1) lines.push(addr.street1);
  if (addr.street2) lines.push(addr.street2);

  const cityState = [addr.city, addr.state].filter(Boolean).join(', ');
  const cityStateZip = [cityState, addr.zip].filter(Boolean).join(' ');
  if (cityStateZip) lines.push(cityStateZip);
  if (addr.country) lines.push(addr.country);

  if (addr.phone) lines.push(`Phone: ${addr.phone}`);
  const attr = order.attributes || order;
  const email = attr.buyer_email || attr.customer_email || attr.email || '';
  if (email) lines.push(`Email: ${email}`);

  return lines.join('\n');
}

function copyBigCartelOrderAddress(orderId) {
  const order = findBigCartelOrderById(orderId);
  if (!order) {
    showToast('Order details not found', 'warn');
    return;
  }

  const text = formatBigCartelOrderAddress(order, getBigCartelIncluded());
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => {
      showToast('✓ Shipping address copied to clipboard', 'ok');
    }).catch(() => {
      showToast('Failed to copy to clipboard', 'err');
    });
  } else {
    legacyCopy(text);
    showToast('✓ Shipping address copied to clipboard', 'ok');
  }
}

function openBigCartelAddressPreview(orderId) {
  const order = findBigCartelOrderById(orderId);
  if (!order) {
    showToast('Order details not found', 'warn');
    return;
  }

  const attr = order.attributes || {};
  const addr = extractBigCartelAddress(order, orderId, getBigCartelIncluded());
  const email = attr.buyer_email || attr.customer_email || attr.email || attr.shipping_email || '—';

  const subtitle = $('bc-addr-order-subtitle');
  const nameEl = $('bc-addr-name');
  const linesEl = $('bc-addr-lines');
  const phoneEl = $('bc-addr-phone');
  const emailEl = $('bc-addr-email');

  if (subtitle) subtitle.textContent = `Order #${orderId} • Placed ${attr.created_at ? new Date(attr.created_at).toLocaleDateString() : ''}`;
  if (nameEl) nameEl.textContent = addr.name;
  if (linesEl) {
    const addrParts = [addr.company, addr.street1, addr.street2, [addr.city, addr.state, addr.zip].filter(Boolean).join(', '), addr.country].filter(Boolean);
    linesEl.innerHTML = addrParts.map(escapeHtml).join('<br>') || 'No street address provided';
  }
  if (phoneEl) phoneEl.textContent = `Phone: ${addr.phone || '—'}`;
  if (emailEl) emailEl.textContent = `Email: ${email}`;

  const copyBtn = $('bc-addr-copy-btn');
  if (copyBtn) {
    copyBtn.onclick = () => copyBigCartelOrderAddress(orderId);
  }

  const shipBtn = $('bc-addr-ship-btn');
  if (shipBtn) {
    shipBtn.onclick = () => {
      closeM('bc-address-preview');
      prefillShippingFromBigCartelOrder(orderId);
    };
  }

  openM('bc-address-preview');
}

// The saved cache's `included` list, parsed once and reused. The address and
// order-line readers fall back to it once per order, and every read was a full
// JSON.parse of the whole cache (orders + included, often megabytes) — hundreds
// of parses each time the Shipping tab opened. Cleared on every write here and
// when another browser tab rewrites the cache. Callers only read it.
let _cachedIncludedMemo = null;
let _cachedIncludedWatching = false;
function cachedBigCartelIncluded() {
  if (!_cachedIncludedWatching && typeof window !== 'undefined' && window.addEventListener) {
    _cachedIncludedWatching = true;
    window.addEventListener('storage', (e) => {
      if (e.key === null || e.key === 'lm-bigcartel-orders-cache') _cachedIncludedMemo = null;
    });
  }
  if (!_cachedIncludedMemo) _cachedIncludedMemo = loadCachedBigCartelOrders()?.included || [];
  return _cachedIncludedMemo;
}

function cacheBigCartelOrders(orders, included) {
  _cachedIncludedMemo = null;
  try {
    localStorage.setItem('lm-bigcartel-orders-cache', JSON.stringify({
      timestamp: Date.now(),
      orders: orders || [],
      included: included || []
    }));
  } catch (e) {
    console.warn('Failed to cache Big Cartel orders to localStorage', e);
  }
}

function loadCachedBigCartelOrders() {
  try {
    const raw = localStorage.getItem('lm-bigcartel-orders-cache');
    if (!raw) return null;
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

function getBigCartelIncluded() {
  if (typeof bigCartelData !== 'undefined' && bigCartelData && Array.isArray(bigCartelData.included) && bigCartelData.included.length > 0) {
    return bigCartelData.included;
  }
  return cachedBigCartelIncluded();
}

// The live orders once the Big Cartel tab has fetched them, else the copy saved
// from the last fetch — so order lookups still work offline or before the tab
// has been opened this session.
function getBigCartelOrders() {
  if (typeof bigCartelData !== 'undefined' && bigCartelData && bigCartelData.orders && bigCartelData.orders.length > 0) {
    return bigCartelData.orders;
  }
  return loadCachedBigCartelOrders()?.orders || [];
}

function getCachedBigCartelOrder(orderId) {
  const key = normalizeShippingOrderNumber(orderId) || String(orderId || '');
  return getBigCartelOrders().find(o => String(o.id) === String(orderId)
    || normalizeShippingOrderNumber(o.id) === key) || null;
}

/**
 * "Is this sale in my ledger?" — the one thing the orders table never said.
 *
 * Read off the last gap check rather than recomputed per row, so the table stays
 * cheap; when no check has run yet the badge is omitted entirely rather than
 * claiming an order is fine on no evidence.
 */
// The cleaned-up numbers of every order the ledger check found missing. Built
// once per table draw: checking each row against the raw list re-cleaned every
// missing number for every order (orders × gaps regex runs on a long history).
// bigCartelOrderNumber already returns a cleaned number, and cleaning is
// idempotent, so a Set lookup gives exactly what sameOrderNumber did.
function missingLedgerNumbers() {
  const set = new Set();
  for (const gap of (_bcGapResult?.missing || [])) {
    const num = normalizeShippingOrderNumber(gap.num);
    if (num) set.add(num);
  }
  return set;
}

function ledgerBadgeHtml(order, missingNums = missingLedgerNumbers()) {
  if (!_bcGapResult) return '';
  const num = bigCartelOrderNumber(order);
  if (!num) return '';
  if (isCancelledStatus(order)) return '';
  const missing = missingNums.has(num);
  return missing
    ? '<br><span class="bc-match-pill unmatched" title="This sale has never been recorded — no stock was deducted">⚠️ Not in ledger</span>'
    : '<br><span class="bc-match-pill matched" title="Recorded in your ledger">✓ In ledger</span>';
}

function renderBigCartelOrders(orders, included = []) {
  const list = $('bc-orders-list');
  list.innerHTML = '';

  if (!orders || orders.length === 0) {
    list.innerHTML = `
      <tr>
        <td colspan="9" style="padding:0;border:none;">
          <div class="empty-state sys-empty bc-empty-state">
            <div class="e-icon" aria-hidden="true">📦</div>
            <strong>No Big Cartel orders yet</strong>
            <span>No customer orders found for this shop. Make sure your Big Cartel account is connected, then fetch your latest orders.</span>
            <div class="sys-empty-actions">
              <button type="button" class="btn sm gold" data-action="bc.load" style="min-height:44px;display:inline-flex;align-items:center;gap:6px;" title="Fetch latest orders from Big Cartel">
                <span aria-hidden="true">🔄</span>
                <span>Fetch Orders</span>
              </button>
            </div>
          </div>
        </td>
      </tr>
    `;
    return;
  }

  const missingNums = missingLedgerNumbers();
  const catalog = bigCartelCatalogTitles(BOOKS);
  const rows = document.createDocumentFragment();
  orders.forEach(o => {
    const attr = o.attributes || {};
    const dateStr = attr.created_at ? new Date(attr.created_at).toLocaleDateString() : '—';
    const customer = extractBigCartelCustomerName(attr);
    const email = attr.buyer_email || attr.customer_email || attr.email || attr.shipping_email || '';

    let statusPill = 'pill gray';
    if (attr.status === 'completed') statusPill = 'pill green';
    if (attr.status === 'pending') statusPill = 'pill gold';
    if (attr.status === 'cancelled') statusPill = 'pill red';

    const itemsText = extractBigCartelOrderItems(o, included);
    const matchInfo = matchBigCartelOrderToCatalog(o, included, null, itemsText, catalog);
    let matchPillHtml = '';
    if (matchInfo.matched) {
      matchPillHtml = `<br><span class="bc-match-pill matched" title="Matches catalog inventory">✓ Matched: ${escapeHtml(matchInfo.matchedBooks.join(', '))}</span>`;
    } else {
      matchPillHtml = `<br><span class="bc-match-pill unmatched" title="Product is not linked to catalog book">⚠️ Unmatched</span>`;
    }

    // Whether this sale is in the ledger at all — the fact the table never
    // showed. Buying a label for an order that was never recorded is how a sale
    // ends up with postage, a customer and no order behind it.
    matchPillHtml += ledgerBadgeHtml(o, missingNums);

    const itemsHtml = itemsText + matchPillHtml;

    const total = parseFloat(attr.total || 0).toFixed(2);
    const tax = parseFloat(attr.tax_total || 0).toFixed(2);
    const shipping = parseFloat(attr.shipping_total || 0).toFixed(2);

    const row = document.createElement('tr');
    row.innerHTML = `
      <td style="font-family:var(--os-font); font-size:12.5px;">#${escapeHtml(o.id)}</td>
      <td>${dateStr}</td>
      <td style="font-weight:600;"><a class="bc-customer-link" data-action="bc.address" data-order="${escapeHtml(o.id)}" title="Click to view full shipping address">${escapeHtml(customer)}</a>${email ? `<br><span style="font-size:12.5px; color:var(--os-muted); font-weight:normal;">${escapeHtml(email)}</span>` : ''}</td>
      <td style="font-size:13px; line-height:1.45;">${itemsHtml}</td>
      <td class="r" style="font-family:var(--os-font);">$${tax}</td>
      <td class="r" style="font-family:var(--os-font);">$${shipping}</td>
      <td class="r" style="font-family:var(--os-font); font-weight:700; color:var(--os-ink);">$${total}</td>
      <td><span class="${statusPill}" style="font-size:12.5px; padding:3px 8px;">${attr.status || 'unknown'}</span></td>
      <td class="r" style="white-space:nowrap;">
        <button class="btn sm" data-action="bc.copyAddress" data-order="${escapeHtml(o.id)}" title="Copy recipient shipping address to clipboard" style="margin-right:4px;">
          📋 Copy
        </button>
        <button class="btn gold sm" data-action="bc.ship" data-order="${escapeHtml(o.id)}" style="margin:0; display:inline-flex; align-items:center; gap:4px;">
          <span>📦</span> Ship
        </button>
      </td>
    `;
    rows.appendChild(row);
  });
  list.appendChild(rows);
}

/**
 * Record a storefront order as a sale, if it is not recorded already.
 *
 * Called on the way to buying a label, because that is the moment the order is
 * demonstrably real and about to leave the building. Every earlier version of
 * this app left the two halves apart: the sale was recorded in one tab, the
 * parcel was shipped from another, and an order shipped without ever being
 * recorded kept its stock on the shelf forever.
 *
 * Held to `plan.autoSafe`, so it only ever fires on an order that named one
 * catalogue title outright. Anything the storefront left ambiguous — a second
 * title in the same box, an item not in the catalogue, a book deduced from the
 * amount paid — is left for the review queue on this tab, where the publisher
 * chooses the book instead of a guess moving stock behind their back.
 *
 * Returns why it did or did not act, so the caller's single message can say so.
 */
async function recordBigCartelOrderIfMissing(order, plan) {
  if (!plan || !plan.autoSafe) return { status: 'needs-review' };

  const num = bigCartelOrderNumber(order);
  if (!num) return { status: 'no-number' };
  if (bigCartelLedgerNumbers().some(existing => sameOrderNumber(existing, num))) {
    return { status: 'already-recorded' };
  }

  // findLedgerGaps is the same reader the review queue uses, run over this one
  // order. Going through it rather than around it means a cancelled order, or
  // one already present under a different spelling, is skipped here for exactly
  // the reasons it is skipped there.
  const scan = findLedgerGaps([order], getBigCartelIncluded(), {
    ledgerNumbers: bigCartelLedgerNumbers(),
    books: BOOKS,
    dismissedNums: [],
  });
  const gap = (scan.missing || [])[0];
  if (!gap) return { status: 'not-owed' };

  const bookId = plan.presetBookId;
  if (!bookId || !BOOKS[bookId]) return { status: 'needs-review' };

  const address = extractBigCartelAddress(order, order.id, getBigCartelIncluded());
  const price = gap.unitPrice != null && gap.unitPrice > 0
    ? gap.unitPrice
    : Number(BOOKS[bookId]?.listPrice || 0);
  const qty = plan.totalQty || gap.qty || 1;

  let entry;
  try {
    entry = commitRecoveredWebsiteOrder(bookId, { qty, price }, ({ stockAfter }) =>
      buildBigCartelOrderEntry(gap, {
        bookId, qty, price, stockAfter,
        address: { ...address, email: gap.email || address.email },
      }));
  } catch (error) {
    console.error('Big Cartel order auto-record failed', error);
    return { status: 'failed' };
  }

  // The review queue was built before this row existed; drop the order from it
  // so the badge and the list agree with the ledger.
  if (_bcGapResult && Array.isArray(_bcGapResult.missing)) {
    _bcGapResult.missing = _bcGapResult.missing.filter(item => !sameOrderNumber(item.num, num));
    renderBigCartelLedgerGaps();
    renderBigCartelGapBadge();
  }
  scheduleRender();

  // A label bought before the order was recorded may have been sitting in the
  // reconciliation worklist with nothing to point at. Failing to link it is not
  // failing to record the sale, so it never takes the record down with it.
  let linked = 0;
  try {
    linked = await shippingScreen.call('autoLinkPostageForOrder', entry);
  } catch (error) {
    console.warn('Postage auto-link after Big Cartel ship failed', error);
  }

  return { status: 'recorded', entry, qty, linked, bookTitle: BOOKS[bookId].title };
}

function findBigCartelOrderById(orderId) {
  return getBigCartelOrders().find(o => String(o.id) === String(orderId)) || null;
}

/**
 * What the order says is in the box, and how far that lets the app go alone.
 *
 * Both things that record a sale from an order need the same pair, and they
 * have to be derived the same way: the plan's `autoSafe` flag is what decides
 * whether stock may move without a human, so two callers computing it
 * differently would mean two different answers to the same question.
 */
function bigCartelOrderPlan(order) {
  const parcelLines = bigCartelOrderLines(order, getBigCartelIncluded(), BOOKS);
  return { parcelLines, plan: orderParcelPlan(parcelLines, BOOKS) };
}

/**
 * One press: record the sale, fill the whole shipping form from the order, and
 * fetch the rates.
 *
 * This used to fill in the recipient's address and stop, which left the
 * publisher restating what the order already said — open the package dropdown,
 * find the book, set the quantity, fix the customs value, press Calculate — and
 * left the sale itself unrecorded on a separate tab. Now the order answers all
 * of it. Buying the label is the only thing still asked for, because that is
 * the only step that spends money.
 */
async function prefillShippingFromBigCartelOrder(orderId) {
  const order = findBigCartelOrderById(orderId);
  if (!order) {
    showToast('Order details not found', 'err');
    return;
  }

  const shipping = await shippingScreen.get().catch(() => null); // it says so itself when it can't load
  if (!shipping) return;
  const addr = extractBigCartelAddress(order, orderId, getBigCartelIncluded());

  // Populate the fields on the Shipping Tab
  $('st-name').value = addr.name;
  $('st-company').value = addr.company;
  $('st-phone').value = getFallbackShippingPhone(addr.phone);
  $('st-street1').value = addr.street1;
  $('st-street2').value = addr.street2;
  $('st-city').value = addr.city;
  $('st-state').value = addr.state;
  $('st-zip').value = addr.zip;

  // Set the country dropdown. A country the storefront sent but this app cannot
  // place is called out rather than quietly swapped for the United States —
  // buying a US label for an order bound elsewhere is worse than stopping.
  const countrySelect = $('st-country');
  if (countrySelect) {
    const optionExists = addr.country
      && Array.from(countrySelect.options).some(opt => opt.value === addr.country);
    if (optionExists) {
      countrySelect.value = addr.country;
    } else if (addr.countryRaw) {
      showToast(`“${addr.countryRaw}” isn’t a country we recognize — pick the destination country before buying a label.`, 'warn');
    }
  }

  // The old verdict described a different address; check this one instead.
  shipping.destinationFilledInCode();

  // Link the order number to the shipping prefill dataset so reconciliation can trace it
  const select = $('ship-prefill-dest');
  if (select) {
    select.dataset.orderNumber = normalizeShippingOrderNumber(orderId);
    select.value = ''; // Clear select dropdown visual state
  }

  // Switch to the Shipping tab
  switchTab('shipping');

  if (!$('st-phone').value) {
    hydrateShippingDestinationPhone(orderId);
  }

  // What the order says is in the box, and how far that lets us go on our own.
  const { parcelLines, plan } = bigCartelOrderPlan(order);

  // Record before quoting: the sale is what the label is for, and a rate call
  // that fails should not be able to leave the sale unrecorded.
  const recorded = await recordBigCartelOrderIfMissing(order, plan);

  const { quoted } = await shipping.applyOrderPrefill({
    orderNumber: normalizeShippingOrderNumber(orderId),
    parcelLines,
  });

  // One message covering everything that happened, rather than a stack of them.
  const parts = [];
  if (recorded.status === 'recorded') {
    parts.push(`recorded ${recorded.qty} × ${recorded.bookTitle}`);
    if (recorded.linked) {
      parts.push(`linked ${recorded.linked} label${recorded.linked === 1 ? '' : 's'}`);
    }
  }
  const parcelNote = describeParcelPlan(plan);
  if (parcelNote) parts.push(parcelNote);
  if (quoted) parts.push('rates below');

  if (!parts.length) {
    showToast(`✓ Order #${orderId} — address filled in. Choose the package below.`);
  } else if (recorded.status === 'needs-review' && !plan.autoSafe) {
    showToast(`✓ Order #${orderId} — ${parts.join(', ')}. Check the details before buying.`, 'warn', 6000);
  } else {
    showToast(`✓ Order #${orderId} — ${parts.join(', ')}`, 'ok', 5000);
  }
}

function switchBigCartelSubTab(tabName) {
  activeBigCartelSubTab = tabName;

  const btnProducts = $('bc-btn-subtab-products');
  const btnOrders = $('bc-btn-subtab-orders');
  const secProducts = $('bc-sec-products');
  const secOrders = $('bc-sec-orders');

  if (tabName === 'products') {
    btnProducts.classList.add('active');
    btnOrders.classList.remove('active');
    secProducts.style.display = 'block';
    secOrders.style.display = 'none';
  } else {
    btnProducts.classList.remove('active');
    btnOrders.classList.add('active');
    secProducts.style.display = 'none';
    secOrders.style.display = 'block';
  }

  loadBigCartelData();
}

const BIG_CARTEL_ORDER_INCLUDES = 'items,customer,shipping_address,shipments';
// Tried in order when Big Cartel refuses an include list, so a store that
// won't send shipments still gets its customers and addresses.
const BIG_CARTEL_ORDER_INCLUDE_FALLBACKS = ['items,customer,shipping_address', 'items'];

function mergeBigCartelIncluded(target, incoming) {
  if (!Array.isArray(incoming) || incoming.length === 0) return target;
  const seen = new Set(target.map(i => `${i?.type || ''}:${i?.id || ''}`));
  incoming.forEach(item => {
    if (!item) return;
    const key = `${item.type || ''}:${item.id || ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    target.push(item);
  });
  return target;
}

async function fetchAllBigCartelOrders(storeId) {
  let allOrders = [];
  const allIncluded = [];
  let limit = 100;
  let offset = 0;
  let hasMore = true;
  let page = 1;
  let maxPages = 5;
  let includes = BIG_CARTEL_ORDER_INCLUDES;

  while (hasMore && page <= maxPages) {
    let res;
    try {
      res = await fetchBigCartel(`orders?include=${includes}&page[limit]=${limit}&page[offset]=${offset}`, storeId);
    } catch (e) {
      // Stores that reject the richer include list still need to load: step down
      // one list at a time rather than straight to items only.
      // indexOf is -1 for the full list, so it steps to the first fallback.
      const next = BIG_CARTEL_ORDER_INCLUDE_FALLBACKS[BIG_CARTEL_ORDER_INCLUDE_FALLBACKS.indexOf(includes) + 1];
      if (next) {
        console.warn(`Big Cartel rejected include=${includes}, retrying with ${next}`, e);
        includes = next;
        continue;
      }
      throw e;
    }
    if (res && res.data && res.data.length > 0) {
      allOrders = allOrders.concat(res.data);
      mergeBigCartelIncluded(allIncluded, res.included);
      if (res.data.length < limit) {
        hasMore = false;
      } else {
        offset += limit;
        page++;
      }
    } else {
      hasMore = false;
    }
  }
  return { data: allOrders, included: allIncluded };
}

async function fetchBigCartelOrderContact(orderId) {
  const rawId = String(orderId || '').trim().replace(/^#/, '');
  if (!rawId) return null;

  let accountId = bigCartelData?.store?.id || '';
  if (!accountId) {
    const accountsRes = await fetchBigCartel('');
    if (accountsRes?.data?.length) {
      const subdomain = (await loadBigCartelConfig()).subdomain;
      bigCartelData.store = accountsRes.data.find(acc => acc.attributes?.subdomain === subdomain) || accountsRes.data[0];
      accountId = bigCartelData.store?.id || '';
    }
  }
  if (!accountId) return null;

  return fetchBigCartel(`orders/${encodeURIComponent(rawId)}?include=customer,shipping_address`, accountId);
}

function rememberBigCartelDestinationPhone(orderId, phone) {
  const cleanPhone = getFallbackShippingPhone(phone);
  if (!cleanPhone) return;
  const key = normalizeShippingOrderNumber(orderId) || String(orderId || '');

  const stampOrder = (order) => {
    if (!order) return false;
    if (String(order.id) !== String(orderId) && normalizeShippingOrderNumber(order.id) !== key) return false;
    order.attributes = order.attributes || {};
    order.attributes.shipping_phone = order.attributes.shipping_phone || cleanPhone;
    return true;
  };

  if (typeof bigCartelData !== 'undefined' && Array.isArray(bigCartelData?.orders)) {
    bigCartelData.orders.forEach(stampOrder);
  }

  const cached = loadCachedBigCartelOrders();
  if (cached && Array.isArray(cached.orders)) {
    let touched = false;
    cached.orders.forEach(o => { if (stampOrder(o)) touched = true; });
    if (touched) cacheBigCartelOrders(cached.orders, cached.included || []);
  }

  // Keep the already-rendered picker entries in sync so re-selecting fills the phone.
  (shippingScreen.module()?._shippoDestMasterList || []).forEach(item => {
    if (normalizeShippingOrderNumber(item.orderNumber) !== key) return;
    try {
      const addr = JSON.parse(item.value);
      if (getFallbackShippingPhone(addr.phone)) return;
      addr.phone = cleanPhone;
      item.value = JSON.stringify(addr);
    } catch (_) {
      // A malformed entry just misses the cache refresh; the live field is already filled.
    }
  });
}

async function hydrateShippingDestinationPhone(orderId) {
  const phoneEl = $('st-phone');
  if (!phoneEl || phoneEl.value.trim() || !orderId) return;
  const key = normalizeShippingOrderNumber(orderId);
  if (!key) return;

  try {
    const res = await fetchBigCartelOrderContact(orderId);
    const order = res?.data || getCachedBigCartelOrder(orderId);
    if (!order) return;

    const addr = extractBigCartelAddress(order, orderId, res?.included || getBigCartelIncluded());
    const phone = getFallbackShippingPhone(addr.phone);
    if (!phone) return;

    rememberBigCartelDestinationPhone(orderId, phone);

    // The user may have switched destination or typed a number while we were waiting.
    const select = $('ship-prefill-dest');
    if (select && normalizeShippingOrderNumber(select.dataset.orderNumber) !== key) return;
    if (phoneEl.value.trim()) return;

    phoneEl.value = phone;
    showToast('✓ Recipient phone pulled from Big Cartel');
  } catch (e) {
    console.warn('Big Cartel phone lookup failed', e);
  }
}

// ── ORDERS THE LEDGER NEVER RECEIVED ────────────────────────────────────
//
// The Gmail scan is a lossy intake path: a confirmation email can be filtered,
// deleted, or simply older than the scan window, and when it is, the sale exists
// nowhere in this app. No history row, no stock deduction, no destination for a
// label to link to. The storefront knew about it the whole time — this section
// is the comparison that turns that knowledge into a fix.
//
// Everything here is a thin shell around src/lib/bigcartel-ledger-gap.js, which
// holds the rules, and around commitRecoveredWebsiteOrder() in main.js, which
// already owns writing a website order to the ledger. No new ledger-mutation
// code lives here on purpose.

/** Storefront statuses that are not owed a ledger row. Mirrors the pure module's rule. */
function isCancelledStatus(order) {
  const status = String(order?.attributes?.status || '').trim().toLowerCase();
  return status === 'cancelled' || status === 'canceled' || status === 'voided' || status === 'abandoned';
}

const BC_GAP_CACHE_KEY = 'lm-bc-gap-cache';
const BC_GAP_DISMISSED_KEY = 'lm-bc-gap-dismissed';
const BC_GAP_COLLAPSED_KEY = 'lm-bc-gap-collapsed';
const BC_GAP_MAX_AGE_MS = 6 * 60 * 60 * 1000;

let _bcGapResult = null;
let _bcGapConflicts = { renumber: [], duplicate: [] };
let _bcGapChecking = false;
// Whether the most recent check actually reached the storefront. Needed because
// checkBigCartelLedgerGaps() returns null for a failure and null for "not
// configured", so its own return value cannot tell the summary line below which
// happened — and it has been printing "Not checked yet." for both.
let _bcLastCheckFailed = false;

function readBcGapDismissed() {
  return readStoredList(BC_GAP_DISMISSED_KEY);
}

function writeBcGapDismissed(nums) {
  try { localStorage.setItem(BC_GAP_DISMISSED_KEY, JSON.stringify(nums)); } catch (e) { /* storage full or blocked */ }
}

function readBcGapCache() {
  try {
    const raw = JSON.parse(localStorage.getItem(BC_GAP_CACHE_KEY) || 'null');
    if (!raw || !raw.checkedAt) return null;
    return raw;
  } catch (e) { return null; }
}

function writeBcGapCache(payload) {
  try { localStorage.setItem(BC_GAP_CACHE_KEY, JSON.stringify(payload)); } catch (e) { /* storage full or blocked */ }
}

/**
 * Every order number the app already accounts for.
 *
 * getShippingReconciliationOrders() already unions applied history across all
 * books with the not-yet-applied Gmail queue, which is exactly the set that
 * matters. The scan memory's applied list is added on top: it survives a book
 * being removed from view and records orders the publisher chose to record
 * without a history row surviving, so leaving it out would offer to add an
 * order for the second time.
 */
function bigCartelLedgerNumbers() {
  const nums = new Set();
  getShippingReconciliationOrders().forEach(order => {
    const num = normalizeShippingOrderNumber(order.num || order.orderNum);
    if (num) nums.add(num);
  });
  // A website sale recorded and then voided (refunded, say) was still seen:
  // offering it again would record the reversed sale a second time.
  Object.values(states).forEach(state => (state?.hist || []).forEach(h => {
    if (!h || !h.voided || h.chan !== 'Website') return;
    const num = normalizeShippingOrderNumber(h.num);
    if (num) nums.add(num);
  }));
  const mem = getScanMemory();
  (mem.appliedNums || []).forEach(value => {
    const num = normalizeShippingOrderNumber(value);
    if (num) nums.add(num);
  });
  return Array.from(nums);
}

/** Every website history row across every book, for the placeholder repair scan. */
function allWebsiteLedgerEntries() {
  const entries = [];
  Object.values(states).forEach(state => {
    (state?.hist || []).forEach(entry => {
      if (entry && entry.chan === 'Website') entries.push(entry);
    });
  });
  return entries;
}

/** Resolve the connected store once, so both the gap check and the shipping sync can use it. */
async function ensureBigCartelStore() {
  if (bigCartelData.store) return bigCartelData.store;
  const config = await loadBigCartelConfig();
  const accountsRes = await fetchBigCartel('');
  if (accountsRes.data && accountsRes.data.length > 0) {
    bigCartelData.store = accountsRes.data.find(acc => acc.attributes.subdomain === config.subdomain) || accountsRes.data[0];
  }
  if (!bigCartelData.store) throw new Error('Big Cartel store info not found.');
  return bigCartelData.store;
}

function bigCartelConfigured(config) {
  return !!(config && config.subdomain && config.username && config.password);
}

/**
 * Compare the storefront's orders against the ledger.
 *
 * `silent` is for the automatic check that runs when the app opens: it must
 * never interrupt with a toast or leave a spinner behind if the store is not
 * configured or the network is down. The button passes silent:false and gets
 * the full reporting.
 */
/** Re-save the current result, so a set-aside decision survives a reload. */
function persistBcGapCache() {
  if (!_bcGapResult) return;
  const existing = readBcGapCache();
  writeBcGapCache({
    checkedAt: existing?.checkedAt || Date.now(),
    result: _bcGapResult,
    conflicts: _bcGapConflicts,
  });
}

async function checkBigCartelLedgerGaps({ silent = false } = {}) {
  if (_bcGapChecking) return _bcGapResult;
  const config = await loadBigCartelConfig();
  if (!bigCartelConfigured(config)) {
    if (!silent) showToast('⚠️ Big Cartel is not configured. Add your credentials first.', 'warn');
    return null;
  }
  if (!hasBackend('shipping', sheetsUrl)) {
    if (!silent) showToast('Connect Google Sheets first — it proxies the Big Cartel API.', 'warn');
    return null;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    if (!silent) showToast('You are offline — showing the last check.', 'warn');
    return _bcGapResult;
  }

  _bcGapChecking = true;
  _bcLastCheckFailed = false;
  const btn = $('bc-gap-check-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Checking…'; }
  try {
    const store = await ensureBigCartelStore();
    const ordersRes = await fetchAllBigCartelOrders(store.id);
    const bcOrders = ordersRes.data || [];
    const included = ordersRes.included || [];
    bigCartelData.orders = bcOrders;
    bigCartelData.included = included;
    cacheBigCartelOrders(bcOrders, included);
    shippingScreen.get().then(m => m.applyBigCartelTracking(bcOrders, included)).catch(e => console.warn('Big Cartel tracking sync failed', e));

    _bcGapResult = findLedgerGaps(bcOrders, included, {
      ledgerNumbers: bigCartelLedgerNumbers(),
      books: BOOKS,
      dismissedNums: readBcGapDismissed(),
    });
    _bcGapConflicts = findRecoveredOrderConflicts(bcOrders, allWebsiteLedgerEntries());
    writeBcGapCache({ checkedAt: Date.now(), result: _bcGapResult, conflicts: _bcGapConflicts });

    // Every path that talks to the storefront comes through here, so this is
    // the one place a sale nobody has seen yet can be noticed.
    announceNewBigCartelOrders(bcOrders);
    // And the one place a recorded sale the store has since refunded or
    // cancelled can be noticed.
    raiseStoreReversals(bcOrders);

    renderBigCartelLedgerGaps();
    renderBigCartelGapBadge();
    noteIntegrationSuccess('bigcartel');
    if (!silent) {
      const n = pendingGaps(_bcGapResult).length;
      showToast(n
        ? `⚠️ ${n} Big Cartel order${n === 1 ? '' : 's'} missing from your ledger`
        : '✓ Every Big Cartel order is in your ledger', n ? 'warn' : 'ok');
    }
    return _bcGapResult;
  } catch (e) {
    console.error('Big Cartel ledger gap check failed:', e);
    // Recorded, not just logged. This function returns null for a failure and
    // null for "not configured", so the caller has never been able to tell them
    // apart — a storefront that stopped answering looked exactly like one that
    // was switched off, and both looked like a quiet day.
    _bcLastCheckFailed = true;
    noteIntegrationFailure('bigcartel', e, {
      online: typeof navigator === 'undefined' || navigator.onLine !== false,
      configured: true,
    });
    if (!silent) showToast('Could not check Big Cartel: ' + e.message, 'err');
    return null;
  } finally {
    _bcGapChecking = false;
    if (btn) { btn.disabled = false; btn.textContent = 'Check for missing orders'; }
  }
}

/**
 * The automatic check, run once when the app has finished loading.
 *
 * Served from cache when a check ran recently, so switching tabs never costs a
 * round trip, and always silent — its whole job is to put a number on the tab
 * badge before anyone thinks to look.
 */
// Big Cartel is retired (the shop stopped selling there in November 2026) and
// stays hidden, so nothing asks the storefront on its own any more: no
// missing-order check at start-up and no order watch. The screen, reached from
// Settings, still works when opened by hand.
const BIG_CARTEL_BACKGROUND_CHECKS = false;

async function autoCheckBigCartelLedgerGaps({ opened = false } = {}) {
  if (!BIG_CARTEL_BACKGROUND_CHECKS && !opened) return;
  const cached = readBcGapCache();
  if (cached?.result && (Date.now() - cached.checkedAt) < BC_GAP_MAX_AGE_MS) {
    // Restored whole, counts included, so the summary line still reports what
    // was actually checked rather than re-deriving it from the missing list.
    _bcGapResult = cached.result;
    _bcGapConflicts = cached.conflicts || { renumber: [], duplicate: [] };
    renderBigCartelLedgerGaps();
    renderBigCartelGapBadge();
    return;
  }
  await checkBigCartelLedgerGaps({ silent: true });
}

// ─── Watching for orders that arrive while the app is open ────────────────
//
// The storefront check ran once, at boot, and said nothing. That is fine for a
// tab badge and useless for a sale: a publisher who opens the app at nine and
// leaves it open all day never hears about the order placed at eleven, and the
// only evidence when they finally reload is a small number on a tab they had no
// reason to look at.
//
// So the app keeps asking, and when the answer contains a sale it has not seen
// before it says so out loud. The rules for all of that — what counts as new,
// when another request is worth making, and what to say — live in
// lib/order-watch.js, where they can be tested without a browser. What is here
// is the storage, the timers and the card.

const BC_SEEN_ORDERS_KEY = 'lm-bc-seen-orders';
const BC_ORDER_WATCH_INTERVAL_MS = 5 * 60 * 1000;

let _bcWatchStarted = false;
let _bcLastOrderCheckAt = 0;
let _newOrderAlert = null;

function readSeenOrders() {
  try {
    const raw = JSON.parse(localStorage.getItem(BC_SEEN_ORDERS_KEY) || 'null');
    return Array.isArray(raw) ? raw : null;
  } catch (e) { return null; }
}

function writeSeenOrders(nums) {
  try { localStorage.setItem(BC_SEEN_ORDERS_KEY, JSON.stringify(nums)); } catch (e) { /* storage full or blocked */ }
}

/**
 * Notice the sales in this batch that have never been announced, and say so.
 *
 * The first run is deliberately silent: with nothing remembered, every order on
 * the store is "new", and a publisher installing this against three years of
 * history should be told about their next sale, not woken up by all of them.
 * That run seeds the list instead, so the very next order is the first thing
 * this ever mentions.
 */
function announceNewBigCartelOrders(bcOrders = []) {
  const stored = readSeenOrders();
  const seeded = Array.isArray(stored);

  if (!seeded) {
    writeSeenOrders(seedSeenOrders(bcOrders));
    return [];
  }

  const fresh = newOrdersSince(bcOrders, stored, { seeded: true });
  if (!fresh.length) return [];

  writeSeenOrders(mergeSeenOrders(stored, fresh.map(entry => entry.num)));
  // Not awaited: the check that found these must not wait on the ledger writes
  // and label linking before it can report. The card appears once the orders
  // have been dealt with, saying what was done rather than what is still to do.
  handleNewBigCartelOrders(fresh, bcOrders).catch(error => {
    console.error('Handling new Big Cartel orders failed', error);
    showNewOrderAlert(fresh.map(entry => ({ ...entry, outcome: 'off' })));
  });
  return fresh;
}

/**
 * Recorded website sales the store has since refunded or cancelled.
 *
 * Offered for reversal rather than reversed: only the publisher knows whether
 * the book came back. The void itself is the ledger's job and lives in
 * stripe-reversals.js (reverseStoreOrdersFromAlert); this finds them, marks each row so it
 * is raised once, and says so.
 */
function raiseStoreReversals(bcOrders = []) {
  if (isAuthor()) return;
  const rows = [];
  Object.entries(states).forEach(([bookId, state]) => {
    (state?.hist || []).forEach(entry => rows.push({ bookId, entry }));
  });
  const found = storeReversalsToRaise(bcOrders, rows);
  if (!found.length) return;

  const touched = new Set();
  found.forEach(item => {
    const row = (states[item.bookId]?.hist || []).find(h => h && h.sheetsId === item.sheetsId);
    if (row) { row.storeReversalNoted = item.full ? 'full' : 'partial'; touched.add(item.bookId); }
  });
  touched.forEach(bookId => window.saveState(bookId));

  const pending = readStoredList(STORE_REVERSAL_PENDING_KEY);
  found.forEach(item => { if (!pending.some(p => p.sheetsId === item.sheetsId)) pending.push(item); });
  try { localStorage.setItem(STORE_REVERSAL_PENDING_KEY, JSON.stringify(pending)); } catch (e) { /* storage full */ }

  const full = pending.filter(item => item.full);
  const partial = found.filter(item => !item.full);
  const copies = full.reduce((sum, item) => sum + (item.qty || 0), 0);
  const parts = [];
  if (full.length) {
    parts.push(`${full.length === 1 ? `Order ${full[0].num} was` : `${full.length} orders were`} refunded or cancelled on your store after being recorded. Reversing puts ${copies} cop${copies === 1 ? 'y' : 'ies'} back in stock and takes the sale${full.length === 1 ? '' : 's'} out of your earnings.`);
  }
  if (partial.length) {
    parts.push(`${partial.length === 1 ? `Order ${partial[0].num} was` : `${partial.length} orders were`} partly refunded — check whether any copies came back.`);
  }
  pushAppAlert({
    id: 'store-reversals',
    icon: '↩️',
    title: full.length ? 'A website order was reversed on your store' : 'A website order was partly refunded',
    detail: parts.join(' '),
    actionLabel: 'Review reversals',
    action: ['switchTab', 'todo'],
  });
}

const BC_AUTO_RECORD_KEY = 'lm-bc-auto-record';

/**
 * Whether new orders are recorded the moment they are spotted. On unless the
 * publisher has switched it off: an order that sits unrecorded is the problem
 * this exists to solve, so the safe default is to record.
 */
function autoRecordEnabled() {
  try { return localStorage.getItem(BC_AUTO_RECORD_KEY) !== '0'; } catch (e) { return true; }
}

/** Whether she asked for a notification on this device when an order comes in. */
function orderNotifyEnabled() {
  return deviceNotifyPrefOn('orders');
}

/**
 * Record each new order that can safely be recorded, then say what happened.
 *
 * Sequential on purpose: each record reads the ledger the previous one just
 * wrote, so two orders for the same book both see the stock the other left.
 * Every order ends with an outcome, including the ones left alone, so the card
 * can say exactly which sales still need the publisher.
 */
async function handleNewBigCartelOrders(fresh = [], bcOrders = []) {
  const outcomes = [];
  const auto = autoRecordEnabled() && !isAuthor();
  for (const entry of fresh) {
    if (!auto) { outcomes.push({ ...entry, outcome: 'off' }); continue; }
    const order = bcOrders.find(o => String(o.id) === String(entry.orderId))
      || findBigCartelOrderById(entry.orderId || entry.num.replace(/^#/, ''));
    if (!order) { outcomes.push({ ...entry, outcome: 'review', reason: 'failed' }); continue; }

    const { plan } = bigCartelOrderPlan(order);
    const blocker = autoRecordBlocker(order, plan);
    if (blocker) { outcomes.push({ ...entry, outcome: 'review', reason: blocker }); continue; }

    const bookId = plan.presetBookId;
    const stockBefore = Number(states[bookId]?.stock);
    let recorded;
    try {
      recorded = await recordBigCartelOrderIfMissing(order, plan);
    } catch (error) {
      console.error('Automatic record of a new order failed', error);
      recorded = { status: 'failed' };
    }

    if (recorded.status === 'recorded') {
      // Flagged so "What's been happening" can say the app did this itself.
      // Not part of the row's identity (see merge-state.js), so it cannot
      // split one order into two rows across devices.
      if (recorded.entry) { recorded.entry.autoRecorded = true; window.saveState(bookId); }
      outcomes.push({
        ...entry,
        outcome: 'recorded',
        qty: recorded.qty,
        bookTitle: recorded.bookTitle,
        stockBefore,
        stockLeft: Number(states[bookId]?.stock),
        threshold: Number(BOOKS[bookId]?.threshold),
        linked: recorded.linked || 0,
      });
    } else if (recorded.status === 'already-recorded' || recorded.status === 'not-owed') {
      outcomes.push({ ...entry, outcome: 'already' });
    } else {
      outcomes.push({ ...entry, outcome: 'review', reason: recorded.status === 'needs-review' ? 'guessed' : 'failed' });
    }
  }

  showNewOrderAlert(outcomes);
  notifyDeviceNewOrders(outcomes);
  return outcomes;
}

/**
 * Put the same news on the device itself, for the times the app is open in a
 * background tab. Best-effort: a browser that blocks or lacks notifications
 * must never get in the way of the ledger write that already happened.
 */
function notifyDeviceNewOrders(outcomes) {
  if (!outcomes?.length) return;
  const said = describeOrderOutcomes(outcomes);
  notifyDevice({
    kind: 'orders',
    title: said.title,
    body: said.detail,
    tag: 'lm-bc-new-orders',
    // Orders that need a decision open the website orders screen; news that
    // needs nothing opens the list of what was said.
    open: said.needsYou ? { to: 'tab', tab: 'bigcartel' } : null,
  });
}

/** Reflect both switches on the Big Cartel tab, including a permission revoked outside the app. */
function renderOrderAutomationToggles() {
  const auto = $('bc-auto-record-cb');
  if (auto) auto.checked = autoRecordEnabled();
  renderDeviceNotifySwitches();
}

function toggleBigCartelAutoRecord() {
  const cb = $('bc-auto-record-cb');
  if (!cb) return;
  try { localStorage.setItem(BC_AUTO_RECORD_KEY, cb.checked ? '1' : '0'); } catch (e) { /* storage blocked */ }
  showToast(cb.checked
    ? '✓ New website orders will be recorded and stock updated automatically'
    : 'New website orders will wait for you to record them');
}

function toggleBigCartelOrderNotify() {
  const cb = $('bc-order-notify-cb');
  if (cb) return toggleDeviceNotify('orders', cb.checked, showToast);
}

/**
 * The card that says a sale came in.
 *
 * Deliberately not a toast. A toast is three seconds long and this exists
 * precisely for the moments nobody was watching the screen — a notification you
 * have to already be looking at to see is not a notification. It stays until it
 * is dismissed or acted on.
 *
 * A single order gets the shipping button, because one press from here now
 * records the sale, fills the whole label form and fetches the rates. Several
 * get the review list instead: there is no single order to ship.
 */
function showNewOrderAlert(entries) {
  const card = $('new-order-alert');
  if (!card || !entries?.length) return;

  // Orders that arrive in separate batches accumulate rather than replacing one
  // another — the second sale of the morning must not erase the first before
  // the publisher has read it.
  const merged = [...(_newOrderAlert?.entries || [])];
  entries.forEach(entry => {
    if (!merged.some(existing => existing.num === entry.num)) merged.push(entry);
  });
  _newOrderAlert = { entries: merged };

  const said = describeOrderOutcomes(merged);
  const single = merged.length === 1 ? merged[0] : null;
  // Record only makes sense for an order nobody has recorded yet and that the
  // app could not record itself — never next to "New order recorded".
  const canRecord = !!single && (single.outcome === 'off' || single.reason === 'failed');
  const title = $('new-order-alert-title');
  const detail = $('new-order-alert-detail');
  const ship = $('new-order-alert-ship');
  const record = $('new-order-alert-record');
  const review = $('new-order-alert-review');

  if (title) title.textContent = said.title;
  if (detail) detail.textContent = said.detail;
  // Both single-order actions work on the first entry, so both disappear once
  // several have stacked up — a button that silently picks one of four orders
  // to move stock for is worse than no button.
  if (ship) ship.hidden = merged.length !== 1;
  if (record) record.hidden = !canRecord;
  if (review) {
    review.textContent = said.needsYou && !canRecord
      ? (single ? 'Sort it out' : 'Review orders')
      : (single ? 'Review' : 'Review orders');
    review.classList.toggle('gold', said.needsYou && !canRecord);
  }
  card.dataset.tone = said.needsYou ? 'warn' : 'ok';

  card.hidden = false;

  // Into the notification history as well, so the sale can be read about
  // after this card is dismissed or the app reloads.
  logNotification({
    id: 'new-orders',
    icon: '🛒',
    title: said.title,
    detail: said.detail,
    tone: said.needsYou ? 'pending' : '',
    actionLabel: said.needsYou ? 'Sort it out' : 'Review',
    action: [['$stop'], ['reviewNewOrdersFromAlert']],
  });
  if (typeof window !== 'undefined' && typeof window.onNotificationLogged === 'function') {
    try { window.onNotificationLogged(); } catch (e) { /* repaint only */ }
  }
}

function dismissNewOrderAlert(event) {
  if (event) event.stopPropagation();
  _newOrderAlert = null;
  const card = $('new-order-alert');
  if (card) card.hidden = true;
}

/** Ship the one new order straight from the card — the whole flow, one press. */
function shipNewOrderFromAlert(event) {
  if (event) event.stopPropagation();
  const entry = _newOrderAlert?.entries?.[0];
  dismissNewOrderAlert();
  if (!entry) return;
  prefillShippingFromBigCartelOrder(entry.orderId || entry.num.replace(/^#/, ''));
}

/**
 * Take the stock off the shelf without going near the shipping form.
 *
 * "Ship it" already records the sale — it does that before quoting rates, so a
 * rate call that fails cannot leave the sale unrecorded. But it also switches
 * to the Shipping tab, fills the whole address form, chases a phone number and
 * asks the carrier for prices. For an order being fulfilled next week, or handed
 * over in person, all of that is a detour through a screen built for buying
 * postage to reach the one step that actually mattered.
 *
 * Same guard as every other automatic record: held to `plan.autoSafe`, so stock
 * only ever moves on an order that named one catalogue title outright. Anything
 * the storefront left ambiguous goes to the review queue where the publisher
 * picks the book, rather than a guess moving stock behind their back.
 */
async function recordNewOrderFromAlert(event) {
  if (event) event.stopPropagation();
  const entry = _newOrderAlert?.entries?.[0];
  if (!entry) return;

  const order = findBigCartelOrderById(entry.orderId || entry.num.replace(/^#/, ''));
  if (!order) { showToast('Order details not found', 'err'); return; }

  const { plan } = bigCartelOrderPlan(order);
  const recorded = await recordBigCartelOrderIfMissing(order, plan);

  // An order the app will not record on its own is the one case worth keeping
  // the publisher's attention: the card goes, but they land on the queue that
  // asks which book it was, rather than being told "no" and left where they are.
  if (recorded.status === 'needs-review') {
    dismissNewOrderAlert();
    switchTab('bigcartel');
    showToast(`${entry.num} needs you to pick the book before it can be recorded.`, 'warn', 6000);
    return;
  }

  // Nothing was written and nothing can be, so leave the card up: "Ship it" is
  // still there, and dismissing would look like the sale had been dealt with.
  if (recorded.status === 'failed' || recorded.status === 'no-number') {
    showToast(`Could not record ${entry.num}. Try shipping it instead.`, 'err', 6000);
    return;
  }

  dismissNewOrderAlert();

  if (recorded.status === 'recorded') {
    const linked = recorded.linked
      ? `, linked ${recorded.linked} label${recorded.linked === 1 ? '' : 's'}`
      : '';
    showToast(`✓ Recorded ${recorded.qty} × ${recorded.bookTitle}${linked} — stock updated`, 'ok', 5000);
    return;
  }

  // already-recorded / not-owed: the ledger is right either way, and saying so
  // is better than a silent dismiss that looks like nothing happened.
  showToast(`${entry.num} was already in your ledger — nothing to record.`);
}

/** Open the storefront tab to work through them. */
function reviewNewOrdersFromAlert(event) {
  if (event) event.stopPropagation();
  dismissNewOrderAlert();
  switchTab('bigcartel');
}

/**
 * Ask the storefront again, but only when it would not be wasted.
 *
 * Every gate lives in dueForRefresh(); this supplies the state it judges.
 * `_bcGapChecking` is passed as `busy` so a poll that lands while the publisher
 * is mid-check does not queue a second identical request behind it.
 */
async function refreshBigCartelOrdersIfDue({ force = false } = {}) {
  const config = await loadBigCartelConfig().catch(() => null);
  const ready = bigCartelConfigured(config) && hasBackend('shipping', sheetsUrl);
  const { online, visible } = browserWatchState();
  const due = force
    ? ready && !_bcGapChecking && online
    : dueForRefresh({
      lastCheckedAt: _bcLastOrderCheckAt,
      now: Date.now(),
      // Widened once the storefront has refused twice running, so a dead
      // endpoint is not asked every five minutes for the rest of the day.
      intervalMs: effectiveInterval(
        BC_ORDER_WATCH_INTERVAL_MS,
        integrationBackoffMs('bigcartel', BC_ORDER_WATCH_INTERVAL_MS),
      ),
      online,
      configured: ready,
      // A background tab is still worth watching when she asked to be notified
      // on this device — that is the only moment a notification is any use.
      visible: visible || orderNotifyEnabled(),
      busy: _bcGapChecking,
    });
  if (!due) return false;

  _bcLastOrderCheckAt = Date.now();
  try {
    await checkBigCartelLedgerGaps({ silent: true });
    return true;
  } catch (error) {
    // A failed poll is not worth interrupting anyone over; the next one will
    // try again, and the sync chip already reports a dead connection.
    console.warn('Big Cartel order watch failed', error);
    return false;
  }
}

/**
 * Start watching. Three triggers, because a PWA is used in three ways: left
 * open on a desk (the timer), switched back to from another app (visibility),
 * and picked up again after the signal came back (online).
 */
function startBigCartelOrderWatch() {
  if (!BIG_CARTEL_BACKGROUND_CHECKS) return;
  if (_bcWatchStarted || typeof window === 'undefined') return;
  _bcWatchStarted = true;
  // Seeded from when the storefront was actually last asked, not from now: the
  // boot check is often served from a cache hours old, and starting the clock
  // here would mean the app opens on a stale answer and sits on it.
  _bcLastOrderCheckAt = Number(readBcGapCache()?.checkedAt) || 0;

  // Timer, return-to-app and reconnect, from the shared scheduler rather than
  // wired by hand here — the same three triggers every other unattended check
  // uses, so there is one place they can be reasoned about.
  startWatch(() => { refreshBigCartelOrdersIfDue(); }, { intervalMs: BC_ORDER_WATCH_INTERVAL_MS });
}

/** Storefront orders waiting for the publisher in the review queue. For the To-do list. */
function bigCartelOrdersToReview() {
  return pendingGaps(_bcGapResult).length;
}

/** The count badge on the Big Cartel tab button and the Website orders strip. */
function renderBigCartelGapBadge() {
  const total = pendingGaps(_bcGapResult).length
    + (_bcGapConflicts?.renumber?.length || 0)
    + (_bcGapConflicts?.duplicate?.length || 0);
  document.querySelectorAll('.bc-gap-badge').forEach(node => {
    node.textContent = total ? String(total) : '';
    node.hidden = !total;
  });
  const strip = $('web-bc-gap-strip');
  if (strip) {
    const missing = pendingGaps(_bcGapResult).length;
    strip.hidden = !missing;
    if (missing) {
      const label = $('web-bc-gap-strip-text');
      if (label) {
        label.textContent = `${missing} Big Cartel order${missing === 1 ? '' : 's'} ${missing === 1 ? 'is' : 'are'} not in your ledger. Stock has not been deducted for ${missing === 1 ? 'it' : 'them'}.`;
      }
    }
  }
}

/** The catalogue as a list. BOOKS is already across the seam; BOOK_LIST would be a second name for the same data. */
function catalogBooks() {
  return Object.values(BOOKS).filter(book => book && book.id);
}

/**
 * Whether the review queue is rolled up.
 *
 * Worth remembering across visits rather than resetting each time: a publisher
 * working through a long backlog will roll it up to get at the products and
 * orders below it, and having it spring open on every visit to the tab makes
 * the rest of the screen unreachable again. The header and its count stay
 * visible either way, so rolling it up hides the work, never the warning.
 */
function bcGapCollapsed() {
  try { return localStorage.getItem(BC_GAP_COLLAPSED_KEY) === '1'; } catch (e) { return false; }
}

function toggleBigCartelGapPanel() {
  const next = !bcGapCollapsed();
  try { localStorage.setItem(BC_GAP_COLLAPSED_KEY, next ? '1' : '0'); } catch (e) { /* storage blocked */ }
  renderBigCartelLedgerGaps();
}

function applyBcGapCollapsed() {
  const panel = $('bc-gap-panel');
  const btn = $('bc-gap-collapse-btn');
  if (!panel) return false;
  const collapsed = bcGapCollapsed();
  panel.dataset.collapsed = collapsed ? 'true' : 'false';
  if (btn) {
    btn.textContent = collapsed ? 'Show list' : 'Hide list';
    btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  }
  return collapsed;
}

function gapBookOptions(selectedId) {
  return catalogBooks().map(book =>
    `<option value="${escapeHtml(book.id)}"${book.id === selectedId ? ' selected' : ''}>${escapeHtml(book.title)}</option>`
  ).join('');
}

function renderBigCartelLedgerGaps() {
  const panel = $('bc-gap-panel');
  if (!panel) return;
  renderOrderAutomationToggles();
  const summary = $('bc-gap-summary');
  const list = $('bc-gap-list');
  const repairs = $('bc-gap-repairs');
  if (summary) {
    // Three states, not two. A check that could not reach Big Cartel used to
    // read "Not checked yet." — identical to one that had simply never run —
    // which is precisely the wrong thing to tell someone whose storefront has
    // stopped answering.
    if (_bcGapResult) summary.textContent = describeGapSummary(_bcGapResult);
    else if (_bcLastCheckFailed) summary.textContent = 'Big Cartel could not be reached, so this list may be out of date.';
    else summary.textContent = 'Not checked yet.';
  }

  // Rolled up: the summary above still reports the count, so nothing is hidden
  // that needs acting on. Building the rows anyway would mean assembling a book
  // dropdown per order for a list nobody is looking at.
  if (applyBcGapCollapsed()) {
    if (list) list.innerHTML = '';
    if (repairs) repairs.innerHTML = '';
    return;
  }

  const missing = _bcGapResult?.missing || [];
  if (list) {
    list.innerHTML = pendingGaps(_bcGapResult).length
      ? missing.map(gapRowHtml).join('')
      : `<div class="empty-state" style="padding:1.5rem;">
           <div class="e-icon">✓</div>
           Every Big Cartel order is recorded in your ledger.
           <div style="font-size:12.5px;color:var(--os-muted);margin-top:6px;">${autoRecordEnabled()
             ? 'New orders are recorded automatically while the app is open.'
             : 'Nothing to add. Run the check again after your next sale.'}</div>
         </div>`;
  }

  if (repairs) {
    const rows = [
      ..._bcGapConflicts.renumber.map(c => repairRowHtml(c, 'renumber')),
      ..._bcGapConflicts.duplicate.map(c => repairRowHtml(c, 'duplicate')),
    ];
    repairs.innerHTML = rows.join('');
    const wrap = $('bc-gap-repairs-wrap');
    if (wrap) wrap.hidden = !rows.length;
  }
}

function gapRowHtml(gap) {
  const idSafe = escapeHtml(gap.orderId || gap.num);

  // A row the publisher just set aside collapses in place rather than
  // vanishing. Most of this list is old pre-app sales being cleared one by one,
  // and the only other way back from a mis-click is restoring every set-aside
  // order at once — which would undo eighty deliberate decisions to fix one
  // accident.
  if (gap.setAside) {
    return `<div class="bc-gap-row bc-gap-row-aside" data-order="${idSafe}">
      <div class="bc-gap-copy">
        <strong>${escapeHtml(gap.num)}</strong>
        <span>Set aside · ${escapeHtml(gap.customer || gap.email || 'Customer')}</span>
      </div>
      <div class="bc-gap-decision">
        <button class="btn sm" type="button" data-order="${idSafe}" data-action="bc.undoSetAside">Undo</button>
      </div>
    </div>`;
  }

  const items = gap.lines.length
    ? gap.lines.map(line => `${escapeHtml(line.title)} ×${line.qty}`).join(', ')
    : 'No items listed by the storefront';
  // A book resolved from the price rather than the product name is a guess, and
  // a guess that moves stock has to say so before it is accepted.
  const guess = gap.confidence === 'price'
    ? '<span class="pill amber" style="font-size:12.5px;">Book guessed from price — check it</span>'
    : (gap.confidence === 'none' ? '<span class="pill red" style="font-size:12.5px;">Pick the book</span>' : '');
  // The dismiss is a corner ✕ rather than a labelled button, and it does not ask
  // for confirmation. Clearing a backlog of old sales the publisher already
  // entered by hand means pressing it dozens of times in a row; a dialog each
  // time would make the honest answer ("this one is already recorded") the most
  // expensive one to give. The Undo above is what makes skipping the dialog safe.
  return `<div class="bc-gap-row" data-order="${idSafe}">
    <button class="bc-gap-dismiss" type="button" data-order="${idSafe}"
      data-action="bc.setAside"
      title="Set aside — already recorded, or not a sale"
      aria-label="Set aside order ${escapeHtml(gap.num)} — already recorded, or not a sale">&#10005;</button>
    <div class="bc-gap-copy">
      <strong>${escapeHtml(gap.num)}</strong>
      <span>${escapeHtml(gap.date || 'Date unknown')} · ${escapeHtml(gap.customer || gap.email || 'Customer')}</span>
      <small>${escapeHtml(items)} · ${escapeHtml(fmt(gap.totalPaid || 0, 'CAD'))} paid</small>
      ${guess}
    </div>
    <div class="bc-gap-decision">
      <label for="bc-gap-book-${idSafe}">Book</label>
      <select id="bc-gap-book-${idSafe}" aria-label="Book sold on order ${escapeHtml(gap.num)}">${gapBookOptions(gap.bookId || catalogBooks()[0]?.id)}</select>
      <label for="bc-gap-qty-${idSafe}">Copies</label>
      <input id="bc-gap-qty-${idSafe}" type="number" inputmode="numeric" min="1" step="1" value="${gap.qty || 1}" aria-label="Copies sold on order ${escapeHtml(gap.num)}">
      <div class="bc-gap-actions">
        <button class="btn gold sm" type="button" data-order="${idSafe}" data-action="bc.addToLedger">Add to ledger</button>
      </div>
    </div>
  </div>`;
}

function repairRowHtml(conflict, kind) {
  const isDuplicate = kind === 'duplicate';
  return `<div class="bc-gap-row bc-gap-repair" data-placeholder="${escapeHtml(conflict.placeholderNum)}">
    <div class="bc-gap-copy">
      <strong>${escapeHtml(conflict.placeholderNum)} → ${escapeHtml(conflict.realNum)}</strong>
      <span>${escapeHtml(conflict.customer || 'Customer')} · ${escapeHtml(conflict.date || 'Date unknown')}</span>
      <small>${isDuplicate
        ? 'This sale is recorded twice — once under a placeholder number and once properly. Stock was deducted twice.'
        : 'Recorded under a placeholder number. Renaming it to the real order number links it to the storefront and stops a second copy being added later.'}</small>
    </div>
    <div class="bc-gap-decision">
      <div class="bc-gap-actions">
        ${isDuplicate
          ? `<button class="btn danger-btn sm" type="button" data-placeholder="${escapeHtml(conflict.placeholderNum)}" data-action="bc.voidDuplicate">Void the duplicate</button>`
          : `<button class="btn gold sm" type="button" data-placeholder="${escapeHtml(conflict.placeholderNum)}" data-real="${escapeHtml(conflict.realNum)}" data-action="bc.renumber">Use the real order number</button>`}
      </div>
    </div>
  </div>`;
}

function findGap(orderId) {
  return (_bcGapResult?.missing || []).find(gap =>
    String(gap.orderId) === String(orderId) || sameOrderNumber(gap.num, orderId)
  );
}

/**
 * Add one storefront order to the ledger.
 *
 * The write itself is commitRecoveredWebsiteOrder() in main.js — the same
 * function the shipping worklist's recovery uses, which already handles the
 * stock decrement, the channel stats, the history row, the applied-numbers
 * memory that stops a later Gmail scan double-applying, the Sheets rows, the
 * low-stock warning and the save. Only the entry differs, and that is built by
 * the pure module in the shape applyOne() writes.
 */
async function addBigCartelOrderToLedger(orderId) {
  const gap = findGap(orderId);
  if (!gap) { showToast('That order is no longer in the list — run the check again', 'warn'); return; }
  if (!catalogBooks().length) { showToast('Add a book to your catalogue first', 'warn'); return; }

  const idSafe = gap.orderId || gap.num;
  const bookId = $(`bc-gap-book-${idSafe}`)?.value || gap.bookId;
  const qty = Math.max(1, parseInt($(`bc-gap-qty-${idSafe}`)?.value || String(gap.qty || 1), 10) || 1);
  if (!bookId || !BOOKS[bookId]) { showToast('Choose which book was sold', 'warn'); return; }

  // Guard against the review list being stale: another device, or an earlier
  // click, may have recorded this order since the check ran. Adding it twice is
  // exactly the failure this feature exists to prevent.
  if (bigCartelLedgerNumbers().some(num => sameOrderNumber(num, gap.num))) {
    showToast(`${gap.num} is already in your ledger`, 'warn');
    _bcGapResult.missing = _bcGapResult.missing.filter(item => item !== gap);
    renderBigCartelLedgerGaps();
    renderBigCartelGapBadge();
    return;
  }

  const cached = getCachedBigCartelOrder(gap.orderId) || bigCartelData.orders.find(o => String(o.id) === String(gap.orderId));
  const address = cached ? extractBigCartelAddress(cached, gap.orderId, getBigCartelIncluded()) : {};
  const price = gap.unitPrice != null && gap.unitPrice > 0
    ? gap.unitPrice
    : Number(BOOKS[bookId]?.listPrice || 0);

  // An order with several different titles is split per book, unless the
  // publisher picked a different book in the row (then they chose one on purpose).
  const split = bookId === gap.bookId ? splitGapByBook(gap) : null;
  if (split && split.blocked) {
    showToast(`${gap.num} has several titles and at least one isn't in your catalogue, so it can't be added in one click. Record each book by hand.`, 'warn', 8000);
    return;
  }
  const parts = split
    ? split.parts.filter(part => BOOKS[part.bookId])
    : [{ bookId, qty, price }];
  if (!parts.length || (split && parts.length !== split.parts.length)) {
    showToast('One of the books in this order is not in your catalogue anymore', 'warn');
    return;
  }

  let entry;
  try {
    parts.forEach((part, index) => {
      const partPrice = part.price != null && part.price > 0 ? part.price : Number(BOOKS[part.bookId]?.listPrice || 0);
      const partGap = split
        ? { ...gap, merchandiseTotal: partPrice * part.qty, listTotal: 0, shippingPaid: index === 0 ? gap.shippingPaid : 0, taxPaid: index === 0 ? gap.taxPaid : 0, totalPaid: 0 }
        : gap;
      const added = commitRecoveredWebsiteOrder(part.bookId, { qty: part.qty, price: partPrice }, ({ stockAfter }) => {
        const built = buildBigCartelOrderEntry(partGap, {
          bookId: part.bookId, qty: part.qty, price: partPrice, stockAfter,
          address: { ...address, email: gap.email || address.email },
        });
        // Rows of one order share a number, so each later row needs its own sheet id.
        if (index > 0) built.sheetsId = `${built.sheetsId}-${part.bookId}`;
        return built;
      });
      if (index === 0) entry = added;
    });
  } catch (error) {
    console.error('Big Cartel order add failed', error);
    showToast('Could not add that order. Please try again.', 'err');
    return;
  }

  _bcGapResult.missing = _bcGapResult.missing.filter(item => item !== gap);
  renderBigCartelLedgerGaps();
  renderBigCartelGapBadge();
  scheduleRender();

  // The order exists now, so a label that was stranded in the reconciliation
  // worklist may finally have something to point at. A failure to link is not a
  // failure to save — the order is in the ledger either way.
  let linked = 0;
  try {
    linked = await shippingScreen.call('autoLinkPostageForOrder', entry);
  } catch (error) {
    console.warn('Postage auto-link after Big Cartel add failed', error);
  }
  showToast(linked
    ? `✓ ${entry.num} added and ${linked} label${linked === 1 ? '' : 's'} linked`
    : `✓ ${entry.num} added to ${BOOKS[bookId].title}`);
}

/**
 * Set one order aside — already recorded by hand, a test order, or a copy
 * handled another way.
 *
 * No confirmation dialog. Most of this list is old sales from before the app
 * existed that the publisher already entered manually, so this button gets
 * pressed dozens of times in a row; a dialog on each would make clearing the
 * backlog the slowest possible path. The row collapses to an Undo strip in
 * place instead, which is a cheaper safety net than a prompt and does not
 * interrupt the run.
 */
function dismissBigCartelGap(orderId) {
  const gap = findGap(orderId);
  if (!gap || gap.setAside) return;
  gap.setAside = true;
  const dismissed = readBcGapDismissed();
  if (!dismissed.includes(gap.num)) dismissed.push(gap.num);
  writeBcGapDismissed(dismissed);
  persistBcGapCache();
  renderBigCartelLedgerGaps();
  renderBigCartelGapBadge();
}

/** Put one set-aside order back in the queue, for the mis-click. */
function undoBigCartelGapDismiss(orderId) {
  const gap = findGap(orderId);
  if (!gap) return;
  delete gap.setAside;
  writeBcGapDismissed(readBcGapDismissed().filter(num => !sameOrderNumber(num, gap.num)));
  persistBcGapCache();
  renderBigCartelLedgerGaps();
  renderBigCartelGapBadge();
}

/**
 * The X on the whole list: set every order in it aside at once, for a backlog
 * of old sales already handled another way. One confirm, because it can be
 * dozens of orders; "Show set aside" brings them all back. Orders that arrive
 * later still show up, since only these numbers are set aside.
 */
async function dismissAllBigCartelGaps() {
  const open = (_bcGapResult?.missing || []).filter(gap => !gap.setAside);
  if (!open.length) { showToast('Nothing in the list to set aside', 'warn'); return; }
  const ok = await confirmDialog(
    `Set all ${open.length} order${open.length === 1 ? '' : 's'} aside? Nothing is recorded or deleted — they just leave this list. "Show set aside" brings them back, and new orders will still show up here.`,
    { title: 'Clear the whole list?', okLabel: `Set ${open.length} aside`, cancelLabel: 'Keep the list' }
  );
  if (!ok) return;
  const dismissed = readBcGapDismissed();
  open.forEach(gap => {
    gap.setAside = true;
    if (!dismissed.some(num => sameOrderNumber(num, gap.num))) dismissed.push(gap.num);
  });
  writeBcGapDismissed(dismissed);
  persistBcGapCache();
  renderBigCartelLedgerGaps();
  renderBigCartelGapBadge();
  showToast(`Set ${open.length} order${open.length === 1 ? '' : 's'} aside — "Show set aside" brings them back`);
}

/** Put every set-aside order back in the review list. */
async function restoreBigCartelGaps() {
  const dismissed = readBcGapDismissed();
  if (!dismissed.length) { showToast('Nothing has been set aside', 'warn'); return; }
  writeBcGapDismissed([]);
  showToast(`Restored ${dismissed.length} set-aside order${dismissed.length === 1 ? '' : 's'}`);
  await checkBigCartelLedgerGaps({ silent: false });
}

function findLedgerEntryByNumber(num) {
  for (const [bookId, state] of Object.entries(states)) {
    const entry = (state?.hist || []).find(h => h && h.chan === 'Website' && sameOrderNumber(h.num, num));
    if (entry) return { bookId, state, entry };
  }
  return null;
}

/**
 * Give a placeholder row its real storefront order number.
 *
 * A `#RECOV-` row is a real sale carrying an invented number, which is what
 * made this whole situation confusing: the storefront's shipping sync could
 * never find it, its Google Sheets row was a separate row, and a later Gmail
 * scan turning up the real confirmation email would have applied the same sale
 * a second time. Renaming it — number and Sheets id together — collapses the
 * two identities back into one. The old Sheets row is deleted rather than
 * orphaned, or the spreadsheet would keep showing the sale twice.
 */
async function renumberPlaceholderOrder(placeholderNum, realNum) {
  const found = findLedgerEntryByNumber(placeholderNum);
  if (!found) { showToast('That order is no longer in your ledger', 'warn'); return; }
  if (findLedgerEntryByNumber(realNum)) {
    showToast(`${realNum} is already in your ledger — this looks like a duplicate instead`, 'warn');
    return;
  }
  const accepted = await confirmDialog(
    `Rename ${placeholderNum} to ${realNum}?\n\nThis is the same sale. Using the real order number links it to Big Cartel and stops a second copy being added later. Stock is not changed.`,
    { title: 'Use the real order number', okLabel: 'Rename it' },
  );
  if (!accepted) return;

  const { bookId, entry } = found;
  const book = BOOKS[bookId];
  const oldSheetsId = entry.sheetsId;
  const newNum = normalizeShippingOrderNumber(realNum) || realNum;

  entry.num = newNum;
  entry.sheetsId = 'bc-' + newNum.replace(/^#/, '').replace(/[^A-Za-z0-9-]/g, '');
  entry.notes = 'Big Cartel';
  delete entry.recoveredFromPostage;
  entry.renumberedFrom = placeholderNum;

  // Record the real number as seen, so a Gmail scan that finally turns up the
  // original confirmation email does not offer this sale as a new order.
  const mem = getScanMemory();
  if (!mem.appliedNums) mem.appliedNums = [];
  if (!mem.appliedNums.includes(newNum)) mem.appliedNums.push(newNum);
  saveScanMemory(mem);

  if (book) {
    if (oldSheetsId) {
      syncToSheets({ action: 'delete', type: 'order', book: book.title, sheetsId: oldSheetsId });
      syncToSheets({ action: 'delete', type: 'shipping', book: book.title, sheetsId: oldSheetsId + '-shipping' });
    }
    syncToSheets({
      type: 'order', book: book.title, date: entry.date, num: entry.num, chan: 'Website',
      qty: entry.qty, price: entry.price, total: entry.qty * entry.price, stockAfter: entry.after,
      notes: entry.notes, sheetsId: entry.sheetsId, currency: getBookCurrencyCode(book),
    });
    if (entry.shippingPaid > 0) {
      syncToSheets(shippingPurchaseRowPayload(book, getBookCurrencyCode(book), entry));
    }
  }

  await window.saveState(bookId);
  _bcGapConflicts.renumber = _bcGapConflicts.renumber.filter(c => c.placeholderNum !== placeholderNum);
  renderBigCartelLedgerGaps();
  renderBigCartelGapBadge();
  scheduleRender();
  try { await shippingScreen.call('autoLinkPostageForOrder', entry); } catch (e) { console.warn('Postage relink after renumber failed', e); }
  showToast(`✓ ${placeholderNum} is now ${newNum}`);
}

/**
 * Void a placeholder row whose sale is also recorded properly.
 *
 * Stock was deducted twice for one sale, so one row has to go. The placeholder
 * is the one voided — the properly numbered row is the one the storefront, the
 * spreadsheet and any linked postage already agree on. Voiding rather than
 * deleting keeps the correction visible in the history.
 */
async function voidPlaceholderDuplicate(placeholderNum) {
  const found = findLedgerEntryByNumber(placeholderNum);
  if (!found) { showToast('That order is no longer in your ledger', 'warn'); return; }
  const { bookId, state, entry } = found;
  const book = BOOKS[bookId];
  const accepted = await confirmDialog(
    `Void ${placeholderNum}?\n\nThis sale is recorded twice, so ${entry.qty} cop${entry.qty === 1 ? 'y was' : 'ies were'} taken off your stock twice. Voiding this row puts ${entry.qty === 1 ? 'it' : 'them'} back and leaves the properly numbered order in place.`,
    { title: 'Void the duplicate', okLabel: 'Void it' },
  );
  if (!accepted) return;

  entry.voided = true;
  entry.voidedReason = `Duplicate of ${placeholderNum === entry.num ? 'the storefront order' : entry.num}`;
  state.stock = (Number(state.stock) || 0) + (Number(entry.qty) || 0);
  state.sold = Math.max(0, (Number(state.sold) || 0) - (Number(entry.qty) || 0));
  state.revenue = Math.max(0, (Number(state.revenue) || 0) - (Number(entry.qty) || 0) * (Number(entry.price) || 0));
  if (state.chStats && state.chStats['Website']) {
    const ch = state.chStats['Website'];
    ch.txns = Math.max(0, ch.txns - 1);
    ch.units = Math.max(0, ch.units - (Number(entry.qty) || 0));
    ch.revenue = Math.max(0, ch.revenue - (Number(entry.qty) || 0) * (Number(entry.price) || 0));
  }

  if (book && entry.sheetsId) {
    syncToSheets({ action: 'delete', type: 'order', book: book.title, sheetsId: entry.sheetsId });
    syncToSheets({ action: 'delete', type: 'shipping', book: book.title, sheetsId: entry.sheetsId + '-shipping' });
  }
  await window.saveState(bookId);
  _bcGapConflicts.duplicate = _bcGapConflicts.duplicate.filter(c => c.placeholderNum !== placeholderNum);
  renderBigCartelLedgerGaps();
  renderBigCartelGapBadge();
  scheduleRender();
  showToast(`✓ ${placeholderNum} voided — ${entry.qty} cop${entry.qty === 1 ? 'y' : 'ies'} back in stock`);
}

/**
 * Every Website ledger row across every book, indexed by its normalized order
 * number, built with one pass over history.
 *
 * ⚡ Bolt Optimization: syncBigCartelShippingPaid() and the sync block in
 * triggerBigCartelShippingSync() each rescanned every book's full history for
 * every single storefront order (O(orders × history rows), re-normalizing the
 * same order number on every comparison via sameOrderNumber). Both run on a
 * routine action — syncBigCartelShippingPaid() fires every time the Orders
 * tab loads — and only get slower as the ledger and order history grow. A
 * shop with a modest few thousand history rows and a few hundred storefront
 * orders on file was doing millions of comparisons per load; indexing once
 * turns that into one pass over history plus an O(1) lookup per order.
 */
function indexWebsiteHistByOrderNumber() {
  const index = new Map();
  for (const bookId of Object.keys(states)) {
    const s = states[bookId];
    if (!s || !Array.isArray(s.hist)) continue;
    for (const h of s.hist) {
      if (!h || h.chan !== 'Website') continue;
      const key = normalizeShippingOrderNumber(h.num);
      if (!key) continue;
      let bucket = index.get(key);
      if (!bucket) index.set(key, bucket = []);
      bucket.push({ bookId, h });
    }
  }
  return index;
}

/**
 * Copies each storefront order's shipping charge onto its ledger rows (unless
 * the owner set it by hand), mirrors the changed rows to the Sheet and saves
 * the books touched. Also counts live storefront orders with no ledger row at
 * all — a sale this app has never recorded, no history, no stock deducted.
 * Shared by the background refresh and the "Sync shipping" button, which only
 * differ in what they say afterwards.
 */
async function applyBigCartelShippingPaid(bcOrders) {
  let updateCount = 0;
  let missingCount = 0;
  const affectedBooks = new Set();
  const histIndex = indexWebsiteHistByOrderNumber();

  bcOrders.forEach(bcOrder => {
    const bcId = bcOrder.id;
    const shippingPaid = parseFloat(bcOrder.attributes?.shipping_total || 0);
    const matches = histIndex.get(normalizeShippingOrderNumber(bcId)) || [];

    matches.forEach(({ bookId, h }) => {
      if (!h.manualShippingPaid && h.shippingPaid !== shippingPaid) {
        h.shippingPaid = shippingPaid;
        affectedBooks.add(bookId);
        updateCount++;

        const bookObj = BOOKS[bookId];
        if (bookObj) {
          syncToSheets({
            type: 'order',
            book: bookObj.title,
            date: h.date,
            num: h.num,
            chan: h.chan || 'Website',
            qty: h.qty,
            price: h.price,
            total: h.qty * h.price,
            stockAfter: h.after,
            notes: h.notes || 'Big Cartel',
            sheetsId: h.sheetsId,
            currency: getBookCurrencyCode(bookObj)
          });
          if (h.shippingPaid > 0) {
            syncToSheets(shippingPurchaseRowPayload(bookObj, getBookCurrencyCode(bookObj), h));
          } else {
            syncToSheets({ action: 'delete', type: 'shipping', book: bookObj.title, sheetsId: h.sheetsId + '-shipping' });
          }
        }
      }
    });

    // This loop has always been in a position to notice an unrecorded order
    // and always stayed silent, which is exactly how two orders came to have
    // shipping labels and no order behind them.
    if (!matches.length && !isCancelledStatus(bcOrder) && bigCartelOrderNumber(bcOrder)) missingCount++;
  });

  for (const bookId of affectedBooks) {
    await window.saveState(bookId);
  }
  return { updateCount, missingCount };
}

function missingOrdersMessage(missingCount) {
  return `⚠️ ${missingCount} Big Cartel order${missingCount === 1 ? '' : 's'} ${missingCount === 1 ? 'is' : 'are'} not in your ledger — open Big Cartel to add ${missingCount === 1 ? 'it' : 'them'}`;
}

async function syncBigCartelShippingPaid(bcOrders) {
  if (!bcOrders || bcOrders.length === 0) return;

  const { updateCount, missingCount } = await applyBigCartelShippingPaid(bcOrders);

  if (updateCount > 0) {
    showToast(`✓ Auto-synced ${updateCount} shipping costs from Big Cartel`, 'ok');
    shippingScreen.module()?.renderShippingAnalysisHub();
  }
  if (missingCount > 0) {
    showToast(missingOrdersMessage(missingCount), 'warn');
  }
}

async function triggerBigCartelShippingSync() {
  const config = await loadBigCartelConfig();
  if (!config.subdomain || !config.username || !config.password) {
    showToast('⚠️ Big Cartel is not configured. Please set credentials in the Big Cartel tab.', 'warn');
    return;
  }

  const btn = document.getElementById('ship-bc-sync-btn');
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span>🔄</span> Syncing...';
  }

  try {
    if (!bigCartelData.store) {
      const accountsRes = await fetchBigCartel('');
      if (accountsRes.data && accountsRes.data.length > 0) {
        bigCartelData.store = accountsRes.data.find(acc => acc.attributes.subdomain === config.subdomain) || accountsRes.data[0];
      }
    }

    if (!bigCartelData.store) {
      throw new Error('Big Cartel store info not found.');
    }

    const ordersRes = await fetchAllBigCartelOrders(bigCartelData.store.id);
    bigCartelData.orders = ordersRes.data || [];

    const { updateCount, missingCount } = await applyBigCartelShippingPaid(bigCartelData.orders);

    if (updateCount > 0) {
      showToast(`✓ Synced ${updateCount} shipping costs from Big Cartel`, 'ok');
      shippingScreen.module()?.renderShippingAnalysisHub();
    } else if (!missingCount) {
      showToast('✓ Shipping costs are already up to date', 'ok');
    }

    // Never report "all up to date" over the top of orders that were never
    // recorded: that reading is what let two sales stay invisible.
    if (missingCount > 0) {
      showToast(missingOrdersMessage(missingCount), 'warn');
      await checkBigCartelLedgerGaps({ silent: true });
    }
  } catch (e) {
    console.error('Error syncing Big Cartel shipping:', e);
    showToast('Failed to sync Big Cartel shipping: ' + e.message, 'err');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<span>🔄</span> Sync Big Cartel Shipping';
    }
  }
}
// The buttons this screen draws, by name (see lib/actions.js). Order ids come
// from Big Cartel and ride in data-* attributes, read back as text.
const bigCartelActions = {
  'bc.load': () => loadBigCartelData(),
  'bc.address': (el) => openBigCartelAddressPreview(el.dataset.order),
  'bc.copyAddress': (el) => copyBigCartelOrderAddress(el.dataset.order),
  'bc.ship': (el) => prefillShippingFromBigCartelOrder(el.dataset.order),
  'bc.setAside': (el) => dismissBigCartelGap(el.dataset.order),
  'bc.undoSetAside': (el) => undoBigCartelGapDismiss(el.dataset.order),
  'bc.addToLedger': (el) => addBigCartelOrderToLedger(el.dataset.order),
  'bc.voidDuplicate': (el) => voidPlaceholderDuplicate(el.dataset.placeholder),
  'bc.renumber': (el) => renumberPlaceholderOrder(el.dataset.placeholder, el.dataset.real),
};

export {
  bigCartelActions,
  addBigCartelOrderToLedger,
  announceNewBigCartelOrders,
  showNewOrderAlert,
  dismissNewOrderAlert,
  recordNewOrderFromAlert,
  toggleBigCartelAutoRecord,
  toggleBigCartelOrderNotify,
  shipNewOrderFromAlert,
  reviewNewOrdersFromAlert,
  refreshBigCartelOrdersIfDue,
  orderNotifyEnabled,
  startBigCartelOrderWatch,
  bigCartelOrdersToReview,
  toggleBigCartelGapPanel,
  undoBigCartelGapDismiss,
  autoCheckBigCartelLedgerGaps,
  checkBigCartelLedgerGaps,
  dismissBigCartelGap,
  renderBigCartelLedgerGaps,
  renumberPlaceholderOrder,
  restoreBigCartelGaps,
  dismissAllBigCartelGaps,
  voidPlaceholderDuplicate,
  reconcileApplyBigCartel,
  extractBigCartelAddress,
  loadBigCartelConfig,
  renderBigCartelTab,
  refreshBigCartelVisibility,
  stopUsingBigCartel,
  updateBigCartelConnectionUI,
  fetchBigCartel,
  testBigCartelConnection,
  saveBigCartelSettings,
  loadBigCartelData,
  renderBigCartelStoreDetails,
  renderBigCartelProducts,
  extractBigCartelCustomerName,
  extractBigCartelOrderItems,
  matchBigCartelOrderToCatalog,
  formatBigCartelOrderAddress,
  copyBigCartelOrderAddress,
  openBigCartelAddressPreview,
  cacheBigCartelOrders,
  loadCachedBigCartelOrders,
  getBigCartelIncluded,
  getBigCartelOrders,
  getCachedBigCartelOrder,
  renderBigCartelOrders,
  prefillShippingFromBigCartelOrder,
  switchBigCartelSubTab,
  mergeBigCartelIncluded,
  fetchAllBigCartelOrders,
  fetchBigCartelOrderContact,
  rememberBigCartelDestinationPhone,
  hydrateShippingDestinationPhone,
  syncBigCartelShippingPaid,
  triggerBigCartelShippingSync,
  bigCartelData,
};
