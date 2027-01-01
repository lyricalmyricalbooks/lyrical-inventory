// The cards that wait for a yes, and the form for a cost.
import { escapeHtml } from '../../lib/html.js';
import { areas } from '../planner.js';
import { workflows } from '../work.js';
import { fromWebsite, handedOver, websiteRows } from '../website.js';
import { PART_OPENS, draftHtml, packRows } from './plan-view.js';
import { BOOK_EXPENSE_OP_TYPE, recoveryActionsForOp } from '../expense-op.js';
import { irreversibilityInfo } from '../proposal-graph.js';
import {
  diffBlockHtml,
  emptyStateHtml,
  permissionTierBadge,
  statusBadge,
} from '../ui-primitives.js';

/** Cards that say it all themselves: they need no heading over them and nothing on them is edited row by row. */
export const CARDS = new Set(['entries', 'press']);

const defaultEsc = (v) => escapeHtml(String(v ?? ''));
const defaultBtn = (esc) => (action, label, id = '', primary = false) =>
  `<button type="button" class="btn sys-target ${primary ? 'gold' : 'ghost'}" data-agent="${esc(action)}" data-key="${esc(id)}">${esc(label)}</button>`;
const defaultLine = (esc) => (name, value) =>
  `<div class="ag-stat"><span>${esc(name)}</span><strong>${esc(value)}</strong></div>`;
const defaultCard = (esc) => (title, content, buttons = '', attr = '') =>
  `<article class="ag-card"${attr}><h3>${esc(title)}</h3>${content}<div class="ag-line">${buttons}</div></article>`;

const defaultOptions = (esc) => (items, value) =>
  Object.entries(items)
    .map(([k, v]) => `<option value="${esc(k)}" ${k === value ? 'selected' : ''}>${esc(v)}</option>`)
    .join('');

export function renderEvidenceCard(r, /** @type {{ btn?: any, esc?: any, line?: any, card?: any }} */ { btn, esc, line, card } = {}) {
  const safeEsc = typeof esc === 'function' ? esc : defaultEsc;
  const safeBtn = typeof btn === 'function' ? btn : defaultBtn(safeEsc);
  const safeLine = typeof line === 'function' ? line : defaultLine(safeEsc);
  const safeCard = typeof card === 'function' ? card : defaultCard(safeEsc);
  const f = r.stock;
  if (r.unavailable) return safeCard(r.title, '<p>Waiting for this book to load.</p>');
  let content = '';
  if (f)
    content +=
      safeLine('Publisher / author', f.publisherOnHand + ' / ' + f.authorHeld) +
      safeLine('Sales · 30 / 60 / 90 days', f.volume.join(' / ')) +
      safeLine('Fair copies sold separately', f.fairCopies) +
      safeLine('Pack now / target', f.packed + ' / ' + f.target) +
      safeLine('Projected shortage', f.shortage) +
      (f.uncertain
        ? '<p>Too little history to project regular sales. Shortage covers known commitments only.</p>'
        : safeLine('Depletion without delivery', f.depletionWithoutDelivery || 'No date projected')) +
      (f.conflict ? '<p>Stock records need review before packing.</p>' : '') +
      (f.reorder
        ? safeLine('Suggested print run', f.reorder) +
          safeLine('Estimated cost', f.estimate == null ? 'Enter a unit cost' : f.estimate + ' ' + (f.currency || '')) +
          safeLine('Order by', f.orderBy || 'Enter lead time and deadline')
        : '');
  if (r.author)
    content +=
      safeLine('Author net · ' + (r.currency || ''), r.author.netPayable ?? 'No terms set') +
      safeLine('Open Call waiting', r.author.waiting);
  for (const b of r.balances || []) content += safeLine('Stores owe · ' + b.code, b.outstanding);
  for (const st of r.stores || []) {
    content += safeLine(st.name + ' · on shelf', st.shelf);
    if (st.discrepancy) content += safeLine('Store count differs from ledger', st.ledgerShelf);
    if (st.quiet) content += safeLine('Days since last activity', st.daysSinceActivity);
    if (!st.discrepancy && st.unbilled?.length)
      content += safeBtn('bill', 'Review ' + st.unbilled.length + ' unbilled sales · ' + st.name, JSON.stringify([r.id, st.id]));
  }
  for (const i of r.invoices || [])
    content += `<div class="ag-line">${safeBtn('invoice', 'Invoice ' + i.num, i.id)} ${safeEsc(i.owed)} ${safeEsc(i.currency)} · ${safeEsc(i.status)} ${safeEsc(i.due)}${!i.blocked ? safeBtn('remind', 'Draft reminder', JSON.stringify([r.id, i.id])) : ''}</div>`;
  return content
    ? safeCard(r.title, content, safeBtn('book', 'Open title', r.id) + (f?.packed && !f.conflict ? safeBtn('pack', 'Review packing list', r.id) : ''))
    : '';
}

