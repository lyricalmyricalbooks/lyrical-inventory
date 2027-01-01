// Following posted parcels to the door, and saying when one arrives or is stuck.
import { states } from '../core/store.js';
import { describeShippoError } from '../lib/address-verification.js';
import { dismissAppAlert, pushAppAlert } from '../lib/app-alert.js';
import { resolveCanadaPostCredentials, verifyCanadaPostTrackingPin } from '../lib/carriers/canadapost.js';
import { readShippoTrack } from '../lib/carriers/shippo-rules.js';
import { describeDeliveryNews, isDeliveryNews, readDelivery, shipmentsToFollow } from '../lib/delivery-watch.js';
import { integrationBackoffMs, noteIntegrationFailure, noteIntegrationSuccess } from '../lib/integration-watch.js';
import { SYNC_TONES } from '../lib/sync-status.js';
import { browserWatchState, dueForCheck, effectiveInterval, startWatch } from '../lib/watch-schedule.js';
import { isShippoTestKey } from '../lib/website-link.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { switchTab } from '../core/navigation.js';
import { isAuthor } from '../core/session.js';
import { changeOrders } from '../actions/change-orders.js';

// ── Following parcels to the door ─────────────────────────────────────────
//
// Once a label was bought the app forgot the parcel. It could already ask
// Canada Post about a tracking number — the audit button above does exactly
// that — but only when someone pressed it. This asks on its own, a few parcels
// at a time, writes what it hears onto the order, and says something only when
// the news changes: delivered, waiting at a post office, on its way back, or
// not moving. The rules live in lib/delivery-watch.js.

const DELIVERY_WATCH_INTERVAL_MS = 60 * 60 * 1000;
const DELIVERY_WATCH_LAST_KEY = 'lm-delivery-watch-last';

let _deliveryWatchStarted = false;
let _deliveryChecking = false;

function readDeliveryWatchStamp() {
  try { return Number(localStorage.getItem(DELIVERY_WATCH_LAST_KEY)) || 0; } catch (_) { return 0; }
}

function writeDeliveryWatchStamp(at) {
  try { localStorage.setItem(DELIVERY_WATCH_LAST_KEY, String(at)); } catch (_) { /* private mode */ }
}

/** Every shipped ledger row, with the book it lives in so the answer can be saved back. */
function shippedLedgerRows() {
  const rows = [];
  Object.entries(states).forEach(([bookId, state]) => {
    (state?.hist || []).forEach(entry => {
      if (entry && entry.shipped) rows.push({ bookId, entry });
    });
  });
  return rows;
}

/**
 * Shippo's carrier for a shipped order, for tracking it through Shippo: the one
 * saved when the label was bought here, or the one on the Shippo label expense
 * carrying the same tracking number (labels bought on Shippo's website).
 */
function shippoCarrierLookup() {
  const byTracking = new Map();
  (TAX_CENTER.businessExpenses || []).forEach(e => {
    const num = String(e?.trackingNumber || '').replace(/[\s-]/g, '').toUpperCase();
    if (num && e.shippoCarrier) byTracking.set(num, e.shippoCarrier);
  });
  return (entry) => entry.shippoCarrier
    || byTracking.get(String(entry.trackingNumber || entry.trackingPin || '').replace(/[\s-]/g, '').toUpperCase())
    || '';
}

/** Shippo's tracking for one parcel, read into the delivery watch's shape. */
async function fetchShippoTracking(token, carrier, trackingNumber) {
  const resp = await fetch(`https://api.goshippo.com/tracks/${encodeURIComponent(carrier)}/${encodeURIComponent(trackingNumber)}`, {
    headers: { Authorization: `ShippoToken ${token}`, 'Content-Type': 'application/json' },
  });
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    throw new Error(describeShippoError(resp.status, text));
  }
  return readShippoTrack(await resp.json());
}

