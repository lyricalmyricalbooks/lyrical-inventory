# Phase Two · Step 3: Recheck Goals Against New Events — Implementation Plan

**Goal:** Add follow-up dates, coverage reporting, and full event reconciliation to saved goals; resume unfinished investigations from their last verified step; stop immediately on cancellation; fall back to local checks when a provider runs out of credits; and isolate imported message instructions from recipients and authority.

**Architecture:** Pure, DOM-/Firebase-free `src/agent/reconcile.js` exports `goalDue`, `normalizeGoal`, `reconcileWorkAgainstLive`, `dedupeFindings`, `buildCoverageReport`, `resumeInvestigation`, `isCreditExhaustedError`, `runWithLocalFallback`, and `sanitizeImportedMessage`. `src/agent/desk.js` wires these into the Goals form, `refresh()` reopen reconciliation, Approvals coverage header, and Activity cancel/resume controls.

**Spec:** User-supplied roadmap ("lyricalmyrical Inventory · Phase two", Workstream 3: "Recheck goals against new events").
