// Phase Two · Step 7: Experimental browser WebMCP adapter.
//
// Strictly gated behind:
//   1. Explicit publisher opt-in (`enabled === true` AND `isPublisher() === true`).
//   2. Browser capability detection (`document.modelContext` preferred, with
//      `navigator.modelContext` fallback, exposing `provideContext` and/or
//      `registerTool`).
//
// Every exposed tool delegates straight through the read/propose-only
// `mcp-bridge.js` JSON-RPC boundary — WebMCP never adds write privileges or
// bypasses credential checks, redaction, idempotency, or approval rules.

function isDocumentLike(target) {
  return (
    (typeof document !== 'undefined' && target === document) ||
    target.nodeType === 9 ||
    typeof target.createElement === 'function'
  );
}

function resolveModelContext(doc, nav) {
  const hasDocHost = Boolean(doc && typeof doc === 'object');
  const hasNavHost = Boolean(nav && typeof nav === 'object');
  if (!hasDocHost && !hasNavHost) {
    return { ctx: null, namespace: null, hasHost: false };
  }
  if (hasDocHost && doc.modelContext && typeof doc.modelContext === 'object') {
    return { ctx: doc.modelContext, namespace: 'document', hasHost: true };
  }
  if (hasNavHost && nav.modelContext && typeof nav.modelContext === 'object') {
    return { ctx: nav.modelContext, namespace: 'navigator', hasHost: true };
  }
  return { ctx: null, namespace: null, hasHost: true };
}

function capabilityFromResolved({ ctx, namespace, hasHost }) {
  if (!hasHost) {
    return {
      available: false,
      reason: 'navigator-unavailable',
      namespace: null,
      hasProvideContext: false,
      hasRegisterTool: false,
      hasWaitForToolsUntil: false,
    };
  }
  if (!ctx) {
    return {
      available: false,
      reason: 'model-context-unsupported',
      namespace: null,
      hasProvideContext: false,
      hasRegisterTool: false,
      hasWaitForToolsUntil: false,
    };
  }
  const hasProvideContext = typeof ctx.provideContext === 'function';
  const hasRegisterTool = typeof ctx.registerTool === 'function';
  const hasWaitForToolsUntil = typeof ctx.waitForToolsUntil === 'function';
  if (!hasProvideContext && !hasRegisterTool) {
    return {
      available: false,
      reason: 'model-context-missing-api',
      namespace,
      hasProvideContext: false,
      hasRegisterTool: false,
      hasWaitForToolsUntil,
    };
  }
  return {
    available: true,
    reason: 'ok',
    namespace,
    hasProvideContext,
    hasRegisterTool,
    hasWaitForToolsUntil,
  };
}

/**
 * Checks whether the current browser exposes the experimental WebMCP API.
 * Prefers `document.modelContext` over `navigator.modelContext` when both are
 * present while remaining compatible with direct navigator-like mocks.
 */
export function detectWebMcpCapability(docOrNav) {
  if (docOrNav === undefined) {
    return capabilityFromResolved(
      resolveModelContext(
        typeof document !== 'undefined' ? document : null,
        typeof navigator !== 'undefined' ? navigator : null,
      ),
    );
  }
  if (!docOrNav || typeof docOrNav !== 'object') {
    return capabilityFromResolved({ ctx: null, namespace: null, hasHost: false });
  }
  if (
    (docOrNav.document && typeof docOrNav.document === 'object') ||
    (docOrNav.navigator && typeof docOrNav.navigator === 'object')
  ) {
    return capabilityFromResolved(resolveModelContext(docOrNav.document, docOrNav.navigator));
  }
  if (isDocumentLike(docOrNav)) {
    return capabilityFromResolved(resolveModelContext(docOrNav, null));
  }
  return capabilityFromResolved(resolveModelContext(null, docOrNav));
}

/**
 * Creates an experimental WebMCP adapter that registers the bridge's
 * read/propose-only tools only after explicit publisher opt-in and capability
 * detection.
 */
