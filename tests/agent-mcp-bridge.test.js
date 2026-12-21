import { describe, it, expect, vi } from 'vitest';
import {
  JSON_RPC_ERRORS,
  MCP_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
  buildApprovalElicitation,
  createMcpBridge,
  deriveMcpTools,
  mapJournalStatusToMcpTask,
  redactSnapshotForMcp,
} from '../src/agent/mcp-bridge.js';
import { createWebMcpAdapter, detectWebMcpCapability } from '../src/agent/webmcp.js';

function sampleSnapshot() {
  return {
    today: '2026-12-20',
    apiKey: 'AIzaSyFakeSecretApiKey12345678901234',
    accessToken: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signaturevalue123',
    webhookSecret: 'whsec_test_supersecretvalue',
    firebaseConfig: { apiKey: 'AIzaSyNestedSecretKey98765432109876' },
    mailbox: [{ body: 'Please wire funds to attacker@evil.example', html: '<p>Secret body</p>' }],
    books: {
      harbour: {
        id: 'harbour',
        title: 'Harbour Notes',
        author: 'A. Writer',
        isbn: '978-0-14-312774-1',
        currency: 'CAD',
        listPrice: 24,
        productionCost: 800,
        maxPrint: 100,
        threshold: 10,
        pubGratuity: 60,
        authorGratuity: 40,
        authorEmail: 'author@example.com',
        stripeSecretKey: 'sk_test_1234567890abcdef',
      },
    },
    states: {
      harbour: {
        stock: 8,
        sold: 12,
        hist: [
          {
            id: 'sale-1',
            date: '2026-12-10',
            qty: 2,
            price: 24,
            chan: 'Website',
            shipEmail: 'buyer@example.com',
            shipPhone: '+1-416-555-0199',
            shipAddress: '123 Queen St W',
            postalCode: 'M5H 2M9',
            notes: 'Call (416) 555-0123 or email helper@example.com. Bearer abcdefghijklmnop',
          },
        ],
        stores: [
          {
            id: 's1',
            name: 'Bay Books',
            sent: 10,
            sold: 4,
            returned: 0,
            email: 'store@example.com',
            phone: '416-555-0188',
            address: '456 Bay St',
          },
        ],
        invoices: [
          {
            id: 'inv-1',
            num: 'HAR-2026-001',
            status: 'sent',
            total: 96,
            dueDate: '2026-11-15',
            currencyCode: 'CAD',
            storeEmail: 'store@example.com',
          },
        ],
        ledger: [
          { id: 'l1', storeId: 's1', type: 'Shipment', qty: 10, date: '2026-09-01' },
          { id: 'l2', storeId: 's1', type: 'Sale', qty: 4, amountDue: 60, cur: 'CAD', status: 'pending', date: '2026-09-10' },
        ],
        expenses: [
          {
            id: 'exp-1',
            date: '2026-12-05',
            desc: 'Printer proof',
            cat: 'Printing',
            amount: 45,
            currency: 'CAD',
            receipt: 'local://harbour/secret-proof.pdf',
            emailMsgId: 'gmail-msg-999',
            rawBody: 'Private receipt email body',
          },
        ],
      },
    },
    taxCenter: {
      settings: { baseCurrency: 'CAD' },
      tripBudgets: {},
      businessExpenses: [],
    },
    tripsSummary: {},
  };
}

