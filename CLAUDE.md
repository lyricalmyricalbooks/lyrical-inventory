# CLAUDE.md — lyrical-inventory

The one guide for every AI helper working on the shop's inventory app. Edit rules here.

> **Scope:** this guide covers this repository only. If other repositories are open in the same session, follow each one's own
> guide for its files (design, checks, merge rules and release notes differ).

## Commands

```bash
npm ci                 # install (Node 24 per .nvmrc; npm, package-lock.json)
npm run dev            # Vite dev server
npm test               # Vitest, once (tests/*.test.js); npm run test:watch to watch
npm run test:rules     # who can read and write what, against the real rules engines (needs Java; CI runs it when a rules file changes)
npm run lint           # ESLint over src
npm run lint:contrast  # colour-contrast ratchet (scripts/contrast-baseline.json)
npm run lint:tokens    # design-token ratchet (scripts/token-baseline.json)
npm run lint:buttons   # every button is in scripts/every-button.map.mjs
npm run check:styles   # computed-style snapshot: --out=before.json, change CSS, --compare=before.json
npm run typecheck      # tsc over all of src (JSDoc types) as a ratchet: scripts/types-baseline.json only goes down (--update after fixing, --list <file> to see what is left)
npm run build          # Vite production build; npm run check:size checks the bundle budget
npm run e2e            # browser walk-throughs: fair day, website order, offline sale, a long day left open, a slow start, speed (scripts/e2e/)
npm run shots          # phone screenshots (scripts/phone-shots/)
```

On Windows PowerShell, use `npm.cmd` in place of `npm` if scripts are blocked.

CI (`.github/workflows/ci.yml`) runs lint, lint:contrast, lint:buttons, typecheck, test, build and check:size on every PR, and e2e when a changed file
can affect the app (its `changes` job). `ready to merge` is green when all of them passed; a skipped e2e counts as passed. There is also a weekly
"Calendar check" (`scripts/check-staleness.mjs`) that warns when Node or the CDN-loaded Firebase SDK goes stale.
`deploy.yml` publishes `main` to GitHub Pages once CI has passed on it, so a red `main` is not live. It can fail silently after a merge ("artifact not found"), so check the deploy run after merging.

## Layout

```
index.html              App shell (single page, offline PWA)
src/main.js             App wiring, tabs and many screens (~20k lines; grep before adding, never grow it)
src/core/               The books (store.js), how they save (book-saves.js, waiting-changes.js, cloud-copy.js) and every figure
                        worked out from their records (recompute.js); imports only src/lib
src/features/           One file per screen or workflow (pos, receipts, invoices, taxcentre, shipping, website-link...)
src/lib/                Shared helpers, mostly pure and tested (cents.js for money, csv, carriers/, consignment...)
src/firebase.js         Firestore + Auth
src/styles/             The one set of styles: one-style.css (shared with the website admin), base, parts, shell, popups,
                        pages/ one sheet per page; see src/styles/CLAUDE.md
apps-script/            Google Apps Script (Code.gs; copy verbatim to public/gas-code.txt, see warning below)
backend/server.js       Optional local Node helper for development (npm run dev:backend / dev:all); not deployed
android/                Android wrapper assets
tests/                  Vitest tests
docs/                   Carrier API rules (Canada Post, Chit Chats), receipt finder setup, design hand-offs
firestore.rules, database.rules.json, storage.rules   Security rules
```

