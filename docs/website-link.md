# Website ↔ inventory app link

The shop (this repo, Firebase project `lyricalmyrical-web-v2`) and the inventory app
(`lyricalmyricalbooks/lyrical-inventory`, Firebase project `lyricalmyrical-37c46`) exchange
three things:

1. **Website sales → inventory app.** Each paid website order (and every later refund or
   dispatch) is written to an inbox, `websiteOrders/{orderId}`, in the **inventory** project.
   The inventory app turns it into ledger rows through its own save path.
2. **Inventory count → website.** After each saved change, the inventory app publishes
   `websiteStockFeed/{inventoryBookId}`. Once the owner has applied a first preview and switched on
   automatic updates, the website sets linked editions' stock from that feed every 15 minutes.
   Big changes, books not counted on the website and books with no print run wait for the
   owner's preview. Stock is never set while any recent website sale is still unrecorded.
3. **Postage bought in the inventory app → website.** The app writes the label onto
   `websiteOrders/{orderId}.app`. The website attaches it to the order and, once the parcel is
   marked shipped, dispatches the order with the same safety checks as Orders › Dispatch.

**Who can do what:**

- **The inventory app is the master count** for every linked book. The website changes stock
  only through its own orders (payment, refund, restock), exactly as before.
- **Nothing here is a payment path.** It never marks an order paid, refunds it, or touches
  Stripe or PayPal.

## Transport

Website Cloud Functions open a second Admin SDK app:
`initializeApp({ projectId: "lyricalmyrical-37c46" }, "inventory")` (`functions/inventoryLinkStore.js`).

- **Credentials.** It uses the Functions' default service account
  (`<project-number>-compute@developer.gserviceaccount.com`). The owner grants that account
  **Cloud Datastore User** on `lyricalmyrical-37c46` once.
- **Rules.** The Admin SDK bypasses the inventory project's rules. Ownership of each field is
  therefore by convention, listed below.
- **Inventory app access.** The inventory app (browser, signed in as the publisher) reads and
  writes these documents under its own `firestore.rules`.

## Documents in the inventory project

### `websiteOrders/{orderId}`

| Field | Owner | Meaning |
| --- | --- | --- |
| `web` | website | The order as the website sees it now. Replaced as a whole on every push. |
| `pending` | both | `true` when the app has something to look at (website sets it on a new `web.hash` or a new `shipmentReply`); the app sets `false` when done. |
| `pendingSince` | website | When the order started waiting for the app (kept while `pending` stays true). The app never writes it. |
| `shipmentReply` | website | The website's answer to the last `app.shipment`. |
| `imported` | app | What the app last applied: `{ hash, at, device, effect: { [invBookId]: copies }, decisions }`. |
| `app` | app | `{ shipment, shipmentWaiting }` (the website only ever sets `app.shipmentWaiting = false`, in the same transaction as its `shipmentReply`). |

**`web`** (version 1):

```js
{
  v: 1,
  orderId: "ABCD-123456-WXYZ",
  number: "#ABCD-123456-WXYZ",       // manual-payment orders (24 hex): "#WEB-<24HEX>" (the app needs a hyphen)
  sourceUpdatedAt: "2026-10-11T15:04:05.000Z", // the order's last update the push was built from
  hash: "<sha256 hex>",               // of `web` without hash/sourceUpdatedAt; changes whenever anything below changes
  test: false,                        // true = Stripe test-mode rehearsal order: the app shows it, never records it
  paidAt: "2026-10-11T15:00:00.000Z",
  paidDay: "2026-10-11",              // Toronto calendar day
  paymentMethod: "Stripe",            // "Stripe" | "PayPal" | "Free" | manual method name
  paymentStatus: "paid",              // "paid" | "refund_pending" | "refunded" | "invoiced" | "cancelled" (the last two: a bookshop's order on invoice, below)
  refundState: "none",                // "none" | "partial" | "full"
  refund: null,                       // { amountMinor, currency } when refunded (partly or fully)
  stripePaymentIntentId: "pi_…" | null,
  paypalCaptureId: "…" | null,
  totals: { subtotal, discount, discountCode, shipping, tax, total, giftCard }, // CAD dollars
  charged: { currency: "CAD" | "USD" | "EUR", amountMinor },                     // what the customer paid
  customer: { name, email, phone, address: { street, unit, city, state, zip, country } },
  fulfillment: {
    method: "shipping" | "pickup" | "local_delivery",
    status: "paid" | "processing" | "shipped" | "out_for_delivery" | "delivered" | "collected" | …,
    trackingNumber, trackingCarrier, trackingUrl, // "" when none
    shippedDay: "YYYY-MM-DD" | null,
    labelSource: "website" | "inventory-app" | null,
  },
  books: {
    [inventoryBookId]: {
      net: 2,          // copies that left the shelf and stayed gone (sold − restocked, never below 0)
      sold: 2,         // copies sold
      restocked: 0,    // copies put back on the shelf by refunds/returns
      unitCAD: 40,     // average CAD price per sold copy, before the order discount
      merchCAD: 80,    // unitCAD × sold
      preorder: false,
      titles: ["The Hound — Paperback"],
    },
  },
  firstBook: "<inventoryBookId>" | null, // the row that carries the order's shipping/tax/discount/totals
  unlinked: [{ title, qty }],            // physical copies of website editions not linked to an inventory book
}
```

