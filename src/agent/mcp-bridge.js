// The door outside AI helpers come through: it reads, it may suggest, and it never changes a record.
//
// External proposal access via standard MCP (2025-11-25).
//
// Pure, dependency-injected MCP JSON-RPC 2.0 bridge usable in two modes:
//   - `snapshot`: offline validation against a redacted backup snapshot.
//   - `live`: scoped external access gated by an injected credential validator.
//
// Hard boundary:
//   - Strictly read or propose. No tool can write, send, pay, refund, delete,
//     buy/void labels, transmit manifests, or approve proposals directly.
//   - Every external proposal carries `origin: 'mcp-external'`,
//     `approved: false`, `requiresPublisherApproval: true`, and an Agent HQ
//     review link so the publisher remains the sole approver.
//   - Secrets, tokens, API keys, raw emails/phones/addresses, and mailbox bodies
//     are stripped from snapshots, tool outputs, resources, prompts, and errors.
import { runIntelTool } from '../lib/publisher-intel-tools.js';
import { redactDeep, redactSnapshotForMcp, scrubString } from './mcp-redact.js';
import {
  buildAgentContext, buildPromptText, defaultToolRegistry, deriveMcpTools, isForbiddenWriteTool, MCP_PROMPTS,
  MCP_RESOURCES, readResource,
} from './mcp-tools.js';
import {
  buildAgentHqLink, buildApprovalElicitation, DEFAULT_APP_HQ_URL, extractCredential, isValidId, JSON_RPC_ERRORS,
  jsonRpcError, jsonRpcResult, mapJournalStatusToMcpTask, MCP_PROTOCOL_VERSION, normalizeValidatorResult,
  parseIncomingRequest, scopeAllows, stripIdempotencyKey, SUPPORTED_PROTOCOL_VERSIONS, toolResultPayload,
} from './mcp-words.js';
import { areas, inspect } from './planner.js';
import { prepareWork } from './work.js';

export {
  MCP_PROTOCOL_VERSION, SUPPORTED_PROTOCOL_VERSIONS, JSON_RPC_ERRORS, buildAgentHqLink, mapJournalStatusToMcpTask,
  buildApprovalElicitation,
} from './mcp-words.js';
export { redactSnapshotForMcp } from './mcp-redact.js';
export { isForbiddenWriteTool, deriveMcpTools, MCP_RESOURCES, MCP_PROMPTS } from './mcp-tools.js';

/**
 * Creates a pure, dependency-injected MCP 2025-11-25 bridge backed either by a
 * redacted backup snapshot (`mode: 'snapshot'`) or a live scoped credential
 * validator (`mode: 'live'`).
 */
