// Website orders — the shop's website and this app, kept in step.
//
// The website writes each paid order into an inbox in this app's database
// (contract: docs/website-link.md). While the publisher has the app open and
// online, this module:
//
//   1. watches that inbox for orders marked `pending`,
//   2. turns each one into ordinary sale rows through the same ledger writes a
//      sale typed in by hand uses (writeOrderToLedger, the void helpers,
//      recomputeAfters, the Google Sheet sync) — so stock, earnings, Stock
//      After and the merge all treat it like any other sale,
//   3. links an order the owner already entered by hand instead of counting it
//      twice, and lists anything unclear under "Needs you",
//   4. after the books are saved, runs ONE transaction (src/data/firebase/website.js) that
//      re-reads the saved books, marks the orders done, publishes the stock
//      number the website follows, and sends back any label bought here.
//
// The rules themselves are pure and tested in src/lib/website-link.js; this
// file is the wiring and the "From your website" card on the Orders tab.
//
// Nothing here runs at import time (see tests/features-boundary.test.js).
import { BOOKS, onBookEvent, states } from '../core/store.js';
import { cloud } from '../data/cloud.js';
import { readJson, writeJson } from '../data/device.js';
import { countWebsiteOrdersNotSent, websiteAdmin } from '../lib/app-switch.js';
import { localDay } from '../lib/calendar-day.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { promptDialog } from '../lib/modal.js';
import { isTestBook } from '../lib/test-book.js';
import { showToast } from '../lib/toast.js';
import { cleanWebsiteTodo } from '../lib/website-todo.js';
import { blockedHtml, factsHtml, latestOrdersHtml, promisedHtml, reviewHtml, statusLine, testsHtml, unlinkedHtml } from './website-link-cards.js';
import { detailDiffsHtml, detailDiffsToShow, keepDetail, loadKeptDetails, useWebsiteDetail } from './website-link-details.js';
import { decide, scheduleImport } from './website-link-import.js';
import { publishWebsiteLinkNow, scheduleWebsiteFeedPublish } from './website-link-publish.js';
import {
  addShopBook, dismissShopBook, offeredShopBooks, publishAppTodo, resendLinkRequests, shopBooksHtml,
  undoDismissShopBook,
} from './website-link-shop.js';
import { linkAllowed, noteLinkSeen, QUIET_CHECK_MS, quietSince, shopHere, site, UNLINKED_KEY } from './website-link-state.js';
import { copyOldExtras, copyOldRecords, leaveOldRecords, runStorageCheck, storageHtml } from './website-link-storage.js';

export { runWebsiteImport } from './website-link-import.js';
export { scheduleWebsiteFeedPublish, publishWebsiteLinkNow } from './website-link-publish.js';
export { noteBookAddedFromWebsite } from './website-link-shop.js';
export { runStorageCheck } from './website-link-storage.js';
import { refreshCovers } from './website-link-photos.js';
export { coverPhotoHtml } from './website-link-photos.js';

// ── Start, watch ───────────────────────────────────────────────────────────

/** Publisher only, once every book has loaded. Safe to call more than once. */
export function startWebsiteLink() {
  if (site.started || !linkAllowed()) return;
  site.started = true;
  wireCard();
  try {
    cloud.watchWebsiteOrders(onOrders, onWatchError);
  } catch (e) { onWatchError(e); }
  try {
    if (typeof cloud.watchWebsiteLinkStatus === 'function') cloud.watchWebsiteLinkStatus(onLinkStatus, onWatchError);
  } catch (e) { onWatchError(e); }
  window.addEventListener('online', () => { scheduleImport(0); scheduleWebsiteFeedPublish('all'); resendLinkRequests(); });
  // The website's stock follows the cloud copy: publish when this device's
  // save lands, or when another device's save replaces the copy here.
  onBookEvent('book-saved', ({ bookId }) => scheduleWebsiteFeedPublish(bookId));
  onBookEvent('book-changed', ({ bookId, source }) => { if (source === 'remote') scheduleWebsiteFeedPublish(bookId); });
  scheduleWebsiteFeedPublish('all');
  loadKeptDetails();
  renderWebsiteLinkCard();
  runStorageCheck();
  // A link that goes quiet only shows as time passes: look again every few minutes.
  setInterval(() => { renderWebsiteLinkCard(); noteWebsiteTodo(); }, QUIET_CHECK_MS);
}

