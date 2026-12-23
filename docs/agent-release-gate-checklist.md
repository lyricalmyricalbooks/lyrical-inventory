# Shop Agent Release-Gate Checklist

The Shop Agent preview stays **opt-in and publisher-only** (`lm-agent-enabled`) until every item below is verified and signed off.

## 1. Security & Firestore Rules Boundary
- [x] Run the Cloud Firestore rules emulator suite and confirm foreign users, Author sessions, and signed-out clients cannot read or write `agentDesks/{uid}/**`. _22 Dec 2026: `scripts/agent-desk-rules.mjs`, all 21 checks passed._
- [x] Verify Author view toggle hides the header trigger, clears the pending badge and `aria-label`, closes any open drawer, clears `stockCaseMap`, and clears cached month-end/inline-edit state immediately. _22 Dec 2026: `tests/agent.test.js` (role change and hide) and `scripts/e2e/agent.mjs` passed; `stockCaseMap` and the month-end/inline-edit clearing were read in `hide()`._
- [x] Verify switching publisher accounts across two devices never displays the previous account's drafts, findings, or execution receipts. _23 Dec 2026: `scripts/e2e/agent.mjs` signs a second account in on the same made-up shop and back again; each saw only its own work. The records are kept per account on the device and in `agentDesks/{uid}`._
- [x] Verify zero secrets, API keys, mailbox text, or raw customer contact strings appear in `agentDesks` or MCP outputs (`node scripts/mcp-snapshot-check.mjs`). _22 Dec 2026: passed on its made-up shop._

## 2. Google Sheet Script (`v68`)
- [ ] Copy [gas-code.txt](../public/gas-code.txt) verbatim into Google Apps Script and redeploy as a Web App (`v68`).
- [ ] Confirm the connection card shows `v68` up to date (no out-of-date banner).
- [ ] Trigger a scheduled check twice and verify duplicate runs do not add repeat findings.
- [ ] Send a test owner-only email digest from **Agent HQ → Settings** and confirm it arrives solely at the publisher's Google address (separate send confirmation shown first).
- [ ] Simulate a scan/quota error and verify **Last check issue** surfaces clearly on the Settings card.

## 3. External Carrier & Offline Recovery Drills (Test Accounts Only)
- [ ] Shippo test account: confirm temporary-record disclosure appears before `POST /shipments/`, and simulate a timeout on `POST /transactions/` to verify **Check existing shipment** blocks blind repurchase.
- [ ] Chit Chats test account: confirm temporary-record disclosure appears before creating a new unpaid draft.
- [x] Book expense offline/conflict: verify two devices approving the same expense create one record, duplicate receipts flag once, and a failed Sheet export retries **only** the export. _23 Dec 2026: `tests/agent-expense-op.test.js`, all three on made-up records._
- [x] Locked bank period: confirm modifying an entry inside a reconciled/locked bank period is blocked. _23 Dec 2026: `tests/agent-expense-op.test.js` and `tests/agent-proposal-graph.test.js`._

## 4. Visual & Accessibility Pass (Light & Dark, Desktop & Phone)
- [x] Run `node scripts/phone-shots/agent-preview.mjs` and inspect every PNG across `light`/`dark` × `375px`/`1280px`. _23 Dec 2026: rebuilt on the real app; it also checks sideways scroll, button sizes, badges, focus and stillness. All passed after buttons under 44px were fixed._
- [x] Verify header badge states (`1`, `99+`, `99+` + `!`) do not overlap or clip inside the `44×44px` phone tap target. _23 Dec 2026: same script._
- [x] Verify mobile bottom-sheet drawer sits flush edge-to-edge (`max-width: none`) with comfortable safe-area bottom padding. _23 Dec 2026: same script._
- [ ] Verify `stock-panel` scenario and replay tables scroll horizontally inside `.ag-table-scroll` on `375px` phones without page-wide horizontal overflow.
- [ ] Verify keyboard focus halos (`:focus-visible`), reduced-motion collapse, touch targets (`>= 44px`), and mobile file input in a live publisher login.

## 5. Final Sign-Off Gate
- [ ] All items above passed with dates/initials recorded.
- [ ] Zero unauthorized writes, zero duplicate financial entries, and zero publisher-data leaks observed.
