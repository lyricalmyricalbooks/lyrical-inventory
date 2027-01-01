// The list of what the assistant did, and its filters.
import { INVOICE_KINDS } from './home-view.js';
import { escapeHtml } from '../../lib/html.js';
import { BOOK_EXPENSE_OP_TYPE, recoveryActionsForOp } from '../expense-op.js';
import { emptyStateHtml, statusBadge } from '../ui-primitives.js';

export const ACTIVITY_FILTERS = Object.freeze([
  'all',
  'needs-check',
  'agent-approved',
  'automations',
  'failed',
]);

const FILTER_LABELS = {
  all: 'All',
  'needs-check': 'Needs check',
  'agent-approved': 'Agent-approved',
  automations: 'Automations',
  failed: 'Failed',
};

const defaultEsc = (v) => escapeHtml(String(v ?? ''));
const defaultBtn = (esc) => (action, label, id = '', primary = false) =>
  `<button type="button" class="btn sys-target ${primary ? 'gold' : 'ghost'}" data-agent="${esc(action)}" data-key="${esc(id)}">${esc(label)}</button>`;
const defaultLine = (esc) => (name, value) =>
  `<div class="ag-stat"><span>${esc(name)}</span><strong>${esc(value)}</strong></div>`;
const defaultCard = (esc) => (title, content, buttons = '') =>
  `<article class="ag-card"><h3>${esc(title)}</h3>${content}<div class="ag-line">${buttons}</div></article>`;

function isFailedRecord(x) {
  const status = String(x.status || '');
  return (
    x.expenseStatus === 'failed' ||
    x.receiptStatus === 'failed' ||
    x.sheetExportStatus === 'failed' ||
    /^(failed|blocked|error|cancelled|receipt failed)/i.test(status) ||
    ['failed', 'blocked', 'cancelled'].includes(status.toLowerCase())
  );
}

function isNeedsCheckRecord(x) {
  if (x.conflict) return true;
  if (
    x.opType === BOOK_EXPENSE_OP_TYPE &&
    (['unknown', 'not_found'].includes(x.expenseStatus) || x.sheetExportStatus === 'unknown')
  ) {
    return true;
  }
  if (isFailedRecord(x)) return false;
  const status = String(x.status || '');
  return (
    (x.kind === 'proposal' && x.status === 'open') ||
    (x.kind === 'work' && ['open', 'postponed'].includes(x.status)) ||
    (x.kind === 'finding' && x.status === 'open') ||
    ['Investigating', 'Unknown — check before retry', 'Check Sheet export', 'Receipt flagged'].includes(status) ||
    /^(unknown|check |pending|needs )/i.test(status)
  );
}

function isAutomationRecord(x) {
  return (
    x.kind === 'finding' ||
    x.kind === 'check' ||
    x.source === 'mail' ||
    x.source === 'schedule'
  );
}

function isAgentApprovedRecord(x) {
  const status = String(x.status || '').toLowerCase();
  return (
    x.opType === BOOK_EXPENSE_OP_TYPE ||
    x.kind === 'receipt' ||
    x.kind === 'quicklog' ||
    INVOICE_KINDS.includes(x.kind) ||
    (x.kind === 'proposal' && ['applied', 'executed', 'done', 'verified'].includes(status))
  );
}

export function filterActivityRecords(items = [], filter = 'all') {
  const base = (Array.isArray(items) ? items : []).filter((x) => x && !['settings', 'practice', 'removed'].includes(x.kind));
  const key = ACTIVITY_FILTERS.includes(filter) ? filter : 'all';
  if (key === 'all') return base;
  if (key === 'needs-check') return base.filter(isNeedsCheckRecord);
  if (key === 'agent-approved') return base.filter(isAgentApprovedRecord);
  if (key === 'automations') return base.filter(isAutomationRecord);
  if (key === 'failed') return base.filter(isFailedRecord);
  return base;
}