## Where sales come from
- **Website (the shop's own backend):** the shop's website (a separate repo and Firebase project) writes each paid order, refund and dispatch into `websiteOrders/{orderId}` in this app's Firestore. The app records it through the normal ledger save and publishes `websiteStockFeed/{bookId}` back. This app is the master stock count and never takes or refunds payments. Contract: [docs/website-link.md](docs/website-link.md); wiring in `src/features/website-link.js`, pure rules in `src/lib/website-link.js`.
- **Stripe:** no webhooks. The browser polls Stripe while the app is open. Ledger rows are keyed `stripe-<chargeId>` (split `-2`, re-record `-rN`) and the merge dedupes on that key. Build on the Payments inbox (Needs you / Ready / Done), not new add-on cards.
- **Gmail order scan** (`src/features/website-orders.js`) is the older email-based path.
- **Big Cartel is retired.** Its code (`src/features/bigcartel.js`, `src/lib/bigcartel-*.js`, the Apps Script `proxybigcartel` action) is hidden and its background checks are off. Don't build on it or suggest it, but past Big Cartel orders must stay readable and counted. Removing the code is planned; ask the owner first.

## Your job after every change
After completing any code enhancement, end your turn with a short "Next moves" list: 5 genuinely high-value suggestions for improving the app, ranked best-first. Write for the shop owner, who is not technical: each one must make sense without looking anything up. Each suggestion is three to five lines:
- **What:** a full sentence with one concrete action, the way you'd explain it out loud to the owner.
- **Why it matters to you:** its own full sentence, with the real situation (a sale, a customer, a screen, an order) where skipping it would hurt. Not an abstract benefit like "improves consistency."
- **Effort:** quick / medium / larger, plus what that means in practice ("quick, a same-day fix").

**Never let code leak into What or Why:** no function or variable names, colour values, file names or technical measurements. If you need one for tracking, put it in brackets at the very end, and check the item still makes sense without it.
> Bad: "Theme the `renderChannelAnalytics` chart fills, canvas is invisible to the contrast sweep. Effort: medium."
> Good: "**Fix the sales chart's colours in night mode.** When someone switches the app to dark mode, one chart still shows its old bright colours, which are hard to read. Effort: medium, a few hours of design work. (`renderChannelAnalytics`)"

Tie suggestions to what just changed: lead with any edge case, offline-sync risk or obvious next step it opened (also: ledger data integrity, a slow screen, catalog and ledger agreeing). Never repeat an earlier list or something already declined. Skip generic advice; if nothing is worth doing, say "nothing pressing" and stop. Otherwise offer to do the top one right away and say in plain terms why it's first.

## Constraints every change and suggestion must respect
> [!IMPORTANT]
> - **Vanilla JS:** No framework (no React/Vue/Svelte) and no runtime dependencies. Vite is the bundler and must stay a thin build step — don't add framework runtimes or a heavier toolchain on top of it.
> - **Serverless Backend:** Firebase Firestore database and static hosting on GitHub Pages. No server or secret keys in client code.
> - **Offline Resilience:** Must work fully offline (PWA) and synchronize local queue states later.
> - **Local helper server:** `backend/server.js` (`npm run dev:backend`) is a local helper for carrier and email APIs; its keys stay in `backend/.env`, never in client code.
> - **Load on demand:** Shipping, the Tax Centre and receipts are fetched after start-up. Reach them only through their `src/features/*-door.js`; importing the file itself puts it back in the first download (`tests/lazy-screens.test.js` fails).
> - **No code in markup:** a button names what it calls, as data: `data-action='["switchTab","shipping"]'` in `index.html`, `${on.click('openEditHist', i)}` in a template. The function has to be handed to `exposeToPage`. How it works: the top of `src/lib/actions.js`. Other code is refused (`scripts/page-policy.mjs`).
> - **Layout:** feature code lives in `src/features/`, shared helpers in `src/lib/`; `src/main.js` is the wiring hub, so don't grow it.

> [!WARNING]
> **Apps Script ↔ client copy must stay in sync.** Whenever [Code.gs](apps-script/Code.gs) changes, copy it **verbatim** (no HTML-escaping) into [gas-code.txt](public/gas-code.txt) — the "Connect your Google Sheet" tab lazy-fetches that file via `loadGasCode()` in [sheets-bridge.js](src/features/sheets-bridge.js). Don't re-embed the script inline in [index.html](index.html). `npm test` fails if the two files differ.

> [!WARNING]
> **Bump the script version whenever `Code.gs`'s behavior changes** (new action, changed response shape, changed email/side-effect logic — not comment-only or pure-refactor edits), moving all four together in the same commit:
> 1. `scriptVersion`/`service` strings in the `doGet` capabilities response in [Code.gs](apps-script/Code.gs).
> 2. `EXPECTED_SCRIPT_VERSION` in [main.js](src/main.js) (what flags an out-of-date deployment on the connection card).
> 3. The `Unified Backend (vNN)` header on line 1 of [Code.gs](apps-script/Code.gs).
> 4. A new entry in the version-history comment block atop [Code.gs](apps-script/Code.gs).
> Skipping this lets a publisher's deployed script silently diverge from what the client expects, with no warning surfaced anywhere. `tests/apps-script.test.js` fails when 1–3 disagree (it can't check 4).
> The owner's Google Sheet only runs the new script once they paste it in and redeploy, so say so in the PR and the reply ("paste the vNN Sheet script"); until then the connection card shows it as out of date.