export function createMcpBridge({
  mode = 'snapshot',
  snapshot = null,
  credentialValidator = null,
  stageProposal = null,
  getTask = null,
  appHqUrl = DEFAULT_APP_HQ_URL,
  registry = null,
  clock = () => new Date().toISOString(),
  idFactory = null,
} = {}) {
  if (mode !== 'snapshot' && mode !== 'live') {
    throw new Error(`Unsupported MCP bridge mode: ${String(mode)}`);
  }

  const rawRegistry = Array.isArray(registry) ? registry : defaultToolRegistry();
  const registryByName = new Map();
  for (const t of rawRegistry) {
    if (t && typeof t === 'object' && t.name) registryByName.set(String(t.name), t);
  }

  const tools = deriveMcpTools(rawRegistry);
  const toolByName = new Map(tools.map((t) => [t.name, t]));
  const resourceByUri = new Map(MCP_RESOURCES.map((r) => [r.uri, r]));
  const promptByName = new Map(MCP_PROMPTS.map((p) => [p.name, p]));

  const redactedSnapshot = redactSnapshotForMcp(snapshot);
  const stagedById = new Map();
  const stagedByKey = new Map();
  const inFlightByKey = new Map();
  let negotiatedProtocolVersion = MCP_PROTOCOL_VERSION;
  let seq = 0;

  function withApprovalElicitation(proposal) {
    if (negotiatedProtocolVersion !== '2025-11-25') return proposal;
    return {
      ...proposal,
      elicitation: buildApprovalElicitation(proposal.agentHqUrl, proposal.summary),
    };
  }

  const nextProposalId = () => {
    if (typeof idFactory === 'function') return String(idFactory());
    seq += 1;
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `mcp-${crypto.randomUUID()}`;
    }
    return `mcp-prop-${seq}`;
  };

  function getAgentContext() {
    const today = String(clock() || new Date().toISOString()).slice(0, 10);
    return buildAgentContext(redactedSnapshot, today);
  }

  async function verifyAccess(method, params, context) {
    const hasValidator = typeof credentialValidator === 'function';
    if (!hasValidator) {
      if (mode === 'live') {
        return { allowed: false, reason: 'credential-validator-required' };
      }
      // Offline redacted snapshot mode allows local validation when no validator is configured.
      return { allowed: true, scopes: null };
    }
    const credential = extractCredential(context, params);
    if (credential === undefined || credential === null || credential === '') {
      return { allowed: false, reason: 'missing-credential' };
    }
    try {
      const result = await credentialValidator(credential, { method, params, mode, context });
      return normalizeValidatorResult(result);
    } catch {
      // Never leak raw validator exceptions or token material.
      return { allowed: false, reason: 'invalid-credential' };
    }
  }

  async function stageExternalProposal({ toolName, summary, preview, idempotencyKey }) {
    const key = typeof idempotencyKey === 'string' ? idempotencyKey.trim() : '';
    if (key && stagedByKey.has(key)) {
      return { ...stagedByKey.get(key), deduplicated: true };
    }
    if (key && inFlightByKey.has(key)) {
      const existing = await inFlightByKey.get(key);
      return { ...existing, deduplicated: true };
    }

    const work = (async () => {
      const generatedId = nextProposalId();
      const draft = redactDeep({
        id: generatedId,
        idempotencyKey: key || null,
        origin: 'mcp-external',
        approved: false,
        requiresPublisherApproval: true,
        status: 'pending-approval',
        tool: toolName,
        summary: scrubString(summary || `External proposal via ${toolName}`),
        preview,
        createdAt: String(clock() || new Date().toISOString()),
      });

      let persisted = null;
      if (typeof stageProposal === 'function') {
        persisted = await stageProposal(draft);
      }

      const finalId = String(persisted?.id || draft.id);
      const record = {
        ...draft,
        ...(persisted && typeof persisted === 'object' ? redactDeep(persisted) : {}),
        id: finalId,
        idempotencyKey: key || null,
        // Hard invariants: external callers can never bypass origin or approval.
        origin: 'mcp-external',
        approved: false,
        requiresPublisherApproval: true,
        status: 'pending-approval',
        agentHqUrl: buildAgentHqLink(appHqUrl, finalId),
      };

      stagedById.set(finalId, record);
      if (key) stagedByKey.set(key, record);
      return record;
    })();

    if (key) inFlightByKey.set(key, work);
    try {
      const created = await work;
      return { ...created, deduplicated: false };
    } finally {
      if (key) inFlightByKey.delete(key);
    }
  }

  async function handleToolCall(id, params, scopes) {
    if (typeof params.name !== 'string' || !params.name.trim()) {
      return jsonRpcError(id, JSON_RPC_ERRORS.INVALID_PARAMS, 'Invalid params: tool "name" must be a non-empty string.');
    }
    const name = params.name.trim();
    const args = params.arguments === undefined ? {} : params.arguments;
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      return jsonRpcError(id, JSON_RPC_ERRORS.INVALID_PARAMS, 'Invalid params: tool "arguments" must be an object.');
    }

    const rawDef = registryByName.get(name);
    if (isForbiddenWriteTool(rawDef || name)) {
      return jsonRpcError(
        id,
        JSON_RPC_ERRORS.FORBIDDEN,
        `Forbidden: "${name}" cannot execute direct business writes over MCP. Stage a proposal for publisher approval instead.`,
      );
    }

    const tool = toolByName.get(name);
    if (!tool) {
      return jsonRpcError(id, JSON_RPC_ERRORS.METHOD_NOT_FOUND, `Unknown tool: "${name}".`);
    }

    const isPropose = tool.annotations.readOnlyHint === false;
    if (!scopeAllows(scopes, isPropose ? 'propose' : 'read')) {
      return jsonRpcError(
        id,
        JSON_RPC_ERRORS.FORBIDDEN,
        `Forbidden: credential scope does not permit "${name}".`,
      );
    }

    const agentCtx = getAgentContext();
    const cleanArgs = stripIdempotencyKey(args);
    const idempotencyKey =
      typeof args.idempotencyKey === 'string'
        ? args.idempotencyKey
        : typeof params._meta?.idempotencyKey === 'string'
          ? params._meta.idempotencyKey
          : '';

    if (name === 'inspectShop') {
      return answerInspectShop(id, agentCtx, cleanArgs);
    }

    if (name === 'proposeEdits') {
      return await stageEdits({ withApprovalElicitation, stageExternalProposal, id, name, agentCtx, cleanArgs, idempotencyKey });
    }

    if (name === 'prepareWork') {
      return await stageWork({ withApprovalElicitation, stageExternalProposal, id, name, agentCtx, cleanArgs, idempotencyKey });
    }

    if (isPropose) {
      const proposal = await stageExternalProposal({
        toolName: name,
        summary: cleanArgs.summary || `External proposal via ${name}`,
        preview: cleanArgs,
        idempotencyKey,
      });
      return jsonRpcResult(
        id,
        toolResultPayload({
          staged: true,
          deduplicated: proposal.deduplicated,
          proposal: withApprovalElicitation(proposal),
        }),
      );
    }

    if (typeof rawDef?.handler === 'function') {
      try {
        const result = await rawDef.handler(cleanArgs, agentCtx);
        return jsonRpcResult(id, toolResultPayload(result));
      } catch (err) {
        return jsonRpcResult(
          id,
          toolResultPayload({ error: scrubString(err?.message || 'Tool execution failed.') }, true),
        );
      }
    }

    const result = runIntelTool(name, cleanArgs, agentCtx);
    return jsonRpcResult(id, toolResultPayload(result, Boolean(result?.error)));
  }

  async function handleRequest(rawOrMessage, context = {}) {
    const parsed = parseIncomingRequest(rawOrMessage);
    if (!parsed.ok) return parsed.response;

    const msg = parsed.message;
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      return jsonRpcError(null, JSON_RPC_ERRORS.INVALID_REQUEST, 'Invalid Request: payload must be a JSON object.');
    }

    const hasId = Object.prototype.hasOwnProperty.call(msg, 'id');
    const id = hasId ? msg.id : undefined;
    if (hasId && !isValidId(id)) {
      return jsonRpcError(null, JSON_RPC_ERRORS.INVALID_REQUEST, 'Invalid Request: "id" must be a string, number, or null.');
    }
    if (msg.jsonrpc !== '2.0') {
      return jsonRpcError(id, JSON_RPC_ERRORS.INVALID_REQUEST, 'Invalid Request: "jsonrpc" must equal "2.0".');
    }
    if (typeof msg.method !== 'string' || !msg.method.trim()) {
      return jsonRpcError(id, JSON_RPC_ERRORS.INVALID_REQUEST, 'Invalid Request: "method" must be a non-empty string.');
    }

    const params = msg.params === undefined ? {} : msg.params;
    if (!params || typeof params !== 'object' || Array.isArray(params)) {
      return jsonRpcError(id, JSON_RPC_ERRORS.INVALID_PARAMS, 'Invalid params: "params" must be an object.');
    }

    const method = msg.method.trim();

    // Enforce credential check on every call before reading data or staging work.
    const access = await verifyAccess(method, params, context);
    if (!access.allowed) {
      return jsonRpcError(
        id,
        JSON_RPC_ERRORS.UNAUTHORIZED,
        `Unauthorized: external MCP access denied (${access.reason}).`,
      );
    }

    if (method === 'notifications/initialized' && !hasId) {
      return null;
    }

    if (method === 'initialize') {
      const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : MCP_PROTOCOL_VERSION;
      const negotiated = SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : MCP_PROTOCOL_VERSION;
      negotiatedProtocolVersion = negotiated;
      return jsonRpcResult(id, {
        protocolVersion: negotiated,
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
          prompts: { listChanged: false },
        },
        serverInfo: {
          name: 'lyrical-inventory-mcp',
          version: '1.0.0',
        },
        instructions:
          'Read-only shop context and proposal staging bridge. Direct writes, sends, payments, and shipping label actions are disabled. Every staged proposal requires publisher approval in Agent HQ.',
      });
    }

    if (method === 'ping') {
      return jsonRpcResult(id, {});
    }

    if (method === 'tools/list') {
      return jsonRpcResult(id, { tools });
    }

    if (method === 'tools/call') {
      return handleToolCall(id, params, access.scopes);
    }

    if (method === 'resources/list') {
      return jsonRpcResult(id, { resources: MCP_RESOURCES });
    }

    if (method === 'resources/read') {
      return answerReadResource({ mode, resourceByUri, getAgentContext, id, params });
    }

    if (method === 'prompts/list') {
      return jsonRpcResult(id, { prompts: MCP_PROMPTS });
    }

    if (method === 'prompts/get') {
      return answerGetPrompt({ promptByName, getAgentContext, id, params });
    }

    if (method === 'tasks/get') {
      return await answerGetTask({ getTask, id, params, access });
    }

    return jsonRpcError(id, JSON_RPC_ERRORS.METHOD_NOT_FOUND, `Method not found: "${method}".`);
  }

  return {
    protocolVersion: MCP_PROTOCOL_VERSION,
    mode,
    listTools: () => tools.map((t) => ({ ...t, annotations: { ...t.annotations } })),
    listResources: () => MCP_RESOURCES.map((r) => ({ ...r })),
    listPrompts: () => MCP_PROMPTS.map((p) => ({ ...p })),
    getStagedProposals: () => [...stagedById.values()].map((p) => redactDeep(p)),
    handleRequest,
  };
}

