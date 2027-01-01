// The rules between this app and the website, in one place to import from. Contract: docs/website-link.md. The rules are in the website-link-*.js files.
//
// The website ↔ inventory app link, as pure rules.
//
// The shop's website writes each paid order into an inbox in this app's
// database (`websiteOrders/{orderId}`, contract in docs/website-link.md). This
// module decides, with no DOM and no Firebase, what that order means for the
// ledger:
//
//   - which `hist` row each book should end up with (desiredWebsiteRows),
//   - whether a sale already in the books is that order (matchExistingRows),
//   - what has to change on a row (rowPatch) and what the copies add up to
//     (webOrderEffect),
//   - the stock number the website follows (websiteStockFeed),
//   - and the label to send back when postage for a website order was bought
//     here (appShipmentFor).
//
// The inventory app is the master count. A website order arrives as an
// ordinary sale row, so every existing stock rule (deriveOnHand, the Stock
// After walk, the merge) treats it exactly like a sale typed in by hand.
//
// planWebsitePublish is the decision half of the one transaction that marks
// orders done and publishes the stock feed: src/data/firebase/website.js reads the server's
// copy of the books and the orders, hands them to it, and writes what it
// returns. Keeping that here is what makes the transaction testable.

export {
  WEB_ORDER_VERSION, WEBSITE_IMPORT_BATCH, WEAK_MATCH_DAYS, WEBSITE_SHIPPED_STATES, splitCents, STRIPE_CHARGE_PI_KEY,
  rememberChargeIntents, isShippoTestKey, webRowUid, websiteOrderNumber, isWebsiteRow, hasAppTracking,
  isWebsiteFulfilled, webBookIdsWithRows, websiteBookMoney,
} from './website-link-order.js';
export {
  desiredWebsiteRows, rowIsNewer, rowPatch, rowKey, matchExistingRows, webOrderEffect, plannedEffect, sameEffect,
} from './website-link-rows.js';
export { planWebsiteOrder, summarizePlans, markRefusal } from './website-link-plan.js';
export {
  websiteStockFeed, carrierLabel, linkedPostageFor, shipmentHash, appShipmentFor, describeWebShipment,
  planWebsitePublish, WEBSITE_QUIET_MS, websiteQuietSince, promisedPreorders,
} from './website-link-back.js';

