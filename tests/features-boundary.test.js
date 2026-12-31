import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const mainJs = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');
const featureDir = path.join(root, 'src/features');
// Recorded seam size per feature module — see the assertion below.
// Lowered across the board when the modal primitives moved to src/lib/modal.js:
// openM/closeM/confirmDialog are now imported from that leaf module instead of
// from main.js, so they no longer count against any feature's seam.
// Lowered again when the shared book data moved to src/core/store.js: BOOKS,
// BOOK_LIST, states, activeBook and the getState/getBook/defaultState/
// withActiveBook helpers come from there now, which imports nothing.
const MAIN_IMPORT_BUDGET = {
  'shipping-door.js': 1,
  'taxcentre-door.js': 1,
  'receipts-door.js': 1,
  'tax-records.js': 6,
  'shipping-orders.js': 7,
  'bento.js': 0,
  'page-head.js': 0,
  // 17 -> 8 when the Customers tab moved out to customers.js: the six
  // mailing-list / campaign names Open Call used now come from that sibling,
  // and the template-editor helpers (parseMarkdownToHtml and friends) moved in
  // here, where their only other caller lives.
  'opencall.js': 7,
  // Set at extraction. The buyer list reads the order history (orders, states,
  // BOOKS, BOOK_LIST), the Stripe reconciliation fetch and key, the applied-ids
  // cache, the audience summary card and the POS currency symbol; the rest is
  // the usual $ / showToast / today / sheetsUrl.
  // 13 -> 14 when Open Call started loading on demand: the repaint after a
  // mailing-list change goes through main.js's openCallScreen loader instead of
  // a static import of opencall.js, which would have pulled the whole screen
  // back into the first download.
  // 10 -> 8 when the Website orders screen moved out to website-orders.js:
  // the scanned order list and the applied-ids cache come from that sibling.
  // 8 -> 6 when Stripe payments moved out to stripe-payments.js.
  'customers.js': 6,
  // 23 -> 24 for commitRecoveredWebsiteOrder: the reconciliation worklist can
  // now rebuild a website order the Gmail scan missed, and writing one to the
  // ledger touches the applied-ids cache, the scan memory and the Sheets sync —
  // three main.js internals. One name across the seam is cheaper than three.
  // 24 -> 25 for switchTab, when labels bought outside the app started
  // announcing themselves. The notification can appear on any screen and its
  // Review button has to reach the worklist, which lives two navigations deep
  // in the Tax Centre; the second of those (switchTaxCenterSubTab) comes from
  // taxcentre.js and costs nothing here. Without switchTab the panel would be
  // revealed behind whatever the publisher is actually looking at — a button
  // that appears to do nothing. No cheaper route exists: app-shell navigation
  // is main.js's, and nothing already across this seam can perform it.
  // 19 -> 16 when the Website orders screen moved out to website-orders.js:
  // commitRecoveredWebsiteOrder, the scanned order list and renderOrders come
  // from that sibling.
  'shipping.js': 8,
  // 16 -> 19 when the storefront became the ledger's reconciliation source.
  // Comparing Big Cartel's orders against the ledger and adding a missing one
  // needs three main.js internals and no more: commitRecoveredWebsiteOrder (the
  // single write path a website order takes, already shared with shipping.js),
  // the scan memory (so a later Gmail scan cannot re-apply an order added here),
  // and scheduleRender. The alternative was nine names — BOOK_LIST, activeBook,
  // saveState and three separate renderers among them — every one of which had a
  // cheaper equivalent already across the seam.
  // 19 -> 20 for isAuthor, when new orders started being recorded without a
  // button press: an unattended ledger write has to check the role itself,
  // because no person is there to have been refused the button.
  // 16 -> 12 when the Website orders screen moved out to website-orders.js:
  // applyOne, commitRecoveredWebsiteOrder and the scan memory come from that
  // sibling.
  // 12 -> 6 when the Payments page moved out: the list and its memory come from
  // payments-list.js and stripe-payments.js.
  'bigcartel.js': 6,
  // +1 for ensurePdfJs: the printable trip report rasterises PDF receipts, and
  // that primitive stays in main.js. The receipt-file primitives it used to
  // take from main.js now come from receipts.js instead. Dropped again when the
  // Log Business Expense dropzone handlers moved in from main.js: they belong to
  // this tab's own form, and bringing them here cost one name ($) while the
  // expense ledger they used to reach through main.js left with the receipts.
  // 19 -> 16 when the rest of the Tax Centre moved out to tax-entries.js:
  // the category list, the open trip and the payout editor now come from that
  // sibling.
  'taxcentre.js': 11,
  // Went 15 -> 24 when receipt capture joined: the AI-scanner names stopped
  // crossing the seam as predicted, but capture brought fourteen dependencies
  // of its own, because it talks to the expense ledger, the FX rates and the
  // Sheets bridge in ways the filing half never did. Holding at 24 now that the
  // ledger itself has moved in — renderExpenses stopped crossing, but the form
  // it came with needs the book/state helpers in its place.
  // 24 -> 20 when the expense editor moved out to tax-entries.js: the two
  // category lists and the expense being edited now come from that sibling.
  // 20 -> 19 when the dashboard moved out: updateDash comes from dashboard.js.
  'receipts.js': 14,
  // Composed by receipts.js with injected adapters; no main.js cycle at all.
  'receipt-finder.js': 0,
  // Opened on demand from the receipts window, with injected adapters.
  'bank-check.js': 0,
  // Set at creation. The one way money pages open each other's records: each
  // page hands main.js an opener, and links are data-only buttons. A leaf over
  // src/lib, with nothing from main.js.
  'money-links.js': 0,
  // The review inbox is a window over receipts.js and shipping.js, which hold its
  // data. From main.js it needs only the DOM lookup, the role check, the toast,
  // and the call that repaints the landing page after something is filed.
  'review-inbox.js': 4,
  // Set at creation. The website link writes website orders into the ledger
  // through the same five calls a hand-entered sale and a void use
  // (writeOrderToLedger, voidHistEntry, unvoidHistEntry, recomputeAfters,
  // syncHistRowToSheets), saves through saveState, reads the books, states, the
  // Tax Centre postage and dated FX rates (with the fetch that fills them), and
  // repaints with scheduleRender — plus $ / showToast.
  // 14 -> 11 when the sale write path moved out: writeOrderToLedger and the
  // void / un-void come from sales-ledger.js. 11 -> 12: isTestBook, so the
  // storage check keeps the test book's old copy off the To-do list.
  // 12 -> 13: openAddBookFromWebsite. "Add to the app" on a book the website
  // sells opens main.js's own Add new book form, filled in; the form, its
  // validation and its save stay main.js's, so one name crosses the seam
  // instead of the form's dozen fields. (Moving to the Website orders tab
  // lives in app-switch.js, which already reaches the navigation.)
  // 11 -> 12: applyBookDetailFromWebsite. "Use the website's" on Details that
  // differ from the website changes one field of a book through main.js's own
  // catalogue save (latest catalogue first, Sheets rename), not a second copy.
  'website-link.js': 12,
  // Set at extraction: the practice book's fake spreadsheet reads which book is
  // open, whether it is the test book, and the real sheet's two URLs (for the
  // cards it hides and shows), plus the usual $ / showToast.
  'sheets-simulator.js': 5,
  // 9 -> 4 when the register moved out to pos.js: the POS book list and
  // currency helpers now come from that sibling. What is left mints door-price
  // links through the Stripe helper and its key, jumps to the POS tab, and
  // shows toasts.
  // 4 -> 3 when the screen moved out to fair-setup.js: the jump went with it.
  'fair-kit.js': 1,
  // Set at extraction: the coming trips (TAX_CENTER), the role check that hides
  // them from an author, the jump to the POS tab, today and showToast.
  'fair-setup.js': 5,
  // Set at extraction: the valuation reads every book's state (BOOKS,
  // BOOK_LIST, states, defaultState, activeBook, isTestBook), the dated FX
  // cache, and writes write-offs into TAX_CENTER and through saveState; the
  // role check gates the adjustment form. The rest is $ / showToast / today.
  'inventory-valuation.js': 8,
  // 11 -> 9 when the register moved out to pos.js (the cart and renderPOS come
  // from that sibling). The register-only book dialog reads and writes the
  // register-only book list (posExtraBooks), saves through the catalog
  // (syncCatalog, saveCatalogWithDeletions), checks ids against BOOKS, mints a
  // Stripe link, previews the accent and copies the link; plus $ / showToast.
  'pos-books.js': 7,
  // Set at extraction: filing fees reads every book's state (BOOK_LIST,
  // states, defaultState) and writes TAX_CENTER, converts with the FX cache and
  // the live / dated rate fetches, reads the Stripe key, and gates the sweep on
  // the role check; plus showToast / today.
  'stripe-fees.js': 6,
  // Set at extraction, one over the default: the register records each line
  // through the shared sale writer (recordOrder, withActiveBook, activeBook,
  // states, saveState, voidHistEntry), repaints history, dashboard and header,
  // reads the catalog it sells from (BOOKS, posExtraBooks, syncCatalog,
  // saveCatalogWithDeletions, isAuthor), shows the offline queue on the fair
  // pill (syncQueue, _syncQueueHeldInMemory, _syncRetrying, renderFairSyncPill,
  // startupPreviewActive), converts with the FX cache and live rate, mints
  // sale links through the Stripe helper; plus $ / showToast / today / copy.
  // 26 -> 25 when the dashboard moved out: updateDash comes from dashboard.js.
  // 25 -> 23 when the sale write path moved out: recordOrder and
  // voidHistEntry come from sales-ledger.js.
  'pos.js': 18,
  // Set at extraction: entering and correcting ledger lines reaches into
  // every book's state (BOOKS, BOOK_LIST, states, defaultState, saveState,
  // switchBook), the other ledger editors it hands off to (openEditHist,
  // openEditLedger), the author-payout records (find / edit / settle / undo
  // the settlement, the earnings totals the export reads), the sale void
  // (voidHistEntry, withActiveBook), the website-sale lock, the FX cache and
  // the rate-waiting checks, and TAX_CENTER / loadTaxCenter; plus $ /
  // showToast / today / switchTab / the test-book filters.
  // 28 -> 24 when the dashboard moved out: the four author-payout helpers
  // (find / edit / settle / undo the settlement) come from dashboard.js.
  // 24 -> 23 when the sale write path moved out: voidHistEntry comes from
  // sales-ledger.js.
  'tax-entries.js': 18,
  // Set at extraction: invoices read and write every book's state and its
  // ledger (BOOKS, BOOK_LIST, getBook, getState, states, saveState,
  // renderHist), the book's accepted payment methods and link, and the Sheets URL
  // for the emailed copy; plus $ / showToast / today / the role and test-book
  // checks.
  'invoices.js': 10,
  // Set at extraction: the dashboard reads every book's state (BOOKS, getBook,
  // getState, states, saveState) and the author earnings and transfers, the
  // channel labels and colours, the live FX rate for a foreign payout, the
  // settlement link and notify URL, the Sheets URL and sync queue for the
  // payout request, and repaints history, expenses and the context banners;
  // plus $ / showToast / today / the role checks / the count animation.
  'dashboard.js': 19,
  // Set at extraction: a sale reads and writes the book's state (BOOKS,
  // states, getBook, getState, saveState), recomputes the running Stock After,
  // repaints history, re-syncs an un-voided row to the Sheet, forgets the
  // applied-order cache, and reads the open book and role for recordOrder;
  // plus today / sheetsUrl.
  // 8 -> 7 when the Website orders screen moved out: invalidateAppliedIds
  // comes from website-orders.js, which owns the cache.
  // 7 -> 8: recordGratuity moved here from main.js (shared by the gratuity
  // form and Quick log) and books its expense at resolveExpenseRate's rate.
  'sales-ledger.js': 8,
  // Set at extraction: the Gmail scan and its queue read the Sheets URL,
  // write through saveState and recomputeAfters, log to the scan log, and
  // refuse to revert a sale the website owns (WEBSITE_SALE_LOCKED); plus
  // $ / showToast / today.
  // 8 -> 9 for switchTab: "Buy the label" on an order opens Shipping with that order in it.
  'website-orders.js': 9,
  // Written as feature modules from the start; both are handed what they need.
  'needs-you.js': 0,
  'store-next-step.js': 0,
  // Set at creation. The switcher shows only for the publisher in their own
  // view (isPublisherSession, isAuthor) and says so with a toast; a deep link
  // from the website finds the order's sales in the books (BOOKS, BOOK_LIST,
  // states, isTestBook, activeBook) and opens them (showHistoryOrder, or
  // switchBook + switchTab for the Website orders card).
  'app-switch.js': 7,
  // Written as a feature module from the start: it reads one summary through
  // window._fbReadCloudCosts and needs nothing from main.js.
  'cloud-costs.js': 0,
  // Lazy-loaded Settings › Cloud services screen: reads/writes through cloud-api.js
  // and window._fb* helpers with zero imports from main.js.
  'cloud-services.js': 0,
  // Set at creation. The BookNet page reads the books from core/store.js; from
  // main.js it needs the toast, the navigation (the Edit book form opens it),
  // whether the start-up preview is still showing, and the catalogue save that
  // puts a missing ISBN on a book.
  'booknet.js': 4,
  // Set at extraction, when Settings left main.js.
  'letterhead.js': 2,
  'profit-settings.js': 5,
  'book-payments.js': 8,
  'settings-home.js': 9,
  // Set at extraction: a late invoice is chased through the books' own save,
  // and the test book is left out; the rest is $ / sheetsUrl / showToast / today.
  'payment-reminders.js': 6,
  'stripe-links.js': 1,
  // Set at extraction: a payment becomes a sale through the books' own save, at
  // the day's exchange rate; the rest is TAX_CENTER, isAuthor and today.
  'stripe-payments.js': 5,
  // 10 -> 7 when the background Stripe check moved out to stripe-watch.js and
  // stripe-auto-sales.js: left are the repaint, the jumps, the save and the toast.
  'payments-list.js': 7,
  // Set at extraction, when the background Stripe check left main.js.
  'stripe-auto-sales.js': 4,
  'stripe-reversals.js': 3,
  // It settles other people's records: the author transfers and settle-up links it calls are still main.js's.
  'stripe-watch.js': 10,
  // Set at extraction, when the shipping costs page and postage matching left shipping.js, which loads them.
  'shipping-costs.js': 5,
  'shipping-prices.js': 4,
  'shipping-ledger.js': 6,
  'postage-match.js': 5,
  // Set at extraction, when the carriers and their labels left shipping.js the same way.
  'shippo-rates.js': 4,
  'customs.js': 4,
  'tracking-check.js': 3,
  'chitchats.js': 7,
  'shipping-form.js': 4,
  'order-prefill.js': 3,
  'address-check.js': 4,
  'parcel-size.js': 3,
  'ship-queue.js': 6,
  'shipping-followups.js': 5,
  'parcel-watch.js': 4,
  'postage-links.js': 5,
  'postage-import.js': 9,
  'postage-sweeps.js': 5,
  'canadapost-rates.js': 3,
  'canadapost-labels.js': 7,
  'shippo-labels.js': 10,
  'batch-shipping.js': 5,
  'label-refunds.js': 5,
  // Set at extraction, when the bookshops left main.js.
  'bookshops.js': 5,
  'bookshop-sales.js': 8,
  'bookshop-ledger.js': 3,
};

