// Labels bought outside the app, found on a timer: asking Canada Post what was
// bought, and reading the carriers' emails for the rest.
import { states } from '../core/store.js';
import { applyConfidentShippingLinks, knownImportedPostageRefs } from './postage-links.js';
import { renderCustomShippoDestPicker } from './ship-queue.js';
import { renderShippingAnalysisHub } from './shipping-costs.js';
import { websiteLedgerRows } from './shipping-followups.js';
import { getShippingReconciliationOrders, postageExpenses } from './shipping-orders.js';
import { renderTaxCenter } from './taxcentre-door.js';
import { pushAppAlert } from '../lib/app-alert.js';
import { bigCartelTrackingByOrder, shipmentDate, trackingToStamp } from '../lib/bigcartel-tracking.js';
import {
  resolveListShipmentsEndpoint, resolveShipmentDetailsEndpoint, resolveShipmentPriceEndpoint,
  resolveShipmentReceiptEndpoint,
} from '../lib/carriers/canadapost-endpoints.js';
import { executeCanadaPostProxy, resolveCanadaPostCredentials } from '../lib/carriers/canadapost.js';
import { refundState } from '../lib/carriers/label-refunds.js';
import { callCloud, hasBackend, isCloudRoute } from '../lib/cloud-api.js';
import { notifyDevice } from '../lib/device-notify.js';
import { integrationBackoffMs, noteIntegrationFailure, noteIntegrationSuccess } from '../lib/integration-watch.js';
import {
  buildPostageExpense, mergePostageCandidates, needsAmount, normalizeCanadaPostShipment, normalizeShippingEmail,
  postageCandidateRef, postageTrackingIndex,
} from '../lib/postage-intake.js';
import { normalizeTrackingNumber } from '../lib/postage-matching.js';
import { parseShippingEmail, shippingEmailQuery, trackingEmailQuery } from '../lib/shipping-email.js';
import {
  isUnresolvedShippoPostage, normalizeShippingOrderNumber, reconcileShippingExpense,
} from '../lib/shipping-reconciliation.js';
import { browserWatchState, dueForCheck, effectiveInterval, startWatch } from '../lib/watch-schedule.js';
import { today } from '../lib/calendar-day.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { saveState } from '../core/book-saves.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { screens } from '../core/screens.js';

// ─── Watching for labels bought somewhere else ────────────────────────────
//
// A label bought on Shippo's website was invisible here until somebody went and
// fetched it: four clicks into the Tax Centre, then two more per label in the
// worklist, and nothing anywhere to say there was something to fetch. Postage
// that is not in the ledger is money missing from the shipping P&L, so the cost
// of not noticing is real.
//
// Same three triggers as the storefront order watch, for the same reasons, and
// the same gates on when a request would be wasted. The rules live in
// lib/carriers/shippo-watch.js; this is the timer and the card.

// ─── Canada Post: asking what was bought, rather than being told ──────────
//
// A label bought on canadapost.ca used to reach this app only by being typed
// into it — the amount, the date, the category, then a separate trip to link it
// to whoever it was posted to. But it was bought on the same business account
// whose credentials the app already holds, which means the app can simply ask.
//
// What comes back is the carrier's own record: `/details` for who it went to,
// `/receipt` for what was actually charged. Nothing is read off a photograph
// and nothing is inferred from a rate table, so this is the most trustworthy of
// the three ways postage reaches the ledger.
//
// Two things it deliberately does not do. It never guesses an amount: a
// contract shipment has no card receipt, and when the price endpoint is also
// silent the expense is filed with the figure blank and flagged rather than
// plausible and wrong. And it only ever reads — GET, no create, no void, no
// manifest transmit — because a Canada Post call that is not a read spends real
// money, and a background sweep is the last place that should be possible.
//
// It also cannot see everything. Get Shipments answers for shipments on this
// customer number, so a counter purchase paid at a till is not in it. That is
// not a gap to apologise for; it is why the email path exists beside this one.

