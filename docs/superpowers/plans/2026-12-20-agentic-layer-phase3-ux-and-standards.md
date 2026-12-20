# Agentic Layer Phase 3: UX, Folio Alignment & Spec Modernization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the Phase two publisher agent from a dense, flat prototype (`desk.js` 1,508 lines, `desk.css` 160 lines, raw JSON diffs, `window.prompt()` edits, hidden calculators, retired `navigator.modelContext` namespace) into a calm, Folio-native, mobile-responsive approval workspace aligned with current 2025–2026 MCP (`2025-11-25`) and WebMCP (`document.modelContext`) standards.

**Architecture:** Extract shared pure UI primitives (`ui-primitives.js`) and split `desk.js` into focused view modules (`drawer.js`, `views/approvals-view.js`, `views/activity-view.js`, `views/settings-view.js`, `views/stock-panel.js`, lazy-loaded `views/month-end-panel.js`) backed by Folio CSS tokens and a focus-preserving render pass. Update `webmcp.js` and `mcp-bridge.js` to match current browser and protocol specifications while keeping every existing safety, auth, and backward-compatibility gate intact.

**Tech Stack:** Vanilla ES modules (no frameworks, no new runtime dependencies), Vite bundler, Folio CSS tokens (`src/style.css`, `src/styles/system.css`, `src/styles/theme-dark.css`, `src/styles/folio.css`), Vitest, Playwright screenshot capture (`scripts/phone-shots/capture.mjs`).

**Spec:** Online research synthesis + live codebase audit conducted 2026-12-20 (see **Research Findings** below). Builds directly on merged Phase two PRs #1583–#1590 (`89778729`).

## Research Findings Driving This Plan (2025–2026)

1. **Human-in-the-loop approval & diff-first UX:** Production agent interfaces replace chat walls and raw payloads with centralized approval queues carrying color-blind-safe permission-tier badges (icon + text + tint), plain-language semantic before/after diff rows grouped by resource, inline per-field overrides, and explicit irreversibility notices before execution.
2. **Observability, undo windows & unknown outcomes:** Activity logs replace flat mixed timelines with task/goal-grouped ledgers using a 4-part plain-language entry (*What changed*, *Why*, *Context + timestamp*, *Reversibility status*), filter chips, explicit failure states (*Failed*, *Retrying*, *Degraded/Fallback*, *Unknown — verify first*), and inline recovery controls rather than generic error toasts.
3. **Contextual ERP side panel & mobile morphing:** Effective inventory/ERP assistants avoid blank-canvas prompts by auto-reading the active record (book/title/store/invoice/order), displaying dynamic route-specific starter chips, staying beside desktop tables as a 30–40% right drawer, and morphing on phones (`<= 768px`) into a compact expandable bottom sheet that preserves context with the screen behind it.
4. **Live WebMCP spec drift (verified bug in repo):** W3C Web Machine Learning Community Group drafts (Chrome 149/150+) moved the namespace from `navigator.modelContext` to `document.modelContext`, replaced imperative `unregisterTool` with `AbortSignal` options on `registerTool(def, { signal })`, added `waitForToolsUntil(promise)` (Chrome 160), and standardized `readOnlyHint` / `consequentialHint` / `untrustedContentHint` annotations. `src/agent/webmcp.js` currently checks only `navigator.modelContext`.
5. **MCP `2025-11-25` Tasks & URL-mode Elicitation:** The `2025-11-25` MCP specification added **Tasks** (`working`, `input_required`, `completed`, `failed`, `cancelled`) for durable async tracking and **URL-mode Elicitation** for out-of-band approval flows — matching our existing journal states and in-app Agent HQ approval boundary. `src/agent/mcp-bridge.js` currently pins `2025-06-18` (keep `2025-06-18` negotiated for older clients).

## Global Constraints

