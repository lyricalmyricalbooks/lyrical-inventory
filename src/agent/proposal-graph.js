// How proposals on different screens depend on each other.
//
// Extends safe, preview-first approvals beyond book expenses to bank decisions,
// consignment movements, sales, invoices, catalog changes, and author
// submissions — reusing the app's existing invoice math/numbering, Bank Check
// cleaner, locked-period checks, and writable-field registry.
//
// Pure and dependency-free of DOM/Firebase: recalculates dependent items live
// whenever the publisher selects, deselects, postpones, or corrects a field.

import { computeInvoiceTotals, deriveInvoiceBookIds, buildInvoiceNumber, nextInvoiceSeq } from '../lib/invoices.js';
import { getBookCurrencyCode, normalizeCurrencyCode, roundCents } from '../lib/money.js';
import { cleanBankData } from '../lib/bank-sort.js';
import { lockedBankPeriodFor } from '../lib/bank-reconcile.js';
import { prepareFieldValue } from '../lib/intel-write-registry.js';

export const PROPOSAL_KINDS = Object.freeze([
  'expense',
  'bankDecision',
  'consignmentMove',
  'sale',
  'invoice',
  'catalogChange',
  'authorSubmission',
]);

/** Actions that may NEVER be bundled into a batch approval — each needs its own prompt. */
export const SEPARATE_CONFIRM_KINDS = Object.freeze({
  message: {
    label: 'Send message',
    irreversible: true,
    cannotUndo: 'Once sent, an email or reminder cannot be unsent from the recipient’s inbox.',
    correctiveWorkflow: 'Send a follow-up correction message after checking the recipient address.',
  },
  payment: {
    label: 'Record or send payment',
    irreversible: true,
    cannotUndo: 'An external payment transfer cannot be cancelled automatically once submitted.',
    correctiveWorkflow: 'Record a refund, credit note, or offsetting payment entry after bank confirmation.',
  },
  refund: {
    label: 'Issue refund',
    irreversible: true,
    cannotUndo: 'Once a refund is issued to a buyer or carrier, it cannot be un-requested.',
    correctiveWorkflow: 'Track refund arrival or record a replacement charge with separate approval.',
  },
  labelPurchase: {
    label: 'Purchase shipping label',
    irreversible: true,
    cannotUndo: 'Buying a label charges your carrier account immediately.',
    correctiveWorkflow: 'Void or request a refund for the label before drop-off.',
  },
  labelVoid: {
    label: 'Void shipping label',
    irreversible: true,
    cannotUndo: 'A voided label cannot be mailed or restored.',
    correctiveWorkflow: 'Buy a replacement label separately if the parcel still needs to ship.',
  },
  manifest: {
    label: 'Transmit carrier manifest',
    irreversible: true,
    cannotUndo: 'A transmitted manifest closes that batch with Canada Post and cannot be recalled.',
    correctiveWorkflow: 'Contact Canada Post for post-manifest adjustments or refund individual eligible labels.',
  },
  deletion: {
    label: 'Delete record',
    irreversible: true,
    cannotUndo: 'Permanent deletion removes the record outside normal void history.',
    correctiveWorkflow: 'Prefer voiding financial rows, or restore from a verified backup snapshot.',
  },
  automationChange: {
    label: 'Change automation or rule',
    irreversible: false,
    cannotUndo: 'New schedules or auto-rules affect future runs until turned off.',
    correctiveWorkflow: 'Pause, revert, or delete the rule in Settings or Bank Check.',
  },
});