const CP_SWEEP_INTERVAL_MS = 30 * 60 * 1000;
// How far back a sweep reaches when there is no record of a previous one. Long
// enough to catch the week a publisher installs this, short enough that a first
// run does not walk the whole account history.
const CP_SWEEP_COLD_START_DAYS = 14;
const CP_SWEEP_LIMIT = 50;
const CP_SWEEP_LAST_KEY = 'lm-cp-sweep-last';

const cpText = (value) => String(value ?? '').trim();

let _cpSweepStarted = false;
let _cpSweeping = false;

function readCpSweepStamp() {
  try { return Number(localStorage.getItem(CP_SWEEP_LAST_KEY)) || 0; } catch (_) { return 0; }
}

function writeCpSweepStamp(at) {
  try { localStorage.setItem(CP_SWEEP_LAST_KEY, String(at)); } catch (_) { /* private mode */ }
}

/** `YYYYMMDD`, the only date format Get Shipments accepts. */
// Set when Big Cartel names a tracking number older than the normal look-back,
// so the next sweep reaches back far enough to find that label. Cleared after.
let _cpSweepReachBackTo = 0;
const CP_SWEEP_MAX_REACH_DAYS = 60;

function cpSweepFromDate() {
  if (_cpSweepReachBackTo) {
    const floor = Date.now() - CP_SWEEP_MAX_REACH_DAYS * 86400000;
    return new Date(Math.max(floor, _cpSweepReachBackTo - 86400000)).toISOString().slice(0, 10).replace(/-/g, '');
  }
  const last = readCpSweepStamp();
  const from = last
    // A day of overlap, because a shipment created just before the last sweep
    // can be dated to it; a duplicate is caught by tracking number anyway,
    // whereas a missed label is silent.
    ? new Date(last - 86400000)
    : new Date(Date.now() - CP_SWEEP_COLD_START_DAYS * 86400000);
  return from.toISOString().slice(0, 10).replace(/-/g, '');
}

/** One read through the Canada Post proxy. GET only — no payload, ever. */
async function cpRead(endpoint, credentials, isTest) {
  if (!endpoint) return null;
  const res = await executeCanadaPostProxy({
    targetEndpoint: endpoint,
    // No jsonPayload is what makes this a GET, in the proxy and in the backend.
    jsonPayload: '',
    apiKey: credentials.apiKey,
    apiSecret: credentials.apiSecret,
    customerNumber: credentials.customerNumber,
    isTest,
    // Both explicit. `isShipment` is otherwise inferred from the word
    // "shipments" in the path, which is in every one of these read endpoints —
    // and with it comes sandbox simulation, which could answer a read with a
    // fabricated shipment. A read must never invent its own data.
    isShipment: false,
    allowSimulation: false,
    scope: 'shipping',
  });
  const raw = res?.json || null;
  if (typeof raw === 'string') {
    try { return JSON.parse(raw); } catch (_) { return null; }
  }
  return raw;
}