- **Vanilla JS & zero new runtime dependencies:** Keep Vite as a thin bundler; lazy-load large views (`month-end-review.js` is 75 KB) so `npm run check:size` stays under the 85% precache budget in `vite.config.js`.
- **Publisher-only & opt-in preview:** Keep `lm-agent-enabled` opt-in; hide and clear all agent state, drawers, and header badges immediately on sign-out, Author view, or account switch.
- **No automatic writes:** Model, external MCP, and WebMCP tools remain strictly read or propose; every sensitive action retains separate explicit confirmation.
- **Folio design tokens only:** Zero raw hex/rgb colors or raw font names in `src/agent/desk.css`; use `--surface-card`, `--surface-page`, `--surface-overlay`, `--content-primary`, `--content-secondary`, `--border-default`, `--border-subtle`, `--green`/`--green-bg`, `--amber`/`--amber-bg`, `--red`/`--red-bg`, `--blue`/`--blue-bg`, `--gold`/`--gold-text`, `--font-mono`, `--r2`/`--r3`/`--r-pill`, `--dur-fast`/`--ease-standard`, `--folio-shadow-card`, `--folio-halo`, and `--mnav-h`.
- **Named breakpoints only:** Use `@media (max-width: 768px)` and `@media (max-width: 480px)` per `src/styles/system.css` so `npm run lint:tokens` passes.
- **No Google Sheet script changes required:** Do not modify `apps-script/Code.gs` or bump `v68` in this phase.
- **Test Profile isolation:** Never touch Firestore, Sheets, or external APIs when Test Profile is active.
- **Release hygiene:** Each task ships cleanly on a feature branch with tests, `npm run lint`, `npm run lint:contrast`, `npm run lint:tokens`, `npm run typecheck`, `npm run build`, and `npm run check:size`.

## Review Focus

1. **Inline field editor replacing `window.prompt()`:** Invalid numbers, negative stock/money values, empty strings, or switching books mid-edit must show an inline validation error without mutating sibling edits or clobbering newer records.
2. **Dual WebMCP namespaces (`document.modelContext` and `navigator.modelContext`):** When a browser exposes both, `register()` must attach to `document.modelContext` only (never register duplicate tools), and teardown must safely call `AbortController.abort()` even if the browser throws.
3. **Header pending badge on auth/role changes:** Switching to Author view, signing out, or going offline must clear the badge count, warning dot, and `aria-label` immediately so zero publisher counts remain in the DOM.
4. **Active Record Context Bridge with untrusted/missing data:** Missing DOM selectors, stale closed modals, or invisible/bidi control characters in a title/store/order label must be sanitized via `sanitizeImportedMessage` (or equivalent control stripping) and fall back cleanly to `{ bookTitle, routeLabel }`.
5. **Focus and draft preservation during background updates:** Receiving a new scheduled finding or sync event while a user has `<details>` open, is scrolled mid-queue, or is typing inside an inline expense/field editor must not close disclosures, wipe unsaved text, or steal focus.

---

### Task 1: Modernize WebMCP (`document.modelContext`) and MCP (`2025-11-25`) Protocol Alignment

**Files:**
- Modify: `src/agent/webmcp.js:1-220`
- Modify: `src/agent/mcp-bridge.js:23-38` (plus task/elicitation handlers in `handleRequest`)
- Test: `tests/agent-webmcp-spec.test.js` (Create)
- Test: `tests/agent-mcp-bridge.test.js` (Extend)

**Interfaces:**
- Produces in `src/agent/webmcp.js`:
  - `detectWebMcpCapability(docOrNav)` returning `{ available, reason, namespace: 'document' | 'navigator' | null, hasProvideContext, hasRegisterTool, hasWaitForToolsUntil }`
  - `createWebMcpAdapter({ bridge, enabled, isPublisher, document: doc, navigator: nav, getContext })` — prefers `doc.modelContext`, falls back to `nav.modelContext`, unregisters via `AbortController` signal passed to `registerTool(def, { signal })`, attaches `readOnlyHint`, `consequentialHint`, `untrustedContentHint` annotations, exposes `waitForReady(promise)` calling `ctx.waitForToolsUntil(promise)` when supported.