- **What counts.** `books` covers physical copies of **linked** editions only. Box sets count
  as the books inside them. Gift cards and e-books are never included.
- **Order pushed, but unlinked.** An order with only unlinked copies is still pushed, so the
  app can say so.
- **Refunds.**
  - **Full refund, books came back:** `net` is 0.
  - **Full refund, books did not come back** (`restocked` < `sold`): `net` stays above 0 and the
    copies remain gone.
  - **A refund the bank rejected** returns the order to `paid` with its old numbers.

**`app.shipment`** (written by the app):

```js
{
  carrier: "Canada Post", service: "Expedited Parcel",
  trackingNumber: "1234567890123456", trackingUrl: "https://…",
  labelCostCAD: 18.42 | null,
  labelSource: "canadapost" | "chitchats" | "shippo" | "hand",
  boughtAt: "ISO" | null,
  shippedAt: "YYYY-MM-DD" | ISO | null,   // null = label bought, parcel not marked shipped yet
  hash: "<deterministic string of trackingNumber|carrier|shippedAt>",
}
```

The app sets `app.shipmentWaiting = true` whenever it writes a new `hash`.

**`shipmentReply`** (written by the website, echoes the shipment `hash` it answered):

```js
{ hash, result: "attached" | "dispatched" | "refused" | "checked", reason: "plain sentence", at: "ISO" }
```

| `result` | What the website did |
| --- | --- |
| `attached` | Tracking put on the order while the parcel is still in the shop. |
| `dispatched` | Order marked shipped; the customer gets the usual shipped email. |
| `refused` | Nothing changed. `reason` says why (open return, dispute, hold, pre-order not released, already shipped with another label…). |
| `checked` | A rehearsal test order: `reason` says whether it would have dispatched. Test orders are never changed. |

### `websiteStockFeed/{inventoryBookId}` (written by the app)

```js
{
  bookId, title,
  onHand: 12,      // ON HAND as the app shows it, author-held copies included (deriveStockBreakdown().totalOnHand), >= 0
  webCopies: 30,   // copies on non-voided website rows (webOrderId set) in this book
  base: 42,        // unfloored deriveOnHand + webCopies (may be negative)
  derived: true,   // false when the book has no print run (maxPrint), so the count is not trustworthy
  at: "ISO", build: "<app build>",
}
```

**How the website sets stock for an edition linked to inventory book B:**

```
target = max(0, min(feed.base − webTotal(B), feed.onHand))
```

- **ON HAND in the inventory app is what the website sells from**, copies held by the author included.
- **A book with no count stays as it is** (hold `no-feed`). The app publishes counts only for books in its new
  (Firestore) storage. A book added after the app's one-time move was left in the old storage; the app now moves
  such a book over by itself when it opens online (`adoptBook`, `src/lib/storage-mode.js` in the inventory app),
  unless both storages hold a copy.
- **The owner's confirmed Apply switches counting on** for a matched book that isn't counted yet, even when its
  number is already right.
- `webTotal(B)` is the sum of `net[B]` over the website's own `inventoryPushes`.
- **Editions that are the same copies share one pile.** Two editions of one website book (The Hound's Signed and
  Unsigned hardcovers) may be linked to the same inventory book; two different website books may not. Both editions
  get the same target, a sale or refund of either moves both (`functions/stockPools.js`, read from `links` inside
  `readBooks`), and checkout holds count both editions' lines against the one pile.
- Importing an order lowers `onHand` and raises `webCopies` by the same amount, so `base` does
  not move. The target is right whether or not the app has imported the order yet.