/** One area of the shop, read only. */
function answerInspectShop(id, agentCtx, cleanArgs) {
  const area = cleanArgs.area === undefined ? 'overview' : String(cleanArgs.area);
  if (!Object.prototype.hasOwnProperty.call(areas, area)) {
    return jsonRpcError(id, JSON_RPC_ERRORS.INVALID_PARAMS, `Invalid params: unknown inspectShop area "${area}".`);
  }
  const plan = cleanArgs.bookId
    ? {
        target: cleanArgs.target,
        deadline:
          typeof cleanArgs.deadline === 'string' && /^\d{4}-\d\d-\d\d$/.test(cleanArgs.deadline)
            ? cleanArgs.deadline
            : '',
      }
    : {};
  const report = inspect(agentCtx, area, cleanArgs.bookId || '', plan);
  return jsonRpcResult(
    id,
    toolResultPayload({
      ...report,
      rows: report.rows.slice(0, 40).map((row) => ({ ...row, stock: row.stock && { ...row.stock, evidence: undefined } })),
      signals: report.signals.slice(0, 60),
      totalBooks: report.rows.length,
      totalSignals: report.signals.length,
    }),
  );
}

/** Puts changes in front of the publisher. Nothing is saved. */
async function stageEdits({ withApprovalElicitation, stageExternalProposal, id, name, agentCtx, cleanArgs, idempotencyKey }) {
  if (!Array.isArray(cleanArgs.edits) || !cleanArgs.edits.length) {
    return jsonRpcError(id, JSON_RPC_ERRORS.INVALID_PARAMS, 'Invalid params: "edits" must be a non-empty array.');
  }
  const preview = runIntelTool('proposeEdits', cleanArgs, agentCtx);
  if (!preview.ok) {
    return jsonRpcResult(id, toolResultPayload(preview, true));
  }
  const proposal = await stageExternalProposal({
    toolName: name,
    summary: cleanArgs.summary || preview.batch?.summary || 'External edit proposal',
    preview: preview.batch,
    idempotencyKey,
  });
  return jsonRpcResult(
    id,
    toolResultPayload({
      staged: true,
      deduplicated: proposal.deduplicated,
      proposal: withApprovalElicitation(proposal),
    }),
  );
}

