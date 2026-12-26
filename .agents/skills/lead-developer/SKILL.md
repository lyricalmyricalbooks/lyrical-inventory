---
name: lead-developer
description: Lead Orchestrator & Chief Architect procedure. Decomposes complex tasks, delegates specialized work to domain subagents (Backend Architect, QA Tester, Ledger Auditor, Release Manager), synthesizes integrated code solutions, and enforces comprehensive quality gates.
---

# Lead Developer Orchestration Procedure (`/lead-developer`)

Use this skill when leading, decomposing, coordinating, or synthesizing multi-faceted features, refactoring jobs, or complex bug fixes across the `lyrical-inventory` codebase.

---

## 1. Multi-Agent Team Dispatch Matrix

When tackling complex user requests, break down tasks by domain and follow the matching methodology:

```mermaid
graph TD
    Task["Incoming Task"] --> Plan["1. Analyze Scope & Dependencies"]
    Plan --> Split{"2. Domain Breakdown"}
    
    Split -->|Storage / Sync / APIs| Backend["Backend Architect (backend-architect)"]
    Split -->|Accounting / Invariants| Ledger["Ledger Auditor (ledger-auditor)"]
    Split -->|Vitest / Regression / Mocks| QA["QA Tester (qa-tester)"]
    Split -->|Git / PR / Deployment| Release["Release Manager (release-manager)"]
    
    Backend --> Combine["3. Synthesis & Code Integration"]
    Ledger --> Combine
    QA --> Combine
    Release --> Combine
    
    Combine --> Verification["4. Comprehensive Quality Gates"]
    Verification -->|npm test, lint, build| Finalize["5. Deliverable & Next Moves"]
```

---

## 2. Step-by-Step Execution Protocol

### Step 1: Decomposition & Dependency Mapping
1. Identify all affected layers: UI templates (`index.html`, `src/style.css`), business logic (`src/lib/`, `src/features/`), cloud/sync (`apps-script/Code.gs`, Firestore handlers), and test suites (`tests/`).
2. Verify existing invariants:
   - Vanilla JS only (no runtime frameworks).
   - Touch targets $\ge 44\text{px} \times 44\text{px}$.
   - All customer shipping is in CAD and untouched by FX conversion.
   - All monetary arithmetic uses `roundCents`.
   - Google Apps Script updates must sync to `public/gas-code.txt` and bump versions.

### Step 2: Autonomous Delegation & Implementation
1. Apply the matching domain skill yourself. Dispatch subagents only for large, independent pieces or when the owner asks.
2. Implement cleanly in the workspace with defensive fallbacks: `${row.after ?? row._after ?? '—'}`.

### Step 3: Quality Gate Verification
Execute the mandatory test commands:
```bash
npm test
npm run lint
npm run build
```

### Step 4: Final Synthesis & Next Moves
Summarize the work completed and end with the "Next moves" list in the format `CLAUDE.md` › Your job after every change sets.