export function renderExpenseForm(/** @type {{ draft?: Record<string, any>, books?: Record<string, any>, categories?: any[], today?: string, btn?: any, esc?: any }} */ { draft = {}, books = {}, categories = [], today = '', btn, esc } = {}) {
  const safeEsc = typeof esc === 'function' ? esc : defaultEsc;
  const safeBtn = typeof btn === 'function' ? btn : defaultBtn(safeEsc);
  const opts = defaultOptions(safeEsc);
  const bookOpts = Object.fromEntries(Object.entries(books).map(([id, b]) => [id, b.title]));
  const cats = categories.length
    ? categories
    : [
        'Printing & Production',
        'Shipping & Postage',
        'Marketing & Advertising',
        'Software & Subscriptions',
        'Editorial & Proofreading',
        'Travel',
        'Supplies',
        'Other',
      ];
  const catOpts = Object.fromEntries(cats.map((c) => [c, c]));
  return `<form class="ag-card" id="ag-expense"><h3>Log book expense</h3>
    <p>Saves the expense and its completion record together where supported, then tracks receipt storage and Sheet export separately. Business expenses, refunds, splits and edits stay in their existing screens.</p>
    <div class="ag-fields">
      <label>Title<select name="bookId" required>${opts(bookOpts, draft.bookId)}</select></label>
      <label>Date<input name="date" type="date" required value="${safeEsc(draft.date || today)}"></label>
      <label>Amount<input name="amount" type="number" inputmode="decimal" step="0.01" min="0.01" required value="${safeEsc(draft.amount ?? '')}"></label>
      <label>Category<select name="cat">${opts(catOpts, draft.cat || cats[0])}</select></label>
    </div>
    <label>Description<input name="desc" required maxlength="300" value="${safeEsc(draft.desc || '')}" placeholder="Paper stock for second printing"></label>
    <div class="ag-fields">
      <label>Reference (optional)<input name="ref" maxlength="160" value="${safeEsc(draft.ref || '')}"></label>
      <label>Bank account (optional)<input name="bankAccount" maxlength="120" value="${safeEsc(draft.bankAccount || '')}" placeholder="TD Chequing"></label>
      <label>Bank line ID (optional)<input name="bankLine" maxlength="120" value="${safeEsc(draft.bankLine || '')}"></label>
      <label>Email message ID (optional)<input name="emailMsgId" maxlength="120" value="${safeEsc(draft.emailMsgId || '')}"></label>
    </div>
    <label>Receipt photo or PDF (optional)<input name="receiptFile" type="file" accept="image/*,application/pdf"></label>
    <div class="ag-line"><button type="submit" class="btn gold sys-target">Review and approve</button>${safeBtn('cancel-expense', 'Cancel')}</div></form>`;
}

function toPlainObject(val, fallbackKey = 'value') {
  if (val && typeof val === 'object' && !Array.isArray(val)) return val;
  if (val == null || val === '') return {};
  return { [fallbackKey]: val };
}

