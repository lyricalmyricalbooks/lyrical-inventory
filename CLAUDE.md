# CLAUDE.md — lyrical-inventory

## Commands

```bash
npm ci                 # install (Node 24 per .nvmrc; npm, package-lock.json)
npm run dev            # Vite dev server
npm test               # Vitest, once (tests/*.test.js); npm run test:watch to watch
npm run lint           # ESLint over src
npm run lint:contrast  # colour-contrast ratchet (scripts/contrast-baseline.json)
npm run lint:tokens    # design-token ratchet (scripts/token-baseline.json)
npm run check:styles   # computed-style snapshot: --out=before.json, change CSS, --compare=before.json
npm run typecheck      # tsc over the JS (JSDoc types)
npm run build          # Vite production build; npm run check:size checks the bundle budget
npm run e2e            # browser walk-throughs: fair day, website order, offline sale, a long day left open (scripts/e2e/)
npm run shots          # phone screenshots (scripts/phone-shots/)
```

CI (`.github/workflows/ci.yml`) runs lint, lint:contrast, typecheck, test, build, check:size and e2e on every PR, plus a weekly
"Calendar check" (`scripts/check-staleness.mjs`) that warns when Node or the CDN-loaded Firebase SDK goes stale.
`deploy.yml` publishes `main` to GitHub Pages. It can fail silently after a merge ("artifact not found"), so check the deploy run after merging.

## Layout

```
index.html              App shell (single page, offline PWA)
src/main.js             App wiring, tabs and many screens (~20k lines; grep before adding, never grow it)
src/core/store.js       Local state + offline queue
src/features/           One file per screen or workflow (pos, receipts, invoices, taxcentre, shipping, website-link...)
src/lib/                Shared helpers, mostly pure and tested (cents.js for money, csv, carriers/, consignment...)
src/firebase.js         Firestore + Auth
src/style.css           Colour tokens (first :root); src/styles/system.css scales, theme-dark.css night mode,
                        phone.css + phone-riso.css the phone layout, one sheet per busy feature (bank-check.css,
                        ledger-checks.css...), folio.css the older Folio rule bodies, colophon.css the current look
                        (imported last in main.js, so it wins)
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
After completing any code enhancement, end your turn with a short "Next moves" list: 5 genuinely high-value suggestions for improving the app, ranked best-first.

Write for the shop owner, not a developer — they are not technical, so every suggestion must be understandable on its own without looking anything up or knowing any code. Each suggestion is three to five lines, with **What** and **Why it matters** always written as full sentences on their own line — never merged, never abbreviated to a fragment:
- **What** — a concrete, specific action in plain, everyday language. Describe it the way you'd explain it out loud to the owner standing next to you, not the way you'd describe it to another developer.
- **Why it matters to you** — its own full sentence, describing the real scenario where skipping this would actually cause a problem for the business (a sale, a customer, a screen, an order) — not a code concept, not an abstract benefit like "improves consistency."
- **Effort** — quick / medium / larger, plus a one-phrase sense of what that means in practice (e.g. "quick — a same-day fix" / "larger — a multi-day feature").

**Hard rule — never let code leak into the main sentence.** No function or variable names (`renderChannelAnalytics`, `switchBook()`), no CSS/hex/color values (`--book-accent`, `#14110d`), no technical measurements (contrast ratios, pixel sizes, file names) anywhere in **What** or **Why**. If you need one of those for your own tracking, put it in a parenthetical at the very end of the item, after both sentences are complete and understandable without it.

Before finalizing, reread each item and ask: "if I strip out the parenthetical, does this still make sense to someone who has never opened the code?" If not, rewrite it — don't just add more jargon in parentheses.

**Example of the bar to clear:**
> Bad: "Theme the `renderChannelAnalytics` chart fills — still the largest visible dark-mode gap, and canvas is invisible to the contrast sweep either way. Effort: medium."
> Good: "**Fix the sales chart's colors in night mode.** When someone switches the app to dark mode, one of the analytics charts still shows its old bright colors, which look jarring and can be hard to read against the dark background. Effort: medium — a few hours of design work. (`renderChannelAnalytics`)"

Then offer to do the top one right away, and briefly say why it's ranked first in plain terms.