const featureFiles = fs.existsSync(featureDir)
  ? fs.readdirSync(featureDir).filter(f => f.endsWith('.js'))
  : [];

// src/main.js and src/features/*.js import from each other. That cycle is
// legitimate — every export on both sides is a hoisted function declaration
// called long after start-up — but it is only safe while neither side *runs*
// anything at module-evaluation time.
//
// A feature module that called a main.js helper at its top level would read an
// uninitialised binding and throw during page load, and it would do so only in
// dev: the production build flattens the graph into one chunk and hides it. So
// the no-side-effects property is asserted rather than assumed.
// Calls that may run on import, because they touch only the module's own state and a src/lib leaf. The saved Intelligence
// chat has always been read this way; an uneven backtick earlier in the file used to hide it from the scan below.
const RUNS_ON_IMPORT = { 'intel.js': ['loadIntelThread();'] };

describe('feature module boundary', () => {
  it('has at least one feature module to check', () => {
    expect(featureFiles.length).toBeGreaterThan(0);
  });

  featureFiles.forEach(file => {
    describe(`src/features/${file}`, () => {
      const src = fs.readFileSync(path.join(featureDir, file), 'utf8');

      it('runs nothing at module-evaluation time', () => {
        // Names this module pulls from src/lib. Those modules are leaves — they
        // import nothing from main.js or from each other's cycle — so they are
        // fully evaluated before this module's body runs. Deriving a value from
        // one at import time is safe, and several modules legitimately do.
        const libImported = new Set(
          [...src.matchAll(/import\s*\{([^}]*)\}\s*from\s*'\.\.\/lib\/[^']+'/g)]
            .flatMap(m => m[1].split(',').map(s => s.trim().split(/\s+as\s+/).pop()))
            .filter(Boolean),
        );

        // Strip block comments and line comments so prose can't read as code.
        const stripped = src
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/^\s*\/\/.*$/gm, '');

        // Template literals must be skipped too, and a regex can't do it: this
        // codebase builds whole printable documents and email previews as
        // template strings, and their embedded markup and script bodies sit at
        // column 0. `renderQRs();` inside a print window's markup is not a
        // module-evaluation-time call, but it is indistinguishable from one
        // line-by-line. So track backtick parity and ignore any line that
        // *began* inside a template.
        const lines = stripped.split('\n');
        const offending = [];
        let inTemplate = false;

        for (const line of lines) {
          const startedInTemplate = inTemplate;
          const ticks = (line.match(/(?<!\\)`/g) || []).length;
          if (ticks % 2 === 1) inTemplate = !inTemplate;
          if (startedInTemplate) continue;

          if (!/^\S/.test(line)) continue;                // indented: inside a block
          if (/^(\}|\)|\]|`)/.test(line)) continue;

          // A bare call or control statement at column 0 runs on import. So
          // does `window.x = …`, which is how inline handlers used to be
          // registered — hence `window` in the list below.
          const bareCall = /^[A-Za-z_$][\w$.]*\s*\(/.test(line)
            || /^(if|for|while|switch|do|try|document|window)\b/.test(line);

          // So does a declaration whose initialiser CALLS something —
          // `let x = f();`. The previous version skipped every line starting
          // with let/const/var and so missed exactly that shape, which is the
          // dangerous one: an initialiser that reads back into main.js gets an
          // uninitialised binding and throws during page load — in dev only,
          // because the production build flattens the graph and hides it.
          //
          // Browser built-ins and values derived from a src/lib leaf are fine;
          // neither can reach across the cycle. `new X()` and
          // `const f = function …` are not calls at all.
          const initialiser = line.match(
            /^(?:export\s+)?(?:const|let|var)\s+[\w$]+\s*=\s*([A-Za-z_$][\w$]*)[\w$.]*\s*\(/);
          const SAFE_GLOBALS = new Set([
            'localStorage', 'sessionStorage', 'JSON', 'Object', 'Array', 'Date',
            'Math', 'String', 'Number', 'Boolean', 'Symbol', 'navigator',
            'window', 'document', 'parseInt', 'parseFloat', 'structuredClone',
            'function', 'async', 'new',
          ]);
          const callingInitialiser = !!initialiser
            && !SAFE_GLOBALS.has(initialiser[1])
            && !libImported.has(initialiser[1]);

          if (bareCall || callingInitialiser) offending.push(line.trim());
        }

        expect(offending.filter(line => !RUNS_ON_IMPORT[file]?.includes(line))).toEqual([]);
      });

      it('imports from main.js by explicit name, not wholesale', () => {
        // A namespace import would make the coupling invisible and let it grow
        // without anyone noticing.
        expect(src).not.toMatch(/import\s+\*\s+as\s+\w+\s+from\s+'\.\.\/main\.js'/);
      });

      it('keeps its dependency on main.js within its recorded budget', () => {
        const m = src.match(/import\s*\{([^}]*)\}\s*from\s*'\.\.\/main\.js'/);
        if (MAIN_IMPORT_BUDGET[file] !== 0) expect(m).not.toBeNull();
        const names = m ? m[1].split(',').map(s => s.trim()).filter(Boolean) : [];
        // Not a style rule: this number is the actual seam between the feature
        // and the rest of the app. Budgets are per module and set at the count
        // the extraction achieved, so the check catches coupling *growing*
        // rather than asserting one number suits every feature. Shipping's is
        // larger than Open Call's because it genuinely straddles more of the
        // app — the tax centre, orders, the ledger and the Big Cartel bridge.
        // Lower a budget when a module sheds a dependency; think hard before
        // raising one.
        expect(names.length).toBeLessThanOrEqual(MAIN_IMPORT_BUDGET[file] ?? 25);
      });
    });
  });
});

