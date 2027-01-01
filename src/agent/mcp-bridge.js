// Phase Two · Step 7: External proposal access via standard MCP (2025-11-25).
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

import { shopTool, inspect, areas } from './planner.js';
import { workTool, prepareWork, workflows } from './work.js';
import { SEPARATE_CONFIRM_KINDS } from './proposal-graph.js';
import { buildAttentionSignals } from '../lib/attention-signals.js';
import { INTEL_TOOL_SCHEMAS, runIntelTool } from '../lib/publisher-intel-tools.js';
import { WRITE_TARGETS, fieldsForTarget } from '../lib/intel-write-registry.js';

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

const DEFAULT_APP_HQ_URL = '/agent-hq';
const READ_TOOL_NAMES = new Set([
  'inspectShop',
  'queryLedger',
  'querySales',
  'queryExpenses',
  'queryEvents',
  'queryCatalog',
  'findAnomalies',
  'findMissingCosts',
]);
const PROPOSE_TOOL_NAMES = new Set(['proposeEdits', 'prepareWork']);

// Invisible Unicode / bidi controls stripped from all external text.
const INVISIBLE_RE =
  /[\u0000-\u0008\u000B-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]/gu;

// Top-level or nested object keys that must never leave the app.
const REDACT_KEY_RE =
  /^(?:api[_-]?key|access[_-]?key|secret[_-]?key|private[_-]?key|signing[_-]?key|encryption[_-]?key|service[_-]?key|master[_-]?key|license[_-]?key|(?:stripe|shippo|gemini|google|client|webhook|auth|oauth|session|bearer|refresh|id|canadapost|chitchats|sheet|gmail)[_-]?(?:key|token|secret)|.*(?:apikey|password|passwd|credential|privatekey|authorization|authheader|bearer|cookie|oauth|webhooksecret)|token|tokens|secret|secrets|auth|credentials|apikeys|env|firebaseconfig|mailbox|inbox|rawemails|emailmessages|sessions|email|emails|.*email|mailto|replyto|cc|bcc|phone|phones|.*phone|tel|telephone|mobile|fax|address|addresses|.*address\d*|street\d*|apt|suite|postal|postalcode|zip|zipcode|.*postal|.*zip|body|.*body|raw|rawmessage|rawpayload|rawheaders|html|snippet|emailmsgid|gmailmsgid|receipt|receipturl|receiptcloudurl|receiptdata|receiptfiles|cardnumber|accountnumber|routingnumber|iban|ssn|sin|taxid)$/i;

const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const EMAIL_VALUE_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const BEARER_VALUE_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const STRIPE_KEY_RE = /\b(?:sk|rk|pk|whsec)_(?:live|test)_[A-Za-z0-9]{8,}\b/g;
const GOOGLE_KEY_RE = /\bAIza[0-9A-Za-z_-]{20,}\b/g;
const PREFIXED_TOKEN_RE = /\b(?:ghp|gho|ghu|ghs|ghr|shippo_live|shippo_test)_[A-Za-z0-9_]{8,}\b/g;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const AWS_KEY_RE = /\bAKIA[0-9A-Z]{16}\b/g;
// Requires separator grouping so ISBNs (9780143127741 / 978-0-14-312774-1) and
// ISO dates (2026-12-20) are preserved while phone numbers are redacted.
const PHONE_VALUE_RE = /(?<!\d)(?:\+\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}(?!\d)/g;

const FORBIDDEN_WRITE_NAME_RE =
  /^(?:write|save|update|delete|remove|drop|erase|create|insert|set|put|patch|post|send|email|mail|reply|pay|charge|refund|void|purchase|buy|transmit|manifest|execute|apply|commit|approve|confirm|mutate|mark|record|issue|submit|cancel|reconcile|reset|wipe|grant|revoke)/i;

function scrubString(value) {
  return String(value)
    .replace(INVISIBLE_RE, '')
    .replace(BEARER_VALUE_RE, 'Bearer [redacted-token]')
    .replace(STRIPE_KEY_RE, '[redacted-key]')
    .replace(GOOGLE_KEY_RE, '[redacted-key]')
    .replace(PREFIXED_TOKEN_RE, '[redacted-key]')
    .replace(JWT_RE, '[redacted-token]')
    .replace(AWS_KEY_RE, '[redacted-key]')
    .replace(EMAIL_VALUE_RE, '[redacted-email]')
    .replace(PHONE_VALUE_RE, '[redacted-phone]');
}

