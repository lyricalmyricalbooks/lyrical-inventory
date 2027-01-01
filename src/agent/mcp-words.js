// The shape of a question and an answer between the app and an outside AI helper.
import { redactDeep, scrubString } from './mcp-redact.js';

export const MCP_PROTOCOL_VERSION = '2025-11-25';
export const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze([
  MCP_PROTOCOL_VERSION,
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
]);

export const JSON_RPC_ERRORS = Object.freeze({
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  UNAUTHORIZED: -32001,
  TASK_NOT_FOUND: -32002,
  FORBIDDEN: -32003,
});

const JOURNAL_STATUS_TO_MCP_TASK = Object.freeze({
  investigating: 'working',
  open: 'input_required',
  unknown: 'input_required',
  waiting: 'input_required',
  verified: 'completed',
  done: 'completed',
  failed: 'failed',
  blocked: 'failed',
  cancelled: 'cancelled',
});

export const DEFAULT_APP_HQ_URL = '/agent-hq';

/** Builds a safe Agent HQ review link for a staged proposal ID. */
export function buildAgentHqLink(appHqUrl, proposalId) {
  const base = String(appHqUrl || DEFAULT_APP_HQ_URL).trim().replace(/[?&]+$/, '');
  const sep = base.includes('?') ? '&' : '?';
  return `${base}${sep}proposal=${encodeURIComponent(String(proposalId))}`;
}

/** Maps an Agent HQ journal status string to an MCP 2025-11-25 task status. */
export function mapJournalStatusToMcpTask(status) {
  const key = String(status ?? '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(JOURNAL_STATUS_TO_MCP_TASK, key)
    ? JOURNAL_STATUS_TO_MCP_TASK[key]
    : 'input_required';
}

/** Builds a URL-mode MCP 2025-11-25 approval elicitation pointing at Agent HQ. */
export function buildApprovalElicitation(agentHqUrl, summary) {
  const trimmed = String(summary ?? '').trim();
  return {
    mode: 'url',
    url: String(agentHqUrl || DEFAULT_APP_HQ_URL),
    message: scrubString(trimmed || 'Review and approve this proposal in Agent HQ.'),
  };
}

export function jsonRpcResult(id, result) {
  return {
    jsonrpc: '2.0',
    id,
    result: redactDeep(result),
  };
}

export function jsonRpcError(id, code, message, data) {
  const err = {
    code,
    message: scrubString(message),
  };
  if (data !== undefined) err.data = redactDeep(data);
  return {
    jsonrpc: '2.0',
    id: id === undefined ? null : id,
    error: err,
  };
}

export function isValidId(id) {
  return id === null || typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id));
}

export function parseIncomingRequest(rawOrMessage) {
  if (typeof rawOrMessage === 'string') {
    try {
      const parsed = JSON.parse(rawOrMessage);
      return { ok: true, message: parsed };
    } catch {
      return {
        ok: false,
        response: jsonRpcError(null, JSON_RPC_ERRORS.PARSE_ERROR, 'Parse error: malformed JSON payload.'),
      };
    }
  }
  return { ok: true, message: rawOrMessage };
}

export function extractCredential(context, params) {
  if (context && typeof context === 'object') {
    if (Object.prototype.hasOwnProperty.call(context, 'credential')) return context.credential;
    if (Object.prototype.hasOwnProperty.call(context, 'credentials')) return context.credentials;
    if (Object.prototype.hasOwnProperty.call(context, 'auth')) return context.auth;
    if (Object.prototype.hasOwnProperty.call(context, 'token')) return context.token;
    if (typeof context.authorization === 'string') {
      return context.authorization.replace(/^Bearer\s+/i, '').trim();
    }
  }
  return params?._meta?.credential;
}

export function normalizeValidatorResult(res) {
  if (res === true) return { allowed: true, scopes: null };
  if (!res || typeof res !== 'object') return { allowed: false, reason: 'invalid-credential' };
  if (res.revoked === true) return { allowed: false, reason: 'revoked-credential' };
  if (res.expired === true) return { allowed: false, reason: 'expired-credential' };
  if (res.foreign === true) return { allowed: false, reason: 'foreign-credential' };
  if (res.valid === true || res.ok === true) {
    return {
      allowed: true,
      scopes: Array.isArray(res.scopes) ? res.scopes.map((s) => String(s)) : null,
    };
  }
  return { allowed: false, reason: 'invalid-credential' };
}

export function scopeAllows(scopes, requiredScope) {
  if (!Array.isArray(scopes)) return true;
  if (scopes.includes('*') || scopes.includes('mcp:*')) return true;
  if (requiredScope === 'read') return scopes.includes('mcp:read') || scopes.includes('read') || scopes.includes('mcp:propose');
  if (requiredScope === 'propose') return scopes.includes('mcp:propose') || scopes.includes('propose');
  return false;
}

export function stripIdempotencyKey(args) {
  if (!args || typeof args !== 'object') return {};
  const copy = { ...args };
  delete copy.idempotencyKey;
  return copy;
}

export function toolResultPayload(payload, isError = false) {
  const safe = redactDeep(payload);
  return {
    content: [{ type: 'text', text: JSON.stringify(safe) }],
    structuredContent: safe,
    ...(isError ? { isError: true } : {}),
  };
}
