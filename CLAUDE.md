# CLAUDE.md: inventory app

The shop's own stock, sales and bookkeeping app for **Lyricalmyrical Books**: one page that works offline on a phone at a book fair, and the shop's money record. The owner is Julian, who is not a developer.

This guide covers this repository only. If others are open in the same session, each one's own guide rules its files.

## Commands

```bash
npm ci                 # Node 24 (.nvmrc)
npm run dev
npm test               # one file: npx vitest run tests/name.test.js
npm run lint
npm run typecheck      # nothing may be reported
npm run lint:contrast  # with lint:tokens, after a style change
npm run lint:buttons   # every button is in scripts/every-button.map.mjs
npm run test:rules     # who can read and write what, on the real rules engines (needs Java)
npm run check:styles   # --out=before.json, change the CSS, --compare=before.json
npm run map            # writes docs/code-map.md again, after adding, moving or renaming a file
npm run build          # then npm run check:size
npm run e2e            # browser walk-throughs: a fair day, offline sales, two phones, ten years of sales, speed
```

On Windows PowerShell, use `npm.cmd` if scripts are blocked.

## Where things are

- `docs/code-map.md` says in one line what every file in `src/` is for. Look there first.
- Layers: `lib` < `data` < `core` < `actions` < `features` < `app`, with no circles (`tests/layers.test.js`). One screen asks another through `src/core/screens.js`.
- `functions/` is the app's own server (receipt finder, mail, carrier and AI calls, scheduled jobs). `apps-script/Code.gs` runs in the owner's Google Sheet. `backend/server.js` is a helper for your own computer and is never deployed; its keys stay in `backend/.env`.

**What a merge publishes:** only the pages. `deploy.yml` puts `main` on GitHub Pages once CI has passed on it. Security rules and `functions/` go live only when someone runs `firebase deploy` (the commands are in `README.md` and `docs/firebase-migration-setup.md`), so say so in the reply when you change them. Until then the new pages run against the old rules and server: they must still work.