const KIND_IRREVERSIBILITY = Object.freeze({
  expense: {
    irreversible: false,
    cannotUndo: 'Saved expenses can be voided or edited, unless locked inside a reconciled bank period.',
    correctiveWorkflow: 'Edit or void the expense from the book’s Expenses tab, or reopen the bank period first.',
  },
  bankDecision: {
    irreversible: false,
    cannotUndo: 'Unlocked bank answers, rules, and links can be reversed; locked statement periods cannot be altered.',
    correctiveWorkflow: 'Move the charge back to To review in Bank Check (or reopen the locked reconciliation first).',
  },
  consignmentMove: {
    irreversible: false,
    cannotUndo: 'Stock and shelf counts can be restored by voiding the movement, except copies already billed on a sent invoice.',
    correctiveWorkflow: 'Void the consignment entry or amend the linked draft invoice first.',
  },
  sale: {
    irreversible: false,
    cannotUndo: 'Unpaid or un-shipped sales can be voided; payments, receipts, or sent emails cannot be undone.',
    correctiveWorkflow: 'Void the sale in History (which restores stock) and issue any payment refund separately.',
  },
  invoice: {
    irreversible: true,
    cannotUndo: 'Allocated invoice numbers are never reused once saved or sent.',
    correctiveWorkflow: 'Amend a draft invoice, or cancel/issue a credit note for a sent invoice.',
  },
  catalogChange: {
    irreversible: false,
    cannotUndo: 'Catalog fields can be edited back; author email/password boundaries are never editable here.',
    correctiveWorkflow: 'Restore the prior field value from Activity or Edit Book.',
  },
  authorSubmission: {
    irreversible: true,
    cannotUndo: 'Settled author records cannot be altered automatically after payout.',
    correctiveWorkflow: 'Create a separate adjustment entry on the next settlement cycle.',
  },
});

/** Plain-language irreversibility disclosure and corrective workflow for any item or sensitive action. */
export function irreversibilityInfo(kind) {
  return SEPARATE_CONFIRM_KINDS[kind] || KIND_IRREVERSIBILITY[kind] || {
    irreversible: false,
    cannotUndo: 'Review this item in its original screen before changing it.',
    correctiveWorkflow: 'Reverse or edit from the owning screen.',
  };
}

/**
 * Enforces separate confirmation for sensitive actions. Never allows silent or
 * batch execution: callers must supply a dedicated `confirmFn` per action.
 */
export async function requireSeparateConfirmation(kind, details, confirmFn) {
  const spec = SEPARATE_CONFIRM_KINDS[kind];
  if (!spec) throw new Error(`Unknown sensitive action kind: ${String(kind)}`);
  if (typeof confirmFn !== 'function') {
    return { confirmed: false, reason: 'confirmation-required', spec };
  }
  const summaryRows = [
    ['Action', spec.label],
    ['Exact record', details?.record || '—'],
    ...(details?.recipient ? [['Recipient', details.recipient]] : []),
    ...(details?.amount != null ? [['Amount', `${roundCents(Number(details.amount) || 0).toFixed(2)} ${details.currency || ''}`.trim()]] : []),
    ...(details?.timing ? [['Timing', details.timing]] : []),
    ['Cannot undo', spec.cannotUndo],
  ];
  const ok = await confirmFn({
    title: `${spec.label}?`,
    message: `${spec.cannotUndo} ${spec.correctiveWorkflow}`,
    details: summaryRows,
    okLabel: spec.label,
    cancelLabel: 'Cancel',
    danger: !!spec.irreversible,
  });
  return { confirmed: ok === true, spec };
}

function addMoney(map, currency, delta) {
  const code = normalizeCurrencyCode(currency, 'CAD');
  const next = roundCents((map[code] || 0) + (Number(delta) || 0));
  map[code] = next;
}

function addStock(map, bookId, delta) {
  if (!bookId || !delta) return;
  map[bookId] = (map[bookId] || 0) + Number(delta);
}

function itemCurrency(item, books) {
  if (item.currency) return normalizeCurrencyCode(item.currency, 'CAD');
  const book = books?.[item.bookId || item.ownerBookId];
  return book ? getBookCurrencyCode(book) : 'CAD';
}

function cloneItem(item) {
  return {
    ...item,
    after: item.after && typeof item.after === 'object' ? { ...item.after } : item.after,
    before: item.before && typeof item.before === 'object' ? { ...item.before } : item.before,
    sources: Array.isArray(item.sources) ? [...item.sources] : [],
    dependsOn: Array.isArray(item.dependsOn) ? [...item.dependsOn] : [],
    fieldVersions: { ...(item.fieldVersions || {}) },
    fieldEdits: { ...(item.fieldEdits || {}) },
  };
}

/**
 * Builds a cross-screen proposal graph with locked invoice ownership/currency
 * and initial dependency recalculation.
 */