function renderInlineEditForm(ie, { btn, esc }) {
  const isNumeric = ie.inputType === 'number';
  const isMultiline = !isNumeric && (ie.mode === 'rewrite' || String(ie.beforeValue ?? '').includes('\n'));
  const totalItems = ie.mode === 'intel' && Array.isArray(ie.items) ? ie.items.length : 0;
  const itemIndex = Number.isInteger(ie.itemIndex) ? ie.itemIndex : 0;
  const progressHtml = totalItems > 1 ? `<p>Item ${itemIndex + 1} of ${totalItems}</p>` : '';
  const beforeDisplay =
    ie.beforeValue === null || ie.beforeValue === undefined || ie.beforeValue === ''
      ? '—'
      : String(ie.beforeValue);
  const fieldSelector =
    Array.isArray(ie.fieldChoices) && ie.fieldChoices.length > 1
      ? `<label>Field<select name="field">${ie.fieldChoices
          .map(
            (name) =>
              `<option value="${esc(name)}"${name === ie.fieldName ? ' selected' : ''}>${esc(name)}</option>`,
          )
          .join('')}</select></label>`
      : '';
  const inputHtml = isNumeric
    ? `<input id="ag-inline-value" name="value" type="number" inputmode="decimal" step="any" value="${esc(ie.value ?? '')}">`
    : isMultiline
      ? `<textarea id="ag-inline-value" name="value" rows="4">${esc(ie.value ?? '')}</textarea>`
      : `<input id="ag-inline-value" name="value" type="text" value="${esc(ie.value ?? '')}">`;
  const prevBtn =
    totalItems > 1
      ? `<button type="button" class="btn sys-target ghost" data-agent="inline-prev" data-key=""${itemIndex <= 0 ? ' disabled' : ''}>Previous</button>`
      : '';

  return `<form class="ag-card" id="ag-inline-edit" novalidate>
    <h3>Edit proposal · ${esc(ie.recordTitle || 'Record')}</h3>
    ${progressHtml}
    <p>${esc(ie.fieldLabel || ie.fieldName || 'Field')} · Current value: <strong>${esc(beforeDisplay)}</strong></p>
    ${fieldSelector}
    <label>${esc(ie.fieldLabel || ie.fieldName || 'New value')}${inputHtml}</label>
    <p role="alert">${esc(ie.error || '')}</p>
    <div class="ag-line">${prevBtn}<button type="submit" class="btn gold sys-target">Stage revised proposal</button>${btn('cancel-inline-edit', 'Cancel')}</div>
  </form>`;
}

function renderRecoveryCard(op, { btn, esc, line }) {
  const rec = recoveryActionsForOp(op);
  const badgeKind = op.expenseStatus === 'failed' ? 'failed' : 'unknown';
  const checkList = rec.checkItems.length
    ? `<div><strong>What to check before retrying</strong><ul>${rec.checkItems
        .map((c) => `<li>${esc(c)}</li>`)
        .join('')}</ul></div>`
    : '';
  const controls =
    (rec.canVerify ? btn('verify-op', 'Check saved records', op.id) : '') +
    (rec.canRetryExport ? btn('retry-export', 'Retry export', op.id) : '') +
    (rec.canRetryExpense ? btn('review-expense-op', 'Review and approve again', op.id) : '');
  return `<article class="ag-card" data-ag-item="op-${esc(op.id)}" tabindex="-1">
    <div class="ag-line"><h3>${esc(op.name || 'Book expense')}</h3>${statusBadge(badgeKind)}</div>
    <p>${esc(op.summary || '')}</p>
    ${line('Expense', op.expenseStatus || 'unknown')}
    ${op.sheetExportError ? `<p>${esc(op.sheetExportError)}</p>` : ''}
    ${checkList}
    <div class="ag-line">${controls}</div>
  </article>`;
}