### `websiteLink/website` and `websiteLink/app`

- `website`: `{ at, serviceAccount, version, pastFrom, pastFromAt }`. A heartbeat the website writes on every sweep.
  `pastFrom`/`pastFromAt` are written when the owner moves the start day earlier, before the start day changes
  (informational; the app no longer waits on them).
- `app`: `{ importConsentAt, lastImportAt, lastFeedAt, build }`. Written by the app. `importConsentAt` is when website
  orders first came in; the app records it by itself on its first import, in a server-read transaction that keeps a
  day already recorded (`markLinkSwitchedOn`), so a device with a stale cache never moves it later.

**Orders come in by themselves.** The app adds every website order it can match for certain without asking: new ones
as sales, ones already entered by hand (same order number, Stripe charge or uid) linked, never counted twice. Anything
unclear waits under **Needs you** (Website orders tab) and on the app's To-do list. Nothing is guessed.

**Books move to the new storage safely.** A book still in the old (Realtime Database) storage is copied into Firestore,
the copy is read back and compared record by record with the old one (`compareCopies`, `src/lib/storage-mode.js`), and
only an identical copy switches the book over (`adoptBook`); otherwise the copy is removed and the book stays put.
The switch is written to the server before this device uses it; then the old copy is read again, and any sale another
device saved there meanwhile is added through the normal (add-only) save. The old copy is never deleted. The Website
orders card's **Storage check** compares every book's old copy with the new storage as the server holds it (never this
device's cache) and lists any record only the old copy has, with **Copy these over** (add-only) for the owner to decide.
It also looks for settings, backups and authors' entries only the old storage has (`src/lib/old-storage.js`,
`readOldExtras`): settings and backups can be copied over, which never replaces anything; entries are only listed.

**Keeping watch both ways.**

- **The link going quiet.** The website's heartbeat (`websiteLink/website.at`) is written every five minutes. When it is more
  than an hour old and the device is online, the app's Website orders card says **Website quiet** and its To-do list adds
  *Your website has stopped checking in* (`websiteQuietSince`, `src/lib/website-link.js`), judged only from a heartbeat the
  server confirmed (never from this device's saved copy). A dropped connection, or a publish error that
  needs the owner (rules, old storage), shows on the To-do list too; a one-off failure only shows on the card. The website side already alerts when its own sweep stalls, the connection fails,
  sales can't be sent, or orders wait over a day for the app.
- **New books to match.** Once a book is matched, the website sweep checks once an hour for unmatched, unarchived printed
  editions it can pair by ISBN or exact title (`newMatchList`, the same rule as the panel's `suggestLinks`;
  `inventoryLinkSuggest.parity.test.ts`). It stores them as `newMatches { at, count, items }`. An admin alert
  (`inventory-link-new-books`) and step 2's **New books to match** box offer one-click **Match these** (op `acceptMatches`:
  adds the stored suggestions to the links as saved now and refuses to change any existing match) or **Not these**
  (`ignoredMatches { editionKey: inventoryBookId }`, op `ignoreMatches`). Only open suggestions are offered (`openMatches`:
  edition unmatched, inventory book unused, pair not left out; none once every match is removed).
- **Pre-orders promised.** Rows with `preorder: true` that are not voided, refunded, given away or shipped count as copies
  promised (`promisedPreorders`). The app shows them on the book's strip and under **Pre-orders promised** on the Website
  orders card. They are already taken off on hand.

## Documents in the website project

- `systemStatus/inventoryLink` (admin-read, server-write) holds:
  - `links { [websiteBookId]: { "_" | variantId: inventoryBookId } }`
  - options: `startDay` (can move earlier, never later; a move restarts the past-order backfill), `autoSync`, `rehearsalUntil`
  - the run lease, backfill cursor, connection check and last sync result
- `inventoryPushes/{orderId}` (server-only) holds:
  - `net { [inventoryBookId]: copies }`
  - `lineLinks` (the link used for each order line, frozen once set)
  - `hash`, `sourceUpdatedAt`, `delivered`, `error`, `unlinkedCount`, `paidAt`

## Rows the inventory app writes (for reference)

**One `hist` row per order and inventory book:**