function onWatchError(err) {
  const denied = err && (err.code === 'permission-denied' || err.code === 'PERMISSION_DENIED');
  site.watchError = denied
    ? 'This app isn’t allowed to read the website’s orders yet. Publish the new database rules (see the setup steps), then reload.'
    : 'The connection to the website’s orders dropped. Reload the app once you’re back online.';
  renderWebsiteLinkCard();
  noteWebsiteTodo();
}

function onOrders(docs, meta = {}) {
  site.watchError = '';
  site.ordersSeen = true;
  // A snapshot from this device's cache can be older than the books it has
  // since saved (a refund already brought in, say). It is shown, never applied:
  // the server's own snapshot follows and is the one imported.
  site.docsFromCache = !!(meta && meta.fromCache);
  // ⚡ Bolt Optimization: Replace chained .filter().map() with a single imperative loop to eliminate intermediate array allocations
  site.docs = new Map();
  for (const d of docs || []) {
    if (d && d.id) {
      site.docs.set(d.id, d);
    }
  }
  if (site.docs.size) noteLinkSeen();
  noteUnlinked(docs || []);
  scheduleImport(0);
}

/** The parts of the link documents an import depends on (not the to-do lists or the books offered). */
function importView(link) {
  const app = { ...((link && link.app) || {}) };
  delete app.todo; delete app.linkRequests; delete app.dismissedShopBooks;
  return JSON.stringify({ website: (link && link.website) || null, app });
}

function onLinkStatus(status, meta = {}) {
  const next = {
    website: (status && status.website) || null,
    app: (status && status.app) || null,
    catalog: (status && status.catalog) || null,
  };
  // The watch also reports when only the copy's state changed (saved copy → server): no new import then.
  const changed = !site.linkKnown || importView(next) !== importView(site.link);
  site.link = next;
  site.linkKnown = true;
  refreshCovers(); // the pages were drawn before this list came in
  if (!(meta && meta.fromCache)) {
    site.linkFromServer = true;
    resendLinkRequests();
  }
  if (site.link.website) noteLinkSeen();
  if (changed) scheduleImport(0);
  renderWebsiteLinkCard();
  noteWebsiteTodo();
}

/** Copies the website sold of editions not linked to a book here, per order. */
function noteUnlinked(docs) {
  const map = readJson(UNLINKED_KEY, {});
  docs.forEach(d => {
    if (d.web && d.web.test === true) return; // a rehearsal sells nothing
    const list = Array.isArray(d.web && d.web.unlinked) ? d.web.unlinked : [];
    const qty = list.reduce((n, u) => n + (Math.floor(Number(u && u.qty)) || 0), 0);
    if (qty > 0) map[d.id] = { qty, titles: list.map(u => String((u && u.title) || '')).filter(Boolean).slice(0, 3) };
    else delete map[d.id];
  });
  writeJson(UNLINKED_KEY, map);
}

/** What the To-do list should show for website orders and the storage check. */
export function websiteLinkTodo() {
  const needYou = site.review.filter(p => !site.later.has(p.orderId)).length;
  const books = (site.storage && site.storage.books) || [];
  return {
    needYou,
    // The test book is a sandbox: what's in its old copy never matters to the business.
    storageMissing: books.filter(b => b.status === 'missing' && !isTestBook(BOOKS[b.id])).map(b => ({ title: b.title, count: b.missing.length })),
    quietSince: site.watchError ? '' : quietSince(),
    // Only what needs the owner goes on the To-do list; a one-off failure retries by itself.
    problem: site.watchError || (site.publishLasting ? site.publishError : '') || '',
    // What waits on the website: its own to-do items, the website orders not
    // sent yet (none before the link's first look) and its books not here yet.
    websiteItems: shopHere() ? cleanWebsiteTodo(site.link.website) : [],
    notSent: shopHere() ? websiteNotSentCount() : null,
    notSentHref: `${websiteAdmin()}#orders`,
    shopBooks: shopHere() ? offeredShopBooks().length : 0,
    // Shown on this app's To-do list only: never sent to the website (publishAppTodo).
    detailDiffs: shopHere() ? detailDiffsToShow().length : 0,
  };
}