/** The shipment ids in a Get Shipments response, however it nests them. */
function cpShipmentIdsFrom(payload) {
  // Canada Post answers with a plain list of links.
  const links = Array.isArray(payload) ? payload : (payload?.shipments?.link || payload?.shipments || payload?.link || []);
  const list = Array.isArray(links) ? links : [links];
  return list.map(entry => {
    // The spec returns each shipment as a link whose href doubles as the Get
    // Shipment endpoint, so the id is read out of the path rather than expected
    // as its own field.
    const href = cpText(entry?.href);
    const fromHref = href.match(/\/shipments\/([^/?#]+)/);
    if (fromHref) return fromHref[1];
    return cpText(entry?.shipmentId || entry?.['shipment-id'] || (typeof entry === 'string' ? entry : ''));
  }).filter(Boolean);
}

/**
 * Ask Canada Post what has been bought since the last time, and file it.
 *
 * Returns a count of what landed and what still needs a figure, so the caller
 * can say so once rather than per shipment.
 */
async function sweepCanadaPostShipments({ force = false, pins = [] } = {}) {
  const settings = TAX_CENTER.settings || {};
  const credentials = resolveCanadaPostCredentials(settings);
  const isTest = !!settings.cpTestMode;
  const configured = !!(credentials.apiKey && credentials.apiSecret && credentials.customerNumber);
  const { online, visible } = browserWatchState();

  const due = force
    ? configured && online && !_cpSweeping
    : dueForCheck({
      lastCheckedAt: readCpSweepStamp(),
      now: Date.now(),
      intervalMs: effectiveInterval(
        CP_SWEEP_INTERVAL_MS,
        integrationBackoffMs('canadapost', CP_SWEEP_INTERVAL_MS),
      ),
      online, configured, visible, busy: _cpSweeping,
    });
  if (!due) return null;

  _cpSweeping = true;
  try {
    const listed = await cpRead(resolveListShipmentsEndpoint({
      customerNumber: credentials.customerNumber,
      mobo: credentials.customerNumber,
      date: cpSweepFromDate(),
      limit: CP_SWEEP_LIMIT,
    }), credentials, isTest);

    const ids = cpShipmentIdsFrom(listed);
    // Tracking numbers Big Cartel knows about but the dated listing didn't
    // return: ask for each by number too. A website label that the list leaves
    // out can still be found this way, and it costs only a read.
    for (const pin of pins.slice(0, 10)) {
      const one = await cpRead(resolveListShipmentsEndpoint({
        customerNumber: credentials.customerNumber,
        mobo: credentials.customerNumber,
        trackingPin: pin,
      }), credentials, isTest).catch(() => null);
      cpShipmentIdsFrom(one).forEach(id => { if (!ids.includes(id)) ids.push(id); });
    }
    const known = knownImportedPostageRefs();
    // A label already filed under another road (a Shippo label on this account).
    const tracked = postageTrackingIndex(TAX_CENTER.businessExpenses || []);
    const knownOrders = getShippingReconciliationOrders();

    let filed = 0;
    let blank = 0;
    const filedRefs = new Set();
    for (const shipmentId of ids) {
      const args = {
        customerNumber: credentials.customerNumber,
        mobo: credentials.customerNumber,
        shipmentId,
      };
      // Details first: it carries the tracking number the ref is keyed on, so a
      // shipment already in the ledger costs one read rather than three.
      const details = await cpRead(resolveShipmentDetailsEndpoint(args), credentials, isTest).catch(err => {
        console.warn('Canada Post shipment details read failed', shipmentId, err);
        return null;
      });
      // A label whose money was asked back is not a cost.
      if (!details || details.shipmentDetail?.refundRequestInfo) continue;
      let candidate = normalizeCanadaPostShipment({ shipmentId }, details, {}, {});
      if (!candidate.trackingNumber || known.has(postageCandidateRef(candidate)) || tracked.has(candidate.trackingNumber)) continue;

      const receipt = await cpRead(resolveShipmentReceiptEndpoint(args), credentials, isTest)
        .catch(() => null);
      const price = receipt?.ccReceiptDetails
        ? null
        : await cpRead(resolveShipmentPriceEndpoint(args), credentials, isTest).catch(() => null);
      candidate = mergePostageCandidates(
        candidate,
        normalizeCanadaPostShipment({ shipmentId }, details, receipt || {}, price || {}),
      );

      const ref = postageCandidateRef(candidate);
      // Read again after the network calls: the Shippo watch may have filed it meanwhile.
      if (!ref || known.has(ref) || TAX_CENTER.discardedPostageRefs?.includes(ref) || tracked.has(candidate.trackingNumber)
        || postageTrackingIndex(TAX_CENTER.businessExpenses || []).has(candidate.trackingNumber)) continue;
      known.add(ref);
      if (!TAX_CENTER.businessExpenses) TAX_CENTER.businessExpenses = [];

      // Graded as it is filed. Without this the expense arrives with no match
      // status at all, which is neither 'suggested' nor 'matched' — so the
      // auto-linker would skip it and every one of these would sit in the
      // worklist waiting for a human, which is the whole thing this is meant to
      // remove.
      const expense = buildPostageExpense({ ...candidate, date: candidate.date || today() }, { id: Date.now() + filed });
      Object.assign(expense, reconcileShippingExpense({
        recipientName: expense.recipientName,
        recipientPostal: expense.recipientPostal,
        trackingNumber: expense.trackingNumber,
        date: expense.date,
      }, knownOrders));
      TAX_CENTER.businessExpenses.unshift(expense);
      filedRefs.add(ref);
      filed++;
      if (needsAmount(candidate)) blank++;
    }

    noteIntegrationSuccess('canadapost');

    if (filed) {
      const linked = applyConfidentShippingLinks();
      // The tracking number belongs on the order too, not only on the expense.
      const stamped = writeTrackingBackToOrders(TAX_CENTER.businessExpenses || []);
      let savedOk = true;
      await saveTaxCenter().catch(e => { savedOk = false; console.warn('Canada Post sweep save failed', e); });
      if (savedOk) {
        writeCpSweepStamp(Date.now());
        _cpSweepReachBackTo = 0;
      }
      renderTaxCenter();
      renderShippingAnalysisHub();
      const needsReview = TAX_CENTER.businessExpenses
        .filter(expense => filedRefs.has(expense.ref) && isUnresolvedShippoPostage(expense)).length;
      const linkedNow = TAX_CENTER.businessExpenses
        .filter(expense => filedRefs.has(expense.ref) && expense.shippingMatchStatus === 'matched').length;
      showPostageSweepAlert({ filed, linked: linkedNow, blank, needsReview });
      return { filed, linked, blank, stamped };
    }
    writeCpSweepStamp(Date.now());
    _cpSweepReachBackTo = 0;
    return { filed: 0, linked: 0, blank: 0, stamped: 0 };
  } catch (error) {
    console.warn('Canada Post shipment sweep failed', error);
    noteIntegrationFailure('canadapost', error, { online, configured });
    return null;
  } finally {
    _cpSweeping = false;
  }
}

/**
 * Put the tracking number on the order the postage was linked to.
 *
 * This is the half of the job that is not bookkeeping. buyCanadaPostLabel and
 * buyShippoLabel already stamp `trackingNumber` and `shipped` onto the history
 * row when a label is bought in the app, so an order shipped that way carries
 * its own tracking. A label bought on canadapost.ca could not — the app never
 * saw it — and the publisher typed the number onto the order by hand, or more
 * often did not, and the order sat looking unshipped.
 *
 * Now that the postage is linked, the number it carries belongs on the order,
 * and the "shipped" flag with it.
 *
 * Only ever fills a blank. An order that already names a tracking number was
 * shipped by some route this does not know about, and overwriting that with a
 * later label's number would replace a true record with a plausible one.
 */
function writeTrackingBackToOrders(expenses = []) {
  let stamped = 0;
  const wanted = new Map();
  expenses.forEach(expense => {
    const orderNumber = normalizeShippingOrderNumber(expense?.shippingOrderNumber);
    const tracking = cpText(expense?.trackingNumber);
    // A test-mode label's number never scans; it must not mark an order sent.
    // A refunded (or refund-requested) label no longer ships anything: its
    // number must not put an order the refund put back on the to-ship list
    // back to "sent".
    if (orderNumber && tracking && expense.shippingMatchStatus === 'matched' && !expense.simulated
      && !expense.refundRequest && refundState(expense, expenses) === 'none') {
      wanted.set(orderNumber, { tracking, date: cpText(expense.date) });
    }
  });
  if (!wanted.size) return 0;

  Object.entries(states).forEach(([bookId, state]) => {
    if (!state || !Array.isArray(state.hist)) return;
    let touched = false;
    state.hist.forEach(entry => {
      if (!entry || entry.voided) return;
      const found = wanted.get(normalizeShippingOrderNumber(entry.num));
      if (!found || cpText(entry.trackingNumber)) return;
      entry.trackingNumber = found.tracking;
      if (!entry.shipped) {
        entry.shipped = true;
        entry.shippedDate = found.date || entry.shippedDate || today();
      }
      touched = true;
      stamped++;
    });
    if (touched) saveState(bookId);
  });

  if (stamped) screens.renderHist();
  return stamped;
}

/**
 * Tracking numbers the owner typed into Big Cartel, put onto the matching
 * orders here.
 *
 * A label bought on canadapost.ca is found by the Canada Post sweep, but the
 * sweep could only guess its order from the name and postal code. The owner
 * types the tracking number into Big Cartel every time, so once it is on the
 * order the sweep matches the label on that number exactly, and the postage
 * cost links itself.
 *
 * Same rules as writeTrackingBackToOrders: fills a blank only, never a voided
 * row. Postage already filed but unlinked is re-checked against the new
 * numbers, and anything still not found asks Canada Post straight away.
 */
const _bcTrackingChased = new Set();
async function applyBigCartelTracking(orders = [], included = []) {
  const byOrder = bigCartelTrackingByOrder(orders, included);
  if (!byOrder.size) return { stamped: 0, linked: 0 };

  const changes = trackingToStamp(websiteLedgerRows(), byOrder, normalizeShippingOrderNumber);
  const touchedBooks = new Set();
  changes.forEach(({ bookId, entry, shipment }) => {
    entry.trackingNumber = shipment.tracking;
    // Lets Recent Activity say where the number came from.
    entry.trackingSource = 'bigcartel';
    if (shipment.trackingUrl && !entry.trackingUrl) entry.trackingUrl = shipment.trackingUrl;
    if (!entry.shipped) {
      entry.shipped = true;
      entry.shippedDate = shipmentDate(shipment) || entry.shippedDate || today();
    }
    touchedBooks.add(bookId);
  });
  touchedBooks.forEach(bookId => saveState(bookId));
  if (changes.length) screens.renderHist();

  // Re-check postage already filed against the new numbers: a label that sat
  // in "needs review" because the name didn't match now has an exact key.
  const fresh = new Set(changes.map(c => c.shipment.tracking));
  let linked = 0;
  if (fresh.size) {
    const orders = getShippingReconciliationOrders();
    postageExpenses().forEach(expense => {
      if (!isUnresolvedShippoPostage(expense)) return;
      if (!fresh.has(normalizeTrackingNumber(expense.trackingNumber))) return;
      Object.assign(expense, reconcileShippingExpense({
        recipientName: expense.recipientName,
        recipientPostal: expense.recipientPostal,
        trackingNumber: expense.trackingNumber,
        date: expense.date,
      }, orders));
    });
    linked = applyConfidentShippingLinks();
    if (linked) {
      await saveTaxCenter().catch(e => console.warn('Big Cartel tracking link save failed', e));
      renderShippingAnalysisHub();
    }
  }

  // Any number with no postage behind it yet: ask Canada Post now rather than
  // in up to half an hour, reaching back to the oldest one.
  const filedTracking = new Set(postageExpenses().map(e => normalizeTrackingNumber(e.trackingNumber)).filter(Boolean));
  // Each number is chased once per visit, so a parcel sent another way (not on
  // this Canada Post account) doesn't trigger a Canada Post check every refresh.
  const missing = changes.filter(c => !filedTracking.has(c.shipment.tracking) && !_bcTrackingChased.has(c.shipment.tracking));
  missing.forEach(c => _bcTrackingChased.add(c.shipment.tracking));
  if (missing.length) {
    const oldest = Math.min(...missing.map(c => Date.parse(c.shipment.shippedAt) || Date.now()));
    _cpSweepReachBackTo = oldest;
    const pins = missing.map(c => c.shipment.tracking);
    // Two independent places to find the cost: Canada Post's record of the
    // label, and its receipt email. Whichever answers first files it; the other
    // sees the tracking number already on the books and skips it.
    sweepCanadaPostShipments({ force: true, pins })
      .finally(() => sweepShippingEmails({ force: true, pins }))
      .catch(() => {});
  }

  if (changes.length) {
    renderCustomShippoDestPicker();
    const n = changes.length;
    const title = `${n} order${n === 1 ? '' : 's'} marked shipped from Big Cartel`;
    const detail = linked
      ? `Tracking added, and ${linked} postage cost${linked === 1 ? '' : 's'} matched to ${linked === 1 ? 'its order' : 'their orders'}.`
      : 'Tracking added. The postage cost is added once Canada Post reports the label.';
    pushAppAlert({ id: 'bigcartel-tracking', icon: '📦', title, detail });
    notifyDeviceShipping(title, detail, 'lm-bc-tracking');
  }
  return { stamped: changes.length, linked };
}

/**
 * The same news as a phone or desktop notification, for when the app is in a
 * background tab. Uses the switch that already exists for new-order
 * notifications, so there is one setting, not two. Best-effort: a browser that
 * blocks notifications changes nothing here.
 */
function notifyDeviceShipping(title, body, tag, open = { to: 'tab', tab: 'shipping' }) {
  notifyDevice({ kind: 'orders', title, body, tag, open });
}

/** The card announcing labels bought elsewhere that filed themselves. */
function showPostageSweepAlert({ filed, linked, blank, needsReview, source = 'Canada Post' }) {
  const labels = `${filed} label${filed === 1 ? '' : 's'}`;
  const parts = [];
  if (linked > 0) parts.push(`${linked} matched to ${linked === 1 ? 'its order' : 'their orders'}`);
  if (blank > 0) parts.push(`${blank} ${blank === 1 ? 'needs' : 'need'} a postage amount`);
  if (needsReview > 0) parts.push(`${needsReview} ${needsReview === 1 ? 'needs' : 'need'} an order link`);

  const detail = parts.length
    ? `Added to Shipping & Postage from ${source}; ${parts.join(', ')}. Press Review to finish them.`
    : `Found in ${source} and added to Shipping & Postage.`;
  notifyDeviceShipping(`${labels} found in ${source}`, detail, 'lm-postage-sweep',
    { to: 'labels', source: source === 'your email' ? 'email' : 'canadapost' });
  pushAppAlert({
    // Keyed per source, so a Canada Post sweep and an email sweep finding
    // labels minutes apart do not overwrite each other's news.
    id: `postage-sweep-${source.replace(/[^a-z]+/gi, '-').toLowerCase()}`,
    icon: '📮',
    title: `${labels} found in ${source}`,
    detail,
    actionLabel: (blank || needsReview) ? 'Review labels' : '',
    action: (blank || needsReview)
      ? [['$stop'], ['openShippingReconciliationFromAlert', null, source === 'your email' ? 'email' : 'canadapost']] : '',
  });
}

function startCanadaPostSweep() {
  if (_cpSweepStarted || typeof window === 'undefined') return;
  _cpSweepStarted = true;
  startWatch(() => { sweepCanadaPostShipments(); }, { intervalMs: CP_SWEEP_INTERVAL_MS });
}

// ─── The carrier email, for everything Canada Post cannot be asked about ──
//
// The sweep above covers labels on the Canada Post account. Another courier's
// website is not on it, and neither is a Canada Post purchase made outside that
// customer number. What those leave is an email.
//
// This reuses the receipt scanner's Gmail pipeline wholesale — the search, the
// batched body fetch, both already built and both already talking to an Apps
// Script endpoint that takes a client-supplied query. Nothing new crosses to
// the script, so there is no version bump and nothing to redeploy.
//
// Reading is deterministic: lib/shipping-email.js finds the tracking number and
// the labelled total with regexes, and an email it cannot crack is left for the
// scanner's AI path rather than half-read. That keeps a five-minute background
// job free of per-email AI cost, makes the same email parse the same way every
// time, and means no figure in the ledger was ever invented by a model.

const EMAIL_SWEEP_INTERVAL_MS = 30 * 60 * 1000;
const EMAIL_SWEEP_COLD_START_DAYS = 14;
const EMAIL_SWEEP_LAST_KEY = 'lm-shipping-email-sweep-last';

let _emailSweepStarted = false;
let _emailSweeping = false;

function readEmailSweepStamp() {
  try { return Number(localStorage.getItem(EMAIL_SWEEP_LAST_KEY)) || 0; } catch (_) { return 0; }
}

function writeEmailSweepStamp(at) {
  try { localStorage.setItem(EMAIL_SWEEP_LAST_KEY, String(at)); } catch (_) { /* private mode */ }
}

async function gmailJson(action, params) {
  if (isCloudRoute('gmail')) {
    const sp = new URLSearchParams(params || '');
    const op = String(action || '').toLowerCase();
    const payload = op === 'listreceiptemails'
      ? { q: sp.get('q') || '', limit: Number(sp.get('limit')) || 50 }
      : op === 'getemailcontents'
        ? { ids: (sp.get('ids') || '').split(',').filter(Boolean) }
        : Object.fromEntries(sp.entries());
    const data = await callCloud('gmail', op, payload);
    if (data && data.error) throw new Error(String(data.error));
    return data || {};
  }
  const url = `${sheetsUrl}${sheetsUrl.includes('?') ? '&' : '?'}action=${action}&${params}`;
  const res = await fetch(url, { method: 'GET', mode: 'cors' });
  if (!res.ok) {
    const err = new Error(`Gmail search failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  // Apps Script reports its own failures as HTTP 200 plus {error}, so a bad
  // query or a stale deployment arrives looking like a success.
  if (data && data.error) throw new Error(String(data.error));
  return data || {};
}

/**
 * Look for labels a carrier emailed about, and file the ones it can read.
 *
 * Only emails carrying a verifiable tracking number are filed, and only ones
 * not already in the ledger under that number — which is also what stops this
 * and the Canada Post sweep filing the same Canada Post label twice.
 */
async function sweepShippingEmails({ force = false, pins = [] } = {}) {
  const configured = hasBackend('gmail', sheetsUrl);
  const { online, visible } = browserWatchState();
  const due = force
    ? configured && online && !_emailSweeping
    : dueForCheck({
      lastCheckedAt: readEmailSweepStamp(),
      now: Date.now(),
      intervalMs: effectiveInterval(
        EMAIL_SWEEP_INTERVAL_MS,
        integrationBackoffMs('shipping-email', EMAIL_SWEEP_INTERVAL_MS),
      ),
      online, configured, visible, busy: _emailSweeping,
    });
  if (!due) return null;

  _emailSweeping = true;
  try {
    const last = readEmailSweepStamp();
    const since = new Date(last
      // A day of overlap: an email can arrive between a sweep starting and
      // finishing, and a duplicate is caught by tracking number anyway whereas
      // a missed label is silent.
      ? last - 86400000
      : Date.now() - EMAIL_SWEEP_COLD_START_DAYS * 86400000).toISOString().slice(0, 10);

    // With tracking numbers to chase, search for those numbers in any mail
    // from the last 60 days: the label's receipt, whoever sent it. This is a
    // targeted look, so it leaves the regular sweep's clock alone.
    const byPin = pins.length > 0;
    const query = byPin
      ? trackingEmailQuery(pins, { since: new Date(Date.now() - 60 * 86400000).toISOString().slice(0, 10) })
      : shippingEmailQuery({ since });
    const found = await gmailJson('listReceiptEmails', `limit=25&q=${encodeURIComponent(query)}`);
    const ids = (found.emails || []).map(email => cpText(email?.id)).filter(Boolean);
    if (!ids.length) {
      if (!byPin) writeEmailSweepStamp(Date.now());
      noteIntegrationSuccess('shipping-email');
      return { filed: 0, linked: 0, blank: 0, stamped: 0 };
    }

    const bodies = await gmailJson('getEmailContents', `ids=${encodeURIComponent(ids.join(','))}`);
    const known = knownImportedPostageRefs();
    // The website's Shippo labels are already in the ledger as `shippo:` rows:
    // an email about the same parcel is the same cost, not a second one.
    const tracked = postageTrackingIndex(TAX_CENTER.businessExpenses || []);
    const knownOrders = getShippingReconciliationOrders();

    let filed = 0;
    let blank = 0;
    const filedRefs = new Set();
    (bodies.emails || []).forEach(email => {
      if (!email) return;
      const parsed = parseShippingEmail({
        subject: email.subject || '',
        body: email.body || email.plainBody || '',
        date: email.date || '',
        from: email.from || '',
      });
      // Null means no verifiable tracking number — newsletters, delivery
      // notices, the storefront's own order mail. Left alone rather than filed
      // half-read; the scanner's AI path is where a stubborn one goes.
      if (!parsed) return;

      const candidate = normalizeShippingEmail(parsed, { messageId: email.id });
      const ref = postageCandidateRef(candidate);
      if (!ref || known.has(ref) || tracked.has(candidate.trackingNumber)) return;
      known.add(ref);

      // Every email is read in the same instant, so the count keeps the ids apart.
      const expense = buildPostageExpense(candidate, { id: Date.now() + filed });
      expense.postageEmailFrom = cpText(email.from);
      expense.postageEmailSubject = cpText(email.subject);
      Object.assign(expense, reconcileShippingExpense({
        recipientName: expense.recipientName,
        recipientPostal: expense.recipientPostal,
        trackingNumber: expense.trackingNumber,
        date: expense.date,
      }, knownOrders));
      if (!TAX_CENTER.businessExpenses) TAX_CENTER.businessExpenses = [];
      TAX_CENTER.businessExpenses.unshift(expense);
      filedRefs.add(ref);
      filed++;
      if (needsAmount(candidate)) blank++;
    });

    if (!byPin) writeEmailSweepStamp(Date.now());
    noteIntegrationSuccess('shipping-email');

    if (filed) {
      const linked = applyConfidentShippingLinks();
      // The tracking number belongs on the order too, not only on the expense.
      const stamped = writeTrackingBackToOrders(TAX_CENTER.businessExpenses || []);
      await saveTaxCenter().catch(e => console.warn('Shipping email sweep save failed', e));
      renderTaxCenter();
      renderShippingAnalysisHub();
      const linkedNow = TAX_CENTER.businessExpenses
        .filter(expense => filedRefs.has(expense.ref) && expense.shippingMatchStatus === 'matched').length;
      showPostageSweepAlert({
        filed, linked: linkedNow, blank,
        needsReview: TAX_CENTER.businessExpenses
          .filter(expense => filedRefs.has(expense.ref) && isUnresolvedShippoPostage(expense)).length,
        source: 'your email',
      });
      return { filed, linked, blank, stamped };
    }
    return { filed: 0, linked: 0, blank: 0, stamped: 0 };
  } catch (error) {
    console.warn('Shipping email sweep failed', error);
    noteIntegrationFailure('shipping-email', error, { online, configured });
    return null;
  } finally {
    _emailSweeping = false;
  }
}

function startShippingEmailSweep() {
  if (_emailSweepStarted || typeof window === 'undefined') return;
  _emailSweepStarted = true;
  startWatch(() => { sweepShippingEmails(); }, { intervalMs: EMAIL_SWEEP_INTERVAL_MS });
}

export {
  applyBigCartelTracking,
  cpText,
  gmailJson,
  startCanadaPostSweep,
  startShippingEmailSweep,
  sweepCanadaPostShipments,
  sweepShippingEmails,
};