// The floor below asks "is this module a real cluster, or a stray function or
// two that should have stayed in main.js?" — a fair question of the five
// modules that were CARVED OUT of main.js, which each moved a large,
// long-established surface.
//
// intel.js was never in main.js. It was written as a feature module from the
// start, which is what this architecture wants, and its whole surface is one
// panel: render it, ask it something, approve or dismiss what it suggests.
// Holding it to a floor sized for a carve-out would only be satisfiable by
// exporting internals nothing calls, which makes the export block a worse
// description of the module rather than a better one. So it gets its own floor,
// still high enough that the module cannot quietly decay into a stray helper.
const MIN_EXPORTS = {
  'letterhead.js': 10,
  'profit-settings.js': 12,
  'book-payments.js': 19,
  'settings-home.js': 5,
  'payment-reminders.js': 13,
  'stripe-links.js': 3,
  'stripe-payments.js': 16,
  'payments-list.js': 16,
  'stripe-auto-sales.js': 14,
  'stripe-reversals.js': 11,
  // Start it, run it now, the market-day summary, and the invoice its card opens.
  'stripe-watch.js': 4,
  // Pages of the shipping screen; shipping.js, which loads on demand, hands on what their buttons ask for.
  'shipping-prices.js': 18,
  'shipping-ledger.js': 7,
  'postage-match.js': 12,
  // Carriers and labels, the same way.
  'shippo-rates.js': 14,
  'tracking-check.js': 2,
  'chitchats.js': 8,
  'shipping-form.js': 8,
  'order-prefill.js': 8,
  'address-check.js': 10,
  'parcel-size.js': 13,
  'shipping-followups.js': 10,
  'parcel-watch.js': 3,
  'postage-links.js': 16,
  'postage-import.js': 14,
  'postage-sweeps.js': 7,
  'shipping.js': 9,
  'canadapost-rates.js': 5,
  'canadapost-labels.js': 12,
  'shippo-labels.js': 13,
  'batch-shipping.js': 13,
  'label-refunds.js': 6,
  'bookshops.js': 22,
  'bookshop-sales.js': 17,
  'bookshop-ledger.js': 13,
  // Shipping's door (it loads on demand) and the few questions other screens ask about shipping while they draw.
  'shipping-door.js': 3,
  'taxcentre-door.js': 5,
  'receipts-door.js': 4,
  'tax-records.js': 12,
  'shipping-orders.js': 12,
  // One job: the name and line at the top of every page.
  'page-head.js': 1,
  // One tab in the Tax Centre: draw it. Everything else is a registered action.
  'stock-count.js': 3,
  'gst-return.js': 2,
  'income-tax.js': 2,
  'author-slips.js': 2,
  'tax-pack.js': 1,
  'tax-dates.js': 4,
  // One pop-up: start it, mark the shops' cards, count for the To-do list, open it.
  'shop-box.js': 4,
  'year-end.js': 1,
  // The pictures in the Colophon tiles: only drawing, no records.
  'bento.js': 8,
  // The fair's printed sheets, each one plain data in and a page out.
  'fair-kit.js': 8,
  // One screen: start it, open it, switch to it, and which half is showing.
  'fair-setup.js': 4,
  'intel.js': 12,
  'receipt-finder.js': 4,
  // One tab in the receipts window: mount it, and show one charge from a link.
  'bank-check.js': 2,
  // Mark a shop's sales paid, make them owed again, and the key to read payouts with.
  'bank-shop-paid.js': 3,
  // Written as a feature module from the start: start it, the opener registry
  // and its "not found" notice, open a record, the row helpers the openers
  // share (wait for it, pick it out, find it), the bank copy the trail reads,
  // and the three ways a page draws a link, plus the money work waiting
  // (bank charges to sort, Stripe fee years to file) the To-do list counts.
  'money-links.js': 12,
  // Written as a feature module from the start: start it, paint the list,
  // open it (the To-do button), the To-do count, and the Checks tab's count.
  'ledger-checks.js': 5,
  // Open it, read the queue, repaint it, ask whether it is showing.
  'review-inbox.js': 4,
  // The practice book's fake spreadsheet: one writer, one renderer and the
  // three handlers its card needs. Small, but a whole feature with no other
  // home — it only ever ran for the test book.
  'sheets-simulator.js': 5,
  // Written as a feature module from the start, like intel.js: start it,
  // schedule and run a publish, run an import, paint its card, and the two
  // answers other screens ask of it (is the link on, where is this parcel).
  'website-link.js': 7,
  // A carve-out, but a small one: the report and its two exports, and the
  // adjustment form's five handlers. Every export is a button's entry point;
  // the rest are private helpers nothing outside the module calls.
  'inventory-valuation.js': 9,
  // One dialog: open, close, save, remove (two entry points), its QR preview,
  // the Stripe link, copy and download, and the id helper the register shares.
  'pos-books.js': 10,
  // The fees report, filing, the background sweep and the charges cross-check,
  // plus the three money helpers the payment reconciliation in main.js shares.
  'stripe-fees.js': 13,
  // The sale write path and its reverse: record (on-screen and by book id),
  // the direct-to-artist variant, void, un-void and the void's Sheets sync.
  'sales-ledger.js': 6,
  // Written as a feature module from the start: start it, repaint the
  // switchers, and open a deep link once the books have loaded.
  'app-switch.js': 3,
  // Written as a feature module from the start: start it (button, shortcuts)
  // and open it (from a #search= link or the book deep link's fallback).
  'app-search.js': 2,
  // A carve-out whose surface is one screen: the queue and its buttons
  // (scan, apply, apply all, unapply, reapply, cancel / restore), the scanned
  // order list, the scan memory and applied-ids cache the ledger and the Big
  // Cartel bridge share, the recovered-order write path, and the relative time
  // the activity feed borrows. Its parsing helpers stay private.
  'website-orders.js': 15,
  // Written as a feature module from the start: open and close the card,
  // read a sentence, log what is on it and undo that, plus the card's state
  // for tests.
  'quick-log.js': 6,
  // The consignment moves the Send, Record sale and Record return forms, the
  // void button and Quick log share: one export each, plus the Sheet sync for
  // a voided row that the ledger edit form still calls directly.
  'consignment-moves.js': 5,
  // Settings › Cloud costs, written as a feature module from the start: the
  // All settings chip, open the tab, preload the totals, wire its buttons.
  'cloud-costs.js': 4,
  // Lazy-loaded Settings › Cloud services screen (single render entry point).
  'cloud-services.js': 1,
  // The BookNet page: draw it, repaint it when the books change, and open one
  // book's details from the Edit book form.
  'booknet.js': 3,
  // One line of what waits for the owner: work it out, draw it, wire it.
  'needs-you.js': 3,
  // One button: every record as a spreadsheet.
  'records-export.js': 1,
  // The black button on a shop's card: where it leads, and its markup.
  'store-next-step.js': 2,
};