async function followShippedParcels({ force = false } = {}) {
  if (isAuthor()) return null;
  const { apiKey, apiSecret } = resolveCanadaPostCredentials(TAX_CENTER.settings || {});
  const canadaPostReady = !!(apiKey && apiSecret);
  const shippoKey = TAX_CENTER.settings?.shippoKey || '';
  // A Shippo test key tracks nothing real, so it never follows parcels.
  const shippoReady = !!shippoKey && !isShippoTestKey(shippoKey);
  const configured = canadaPostReady || shippoReady;
  const { online, visible } = browserWatchState();
  const due = force
    ? configured && online && !_deliveryChecking
    : dueForCheck({
      lastCheckedAt: readDeliveryWatchStamp(),
      now: Date.now(),
      intervalMs: effectiveInterval(
        DELIVERY_WATCH_INTERVAL_MS,
        integrationBackoffMs('canadapost-tracking', DELIVERY_WATCH_INTERVAL_MS),
      ),
      online, configured, visible, busy: _deliveryChecking,
    });
  if (!due) return null;

  _deliveryChecking = true;
  try {
    const now = Date.now();
    const todo = shipmentsToFollow(shippedLedgerRows(), {
      now,
      canadaPost: canadaPostReady,
      shippoCarrierFor: shippoReady ? shippoCarrierLookup() : null,
    });
    const isTest = !!TAX_CENTER.settings?.cpTestMode;
    const heard = [];
    const news = [];
    let answered = 0;
    let lastError = null;

    for (const item of todo) {
      let result = null;
      try {
        result = item.source === 'shippo'
          ? await fetchShippoTracking(shippoKey, item.carrier, item.pin)
          : await verifyCanadaPostTrackingPin({ pin: item.pin, apiKey, apiSecret, isTest });
        answered++;
      } catch (error) {
        // "No such parcel" is the tracking audit's business, not this watch's —
        // and a network failure says nothing about the parcel at all. Either
        // way the row is left exactly as it was, to be asked again later.
        lastError = error;
        continue;
      }
      const entry = item.entry;
      const reading = readDelivery(result, { now, shippedDate: entry.shippedDate || entry.date });
      heard.push({ bookId: item.bookId, entry, reading });
      if (!reading) continue;
      if (isDeliveryNews(entry.deliveryState || '', reading)) {
        news.push({
          state: reading.state,
          place: reading.place,
          num: entry.num || '',
          customer: entry.shipName || '',
        });
      }
    }

    // One save per book that changed, not one per parcel.
    changeOrders(heard, 'Parcels followed', (sale, { reading }) => {
      sale.deliveryCheckedAt = new Date(now).toISOString();
      if (!reading) return;
      sale.deliveryState = reading.state;
      sale.deliveryStatus = reading.status;
      if (reading.eventDate) sale.deliveryEventDate = reading.eventDate;
      if (reading.state === 'delivered') sale.deliveredDate = reading.deliveredDate;
    });
    writeDeliveryWatchStamp(Date.now());

    if (todo.length && !answered && lastError) {
      noteIntegrationFailure('canadapost-tracking', lastError, { online, configured });
    } else {
      noteIntegrationSuccess('canadapost-tracking');
    }

    if (news.length) showDeliveryAlert(news);
    return { asked: todo.length, answered, news: news.length };
  } catch (error) {
    console.warn('Delivery watch failed', error);
    noteIntegrationFailure('canadapost-tracking', error, { online, configured });
    return null;
  } finally {
    _deliveryChecking = false;
  }
}

function showDeliveryAlert(news) {
  const said = describeDeliveryNews(news);
  if (!said.count) return;
  pushAppAlert({
    id: 'delivery-watch',
    icon: said.needsYou ? '📮' : '📬',
    title: said.title,
    detail: said.detail,
    tone: said.needsYou ? SYNC_TONES.PENDING : '',
    actionLabel: said.needsYou ? 'Open Shipping' : '',
    action: said.needsYou ? [['$stop'], ['openShippingFromDeliveryAlert']] : '',
  });
}

function openShippingFromDeliveryAlert(event) {
  if (event) event.stopPropagation();
  dismissAppAlert('delivery-watch');
  switchTab('shipping');
}

function startDeliveryWatch() {
  if (_deliveryWatchStarted || typeof window === 'undefined') return;
  _deliveryWatchStarted = true;
  startWatch(() => { followShippedParcels(); }, { intervalMs: DELIVERY_WATCH_INTERVAL_MS });
}

export {
  followShippedParcels,
  openShippingFromDeliveryAlert,
  startDeliveryWatch,
};