function renderProposalBundle(g, { books, btn, esc, line }) {
  const stockLines = Object.entries(g.stockDeltasByBook || {})
    .map(([bid, d]) => line(`${books[bid]?.title || bid} stock`, (d > 0 ? '+' : '') + d))
    .join('');
  const moneyLines = Object.entries(g.moneyDeltasByCurrency || {})
    .map(([cur, amt]) => line(`Money · ${cur}`, `${amt > 0 ? '+' : ''}${Number(amt).toFixed(2)} ${cur}`))
    .join('');

  const rows = (g.items || [])
    .map((it) => {
      const blocked = g.blockedReasons?.[it.id];
      const irr = it.irreversibility || irreversibilityInfo(it.sensitiveKind || it.kind);
      const isInv = it.kind === 'invoice';
      const cur = it.currency || books[it.ownerBookId || it.bookId]?.currency || '';
      const beforeObj = toPlainObject(it.before, it.fieldName || 'value');
      const afterObj = isInv
        ? {
            invoice: it.after?.num || '',
            owner: books[it.ownerBookId]?.title || it.ownerBookId || '',
            total: Number(it.after?.total || 0),
            ...(it.emptyDueToDeps ? { status: 'Skipped — no sales selected' } : {}),
          }
        : toPlainObject(it.after, it.fieldName || 'value');
      const diffHtml = diffBlockHtml({ before: beforeObj, after: afterObj, currency: cur });
      const tierBadges =
        (it.sensitiveKind ? permissionTierBadge('separate-confirm') : '') +
        (it.status === 'blocked' || blocked ? permissionTierBadge('locked') : '');
      const controls =
        it.status === 'blocked' || blocked
          ? ''
          : btn(
              'pg-toggle',
              it.status === 'selected' ? 'Deselect' : 'Select',
              JSON.stringify([g.id, it.id, it.status === 'selected' ? 'deselected' : 'selected']),
            ) +
            btn('pg-toggle', 'Postpone', JSON.stringify([g.id, it.id, 'postponed'])) +
            (it.kind !== 'invoice' ? btn('pg-edit', 'Correct field', JSON.stringify([g.id, it.id])) : '');
      return `<div class="ag-card">
        <div class="ag-line"><strong>${esc(it.kind)}</strong>${statusBadge(it.effectiveStatus || it.status)}${tierBadges}</div>
        ${it.sources?.length ? `<p>Sources: ${esc(it.sources.join(', '))}</p>` : ''}
        ${diffHtml}
        <p>${esc(irr.cannotUndo)}</p>
        ${blocked ? `<p><strong>Blocked:</strong> ${esc(blocked)}</p>` : ''}
        <div class="ag-line">${controls}</div>
      </div>`;
    })
    .join('');

  return `<article class="ag-card" data-ag-item="pg-${esc(g.id)}" tabindex="-1">
    <h3>${esc(g.summary || 'Linked proposal plan')}</h3>
    ${stockLines}${moneyLines}${rows}
    <div class="ag-line">${btn('pg-drop', 'Dismiss plan', g.id)}</div>
  </article>`;
}

const opensWith = (step) => (step.area === 'fair' && !step.pack?.length ? 'Open fair plans' : PART_OPENS[step.area]);
/** A request the owner sent from the website, or a part of a bigger job planned here: who asked, what for, and one main button. */
function renderWebsiteCard(x, { books, btn, esc, line }) {
  const step = x.step || {};
  const rows = websiteRows(x, books);
  const open = rows.length ? 'Check and approve' : opensWith(step);
  const title = (fromWebsite(x) ? books[step.bookId]?.title : x.name) || { fair: 'Fair', book: 'New book', stock: 'Reprint', close: 'Month end' }[step.area] || 'To do';
  const pack = packRows(step, books);
  return `<article class="ag-card" data-ag-item="work-${esc(x.id)}" tabindex="-1">
    <div class="ag-line"><h3>${esc(title)}</h3>${statusBadge('open', fromWebsite(x) ? 'From the website' : 'Part of a plan')}</div>
    <p>${esc(step.reason || '')}</p>
    ${rows.map((r) => line(r.label, `${r.from} → ${r.to}`)).join('')}
    ${pack.length ? `<ul class="ag-pack">${pack.map((p) => `<li><span>${esc(p.title)}</span><b>${p.copies}</b></li>`).join('')}</ul>` : ''}
    ${step.draft ? draftHtml({ title: step.area === 'stock' ? 'Note to the printer' : 'Draft to send yourself', text: step.draft }, esc) : ''}
    ${rows.some((r) => r.moved) ? '<p>This has changed here since the website asked. The first value is what it is now.</p>' : ''}
    <div class="ag-line">${
      (open ? btn('work', open, x.id, true) : '') +
      (rows.length ? '' : btn('done', 'Mark done', x.id, !open)) +
      btn('postpone', 'Later', x.id) +
      btn('reject', 'No', x.id)
    }</div>
  </article>`;
}

function renderWorkCard(x, { books, btn, esc, line }) {
  if (handedOver(x)) return renderWebsiteCard(x, { books, btn, esc, line });
  const step = x.step || {};
  return `<article class="ag-card" data-ag-item="work-${esc(x.id)}" tabindex="-1">
    <div class="ag-line"><h3>${esc(workflows[step.area] || x.name || 'Review item')}</h3>${statusBadge(x.status || 'open')}</div>
    <p>${esc(step.reason || '')}</p>
    <p>${esc(books[step.bookId]?.title || '')} ${esc(step.storeName || step.number || '')}</p>
    ${step.draft ? `<p>${esc(step.draft)}</p>` : ''}
    <p>${step.area === 'rule' ? 'It follows this from then on, in both apps. You can remove it under Your rules.' : 'Review in the original screen before saving or sending.'}</p>
    <div class="ag-line">${
      btn('work', step.area === 'rule' ? 'Follow this rule' : 'Review', x.id, step.area === 'rule') +
      (step.draft ? btn('rewrite', 'Edit draft', x.id) : '') +
      btn('postpone', 'Postpone', x.id) +
      btn('reject', 'Reject', x.id) +
      btn('done', 'Mark reviewed', x.id)
    }</div>
  </article>`;
}