- **Identity:** `uid` = `sheetsId` = `web-<orderId>-<inventoryBookId>`, `webOrderId`, `chan: "Website"`, `num`, `fulfilledOnWebsite: true`.
- **Money:** `price: unitCAD`, converted for books priced in another currency. Order money (shipping, tax, discount, totals) goes on `firstBook`'s row only.
- **Refunded, all copies back on the shelf:** the row is voided.
- **Refunded, copies gone:** the row becomes `gratuity: true, price: 0`.

## Switching between the apps

Both apps carry the same **Website · Inventory** switch, for the publisher only (the website admin is the owner's alone;
the inventory app shows it only in a publisher session, never in author view). It lives in the website's
`src/app/admin/appSwitch.ts` and the app's `src/lib/app-switch.js`; change both together.

- **Addresses.** Website admin: `https://lyricalmyrical-web-v2.web.app/admin`, an order is `#orders/<orderId>`. Inventory
  app: `https://lyricalmyricalbooks.github.io/lyrical-inventory/`, a website order is `#website-order=<orderId>` (URL-encoded).
  When the inventory app was opened from the website, it sends its deep links to the website origin it came from.
- **Tabs.** The website admin's tab is named `lm-website-admin`, the inventory app's `lm-inventory-app`. A click on the
  other app goes, in order, to the tab this page opened before, else `window.open("", <other name>)` (which also finds the
  tab that opened this one), else a new tab. Never `window.opener.focus()`: browsers ignore a page raising its opener. The
  opener is kept on purpose (same browser group for the name lookup).
- **No reloads.** A deep link changes only the `#fragment`; both apps follow `hashchange` and tidy the hash away once
  handled. The inventory app drops a leftover `?mode=admin` from its address so its address stays what deep links expect.
- **Installed apps** (home screen, the Android app, "Install app"): the plain link opens instead, so the phone hands it to
  the other installed app or a browser tab.
- **Counts.** The website's Inventory half shows `pendingImport.count` (website orders waiting for the app; no badge when
  the link isn't connected). The app's Website half shows website orders paid and not yet sent.
- **Order links.** The website offers "See it in the inventory app" only for orders the link sent (the server's
  `countsForInventory`: real, accepted payment, paid on or after `startDay`). The app offers "Open on the website" on
  website sales.

## One to-do list and new books (25 October 2026)

Each app's to-do list also shows what waits in the other, and a book added in one app is offered to the other.
Everything below is publisher-only, plain words, and never moves stock or money by itself.

### `websiteLink/website.todo` (written by the website on every sweep, replaced whole)

```js
{ at: "ISO", items: [ { id: "stock-held" | "new-matches" | "app-books", count: 2,
  title: "Stock for 2 books waits for your OK on the website", href: "https://<website>/admin#inventory/link" } ] }  // ≤ 10 items
```

The app lists these on its To-do list as they are (text only), each with a button that opens `href` through the app switch.
It shows only items whose `href` is on a website origin. "Website orders not sent yet" is counted by the app itself
(see *Switching between the apps*), not sent here.

### `websiteLink/catalog` (written by the website, at most hourly, replaced whole)

```js
{ v: 1, at: "ISO", books: [ {            // ≤ 200: printed website editions not linked, not archived,
  key: "<bookId>|<variantId or ''>",     // with no match suggestion, not dismissed in the app
  bookId, variantId: null | "…", title, edition: "" | "Signed", author: "", isbn: "",
  price: 40 | null,                       // CAD, the regular price (no sale), null when none
  cover: "https://…" | "",                // a small copy of the first photo
  status: "published" | "draft" | "scheduled",
} ] }
```

The app lists them as **On the website, not in this app yet** with **Add to the app** (opens its Add new book form filled
with title, author, ISBN, price in CA$; the owner adds the print run and saves) and **Not a book for the app** (dismiss).

### `websiteLink/app` additions (written by the app)

```js
todo: { at: "ISO", items: [ { id: "needs-you" | "storage" | "…", count, title: "2 website orders need your decision", hash: "#website-orders" } ] }, // ≤ 10
linkRequests: { "<key>": { inventoryBookId, at: "ISO" } },   // "Add to the app" saved: link this website edition to that book
dismissedShopBooks: { "<key>": "ISO" },                       // "Not a book for the app"
```

- **The website shows `todo` items** as admin alerts with **Open the inventory app** (the app switch, `INVENTORY_APP_URL + hash`).
  It keeps only items whose `hash` is `#` followed by letters, digits, `-`, `_`, `=` (≤ 100), titles ≤ 200 characters, ≤ 10.
  The app handles `#todo` and `#website-orders`.
