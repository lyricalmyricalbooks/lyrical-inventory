// The assistant's pages: goals, approvals, activity, settings and the list of what needs the owner.
// `hq` is what desk.js shares with the files beside it.
import { renderGoalsView } from './views/goals-view.js';
import { areas, inspect } from './planner.js';
import { btn, card, esc, field, line, options, routes, views } from './desk-parts.js';
import { buildStockProjection, replayPastFairs } from './stock-plan.js';
import { renderStockPlanPanel } from './views/stock-panel.js';
import { buildCoverageReport } from './reconcile.js';
import { renderApprovalsView, renderExpenseForm } from './views/approvals-view.js';
import { renderActivityView } from './views/activity-view.js';
import { renderSettingsView } from './views/settings-view.js';
import { buildAttentionSignals } from '../lib/attention-signals.js';
import { needsYou } from './views/home-view.js';
import { aiOff } from '../lib/ai-switch.js';
import { BOOK_EXPENSE_OP_TYPE } from './expense-op.js';

export function goalView(hq) {
  return renderGoalsView({
    edit: hq.edit,
    goals: hq.goals(),
    books: hq.app.context().books,
    areas,
    esc,
    options,
    field,
    btn,
    card,
  });
}

export function review(hq) {
  if (!hq.ready()) return '<p>Waiting for current records.</p>';
  const ctx = hq.app.context();
  hq.report = inspect(ctx, hq.report?.area || 'overview', hq.edit?.bookId || '', hq.edit || {});
  let stockPanelHtml = '';
  if (hq.report.area === 'inventory') {
    hq.hydrateStockCases();
    const bookOptions = Object.entries(ctx.books || {}).map(([id, b]) => ({
      id,
      title: b?.title || id,
    }));
    const targetBookId =
      (hq.edit?.bookId && ctx.books[hq.edit.bookId] ? hq.edit.bookId : '') ||
      (ctx.activeBook && ctx.activeBook !== 'all' && ctx.books[ctx.activeBook] ? ctx.activeBook : '') ||
      Object.keys(ctx.books)[0] ||
      '';
    const targetBook = ctx.books[targetBookId];
    const targetState = targetBookId ? ctx.states[targetBookId] : null;
    if (targetBook) {
      const projection = buildStockProjection(targetBook, targetState, hq.today(), hq.edit || {});
      const fairHistory = Array.isArray(targetState?.fairHistory) && targetState.fairHistory.length
        ? targetState.fairHistory
        : Array.isArray(hq.edit?.fairHistory) && hq.edit.fairHistory.length
          ? hq.edit.fairHistory
          : null;
      const replay = fairHistory ? replayPastFairs(targetBook, targetState, fairHistory) : null;
      stockPanelHtml = renderStockPlanPanel({
        projection,
        replay,
        stockCase: hq.stockCaseMap.get(targetBookId) || null,
        bookTitle: targetBook.title || targetBookId,
        currency: projection.currency || targetBook.currency || '',
        bookOptions,
        selectedBookId: targetBookId,
        caseNotice: hq.stockCaseNotice,
        ready: hq.ready(),
        esc,
      });
    } else {
      stockPanelHtml = renderStockPlanPanel({
        projection: { unavailable: true },
        bookOptions,
        selectedBookId: targetBookId,
        esc,
      });
    }
  }
  const coverage = buildCoverageReport({
    lastSuccessAt: hq.lastSuccessAt,
    online: navigator.onLine,
    sheetsConnected: !!hq.app.hasSheets?.(),
    cappedCount: hq.schedule?.full ? 50 : 0,
    providerOutOfCredits: hq.providerOutOfCredits,
  });
  const all = hq.records();
  return renderApprovalsView({
    ready: true,
    report: hq.report,
    edit: hq.edit,
    books: ctx.books,
    expenseDraft: hq.expenseDraft,
    expenseFormHtml: hq.expenseDraft
      ? renderExpenseForm({
          draft: hq.expenseDraft,
          books: ctx.books,
          categories: hq.app.expenseCategories?.() || [],
          today: hq.today(),
          btn,
          esc,
        })
      : '',
    inlineEdit: hq.inlineEdit,
    stockPanelHtml,
    monthEndPanelHtml: hq.monthEndPanelHtml,
    records: all,
    openBatches: hq.openBatches(),
    intelBatchHtml: (b) => hq.intel.intelBatchHtml(b),
    coverage,
    routes,
    btn,
    esc,
    line,
    card,
  });
}

export function activity(hq) {
  return renderActivityView({
    items: hq.records(),
    filter: hq.activityFilter,
    hasExecution: (agentId) => Boolean(hq.get('execution-' + agentId)),
    btn,
    esc,
    line,
    card,
  });
}

export function preferences(hq) {
  return renderSettingsView({
    usage: hq.usage(),
    limit: hq.settings().limit,
    meter: hq.meter,
    site: hq.site,
    practice: hq.practising.shown(),
    practising: hq.practising.on(),
    lessons: hq.practising.lessons(),
    hushed: hq.home.shared.state.hushed,
    schedule: hq.schedule,
    btn,
    esc,
    line,
    card,
  });
}