function shouldRedactKey(key) {
  if (PROTOTYPE_KEYS.has(key)) return true;
  if (REDACT_KEY_RE.test(key)) return true;
  return false;
}

function redactDeep(value, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  const kind = typeof value;
  if (kind === 'string') return scrubString(value);
  if (kind === 'number' || kind === 'boolean') return value;
  if (kind !== 'object') return undefined;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (seen.has(value)) return undefined;
  seen.add(value);

  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) {
      const cleaned = redactDeep(item, seen);
      if (cleaned !== undefined) out.push(cleaned);
    }
    return out;
  }

  const out = {};
  const hasReceiptMaterial =
    Object.prototype.hasOwnProperty.call(value, 'receipt') ||
    Object.prototype.hasOwnProperty.call(value, 'receiptCloudAt') ||
    Object.prototype.hasOwnProperty.call(value, 'receiptFiles');
  const receiptPresent =
    Boolean(value.receipt) ||
    Boolean(value.receiptCloudAt) ||
    (Array.isArray(value.receiptFiles) && value.receiptFiles.length > 0);

  for (const [k, v] of Object.entries(value)) {
    if (shouldRedactKey(k)) continue;
    const cleaned = redactDeep(v, seen);
    if (cleaned !== undefined) out[k] = cleaned;
  }

  if (hasReceiptMaterial && !Object.prototype.hasOwnProperty.call(out, 'hasReceipt')) {
    out.hasReceipt = receiptPresent;
  }
  return out;
}

/**
 * Produces a deep redacted copy of a shop backup snapshot suitable for external
 * MCP reads and offline validation. Strips secrets, tokens, API keys, raw
 * emails/phones/addresses, mailbox bodies, and inline PII/token patterns.
 */
export function redactSnapshotForMcp(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    return { books: {}, states: {}, taxCenter: { businessExpenses: [], tripBudgets: {} }, mcpRedacted: true };
  }
  const redacted = redactDeep(snapshot);
  return {
    ...redacted,
    mcpRedacted: true,
  };
}

function normalizeJsonSchema(node) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    return { type: 'object', properties: {} };
  }
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (PROTOTYPE_KEYS.has(k)) continue;
    if (k === 'type' && typeof v === 'string') {
      out.type = v.toLowerCase();
    } else if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
      const props = {};
      for (const [pk, pv] of Object.entries(v)) {
        if (PROTOTYPE_KEYS.has(pk)) continue;
        props[pk] = normalizeJsonSchema(pv);
      }
      out.properties = props;
    } else if (k === 'items' && v && typeof v === 'object') {
      out.items = normalizeJsonSchema(v);
    } else if (Array.isArray(v)) {
      out[k] = [...v];
    } else {
      out[k] = v;
    }
  }
  return out;
}

/** Returns true when a tool definition or name represents a direct write/destructive action. */
export function isForbiddenWriteTool(toolOrName) {
  if (typeof toolOrName === 'string') {
    const name = toolOrName.trim();
    if (!name) return false;
    if (READ_TOOL_NAMES.has(name) || PROPOSE_TOOL_NAMES.has(name)) return false;
    if (/^(?:propose|stage|prepare|draft)[A-Z_]/.test(name)) return false;
    return FORBIDDEN_WRITE_NAME_RE.test(name);
  }
  if (!toolOrName || typeof toolOrName !== 'object') return false;
  if (
    toolOrName.writesBusinessData === true ||
    toolOrName.directWrite === true ||
    toolOrName.destructive === true ||
    toolOrName.mutates === true ||
    toolOrName.access === 'write' ||
    toolOrName.mode === 'write' ||
    toolOrName.annotations?.destructiveHint === true
  ) {
    return true;
  }
  return isForbiddenWriteTool(String(toolOrName.name || ''));
}

function classifyToolAccess(tool) {
  const name = String(tool?.name || '');
  if (tool?.access === 'propose' || PROPOSE_TOOL_NAMES.has(name) || /^(?:propose|stage|prepare|draft)[A-Z_]/.test(name)) {
    return 'propose';
  }
  if (tool?.access === 'read' || READ_TOOL_NAMES.has(name) || tool?.annotations?.readOnlyHint === true) {
    return 'read';
  }
  // Fail-closed: unknown tools without explicit read/propose classification are not exposed.
  return null;
}

