# Phase Two · Step 7: Add External Proposal Access — Implementation Plan

**Goal:** Expose a strictly read/propose-only standard MCP bridge (`2025-06-18`) usable against a redacted backup snapshot for offline validation or a scoped live credential validator, plus an opt-in experimental browser WebMCP adapter routed through the same boundary.

**Architecture:** Pure, DOM-/Firebase-free `src/agent/mcp-bridge.js` implements snapshot redaction (`redactSnapshotForMcp`), tool schema and annotation derivation (`deriveMcpTools`), resources (`shop://catalog`, `shop://briefing`, `shop://attention`, `shop://policy`), prompts (`morning-triage`, `fair-close`, `overdue-followup`, `month-close`), JSON-RPC 2.0 protocol error handling, credential enforcement on every call, direct-write blocking, and idempotent proposal staging stamped with `origin: 'mcp-external'`, `approved: false`, and an Agent HQ review link. `src/agent/webmcp.js` gates browser `navigator.modelContext` registration behind explicit publisher opt-in and capability detection, delegating every call through `mcp-bridge.js`.

**Spec:** User-supplied roadmap ("lyricalmyrical Inventory · Phase two", Workstream 7: "Add external proposal access").

## Pass Criteria Covered
1. `redactSnapshotForMcp(snapshot)` strips secrets, tokens, API keys, raw emails/phones/addresses, and mailbox bodies (plus inline PII/token patterns) without mutating the source snapshot.
2. `deriveMcpTools(registry)` emits JSON Schema tool definitions and MCP risk annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) while excluding direct-write and destructive tools.
3. Resources (`shop://catalog`, `shop://briefing`, `shop://attention`, `shop://policy`) and prompts (`morning-triage`, `fair-close`, `overdue-followup`, `month-close`) work cleanly in redacted snapshot mode.
4. Revoked, missing, or foreign credentials are rejected with JSON-RPC `-32001` on every call without leaking credential material; insufficient scopes are rejected with `-32003`.
5. Direct business-write tool calls are blocked with JSON-RPC `-32003`; malformed JSON, bad JSON-RPC version, unknown methods, and invalid params return `-32700`, `-32600`, `-32601`, and `-32602`.
6. Proposal staging deduplicates concurrent and repeated submissions by `idempotencyKey`, enforces `origin: 'mcp-external'` and `approved: false`, and returns an Agent HQ review link (`${appHqUrl}?proposal=${id}`).
7. Experimental `src/agent/webmcp.js` stays disabled without explicit publisher opt-in (`enabled === true` AND `isPublisher() === true`), reports `{ available: false, reason }` when unsupported, and routes every tool call through `mcp-bridge.js`.