function badgeKindForRecord(x) {
  if (x.conflict || x.expenseStatus === 'unknown' || x.sheetExportStatus === 'unknown') return 'unknown';
  if (isFailedRecord(x)) return 'failed';
  const s = String(x.status || '').toLowerCase();
  if (x.undoneAt || s === 'applied' || s === 'saved locally') return 'done';
  if (s === 'verified' || x.expenseStatus === 'verified') return 'verified';
  if (s === 'checked' || s === 'done' || s === 'reviewed' || s === 'resolved' || s === 'completed') return 'done';
  if (s === 'postponed') return 'postponed';
  if (s === 'withdrawn') return 'cancelled';
  if (s === 'investigating') return 'investigating';
  if (s === 'open') return 'open';
  return s || 'pending';
}

function originLabel(x) {
  if (x.kind === 'finding' || x.source === 'mail' || x.source === 'schedule') {
    return 'Existing scheduled email check';
  }
  if (x.of === 'press') return 'A button you pressed';
  if (x.of === 'entries' && x.logged?.[0]?.kind === 'change') return 'Changed with the assistant';
  if (x.kind === 'quicklog' || x.of === 'entries') return 'Logged from the assistant';
  if (INVOICE_KINDS.includes(x.kind)) return 'Done from the assistant';
  if (x.opType === BOOK_EXPENSE_OP_TYPE || x.kind === 'receipt') {
    return 'Agent-approved change';
  }
  return 'Review record';
}

function reversibilitySummary(x, isExpOp) {
  if (x.conflict) return 'Conflict received — choose which version to keep.';
  if (x.undoneAt) return 'Your books are back to how they were.';
  if (isExpOp) {
    if (x.expenseStatus === 'verified') return 'Saved once. You can undo this.';
    if (x.expenseStatus === 'unknown') return 'Verify saved records before retrying.';
    if (x.expenseStatus === 'failed') return 'Not saved — safe to review and approve again.';
  }
  if (x.kind === 'receipt' && x.of === 'press') return x.items?.length ? 'This one has no Undo.' : x.status === 'Not done' || x.status === 'Changed' ? 'Nothing was done.' : 'It may have gone through. Check before you ask for it again.';
  if ((x.kind === 'receipt' && x.items?.length) || x.kind === 'quicklog' || INVOICE_KINDS.includes(x.kind)) return 'You can undo this.';
  if (x.kind === 'proposal' && x.status === 'open') return 'Draft only — not applied.';
  return 'Recorded for review history.';
}

function renderEntryCard(x, { btn, esc, line, card, hasExecution }) {
  const isExpOp = x.opType === BOOK_EXPENSE_OP_TYPE;
  const rec = isExpOp ? recoveryActionsForOp(x) : null;
  const phases = isExpOp
    ? line('Expense', x.expenseStatus) +
      line('Receipt', x.receiptStatus) +
      line('Sheet export', x.sheetExportStatus === 'queued' ? 'queued, sends by itself' : x.sheetExportStatus) +
      (x.sheetExportError ? `<p>${esc(x.sheetExportError)}</p>` : '') +
      (rec.checkItems.length
        ? `<div><strong>What to check before retrying</strong><ul>${rec.checkItems
            .map((c) => `<li>${esc(c)}</li>`)
            .join('')}</ul></div>`
        : '')
    : '';
  const buttons =
    (x.conflict ? btn('accept', 'Keep newer version', x.id) : '') +
    (isExpOp && rec.canVerify ? btn('verify-op', 'Check saved records', x.id, true) : '') +
    (isExpOp && rec.canRetryExport ? btn('retry-export', 'Retry export', x.id, true) : '') +
    (isExpOp && rec.canRetryExpense ? btn('review-expense-op', 'Review and approve again', x.id) : '') +
    (x.kind === 'work' && x.status === 'postponed' ? btn('reopen', 'Return to approvals', x.id) : '') +
    (x.kind === 'task' && x.status === 'Investigating' ? btn('cancel-task', 'Stop', x.id) : '') +
    (x.kind === 'task' && x.status !== 'cancelled' ? btn('resume', 'Continue', x.id) : '') +
    (x.kind === 'proposal' && x.status === 'open' && x.items?.length && !hasExecution(x.agentId)
      ? btn('restore', 'Review again', x.id)
      : '') +
    (isExpOp && x.expenseStatus === 'verified' ? btn('undo-expense', 'Undo', x.id) : '') +
    (x.kind === 'quicklog' && !x.undoneAt ? btn('undo-log', 'Undo', x.id) : '') +
    (x.kind === 'invoice-made' && !x.undoneAt ? btn('undo-invoice', 'Undo', x.id) : '') +
    (x.kind === 'invoice-paid' && !x.undoneAt ? btn('undo-payment', 'Undo', x.id) : '') +
    (!isExpOp && x.kind === 'receipt' && x.of !== 'press' && x.items?.length && !x.undoneAt
      ? x.of === 'entries'
        ? btn('undo-entries', 'Undo', x.id)
        : x.items.every((i) => i.restore?.length)
        ? btn('undo-edits', 'Undo', x.id)
        : btn('undo', 'Preview undo', x.id)
      : '');

  const parsedDate = x.updated ? new Date(x.updated) : null;
  const timestamp = parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate.toLocaleString() : 'Unknown time';
  const contextLabel = [x.bookTitle || '', timestamp].filter(Boolean).join(' · ') + (x.dirty ? ' · On this device' : '');
  const content = `<p><strong>What changed:</strong> ${esc(x.summary || x.name || 'Shop check')}</p>
    <p><strong>Origin:</strong> ${esc(originLabel(x))}</p>
    <p><strong>Context:</strong> ${esc(contextLabel)}</p>
    <div class="ag-line">${statusBadge(badgeKindForRecord(x), x.conflict ? 'Conflict' : x.status)}<span>${esc(reversibilitySummary(x, isExpOp))}</span></div>
    ${phases}
    ${x.conflict ? '<p>Newer copy received. Your unsynced version is preserved below.</p><pre>' + esc(x.conflict) + '</pre>' : ''}`;
  return card(x.name || 'Shop check', content, buttons);
}