- **Link requests are applied by the website's sweep** with the same guards as **Match these**: the edition exists, is
  printed and unmatched, the inventory book is in the app's catalog and not matched to anything, and no existing match
  changes. The answer is `websiteLink/website.linkReplies["<key>"] = { inventoryBookId, result: "linked" | "refused",
  reason: "plain sentence", at }` (kept 30 days). A request already answered for the same inventory book is not tried again.
- If the app can't write these keys (its rules not deployed yet), the new book still turns up on the website under
  **New books to match** by its ISBN or exact title.

### Inventory app books not in the shop (website only)

The website's hourly check also lists the app's books that no website edition is matched to, that aren't a match
suggestion and that the owner hasn't marked **Not for the shop** (`systemStatus/inventoryLink.appOnlyBooks
{ at, items: [{ id, title, author, isbn, price, currency }] }`, ≤ 100; `ignoredAppBooks { id: ISO }`). Inventory ›
Inventory app link lists them with **Add to the shop**: a new *draft* book filled with title, author, ISBN and price (when
the app's currency is CA$), matched to that app book once saved (op `linkNewBook`). Nothing is published by itself.

## Book details in step, and one search (27 October 2026)

Two more ways the apps help each other. Neither ever changes the other app's data: each app only offers to change its
own books, and only after the owner presses a button.

### Book details that differ

`websiteLink/catalog` (see above) gains the website's **linked** editions, written with the same hourly check:

```js
linked: [ {                               // ≤ 500: every printed website edition matched to an app book
  key: "<bookId>|<variantId or ''>", bookId, variantId: null | "…", inventoryBookId,
  title,                                  // the website book's own title (no edition name)
  edition: "" | "Signed", author: "",     // author = the website's Author / contributors box
  isbn: "",                               // the edition's own ISBN, else the book's
  price: 40 | null,                       // CAD regular price: the edition's own (an edition without one has none),
                                          // the book's for a book without editions; null when none
  sharedWith: 1,                          // how many website editions are matched to this same app book
  status: "published" | "draft" | "scheduled" | "archived", // is the page out (1 January 2027); for the app's new book checklist
  cover: "https://…" | "",                // a small copy of the first photo; the app shows the book by it everywhere (1 January 2027)
} ]
```

Both apps work out the differences with the same rule (`detailDifferences(linked, appBooks)`; the website's copy is in
`functions/inventoryLink.js`, and `docs/link-details-fixture.json` is the same file in both repos, tested by both):

- Group the linked editions by `inventoryBookId`. Skip a group whose editions belong to more than one website book.
- **Title** and **Author** are compared for every group (website book's title / author vs the app book's).
- **ISBN** and **Price** only when `sharedWith` is 1 (one website edition for that app book), and price only when the
  app book's currency is Canadian dollars: empty, or `CAD`, `CA$`, `C$` or `$` (any case).
- Values are compared after tidying: text trimmed with runs of spaces made one; ISBN with spaces and hyphens removed,
  upper case, and a lone `—` treated as empty; price as two decimals (`"40.00"`), empty when not above 0.
- Equal values, or both empty, are not a difference.
- Each difference is `{ id: "<inventoryBookId>|<field>", inventoryBookId, bookId, variantId, field: "title" | "author" |
  "isbn" | "price", title, shop, app }`. `variantId` is the edition's (null for a group of several), `title` is the website
  title for display, and `shop`/`app` are the tidied values. Sorted by title, then title, author, isbn, price. At most 100.
- A difference's **signature** is `JSON.stringify([shop, app])`. A "Leave as is" choice is remembered with it, so the
  difference comes back only when either value changes. Kept differences are left out *before* the list is cut to 100
  (`detailDifferences(linked, appBooks, kept)`), so they never hide later ones.
- An app only offers to copy a value that isn't empty: the website offers **Use the app's** when `app` isn't empty, the
  app offers **Use the website's** when `shop` isn't empty. Nothing ever blanks a field.

Where they show:
- **Website:** Inventory › Inventory app link › **Details that differ from the app** (and an admin alert). **Use the
  app's** writes that one field of the website book (title → title, author → Author / contributors, ISBN → the edition's
  ISBN when it has its own, else the book's, price → the edition's price, or the regular price of a book without
  editions) after the server re-reads both sides and finds the same signature (op `applyDetail`); a book-level price is
  refused while the book is on sale (shoppers pay the sale price), with a pointer to the book editor; **Leave as is** (op `keepDetail`) stores
  `systemStatus/inventoryLink.keptDetails { id: signature }`. Opening the page re-checks against the app (op `checkDetails`).
- **App:** its own list, **Details that differ from the website**, worked out from `catalog.linked` and the app's own books,
  with **Use the website's** (changes the app book through its normal save) and **Leave as is** (kept in the app's own
  storage, by id and signature).
- Neither app puts this list in the to-do list it sends to the other one: each shows its own.

### One search box

Each app's search also finds the other app's things and opens them in the other app (through the app switch):

| Typed in | Also finds | Opens |
|---|---|---|
| Website admin search | the app's books (title, author, ISBN) from `systemStatus/inventoryLink.appBookIndex { at, items: [{ id, title, author, isbn }] }` (≤ 1000, hourly) | `INVENTORY_APP_URL#book=<inventoryBookId>` |
| Website admin search | always a last row **Search the inventory app for “…”** (when the link is connected) | `INVENTORY_APP_URL#search=<text>` |
| Inventory app search | website books (`catalog.books` and `catalog.linked`, title/author/ISBN) | `<website admin>#catalog/book/<bookId>` |
| Inventory app search | website orders it holds (`websiteOrders`, by order number) | `<website admin>#orders/<orderId>` |
| Inventory app search | always a last row **Search the website for “…”** | `<website admin>#search=<text>` |