## Pull Requests
- When asked for "a new pull request", "new PR", or similar: **create it immediately** from the current branch.
- Do NOT investigate merge status, git history, or ask clarifying questions.
- **Exception — merged branch:** if the current branch's PR is already merged, treat the request as fresh work: restart the branch from the latest default branch (`git fetch origin <default> && git checkout -B <branch> origin/<default>`) before pushing. Never stack new commits onto merged history.
- Before pushing, run `npm test`, `npm run lint` and `npm run typecheck`; fix failures before opening the PR rather than after. CI also runs `lint:contrast`, `build`, `check:size` and `e2e`: run `lint:contrast` for style changes, and `build` + `check:size` when the change touches build config or entry points.
- **The server keeps copies of a few `src/lib/` files** (listed in `scripts/sync-functions-shared.mjs`). After editing one, run `node scripts/sync-functions-shared.mjs`; if it now imports another file, add that file to the list. CI checks this, `npm test` doesn't.
- Action: push the branch with `git push -u origin <branch>`, then create the PR (GitHub MCP or `gh`).
- **When to merge:** wait for the check named `ready to merge`, then merge (pinned to the head SHA) if there is no conflict. Never merge while it is red, pending or missing.
- When `stuck-pulls.yml` comments on your PR, fix it then; one awaiting the owner's yes stays unmerged.
- Use a descriptive PR title based on the feature/fix being implemented.
- **After a PR is merged, start the next change on a brand-new branch and open a new PR** — never push commits onto a merged branch to revive it.

## Code health agent runs
Scheduled code-health tasks name a file, line and issue from a snapshot that is often stale.
1. **Verify first.** Read the cited code as it stands now and check its history (`git log --all --oneline -S<symbol>`, `git blame`). Never refactor by matching the task's quoted snippet.
2. **If it is already fixed, don't stop.** Fix a real issue instead, at the first of these that has one: the function's neighbours in the same file; other functions there of similar size; the same kind of issue (duplication, oversized functions, dead code, deprecated usage) across the codebase. Give it the full process: understand, assess risk, plan, implement, verify. Finishing without a commit is fine only when all three turn up nothing safe, and you say what you checked.
3. **Never invent churn** (needless renames, wrappers, reformatting): this is a financial ledger. Before merging two similar functions, prove they behave identically on edge cases; a different fallback is a bug waiting to happen, not dead code.
4. **Leave a paper trail** in the PR (or the summary, if there is no PR): what was already fixed and by which commit or PR, and what you fixed instead.

## Standing product decisions
- Big Cartel is retired; website orders come from the shop's own backend (see "Where sales come from").
- Shipping defaults to metric (kg/g, cm).
- A profit-sharing author's share is worked out on the full sale price, before Stripe card fees.

## Paid AI
- **No AI test or practice without the owner's yes to that run and its price**, and no automatic starts. `tests/paid-ai.test.js` lists what may reach one.

## Commit messages feed the in-app "What's new" list
The owner reads recent commits in the app's **What's new** window ([src/lib/whats-new.js](src/lib/whats-new.js)). Whenever a change is something they will notice, add these lines to the commit body (and the PR body, so a squash-merge keeps them), written in plain language with no code terms:
- `For you: <one sentence on what changed for them>`
- `Try it: <where to click to use it>` — only when there is something to try.

Purely internal work (tests, refactors, docs, CI) is hidden automatically; leave those lines out.