// The same list on the home screen and in the panel that opens from any page.
export function needRows(hq) {
  const signals = hq.ready()
    ? (hq.app.attention?.() || buildAttentionSignals(hq.app.context().input)).signals
    : [];
  const { books, states, today: day } = hq.app.context();
  const rows = needsYou({ batches: hq.openBatches(), records: hq.records(), signals, books, states, today: day });
  const failed = !aiOff() && hq.practising.resting();
  if (failed) rows.unshift({
    group: 'assistant', title: 'The assistant is resting',
    detail: `It got ${failed.right} of ${failed.total} right in its practice, so it answers questions and prepares nothing until it passes.`,
    action: 'page', key: 'settings', label: 'See why',
  });
  return rows;
}

export function draw(hq, /** @type {{ preserveDrafts?: boolean }} */ { preserveDrafts = true } = {}) {
  if (!hq.authorized()) return hq.hide();
  if (!hq.active || !hq.intel) return;
  const front = hq.page === 'assistant';
  hq.placePage();
  const undo = hq.stepBack && !hq.error;
  const status = `<div class="ag-line ag-status"><p role="status">${esc(hq.error || hq.notice)}</p>${undo ? btn('undo-step', 'Undo') : ''}</div>`;
  let body = '';
  if (!front) {
    body =
      hq.page === 'goals'
        ? `<div class="ag-line">${btn('all', 'Run shop review')}${btn('new', 'Plan a fair', 'inventory')}</div>${hq.goalView()}`
        : hq.page === 'approvals'
          ? hq.review()
          : hq.page === 'activity'
            ? hq.activity()
            : hq.page === 'bulk'
              ? ''
              : hq.preferences();
  }
  hq.patchView(
    hq.root,
    front
      ? hq.home.bar() + status
      : `<div class="ag-line">${btn('page', '← Back to assistant', 'assistant')}<h2>${esc(views[hq.page])}</h2></div>${status}${body}`,
    { preserveDrafts },
  );
  hq.paintDraft();
  if (front) {
    hq.home.paint();
    const steps = hq.home.desk.querySelector('#ag-home-ledger');
    if (steps) steps.innerHTML = hq.homeLedger();
  }
  hq.briefing();
}

export function updateTriggerBadge(hq) {
  if (!hq.active || !hq.authorized()) {
    hq.clearTriggerBadge();
    return { pendingCount: 0, hasUnknownOutcome: false };
  }
  const all = hq.records();
  const pendingCount =
    hq.openBatches().length +
    all.filter((x) => x.kind === 'work' && x.status === 'open').length +
    all.filter((x) => x.kind === 'finding' && x.status === 'open').length +
    all.filter(
      (x) => x.opType === BOOK_EXPENSE_OP_TYPE && (x.expenseStatus === 'unknown' || x.expenseStatus === 'failed'),
    ).length;
  const hasUnknownOutcome = all.some(
    (x) => x.opType === BOOK_EXPENSE_OP_TYPE && x.expenseStatus === 'unknown',
  );
  if (pendingCount > 0) hq.trigger.setAttribute('data-pending', String(pendingCount));
  else hq.trigger.removeAttribute('data-pending');
  if (hasUnknownOutcome) hq.trigger.setAttribute('data-unknown', 'true');
  else hq.trigger.removeAttribute('data-unknown');
  const countLabel = pendingCount > 99 ? '99+' : String(pendingCount);
  const parts = [];
  if (pendingCount > 0) parts.push(`<span class="ag-trigger-count" aria-hidden="true">${countLabel}</span>`);
  if (hasUnknownOutcome) parts.push('<span class="ag-trigger-dot" aria-hidden="true">!</span>');
  hq.trigger.innerHTML = parts.join('');
  const details = [];
  if (pendingCount > 0) details.push(`${pendingCount} pending`);
  if (hasUnknownOutcome) details.push('outcome needs checking');
  hq.trigger.setAttribute('aria-label', details.length ? `Open shop agent (${details.join(', ')})` : 'Open shop agent');
  return { pendingCount, hasUnknownOutcome };
}

export function clearTriggerBadge(hq) {
  hq.trigger.replaceChildren();
  hq.trigger.setAttribute('aria-label', 'Open shop agent');
  hq.trigger.removeAttribute('data-pending');
  hq.trigger.removeAttribute('data-unknown');
}

export function briefing(hq) {
  if (!hq.active || !hq.authorized()) {
    hq.clearTriggerBadge();
    return;
  }
  const { pendingCount, hasUnknownOutcome } = hq.updateTriggerBadge();
  if (!hq.ready()) return;
  const n = buildAttentionSignals(hq.app.context().input).total;
  const outcomeNote = hasUnknownOutcome ? ' · outcome needs checking' : '';
  for (const b of hq.briefs)
    b.innerHTML = `<div><strong>Shop briefing</strong><p>${n} checks to review · ${pendingCount} pending${outcomeNote}</p></div>${btn('page', 'Review', 'approvals')}`;
}