describe('feature modules are the only home of what they own', () => {
  featureFiles.forEach(file => {
    describe(`src/features/${file}`, () => {
      const src = fs.readFileSync(path.join(featureDir, file), 'utf8');
      const exportBlock = src.match(/export\s*\{([^{}]*)\}\s*;?\s*$/);
      const exported = exportBlock
        ? exportBlock[1].split(',').map(s => s.trim()).filter(Boolean)
        : [];

      it('exports the cluster it was carved out for', () => {
        expect(exported.length).toBeGreaterThanOrEqual(MIN_EXPORTS[file] ?? 21);
      });

      it('no longer declares those functions in main.js', () => {
        // Two copies would both satisfy no-undef while the app called whichever
        // one main.js declared last — a silent, very confusing divergence.
        const duplicated = exported.filter(n =>
          new RegExp(`^(?:export\\s+)?(?:async\\s+)?function ${n}\\b`, 'm').test(mainJs));
        expect(duplicated).toEqual([]);
      });

      // A screen loaded on demand has no static import in main.js on purpose —
      // one would pull it back into the first download. Its wiring is checked
      // in tests/lazy-screens.test.js instead.
      const lazy = new RegExp(`lazyFeature\\(\\(\\) => import\\('\\./features/${file.replace('.', '\\.')}'\\)`).test(mainJs);
      // A tab loaded on demand by another feature (the bank check, by receipts.js; Year end, by taxcentre.js) or one of its pages.
      const lazyOwner = { 'shipping-costs.js': 'shipping.js', 'shipping-prices.js': 'shipping.js', 'shipping-ledger.js': 'shipping.js', 'postage-match.js': 'shipping.js', 'shippo-rates.js': 'shipping.js', 'customs.js': 'shipping.js', 'tracking-check.js': 'shipping.js', 'chitchats.js': 'shipping.js', 'canadapost-rates.js': 'shipping.js', 'canadapost-labels.js': 'shipping.js', 'shippo-labels.js': 'shipping.js', 'batch-shipping.js': 'shipping.js', 'label-refunds.js': 'shipping.js', 'shipping-form.js': 'shipping.js', 'order-prefill.js': 'shipping.js', 'address-check.js': 'shipping.js', 'parcel-size.js': 'shipping.js', 'ship-queue.js': 'shipping.js', 'shipping-followups.js': 'shipping.js', 'parcel-watch.js': 'shipping.js', 'postage-links.js': 'shipping.js', 'postage-import.js': 'shipping.js', 'postage-sweeps.js': 'shipping.js', 'receipts.js': 'receipts-door.js', 'shipping.js': 'shipping-door.js', 'taxcentre.js': 'taxcentre-door.js', 'bank-check.js': 'receipts.js', 'bank-shop-paid.js': 'receipts.js', 'year-end.js': 'taxcentre.js', 'stock-count.js': 'year-end.js', 'gst-return.js': 'year-end.js', 'income-tax.js': 'year-end.js', 'author-slips.js': 'year-end.js', 'tax-pack.js': 'year-end.js' }[file];
      const lazyInFeature = !!lazyOwner
        && !!fs.readFileSync(path.join(featureDir, lazyOwner), 'utf8').match(new RegExp(`(?:import\\(|from )'\\./${file.replace('.', '\\.')}'`));

      it('has everything main.js still uses imported back', () => {
        if (lazyInFeature) {
          expect(mainJs).not.toMatch(new RegExp(`features/${file.replace('.', '\\.')}`));
          return;
        }
        if (lazy) {
          // ...and must keep it that way.
          expect(mainJs).not.toMatch(new RegExp(`from '\\./features/${file.replace('.', '\\.')}'`));
          return;
        }
        // exposeLegacyInlineHandlers lists handlers as shorthand properties, so
        // a name main.js references but never imported is a build error. This
        // guards the inverse: that the import block is real and non-empty.
        // New composed features may belong to another feature rather than
        // main.js. Check the actual owner without introducing a needless cycle.
        const parent = { 'receipt-finder.js': 'receipts.js', 'fair-kit.js': 'fair-setup.js', 'store-next-step.js': 'bookshops.js' }[file];
        const owner = parent ? fs.readFileSync(path.join(featureDir, parent), 'utf8') : mainJs;
        const prefix = parent ? './' : './features/';
        const m = owner.match(
          new RegExp(`import\\s*\\{([^}]*)\\}\\s*from\\s*'${prefix}${file.replace('.', '\\.')}'`));
        expect(m).not.toBeNull();
        const imported = m[1].split(',').map(s => s.trim()).filter(Boolean);
        expect(imported.length).toBeGreaterThan(0);
        // Everything imported must actually be exported by that module.
        expect(imported.filter(n => !exported.includes(n))).toEqual([]);
      });
    });
  });
});

