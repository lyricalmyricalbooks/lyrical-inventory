// The link with the shop's website (docs/website-link.md).
//
// The website's Cloud Functions write each paid order into websiteOrders/{id} and set `pending`. This app turns it into
// ledger rows through its normal save, then, in ONE transaction that re-reads the server's copy of the books, publishes
// the stock feed, marks the orders it brought in, and sends back any label bought here. Nothing outside writes into a
// book's own records.
import { bookPartRef, readRecordTx, safeParse } from './records.js';
import { collection, deleteField, doc, fs, getDoc, isPublisher, mustBePublisher, onSnapshot, query, runTransaction, setDoc, where } from './sdk.js';
import { appIsMoved, bookIsMoved } from './which-storage.js';
import { emptyPart } from '../../lib/merge-state.js';
import { pieceId } from '../../lib/stored-chunks.js';
import { planWebsitePublish } from '../../lib/website-link.js';

// Record, once, when website orders started coming in. Read from the server in
// a transaction, so a device whose cache hasn't seen the saved day yet can't
// overwrite it. Returns the day that is on record.
export const markLinkSwitchedOn = async (at) => {
  mustBePublisher();
  const r = doc(fs, 'websiteLink', 'app');
  return runTransaction(fs, async (tx) => {
    const snap = await tx.get(r);
    const existing = snap.exists() ? (snap.data() || {}).importConsentAt : '';
    if (typeof existing === 'string' && existing) return existing;
    tx.set(r, { importConsentAt: String(at) }, { merge: true });
    return String(at);
  });
};

// Settings › Cloud costs: the summary the website writes each morning
// (websiteLink/cloudCosts, which the publisher can already read), or null before the first one. Read-only here.
export const readCloudCosts = async () => {
  if (!isPublisher()) return null;
  const snap = await getDoc(doc(fs, 'websiteLink', 'cloudCosts'));
  return snap.exists() ? snap.data() : null;
};

// WEBSITE LINK  (website ↔ inventory app — docs/website-link.md)
// The website's Cloud Functions write each paid order into websiteOrders/{id}
// and set `pending`. This app turns it into ledger rows through its normal
// save path, then — in ONE transaction that re-reads the server's copy of the
// books — publishes the stock feed, marks the orders it brought in, and sends
// back any label bought here. Nothing outside writes into a book's own data.
let _webOrdersUnsub = null;
export const watchWebsiteOrders = (cb, onErr) => {
  try {
    if (_webOrdersUnsub) { try { _webOrdersUnsub(); } catch (_) {} _webOrdersUnsub = null; }
    const pendingOrders = query(collection(fs, 'websiteOrders'), where('pending', '==', true));
    _webOrdersUnsub = onSnapshot(pendingOrders, (snap) => {
      const docs = [];
      snap.forEach(d => docs.push({ id: d.id, ...(d.data() || {}) }));
      cb(docs, { fromCache: !!(snap.metadata && snap.metadata.fromCache) });
    }, (err) => {
      console.error('website orders watch failed', err);
      if (typeof onErr === 'function') onErr(err);
    });
    return () => { if (_webOrdersUnsub) { try { _webOrdersUnsub(); } catch (_) {} _webOrdersUnsub = null; } };
  } catch (e) {
    console.error('fbWatchWebsiteOrders failed', e);
    if (typeof onErr === 'function') onErr(e);
    return null;
  }
};

// websiteLink/website is the website's heartbeat; websiteLink/app is ours.
let _webLinkUnsub = null;
export const watchWebsiteLinkStatus = (cb, onErr) => {
  try {
    if (_webLinkUnsub) { try { _webLinkUnsub(); } catch (_) {} _webLinkUnsub = null; }
    // With metadata changes, so the caller also hears when this device's saved copy is confirmed by
    // the server (the website's heartbeat in a saved copy can be hours old).
    _webLinkUnsub = onSnapshot(collection(fs, 'websiteLink'), { includeMetadataChanges: true }, (snap) => {
      const out = { website: null, app: null, catalog: null };
      snap.forEach(d => { if (d.id === 'website' || d.id === 'app' || d.id === 'catalog') out[d.id] = d.data() || {}; });
      cb(out, { fromCache: !!(snap.metadata && snap.metadata.fromCache) });
    }, (err) => {
      console.error('website link status watch failed', err);
      if (typeof onErr === 'function') onErr(err);
    });
    return () => { if (_webLinkUnsub) { try { _webLinkUnsub(); } catch (_) {} _webLinkUnsub = null; } };
  } catch (e) {
    console.error('fbWatchWebsiteLinkStatus failed', e);
    if (typeof onErr === 'function') onErr(e);
    return null;
  }
};

// This app's to-do list for the website (websiteLink/app.todo), replaced whole.
// Like every Firestore write it is kept on this device while offline and sent
// when the connection is back; the promise settles once the server answers.
export const writeAppTodo = async (todo) => {
  mustBePublisher();
  await setDoc(doc(fs, 'websiteLink', 'app'), { todo }, { mergeFields: ['todo'] });
  return true;
};

// "Add to the app" saved a book: ask the website to link its edition `key` to
// it (websiteLink/app.linkRequests[key]). Other keys are kept (a merge), and
// `drop` lists old requests to remove so the map stays within the rules' bound.
export const requestWebsiteLink = async (key, value, drop = []) => {
  mustBePublisher();
  const linkRequests = { [String(key)]: { inventoryBookId: String(value.inventoryBookId), at: String(value.at) } };
  (drop || []).forEach(k => { if (k !== key) linkRequests[String(k)] = deleteField(); });
  await setDoc(doc(fs, 'websiteLink', 'app'), { linkRequests }, { merge: true });
  return true;
};

