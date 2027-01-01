// Website orders: telling the website the stock numbers it follows, and which orders are done.
import { scheduleRender } from '../core/navigation.js';
import { screens } from '../core/screens.js';
import { BOOKS } from '../core/store.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { cloud } from '../data/cloud.js';
import { writeJson } from '../data/device.js';
import { noteIntegrationFailure, noteIntegrationSuccess } from '../lib/integration-watch.js';
import { appShipmentFor, hasAppTracking, linkedPostageFor, WEBSITE_IMPORT_BATCH } from '../lib/website-link.js';
import { bookLoaded, bookTitle, build, deviceLabel, heldOrders, online, site, websiteRowsByOrder } from './website-link-state.js';
import { SENT_KEY, sentMap } from './website-shipment.js';

const PUBLISH_DEBOUNCE_MS = 4000;

// ── Publish ────────────────────────────────────────────────────────────────

/**
 * Queue a stock-feed publish for one book ('all' for every book). Debounced:
 * a burst of saves sends one transaction.
 */
export function scheduleWebsiteFeedPublish(bookId) {
  if (bookId === 'all') site.publishAll = true;
  else if (bookId) site.publishBooks.add(String(bookId));
  if (!site.started) return;
  clearTimeout(site.publishTimer);
  site.publishTimer = setTimeout(() => { publishWebsiteLinkNow(); }, PUBLISH_DEBOUNCE_MS);
}

/** Orders whose label (bought or linked here) the website hasn't answered yet. */
function shipmentCandidates() {
  const expenses = (TAX_CENTER && TAX_CENTER.businessExpenses) || [];
  const sent = sentMap();
  const out = [];
  for (const [orderId, rows] of websiteRowsByOrder()) {
    if (!rows.some(r => !r.voided && hasAppTracking(r))) continue;
    const linkedPostage = linkedPostageFor(rows[0].num, expenses);
    const shipment = appShipmentFor(rows, linkedPostage, null);
    if (!shipment) continue;
    if (rows.some(r => r.webShipment && r.webShipment.hash === shipment.hash)) continue;
    if (sent[orderId] === shipment.hash) continue;
    out.push({ orderId, linkedPostage });
    if (out.length >= WEBSITE_IMPORT_BATCH) break;
  }
  return out;
}

export function publishWebsiteLinkNow(opts = {}) {
  const run = () => doPublish(opts).catch(e => { console.error('[website link] publish failed', e); return null; });
  site.publishChain = site.publishChain ? site.publishChain.then(run) : run();
  return site.publishChain;
}

async function doPublish({ marks = [], books = [], testShipments = [] } = {}) {
  if (!site.started || typeof cloud.publishWebsiteLink !== 'function') return null;
  clearTimeout(site.publishTimer);
  const ids = new Set(books);
  if (site.publishAll) Object.keys(BOOKS).forEach(id => ids.add(id));
  site.publishBooks.forEach(id => ids.add(id));
  if (!online()) return null; // keep the queued books for when the connection is back
  site.publishAll = false;
  site.publishBooks = new Set();
  const bookIds = [...ids].filter(id => BOOKS[id] && bookLoaded(id));
  const shipments = shipmentCandidates();
  if (!bookIds.length && !marks.length && !shipments.length && !testShipments.length) return null;

  let res;
  try {
    res = await cloud.publishWebsiteLink({ bookIds, marks, shipments, testShipments, heldOrders: heldOrders(), build: build(), device: deviceLabel() });
  } catch (e) {
    bookIds.forEach(id => site.publishBooks.add(id));
    const denied = e && (e.code === 'permission-denied' || e.code === 'PERMISSION_DENIED');
    site.publishError = denied
      ? 'The website link isn’t allowed to save yet. Publish the new database rules (see the setup steps).'
      : 'Couldn’t reach the website link just now. It tries again after your next change.';
    site.publishLasting = !!denied;
    // A refusal won't fix itself, so it speaks at once (as a refused key does);
    // anything else waits for a few failures in a row before it says so.
    noteIntegrationFailure('website-link', denied ? { status: 403, message: e.message } : e, { online: online() });
    screens.renderWebsiteLinkCard();
    return null;
  }
  if (!res || typeof res !== 'object') return null;
  if (res.ok === false) {
    site.publishError = 'Your settings still live in the old storage, so the website link can’t run yet.';
    site.publishLasting = true;
    screens.renderWebsiteLinkCard();
    return res;
  }
  noteIntegrationSuccess('website-link');
  // A book whose saved copy couldn't be read was left out of the feed, so the
  // website keeps showing its old stock number until that's sorted. Said on
  // the card and in the To-do list rather than left in the console.
  const missing = (res.unreadable || []).filter(id => BOOKS[id]);
  if (missing.length) {
    const names = missing.map(bookTitle).join(', ');
    site.publishError = `The website still shows the old stock number for ${names}, because the app couldn’t read ${missing.length === 1 ? 'that book’s' : 'those books’'} saved copy in the cloud. It tries again after your next change.`;
    site.publishLasting = true;
    missing.forEach(id => site.publishBooks.add(id));
  } else {
    site.publishError = '';
    site.publishLasting = false;
  }
  const sent = sentMap();
  [...(res.sent || []), ...(res.current || [])].forEach(s => { sent[s.orderId] = s.hash; });
  writeJson(SENT_KEY, sent);
  if (res.feeds) site.lastFeedAt = res.at;
  if (res.accepted && res.accepted.length) site.lastImportAt = res.at;
  (res.blocked || []).forEach(id => site.blockedBooks.add(id));
  screens.noteWebsiteTodo();
  if (res.sent && res.sent.length) scheduleRender();
  screens.renderWebsiteLinkCard();
  return res;
}

/** Record, once, when website orders started coming in (websiteLink/app.importConsentAt). */
// The server keeps the first day recorded: a device whose cached status hasn't
// caught up yet gets that day back instead of overwriting it with today.
export async function markLinkSwitchedOn() {
  if (typeof cloud.markLinkSwitchedOn !== 'function') return;
  try {
    const at = await cloud.markLinkSwitchedOn(new Date().toISOString());
    site.link = { ...site.link, app: { ...(site.link.app || {}), importConsentAt: at } };
  } catch (e) {
    // Not saved: carry on. With no day recorded, tracking already on a
    // hand-entered sale is always treated as the sale's own — the safe side.
    console.warn('[website link] could not record when the link was switched on', e);
  }
}