New deep links (text is URI-encoded, at most 100 characters; anything else in a hash is ignored):
- App: `#book=<inventoryBookId>` opens that book, `#search=<text>` opens the app's search with the text filled in.
- Website: `#catalog/book/<bookId>` opens that book in the book editor, `#search=<text>` opens the admin search with the
  text filled in. After opening, each app puts its own address back, so a reload doesn't open it again.

## Claude for the stockroom (26 November 2026)

The stockroom can ask Claude without holding the key. It POSTs JSON to the website's `stockroomClaude` function
(`https://us-central1-lyricalmyrical-web-v2.cloudfunctions.net/stockroomClaude`) with `Authorization: Bearer <stockroom
ID token>`. The website checks that token against the inventory project (owner's verified email only), its own origin
list (`STOCKROOM_ORIGINS`, kept apart from the shop's) and a rate limit. The key, the owner's Quick / Best writing choice,
the monthly limit and the meter are the website's (Settings › General › AI writing assistant › Claude; `adminSecrets/ai` and
`adminSecrets/claudeUsage`; for the inventory app alone since 22 December 2026: the website's own AI is DeepSeek).

Request `op`:
- `"status"`: `{ meter }` only, nothing sent to Anthropic.
- `"check"`: Try again. Clears the pause, then one tiny request. `{ ok, meter }`.
- `"message"` (default): one Claude turn. Body: `system`, `messages` (Claude's shape: `text`, base64 `image` /
  PDF `document`, `tool_use`, `tool_result` parts), optional `tools` (`name`, `description`, `input_schema`; Claude's
  own server tools are refused), `tool_choice`, `max_tokens` (at most 8192) and `format` (a JSON schema for the answer).
  Answer: `{ message: { content, stop_reason, model }, meter }`.

`meter` = `{ configured, choice, capDollars, spentMicros, requests, rest }`; `rest` is `""`, `"credits"`, `"limit"` or
`"cap"`. A paused or capped Claude answers 402 with `{ error, rest, meter }` and nothing is sent to Anthropic; no key
saved answers 412 with `needsKey: true`. `error` is always plain words the stockroom can show as it is.

## Cloud costs (5 December 2026)

**Settings › Cloud costs** (opened from its All settings row) shows what Google charges for each of the owner's
projects. The website reads Google's billing export every morning (its `cloudCostsSync` job, 06:10 Toronto) and writes
one document here, `websiteLink/cloudCosts`; the app only reads it (`cloud.readCloudCosts`, publisher only).

- Shape: `{ version: 1, status: "ok" | "waiting" | "error", checkedAt, updatedAt, error, currency, months: [{ month:
  "YYYY-MM", current, billed, credits, forecast, projects: [{ id, name, note, billed, credits, items: [{ label, amount
  }] }] }] }`, months newest first, amounts in whole cents. `billed` is what Google charges; `credits` is what its free
  allowance covered. A `waiting` or `error` morning is merged, so the last good months stay on screen with a notice.
- Rules: the existing `websiteLink/{docId}` rule already lets only the publisher read it and lets the app write
  nothing but `websiteLink/app`, so no rule change was needed. The status watch ignores this document.
- Screen: `src/features/cloud-costs.js`; what it shows is worked out in `src/lib/cloud-costs.js` (tested in
  `tests/cloud-costs.test.js`). The website side is "Cloud costs" in its `docs/INVENTORY_LINK.md`.

## Requests between the Assistants (22 December 2026)

The website's Assistant and the inventory app's agent can each leave the other a request. A request never changes
anything by itself: it waits for the owner's yes in the app it would change, which checks it again there. The one switch
is the website's (Overview › Assistant); off stops both directions, and orders, stock and money keep flowing.

**Website to inventory.** After the owner's yes on the website, one record in `agentDesks/{owner uid}/records/website-<change id>`
= `{ id, revision, payload }`, `payload` being JSON:

```js
{ id, kind: "work", from: "website", name: "From the website", status: "open", askedAt: "ISO", updated: 0, summary,
  step: { area: "catalog" | "stock" | "fair" | "book" | "close" | "other", bookId: "" | "<inventory book id>", reason: "plain words",
          draft: "" | "a note for the owner to send", pack: [{ id: "<inventory book id>", copies: 12 }] },   // pack: fairs only, may be left out
  edits: [ { target: "book", id, bookId, field: "listPrice" | "title" | "isbn", value: "48", was: "45" } ] }   // price, name, ISBN only
```

- `area: "stock"` with a `draft` is a reprint to get going (the draft is the note to the printer); `area: "close"` opens the
  month end. The app never sends a draft; the owner copies it.
- The app shows it in Approvals, **From the website**. One with `edits` becomes the app's own proposal, built from the
  book as it is then (any other field or target is ignored); the card is then `reviewed` with `batchId`.
- The website reads the answer back from the card's `status` (`open`, `postponed`, `rejected`, `reviewed`), then from
  `batch-<batchId>` and `execution-<batchId>` (`Saved locally` = done). It never writes a card again, except to take an
  unanswered one back: `status: "withdrawn"`, revision + 1.
- The owner's uid is noted (`adminSecrets/assistant.inventoryUid`) when the app calls `stockroomClaude`, which it does
  each time its agent opens. No agent desk there yet: the website says so and sends nothing.

**Inventory to website.** On `stockroomClaude` with `op: "website"` (same sign-in, origins and rate limit; no Claude call):

- `{ op }`: `{ on, off, inventoryOff }`. `off` = the owner switched the website's AI off; `on: false` without it = never set up, or resting.
- `{ op, switch: { site?, inventory? } }`: the same answer. The owner's two switches in the inventory app (booleans, true = on), never
  offered to its AI. `site` is the website's one switch: off stops the Assistant, this link, its practice and the Write with AI buttons.
  `inventory: false` makes the website refuse Claude for that app (409, `aiOff: true`); that app's own server keeps its own flag.
- `{ op, look, input }`: `{ answer }`. `look` = `website_books`, `website_sales` (`from`, `to`), `book_words` (`id`), `discount_codes`, `open_jobs`, and the sums the website works out from both apps' books: `stock_ahead` (`inventoryIds`), `reprint_sums` (`inventoryId`, `copies`, `cost`), `money_coming`, `odd_things`. Counts and money only, no customer.
- `{ op, change, input }`: `{ ready, waitingFor, lines }`. `change` = `change_books`, `start_sale`, `end_sale`, `make_code`,
  `draft_book`. It waits on the website under **Needs your yes**, marked as asked from the inventory app; at most 20 wait at once.
- `{ op, ask: "words", mayPrepare }`: `{ answer: { said, ready: [{ change, lines }], waitingFor } }`. Anything else about the website, in
  the owner's words, handed to the website's own Assistant (it asks the AI, on the website's monthly limit, and can take a minute).
  Its changes wait on the website like the others. It is never offered what belongs to the inventory app, so nothing goes in circles.
  `mayPrepare` is true only once that app's own practice has passed; without it the question is only looked up.
- `{ op, job: { job, … } }`: `{ plan, changes, there }`, a bigger job (`functions/assistantJobs.js`). `job.job` = `restock`, `orders`,
  `fair` (`fair`, `from`, `to`, `code`, `codePercent`), `new_book` (`title`, `author`, `price`, `stock`, `description`, `searchTitle`,
  `searchDescription`), `fair_back` (`fair`), `check`, `ahead`, `shops`, `month` (`month: "YYYY-MM"`) or `match` (`side: "inventory" | "website"`); any may carry `only: [ids]` and
  `copies: [{ id, copies }]`.
  - `plan` = `{ job, key, title, basis, input, rows: [{ id, title, sub, copies?, part? }], edit, choice?, texts: [{ title, text }], links: [{ label,
    tab } | { label, app }], changeIds, replaced, notes }`. Send `input` back with new `copies` or `side` to plan it again: the parts nobody
    has answered (`replaced`) are let go. `edit` names what the rows' numbers are, "" when there are none.
  - `changes` wait on the website under **Needs your yes**. `there` = the parts that are the inventory app's own to prepare, `{ summary, area,
    bookId, reason, pack?, draft?, edits? }`, meant as in `step` and `edits` above. Nothing is written on its desk for them.
- `{ op, parts: [ids] }`: `{ changes: [{ id, summary, status, … }] }`, what became of up to 40 of a plan's `changes`. Ids it doesn't know are left out.
- The owner's own pages, shared by both apps (never offered to the inventory app's AI):
  - `{ op, note: 2 }` is the note for an app that can show open jobs and things that look wrong (`note: true` leaves both out). It adds
    `goals: [{ id, kind, title, status, from, to, steps: [{ id, title, by, done }] }]`; an item's `action` can also be
    `goal: { id, step }` (tick it), and an item with `hush` can be sent to `hush` below. On Mondays the first item is `week` (`tab: "assistant/week"`).
  - `{ op, goal: { id, step, done } }` or `{ op, goal: { id, stop } }`: `{ goals }`, that job first, then the ones still open.
  - `{ op, hush: { key, title, quiet } }`: `{ hushed: [{ key, title, at }] }`.
  - `{ op, note: true }`: `{ note: { at, items: [{ id, title, sub, action }], used, missing }, rules: [{ id, at, text }] }`. `action` =
    `{ label, short }` with `tab` (a website admin page), `ask` (words for the chat, with `job` when a bigger job answers it) or `app: true` (the inventory app).
  - `{ op, addRule: "words" }` and `{ op, dropRule: "<id>" }`: `{ rules }`. One list for both apps, 20 at most.
  - `{ op, keep: { key, kind: "question" | "request" | "practice", at, words, say, looked, ai, costMicros, wrong: { at, wanted } | null, did: [{ summary, status, answeredAt, rows }] } }`:
    `{ id }`. Sending the same `key` again updates that entry. `status` = `waiting`, `done`, `undone` or `no`. Contact details are taken out on arrival.
  - `{ op, record: { words, kind, before } }`: `{ entries, more, changes }`, newest first, from both apps.
- Switched off: 409 with `off: true`. Refused: 409 with plain words in `error`. The website never passes a request back round.

## Bookshops' orders (23 December 2026)

An approved bookshop orders on the website's Bookshops page at its own price. `web` then also carries (and no other order does):

```js
trade: {
  shop, contact, po,                  // po: the shop's own order number, or ""
  percent: 40,                        // its discount off the full price
  invoice: { days: 30, dueDay: "2027-01-22" } | null,   // null when it paid by card
  lines: [{ title, isbn, qty, listCAD, unitCAD, book }] // book: the inventory book, or null when not linked
}
```

- **Paid by card:** an ordinary paid order. Nothing else happens.
- **On invoice:** `paymentStatus: "invoiced"`; `paidAt`/`paidDay` are the day it was placed, because the copies leave then and it
  counts as a sale from that day. It turns `"paid"` once the owner marks it paid on the website, or `"cancelled"` (every copy
  back, `net` 0) if it is called off first.
- **The app** drafts one invoice for it (`src/lib/website-invoice.js`), id `inv-web-<orderId>`, `webOrderId`, number
  `INV-TRADE-<year>-<nnn>`, total equal to `totals.total` to the cent. It is saved in the same write as the first book's sale and
  only when that sale is new, so a draft the owner deletes never comes back. The owner checks and sends it; the app never sends it by itself.
- **The website decides about the money.** `"paid"` settles the invoice, `"cancelled"` withdraws it and switches off its card link.
  An invoice paid only in the app (its card link, or Mark paid there) never pays the website's order: the app's To-do list
  asks the owner to mark it paid on the website.
- An order with no linked book has no sale to hang an invoice on, so none is drafted; the owner writes it by hand.
- An app older than this puts an `"invoiced"` order under Needs you, so the app goes live before the website.