export function createProposalGraph(/** @type {{ id?: any, summary?: string, items?: any[], ctx?: Record<string, any> }} */ { id, summary = 'Shop proposal', items = [], ctx = {} }) {
  const books = ctx.books || {};
  const graph = {
    id: String(id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `pg-${Date.now()}`)),
    summary: String(summary || 'Shop proposal'),
    revision: 1,
    items: items.map((raw) => {
      const item = cloneItem(raw);
      item.status = item.status || 'selected'; // 'selected' | 'deselected' | 'postponed' | 'blocked'
      if (item.kind === 'invoice') {
        // Lock owner book and currency at proposal creation so switching books
        // later never moves the invoice or changes its billing currency.
        const ownerBookId = item.ownerBookId || item.bookId || ctx.activeBook || '';
        item.ownerBookId = ownerBookId;
        item.bookId = ownerBookId;
        item.currency = normalizeCurrencyCode(
          item.currency || (books[ownerBookId] ? getBookCurrencyCode(books[ownerBookId]) : 'CAD'),
          'CAD',
        );
      }
      if (item.kind === 'bankDecision' && item.bankData) {
        item.bankData = cleanBankData(item.bankData);
      }
      item.irreversibility = irreversibilityInfo(item.sensitiveKind || item.kind);
      return item;
    }),
    stockDeltasByBook: {},
    moneyDeltasByCurrency: {},
    blockedReasons: {},
    requiresSeparateConfirm: [],
  };
  return recalculateProposalGraph(graph, ctx);
}

function saleLineForInvoice(item, books) {
  if (item.kind === 'sale') {
    const qty = Math.max(0, Number(item.after?.qty ?? item.qty) || 0);
    const unitPrice = Number(item.after?.price ?? item.unitPrice ?? item.price) || 0;
    return {
      sourceId: item.id,
      bookId: item.bookId,
      description: item.after?.desc || item.description || books?.[item.bookId]?.title || item.bookId,
      qty,
      unitPrice,
      currency: itemCurrency(item, books),
    };
  }
  if (item.kind === 'consignmentMove' && (item.after?.type || item.moveType) === 'Sale') {
    const qty = Math.max(0, Number(item.after?.qty ?? item.qty) || 0);
    const total = Number(item.after?.amountDue ?? item.amountDue) || 0;
    return {
      sourceId: item.id,
      bookId: item.bookId,
      description: item.after?.desc || `${item.after?.storeName || 'Store'} sale (${books?.[item.bookId]?.title || item.bookId})`,
      qty,
      unitPrice: qty > 0 ? roundCents(total / qty) : 0,
      currency: itemCurrency(item, books),
    };
  }
  return null;
}

/**
 * Recalculates dependent invoices, blocked states, stock deltas by book, and
 * money deltas strictly by currency. Preserves every invoice's original
 * `ownerBookId` and `currency` regardless of `ctx.activeBook`.
 */