- Produces in `src/agent/mcp-bridge.js`:
  - `MCP_PROTOCOL_VERSION = '2025-11-25'` (with `'2025-06-18'`, `'2025-03-26'`, `'2024-11-05'` kept in `SUPPORTED_PROTOCOL_VERSIONS`)
  - `mapJournalStatusToMcpTask(status)` mapping `'Investigating' -> 'working'`, `'open' | 'unknown' | 'waiting' -> 'input_required'`, `'verified' | 'done' -> 'completed'`, `'failed' | 'blocked' -> 'failed'`, `'cancelled' -> 'cancelled'`
  - URL-mode elicitation payload helper `buildApprovalElicitation(agentHqUrl, summary)` returning `{ mode: 'url', url: agentHqUrl, message: summary }` on `prepareWork` / `proposeEdits` responses when negotiated version is `'2025-11-25'`, plus read-only `tasks/get` lookup against injected `getTask(taskId)`.

- [ ] **Step 1: Write failing tests in `tests/agent-webmcp-spec.test.js` and extend `tests/agent-mcp-bridge.test.js`**
  - Assert `document.modelContext` wins over `navigator.modelContext` when both exist (no double registration).
  - Assert `registerTool` receives `{ signal }` and `unregister()` aborts that signal without throwing if `abort()` or legacy teardown throws.
  - Assert `readOnlyHint`, `consequentialHint`, and `untrustedContentHint` are set on every registered tool (all write-capable hints remain `false` / propose-only).
  - Assert `waitForReady(p)` delegates to `document.modelContext.waitForToolsUntil(p)` when available and is a safe no-op otherwise.
  - Assert `mcp-bridge.js` negotiates `'2025-11-25'`, falls back to `'2025-06-18'`, returns `elicitation.mode === 'url'` pointing to `agentHqUrl` on staged proposals for `2025-11-25` clients, and handles `tasks/get` with scoped auth checks (`-32001` when unauthorized).
- [ ] **Step 2: Run tests to verify failure**
  - Run: `cmd.exe /c "npx vitest run tests/agent-webmcp-spec.test.js tests/agent-mcp-bridge.test.js"`
  - Expected: FAIL on missing `document.modelContext` preference, `signal` registration, `2025-11-25`, and `tasks/get`.
- [ ] **Step 3: Implement updates in `src/agent/webmcp.js` and `src/agent/mcp-bridge.js`**
  - Keep every existing credential check, redaction rule, idempotency check, and proposal-only invariant unchanged.
  - Ensure `document.modelContext` is probed safely in Node/SSR environments where `typeof document === 'undefined'`.
- [ ] **Step 4: Run tests to verify pass**
  - Run: `cmd.exe /c "npx vitest run tests/agent-webmcp-spec.test.js tests/agent-mcp-bridge.test.js"`
  - Expected: PASS (all existing + new assertions green).
- [ ] **Step 5: Commit**
  - `git add src/agent/webmcp.js src/agent/mcp-bridge.js tests/agent-webmcp-spec.test.js tests/agent-mcp-bridge.test.js`
  - `git commit -m "feat(agent): align WebMCP to document.modelContext and MCP 2025-11-25 tasks/elicitation"`

---

### Task 2: Folio-Native Agent UI Primitives & Responsive Token Stylesheet

**Files:**
- Create: `src/agent/ui-primitives.js`
- Modify: `src/agent/desk.css:1-160`
- Test: `tests/agent-ui-primitives.test.js` (Create)

**Interfaces:**
- Produces in `src/agent/ui-primitives.js` (all pure functions escaping text via `escapeHtml` from `../lib/html.js`):
  - `statusBadge(kind, customLabel)` returning semantic pill HTML with text + micro-icon glyph (`verified`, `ready`, `pending`, `unknown`, `blocked`, `failed`, `offline`, `degraded`, `cancelled`).
  - `permissionTierBadge(tier)` returning shape-coded risk marker (`read`, `draft`, `separate-confirm`, `locked`).
  - `humanizeFields(obj)` flattening an object into `{ label, value }[]` (formats booleans, dates, numbers, currency keys cleanly — never returns raw JSON).
  - `diffBlockHtml({ before, after, labelMap, currency })` rendering semantic before/after delta rows with strikethrough-old / bold-new styling.
  - `stepLedgerHtml(steps)` rendering a compact `<details class="ag-ledger">` showing `[{ name, status, durationMs, note }]`.
  - `emptyStateHtml(title, body, actionHtml = '')` rendering calm zero-state guidance.