Suggestions must be tied to what just changed or was just discussed — lead with any edge case, offline-sync risk, or obvious next step the edit opened, explained in plain language. Regenerate from scratch each turn (never repeat a prior turn's list or anything already declined this session). Skip generic best-practice advice. If nothing is genuinely worth doing, say "nothing pressing" and stop.

Angles worth scanning each time: bug/edge case the change introduced · the next logical feature · offline & sync robustness · Firestore data integrity · the speed of a slow screen · keeping catalog and ledger consistent.

### Constraints every suggestion must respect
> [!IMPORTANT]
> - **Vanilla JS:** No framework (no React/Vue/Svelte) and no runtime dependencies. Vite is the bundler and must stay a thin build step — don't add framework runtimes or a heavier toolchain on top of it.
> - **Serverless Backend:** Firebase Firestore database and static hosting on GitHub Pages. No server or secret keys in client code.
> - **Offline Resilience:** Must work fully offline (PWA) and synchronize local queue states later.
> - **Local helper server:** `backend/server.js` (`npm run dev:backend`) is a local helper for carrier and email APIs; its keys stay in `backend/.env`, never in client code.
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
- Action: Push branch with `git push -u origin <branch>` then create PR via GitHub MCP.
- Use a descriptive PR title based on the feature/fix being implemented.
- **After a PR is merged, start the next change on a brand-new branch and open a new PR** — never push commits onto a merged branch to revive it.

## Code health agent runs
Scheduled code-health tasks name a specific file/line/issue, but that target can already be fixed by the time the task fires — a prior run, or unrelated later work, resolved it first. The task description is a stale snapshot, not live truth. A run is only successful when it ends with a real, verified code change on the branch — never with "already fixed, nothing to do."

**Step 1 — verify, don't trust the snippet.** Before touching anything, confirm the named issue against the live file, not the task's quoted "current code": read the cited location as it stands now, and check history for the named function/symbol (`git log --all --oneline -S<symbol>`, `git blame`). The line number and code excerpt in the task are a snapshot from whenever the task was generated and routinely go stale — never refactor, rename, or "clean up" code by pattern-matching the task's snippet against what's currently there.

**Step 2 — if the named issue is already resolved, do not stop.** Immediately widen the search and fix something real instead, in this priority order, stopping at the first tier that turns up a genuine issue:
1. The same function's immediate neighbors in the same file (the module the original target lived in).
2. Other functions in the same file with comparable size/complexity.
3. A broader scan of the codebase for the same category of issue (duplication, oversized functions, dead code, deprecated usage) if 1–2 turn up nothing.
Apply the full process (understand → assess risk → plan → implement → verify) to whatever real issue is found, exactly as if it had been the original assignment. Ending a run without a pushed commit is acceptable only when an honest, documented search through all three tiers turns up nothing safe to change — and that dead-end, with what was checked, must be stated explicitly, never left silent.

**Never fabricate a change to satisfy this.** A commit must reflect a real, behavior-preserving improvement — invented churn (renaming things with no ambiguity, wrapping code in needless indirection, reformatting) is not a substitute for finding real work, and risks introducing bugs in what is a financial ledger app. When consolidating apparent duplication, verify the two implementations are actually behaviorally identical (matching inputs and edge cases, not just similar-looking code) before merging them — a near-duplicate with a different fallback or edge case is a correctness bug waiting to happen, not dead code.

**Always leave a paper trail.** State plainly, in the PR description (or the session summary if no PR was warranted), which original issue was already resolved and by what commit/PR, and which real issue was fixed instead. That confirms the run wasn't idle, and gives whoever maintains the code-health scanner what they need to dedupe at the source.

## Standing product decisions
- Big Cartel is retired; website orders come from the shop's own backend (see "Where sales come from").
- Shipping defaults to metric (kg/g, cm).
- A profit-sharing author's share is worked out on the full sale price, before Stripe card fees.

## General Principles
- Prefer action over investigation when intent is clear.
- If the user asks for something, assume they know what they want.
- Only ask clarifying questions if the request is genuinely ambiguous.

## Commit messages feed the in-app "What's new" list
The owner reads recent commits in the app's **What's new** window ([src/lib/whats-new.js](src/lib/whats-new.js)). Whenever a change is something they will notice, add these lines to the commit body (and the PR body, so a squash-merge keeps them), written in plain language with no code terms:
- `For you: <one sentence on what changed for them>`
- `Try it: <where to click to use it>` — only when there is something to try.

Purely internal work (tests, refactors, docs, CI) is hidden automatically; leave those lines out.

## Customizations & Style Guidelines
- **UX comes with the code, not after it.** A code change isn't done when it's functionally correct if it touches something a user sees or interacts with — a screen, a form, a list, a modal, a new state. Look at what the change touched and check spacing, empty/loading states, contrast, touch targets, etc. as part of the same change, without being asked separately for "design polish." Backend-only, test-only, or database-only work is exempt — don't invent a UI concern where there isn't one.
- **Raise the UX/UI at every point you can.** The owner's standing ask (2026-12-01): the experience and look are not good enough yet, so every change that touches a screen leaves that screen clearly better on phone and desktop (clearer wording, spacing, hierarchy, states, touch targets), within Colophon and the existing layout.
- **Show it before calling it done.** For any change the owner will see, open the changed screen with the run-lyrical-inventory skill ([driver](.claude/skills/run-lyrical-inventory/SKILL.md)), take a phone shot (`size phone`) and a desktop shot (`size desktop`) in day mode with `DPR=2`, look at both, and attach them to the reply or PR. Add a night-mode shot (`theme dark`) when colours changed.
- **Design system — Colophon bento** (owner approved 2026-12-22; replaced Folio and Riso Press). Warm paper page, white tiles with large corners and no lines or shadows, pastel accent tiles (mint, apricot, sky, lilac), black pill buttons, one black primary per screen, Archivo for words and DM Mono only for ids and table heads. The desktop side menu stays black. The whole look is `src/styles/colophon.css`: its `--cl-*` tokens and night values sit at the top, and it also re-points the older `--cream`/`--text`/`--gold` tokens, so older sheets follow. Every rule there is `!important` because the older sheets are too; put restyles in it, not in the older sheets. How each page is laid out as a bento board (and the pop-ups' coloured icons) is `src/styles/colophon-pages.css`, imported just after it; the rings, bars, covers and figure tiles are drawn by `src/features/bento.js`. A new screen starts from those parts. Use tokens, never raw colours, so night mode follows. Printed and emailed invoices and receipts use raw values on purpose; leave them. Calm pages: no control repeated on a page, no wrapping rows of pills, rare actions in a More menu.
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