/** Puts prepared jobs in front of the publisher. */
async function stageWork({ withApprovalElicitation, stageExternalProposal, id, name, agentCtx, cleanArgs, idempotencyKey }) {
  if (!Array.isArray(cleanArgs.steps) || !cleanArgs.steps.length) {
    return jsonRpcError(id, JSON_RPC_ERRORS.INVALID_PARAMS, 'Invalid params: "steps" must be a non-empty array.');
  }
  let prepared;
  try {
    prepared = prepareWork(cleanArgs.steps, agentCtx);
  } catch (err) {
    return jsonRpcResult(
      id,
      toolResultPayload({ ok: false, error: scrubString(err?.message || 'Invalid work steps.') }, true),
    );
  }
  const proposal = await stageExternalProposal({
    toolName: name,
    summary: `External review checklist (${prepared.length} step${prepared.length === 1 ? '' : 's'})`,
    preview: { steps: prepared },
    idempotencyKey,
  });
  return jsonRpcResult(
    id,
    toolResultPayload({
      staged: true,
      deduplicated: proposal.deduplicated,
      proposal: withApprovalElicitation(proposal),
    }),
  );
}

/** One of the shop's read-only records. */
function answerReadResource({ mode, resourceByUri, getAgentContext, id, params }) {
  if (typeof params.uri !== 'string' || !params.uri.trim()) {
    return jsonRpcError(id, JSON_RPC_ERRORS.INVALID_PARAMS, 'Invalid params: resource "uri" must be a non-empty string.');
  }
  const uri = params.uri.trim();
  if (!resourceByUri.has(uri)) {
    return jsonRpcError(id, JSON_RPC_ERRORS.INVALID_PARAMS, `Unknown resource URI: "${uri}".`);
  }
  const meta = resourceByUri.get(uri);
  const data = readResource(uri, getAgentContext(), mode);
  return jsonRpcResult(id, {
    contents: [
      {
        uri: meta.uri,
        mimeType: meta.mimeType,
        text: JSON.stringify(redactDeep(data)),
      },
    ],
  });
}

