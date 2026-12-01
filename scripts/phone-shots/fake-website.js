// The shop's website, stood in for in the browser rig (phone shots, e2e and the
// run-lyrical-inventory driver). Mirrors the fake in
// tests/website-link-import.test.js: an inbox of websiteOrders documents the
// app watches, and a publish that runs the real server rules
// (planWebsitePublish) against what the app actually saved to the cloud.
//
// Nothing arrives until a script calls window.__shotsWeb.connect() and
// push(order), so screenshots of an untouched app are unchanged. The app only
// starts watching a few moments after __shotsReady (startWebsiteLink runs last
// in sign-in), so whatever was sent before then is replayed when it does, the
// way Firestore hands a new listener the documents already there.
import { planWebsitePublish } from '../../src/lib/website-link.js';

export function installFakeWebsite(win, cloud) {
  const web = {
    docs: {},          // the server's websiteOrders, by id
    publishes: [],     // every publish the app sent, oldest first
    ordersCb: null,
    statusCb: null,
    status: null,
    /** The website has checked in and the owner switched the link on. */
    connect() {
      web.status = { website: { at: new Date().toISOString() }, app: { importConsentAt: '2026-10-01T00:00:00.000Z' } };
      web.statusCb?.(web.status);
    },
    /** The website pushes (or re-pushes) a paid order: it lands in the inbox, pending. */
    push(order) {
      web.docs[order.orderId] = { ...(web.docs[order.orderId] || {}), web: order, pending: true };
      web.deliver();
    },
    deliver() {
      const pending = Object.entries(web.docs).filter(([, d]) => d.pending).map(([id, d]) => ({ id, ...JSON.parse(JSON.stringify(d)) }));
      web.ordersCb?.(pending, { fromCache: false });
    },
  };

  async function publish(args) {
    web.publishes.push(JSON.parse(JSON.stringify(args)));
    const books = {};
    for (const [id, json] of Object.entries(cloud.books)) {
      const saved = JSON.parse(json);
      books[id] = { hist: saved.hist || [], ledger: saved.ledger || [], metadata: saved };
    }
    const now = new Date().toISOString();
    const plan = planWebsitePublish({ ...args, books, catalog: cloud.catalog, orderDocs: web.docs, now });
    for (const { orderId, data } of plan.orderUpdates) {
      const doc = web.docs[orderId];
      for (const [key, value] of Object.entries(data)) {
        if (key.startsWith('app.')) doc.app = { ...(doc.app || {}), [key.slice(4)]: value };
        else doc[key] = value;
      }
    }
    if (plan.orderUpdates.length) web.deliver();
    return { ok: true, at: now, feeds: plan.feeds.length, accepted: plan.accepted, refused: plan.refused, sent: plan.sent, current: plan.current, blocked: [], unavailable: [] };
  }

  Object.assign(win, {
    _fbWatchWebsiteOrders: (cb) => { web.ordersCb = cb; if (Object.keys(web.docs).length) web.deliver(); return () => {}; },
    _fbWatchWebsiteLinkStatus: (cb) => { web.statusCb = cb; if (web.status) cb(web.status); return () => {}; },
    _fbMarkLinkSwitchedOn: async (at) => at,
    _fbPublishWebsiteLink: publish,
  });
  win.__shotsWeb = web;
  return web;
}
