// What an outside AI helper may ask for: its tools, its pages and its ready-made questions.
import { buildAttentionSignals } from '../lib/attention-signals.js';
import { fieldsForTarget, WRITE_TARGETS } from '../lib/intel-write-registry.js';
import { INTEL_TOOL_SCHEMAS, runIntelTool } from '../lib/publisher-intel-tools.js';
import { PROTOTYPE_KEYS, scrubString } from './mcp-redact.js';
import { MCP_PROTOCOL_VERSION, SUPPORTED_PROTOCOL_VERSIONS } from './mcp-words.js';
import { inspect, shopTool } from './planner.js';
import { SEPARATE_CONFIRM_KINDS } from './proposal-graph.js';
import { workflows, workTool } from './work.js';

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

const FORBIDDEN_WRITE_NAME_RE =
  /^(?:write|save|update|delete|remove|drop|erase|create|insert|set|put|patch|post|send|email|mail|reply|pay|charge|refund|void|purchase|buy|transmit|manifest|execute|apply|commit|approve|confirm|mutate|mark|record|issue|submit|cancel|reconcile|reset|wipe|grant|revoke)/i;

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

export function defaultToolRegistry() {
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

export function buildAgentContext(redactedSnapshot, today) {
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

export function readResource(uri, agentCtx, mode) {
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

export function buildPromptText(name, args, agentCtx) {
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
