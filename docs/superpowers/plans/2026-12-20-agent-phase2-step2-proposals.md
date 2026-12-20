# Phase Two · Step 2: Connect Proposals Across Screens — Implementation Plan

**Goal:** Extend the safe approval model from book expenses to bank decisions, consignment movements, sales, invoices, catalog changes, and author submissions — with live dependency recalculation, preserved invoice ownership/currency, field-specific edits, separate confirmations for sensitive actions, temporary carrier draft disclosures, and a 22-field Bank Check cleaner regression test.

**Architecture:** Pure, DOM-/Firebase-free `src/agent/proposal-graph.js` builds and recalculates cross-screen proposal graphs (before/after, sources, stock deltas per book, money deltas per currency, irreversibility notes, field-level conflict-safe corrections, separate sensitive confirmations, reversal previews). Pure `src/lib/carriers/quote-disclosure.js` declares which carrier quote requests create temporary remote records. `src/features/shipping.js` discloses temporary drafts before creating them, and `src/agent/desk.js` renders live interactive bundle review with toggle/postpone, field edits, and reversal preview.

**Spec:** User-supplied roadmap ("lyricalmyrical Inventory · Phase two", Workstream 2: "Connect proposals across screens") + research table rows on Bank Check 22-field cleaner, safe reversals, and per-action confirmations.

## Pass Criteria Covered
1. Deselecting or postponing a sale recalculates its dependent invoice (line items, subtotal, total, `bookIds`, skipped when empty).
2. Switching `activeBook` preserves every invoice's original `ownerBookId` and `currency`.
3. Correcting one field on a proposal leaves newer edits on other fields untouched and checks only the corrected field against live state.
4. Separate confirmation required for each `message`, `payment`, `refund`, `labelPurchase`, `labelVoid`, `manifest`, `deletion`, and `automationChange`.
5. Temporary carrier records disclosed before requesting a quote that creates one (Chit Chats unpaid draft, Shippo shipment/rate object; Canada Post Rating API 4.0.0 is stateless).
6. 22-field Bank Check cleaner (`cleanBankData` / `mergeBankData`) pinned with a behavioral regression test.
7. Locked bank reconciliation periods block `bankDecision` proposals; settled author records block `authorSubmission` approvals.