export function renderActivityView(vm = {}) {
  const esc = typeof vm.esc === 'function' ? vm.esc : defaultEsc;
  const btn = typeof vm.btn === 'function' ? vm.btn : defaultBtn(esc);
  const line = typeof vm.line === 'function' ? vm.line : defaultLine(esc);
  const card = typeof vm.card === 'function' ? vm.card : defaultCard(esc);
  const activeFilter = ACTIVITY_FILTERS.includes(vm.filter) ? vm.filter : 'all';
  const items = Array.isArray(vm.items) ? vm.items : [];
  const hasExecution =
    typeof vm.hasExecution === 'function'
      ? vm.hasExecution
      : (agentId) => Boolean(agentId && items.some((r) => r?.id === 'execution-' + agentId));

  const filterBar = `<div class="ag-filter-bar" role="group" aria-label="Filter activity">${ACTIVITY_FILTERS.map(
    (f) =>
      `<button type="button" class="ag-chip sys-target${f === activeFilter ? ' is-active' : ''}" data-agent="act-filter" data-key="${f}" aria-pressed="${f === activeFilter ? 'true' : 'false'}">${esc(FILTER_LABELS[f])}</button>`,
  ).join('')}</div>`;

  const filtered = filterActivityRecords(items, activeFilter);
  if (!filtered.length) {
    return (
      filterBar +
      emptyStateHtml(
        'No matching activity',
        activeFilter === 'all'
          ? 'Completed checks and decisions will appear here.'
          : 'No records match this filter yet.',
        activeFilter === 'all' ? '' : btn('act-filter', 'Show all activity', 'all'),
      )
    );
  }

  const labelById = new Map();
  for (const r of items) {
    if (r?.id && r?.name) labelById.set(r.id, r.name);
  }

  const blocks = [];
  const groupIndex = new Map();
  for (const x of filtered) {
    const groupKey = x.goal || x.task || '';
    const html = renderEntryCard(x, { btn, esc, line, card, hasExecution });
    if (!groupKey) {
      blocks.push({ kind: 'single', html });
      continue;
    }
    if (!groupIndex.has(groupKey)) {
      const entry = {
        kind: 'group',
        key: groupKey,
        title: labelById.get(groupKey) || `Linked activity · ${groupKey}`,
        cards: [],
      };
      groupIndex.set(groupKey, entry);
      blocks.push(entry);
    }
    groupIndex.get(groupKey).cards.push(html);
  }

  const body = blocks
    .map((b) =>
      b.kind === 'single'
        ? b.html
        : `<section class="ag-activity-group" data-group="${esc(b.key)}"><h3>${esc(b.title)}</h3>${b.cards.join('')}</section>`,
    )
    .join('');

  return filterBar + body;
}