// "Not a book for the app" (at = ISO) or its undo (at = null) for one website edition.
export const setShopBookDismissed = async (key, at, drop = []) => {
  mustBePublisher();
  const dismissedShopBooks = { [String(key)]: at ? String(at) : deleteField() };
  (drop || []).forEach(k => { if (k !== key) dismissedShopBooks[String(k)] = deleteField(); });
  await setDoc(doc(fs, 'websiteLink', 'app'), { dismissedShopBooks }, { merge: true });
  return true;
};

const WEB_LINK_PARTS = ['hist', 'ledger', 'metadata'];

// One transaction:
//   reads   settings/catalog, the involved websiteOrders docs, and the hist /
//           ledger / metadata parts of every book involved — all from the
//           SERVER, so a device holding a stale copy can't send the stock feed
//           backwards or mark an order it never actually saved
//   decides with planWebsitePublish (src/lib/website-link.js, unit-tested)
//   writes  websiteStockFeed/{book}, websiteOrders/{id} (imported, pending,
//           app.* only) and websiteLink/app
// Books still in the Realtime Database can't be read inside a Firestore
// transaction; they come back in `blocked` and nothing is published for them.
export const publishWebsiteLink = async ({ bookIds = [], marks = [], shipments = [], testShipments = [], heldOrders = [], build = '', device = '' } = {}) => {
  mustBePublisher();
  const empty = { feeds: 0, accepted: [], refused: [], sent: [], current: [], blocked: [], unavailable: [], unreadable: [] };
  if (!appIsMoved()) return { ok: false, reason: 'old-storage', ...empty };
  const orderIds = [...new Set([
    ...marks.map(m => m && m.orderId),
    ...shipments.map(s => s && s.orderId),
    ...testShipments.map(t => t && t.orderId),
  ].filter(Boolean).map(String))];
  const requested = [...new Set((bookIds || []).filter(Boolean).map(String))];

  return runTransaction(fs, async (tx) => {
    const now = new Date().toISOString();
    const orderSnaps = await Promise.all(orderIds.map(id => tx.get(doc(fs, 'websiteOrders', id))));
    const orderDocs = {};
    orderIds.forEach((id, i) => { orderDocs[id] = orderSnaps[i].exists() ? orderSnaps[i].data() : null; });

    const involved = new Set(requested);
    marks.forEach(m => Object.keys((m && m.effect) || {}).forEach(id => involved.add(id)));
    Object.values(orderDocs).forEach(d => {
      if (d && d.web && d.web.books && typeof d.web.books === 'object') Object.keys(d.web.books).forEach(id => involved.add(id));
    });
    const blocked = [...involved].filter(id => !bookIsMoved(id));
    const readable = [...involved].filter(id => bookIsMoved(id));

    const catalogSnap = await tx.get(doc(fs, 'settings', 'catalog'));
    // Each part with its pieces joined (a big sales history is kept in
    // pieces, see lib/stored-chunks.js). A piece that can't be read leaves
    // the book out, like an unreadable part always has.
    const readPart = async (id, p) => {
      try {
        return await readRecordTx(tx, bookPartRef(id, p), i => bookPartRef(id, pieceId(p, i)));
      } catch (e) {
        console.warn(`[FB] website link: ${id}/${p} could not be read`, e);
        return { exists: true, text: null, chunks: 0 };
      }
    };
    const partSnaps = await Promise.all(readable.flatMap(id => WEB_LINK_PARTS.map(p => readPart(id, p))));
    const books = {};
    const unreadable = [];
    readable.forEach((id, i) => {
      const snaps = partSnaps.slice(i * WEB_LINK_PARTS.length, (i + 1) * WEB_LINK_PARTS.length);
      // No documents at all: this book's data still lives in the old storage
      // (see loadBook's fallback), so the server has nothing trustworthy yet.
      if (!snaps.some(s => s.exists)) return;
      const parts = {};
      let ok = true;
      WEB_LINK_PARTS.forEach((p, j) => {
        const s = snaps[j];
        if (!s.exists) { parts[p] = emptyPart(p); return; }
        const value = safeParse(s.text);
        if (value == null) ok = false; else parts[p] = value;
      });
      if (ok) books[id] = parts; else unreadable.push(id);
    });
    const catalog = catalogSnap.exists() ? (safeParse((catalogSnap.data() || {}).data) || {}) : {};

    const plan = planWebsitePublish({ bookIds: requested, books, catalog, orderDocs, marks, shipments, testShipments, heldOrders, now, build, device });
    plan.feeds.forEach(f => tx.set(doc(fs, 'websiteStockFeed', f.bookId), f.doc));
    plan.orderUpdates.forEach(u => tx.update(doc(fs, 'websiteOrders', u.orderId), u.data));
    const app = { build: String(build || '') };
    if (plan.feeds.length) app.lastFeedAt = now;
    if (plan.accepted.length) app.lastImportAt = now;
    tx.set(doc(fs, 'websiteLink', 'app'), app, { merge: true });
    return {
      ok: true,
      at: now,
      feeds: plan.feeds.length,
      accepted: plan.accepted,
      refused: plan.refused,
      sent: plan.sent,
      current: plan.current,
      blocked,
      unavailable: readable.filter(id => !books[id]),
      // Of those, the books whose saved copy is there but couldn't be read
      // (not merely not moved to this storage yet): their stock isn't sent.
      unreadable,
    };
  });
};