/** One ready-made question. */
function answerGetPrompt({ promptByName, getAgentContext, id, params }) {
  if (typeof params.name !== 'string' || !params.name.trim()) {
    return jsonRpcError(id, JSON_RPC_ERRORS.INVALID_PARAMS, 'Invalid params: prompt "name" must be a non-empty string.');
  }
  const name = params.name.trim();
  const meta = promptByName.get(name);
  if (!meta) {
    return jsonRpcError(id, JSON_RPC_ERRORS.INVALID_PARAMS, `Unknown prompt: "${name}".`);
  }
  const args = params.arguments === undefined ? {} : params.arguments;
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return jsonRpcError(id, JSON_RPC_ERRORS.INVALID_PARAMS, 'Invalid params: prompt "arguments" must be an object.');
  }
  const text = buildPromptText(name, args, getAgentContext());
  return jsonRpcResult(id, {
    description: meta.description,
    messages: [
      {
        role: 'user',
        content: {
          type: 'text',
          text: scrubString(text),
        },
      },
    ],
  });
}

/** How one job is going. */
async function answerGetTask({ getTask, id, params, access }) {
  if (!scopeAllows(access.scopes, 'read')) {
    return jsonRpcError(id, JSON_RPC_ERRORS.FORBIDDEN, 'Forbidden: credential scope does not permit "tasks/get".');
  }
  const taskId = typeof params.taskId === 'string' ? params.taskId.trim() : '';
  if (!taskId) {
    return jsonRpcError(id, JSON_RPC_ERRORS.INVALID_PARAMS, 'Invalid params: "taskId" must be a non-empty string.');
  }
  if (typeof getTask !== 'function') {
    return jsonRpcError(id, JSON_RPC_ERRORS.TASK_NOT_FOUND, `Task not found: "${taskId}".`);
  }
  let task = null;
  try {
    task = await getTask(taskId);
  } catch {
    return jsonRpcError(id, JSON_RPC_ERRORS.INTERNAL_ERROR, 'Internal error: task lookup failed.');
  }
  if (!task || typeof task !== 'object' || Array.isArray(task)) {
    return jsonRpcError(id, JSON_RPC_ERRORS.TASK_NOT_FOUND, `Task not found: "${taskId}".`);
  }
  const resolvedId =
    task.id === undefined || task.id === null || String(task.id) === '' ? taskId : String(task.id);
  return jsonRpcResult(id, {
    id: resolvedId,
    status: mapJournalStatusToMcpTask(task.status),
    updated: task.updated ?? task.updatedAt ?? null,
    summary: scrubString(task.summary ?? task.title ?? ''),
  });
}