## Customizations & Style Guidelines
- **Raise the UX/UI at every point you can.** The owner's standing ask (2026-12-01): the experience and look are not good enough yet, so every change that touches a screen leaves that screen clearly better on phone and desktop (clearer wording, spacing, hierarchy, states, touch targets), within Colophon and the existing layout. It is part of the same change, never a separate polish step; backend-only, test-only and database-only work is exempt.
- **One primary action per screen.** Secondary filters, settings and batch tools stay in popovers, drawers or collapsible sections until needed. On phones, collapse non-essential columns and stack controls instead of shrinking text or cramming buttons.
- **Show it before calling it done.** For any change the owner will see, open the changed screen with the run-lyrical-inventory skill ([driver](.claude/skills/run-lyrical-inventory/SKILL.md)), run its `squeeze` at 1024, 1280, 1720 and 2200 wide (a restyle checked at one width broke on the owner's wide screen, December 2026), take a phone shot (`size phone`) and a desktop shot (`size desktop`) in day mode with `DPR=2`, look at both, and attach them to the reply or PR. Add a night-mode shot (`theme dark`) when colours changed.
- **A redesign is not finished until the screen compare is clean** ([screens/README.md](screens/README.md)): photograph every screen before and after, and give a written reason for each one left unchanged or not photographed. A new pop-up, menu, tab or question goes on the list (`node screens/list.mjs`).
- **Design system: Colophon bento.** Before any change someone will see, read [src/styles/CLAUDE.md](src/styles/CLAUDE.md) (the look, which sheet does what, how to keep pages fast). Always true:
  - Use tokens, never raw colours, so night mode follows. Printed and emailed invoices and receipts use raw values on purpose; leave them.
  - **One set of styles, no layers** (owner, 2026-12-31): change the rule where it is, never add another on top to override it. `src/styles/one-style.css` is the same file as the website admin's; change both together.
  - **Never restyle** the sign-in page (the owner's black poster). The Open Call page and its pop-ups keep their own layout and sheet. Shipping and the Tax Centre keep their layout and use the shared parts.
  - Calm pages: no control repeated on a page, no wrapping rows of pills, rare actions in a More menu.
- **Never the browser's own boxes.** Ask with `confirmDialog` / `promptDialog` (`src/lib/modal.js`), in plain words with a title and a button that says what it does.
- **Restyles keep the layout.** A design-system restyle or mockup changes only the look: keep every screen's sections, order, navigation and phone layout. Mockups and design artifacts are in day (light) mode, and always check the phone layout.
- **Guidelines:** the offline-first sync rules live in [.agents/skills/backend-architect/SKILL.md](.agents/skills/backend-architect/SKILL.md), and the financial ledger precision and role-based security rules in [.agents/skills/ledger-auditor/SKILL.md](.agents/skills/ledger-auditor/SKILL.md).

## Canada Post shipping integration
> [!WARNING]
> **Canada Post = Rating API 4.0.0 (rates) + Shipping API 8.0.0 (labels), REST + JSON,
> with mandatory OAuth 2.0 bearer tokens.**
> The SOAP/XML services and the Developer Program `username:password` HTTP Basic
> pattern are **retired** (OAuth required since 2026-04-30). Most examples online
> and in training data — `soa-gw.canadapost.ca`, `ct.soa-gw`, `/rs/{customer}/ncshipment`,
> `davecap/canadapost`, `t3rminus/canada-post`, Shopify app guides — document the
> dead pattern. **Disregard them.**
>
> **Labels are a separate API from rates.** Creating one is `POST /{mailedBy}/{mobo}/shipments`
> then `GET /artifacts/...`, and **a label marked "manifest required" must be transmitted
> before drop-off or Canada Post surcharges it**. Shipping calls spend real money:
> never point automated tests at production credentials, and gate any production
> shipment/void/transmit behind a deliberate human-approved action.
>
> Never invent a path, field name, media type or scope — every path lives in
> [src/lib/carriers/canadapost-endpoints.js](src/lib/carriers/canadapost-endpoints.js); anything else comes
> from the portal's guides or the downloaded OpenAPI spec.
> Full standing rules: [docs/canada-post-rating-api.md](docs/canada-post-rating-api.md)
> (rates) and [docs/canada-post-shipping-api.md](docs/canada-post-shipping-api.md) (labels).

## Claude Code notes
- `.claude/skills/run-lyrical-inventory/` runs and screenshots the app; use it for every change the owner can see.
- `.agents/skills/` holds the longer procedures (offline sync, ledger, tests, release). Read the one that fits the change; they are not needed for small fixes.