/** The same for the phone's own Website orders screen, with how the link is doing and the last storage check. */
export const websiteLinkView = () => ({ on: site.started, status: statusLine(), needYou: websiteLinkTodo().needYou, storage: site.storage, checking: !!site.storageRunning });

// Tell the To-do list and the landing rail when what they show has changed.
export function noteWebsiteTodo() {
  const todo = websiteLinkTodo();
  publishAppTodo(todo);
  const sig = JSON.stringify(todo);
  if (sig === site.todoSig) return;
  site.todoSig = sig;
  // todo-screens.js listens and redraws the To-do list and landing rail.
  try { window.dispatchEvent(new CustomEvent('website-link-todo')); } catch (_) { /* they refresh on their own later */ }
}

async function rehearsePostage(orderId) {
  const doc = site.docs.get(orderId);
  if (!doc || !doc.web || doc.web.test !== true) return;
  const tracking = await promptDialog(
    'Type the tracking number of a test label for this rehearsal order. The website checks whether it would dispatch the order, and never changes a test order or emails anyone.',
    '',
    { title: 'Rehearse the postage', okLabel: 'Send to the website', placeholder: 'Tracking number' },
  );
  const trackingNumber = String(tracking || '').trim();
  if (!trackingNumber) return;
  const res = await publishWebsiteLinkNow({
    testShipments: [{ orderId, shipment: { trackingNumber, labelSource: 'hand', shippedAt: localDay() } }],
  });
  if (res && res.sent && res.sent.length) showToast('Sent to the website — its answer appears here in a few minutes', 'ok', 5000);
  else if (res) showToast('The website already has that tracking number for this order', 'warn', 4000);
  else showToast('Couldn’t send it. Once you’re online, press Rehearse the postage again.', 'err', 5000);
}

/** Take a rehearsal order off the list (the website never counted it either). */
async function clearRehearsal(orderId, button) {
  const doc = site.docs.get(orderId);
  if (!doc || !doc.web || doc.web.test !== true) return;
  if (button) button.disabled = true;
  const reply = doc.shipmentReply && typeof doc.shipmentReply === 'object' ? doc.shipmentReply : null;
  const res = await publishWebsiteLinkNow({
    marks: [{ orderId, hash: doc.web.hash, effect: {}, decisions: {}, replyAt: (reply && reply.at) || '', test: true }],
  });
  if (res && Array.isArray(res.accepted) && res.accepted.includes(orderId)) {
    site.docs.delete(orderId);
    site.tests = site.tests.filter(p => p.orderId !== orderId);
    renderWebsiteLinkCard();
    showToast('Rehearsal order cleared', 'ok');
    return;
  }
  if (button) button.disabled = false;
  showToast('Couldn’t clear it just now. Once you’re online, press ✕ again.', 'warn', 5000);
}

