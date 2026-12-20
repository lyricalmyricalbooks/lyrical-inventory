// Phase Two · Step 7: Experimental browser WebMCP adapter.
//
// Strictly gated behind:
//   1. Explicit publisher opt-in (`enabled === true` AND `isPublisher() === true`).
//   2. Browser capability detection (`navigator.modelContext` exposing
//      `provideContext` and/or `registerTool`).
//
// Every exposed tool delegates straight through the read/propose-only
// `mcp-bridge.js` JSON-RPC boundary — WebMCP never adds write privileges or
// bypasses credential checks, redaction, idempotency, or approval rules.

/**
 * Checks whether the current browser exposes the experimental WebMCP API.
 * Returns `{ available, reason }` so unsupported browsers stay on the standard
 * MCP bridge cleanly.
 */
export function detectWebMcpCapability(nav = typeof navigator !== 'undefined' ? navigator : null) {
  if (!nav || typeof nav !== 'object') {
    return {
      available: false,
      reason: 'navigator-unavailable',
      hasProvideContext: false,
      hasRegisterTool: false,
    };
  }
  const ctx = nav.modelContext;
  if (!ctx || typeof ctx !== 'object') {
    return {
      available: false,
      reason: 'model-context-unsupported',
      hasProvideContext: false,
      hasRegisterTool: false,
    };
  }
  const hasProvideContext = typeof ctx.provideContext === 'function';
  const hasRegisterTool = typeof ctx.registerTool === 'function';
  if (!hasProvideContext && !hasRegisterTool) {
    return {
      available: false,
      reason: 'model-context-missing-api',
      hasProvideContext: false,
      hasRegisterTool: false,
    };
  }
  return {
    available: true,
    reason: 'ok',
    hasProvideContext,
    hasRegisterTool,
  };
}

/**
 * Creates an experimental WebMCP adapter that registers the bridge's
 * read/propose-only tools only after explicit publisher opt-in and capability
 * detection.
 */
export function createWebMcpAdapter({
  bridge,
  enabled = false,
  isPublisher = () => false,
  navigator: nav,
  getContext = () => ({}),
} = {}) {
  let registered = false;
  let usedProvideContext = false;
  let registeredNames = [];
  let cleanups = [];
  let callSeq = 0;

  const publisherAuthorized = () => {
    if (enabled !== true) return { ok: false, reason: 'opt-in-required' };
    if (typeof isPublisher !== 'function') return { ok: false, reason: 'publisher-required' };
    try {
      return isPublisher() === true ? { ok: true, reason: 'ok' } : { ok: false, reason: 'publisher-required' };
    } catch {
      return { ok: false, reason: 'publisher-required' };
    }
  };

  function detectCapability() {
    return detectWebMcpCapability(nav !== undefined ? nav : typeof navigator !== 'undefined' ? navigator : null);
  }

  async function invoke(name, args = {}, callContext = {}) {
    const auth = publisherAuthorized();
    if (!auth.ok) {
      return {
        isError: true,
        error: { code: -32001, message: `WebMCP disabled (${auth.reason}).` },
      };
    }
    if (!bridge || typeof bridge.handleRequest !== 'function') {
      return {
        isError: true,
        error: { code: -32603, message: 'MCP bridge is not configured.' },
      };
    }
    callSeq += 1;
    const baseCtx = typeof getContext === 'function' ? getContext() || {} : {};
    const response = await bridge.handleRequest(
      {
        jsonrpc: '2.0',
        id: `webmcp-${callSeq}`,
        method: 'tools/call',
        params: {
          name,
          arguments: args && typeof args === 'object' && !Array.isArray(args) ? args : {},
        },
      },
      { ...baseCtx, ...(callContext && typeof callContext === 'object' ? callContext : {}) },
    );
    if (response?.error) {
      return { isError: true, error: response.error };
    }
    return response?.result;
  }

  function buildTools() {
    if (!bridge || typeof bridge.listTools !== 'function') return [];
    return bridge.listTools().map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations: { ...tool.annotations },
      execute: (args, callContext) => invoke(tool.name, args, callContext),
    }));
  }

  function unregister() {
    const targetNav = nav !== undefined ? nav : typeof navigator !== 'undefined' ? navigator : null;
    const ctx = targetNav?.modelContext;
    for (const fn of cleanups) {
      try {
        fn();
      } catch {
        // Ignore teardown failures on experimental browser APIs.
      }
    }
    cleanups = [];
    if (usedProvideContext && ctx && typeof ctx.clearContext === 'function') {
      try {
        ctx.clearContext();
      } catch {
        // Ignore teardown failures.
      }
    } else if (ctx && typeof ctx.unregisterTool === 'function') {
      for (const name of registeredNames) {
        try {
          ctx.unregisterTool(name);
        } catch {
          // Ignore teardown failures.
        }
      }
    }
    registered = false;
    usedProvideContext = false;
    registeredNames = [];
  }

  function register() {
    const auth = publisherAuthorized();
    if (!auth.ok) {
      return { available: false, registered: false, reason: auth.reason, tools: [] };
    }
    const cap = detectCapability();
    if (!cap.available) {
      return { available: false, registered: false, reason: cap.reason, tools: [] };
    }
    if (!bridge || typeof bridge.handleRequest !== 'function' || typeof bridge.listTools !== 'function') {
      return { available: false, registered: false, reason: 'bridge-unavailable', tools: [] };
    }

    const targetNav = nav !== undefined ? nav : typeof navigator !== 'undefined' ? navigator : null;
    const ctx = targetNav.modelContext;
    const tools = buildTools();
    registeredNames = tools.map((t) => t.name);

    if (cap.hasProvideContext) {
      ctx.provideContext({ tools });
      usedProvideContext = true;
      registered = true;
      return {
        available: true,
        registered: true,
        reason: 'ok',
        api: 'provideContext',
        tools: [...registeredNames],
      };
    }

    usedProvideContext = false;
    cleanups = [];
    for (const tool of tools) {
      const maybeDispose = ctx.registerTool(tool);
      if (typeof maybeDispose === 'function') cleanups.push(maybeDispose);
    }
    registered = true;
    return {
      available: true,
      registered: true,
      reason: 'ok',
      api: 'registerTool',
      tools: [...registeredNames],
    };
  }

  return {
    detectCapability,
    register,
    unregister,
    invoke,
    status: () => ({
      enabled: enabled === true,
      registered,
      capability: detectCapability(),
      toolCount: registeredNames.length,
    }),
  };
}