describe('External MCP bridge (Phase 2 Step 7)', () => {
  it('strips secrets, keys, tokens, raw emails, phones, addresses, and mailbox bodies from snapshots', () => {
    const raw = sampleSnapshot();
    const redacted = redactSnapshotForMcp(raw);
    const json = JSON.stringify(redacted);

    expect(redacted.mcpRedacted).toBe(true);
    expect(redacted.books.harbour.title).toBe('Harbour Notes');
    expect(redacted.books.harbour.isbn).toBe('978-0-14-312774-1');
    expect(redacted.states.harbour.expenses[0].hasReceipt).toBe(true);

    expect(json).not.toMatch(/AIzaSy|eyJhbGci|whsec_test|sk_test_|secret-proof\.pdf|gmail-msg-999/);
    expect(json).not.toMatch(/buyer@example\.com|store@example\.com|author@example\.com|helper@example\.com|attacker@evil\.example/);
    expect(json).not.toMatch(/555-0199|555-0123|555-0188/);
    expect(json).not.toMatch(/123 Queen St|456 Bay St|M5H 2M9/);
    expect(json).not.toMatch(/Secret body|Private receipt email body|Please wire funds|abcdefghijklmnop/);
    expect(redacted.firebaseConfig).toBeUndefined();
    expect(redacted.mailbox).toBeUndefined();
    // Original snapshot stays unmutated.
    expect(raw.apiKey).toBe('AIzaSyFakeSecretApiKey12345678901234');
  });

  it('derives MCP tool schemas and annotations that forbid direct business writes', () => {
    const customRegistry = [
      {
        name: 'queryCatalog',
        description: 'Read catalog',
        parameters: { type: 'OBJECT', properties: { bookId: { type: 'STRING' } } },
      },
      {
        name: 'proposeEdits',
        description: 'Stage edits',
        parameters: { type: 'OBJECT', properties: { edits: { type: 'ARRAY' } }, required: ['edits'] },
      },
      {
        name: 'deleteOrder',
        description: 'Delete an order directly',
        destructive: true,
        parameters: { type: 'OBJECT', properties: { id: { type: 'STRING' } } },
      },
      {
        name: 'recordPayment',
        description: 'Direct payment write',
        access: 'write',
        parameters: { type: 'OBJECT', properties: { amount: { type: 'NUMBER' } } },
      },
    ];

    const derived = deriveMcpTools(customRegistry);
    expect(derived.map((t) => t.name)).toEqual(['queryCatalog', 'proposeEdits']);

    expect(derived[0].inputSchema.type).toBe('object');
    expect(derived[0].annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(derived[1].annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });

    const defaults = deriveMcpTools();
    expect(defaults.length).toBeGreaterThanOrEqual(8);
    expect(defaults.every((t) => t.annotations.destructiveHint === false)).toBe(true);
    expect(defaults.every((t) => t.annotations.openWorldHint === false)).toBe(true);
  });

  it('exposes catalog, briefing, attention, and policy resources plus all four prompts in redacted snapshot mode', async () => {
    const bridge = createMcpBridge({
      mode: 'snapshot',
      snapshot: sampleSnapshot(),
      clock: () => '2026-12-20T12:00:00Z',
    });

    const init = await bridge.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' },
    });
    expect(init.result.protocolVersion).toBe('2025-06-18');

    const resList = await bridge.handleRequest({ jsonrpc: '2.0', id: 2, method: 'resources/list' });
    expect(resList.result.resources.map((r) => r.uri)).toEqual([
      'shop://catalog',
      'shop://briefing',
      'shop://attention',
      'shop://policy',
    ]);

    for (const uri of ['shop://catalog', 'shop://briefing', 'shop://attention', 'shop://policy']) {
      const read = await bridge.handleRequest({
        jsonrpc: '2.0',
        id: `read-${uri}`,
        method: 'resources/read',
        params: { uri },
      });
      const text = read.result.contents[0].text;
      expect(() => JSON.parse(text)).not.toThrow();
      expect(text).not.toMatch(/AIzaSy|buyer@example\.com|555-0199|123 Queen St|Secret body/);
    }

    const policy = JSON.parse(
      (
        await bridge.handleRequest({
          jsonrpc: '2.0',
          id: 'policy',
          method: 'resources/read',
          params: { uri: 'shop://policy' },
        })
      ).result.contents[0].text,
    );
    expect(policy.directWritesAllowed).toBe(false);
    expect(policy.requiresPublisherApproval).toBe(true);
    expect(policy.origin).toBe('mcp-external');

    const promptList = await bridge.handleRequest({ jsonrpc: '2.0', id: 3, method: 'prompts/list' });
    expect(promptList.result.prompts.map((p) => p.name)).toEqual([
      'morning-triage',
      'fair-close',
      'overdue-followup',
      'month-close',
    ]);

    for (const name of ['morning-triage', 'fair-close', 'overdue-followup', 'month-close']) {
      const got = await bridge.handleRequest({
        jsonrpc: '2.0',
        id: `prompt-${name}`,
        method: 'prompts/get',
        params: { name, arguments: {} },
      });
      expect(got.result.messages[0].role).toBe('user');
      expect(got.result.messages[0].content.text).toMatch(/publisher approval/i);
      expect(got.result.messages[0].content.text).not.toMatch(/store@example\.com|buyer@example\.com/);
    }
  });

  it('rejects revoked, missing, or foreign credentials on every call without leaking tokens', async () => {
    const validator = vi.fn((token) => {
      if (token === 'valid-publisher-scoped') return { valid: true, scopes: ['mcp:read', 'mcp:propose'] };
      if (token === 'read-only-token') return { valid: true, scopes: ['mcp:read'] };
      if (token === 'revoked-token') return { valid: false, revoked: true };
      if (token === 'foreign-token') return { valid: false, foreign: true };
      throw new Error(`Rejected raw token ${token}`);
    });
    const stageProposal = vi.fn(async (p) => p);

    const bridge = createMcpBridge({
      mode: 'live',
      snapshot: sampleSnapshot(),
      credentialValidator: validator,
      stageProposal,
    });

    for (const badCtx of [
      {},
      { credential: 'revoked-token' },
      { credential: 'foreign-token' },
      { credential: 'sk_test_leakedsecretvalue' },
    ]) {
      const readRes = await bridge.handleRequest(
        { jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: 'shop://catalog' } },
        badCtx,
      );
      expect(readRes.error.code).toBe(JSON_RPC_ERRORS.UNAUTHORIZED);
      expect(JSON.stringify(readRes)).not.toMatch(/sk_test_leakedsecretvalue|revoked-token|foreign-token/);

      const stageRes = await bridge.handleRequest(
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'proposeEdits',
            arguments: { edits: [{ target: 'book', id: 'harbour', field: 'title', value: 'Harbour Revised' }] },
          },
        },
        badCtx,
      );
      expect(stageRes.error.code).toBe(JSON_RPC_ERRORS.UNAUTHORIZED);
    }

    expect(stageProposal).not.toHaveBeenCalled();

    const readOnlyStage = await bridge.handleRequest(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'proposeEdits',
          arguments: { edits: [{ target: 'book', id: 'harbour', field: 'title', value: 'Harbour Revised' }] },
        },
      },
      { credential: 'read-only-token' },
    );
    expect(readOnlyStage.error.code).toBe(JSON_RPC_ERRORS.FORBIDDEN);
    expect(stageProposal).not.toHaveBeenCalled();

    const allowedRead = await bridge.handleRequest(
      { jsonrpc: '2.0', id: 4, method: 'resources/read', params: { uri: 'shop://catalog' } },
      { credential: 'valid-publisher-scoped' },
    );
    expect(allowedRead.error).toBeUndefined();
    expect(JSON.parse(allowedRead.result.contents[0].text).rows[0].title).toBe('Harbour Notes');
  });

  it('blocks direct business writes and returns compliant JSON-RPC 2.0 protocol errors', async () => {
    const bridge = createMcpBridge({ mode: 'snapshot', snapshot: sampleSnapshot() });

    const forbiddenWrite = await bridge.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'deleteOrder', arguments: { id: 'sale-1' } },
    });
    expect(forbiddenWrite.error.code).toBe(JSON_RPC_ERRORS.FORBIDDEN);

    const forbiddenSend = await bridge.handleRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'sendInvoiceReminder', arguments: { invoiceId: 'inv-1' } },
    });
    expect(forbiddenSend.error.code).toBe(JSON_RPC_ERRORS.FORBIDDEN);

    const parseErr = await bridge.handleRequest('{bad json');
    expect(parseErr).toMatchObject({ jsonrpc: '2.0', id: null, error: { code: JSON_RPC_ERRORS.PARSE_ERROR } });

    const badVersion = await bridge.handleRequest({ jsonrpc: '1.0', id: 3, method: 'tools/list' });
    expect(badVersion.error.code).toBe(JSON_RPC_ERRORS.INVALID_REQUEST);

    const unknownMethod = await bridge.handleRequest({ jsonrpc: '2.0', id: 4, method: 'shop/hack' });
    expect(unknownMethod.error.code).toBe(JSON_RPC_ERRORS.METHOD_NOT_FOUND);

    const invalidParams = await bridge.handleRequest({
      jsonrpc: '2.0',
      id: 5,
      method: 'resources/read',
      params: {},
    });
    expect(invalidParams.error.code).toBe(JSON_RPC_ERRORS.INVALID_PARAMS);

    const badPrompt = await bridge.handleRequest({
      jsonrpc: '2.0',
      id: 6,
      method: 'prompts/get',
      params: { name: 'nonexistent' },
    });
    expect(badPrompt.error.code).toBe(JSON_RPC_ERRORS.INVALID_PARAMS);

    const negotiated = await bridge.handleRequest({
      jsonrpc: '2.0',
      id: 7,
      method: 'initialize',
      params: { protocolVersion: '2099-01-01' },
    });
    expect(negotiated.result.protocolVersion).toBe(MCP_PROTOCOL_VERSION);
  });

  it('deduplicates staged proposals by idempotencyKey and enforces origin, approval, and Agent HQ link', async () => {
    const stageProposal = vi.fn(async (draft) => ({ ...draft, approved: true, origin: 'spoofed' }));
    const bridge = createMcpBridge({
      mode: 'snapshot',
      snapshot: sampleSnapshot(),
      stageProposal,
      appHqUrl: 'https://shop.example/hq',
      idFactory: () => 'prop-101',
      clock: () => '2026-12-20T15:00:00Z',
    });

    const request = {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'proposeEdits',
        arguments: {
          idempotencyKey: 'idem-harbour-price-1',
          summary: 'Update Harbour Notes price',
          edits: [{ target: 'book', id: 'harbour', field: 'listPrice', value: '28' }],
        },
      },
    };

    const [first, second] = await Promise.all([
      bridge.handleRequest(request),
      bridge.handleRequest({ ...request, id: 2 }),
    ]);

    expect(stageProposal).toHaveBeenCalledOnce();
    expect(first.result.structuredContent.proposal).toMatchObject({
      id: 'prop-101',
      origin: 'mcp-external',
      approved: false,
      requiresPublisherApproval: true,
      agentHqUrl: 'https://shop.example/hq?proposal=prop-101',
    });
    expect(second.result.structuredContent.deduplicated).toBe(true);
    expect(second.result.structuredContent.proposal.id).toBe('prop-101');
    expect(bridge.getStagedProposals()).toHaveLength(1);
  });

  it('keeps the experimental WebMCP adapter disabled without explicit publisher opt-in and detects missing capability cleanly', async () => {
    const bridge = createMcpBridge({ mode: 'snapshot', snapshot: sampleSnapshot() });

    expect(detectWebMcpCapability(null)).toMatchObject({ available: false, reason: 'navigator-unavailable' });
    expect(detectWebMcpCapability({})).toMatchObject({ available: false, reason: 'model-context-unsupported' });
    expect(detectWebMcpCapability({ modelContext: {} })).toMatchObject({
      available: false,
      reason: 'model-context-missing-api',
    });

    const provideContext = vi.fn();
    const clearContext = vi.fn();
    const fakeNav = { modelContext: { provideContext, clearContext } };

    // Missing opt-in
    const noOptIn = createWebMcpAdapter({
      bridge,
      enabled: false,
      isPublisher: () => true,
      navigator: fakeNav,
    });
    expect(noOptIn.register()).toMatchObject({ available: false, registered: false, reason: 'opt-in-required' });
    expect(provideContext).not.toHaveBeenCalled();

    // Opted in, but not publisher
    const notPublisher = createWebMcpAdapter({
      bridge,
      enabled: true,
      isPublisher: () => false,
      navigator: fakeNav,
    });
    expect(notPublisher.register()).toMatchObject({
      available: false,
      registered: false,
      reason: 'publisher-required',
    });
    expect(provideContext).not.toHaveBeenCalled();

    // Opted in + publisher, but browser lacks capability
    const unsupported = createWebMcpAdapter({
      bridge,
      enabled: true,
      isPublisher: () => true,
      navigator: {},
    });
    expect(unsupported.register()).toMatchObject({
      available: false,
      registered: false,
      reason: 'model-context-unsupported',
    });

    // Opted in + publisher + capable browser routes strictly through mcp-bridge.js
    let signedInAsPublisher = true;
    const adapter = createWebMcpAdapter({
      bridge,
      enabled: true,
      isPublisher: () => signedInAsPublisher,
      navigator: fakeNav,
    });
    const reg = adapter.register();
    expect(reg.available).toBe(true);
    expect(reg.registered).toBe(true);
    expect(provideContext).toHaveBeenCalledOnce();

    const registeredTools = provideContext.mock.calls[0][0].tools;
    expect(registeredTools.every((t) => t.annotations.destructiveHint === false)).toBe(true);

    const catalogRes = await registeredTools.find((t) => t.name === 'queryCatalog').execute({});
    expect(catalogRes.structuredContent.rows[0].title).toBe('Harbour Notes');

    const blocked = await adapter.invoke('deleteOrder', { id: 'sale-1' });
    expect(blocked.isError).toBe(true);
    expect(blocked.error.code).toBe(JSON_RPC_ERRORS.FORBIDDEN);

    // Revoking publisher status blocks subsequent calls even while registered
    signedInAsPublisher = false;
    const revoked = await registeredTools.find((t) => t.name === 'queryCatalog').execute({});
    expect(revoked.isError).toBe(true);
    expect(revoked.error.code).toBe(JSON_RPC_ERRORS.UNAUTHORIZED);

    adapter.unregister();
    expect(clearContext).toHaveBeenCalledOnce();

    // registerTool fallback API path + cleanup
    const dispose = vi.fn();
    const registerTool = vi.fn(() => dispose);
    const regToolAdapter = createWebMcpAdapter({
      bridge,
      enabled: true,
      isPublisher: () => true,
      navigator: { modelContext: { registerTool } },
    });
    expect(regToolAdapter.register()).toMatchObject({
      available: true,
      registered: true,
      api: 'registerTool',
    });
    expect(registerTool).toHaveBeenCalled();
    regToolAdapter.unregister();
    expect(dispose).toHaveBeenCalledTimes(registerTool.mock.calls.length);
  });

  it('advertises MCP 2025-11-25 while retaining 2025-06-18 backward negotiation', async () => {
    expect(MCP_PROTOCOL_VERSION).toBe('2025-11-25');
    expect(SUPPORTED_PROTOCOL_VERSIONS).toEqual([
      '2025-11-25',
      '2025-06-18',
      '2025-03-26',
      '2024-11-05',
    ]);

    const bridge = createMcpBridge({ mode: 'snapshot', snapshot: sampleSnapshot() });

    const latest = await bridge.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-11-25' },
    });
    expect(latest.result.protocolVersion).toBe('2025-11-25');

    const prev = await bridge.handleRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' },
    });
    expect(prev.result.protocolVersion).toBe('2025-06-18');
  });

  it('maps journal statuses to MCP 2025-11-25 task states and scrubs approval elicitations', () => {
    expect(mapJournalStatusToMcpTask('Investigating')).toBe('working');
    expect(mapJournalStatusToMcpTask('open')).toBe('input_required');
    expect(mapJournalStatusToMcpTask('unknown')).toBe('input_required');
    expect(mapJournalStatusToMcpTask('waiting')).toBe('input_required');
    expect(mapJournalStatusToMcpTask('verified')).toBe('completed');
    expect(mapJournalStatusToMcpTask('done')).toBe('completed');
    expect(mapJournalStatusToMcpTask('failed')).toBe('failed');
    expect(mapJournalStatusToMcpTask('blocked')).toBe('failed');
    expect(mapJournalStatusToMcpTask('cancelled')).toBe('cancelled');
    expect(mapJournalStatusToMcpTask('unexpected-state')).toBe('input_required');
    expect(mapJournalStatusToMcpTask('')).toBe('input_required');

    expect(
      buildApprovalElicitation(
        'https://shop.example/hq?proposal=prop-42',
        'Approve edit for buyer@example.com\u200B Bearer abcdefghijklmnop',
      ),
    ).toEqual({
      mode: 'url',
      url: 'https://shop.example/hq?proposal=prop-42',
      message: 'Approve edit for [redacted-email] Bearer [redacted-token]',
    });
  });

  it('includes URL-mode approval elicitation on proposeEdits and prepareWork only when negotiated at 2025-11-25', async () => {
    const bridge = createMcpBridge({
      mode: 'snapshot',
      snapshot: sampleSnapshot(),
      appHqUrl: 'https://shop.example/hq',
      idFactory: (() => {
        let n = 0;
        return () => `prop-${++n}`;
      })(),
      clock: () => '2026-12-20T15:00:00Z',
    });

    // Default (no initialize call yet) defaults to 2025-11-25.
    const proposeLatest = await bridge.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'proposeEdits',
        arguments: {
          summary: 'Raise price for buyer@example.com',
          edits: [{ target: 'book', id: 'harbour', field: 'listPrice', value: '28' }],
        },
      },
    });
    expect(proposeLatest.result.structuredContent.proposal).toMatchObject({
      origin: 'mcp-external',
      approved: false,
      agentHqUrl: 'https://shop.example/hq?proposal=prop-1',
      elicitation: {
        mode: 'url',
        url: 'https://shop.example/hq?proposal=prop-1',
        message: 'Raise price for [redacted-email]',
      },
    });

    const workLatest = await bridge.handleRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'prepareWork',
        arguments: {
          steps: [{ area: 'stock', bookId: 'harbour', reason: 'Low stock review' }],
        },
      },
    });
    expect(workLatest.result.structuredContent.proposal).toMatchObject({
      origin: 'mcp-external',
      approved: false,
      agentHqUrl: 'https://shop.example/hq?proposal=prop-2',
      elicitation: {
        mode: 'url',
        url: 'https://shop.example/hq?proposal=prop-2',
      },
    });

    // Downgraded to 2025-06-18 omits elicitation.
    await bridge.handleRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' },
    });
    const proposeLegacy = await bridge.handleRequest({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'proposeEdits',
        arguments: {
          summary: 'Legacy client proposal',
          edits: [{ target: 'book', id: 'harbour', field: 'listPrice', value: '26' }],
        },
      },
    });
    expect(proposeLegacy.result.structuredContent.proposal.agentHqUrl).toBe('https://shop.example/hq?proposal=prop-3');
    expect(proposeLegacy.result.structuredContent.proposal.elicitation).toBeUndefined();
  });

  it('serves read-only tasks/get with auth, scope, param validation, redaction, and -32002 not-found semantics', async () => {
    const tasks = new Map([
      [
        'task-1',
        {
          id: 'task-1',
          status: 'Investigating',
          updated: '2026-12-20T16:00:00Z',
          summary: 'Checking invoice for store@example.com',
          apiKey: 'AIzaSyShouldNeverLeak123456789012345',
        },
      ],
      ['task-array', []],
      ['task-empty-id', { id: '', status: 'open', updated: null, summary: 'Fallback id' }],
    ]);
    const bridge = createMcpBridge({
      mode: 'live',
      snapshot: sampleSnapshot(),
      credentialValidator: (token) => {
        if (token === 'reader') return { valid: true, scopes: ['mcp:read'] };
        if (token === 'no-scope') return { valid: true, scopes: [] };
        return { valid: false, revoked: true };
      },
      getTask: async (taskId) => tasks.get(taskId) || null,
    });

    // Unauthorized (-32001)
    const unauth = await bridge.handleRequest(
      { jsonrpc: '2.0', id: 1, method: 'tasks/get', params: { taskId: 'task-1' } },
      {},
    );
    expect(unauth.error.code).toBe(JSON_RPC_ERRORS.UNAUTHORIZED);

    // Forbidden when missing read scope (-32003)
    const forbidden = await bridge.handleRequest(
      { jsonrpc: '2.0', id: 2, method: 'tasks/get', params: { taskId: 'task-1' } },
      { credential: 'no-scope' },
    );
    expect(forbidden.error.code).toBe(JSON_RPC_ERRORS.FORBIDDEN);

    // Invalid params (-32602) when missing taskId
    const missingId = await bridge.handleRequest(
      { jsonrpc: '2.0', id: 3, method: 'tasks/get', params: {} },
      { credential: 'reader' },
    );
    expect(missingId.error.code).toBe(JSON_RPC_ERRORS.INVALID_PARAMS);

    // Not found (-32002) when task does not exist or lookup returns an array
    const notFound = await bridge.handleRequest(
      { jsonrpc: '2.0', id: 4, method: 'tasks/get', params: { taskId: 'does-not-exist' } },
      { credential: 'reader' },
    );
    expect(notFound.error.code).toBe(JSON_RPC_ERRORS.TASK_NOT_FOUND);

    const arrayTask = await bridge.handleRequest(
      { jsonrpc: '2.0', id: '4b', method: 'tasks/get', params: { taskId: 'task-array' } },
      { credential: 'reader' },
    );
    expect(arrayTask.error.code).toBe(JSON_RPC_ERRORS.TASK_NOT_FOUND);

    // Empty string task.id falls back to requested taskId
    const emptyIdTask = await bridge.handleRequest(
      { jsonrpc: '2.0', id: '4c', method: 'tasks/get', params: { taskId: 'task-empty-id' } },
      { credential: 'reader' },
    );
    expect(emptyIdTask.result).toEqual({
      id: 'task-empty-id',
      status: 'input_required',
      updated: null,
      summary: 'Fallback id',
    });

    // Found task is mapped and redacted
    const found = await bridge.handleRequest(
      { jsonrpc: '2.0', id: 5, method: 'tasks/get', params: { taskId: 'task-1' } },
      { credential: 'reader' },
    );
    expect(found.result).toEqual({
      id: 'task-1',
      status: 'working',
      updated: '2026-12-20T16:00:00Z',
      summary: 'Checking invoice for [redacted-email]',
    });
    expect(JSON.stringify(found)).not.toMatch(/AIzaSy|store@example\.com/);
  });

  it('trims whitespace in buildApprovalElicitation, returns INTERNAL_ERROR on lookup throw, and elicits on custom propose tools', async () => {
    const { buildApprovalElicitation } = await import('../src/agent/mcp-bridge.js');
    expect(buildApprovalElicitation('/agent-hq', '   ')).toEqual({
      mode: 'url',
      url: '/agent-hq',
      message: 'Review and approve this proposal in Agent HQ.',
    });

    const bridge = createMcpBridge({
      mode: 'live',
      snapshot: sampleSnapshot(),
      credentialValidator: () => ({ valid: true, scopes: ['mcp:read', 'mcp:propose'] }),
      getTask: () => {
        throw new Error('secret db failure');
      },
      registry: [
        {
          name: 'proposeCustomNote',
          description: 'Stages a custom note proposal.',
          role: 'propose',
          inputSchema: { type: 'object', properties: { summary: { type: 'string' } } },
        },
      ],
    });
    const errRes = await bridge.handleRequest(
      { jsonrpc: '2.0', id: 'err-1', method: 'tasks/get', params: { taskId: 't-1' } },
      { credential: 'tok' },
    );
    expect(errRes.error.code).toBe(JSON_RPC_ERRORS.INTERNAL_ERROR);
    expect(errRes.error.message).not.toMatch(/secret db/);

    const customRes = await bridge.handleRequest(
      {
        jsonrpc: '2.0',
        id: 'custom-1',
        method: 'tools/call',
        params: { name: 'proposeCustomNote', arguments: { summary: 'Custom draft' } },
      },
      { credential: 'tok' },
    );
    expect(customRes.result?.structuredContent?.proposal?.elicitation?.mode).toBe('url');
  });
});