- Produces CSS classes in `src/agent/desk.css`:
  - `.ag-badge`, `.ag-badge-ok`, `.ag-badge-warn`, `.ag-badge-bad`, `.ag-badge-info`, `.ag-badge-muted` (strictly using `--green`/`--green-bg`, `--amber`/`--amber-bg`, `--red`/`--red-bg`, `--blue`/`--blue-bg`, `--border-default`).
  - `.ag-diff`, `.ag-diff-row`, `.ag-diff-before`, `.ag-diff-after`
  - `.ag-trigger-count`, `.ag-trigger-dot` (header badge + warning dot for `unknown` outcomes)
  - `.ag-filter-bar`, `.ag-chip` (filter pills and dynamic drawer starter chips)
  - `.ag-drawer` morphing to bottom sheet (`inset: auto 0 0 0; width: 100%; max-height: 82dvh; border-radius: var(--r3) var(--r3) 0 0;`) inside `@media (max-width: 768px)` with `.ag-grab` handle bar and safe bottom padding.
  - Focus ring using `var(--folio-halo)` and motion using `var(--dur-fast) var(--ease-standard)` (automatically collapses under `prefers-reduced-motion`).

- [ ] **Step 1: Write failing tests in `tests/agent-ui-primitives.test.js`**
  - Assert `statusBadge` escapes custom labels, maps every status to an accessible icon + text label (never color alone).
  - Assert `diffBlockHtml` formats changed/added/removed fields without outputting `{` or `}` raw JSON braces and escapes `<script>` values.
  - Assert `stepLedgerHtml` displays step count, statuses, and duration in `ms`/`s`.
  - Assert `humanizeFields` converts camelCase keys to sentence-case labels and keeps currency values readable.
- [ ] **Step 2: Run test to verify failure**
  - Run: `cmd.exe /c "npx vitest run tests/agent-ui-primitives.test.js"`
  - Expected: FAIL (`Cannot find module '../src/agent/ui-primitives.js'`).
- [ ] **Step 3: Create `src/agent/ui-primitives.js` and rewrite `src/agent/desk.css` onto Folio tokens**
  - Replace `border-radius: 16px` with `var(--r3)`, raw `monospace` with `var(--font-mono)`, add `--folio-shadow-card` on cards, `--elev-4` on drawer, and `--dur-fast` / `--ease-standard` transitions.
  - Use only `@media (max-width: 768px)` / `@media (max-width: 480px)`.
- [ ] **Step 4: Run tests + contrast + token checks**
  - Run: `cmd.exe /c "npx vitest run tests/agent-ui-primitives.test.js && npm run lint:contrast && npm run lint:tokens"`
  - Expected: PASS with 0 contrast/token errors.
- [ ] **Step 5: Commit**
  - `git add src/agent/ui-primitives.js src/agent/desk.css tests/agent-ui-primitives.test.js`
  - `git commit -m "feat(agent): add Folio UI primitives, status badges, semantic diffs, and mobile bottom sheet"`

---

### Task 3: Split `desk.js` Monolith, Add Context-Aware Drawer & Replace `window.prompt()`

**Files:**
- Create: `src/agent/drawer.js`
- Create: `src/agent/views/approvals-view.js`
- Create: `src/agent/views/activity-view.js`
- Create: `src/agent/views/settings-view.js`
- Modify: `src/agent/desk.js` (keep `mount(app)` public contract unchanged; add focus/disclosure/draft preservation helper)
- Test: `tests/agent-drawer-context.test.js` (Create)
- Test: `tests/agent.test.js` (Verify all existing tests remain green; add inline-edit & filter tests)