function defaultToolRegistry() {
  return [shopTool, workTool, ...INTEL_TOOL_SCHEMAS];
}

/**
 * Derives MCP tool definitions and risk annotations from the app's tool registry.
 * Strictly read or propose only — any tool capable of direct writes or
 * destructive changes is excluded.
 */
export function deriveMcpTools(registry = defaultToolRegistry()) {
  const list = Array.isArray(registry) ? registry : [];
  const tools = [];
  const seen = new Set();

  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const name = String(raw.name || '').trim();
    if (!name || seen.has(name) || PROTOTYPE_KEYS.has(name)) continue;
    if (isForbiddenWriteTool(raw)) continue;

    const access = classifyToolAccess(raw);
    if (!access) continue;
    seen.add(name);

    const schema = normalizeJsonSchema(raw.inputSchema || raw.parameters);
    if (!schema.type) schema.type = 'object';
    if (!schema.properties) schema.properties = {};
    if (access === 'propose' && !Object.prototype.hasOwnProperty.call(schema.properties, 'idempotencyKey')) {
      schema.properties.idempotencyKey = {
        type: 'string',
        description: 'Optional caller-chosen key so retrying the same proposal returns the existing staged record.',
      };
    }

    const annotations =
      access === 'read'
        ? {
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
          }
        : {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
          };

    tools.push({
      name,
      description: scrubString(raw.description || ''),
      inputSchema: schema,
      annotations,
    });
  }

  return tools;
}

export const MCP_RESOURCES = Object.freeze([
  Object.freeze({
    uri: 'shop://catalog',
    name: 'Catalog',
    description: 'Redacted book catalog, derived stock levels, pricing, channel mix, and break-even status.',
    mimeType: 'application/json',
  }),
  Object.freeze({
    uri: 'shop://briefing',
    name: 'Briefing',
    description: 'Redacted cross-shop briefing across inventory, consignment, authors, money, orders, and setup.',
    mimeType: 'application/json',
  }),
  Object.freeze({
    uri: 'shop://attention',
    name: 'Attention',
    description: 'Current attention signals derived from the shop snapshot without raw customer contact details.',
    mimeType: 'application/json',
  }),
  Object.freeze({
    uri: 'shop://policy',
    name: 'Policy',
    description: 'Read/propose-only safety boundary, separate confirmation rules, and approval requirements.',
    mimeType: 'application/json',
  }),
]);

export const MCP_PROMPTS = Object.freeze([
  Object.freeze({
    name: 'morning-triage',
    description: 'Prioritized morning triage of urgent signals, overdue invoices, unshipped orders, and stock risks.',
    arguments: [
      { name: 'bookId', description: 'Optional book ID to narrow triage.', required: false },
    ],
  }),
  Object.freeze({
    name: 'fair-close',
    description: 'Post-fair or event review checklist covering stock reconciliation, margin, and missing receipts.',
    arguments: [
      { name: 'event', description: 'Optional event or trip name.', required: false },
      { name: 'date', description: 'Optional YYYY-MM-DD event date.', required: false },
    ],
  }),
  Object.freeze({
    name: 'overdue-followup',
    description: 'Draft-only review of overdue sent invoices and quiet consignment stores without sending email.',
    arguments: [
      { name: 'bookId', description: 'Optional book ID to inspect.', required: false },
      { name: 'store', description: 'Optional store name filter.', required: false },
    ],
  }),
  Object.freeze({
    name: 'month-close',
    description: 'Month-end close review covering bank reconciliation, receipts, FX gaps, duplicates, and subscriptions.',
    arguments: [
      { name: 'month', description: 'Optional YYYY-MM month to close.', required: false },
    ],
  }),
]);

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

function jsonRpcResult(id, result) {
  return {
    jsonrpc: '2.0',
    id,
    result: redactDeep(result),
  };
}

function jsonRpcError(id, code, message, data) {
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

function isValidId(id) {
  return id === null || typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id));
}