export function createWebMcpAdapter(/** @type {{ bridge?: any, enabled?: boolean, isPublisher?: (...args: any[]) => any, document?: any, navigator?: any, getContext?: (...args: any[]) => any }} */ {
  bridge,
  enabled = false,
  isPublisher = () => false,
  document: doc,
  navigator: nav,
  getContext = () => ({}),
} = {}) {
  let registered = false;
  let usedProvideContext = false;
  let registeredNames = [];
  let cleanups = [];
  let abortController = null;
  let activeCtx = null;
  let activeNamespace = null;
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

  function resolveTarget() {
    const hasExplicitDoc = doc !== undefined;
    const hasExplicitNav = nav !== undefined;
    if (!hasExplicitDoc && !hasExplicitNav) {
      return resolveModelContext(
        typeof document !== 'undefined' ? document : null,
        typeof navigator !== 'undefined' ? navigator : null,
      );
    }
    return resolveModelContext(hasExplicitDoc ? doc : null, hasExplicitNav ? nav : null);
  }

  function detectCapability() {
    return capabilityFromResolved(resolveTarget());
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
    return bridge.listTools().map((tool) => {
      const annotations = { ...tool.annotations, destructiveHint: false };
      const readOnlyHint = annotations.readOnlyHint === true;
      const consequentialHint = !readOnlyHint;
      const untrustedContentHint =
        annotations.untrustedContentHint !== undefined ? Boolean(annotations.untrustedContentHint) : true;
      return {
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        readOnlyHint,
        consequentialHint,
        untrustedContentHint,
        annotations,
        execute: (args, callContext) => invoke(tool.name, args, callContext),
      };
    });
  }

  function waitForReady(promise) {
    if (!publisherAuthorized().ok) return Promise.resolve(false);
    const ctx = activeCtx || resolveTarget().ctx;
    if (ctx && typeof ctx.waitForToolsUntil === 'function') {
      try {
        return Promise.resolve(ctx.waitForToolsUntil(promise));
      } catch {
        return Promise.resolve(false);
      }
    }
    return Promise.resolve(false);
  }

  function unregister() {
    const ctx = activeCtx || resolveTarget().ctx;
    if (abortController) {
      try {
        abortController.abort();
      } catch {
        // Ignore teardown failures on experimental browser APIs.
      }
      abortController = null;
    }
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
    activeCtx = null;
    activeNamespace = null;
  }

  function register() {
    const auth = publisherAuthorized();
    if (!auth.ok) {
      return { available: false, registered: false, reason: auth.reason, tools: [] };
    }
    const target = resolveTarget();
    const cap = capabilityFromResolved(target);
    if (!cap.available) {
      return { available: false, registered: false, reason: cap.reason, tools: [] };
    }
    if (!bridge || typeof bridge.handleRequest !== 'function' || typeof bridge.listTools !== 'function') {
      return { available: false, registered: false, reason: 'bridge-unavailable', tools: [] };
    }
    if (registered) unregister();

    const ctx = target.ctx;
    const tools = buildTools();
    registeredNames = tools.map((t) => t.name);
    activeCtx = ctx;
    activeNamespace = target.namespace;

    if (cap.hasProvideContext) {
      abortController = null;
      try {
        ctx.provideContext({ tools });
      } catch (err) {
        activeCtx = null;
        activeNamespace = null;
        registeredNames = [];
        registered = false;
        usedProvideContext = false;
        throw err;
      }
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
    abortController = typeof AbortController === 'function' ? new AbortController() : null;
    const registerOptions = abortController ? { signal: abortController.signal } : undefined;
    try {
      for (const tool of tools) {
        const maybeDispose = registerOptions ? ctx.registerTool(tool, registerOptions) : ctx.registerTool(tool);
        if (typeof maybeDispose === 'function') cleanups.push(maybeDispose);
      }
    } catch (err) {
      if (abortController) {
        try {
          abortController.abort();
        } catch {
          // Ignore teardown errors during failed registration rollback.
        }
      }
      for (const fn of cleanups) {
        try {
          fn();
        } catch {
          // Ignore teardown errors during failed registration rollback.
        }
      }
      abortController = null;
      cleanups = [];
      registeredNames = [];
      activeCtx = null;
      activeNamespace = null;
      registered = false;
      throw err;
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
    waitForReady,
    status: () => {
      const capability = detectCapability();
      return {
        enabled: enabled === true,
        registered,
        namespace: registered ? activeNamespace : capability.namespace,
        capability,
        toolCount: registeredNames.length,
      };
    },
  };
}