**Interfaces:**
- Produces in `src/agent/drawer.js`:
  - `extractActiveRecordContext({ activeBook, books, activeTab, doc })` returning `{ subject, routeLabel, recordKind: 'book' | 'store' | 'invoice' | 'order' | null, recordLabel: string }` — strips invisible/bidi controls, ignores closed modals, falls back safely to book title + tab label.
  - `starterChipsForContext(ctx)` returning up to 4 concise route-specific one-tap starter prompts (e.g. on `shipping`: unpaid/pending shipments + postage reconciliation; on `consignment`: shelf count + quiet stores; on `pos`: today's register close; default: morning triage).
  - `renderDrawerHtml({ ctx, chips, recentStepLedgerHtml, areas, btn, esc })` — compact contextual sheet with grab handle, active-record header pill, starter chips, prompt input + voice/file attachment folded neatly into one action row, collapsible `More checks & drafts` `<details>`.
- Produces in `src/agent/views/approvals-view.js`:
  - `renderApprovalsView(vm)` — enforces **one primary action** (`Review next item` / `Run shop review`), tucks secondary launchers (`Log book expense`, `Plan linked changes`, `Preview bulk edits`, `Review receipts`) into a clean `Prepare` strip/disclosure, groups items into **Needs recovery** (`unknown` / `failed`), **Ready for review** (bundles, work, batches, findings), and **Open alerts**, renders `diffBlockHtml` instead of `JSON.stringify`, and renders an **inline field editor form** (with `inputmode="decimal"` for numeric fields and inline validation) replacing `window.prompt()`.
- Produces in `src/agent/views/activity-view.js`:
  - `renderActivityView(vm)` — adds filter chip bar (`all`, `needs-check`, `agent-approved`, `automations`, `failed`), groups entries by goal/task when linked, renders the 4-part entry (*What changed*, *Why*, *Context + time*, *Reversibility status*), and preserves exact button actions (`verify-op`, `retry-export`, `review-expense-op`, `undo`, `accept`, `cancel-task`, `resume`).
- Produces in `src/agent/views/settings-view.js`:
  - `renderSettingsView(vm)` — visual daily AI quota meter bar (using `--green` / `--amber` / `--red` fill tokens), Sheet check status card with explicit `v68` vs older-script note, schedule controls, and owner-only digest button.
- Focus-preserving render helper in `src/agent/desk.js`:
  - `patchView(container, html)` captures open `<details>` IDs/summaries, active input `id`/`name` + selection range, and scroll offset before writing HTML, then restores them if the user is still inside that view and `authorized()`.

- [ ] **Step 1: Write failing tests in `tests/agent-drawer-context.test.js`**
  - Test `extractActiveRecordContext` with book, store card, invoice modal, closed stale modal, missing DOM, and invisible/bidi characters in record titles.
  - Test `starterChipsForContext` returns route-appropriate chips and at most 4.
  - Test `renderApprovalsView` emits zero `JSON.stringify` brace dumps for proposal items and exposes inline editor form instead of `window.prompt`.
  - Test `renderActivityView` filters accurately across all 5 chips and renders the 4-part log entry.
- [ ] **Step 2: Run tests to verify failure**
  - Run: `cmd.exe /c "npx vitest run tests/agent-drawer-context.test.js"`
  - Expected: FAIL (`Cannot find module`).
- [ ] **Step 3: Implement `drawer.js`, `views/approvals-view.js`, `views/activity-view.js`, `views/settings-view.js`, and wire into `desk.js`**
  - Remove `window.prompt()` from `restage()` in `desk.js`; store `inlineEdit` state and validate inline before calling `runIntelTool('proposeEdits', ...)`, checking book ownership hasn't drifted.
  - Track `activityFilter` and `liveSteps` in `desk.js` so `stepLedgerHtml` updates live during `ask()` / `sync()` / `findings()`.
  - Wrap `draw()` DOM updates in `patchView(root, html)`.
  - Ensure `hide()` clears `inlineEdit`, `liveSteps`, and `activityFilter` on sign-out / role change.
- [ ] **Step 4: Run tests and lint**
  - Run: `cmd.exe /c "npx vitest run tests/agent-drawer-context.test.js tests/agent.test.js tests/number-inputmode.test.js && npm run lint"`
  - Expected: PASS with 0 errors.
- [ ] **Step 5: Commit**
  - `git add src/agent/drawer.js src/agent/views/ src/agent/desk.js tests/agent-drawer-context.test.js tests/agent.test.js`
  - `git commit -m "refactor(agent): split desk views, add context-aware drawer, and replace window.prompt with inline edits"`

---

### Task 4: Interactive Stock Planner & Lazy-Loaded Month-End Review Panels

**Files:**
- Create: `src/agent/views/stock-panel.js`
- Create: `src/agent/views/month-end-panel.js`
- Modify: `src/agent/desk.js` (wire `Stock plan` drawer/approval section + dynamic `import('./views/month-end-panel.js')` on demand)
- Test: `tests/agent-stock-panel.test.js` (Create)

**Interfaces:**
- Produces in `src/agent/views/stock-panel.js`:
  - `renderStockPlanPanel({ projection, replay, stockCase, bookTitle, currency })` rendering publisher-available vs author-held vs store shelves vs future arrivals, scenario comparison (`typical`, `seasonal`, `event`), option cards (`reducePack`, `retrieveCopies`, `orderReprint`) with landed cost by currency, sparse-history uncertainty range + clarifying question prompt, source links, and compact fair-replay summary (`missed shortages`, `false warnings`, `advance warning` vs legacy threshold).
- Produces in `src/agent/views/month-end-panel.js` (dynamically imported so `month-end-review.js` stays out of initial agent chunk):
  - `loadAndRenderMonthEndPanel({ context, runReviewFn })` rendering per-currency profit waterfall (never summing mixed currencies without an established historical rate), missing-evidence badges next to each conclusion, reconciliation status against manual shop reports, and source links.

- [ ] **Step 1: Write failing tests in `tests/agent-stock-panel.test.js`**
  - Assert `renderStockPlanPanel` keeps author-held copies distinct from available-to-pack stock, renders all 3 options with separate currency labels, surfaces sparse-history questions when history is thin, and escapes book/source labels.
  - Assert `month-end-panel.js` keeps CAD and USD totals separated when no historical FX rate exists and surfaces missing-evidence markers beside conclusions.
- [ ] **Step 2: Run test to verify failure**
  - Run: `cmd.exe /c "npx vitest run tests/agent-stock-panel.test.js"`
  - Expected: FAIL (`Cannot find module`).
- [ ] **Step 3: Implement `stock-panel.js`, `month-end-panel.js`, and lazy wiring in `desk.js`**
  - In `desk.js`, call `import('./views/month-end-panel.js')` only when the publisher clicks **Month-end review** so `scripts/check-bundle-size.mjs` sees zero growth in the main chunk.
  - Wire `stock-panel.js` inside the Fair Kit / Stock check section of `approvals-view.js` so `replayPastFairs` and `updateStockCase` are visible in the UI.
- [ ] **Step 4: Run tests + build + bundle size check**
  - Run: `cmd.exe /c "npx vitest run tests/agent-stock-panel.test.js tests/agent-stock-plan.test.js tests/agent-month-end.test.js && npm run build && npm run check:size"`
  - Expected: PASS and `check:size` reports all chunks under 85% budget.
- [ ] **Step 5: Commit**
  - `git add src/agent/views/stock-panel.js src/agent/views/month-end-panel.js src/agent/desk.js tests/agent-stock-panel.test.js`
  - `git commit -m "feat(agent): surface stock planner options and lazy-loaded month-end review panel"`

---

### Task 5: Header Status Badge & Calm Intelligence Workspace Coexistence

**Files:**
- Modify: `src/agent/desk.js` (`trigger` badge updates in `briefing()` and clearing in `hide()`, subtle return link to Intelligence chat/bulk tools)
- Modify: `src/agent/desk.css` (header badge count, warning dot for `unknown` outcomes, compact coexistence banner above `#intel-bulk`)
- Test: `tests/agent.test.js` (Extend)

**Interfaces:**
- Produces in `src/agent/desk.js`:
  - `updateTriggerBadge()` computing `pendingCount` (open batches + open work + open findings + recovery ops) and `hasUnknownOutcome` (`expenseStatus === 'unknown'`), updating `trigger.innerHTML` and `trigger.setAttribute('aria-label', ...)`. Cleared to `''` and hidden on `!authorized()`.
  - Compact toggle bar on non-`assistant` tabs: *"Looking for Intelligence chat or bulk editing?"* button switching directly back to `assistant` so users never wonder where those tools disappeared.

- [ ] **Step 1: Write failing test in `tests/agent.test.js`**
  - Assert header trigger displays pending count + warning dot when an `unknown` expense op exists.
  - Assert calling `hide()` when unauthorized clears badge HTML, warning dot, and private count from `aria-label`.
- [ ] **Step 2: Run test to verify failure**
  - Run: `cmd.exe /c "npx vitest run tests/agent.test.js"`
  - Expected: FAIL on missing trigger badge markup and aria-label.
- [ ] **Step 3: Implement badge + coexistence bar in `desk.js` and styles in `desk.css`**
  - Respect Folio single-accent rule: numeric badge uses neutral/ink-inverse or `--gold-bg`/`--gold-text`, and warning dot uses `--amber` + shape/icon (`!`). Never pulse/animate continuously.
  - Ensure mobile header grid (`grid-template-columns: 44px minmax(0, 1fr) auto repeat(4, 44px)`) stays crisp with badge tucked inside the `44px` tap target without clipping or overflowing.
- [ ] **Step 4: Run tests + contrast + token checks**
  - Run: `cmd.exe /c "npx vitest run tests/agent.test.js && npm run lint:contrast && npm run lint:tokens"`
  - Expected: PASS.
- [ ] **Step 5: Commit**
  - `git add src/agent/desk.js src/agent/desk.css tests/agent.test.js`
  - `git commit -m "feat(agent): add header pending badge, unknown-outcome dot, and Intelligence return link"`

---

### Task 6: Visual Screenshot Critique, Full Verification & Release-Gate Sign-Off

**Files:**
- Modify: Any spacing/wrapping issues caught in screenshot review (`src/agent/desk.css`, view modules)
- Update: `docs/superpowers/plans/2026-12-20-agentic-layer-phase3-ux-and-standards.md` (checkboxes / verification notes)

- [ ] **Step 1: Run full automated checks**
  - Run: `cmd.exe /c "npm test && npm run lint && npm run lint:contrast && npm run lint:tokens && npm run typecheck && npm run build && npm run check:size && npm run e2e"`
  - Expected: 0 failures, 0 lint errors, bundle within 85% budget.
- [ ] **Step 2: Capture desktop & phone screenshots in light and dark mode**
  - Run: `cmd.exe /c "npm run shots -- --only=intel,today"`
  - Inspect all PNGs for hierarchy, spacing, tap-target size (`>= 44px`), dark-mode contrast, mobile bottom-sheet ergonomics, badge clipping, and raw text wrapping. Fix any defects found and re-capture.
- [ ] **Step 3: Execute remaining Phase two release-gate checks (human-assisted where live accounts/emulators are required)**
  - Run Firestore rules emulator test verifying foreign/Author/signed-out users cannot read or write `agentDesks/{uid}/**`.
  - Verify Author view, signed-out visits, and switching accounts across two devices clear all agent drawers, counts, and private drafts.
  - Exercise Shippo / Canada Post / Chit Chats test-account timeout and temporary-record disclosures.
  - Paste & verify `v68` Google Sheet script (`public/gas-code.txt`) for owner-only digest and error reporting.
- [ ] **Step 4: Open PR and verify CI + GitHub Pages deploy**
  - Include `For you:` and `Try it:` plain-language notes in the PR body for the in-app **What's new** feed.
  - Keep the shop agent preview opt-in until every check in Step 3 is signed off.