export function recalculateProposalGraph(inputGraph, /** @type {Record<string, any>} */ ctx = {}) {
  const books = ctx.books || {};
  const states = ctx.states || {};
  const bankData = ctx.bankData || null;
  const year = Number(String(ctx.today || new Date().toISOString()).slice(0, 4)) || new Date().getFullYear();
  const bookList = Object.entries(books).map(([id, b]) => ({ id, ...b }));
  const allInvoices = Object.values(states).flatMap((s) => (Array.isArray(s?.invoices) ? s.invoices : []));

  const items = inputGraph.items.map(cloneItem);
  const byId = new Map(items.map((it) => [it.id, it]));
  const stockDeltasByBook = {};
  const moneyDeltasByCurrency = {};
  const blockedReasons = {};
  const requiresSeparateConfirm = [];

  for (const item of items) {
    // Gate locked bank periods and settled author submissions
    if (item.kind === 'bankDecision') {
      const locked = lockedBankPeriodFor(
        { id: item.bankLineId, bankLine: item.bankLineId, bankAccount: item.after?.bankAccount || item.bankAccount, date: item.after?.date || item.date },
        bankData,
        { isBankLine: true },
      );
      if (locked) {
        item.status = 'blocked';
        blockedReasons[item.id] = locked.reason;
      }
    }
    if (item.kind === 'authorSubmission' && item.settled) {
      item.status = 'blocked';
      blockedReasons[item.id] = 'This author record is already settled. Create a separate adjustment instead.';
    }
    if (item.sensitiveKind && SEPARATE_CONFIRM_KINDS[item.sensitiveKind] && item.status === 'selected') {
      requiresSeparateConfirm.push({
        id: item.id,
        kind: item.sensitiveKind,
        ...SEPARATE_CONFIRM_KINDS[item.sensitiveKind],
      });
    }
  }

  // Recompute dependent invoices first from currently selected source sales/moves
  for (const item of items) {
    if (item.kind !== 'invoice') continue;
    // Never let a book switch overwrite the invoice owner or currency.
    item.bookId = item.ownerBookId;
    item.currency = normalizeCurrencyCode(item.currency, 'CAD');

    const deps = item.dependsOn.map((depId) => byId.get(depId)).filter(Boolean);
    const activeDeps = deps.filter((d) => d.status === 'selected');
    const mismatched = activeDeps.filter((d) => itemCurrency(d, books) !== item.currency);
    if (mismatched.length) {
      blockedReasons[item.id] = `Cannot mix ${mismatched.map((d) => itemCurrency(d, books)).join(', ')} into a ${item.currency} invoice without an established historical rate.`;
      item.status = 'blocked';
      continue;
    }

    const lineItems = activeDeps.map((d) => saleLineForInvoice(d, books)).filter(Boolean);
    const totals = computeInvoiceTotals({
      items: lineItems,
      discountType: item.after?.discountType || 'flat',
      discountValue: item.after?.discountValue || 0,
      taxRate: item.after?.taxRate || 0,
    });
    const bookIds = deriveInvoiceBookIds({ items: lineItems }, item.ownerBookId, bookList);
    const prefix = item.prefix || (item.ownerBookId || 'BOOK').slice(0, 6).toUpperCase();
    const num = item.after?.num || buildInvoiceNumber(prefix, year, nextInvoiceSeq(allInvoices, prefix, year));

    item.after = {
      ...item.after,
      ownerBookId: item.ownerBookId,
      currency: item.currency,
      num,
      bookIds,
      items: lineItems,
      subtotal: totals.subtotal,
      discount: totals.discountAmount,
      tax: totals.taxAmount,
      total: totals.total,
    };
    item.emptyDueToDeps = item.dependsOn.length > 0 && activeDeps.length === 0;
    if (item.emptyDueToDeps) {
      item.effectiveStatus = 'skipped-empty';
    } else {
      item.effectiveStatus = item.status;
    }
  }

  // Compute stock deltas per book and money deltas strictly per currency
  for (const item of items) {
    if (item.status !== 'selected' || item.effectiveStatus === 'skipped-empty') continue;
    const cur = itemCurrency(item, books);
    if (item.kind === 'expense') {
      addMoney(moneyDeltasByCurrency, cur, -(Number(item.after?.amount) || 0));
    } else if (item.kind === 'sale') {
      const qty = Number(item.after?.qty) || 0;
      const price = Number(item.after?.price) || 0;
      addStock(stockDeltasByBook, item.bookId, -qty);
      addMoney(moneyDeltasByCurrency, cur, roundCents(qty * price));
    } else if (item.kind === 'consignmentMove') {
      const type = item.after?.type || item.moveType;
      const qty = Number(item.after?.qty) || 0;
      if (type === 'Shipment') addStock(stockDeltasByBook, item.bookId, -qty);
      else if (type === 'Return' && String(item.after?.cond || 'Good').startsWith('Good')) {
        addStock(stockDeltasByBook, item.bookId, qty);
      } else if (type === 'Sale') {
        addMoney(moneyDeltasByCurrency, cur, Number(item.after?.amountDue) || 0);
      }
    } else if (item.kind === 'invoice') {
      // Invoice billing tracks receivable amount separately from cash sales so
      // consignment sales linked into an invoice are never double-counted in revenue.
      item.receivableByCurrency = { [item.currency]: roundCents(Number(item.after?.total) || 0) };
    }
  }

  return {
    ...inputGraph,
    items,
    stockDeltasByBook,
    moneyDeltasByCurrency,
    blockedReasons,
    requiresSeparateConfirm,
  };
}

/** Toggle select, deselect, or postpone on a single proposal item and recalculate dependents. */
export function setProposalItemStatus(graph, itemId, nextStatus, /** @type {Record<string, any>} */ ctx = {}) {
  if (!['selected', 'deselected', 'postponed'].includes(nextStatus)) {
    throw new Error(`Invalid proposal status: ${nextStatus}`);
  }
  const items = graph.items.map((it) => (it.id === itemId && it.status !== 'blocked' ? { ...it, status: nextStatus } : it));
  return recalculateProposalGraph({ ...graph, revision: (graph.revision || 1) + 1, items }, ctx);
}