## Where sales come from
- **Phone app:** [docs/phone-app.md](docs/phone-app.md).
- **Website (the shop's own backend):** the shop's website (a separate repo and Firebase project) writes each paid order, refund and dispatch into `websiteOrders/{orderId}` in this app's Firestore. The app records it through the normal ledger save and publishes `websiteStockFeed/{bookId}` back. This app is the master stock count and never takes or refunds payments. Contract: [docs/website-link.md](docs/website-link.md); wiring in `src/features/website-link.js`, pure rules in `src/lib/website-link.js`.
- **Stripe:** no webhooks. The browser asks Stripe while the app is open. Ledger rows are keyed `stripe-<chargeId>` (split `-2`, recorded again `-rN`), and the merge removes doubles by that key. Build on the Payments inbox (Needs you / Ready / Done), not new cards.
- **Gmail order scan** (`src/features/website-orders.js`) is the older, email-based path.
- **Big Cartel is retired** and its connection is gone. Don't rebuild or suggest it. Its past orders stay readable and counted (`tests/past-big-cartel-orders.test.js`). The Sheet script's `proxybigcartel` action and `functions/src/proxies/bigcartel.js` are still there, unused.

## Constraints

**What the app is**
- Plain JavaScript: no framework and no runtime dependencies. Vite stays a thin build step.
- It works fully offline and sends its queue later (`docs/offline-sync-rules.md`).
- No secret key in the pages.

**How code is written here**
- **Change a book only with `changeBook`** (`src/actions/change-book.js`), never by hand plus `saveState` (`tests/house-rules.test.js`, which also checks drawing and asking, below).
- **Money:** whole cents through `src/lib/cents.js`; read `docs/money-rules.md` first. An author's share is worked out on the full sale price, before Stripe's fees.
- **Draw with `draw(el, html)`** (`src/lib/draw.js`), not `innerHTML`.
- **A button names what it calls, as data:** `data-action='["switchTab","shipping"]'` in `index.html`, `${on.click('openEditHist', i)}` in a template, and the function is handed to `exposeToPage`. Code in markup is refused (top of `src/lib/actions.js`).
- **Shipping, the Tax Centre and receipts load on demand:** reach them only through their `src/features/*-door.js` (`tests/lazy-screens.test.js`).
- **Ask with `confirmDialog` and `promptDialog`** (`src/lib/modal.js`), never the browser's own boxes.
- A file stays under 1,000 lines and a function under 150 (`tests/code-size.test.js`): split, don't raise. A screen's files share its name: `invoices.js` is the door others import from, `invoices-state.js` what it remembers.
- The server keeps copies of some `src/lib/` files. After editing one listed in `scripts/sync-functions-shared.mjs`, run that script; if it now imports another file, add that file to the list. CI checks this, `npm test` doesn't.
- Shipping starts in kg, g and cm.

**The Google Sheet script**
- When `apps-script/Code.gs` changes, copy it exactly into `public/gas-code.txt`. `npm test` fails if they differ. Never paste the script into `index.html`.
- When what it **does** changes, move its version in four places in the same commit: `scriptVersion`/`service` in its `doGet` answer, the `Unified Backend (vNN)` header on line 1, a new entry in its version history, and `EXPECTED_SCRIPT_VERSION` in `src/core/sheet-address.js`. The test can't check the history entry.
- The owner's Sheet runs the new script only after they paste it in and redeploy. Say so in the pull request and the reply: "paste the vNN Sheet script".

**Canada Post**
- Rates and labels use the newer REST services with OAuth tokens. Nearly every example online and in training data shows the retired ones (`soa-gw`, `ncshipment`, username and password): ignore them.
- Never invent a path, field or scope. Every path is in `src/lib/carriers/canadapost-endpoints.js`; the rules are in `docs/canada-post-rating-api.md` and `docs/canada-post-shipping-api.md`. Read them first.
- **Labels cost real money.** No test touches the live account, and buying, voiding or sending one needs a person's yes. A label marked "manifest required" must be transmitted before drop-off, or Canada Post adds a charge.

**Paid AI**
- No AI test or practice run without the owner's yes to that run and its price, and never an automatic one. `tests/paid-ai.test.js` lists what may reach a paid AI.

## Customizations & Style Guidelines

Read `src/styles/CLAUDE.md` before any change someone will see. Always true:

- **Leave every screen you touch clearly better** on phone and desktop: wording, spacing, what stands out, empty and error states, touch targets. This is the owner's standing ask and part of the same change, never a later polish step.
- **Keep the layout in a restyle:** every screen's sections, order, navigation and phone layout stay.
- **One main action on a screen.** Filters, settings and batch tools wait in a pop-over or a More menu. On phones, fold extra columns and stack controls instead of shrinking text.
- **Show it before calling it done.** With `/run-lyrical-inventory`, run `squeeze` at 1024, 1280, 1720 and 2200 wide, take a phone and a desktop shot in day mode with `DPR=2`, look at both and attach them. Add a night shot when colours changed.
- **A redesign is finished only when the screen compare is clean** (`screens/README.md`): every screen before and after, with a reason for each one left unchanged. A new pop-up, menu, tab or question goes on the list (`node screens/list.mjs`).
- Mockups are in day mode and include the phone.

## Pull Requests

- **Every finished change gets a pull request, without being asked** (every AI tool; unless the owner wants it kept local). If your tool can't, say so in the reply.
- Before pushing: `npm test`, `npm run lint`, `npm run typecheck`, plus the style or build checks above when they apply.
- **Before starting on a screen, see what the open pull requests change** (`gh api repos/{owner}/{repo}/pulls`, then each one's `/files`). If one touches the same file, build on its branch or wait.
- **Merge it yourself** once `ready to merge` is green and nothing clashes, pinned to the head SHA. A skipped check counts as passed. Never merge while it is red, pending or missing. Then check the deploy: it can fail quietly ("artifact not found"). `/release-manager` has the steps.
- **If `stuck-pulls.yml` comments on yours, fix it then.** One waiting for the owner's yes stays unmerged.
- After a merge, restart the branch from the latest `main`. Never add commits to merged history.

**The owner reads commits in the app's What's new window** (`src/lib/whats-new.js`). When a change is something they will notice, add these lines to the commit and pull request body, in plain words:
- `For you: <one sentence on what changed for them>`
- `Try it: <where to click>`, only when there is something to try.

Leave them out of tests, refactors and CI work.

## Scheduled code-health tasks

They name a file and line from a snapshot that is often old.

1. Read the code as it is now, and its history (`git log --all --oneline -S<symbol>`).
2. If it is already fixed, fix a real issue nearby instead: the same file, then functions of similar size, then the same kind of issue elsewhere. Stop without a change only when none is safe, and say what you checked.
3. Never invent churn. This is a money record: before merging two similar functions, prove they agree on the edge cases.
4. Say in the pull request what was already fixed, by which one, and what you fixed instead.

## End of the reply: "Next moves"

After a code change, end with five suggestions for the app, best first, tied to what just changed (an offline or sync risk, the ledger and catalog agreeing, a slow screen, the next logical step). Each has three lines:

- **What:** one concrete action, said as you would out loud.
- **Why it matters to you:** a real sale, customer, screen or order.
- **Effort:** quick, medium or larger, and what that means in time.

Write them for the shop owner, with no code names, colours or sizes in the sentences. Never repeat an earlier list or something already turned down. Offer to do the top one and say why it is first. If nothing is worth doing, say "nothing pressing".