export function renderApprovalsView(vm = {}) {
  if (!vm.ready) return '<p>Waiting for current records.</p>';
  const esc = typeof vm.esc === 'function' ? vm.esc : defaultEsc;
  const btn = typeof vm.btn === 'function' ? vm.btn : defaultBtn(esc);
  const line = typeof vm.line === 'function' ? vm.line : defaultLine(esc);
  const card = typeof vm.card === 'function' ? vm.card : defaultCard(esc);
  const books = vm.books || {};
  const report = vm.report || { area: 'overview', signals: [], rows: [], missingReceipts: [], checks: {}, repeatBuyers: 0 };
  const routes = vm.routes || {};
  const coverage = vm.coverage || { lastSuccessAt: null, gaps: [] };
  const evidenceHtml =
    typeof vm.evidenceHtml === 'function'
      ? vm.evidenceHtml
      : (row) => renderEvidenceCard(row, { btn, esc, line, card });
  const intelBatchHtml = typeof vm.intelBatchHtml === 'function' ? vm.intelBatchHtml : () => '';

  const allRecords = Array.isArray(vm.records) ? vm.records : [];
  const recoveryOps = Array.isArray(vm.recoveryOps)
    ? vm.recoveryOps.filter((x) => x && x.opType === BOOK_EXPENSE_OP_TYPE && (x.expenseStatus === 'unknown' || x.expenseStatus === 'failed'))
    : allRecords.filter((x) => x && x.opType === BOOK_EXPENSE_OP_TYPE && (x.expenseStatus === 'unknown' || x.expenseStatus === 'failed'));
  const bundles = Array.isArray(vm.proposalBundles)
    ? vm.proposalBundles.filter((x) => x && x.status !== 'dismissed')
    : allRecords.filter((x) => x && x.kind === 'proposal-graph' && x.status !== 'dismissed');
  const workItems = Array.isArray(vm.workItems)
    ? vm.workItems.filter((x) => x && x.status === 'open')
    : allRecords.filter((x) => x && x.kind === 'work' && x.status === 'open');
  const openBatches = Array.isArray(vm.openBatches) ? vm.openBatches : [];
  const findings = Array.isArray(vm.findings)
    ? vm.findings.filter((x) => x && x.status === 'open')
    : allRecords.filter((x) => x && x.kind === 'finding' && x.status === 'open');

  const pendingCount = recoveryOps.length + bundles.length + workItems.length + openBatches.length + findings.length;
  const showInlineEdit = Boolean(vm.inlineEdit);
  const showExpenseForm = !showInlineEdit && Boolean(vm.expenseDraft);
  const hasActiveForm = showInlineEdit || showExpenseForm;
  const topPrimaryHtml = pendingCount
    ? btn('review-next', 'Review next item', '', !hasActiveForm)
    : btn('all', 'Run shop review', '', !hasActiveForm);

  const prepareHtml = `<details data-fold="approvals-prepare"><summary>Prepare work</summary>
    <div class="ag-line">${btn('all', 'Review whole shop')}${btn('new-expense', 'Log book expense')}${btn('bulk', 'Preview bulk edits')}${btn('receipts', 'Review receipts')}</div>
  </details>`;

  const recoveryHtml = recoveryOps.length
    ? `<section aria-label="Needs recovery"><h3>Needs recovery</h3>${recoveryOps
        .map((op) => renderRecoveryCard(op, { btn, esc, line }))
        .join('')}</section>`
    : '';

  const readyItemsHtml =
    bundles.map((g) => renderProposalBundle(g, { books, btn, esc, line })).join('') +
    workItems.map((x) => renderWorkCard(x, { books, btn, esc, line })).join('') +
    openBatches
      .map(
        (b) =>
          `<article class="ag-card" data-ag-item="batch-${esc(b.id)}" tabindex="-1">${CARDS.has(b.kind) ? '' : `<h3>${esc(b.summary || 'Proposed edits')}</h3>`}${intelBatchHtml(b)}<div class="ag-line">${btn('later', 'Postpone', b.id) + (CARDS.has(b.kind) ? '' : btn('revise', 'Edit proposal', b.id))}</div></article>`,
      )
      .join('') +
    findings
      .map(
        (x) =>
          `<article class="ag-card" data-ag-item="finding-${esc(x.id)}" tabindex="-1"><h3>Scheduled email check</h3><p>${x.receiptScan ? 'Receipts found' : 'Possible receipt threads'} · ${esc(x.receipts)}. Possible delivery threads · ${esc(x.deliveries)}. Open Call updates · ${esc(x.openCall || 0)}. ${x.capped ? 'Only the first 50 matches are shown.' : ''} ${x.through ? 'Through ' + esc(new Date(x.through).toLocaleString()) : ''}</p><div class="ag-line">${
            btn('receipts', 'Receipts') +
            btn('route', 'Shipping', 'shipping') +
            (x.openCall ? btn('route', 'Open Call', 'opencall') : '') +
            btn('ack', 'Reviewed', x.id)
          }</div></article>`,
      )
      .join('');

  const readySectionHtml = readyItemsHtml
    ? `<section aria-label="Ready for review"><h3>Ready for review</h3>${readyItemsHtml}</section>`
    : !recoveryOps.length
      ? emptyStateHtml(
          'Queue is clear',
          'No proposals, drafts, or recovery items are waiting for review right now.',
        )
      : '';

  const coverageCard = `<details class="ag-card" data-fold="approvals-coverage"><summary>Check coverage · ${coverage.lastSuccessAt ? 'Last ok ' + esc(new Date(coverage.lastSuccessAt).toLocaleString()) : 'No completed check yet'}${coverage.gaps.length ? ' · ' + coverage.gaps.length + ' gap' + (coverage.gaps.length === 1 ? '' : 's') : ''}</summary>${coverage.gaps.length ? `<ul>${coverage.gaps.map((g) => `<li>${esc(g)}</li>`).join('')}</ul>` : '<p>All connected checks are up to date.</p>'}</details>`;

  const routeButtons = Object.entries(routes)
    .map(([id, label]) => btn('route', label, id))
    .join('');

  const alertsHtml = `<section aria-label="Open alerts and supporting records">
    ${coverageCard}
    <h3>${esc(vm.edit?.name || areas[report.area] || 'Shop review')}</h3>
    ${(report.signals || []).map((s) => card(s.label, `<p>${esc(s.detail)}</p>`, btn('signal', 'Review source', s.id))).join('') || '<p>No open alerts for this check.</p>'}
    <details data-fold="approvals-supporting" open><summary>Supporting records</summary>
      ${report.market ? line('In-person copies sold today', report.market.copies) : ''}
      ${report.postage ? line('Shipping net · CAD · ' + report.postage.month, report.postage.netCAD) + line('Matched / unmatched orders', report.postage.orders + ' / ' + report.postage.unmatched) : ''}
      ${report.missingReceipts?.length ? line('Business expenses missing receipts', report.missingReceipts.length) : ''}
      ${routeButtons ? `<details data-fold="approvals-routes"><summary>Jump to screen</summary><div class="ag-line">${routeButtons}</div></details>` : ''}
      ${Object.entries(report.checks || {})
        .map(([k, v]) => line(k.replace(/[A-Z]/g, (m) => ' ' + m.toLowerCase()), v))
        .join('')}
      ${line('Repeat buyers in linked sales', report.repeatBuyers ?? 0)}
      ${(report.rows || []).map(evidenceHtml).join('')}
    </details>
  </section>`;

  const stockPanelHtml = vm.stockPanelHtml ? String(vm.stockPanelHtml) : '';
  const monthEndPanelHtml = vm.monthEndPanelHtml ? String(vm.monthEndPanelHtml) : '';

  return `<div class="ag-line">${topPrimaryHtml}${btn('month-end', 'Month-end review')}</div>
    ${prepareHtml}
    ${showInlineEdit ? renderInlineEditForm(vm.inlineEdit, { btn, esc }) : ''}
    ${showExpenseForm ? vm.expenseFormHtml || '' : ''}
    ${monthEndPanelHtml}
    ${stockPanelHtml}
    ${recoveryHtml}
    ${readySectionHtml}
    ${alertsHtml}`;
}