function parseIncomingRequest(rawOrMessage) {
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

function buildAgentContext(redactedSnapshot, today) {
  const rawBooks = redactedSnapshot?.books;
  const books = {};
  const booksList = [];

  if (Array.isArray(rawBooks)) {
    for (const b of rawBooks) {
      if (!b || typeof b !== 'object' || !b.id) continue;
      books[b.id] = b;
      booksList.push(b);
    }
  } else if (rawBooks && typeof rawBooks === 'object') {
    for (const [id, b] of Object.entries(rawBooks)) {
      if (!b || typeof b !== 'object' || PROTOTYPE_KEYS.has(id)) continue;
      const entry = b.id ? b : { id, ...b };
      books[id] = entry;
      booksList.push(entry);
    }
  }

  const states =
    redactedSnapshot?.states && typeof redactedSnapshot.states === 'object' ? redactedSnapshot.states : {};
  const taxCenter =
    redactedSnapshot?.taxCenter && typeof redactedSnapshot.taxCenter === 'object'
      ? redactedSnapshot.taxCenter
      : { businessExpenses: [], tripBudgets: {}, recurring: [], settings: { baseCurrency: 'CAD' } };
  const tripsSummary =
    redactedSnapshot?.tripsSummary && typeof redactedSnapshot.tripsSummary === 'object'
      ? redactedSnapshot.tripsSummary
      : {};
  const effectiveToday =
    typeof redactedSnapshot?.today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(redactedSnapshot.today)
      ? redactedSnapshot.today
      : today;

  const input = {
    books: booksList,
    states,
    today: effectiveToday,
    sheets: redactedSnapshot?.sheets,
    sync: redactedSnapshot?.sync,
    integrations: redactedSnapshot?.integrations,
    submissions: redactedSnapshot?.submissions,
    openCall: redactedSnapshot?.openCall,
    taxCenter,
    tripsSummary,
    automation: redactedSnapshot?.automation,
  };

  const attentionSignals = buildAttentionSignals(input);

  const ctx = {
    books,
    states,
    taxCenter,
    tripsSummary,
    today: effectiveToday,
    input,
    attentionSignals,
    expenseCategories: redactedSnapshot?.expenseCategories,
    buildLedger: typeof redactedSnapshot?.buildLedger === 'function' ? redactedSnapshot.buildLedger : undefined,
    recognizedRevenue:
      typeof redactedSnapshot?.recognizedRevenue === 'function' ? redactedSnapshot.recognizedRevenue : undefined,
  };
  ctx.agentContext = () => ctx;
  return ctx;
}

function readPolicyPayload(mode) {
  return {
    protocolVersion: MCP_PROTOCOL_VERSION,
    supportedProtocolVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
    mode,
    origin: 'mcp-external',
    directWritesAllowed: false,
    requiresPublisherApproval: true,
    readResources: MCP_RESOURCES.map((r) => r.uri),
    writableProposalTargets: Object.entries(WRITE_TARGETS).map(([target, meta]) => ({
      target,
      label: meta.label,
      fields: fieldsForTarget(target),
    })),
    workReviewAreas: Object.keys(workflows),
    separateConfirmationRequired: Object.entries(SEPARATE_CONFIRM_KINDS).map(([kind, meta]) => ({
      kind,
      label: meta.label,
      irreversible: meta.irreversible,
      cannotUndo: meta.cannotUndo,
    })),
    prohibitedActions: [
      'Direct ledger, catalog, sale, invoice, or expense writes',
      'Sending emails or invoice reminders',
      'Recording or submitting payments and refunds',
      'Buying or voiding shipping labels or transmitting manifests',
      'Permanent deletions or changing automation rules',
      'Self-approving staged proposals',
    ],
  };
}

function readResource(uri, agentCtx, mode) {
  if (uri === 'shop://catalog') {
    return runIntelTool('queryCatalog', {}, agentCtx);
  }
  if (uri === 'shop://briefing') {
    return inspect(agentCtx, 'overview');
  }
  if (uri === 'shop://attention') {
    return agentCtx.attentionSignals;
  }
  if (uri === 'shop://policy') {
    return readPolicyPayload(mode);
  }
  return null;
}

function buildPromptText(name, args, agentCtx) {
  const plan = args.store ? { store: String(args.store) } : {};
  const briefing = inspect(agentCtx, 'overview', args.bookId || '', plan);
  const signalLines = briefing.signals
    .slice(0, 12)
    .map((s) => `- [${s.status}] ${s.label}: ${s.detail}`)
    .join('\n');
  const guardrail =
    'Boundary: Read and propose only. Do not claim to write records, send emails, pay bills, or buy labels. Stage any suggested action as a proposal for publisher approval in Agent HQ.';

  if (name === 'morning-triage') {
    return [
      `Morning triage for ${agentCtx.today}${args.bookId ? ` (book: ${args.bookId})` : ''}.`,
      `Books loaded: ${briefing.rows.length}. Attention signals: ${briefing.signals.length}.`,
      signalLines || '- No active attention signals.',
      'Summarize urgent risks first, distinguish confirmed facts from missing data, and stage only read-checked review proposals.',
      guardrail,
    ].join('\n\n');
  }

  if (name === 'fair-close') {
    const label = args.event ? ` (${args.event})` : '';
    const dateNote = args.date ? ` dated ${args.date}` : '';
    return [
      `Fair close review${label}${dateNote}.`,
      `Check stock remaining vs publisher availability (${briefing.rows.length} books loaded), confirm cash/card totals per currency without mixing currencies, list missing receipts (${briefing.missingReceipts.length}), and flag possible duplicate expenses (${briefing.checks?.duplicateExpenses || 0}).`,
      guardrail,
    ].join('\n\n');
  }

  if (name === 'overdue-followup') {
    const storeFilter = String(args.store || '').trim().toLowerCase();
    const rawStates = agentCtx.states || {};
    const invoices = briefing.rows.flatMap((r) => {
      const rawInvoices = rawStates[r.id]?.invoices || [];
      return (r.invoices || [])
        .filter((inv) => {
          if (!storeFilter) return true;
          const raw = rawInvoices.find((ri) => String(ri?.id) === String(inv.id));
          return String(raw?.storeName || '').toLowerCase().includes(storeFilter);
        })
        .map((i) => `- ${r.title}: ${i.num || i.id} (${i.status}, due ${i.due || 'unset'}, owed ${i.owed} ${i.currency})`);
    });
    return [
      `Overdue invoice and quiet store review${args.bookId ? ` (book: ${args.bookId})` : ''}${args.store ? ` (filter: ${args.store})` : ''}.`,
      `Quiet stores: ${briefing.quietStores}.`,
      invoices.slice(0, 20).join('\n') || '- No open invoices found.',
      'Draft polite follow-up wording without recipient addresses and stage review steps via prepareWork. Never send messages directly.',
      guardrail,
    ].join('\n\n');
  }

  if (name === 'month-close') {
    const month = args.month || agentCtx.today.slice(0, 7);
    return [
      `Month-end close review for ${month}.`,
      `Missing receipts: ${briefing.missingReceipts.length}. Duplicate expenses: ${briefing.checks?.duplicateExpenses || 0}. Duplicate subscriptions: ${briefing.checks?.duplicateSubscriptions || 0}. Missing FX rates: ${briefing.checks?.missingRates || 0}. Shared receipt groups: ${briefing.checks?.sharedReceiptGroups || 0}.`,
      'Walk through bank reconciliation gaps, unbilled consignment sales, unverified shipping labels, and currency separation before proposing any corrections.',
      guardrail,
    ].join('\n\n');
  }

  return null;
}

function extractCredential(context, params) {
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

function normalizeValidatorResult(res) {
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

function scopeAllows(scopes, requiredScope) {
  if (!Array.isArray(scopes)) return true;
  if (scopes.includes('*') || scopes.includes('mcp:*')) return true;
  if (requiredScope === 'read') return scopes.includes('mcp:read') || scopes.includes('read') || scopes.includes('mcp:propose');
  if (requiredScope === 'propose') return scopes.includes('mcp:propose') || scopes.includes('propose');
  return false;
}

function stripIdempotencyKey(args) {
  if (!args || typeof args !== 'object') return {};
  const copy = { ...args };
  delete copy.idempotencyKey;
  return copy;
}

function toolResultPayload(payload, isError = false) {
  const safe = redactDeep(payload);
  return {
    content: [{ type: 'text', text: JSON.stringify(safe) }],
    structuredContent: safe,
    ...(isError ? { isError: true } : {}),
  };
}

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
