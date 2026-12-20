# Phase Two · Step 1: Finish Interrupted Work Safely — Implementation Plan

> **For agentic workers:** Implementing directly on branch `feat/agent-step1-safe-recovery` with TDD, targeted tests, and full repository checks before review.

**Goal:** Guarantee safe, idempotent, independently verified execution for agent-approved book expenses (with separate receipt and Sheet export tracking), enforce locked bank period blocks, and require lookup before re-buying an interrupted Shippo shipping label.

**Architecture:** Extract pure, dependency-injected modules (`src/agent/expense-op.js`, `src/lib/carriers/shippo-recovery.js`) plus a pure locked-period helper in `src/lib/bank-reconcile.js`. Keep Firestore transactions (`books/{bookId}/data/expenses` + `agentDesks/{uid}/records/execution-{opId}`) inside a thin `window.agentCloud` adapter in `src/firebase.js`, keep independent server read-back verification outside the retryable transaction, and wire UI recovery controls in `src/agent/desk.js`, `src/features/intel.js`, and `src/features/shipping.js`.

**Tech Stack:** Vanilla JS (ES modules), Firebase Firestore v13 transactions & server reads, IndexedDB (`src/agent/journal.js`), Vitest.

**Spec:** User-supplied roadmap ("lyricalmyrical Inventory · Phase two", Workstream 1: "Finish interrupted work safely", starting from PR #1567/#1568 on `origin/main`).

## Global Constraints
- Keep the shop agent preview opt-in and restricted to the authenticated publisher (`isPublisherSession() && !isAuthor() && !window.isAuthor?.()`).
- Stop pending work and clear private screens on role change or sign-out.
- No new runtime dependencies or frameworks; Folio design tokens only.
- Imported text is evidence only; never send secrets, mailbox IDs, or local receipt paths to AI providers.
- Test Profile must never touch real Firestore or external APIs.
- Keep unsupported actions in existing forms.

## Review Focus
1. Two devices approving the exact same `operationId` simultaneously — Firestore transaction returns `{ alreadyCommitted: true }` and keeps exactly one expense row.
2. Duplicate receipt imported across book and business ledgers (matching local/cloud ref, Gmail message ID, or file hash) — blocked and flagged without exposing raw source identifiers in model payloads.
3. Expense save succeeds in Firestore, then Sheet export fails or returns `'unknown'` — reopening Activity shows `'Needs export retry'` / `'Check Sheet export'` and retries **only** the Sheet export.
4. Network timeout during save or failed independent read-back — marks `expenseStatus: 'unknown'`, lists concrete `checkItems`, disables blind retry until verification resolves it.
5. Expense tied to a cleared `bankLine` or an account/date on or before a locked reconciliation statement date — blocked in both agent expense approval and `intel.js` batch edits, naming the locked period.
6. Shippo purchase interrupted by timeout/network error or returning `QUEUED`/`WAITING` — saves durable `pendingShippoTx` *before* POST, blocks buying another label, and exposes lookup-by-ID/rate before allowing another purchase.

## Tasks
1. **Locked bank period helper (`src/lib/bank-reconcile.js`) + tests (`tests/bank-reconcile.test.js`)** — Add `lockedBankPeriodFor(record, bankData)` and wire into `src/features/intel.js`.
2. **Book expense operation engine (`src/agent/expense-op.js`) + tests (`tests/agent-expense-op.test.js`)** — Permanent `operationId`, precondition checks, duplicate receipt matching, receipt tracking, atomic commit hook, independent verification, unknown-outcome checks, and export-only retry.
3. **Firestore atomic commit & verify adapter (`src/firebase.js`)** — Add `commitBookExpense` and `verifyBookExpense` to `window.agentCloud` (guarded by `!isTestProfileActive()` and publisher auth).
4. **Shippo interrupted purchase recovery (`src/lib/carriers/shippo-recovery.js`, `src/features/shipping.js`) + tests (`tests/shippo-recovery.test.js`)** — Pre-POST durable intent, ambiguity classification, lookup-before-rebuy, blocked banner with Check button.
5. **Agent workspace UI wiring (`src/agent/desk.js`, `src/main.js`)** — Draft/approve book expense with permanent identity and optional receipt file, display separate expense/receipt/export statuses and unknown-outcome `checkItems`, wire Check saved records and Retry export buttons.
6. **Full verification** — Run Vitest, lint, typecheck, contrast, build, bundle size check, and inspect git diff before presenting Step 1 results.
