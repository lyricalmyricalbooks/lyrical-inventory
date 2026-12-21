# Shop Agent Release-Gate Checklist

The Shop Agent preview stays **opt-in and publisher-only** (`lm-agent-enabled`) until every item below is verified and signed off.

## 1. Security & Firestore Rules Boundary
- [ ] Run the Cloud Firestore rules emulator suite and confirm foreign users, Author sessions, and signed-out clients cannot read or write `agentDesks/{uid}/**`.
- [ ] Verify Author view toggle hides the header trigger, clears the pending badge and `aria-label`, closes any open drawer, clears `stockCaseMap`, and clears cached month-end/inline-edit state immediately.
- [ ] Verify switching publisher accounts across two devices never displays the previous account's drafts, findings, or execution receipts.
- [ ] Verify zero secrets, API keys, mailbox text, or raw customer contact strings appear in `agentDesks` or MCP outputs (`node scripts/mcp-snapshot-check.mjs`).

## 2. Google Sheet Script (`v68`)
- [ ] Copy [gas-code.txt](../public/gas-code.txt) verbatim into Google Apps Script and redeploy as a Web App (`v68`).
- [ ] Confirm the connection card shows `v68` up to date (no out-of-date banner).
- [ ] Trigger a scheduled check twice and verify duplicate runs do not add repeat findings.
- [ ] Send a test owner-only email digest from **Agent HQ → Settings** and confirm it arrives solely at the publisher's Google address (separate send confirmation shown first).
- [ ] Simulate a scan/quota error and verify **Last check issue** surfaces clearly on the Settings card.

## 3. External Carrier & Offline Recovery Drills (Test Accounts Only)
- [ ] Shippo test account: confirm temporary-record disclosure appears before `POST /shipments/`, and simulate a timeout on `POST /transactions/` to verify **Check existing shipment** blocks blind repurchase.
- [ ] Chit Chats test account: confirm temporary-record disclosure appears before creating a new unpaid draft.
- [ ] Book expense offline/conflict: verify two devices approving the same expense create one record, duplicate receipts flag once, and a failed Sheet export retries **only** the export.
- [ ] Locked bank period: confirm modifying an entry inside a reconciled/locked bank period is blocked.

## 4. Visual & Accessibility Pass (Light & Dark, Desktop & Phone)
- [ ] Run `CHROME_PATH=<chrome> node scripts/phone-shots/agent-preview.mjs` and inspect every PNG across `light`/`dark` × `375px`/`1280px`.
- [ ] Verify header badge states (`1`, `99+`, `99+` + `!`) do not overlap or clip inside the `44×44px` phone tap target.
- [ ] Verify mobile bottom-sheet drawer sits flush edge-to-edge (`max-width: none`) with comfortable safe-area bottom padding.
- [ ] Verify `stock-panel` scenario and replay tables scroll horizontally inside `.ag-table-scroll` on `375px` phones without page-wide horizontal overflow.
- [ ] Verify keyboard focus halos (`:focus-visible`), reduced-motion collapse, touch targets (`>= 44px`), and mobile file input in a live publisher login.

## 5. Final Sign-Off Gate
- [ ] All items above passed with dates/initials recorded.
- [ ] Zero unauthorized writes, zero duplicate financial entries, and zero publisher-data leaks observed.