/**
 * Applies a single field-specific correction to one proposal item:
 *   - Leaves newer edits on ALL other fields untouched.
 *   - Refuses stale concurrent edits if `expectedFieldVersion` does not match.
 *   - Rejects editing an invoice's `ownerBookId` or `currency` silently.
 *   - Validates catalog fields through `prepareFieldValue`.
 */
export function applyFieldCorrection(
  graph,
  itemId,
  field,
  value,
  { expectedFieldVersion = null, liveRecord = null, ctx = {} } = {},
) {
  const target = graph.items.find((it) => it.id === itemId);
  if (!target) throw new Error('Proposal item not found.');
  if (target.kind === 'invoice' && (field === 'ownerBookId' || field === 'currency')) {
    throw new Error('Invoice owner book and currency are locked. Create a new invoice proposal to change them.');
  }
  const currentVersion = Number(target.fieldVersions?.[field] || 0);
  if (expectedFieldVersion != null && currentVersion !== Number(expectedFieldVersion)) {
    throw new Error(`Field "${field}" was updated since you opened it. Refresh before editing.`);
  }
  if (liveRecord && target.before && Object.hasOwn(target.before, field) && liveRecord[field] !== target.before[field]) {
    throw new Error(`Field "${field}" changed on the live record. Refresh before editing.`);
  }

  let nextValue = value;
  if (target.kind === 'catalogChange') {
    const checked = prepareFieldValue(target.target || 'book', field, value, ctx);
    if (!checked.ok) throw new Error(checked.error);
    nextValue = checked.value;
  } else if (['qty', 'price', 'amount', 'amountDue', 'taxRate', 'discountValue'].includes(field)) {
    const num = Number(value);
    if (!Number.isFinite(num) || num < 0) throw new Error(`Enter a valid non-negative number for ${field}.`);
    nextValue = num;
  }

  const items = graph.items.map((it) => {
    if (it.id !== itemId) return it;
    return {
      ...it,
      after: { ...(it.after || {}), [field]: nextValue },
      fieldVersions: { ...(it.fieldVersions || {}), [field]: currentVersion + 1 },
      fieldEdits: { ...(it.fieldEdits || {}), [field]: { value: nextValue, at: Date.now() } },
    };
  });
  return recalculateProposalGraph({ ...graph, revision: (graph.revision || 1) + 1, items }, ctx);
}

/**
 * Checks per-record conflicts before reversing an executed item, or returns
 * the corrective workflow when an action cannot be safely reversed.
 */
export function previewReversal(execution, { liveRecord = null, bankData = null } = {}) {
  const info = irreversibilityInfo(execution?.sensitiveKind || execution?.kind);
  if (execution?.sensitiveKind && SEPARATE_CONFIRM_KINDS[execution.sensitiveKind]?.irreversible) {
    return { canReverse: false, reason: info.cannotUndo, correctiveWorkflow: info.correctiveWorkflow };
  }
  if (execution?.kind === 'invoice' && execution?.sent) {
    return { canReverse: false, reason: info.cannotUndo, correctiveWorkflow: info.correctiveWorkflow };
  }
  if (execution?.kind === 'authorSubmission' && execution?.settled) {
    return { canReverse: false, reason: info.cannotUndo, correctiveWorkflow: info.correctiveWorkflow };
  }
  const locked = lockedBankPeriodFor(liveRecord || execution?.record || {}, bankData, {
    isBankLine: execution?.kind === 'bankDecision',
  });
  if (locked) {
    return { canReverse: false, reason: locked.reason, correctiveWorkflow: info.correctiveWorkflow };
  }
  if (!liveRecord) {
    return { canReverse: false, reason: 'The record could not be found to check for newer changes.', correctiveWorkflow: info.correctiveWorkflow };
  }
  const after = execution?.after || {};
  const conflicts = Object.keys(after).filter((k) => Object.hasOwn(liveRecord, k) && JSON.stringify(liveRecord[k]) !== JSON.stringify(after[k]));
  if (conflicts.length) {
    return {
      canReverse: false,
      reason: `These fields changed since approval: ${conflicts.join(', ')}. Review the live record first.`,
      conflicts,
      correctiveWorkflow: info.correctiveWorkflow,
    };
  }
  return {
    canReverse: true,
    restore: { ...(execution?.before || {}) },
    correctiveWorkflow: info.correctiveWorkflow,
  };
}
