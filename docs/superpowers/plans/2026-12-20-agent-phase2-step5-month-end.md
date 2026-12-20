# Phase Two · Step 5: Prove a Complete Month-End Review — Implementation Plan

**Goal:** Deliver a deterministic, repeatable, multi-currency (CAD, USD, EUR) month-end review engine, manual-report reconciliation checker, publisher-only access guard, and operational metrics tracker — proving zero-drift accuracy, strict currency separation, unknown-cost honesty, and full source traceability across every shop area.

**Architecture:** Pure, DOM-/Firebase-free `src/agent/month-end-review.js` reuses `getBookCurrencyCode`, `normalizeCurrencyCode`, and `roundCents` from `src/lib/money.js`, `calcArtistEarnings` from `src/lib/earnings.js`, `invoiceAmountOwed` from `src/lib/invoice-payments.js`, and `expenseMissingReceipt` / `isGratuityExpense` from `src/lib/receipt-storage.js`. No existing screens, `desk.js`, `stock-plan.js`, `mcp-bridge.js`, or Apps Script files are modified so parallel Phase Two PRs stay conflict-free.

**Spec:** User-supplied roadmap ("lyricalmyrical Inventory · Phase two", Workstream 5: "Prove a complete month-end review").

## Exports in `src/agent/month-end-review.js`
- `requirePublisherReviewAccess(session, expectedPublisherUid)` — blocks signed-out sessions, author view, non-publisher roles, and account/session switches.
- `lookupHistoricalFxRate(fxRates, date, fromCur, toCur)` — matches only an exact ISO date and currency pair; never guesses, interpolates, or falls back to today's rate.
- `buildSampleShopFixture()` — repeatable CAD/USD/EUR shop with multiple authors, stores, conflicting records, missing receipts, missing FX rates, unknown postage, sales/POS, fairs, Stripe gross/fees/refunds/payouts, website & Big Cartel orders, subscriptions, customers, submissions, Open Call, backups, sync health, and independent hand-computed `manualReports`.
- `runMonthEndReview({ month, books, states, taxCenter, stripe, website, bigCartel, subscriptions, customers, submissions, openCall, sync, backups, fxRates, baseCurrency, session, expectedPublisherUid })` — traces profit through print costs, discounts, fees, postage, other expenses, returns, royalties, tax records, and outstanding balances; attaches `sources` and `missingEvidence` beside every section and currency conclusion.
- `reconcileMonthEndToManual(review, manualReports)` — compares per-currency totals and flags both numeric drift and unknown-vs-known mismatches.
- `createMetricsTracker()` — tracks completed work, corrections, duplicates prevented, unresolved tasks, provider usage (including local fallback calls), and measured time saved.

## Verification Criteria (`tests/agent-month-end.test.js`)
1. Sample shop reconciles exactly to manual shop reports across CAD, USD, and EUR with zero drift; injected numeric and unknown-vs-known drifts are caught.
2. Currencies remain strictly separated when no historical rate exists for a date/currency pair.
3. Unknown costs (postage, Stripe fees, print costs, untiered author royalties) stay `null` / `'unknown'`, never coerced to `0`.
4. Material numbers link to source record IDs, voided/gratuity rows are excluded, rent remains receipt-exempt, and `missingEvidence` sits beside conclusions.
5. Covers sales/POS, fairs, Stripe gross/fees/refunds/payouts/variance, website & Big Cartel reconciliation, subscriptions (duplicate & missing charges), customers (unique/repeat/follow-ups), store shelf discrepancies (never inferred as sales), submissions, Open Call, backups, and sync health.
6. Author view, signed-out, non-publisher, and account-switched sessions are blocked by `requirePublisherReviewAccess` and `runMonthEndReview`.
7. Metrics tracker records idempotent completions, corrections, idempotent duplicates prevented, unresolved/resolved tasks, provider usage, and measured time saved.