// Every name a module imports must actually be exported by the module it names.
//
// eslint's no-undef does not check this: the identifier *is* imported, so it is
// defined as far as the linter is concerned, and the import only fails when the
// bundler resolves it. Extracting the Tax Centre moved renderTaxCenter and
// saveTaxCenter out of main.js while shipping.js still imported them from
// there — lint stayed clean and `npm run build` failed. Tests run before the
// build in CI, so this puts the failure where it can be read.
describe('cross-module imports resolve', () => {
  const exportsOf = (src) => {
    const at = src.lastIndexOf('\nexport {');
    if (at < 0) return null;
    const block = src.slice(at).replace(/^[\s\S]*?\{/, '').replace(/\}[\s\S]*$/, '');
    return new Set(block.split(',').map(s => s.trim()).filter(Boolean));
  };

  // main.js has no trailing export block; its exports are inline, apart from
  // the odd `export { name };` for a declaration that sits in a section being
  // edited elsewhere (codeToSymbol, which customers.js takes from the POS code).
  const mainExports = new Set([
    ...[...mainJs.matchAll(/^export (?:async )?function ([A-Za-z_$][\w$]*)/gm)].map(m => m[1]),
    ...[...mainJs.matchAll(/^export (?:const|let|var) ([A-Za-z_$][\w$]*)/gm)].map(m => m[1]),
    ...[...mainJs.matchAll(/^export \{([^}]*)\};?$/gm)]
      .flatMap(m => m[1].split(',').map(s => s.trim()).filter(Boolean)),
  ]);

  const sources = Object.fromEntries(
    featureFiles.map(f => [f, fs.readFileSync(path.join(featureDir, f), 'utf8')]));

  featureFiles.forEach(file => {
    const src = sources[file];

    it(`${file}: every name it takes from main.js is exported there`, () => {
      const m = src.match(/import\s*\{([^}]*)\}\s*from\s*'\.\.\/main\.js'/);
      const names = m ? m[1].split(',').map(s => s.trim()).filter(Boolean) : [];
      expect(names.filter(n => !mainExports.has(n))).toEqual([]);
    });

    it(`${file}: every name it takes from a sibling module is exported there`, () => {
      const missing = [];
      for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*'\.\/([\w.-]+)'/g)) {
        const sibling = m[2].endsWith('.js') ? m[2] : `${m[2]}.js`;
        const exported = sources[sibling] ? exportsOf(sources[sibling]) : null;
        if (!exported) { missing.push(`${sibling} (no export block)`); continue; }
        m[1].split(',').map(s => s.trim()).filter(Boolean)
          .forEach(n => { if (!exported.has(n)) missing.push(`${n} from ${sibling}`); });
      }
      expect(missing).toEqual([]);
    });
  });
});
