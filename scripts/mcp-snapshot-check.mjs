#!/usr/bin/env node
/**
 * mcp-snapshot-check.mjs — offline dry-run verifier for the external MCP bridge.
 *
 * Usage:
 *   node scripts/mcp-snapshot-check.mjs
 *   node scripts/mcp-snapshot-check.mjs --file path/to/backup.json
 *
 * Exits non-zero if any protocol, proposal-only, auth, or redaction invariant fails.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createMcpBridge, JSON_RPC_ERRORS, MCP_PROTOCOL_VERSION } from '../src/agent/mcp-bridge.js';
import { buildSampleShopFixture } from '../src/agent/month-end-review.js';

function parseArgs(argv) {
  const idx = argv.indexOf('--file');
  return {
    file: idx !== -1 && argv[idx + 1] ? path.resolve(argv[idx + 1]) : '',
  };
}

function loadSnapshot(filePath) {
  if (!filePath) {
    const sample = buildSampleShopFixture();
    return {
      books: sample.books,
      states: sample.states,
      today: '2026-11-30',
      input: { taxCenter: sample.taxCenter || {}, sync: sample.sync || { online: true, pending: 0, failed: false } },
      // Synthetic secret/PII canary to verify redaction removes it from every output.
      _canaryEmail: 'owner-secret@example.com',
      apiKey: 'AIzaSyTESTCANARYKEY1234567890abcdef',
    };
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(raw);
}

const args = parseArgs(process.argv.slice(2));
const snapshot = loadSnapshot(args.file);
const bridge = createMcpBridge({ mode: 'snapshot', snapshot });

const checkNoSecrets = (obj, label) => {
  const text = JSON.stringify(obj);
  assert(!/AIzaSy[0-9A-Za-z_-]{20,}/.test(text), `${label}: leaked Google API key`);
  assert(!/owner-secret@example\.com/i.test(text), `${label}: leaked canary email`);
};

const init = await bridge.handleRequest({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: MCP_PROTOCOL_VERSION, clientInfo: { name: 'snapshot-cli', version: '1.0' } },
});
assert.equal(init.result?.protocolVersion, MCP_PROTOCOL_VERSION, 'Expected 2025-11-25 negotiation');

const toolsRes = await bridge.handleRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
assert(Array.isArray(toolsRes.result?.tools) && toolsRes.result.tools.length > 0, 'Expected tools list');
checkNoSecrets(toolsRes, 'tools/list');

for (const uri of ['shop://catalog', 'shop://briefing', 'shop://attention', 'shop://policy']) {
  const res = await bridge.handleRequest({
    jsonrpc: '2.0',
    id: `res-${uri}`,
    method: 'resources/read',
    params: { uri },
  });
  assert(!res.error, `Resource ${uri} failed: ${res.error?.message}`);
  checkNoSecrets(res, `resources/read ${uri}`);
}

for (const name of ['morning-triage', 'month-close']) {
  const res = await bridge.handleRequest({
    jsonrpc: '2.0',
    id: `prompt-${name}`,
    method: 'prompts/get',
    params: { name },
  });
  assert(!res.error, `Prompt ${name} failed: ${res.error?.message}`);
  checkNoSecrets(res, `prompts/get ${name}`);
}

const inspectRes = await bridge.handleRequest({
  jsonrpc: '2.0',
  id: 3,
  method: 'tools/call',
  params: { name: 'inspectShop', arguments: { area: 'overview' } },
});
assert(!inspectRes.error, `inspectShop failed: ${inspectRes.error?.message}`);
checkNoSecrets(inspectRes, 'inspectShop');

const firstBookId = Object.keys(snapshot.books || {})[0];
if (firstBookId) {
  const proposeRes = await bridge.handleRequest({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: {
      name: 'proposeEdits',
      arguments: {
        idempotencyKey: 'cli-dry-run-1',
        summary: 'Dry-run list price proposal',
        edits: [{ target: 'book', id: firstBookId, field: 'listPrice', value: '28' }],
      },
    },
  });
  assert(!proposeRes.error, `proposeEdits failed: ${proposeRes.error?.message}`);
  const payload = proposeRes.result?.structuredContent;
  assert.equal(payload?.proposal?.origin, 'mcp-external', 'Proposal must carry mcp-external origin');
  assert.equal(payload?.proposal?.approved, false, 'Proposal must remain unapproved');
  assert.equal(payload?.proposal?.elicitation?.mode, 'url', 'Expected URL-mode elicitation on 2025-11-25');
  checkNoSecrets(proposeRes, 'proposeEdits');
}

const writeAttempt = await bridge.handleRequest({
  jsonrpc: '2.0',
  id: 5,
  method: 'tools/call',
  params: { name: 'deleteBook', arguments: { id: firstBookId || 'x' } },
});
assert.equal(writeAttempt.error?.code, JSON_RPC_ERRORS.FORBIDDEN, 'Write tool must be blocked');

const liveBridge = createMcpBridge({
  mode: 'live',
  snapshot,
  credentialValidator: () => ({ valid: false, revoked: true }),
});
const unauth = await liveBridge.handleRequest(
  { jsonrpc: '2.0', id: 6, method: 'tools/list' },
  { credential: 'revoked-token' },
);
assert.equal(unauth.error?.code, JSON_RPC_ERRORS.UNAUTHORIZED, 'Revoked credential must return -32001');

console.log(
  `mcp-snapshot-check: PASS (${args.file ? path.basename(args.file) : 'sample fixture'}, protocol ${MCP_PROTOCOL_VERSION}, ${toolsRes.result.tools.length} tools, 4 resources, 2 prompts, redaction + auth verified)`,
);