function wireCard() {
  if (site.wired) return;
  const card = $('web-link-card');
  if (!card) return;
  site.wired = true;
  card.addEventListener('click', (event) => {
    const btn = event.target && event.target.closest ? event.target.closest('[data-wl-action]') : null;
    if (!btn || !card.contains(btn)) return;
    const { wlAction: action, order, book, key } = btn.dataset;
    if (action === 'same') decide(order, book, 'same', key);
    else if (action === 'different') decide(order, book, 'different');
    else if (action === 'later') { site.later.add(order); renderWebsiteLinkCard(); }
    else if (action === 'unlater') { site.later.clear(); renderWebsiteLinkCard(); }
    else if (action === 'retry') { scheduleImport(0); scheduleWebsiteFeedPublish('all'); }
    else if (action === 'storage-check') runStorageCheck();
    else if (action === 'copy-old-extras') copyOldExtras(btn);
    else if (action === 'copy-old') copyOldRecords(book, btn);
    else if (action === 'leave-old') leaveOldRecords(book, btn);
    else if (action === 'rehearse') rehearsePostage(order);
    else if (action === 'clear-test') clearRehearsal(order, btn);
    else if (action === 'hide-unlinked') { writeJson(UNLINKED_KEY, {}); renderWebsiteLinkCard(); }
    else if (action === 'shop-add') addShopBook(key);
    else if (action === 'shop-dismiss') dismissShopBook(key, btn);
    else if (action === 'shop-undo') undoDismissShopBook(key);
    else if (action === 'shop-more') { site.shopOpen = !site.shopOpen; renderWebsiteLinkCard(); }
    else if (action === 'detail-use') useWebsiteDetail(btn.dataset.id, btn);
    else if (action === 'detail-keep') keepDetail(btn.dataset.id);
    else if (action === 'detail-more') { site.detailsOpen = !site.detailsOpen; renderWebsiteLinkCard(); }
  });
}

export function renderWebsiteLinkCard() {
  const card = $('web-link-card');
  if (!card) return;
  if (!site.started) { card.hidden = true; return; }
  card.hidden = false;
  const s = statusLine();
  const chipEl = $('wl-state');
  if (chipEl) {
    chipEl.className = `wl-chip is-${s.tone}`;
    draw(chipEl, `<span aria-hidden="true">${s.glyph}</span> ${escapeHtml(s.word)}`);
  }
  const statusEl = $('wl-status');
  if (statusEl && statusEl.textContent !== s.text) statusEl.textContent = s.text;
  const body = $('wl-body');
  if (body) draw(body, [factsHtml(), reviewHtml(), latestOrdersHtml(), shopBooksHtml(), detailDiffsHtml(), promisedHtml(), blockedHtml(), unlinkedHtml(), storageHtml(), testsHtml()].join(''));
  // The app switcher's "not sent yet" count follows the same orders.
  try { window.dispatchEvent(new Event('website-link-changed')); } catch (_) { /* old browser */ }
}

// ── For the search box ─────────────────────────────────────────────────────

/**
 * What the app knows about the website, for the one search box
 * (lib/app-search.js): its books (catalog.books and catalog.linked) and the
 * website orders held here — waiting ones and the sales they became.
 */
export function websiteSearchSources() {
  if (!shopHere()) return { shopBooks: [], orders: [] };
  const cat = site.link.catalog || {};
  const shopBooks = [
    ...(Array.isArray(cat.books) ? cat.books : []),
    ...(Array.isArray(cat.linked) ? cat.linked : []),
  ];
  const orders = [];
  site.docs.forEach((d, id) => {
    if (d && d.web && d.web.test === true) return;
    orders.push({ orderId: id, number: (d && d.web && d.web.number) || '' });
  });
  Object.keys(states).forEach((bookId) => {
    if (!BOOKS[bookId] || isTestBook(BOOKS[bookId])) return;
    ((states[bookId] && states[bookId].hist) || []).forEach((h) => {
      if (h && h.webOrderId) orders.push({ orderId: h.webOrderId, number: h.num || '' });
    });
  });
  return { shopBooks, orders };
}

// ── For the app switcher ───────────────────────────────────────────────────

/**
 * Website orders paid and not sent yet (lib/app-switch.js), or null before the
 * link has had its first look — no count is shown then, never a made-up 0.
 * Reads the orders still waiting here and the sales the others became.
 */
export function websiteNotSentCount() {
  if (!site.started || !site.ordersSeen) return null;
  const rows = [];
  Object.keys(states).forEach((bookId) => {
    if (!BOOKS[bookId] || isTestBook(BOOKS[bookId])) return;
    ((states[bookId] && states[bookId].hist) || []).forEach((h) => { if (h && h.webOrderId) rows.push(h); });
  });
  return countWebsiteOrdersNotSent({ docs: [...site.docs.values()], rows });
}

/** The waiting websiteOrders document for one order, or null. */
export function websiteOrderDoc(orderId) {
  return site.docs.get(String(orderId || '')) || null;
}
