import { describe, it, expect, vi } from 'vitest';
import { createMcpBridge } from '../src/agent/mcp-bridge.js';
import { createWebMcpAdapter, detectWebMcpCapability } from '../src/agent/webmcp.js';

function sampleSnapshot() {
  return {
    today: '2026-12-20',
    books: {
      harbour: {
        id: 'harbour',
        title: 'Harbour Notes',
        currency: 'CAD',
        listPrice: 24,
        productionCost: 800,
        maxPrint: 100,
        threshold: 10,
      },
    },
    states: {
      harbour: {
        stock: 8,
        sold: 12,
        hist: [],
        stores: [],
        invoices: [],
        ledger: [],
        expenses: [],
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

describe('WebMCP spec alignment (document.modelContext)', () => {
  it('reports namespace and hasWaitForToolsUntil from detectWebMcpCapability', () => {
    expect(detectWebMcpCapability(null)).toEqual({
      available: false,
      reason: 'navigator-unavailable',
      namespace: null,
      hasProvideContext: false,
      hasRegisterTool: false,
      hasWaitForToolsUntil: false,
    });

    expect(detectWebMcpCapability({})).toEqual({
      available: false,
      reason: 'model-context-unsupported',
      namespace: null,
      hasProvideContext: false,
      hasRegisterTool: false,
      hasWaitForToolsUntil: false,
    });

    expect(detectWebMcpCapability({ modelContext: {} })).toEqual({
      available: false,
      reason: 'model-context-missing-api',
      namespace: 'navigator',
      hasProvideContext: false,
      hasRegisterTool: false,
      hasWaitForToolsUntil: false,
    });

    const docLike = {
      nodeType: 9,
      createElement: () => ({}),
      modelContext: {
        registerTool: vi.fn(),
        waitForToolsUntil: vi.fn(),
      },
    };
    expect(detectWebMcpCapability(docLike)).toEqual({
      available: true,
      reason: 'ok',
      namespace: 'document',
      hasProvideContext: false,
      hasRegisterTool: true,
      hasWaitForToolsUntil: true,
    });

    const navLike = {
      modelContext: {
        provideContext: vi.fn(),
      },
    };
    expect(detectWebMcpCapability(navLike)).toEqual({
      available: true,
      reason: 'ok',
      namespace: 'navigator',
      hasProvideContext: true,
      hasRegisterTool: false,
      hasWaitForToolsUntil: false,
    });

    // When both document and navigator are present, prefer document.modelContext.
    expect(detectWebMcpCapability({ document: docLike, navigator: navLike })).toEqual({
      available: true,
      reason: 'ok',
      namespace: 'document',
      hasProvideContext: false,
      hasRegisterTool: true,
      hasWaitForToolsUntil: true,
    });
  });

  it('prefers document.modelContext over navigator.modelContext and never registers duplicate tools', () => {
    const bridge = createMcpBridge({ mode: 'snapshot', snapshot: sampleSnapshot() });
    const docRegisterTool = vi.fn();
    const navRegisterTool = vi.fn();
    const navProvideContext = vi.fn();

    const mockDoc = { modelContext: { registerTool: docRegisterTool } };
    const mockNav = { modelContext: { registerTool: navRegisterTool, provideContext: navProvideContext } };

    const adapter = createWebMcpAdapter({
      bridge,
      enabled: true,
      isPublisher: () => true,
      document: mockDoc,
      navigator: mockNav,
    });

    const reg = adapter.register();
    expect(reg).toMatchObject({
      available: true,
      registered: true,
      api: 'registerTool',
    });
    expect(docRegisterTool).toHaveBeenCalled();
    expect(navRegisterTool).not.toHaveBeenCalled();
    expect(navProvideContext).not.toHaveBeenCalled();

    const status = adapter.status();
    expect(status).toMatchObject({
      enabled: true,
      registered: true,
      namespace: 'document',
      toolCount: docRegisterTool.mock.calls.length,
    });
    expect(status.capability.namespace).toBe('document');

    adapter.unregister();
    expect(adapter.status()).toMatchObject({
      registered: false,
      toolCount: 0,
    });
  });

  it('passes AbortSignal to registerTool and safely aborts on unregister alongside legacy fallbacks', () => {
    const bridge = createMcpBridge({ mode: 'snapshot', snapshot: sampleSnapshot() });
    const receivedSignals = [];
    const dispose = vi.fn(() => {
      throw new Error('legacy cleanup boom');
    });
    const unregisterTool = vi.fn(() => {
      throw new Error('unregisterTool boom');
    });
    const registerTool = vi.fn((tool, options) => {
      receivedSignals.push(options?.signal);
      return dispose;
    });

    const adapter = createWebMcpAdapter({
      bridge,
      enabled: true,
      isPublisher: () => true,
      document: { modelContext: { registerTool, unregisterTool } },
    });

    adapter.register();
    expect(receivedSignals.length).toBeGreaterThan(0);
    for (const signal of receivedSignals) {
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(signal.aborted).toBe(false);
    }

    expect(() => adapter.unregister()).not.toThrow();
    for (const signal of receivedSignals) {
      expect(signal.aborted).toBe(true);
    }
    expect(dispose).toHaveBeenCalledTimes(receivedSignals.length);
    expect(unregisterTool).toHaveBeenCalledTimes(receivedSignals.length);
  });

  it('exposes top-level WebMCP hints alongside annotations while keeping destructiveHint false', () => {
    const bridge = createMcpBridge({ mode: 'snapshot', snapshot: sampleSnapshot() });
    const provideContext = vi.fn();
    const adapter = createWebMcpAdapter({
      bridge,
      enabled: true,
      isPublisher: () => true,
      document: { modelContext: { provideContext } },
    });

    adapter.register();
    const tools = provideContext.mock.calls[0][0].tools;
    expect(tools.length).toBeGreaterThan(0);

    const catalogTool = tools.find((t) => t.name === 'queryCatalog');
    expect(catalogTool).toMatchObject({
      readOnlyHint: true,
      consequentialHint: false,
      untrustedContentHint: true,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
      },
    });

    const proposeTool = tools.find((t) => t.name === 'proposeEdits');
    expect(proposeTool).toMatchObject({
      readOnlyHint: false,
      consequentialHint: true,
      untrustedContentHint: true,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
      },
    });

    const prepareTool = tools.find((t) => t.name === 'prepareWork');
    expect(prepareTool).toMatchObject({
      readOnlyHint: false,
      consequentialHint: true,
      untrustedContentHint: true,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
      },
    });

    expect(tools.every((t) => t.annotations.destructiveHint === false)).toBe(true);
  });

  it('forwards waitForReady(promise) to ctx.waitForToolsUntil when supported and resolves false otherwise', async () => {
    const bridge = createMcpBridge({ mode: 'snapshot', snapshot: sampleSnapshot() });
    const waitForToolsUntil = vi.fn(() => Promise.resolve(true));
    const readyPromise = Promise.resolve('ready');

    const capable = createWebMcpAdapter({
      bridge,
      enabled: true,
      isPublisher: () => true,
      document: { modelContext: { registerTool: vi.fn(), waitForToolsUntil } },
    });
    await expect(capable.waitForReady(readyPromise)).resolves.toBe(true);
    expect(waitForToolsUntil).toHaveBeenCalledWith(readyPromise);

    const withoutWait = createWebMcpAdapter({
      bridge,
      enabled: true,
      isPublisher: () => true,
      navigator: { modelContext: { provideContext: vi.fn() } },
    });
    await expect(withoutWait.waitForReady(readyPromise)).resolves.toBe(false);

    const unsupported = createWebMcpAdapter({
      bridge,
      enabled: true,
      isPublisher: () => true,
      document: {},
    });
    await expect(unsupported.waitForReady(readyPromise)).resolves.toBe(false);

    const guardedWait = vi.fn(() => Promise.resolve(true));
    const optedOut = createWebMcpAdapter({
      bridge,
      enabled: false,
      isPublisher: () => true,
      document: { modelContext: { registerTool: vi.fn(), waitForToolsUntil: guardedWait } },
    });
    await expect(optedOut.waitForReady(readyPromise)).resolves.toBe(false);
    expect(guardedWait).not.toHaveBeenCalled();

    let isPub = false;
    const nonPublisher = createWebMcpAdapter({
      bridge,
      enabled: true,
      isPublisher: () => isPub,
      document: { modelContext: { registerTool: vi.fn(), waitForToolsUntil: guardedWait } },
    });
    await expect(nonPublisher.waitForReady(readyPromise)).resolves.toBe(false);
    expect(guardedWait).not.toHaveBeenCalled();

    isPub = true;
    await expect(nonPublisher.waitForReady(readyPromise)).resolves.toBe(true);
    expect(guardedWait).toHaveBeenCalledTimes(1);
    expect(guardedWait).toHaveBeenCalledWith(readyPromise);
  });

  it('honors an explicit navigator override even when global document is present', () => {
    const bridge = createMcpBridge({ mode: 'snapshot', snapshot: sampleSnapshot() });
    const navProvideContext = vi.fn();
    const adapter = createWebMcpAdapter({
      bridge,
      enabled: true,
      isPublisher: () => true,
      navigator: { modelContext: { provideContext: navProvideContext } },
    });

    const reg = adapter.register();
    expect(reg.registered).toBe(true);
    expect(navProvideContext).toHaveBeenCalledOnce();
    expect(adapter.status().namespace).toBe('navigator');
  });

  it('aborts prior AbortController on double register and cleans up on mid-loop registerTool throw', () => {
    const bridge = createMcpBridge({ mode: 'snapshot', snapshot: sampleSnapshot() });
    const signals = [];
    const adapter = createWebMcpAdapter({
      bridge,
      enabled: true,
      isPublisher: () => true,
      document: {
        modelContext: {
          registerTool: vi.fn((_def, opts) => {
            if (opts?.signal) signals.push(opts.signal);
          }),
        },
      },
    });
    adapter.register();
    const firstSignal = signals[0];
    expect(firstSignal.aborted).toBe(false);
    adapter.register();
    expect(firstSignal.aborted).toBe(true);
    expect(adapter.status().registered).toBe(true);

    let failCount = 0;
    let failSignal = null;
    const flaky = createWebMcpAdapter({
      bridge,
      enabled: true,
      isPublisher: () => true,
      document: {
        modelContext: {
          registerTool: vi.fn((_def, opts) => {
            failSignal = opts?.signal;
            failCount += 1;
            if (failCount === 2) throw new Error('boom');
          }),
        },
      },
    });
    expect(() => flaky.register()).toThrow('boom');
    expect(failSignal?.aborted).toBe(true);
    expect(flaky.status().registered).toBe(false);
    expect(flaky.status().toolCount).toBe(0);
  });
});
