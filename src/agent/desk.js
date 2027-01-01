import { tellScript } from '../data/sheet-script.js';
import { aiOff, noteAiOff } from '../lib/ai-switch.js';
import { areas, inspect } from './planner.js';
import { buildAttentionSignals } from '../lib/attention-signals.js';
import { journal } from './journal.js';
import { escapeHtml } from '../lib/html.js';
import { runIntelTool } from '../lib/publisher-intel-tools.js';
import { buildReminderEmail, reminderBlockReason } from '../lib/payment-reminders.js';
import { invoiceAmountOwed } from '../lib/invoice-payments.js';
import { confirmDialog } from '../lib/modal.js';
import { callCloud } from '../lib/cloud-api.js';
import { workflows, prepareWork, validatePreview } from './work.js';
import { createPractising } from './practising.js';
import { correctionsOf } from './lessons.js';
import { PREPARES, questionTools, usesBank, usesSteps } from './toolset.js';
import { vertexOn } from '../lib/vertex-chat.js';
import {
  BOOK_EXPENSE_OP_TYPE,
  buildBookExpenseOperation,
  executeBookExpenseOp,
  retryBookExpenseExport,
  settleQueuedExport,
  verifyBookExpenseOp,
} from './expense-op.js';
import { expenseToUndo } from './undo.js';
import {
  applyFieldCorrection,
  createProposalGraph,
  requireSeparateConfirmation,
  setProposalItemStatus,
} from './proposal-graph.js';
import {
  buildCoverageReport,
  dedupeFindings,
  goalDue,
  isCreditExhaustedError,
  normalizeGoal,
  reconcileWorkAgainstLive,
} from './reconcile.js';
import { buildStockProjection, isPackingListValid, replayPastFairs, updateStockCase } from './stock-plan.js';
import { extractActiveRecordContext, renderDrawerHtml, starterChipsForContext } from './drawer.js';
import { CARDS, renderApprovalsView, renderExpenseForm } from './views/approvals-view.js';
import { renderGoalsView } from './views/goals-view.js';
import { renderStockPlanPanel } from './views/stock-panel.js';
import { ACTIVITY_FILTERS, renderActivityView } from './views/activity-view.js';
import { renderSettingsView } from './views/settings-view.js';
import { stepLedgerHtml } from './ui-primitives.js';
import { needsYou, renderLoggedHtml, renderNeedsHtml } from './views/home-view.js';
import { createHome } from './home.js';
import { renderInvoiceCard, renderPaymentCard, shortNote } from './money-card.js';
import { handedOver, websiteEdits, websiteLinkOn, websiteSwitches } from './website.js';
import { createPlans } from './plans.js';
import { monthIn } from './jobs.js';
import './desk.css';
import { cloud } from '../data/cloud.js';
import { storageRead, storageRemove, storageSet } from '../data/device.js';

const el = (id) => document.getElementById(id);
const esc = (v) => escapeHtml(String(v ?? ''));
const btn = (action, label, id = '', primary = false) =>
  `<button type="button" class="btn sys-target ${primary ? 'gold' : 'ghost'}" data-agent="${action}" data-key="${esc(id)}">${esc(label)}</button>`;
const options = (items, value) =>
  Object.entries(items)
    .map(([k, v]) => `<option value="${esc(k)}" ${k === value ? 'selected' : ''}>${esc(v)}</option>`)
    .join('');
const views = {
  assistant: 'Assistant',
  goals: 'Goals',
  approvals: 'Approvals',
  activity: 'Activity',
  settings: 'Settings',
  bulk: 'Bulk edits',
};
const routes = {
  dashboard: 'Book dashboard',
  pos: 'Register',
  manual: 'Sales',
  consignment: 'Stores',
  customers: 'Customers',
  shipping: 'Shipping',
  website: 'Website',
  bigcartel: 'Big Cartel',
  reconcile: 'Payments',
  taxcenter: 'Tax Centre',
  receipts: 'Receipts',
  opencall: 'Open Call',
  todo: 'To-do',
  today: 'Today',
  'all-overview': 'All books overview',
  intel: 'Assistant',
  backups: 'Backups',
};
const card = (title, content, buttons = '') =>
  `<article class="ag-card"><h3>${esc(title)}</h3>${content}<div class="ag-line">${buttons}</div></article>`;
const field = (key, label, value = '', type = 'number') =>
  `<label>${label}<input name="${key}" type="${type}" value="${esc(value)}" ${type === 'number' ? 'min="0" step="' + (['unit', 'season'].includes(key) ? '0.01' : '1') + '" max="100000"' : ''}></label>`;
const line = (name, value) => `<div class="ag-stat"><span>${esc(name)}</span><strong>${esc(value)}</strong></div>`;
let current;
async function copyDraft(button) {
  const said = (words) => {
    button.textContent = words;
    setTimeout(() => { button.textContent = 'Copy'; }, 2000);
  };
  try {
    await navigator.clipboard.writeText(button.parentElement.querySelector('[data-copy-text]').textContent);
    said('Copied');
  } catch {
    said('Select the text to copy it');
  }
}

export async function mount(app) {
  const uid = cloud.auth?.currentUser?.uid;
  if (!uid || !app.allowed()) {
    current?.hide();
    return;
  }
  if (current?.uid === uid) return current.show();
  current?.dispose();
  const authorized = () => !abort.signal.aborted && cloud.auth?.currentUser?.uid === uid && app.allowed();
  const ready = () => active && authorized() && app.ready();
  const abort = new AbortController();
  const listen = (obj, event, handler) => obj.addEventListener(event, handler, { signal: abort.signal });
  const root = document.createElement('section');
  root.className = 'ag-root';
  el('intel-bulk').before(root);
  // A sentence about a sale or expense is checked here, in the chat itself.
  const draft = document.createElement('section');
  draft.className = 'ag-root ag-draft';
  draft.hidden = true;
  draft.innerHTML = `<div data-draft="card" hidden><h2>Check before I log it</h2>
    <p class="ql-note" role="status" hidden></p><div class="ql-body"></div><div class="ql-inline-foot"></div></div>
    <div data-draft="money" hidden></div>
    <div data-draft="logged"></div>`;
  const drawer = document.createElement('dialog');
  drawer.className = 'ag-drawer ag-root';
  drawer.setAttribute('aria-label', 'Shop agent');
  document.body.append(drawer);
  const trigger = document.createElement('button');
  trigger.className = 'btn ghost sys-target ag-trigger';
  trigger.setAttribute('aria-label', 'Open shop agent');
  trigger.title = 'Shop agent (Ctrl or ⌘ + J)';
  document.querySelector('.header-right').prepend(trigger);
  const briefs = ['.today-next-head', '.overview-rail'].map((sel, i) => {
    const b = document.createElement('section');
    b.className = 'ag-root ag-brief';
    const target = document.querySelector(sel);
    if (i) target?.prepend(b);
    else target?.before(b);
    return b;
  });
  const home = createHome({
    uid, esc, listen,
    patch: (node, html) => patchView(node, html),
    records: () => records(),
    needs: () => needRows(),
    ready: () => ready(),
    // Before its first pass. Once it has passed and then failed, that is a line of its own in the list (needRows).
    resting: () => Boolean(ai()) && !practising.on() && !practising.resting() && !practising.passed(ai().model),
    busyWith: () => drafting || Boolean(moneyCard),
    fixHtml: app.fixControl,
    async teach(id, wanted) {
      await practising.teach(id, wanted);
    },
    forget: (id) => practising.forget(id),
    linked: () => websiteOn,
    planned: (job, words) => intel.askPlan(words, () => plans.fromButton(job, words)),
    plans: () => plans,
    intel: () => intel,
    redraw: () => { if (page === 'assistant' && active && authorized()) draw(); },
  });
  root.after(home.desk);
  home.draftSlot.append(draft);
  const nodes = [root, home.desk, drawer, trigger, ...briefs];
  let active = storageRead('lm-agent-enabled') === '1' && storageRead('lm-agent-owner') === uid;
  let db,
    intel,
    page = 'assistant',
    report,
    edit,
    expenseDraft,
    inlineEdit = null,
    activityFilter = 'all',
    liveSteps = [],
    notice = '',
    stepBack = null,
    syncing = false,
    running = false,
    lastSuccessAt = null,
    providerOutOfCredits = false,
    schedule,
    error = '',
    approvalMap,
    monthEndPanelHtml = '',
    stockCaseNotice = '',
    reviewCursor = 0,
    quickLog = null,
    drafting = false,
    justLogged = '',
    typed = '',
    // The invoice or payment being checked on the home screen.
    moneyCard = null;
  const invoicing = () => app.invoicing?.() || import('./invoice-actions.js');
  const stockCaseMap = new Map();
  const hydrateStockCases = () => {
    stockCaseMap.clear();
    for (const r of records()) {
      if (r && r.kind === 'stock-case' && r.bookId) stockCaseMap.set(r.bookId, r);
    }
  };
  const isNumericField = (fieldName, value) => {
    if (typeof value === 'number') return Number.isFinite(value);
    if (typeof value === 'string' && value.trim() !== '' && !Number.isFinite(Number(value))) return false;
    const name = String(fieldName || '');
    if (/(date|type|code|name|note|notes|label|reason|id|source|status|mode|currency)$/i.test(name)) return false;
    return /(amount|price|cost|qty|rate|total|fee|tax|discount|maxPrint|threshold|pct|percent|commission|royalty|gratuity|printRun)/i.test(
      name,
    );
  };
  const intelInlineState = (base, index) => {
    const it = base.items[index];
    return {
      ...base,
      itemIndex: index,
      recordTitle: it.record || base.recordTitle || 'Proposal',
      fieldName: it.fieldName || '',
      fieldLabel: it.fieldLabel || it.fieldName || 'Value',
      beforeValue: it.beforeText ?? it.before ?? '',
      value: String(base.values[index] ?? ''),
      inputType: isNumericField(it.fieldName, it.after) ? 'number' : 'text',
      error: '',
    };
  };
  // The home screen shows the step list only while something runs or if it failed.
  const homeLedger = () =>
    liveSteps.some((s) => s.status !== 'done') ? stepLedgerHtml(liveSteps) : '';
  const patchLiveSteps = () => {
    if (!authorized() || !active) return;
    const ledgerHtml = liveSteps.length ? stepLedgerHtml(liveSteps) : '';
    if (drawer.open) {
      const slot = drawer.querySelector('#ag-drawer-ledger');
      if (slot) slot.innerHTML = ledgerHtml;
      return;
    }
    const slot = home.desk.querySelector('#ag-home-ledger');
    if (slot) slot.innerHTML = homeLedger();
  };
  const trackStep = async (name, fn) => {
    if (!authorized()) return fn();
    const start = Date.now();
    const entry = { name, status: 'Investigating', durationMs: 0, note: '' };
    liveSteps = [...liveSteps.slice(-19), entry];
    patchLiveSteps();
    const settle = (status, note = '') => {
      if (authorized()) {
        liveSteps = liveSteps.map((s) =>
          s === entry ? { ...s, status, durationMs: Math.max(0, Date.now() - start), note } : s,
        );
        patchLiveSteps();
      }
    };
    try {
      const out = await fn();
      settle('done');
      return out;
    } catch (err) {
      settle('failed', err?.message || String(err));
      throw err;
    }
  };
  const patchView = (container, html, { preserveDrafts = true } = {}) => {
    const foldKey = (d) => d.dataset?.fold || d.querySelector?.('summary')?.textContent?.trim() || '';
    const openFolds = new Set(
      [...container.querySelectorAll('details')].filter((d) => d.open).map(foldKey).filter(Boolean),
    );
    const skipDraftTypes = new Set(['file', 'button', 'submit', 'reset']);
    const drafts = preserveDrafts
      ? [...container.querySelectorAll('input, textarea, select')]
          .filter(
            (n) =>
              !skipDraftTypes.has((n.type || '').toLowerCase()) &&
              (n.id || n.getAttribute?.('name')),
          )
          .map((n) => ({
            id: n.id || '',
            formId: n.form?.id || '',
            name: n.getAttribute?.('name') || '',
            tag: n.tagName,
            type: (n.type || '').toLowerCase(),
            value: n.value,
            checked: Boolean(n.checked),
            selectedIndex: n.selectedIndex,
          }))
      : [];
    const ae = document.activeElement;
    const focus = ae && container.contains(ae)
      ? {
          id: ae.id || '',
          name: ae.getAttribute?.('name') || '',
          formId: ae.form?.id || '',
          start: typeof ae.selectionStart === 'number' ? ae.selectionStart : null,
          end: typeof ae.selectionEnd === 'number' ? ae.selectionEnd : null,
        }
      : null;
    const [top, winY] = [container.scrollTop, window.scrollY];
    container.innerHTML = html;
    if (!authorized()) return;
    for (const d of container.querySelectorAll('details')) if (openFolds.has(foldKey(d))) d.open = true;
    const safeEscId = (s) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(s) : s);
    const findControl = (ref) => {
      if (ref?.id) {
        const byId = container.querySelector(`#${safeEscId(ref.id)}`);
        if (byId) return byId;
      }
      if (ref?.name) {
        const scope = (ref.formId && container.querySelector(`#${safeEscId(ref.formId)}`)) || container;
        return scope.querySelector(`[name="${ref.name.replace(/"/g, '\\"')}"]`);
      }
      return null;
    };
    for (const d of drafts) {
      const ctrl = findControl(d);
      if (!ctrl || ctrl.tagName !== d.tag) continue;
      if (d.tag === 'SELECT') {
        if ([...ctrl.options].some((o) => o.value === d.value)) ctrl.value = d.value;
        else if (d.selectedIndex >= 0 && d.selectedIndex < ctrl.options.length) ctrl.selectedIndex = d.selectedIndex;
      } else if (d.type === 'checkbox' || d.type === 'radio') {
        ctrl.checked = d.checked;
      } else if (!skipDraftTypes.has((ctrl.type || '').toLowerCase())) {
        ctrl.value = d.value;
      }
    }
    const target = focus ? findControl(focus) : null;
    if (target?.focus) {
      target.focus({ preventScroll: true });
      if (focus.start != null && target.setSelectionRange) {
        try { target.setSelectionRange(focus.start, focus.end ?? focus.start); } catch { /* non-text input */ }
      }
    }
    container.scrollTop = top;
    if (winY && window.scrollTo) window.scrollTo(window.scrollX, winY);
  };
  const records = () => db?.list().sort((a, b) => b.updated - a.updated) || [];
  const get = (id) => records().find((x) => x.id === id);
  const goals = () => records().filter((x) => x.kind === 'goal' && x.status !== 'cancelled');
  const openBatches = () => [...(approvalMap?.values() || [])].filter((b) => b.status === 'open');
  const warn = (e) => {
    error = e.message || String(e);
    app.showToast(error, 'warn', 5000);
  };
  const today = () => app.context().today;
  const save = async (data) => {
    if (!active || !authorized()) throw Error('Publisher required');
    await db.save(data);
    // One part of a plan was answered: its card in the chat says so.
    if (data.from === 'plan' && page === 'assistant') intel.renderIntel({ keep: true });
  };
  // Changes to the agent's own records (goals, drafts, stock cases) can be taken
  // back from the notice, as long as nothing has touched the record since.
  const bare = (r) => ({ ...r, updated: undefined, dirty: undefined, conflict: undefined });
  const offerUndo = (before, id, said) => {
    stepBack = { id, before: before && bare(before), after: JSON.stringify(bare(get(id))) };
    notice = said;
  };
  const settings = () => get('settings') || { id: 'settings', kind: 'settings', limit: 80 };
  const usage = () => Number(storageRead('lm-agent-count:' + uid + ':' + today()) || 0);
  const spendCall = () => {
    if (!ready() || usage() >= Number(settings().limit))
      throw Error('Daily AI limit reached. Local reviews are still available.');
    storageSet('lm-agent-count:' + uid + ':' + today(), String(usage() + 1));
  };
  // Two ways out to a model: plain fetch, and the cloud function Vertex uses.
  // Both count against the same daily limit.
  /** @type {typeof fetch} */
  const budget = async (input, init) => {
    spendCall();
    return fetch(input, init);
  };
  const cloudBudget = async (...args) => {
    spendCall();
    return callCloud(...args);
  };
  function clearTriggerBadge() {
    trigger.replaceChildren();
    trigger.setAttribute('aria-label', 'Open shop agent');
    trigger.removeAttribute('data-pending');
    trigger.removeAttribute('data-unknown');
  }
  function updateTriggerBadge() {
    if (!active || !authorized()) {
      clearTriggerBadge();
      return { pendingCount: 0, hasUnknownOutcome: false };
    }
    const all = records();
    const pendingCount =
      openBatches().length +
      all.filter((x) => x.kind === 'work' && x.status === 'open').length +
      all.filter((x) => x.kind === 'finding' && x.status === 'open').length +
      all.filter(
        (x) => x.opType === BOOK_EXPENSE_OP_TYPE && (x.expenseStatus === 'unknown' || x.expenseStatus === 'failed'),
      ).length;
    const hasUnknownOutcome = all.some(
      (x) => x.opType === BOOK_EXPENSE_OP_TYPE && x.expenseStatus === 'unknown',
    );
    if (pendingCount > 0) trigger.setAttribute('data-pending', String(pendingCount));
    else trigger.removeAttribute('data-pending');
    if (hasUnknownOutcome) trigger.setAttribute('data-unknown', 'true');
    else trigger.removeAttribute('data-unknown');
    const countLabel = pendingCount > 99 ? '99+' : String(pendingCount);
    const parts = [];
    if (pendingCount > 0) parts.push(`<span class="ag-trigger-count" aria-hidden="true">${countLabel}</span>`);
    if (hasUnknownOutcome) parts.push('<span class="ag-trigger-dot" aria-hidden="true">!</span>');
    trigger.innerHTML = parts.join('');
    const details = [];
    if (pendingCount > 0) details.push(`${pendingCount} pending`);
    if (hasUnknownOutcome) details.push('outcome needs checking');
    trigger.setAttribute('aria-label', details.length ? `Open shop agent (${details.join(', ')})` : 'Open shop agent');
    return { pendingCount, hasUnknownOutcome };
  }
  function briefing() {
    if (!active || !authorized()) {
      clearTriggerBadge();
      return;
    }
    const { pendingCount, hasUnknownOutcome } = updateTriggerBadge();
    if (!ready()) return;
    const n = buildAttentionSignals(app.context().input).total;
    const outcomeNote = hasUnknownOutcome ? ' · outcome needs checking' : '';
    for (const b of briefs)
      b.innerHTML = `<div><strong>Shop briefing</strong><p>${n} checks to review · ${pendingCount} pending${outcomeNote}</p></div>${btn('page', 'Review', 'approvals')}`;
  }
  function hide() {
    drafting = false;
    justLogged = '';
    moneyCard = null;
    quickLog?.cancelInline?.();
    for (const n of nodes) n.hidden = true;
    home.unwrap();
    home.reset();
    drawer.close();
    drawer.replaceChildren();
    clearTriggerBadge();
    error = '';
    notice = '';
    inlineEdit = null;
    liveSteps = [];
    activityFilter = 'all';
    monthEndPanelHtml = '';
    stockCaseNotice = '';
    reviewCursor = 0;
    stockCaseMap.clear();
    if (!authorized()) {
      intel?.stopIntelTurn();
      root.replaceChildren();
      for (const block of briefs) block.replaceChildren();
      edit = null;
      expenseDraft = null;
      report = null;
      schedule = undefined;
      lastSuccessAt = null;
      providerOutOfCredits = false;
      page = 'assistant';
    }
    el('tab-intel').classList.remove('ag-secondary', 'ag-home');
    if (window.shopAgent === api) delete window.shopAgent;
  }
  function show() {
    if (!authorized()) return hide();
    root.hidden = false;
    drawer.hidden = false;
    trigger.hidden = !active;
    for (const b of briefs) b.hidden = !active;
    if (!active) {
      el('tab-intel').classList.remove('ag-secondary', 'ag-home');
      root.innerHTML = card(
        'Shop agent preview',
        '<p>Plan fair stock, follow recurring goals and review proposed changes. You approve every shop edit. Private work syncs with your publisher account.</p>',
        btn('enable', 'Enable preview'),
      );
      return;
    }
    if (!db || !intel) return;
    window.shopAgent = api;
    if (!root.children.length || root.querySelector('[data-agent="enable"]')) draw();
    else placePage();
    paintDraft();
    briefing();
  }
  // Puts up the assistant's own page, or makes room for one of the pages opened from it.
  function placePage() {
    const front = page === 'assistant';
    el('tab-intel').classList.toggle('ag-secondary', !front);
    el('tab-intel').classList.toggle('ag-home', front);
    el('tab-intel').classList.toggle('ag-bulk', page === 'bulk');
    home.wrap();
    home.desk.hidden = !front;
  }
  function navigate(next) {
    if (next !== 'assistant') {
      justLogged = '';
      moneyCard = null;
    }
    drawer.close();
    page = next;
    reviewCursor = 0;
    app.switchTab('intel');
    draw({ preserveDrafts: false });
    root.scrollIntoView({ block: 'nearest' });
  }
  function goalView() {
    return renderGoalsView({
      edit,
      goals: goals(),
      books: app.context().books,
      areas,
      esc,
      options,
      field,
      btn,
      card,
    });
  }
  function review() {
    if (!ready()) return '<p>Waiting for current records.</p>';
    const ctx = app.context();
    report = inspect(ctx, report?.area || 'overview', edit?.bookId || '', edit || {});
    let stockPanelHtml = '';
    if (report.area === 'inventory') {
      hydrateStockCases();
      const bookOptions = Object.entries(ctx.books || {}).map(([id, b]) => ({
        id,
        title: b?.title || id,
      }));
      const targetBookId =
        (edit?.bookId && ctx.books[edit.bookId] ? edit.bookId : '') ||
        (ctx.activeBook && ctx.activeBook !== 'all' && ctx.books[ctx.activeBook] ? ctx.activeBook : '') ||
        Object.keys(ctx.books)[0] ||
        '';
      const targetBook = ctx.books[targetBookId];
      const targetState = targetBookId ? ctx.states[targetBookId] : null;
      if (targetBook) {
        const projection = buildStockProjection(targetBook, targetState, today(), edit || {});
        const fairHistory = Array.isArray(targetState?.fairHistory) && targetState.fairHistory.length
          ? targetState.fairHistory
          : Array.isArray(edit?.fairHistory) && edit.fairHistory.length
            ? edit.fairHistory
            : null;
        const replay = fairHistory ? replayPastFairs(targetBook, targetState, fairHistory) : null;
        stockPanelHtml = renderStockPlanPanel({
          projection,
          replay,
          stockCase: stockCaseMap.get(targetBookId) || null,
          bookTitle: targetBook.title || targetBookId,
          currency: projection.currency || targetBook.currency || '',
          bookOptions,
          selectedBookId: targetBookId,
          caseNotice: stockCaseNotice,
          ready: ready(),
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
      lastSuccessAt,
      online: navigator.onLine,
      sheetsConnected: !!app.hasSheets?.(),
      cappedCount: schedule?.full ? 50 : 0,
      providerOutOfCredits,
    });
    const all = records();
    return renderApprovalsView({
      ready: true,
      report,
      edit,
      books: ctx.books,
      expenseDraft,
      expenseFormHtml: expenseDraft
        ? renderExpenseForm({
            draft: expenseDraft,
            books: ctx.books,
            categories: app.expenseCategories?.() || [],
            today: today(),
            btn,
            esc,
          })
        : '',
      inlineEdit,
      stockPanelHtml,
      monthEndPanelHtml,
      records: all,
      openBatches: openBatches(),
      intelBatchHtml: (b) => intel.intelBatchHtml(b),
      coverage,
      routes,
      btn,
      esc,
      line,
      card,
    });
  }
  function activity() {
    return renderActivityView({
      items: records(),
      filter: activityFilter,
      hasExecution: (agentId) => Boolean(get('execution-' + agentId)),
      btn,
      esc,
      line,
      card,
    });
  }
  // The AI the owner chose in Settings, when it is on.
  const ai = () => {
    const chosen = intel?.intelContext().taxCenter?.settings;
    return vertexOn(chosen) ? { model: chosen.vertexModel, location: chosen.vertexLocation } : null;
  };
  async function loadMeter(change = {}) {
    const out = await callCloud('money', 'aimeter', change);
    if (!out?.ok) throw Error(out?.error || 'Could not reach the AI limit.');
    meter = out.meter;
    if (typeof meter?.off === 'boolean') noteAiOff(meter.off);
  }
  /** Both switches as the two servers have them. One that can't be reached stays unknown. */
  let site = null;
  const loadSwitches = () => Promise.allSettled([loadMeter(), websiteSwitches().then((s) => { site = s; websiteOn = s.on; })]);
  /** The owner's own press. Each server keeps its own switch, so off holds with this app closed. */
  async function pressSwitch(which, on) {
    if (!navigator.onLine) throw Error('Connect to the internet to use the switches.');
    if (which === 'website') {
      site = await websiteSwitches({ site: on });
      websiteOn = site.on;
      void home.shared.load({ force: true }).then(() => { if (authorized()) draw(); }).catch(() => {});
      if (!on) return "The website's AI is off. Nothing there can spend.";
      return site.on ? "The website's AI is on." : "The website's AI is on. Its Assistant rests until it passes a practice, which only you can start.";
    }
    await loadMeter({ off: !on });
    if (!on) practising.stop();
    intel.renderIntel?.({ keep: true });
    // Claude is asked through the website, so the website has to know as well.
    try {
      site = await websiteSwitches({ inventory: on });
    } catch {
      return `The inventory app's AI is ${on ? 'on' : 'off'}, but the website could not be told, so ${on ? 'Claude may not answer yet' : 'Claude is stopped on this device only'}. Try the switch again in a minute.`;
    }
    return on ? "The inventory app's AI is on." : "The inventory app's AI is off. Nothing here can spend.";
  }
  const practising = createPractising({
    uid, get, records, save, ready, ai, signal: abort.signal, aiName: 'DeepSeek', websiteOn: () => websiteOn,
    context: () => app.context(), intelContext: () => intel.intelContext(), entriesContext: () => intel.entriesContext(),
    changed: () => { if (authorized() && page === 'settings') draw(); },
    ended() {
      if (!authorized()) return;
      void loadMeter().catch(() => {}).finally(draw);
      void sync().then(() => home.tell()).catch(() => {});
    },
  });
  function preferences() {
    return renderSettingsView({
      usage: usage(),
      limit: settings().limit,
      meter,
      site,
      practice: practising.shown(),
      practising: practising.on(),
      lessons: practising.lessons(),
      hushed: home.shared.state.hushed,
      schedule,
      btn,
      esc,
      line,
      card,
    });
  }
  // The same list on the home screen and in the panel that opens from any page.
  function needRows() {
    const signals = ready()
      ? (app.attention?.() || buildAttentionSignals(app.context().input)).signals
      : [];
    const { books, states, today: day } = app.context();
    const rows = needsYou({ batches: openBatches(), records: records(), signals, books, states, today: day });
    const failed = !aiOff() && practising.resting();
    if (failed) rows.unshift({
      group: 'assistant', title: 'The assistant is resting',
      detail: `It got ${failed.right} of ${failed.total} right in its practice, so it answers questions and prepares nothing until it passes.`,
      action: 'page', key: 'settings', label: 'See why',
    });
    return rows;
  }
  const needsHtml = () =>
    renderNeedsHtml({
      rows: needRows(), ready: ready(), esc, btn, fixHtml: app.fixControl,
      quiet: Boolean(moneyCard || drafting || justLogged),
    });
  // The card belongs to Quick log, which redraws it itself; this only shows or
  // hides it, and lists what was just logged with its Undo.
  function paintDraft() {
    const saved = !drafting && justLogged ? get(justLogged) : null;
    const logged = saved && !saved.undoneAt && !moneyCard ? saved : null;
    draft.hidden = !active || page !== 'assistant' || (!drafting && !logged && !moneyCard);
    draft.querySelector('[data-draft="card"]').hidden = !drafting;
    const money = draft.querySelector('[data-draft="money"]');
    money.hidden = !moneyCard;
    // Filled once when it opens, so a redraw never resets what he has typed.
    if (!moneyCard) money.innerHTML = '';
    patchView(draft.querySelector('[data-draft="logged"]'), logged ? renderLoggedHtml({ record: logged, esc, btn }) : '');
  }
  async function startDraft(quick, said) {
    if (!ready()) throw Error('Waiting for current records.');
    quickLog = quick;
    justLogged = '';
    moneyCard = null;
    drafting = true;
    typed = said;
    home.toChat();
    // Already on the home screen: stay put, so switching tabs can't undo the scroll below.
    if (page === 'assistant' && el('tab-intel').classList.contains('active')) draw();
    else navigate('assistant');
    const card = draft.querySelector('[data-draft="card"]');
    await quick.draftInline(
      {
        note: card.querySelector('.ql-note'),
        body: card.querySelector('.ql-body'),
        foot: card.querySelector('.ql-inline-foot'),
        onGone: () => {
          drafting = false;
          if (authorized()) draw();
        },
        onAsk: async (question) => {
          await ask(question);
          draw();
        },
        onLogged: (logged, problem) => recordLog(logged, problem),
      },
      said,
    );
    // Bring the whole card up, so Log it is not hidden under the bottom bar.
    if (drafting) setTimeout(() => card.scrollIntoView?.({ block: 'start', behavior: 'smooth' }), 120);
  }
  function openMoneyCard(type, preview) {
    quickLog?.cancelInline?.();
    drafting = false;
    justLogged = '';
    drawer.close();
    moneyCard = { type, preview };
    home.toChat();
    if (page !== 'assistant' || !el('tab-intel').classList.contains('active')) navigate('assistant');
    const money = draft.querySelector('[data-draft="money"]');
    money.innerHTML = type === 'invoice'
      ? renderInvoiceCard({ preview, esc, btn })
      : renderPaymentCard({ preview, today: today(), esc, btn });
    draw();
    setTimeout(() => money.scrollIntoView?.({ block: 'start', behavior: 'smooth' }), 120);
  }
  // Kept in the journal like a logged entry, so Undo survives a reload.
  async function recordMoney(record) {
    const id = 'money-' + crypto.randomUUID();
    moneyCard = null;
    try {
      await save({ id, status: 'done', createdAt: Date.now(), name: record.title, summary: `${record.title} · ${record.detail}`, ...record });
      justLogged = id;
    } catch (err) {
      warn(Error('Saved, but its Undo could not be kept here. Change it from the invoice instead.'));
      console.error('Agent: could not keep the invoice record', err);
    }
  }
  const amountText = (currency, amount) => `${currency}\u00a0${Number(amount).toFixed(2)}`;
  // Keeps the rate box and the short-payment line in step with what is typed.
  async function paymentTyped(lookUp) {
    const card = moneyCard;
    if (card?.type !== 'payment') return;
    const { preview } = card;
    const money = draft.querySelector('[data-draft="money"]');
    const currency = el('ag-pay-cur').value;
    money.querySelector('[data-short]').textContent = shortNote({ preview, amount: Number(el('ag-pay-amount').value), currency });
    const foreign = currency !== preview.bookCurrency;
    money.querySelector('.ag-pay-rate').hidden = !foreign;
    if (!lookUp) return;
    const input = el('ag-pay-rate');
    input.value = '';
    money.querySelector('[data-rate-label]').textContent = `1 ${currency} in ${preview.bookCurrency}`;
    if (!foreign) return;
    const rate = await (await invoicing()).lookupRate(currency, preview.bookCurrency, el('ag-pay-date').value);
    // A rate typed meanwhile is his, and a stale answer is for another currency.
    if (rate && moneyCard === card && el('ag-pay-cur').value === currency && !input.value) input.value = Number(rate).toFixed(4);
  }
  // What Log it saved is kept in the agent's journal, so it can still be taken
  // back after the screen is reloaded.
  async function recordLog(logged, problem) {
    drafting = false;
    const lines = logged.map((l) => l.line);
    const id = 'log-' + crypto.randomUUID();
    try {
      await save({
        id,
        kind: 'quicklog',
        name: 'Logged from the assistant',
        summary: lines.join('; '),
        status: 'done',
        createdAt: Date.now(),
        said: typed,
        lines,
        logged,
      });
      justLogged = id;
      notice = problem || '';
    } catch (err) {
      warn(Error('Logged, but its Undo could not be kept here. Undo it from History or Expenses instead.'));
      console.error('Agent: could not keep the log record', err);
    }
    if (authorized()) draw();
  }
  function draw(/** @type {{ preserveDrafts?: boolean }} */ { preserveDrafts = true } = {}) {
    if (!authorized()) return hide();
    if (!active || !intel) return;
    const front = page === 'assistant';
    placePage();
    const undo = stepBack && !error;
    const status = `<div class="ag-line ag-status"><p role="status">${esc(error || notice)}</p>${undo ? btn('undo-step', 'Undo') : ''}</div>`;
    let body = '';
    if (!front) {
      body =
        page === 'goals'
          ? `<div class="ag-line">${btn('all', 'Run shop review')}${btn('new', 'Plan a fair', 'inventory')}</div>${goalView()}`
          : page === 'approvals'
            ? review()
            : page === 'activity'
              ? activity()
              : page === 'bulk'
                ? ''
                : preferences();
    }
    patchView(
      root,
      front
        ? home.bar() + status
        : `<div class="ag-line">${btn('page', '← Back to assistant', 'assistant')}<h2>${esc(views[page])}</h2></div>${status}${body}`,
      { preserveDrafts },
    );
    paintDraft();
    if (front) {
      home.paint();
      const steps = home.desk.querySelector('#ag-home-ledger');
      if (steps) steps.innerHTML = homeLedger();
    }
    briefing();
  }
  function open() {
    if (!authorized() || !active) return;
    const { activeBook, books } = app.context();
    const tab = document.querySelector('.tab-panel.active')?.id?.replace('tab-', '') || 'today';
    const ctx = extractActiveRecordContext({ activeBook, books, activeTab: tab, routes, doc: document });
    const chips = starterChipsForContext({ ...ctx, activeTab: tab });
    drawer.innerHTML = renderDrawerHtml({
      ctx,
      chips,
      needsHtml: needsHtml(),
      recentStepLedgerHtml: liveSteps.length ? stepLedgerHtml(liveSteps) : '',
      areas,
      btn,
      esc,
    });
    if (!drawer.open) drawer.showModal();
    el('ag-request')?.focus();
  }
  // The website's request opens where the job is done. A price, name or ISBN becomes this app's own proposal, built
  // from the book as it is now.
  async function openWebsiteRequest(x) {
    const { area, bookId, pack, reason } = x.step || {};
    if (area === 'book') return app.switchTab('website');
    if (area === 'close') return action('month-end', monthIn(reason));
    if (area === 'fair') return pack?.length ? app.openFairKitModal({ packing: Object.fromEntries(pack.map((p) => [p.id, p.copies])) }) : navigate('goals');
    if (area === 'stock' && bookId) return app.editBook(bookId, 'print');
    if (area === 'stock') {
      edit = { area: 'inventory', name: reason };
      report = { area: 'inventory' };
      return navigate('approvals');
    }
    const out = runIntelTool('proposeEdits', { edits: websiteEdits(x), summary: 'From the website' }, intel.intelContext());
    if (!out.ok) throw Error(out.rejected?.[0]?.reason || out.error);
    const batchId = crypto.randomUUID();
    intel.stageAgentBatch(out.batch, batchId);
    await save({ ...x, status: 'reviewed', batchId });
    navigate('approvals');
    void sync(false);
  }
  async function openWork(x) {
    if (!ready() || x.conflict || x.status !== 'open') throw Error('Refresh the review first.');
    if (handedOver(x)) return openWebsiteRequest(x);
    const [step] = prepareWork([x.step], app.context());
    const { bookId, area } = step;
    if (area === 'invoice') return action('bill', JSON.stringify([bookId, step.storeId]));
    if (area === 'reminder') return action('remind', JSON.stringify([bookId, step.invoiceId]));
    if (area === 'bank' || area === 'receipts') return action(area, '');
    if (area === 'catalog') return action('bulk', '');
    if (area === 'rule') {
      await home.shared.addRule(step.draft);
      return action('done', x.id);
    }
    if (area === 'log') {
      const quick = await app.quick();
      if (!ready() || quick._quickLogState.phase !== 'idle') throw Error('Finish the open Quick Log first.');
      quick.openQuickLog({ listen: false });
      await quick.readSentence(step.draft, { localOnly: true });
      return;
    }
    if (area === 'stock' || area === 'fair') {
      edit = { bookId, area: 'inventory', name: step.reason };
      if (area === 'fair') navigate('goals');
      else {
        report = { area: 'inventory' };
        navigate('approvals');
      }
      return;
    }
    const tab = {
      author: 'dashboard',
      submissions: 'opencall',
      customer: 'customers',
      website: 'website',
      bigcartel: 'bigcartel',
      shipping: 'shipping',
      connections: 'sheets',
      subscriptions: 'taxcenter',
      payments: 'reconcile',
      close: 'taxcenter',
    }[area];
    if (bookId) app.switchBook(bookId);
    if (tab) app.switchTab(tab);
  }
  async function hashFile(file) {
    if (!file || !crypto?.subtle?.digest) return '';
    try {
      const buf = await file.arrayBuffer();
      const digest = await crypto.subtle.digest('SHA-256', buf);
      return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    } catch {
      return '';
    }
  }
  function expenseDeps(uploadFile) {
    return {
      uid,
      authorized,
      ready,
      getBooks: () => app.context().books,
      getStates: () => app.context().states,
      getBusinessExpenses: () => app.context().input?.taxCenter?.businessExpenses || [],
      getBankData: () => app.bankData?.() || null,
      supportsAtomic: !!(
        cloud.desk?.commitBookExpense &&
        navigator.onLine &&
        app.isFirestoreBook?.(expenseDraft?.bookId || '')
      ),
      hasSheets: !!app.hasSheets?.(),
      commitAtomic: (args) => cloud.desk.commitBookExpense(args),
      verifyExpense: ({ uid: u, bookId, operationId }) => cloud.desk.verifyBookExpense(u, bookId, operationId),
      exportExpenseRow: app.exportExpenseRow,
      uploadReceipt: uploadFile
        ? async (op) => {
            if (!app.saveReceipt) return { status: 'failed', error: 'Receipt saving is unavailable here.' };
            const saved = await app.saveReceipt(uploadFile, op.bookTitle, {
              date: op.approvedValues.date,
              desc: op.approvedValues.desc,
              cat: op.approvedValues.cat,
              amount: op.approvedValues.amount,
              currency: op.approvedValues.currency,
              book: op.bookTitle,
              index: 0,
            });
            return saved?.ref ? { refs: [saved.ref] } : { status: 'failed', error: 'Could not save the receipt.' };
          }
        : undefined,
      onVerified: async (bookId, exp) => {
        app.onExpenseSaved?.(bookId, exp);
      },
      persist: async (op) => {
        await save(op);
      },
    };
  }
  async function sheet(action, data) {
    const url = app.sheets();
    if (!url || !authorized() || !navigator.onLine) throw Error('Connect your Google Sheet and go online first.');
    const idToken = await cloud.auth.currentUser.getIdToken();
    if (
      !authorized() ||
      app.sheets() !== url ||
      !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)
    )
      throw Error('Check the Sheet connection.');
    const out = await tellScript(url, action, data, { idToken, signal: AbortSignal.timeout(20000) });
    if (!out.ok || !authorized()) throw Error(out.error || 'Paste the v68 Sheet script and redeploy it.');
    return out;
  }
  async function findings() {
    if (!settings().watch || !app.sheets()) return;
    await trackStep('Check scheduled emails', async () => {
      const inbox = await sheet('agentfindings', { op: 'list' });
      const { findings = [] } = inbox;
      schedule = { ...schedule, cadence: schedule?.cadence || 'Scheduled', last: inbox.last, full: inbox.full };
      if (inbox.full) notice = 'Checks paused. Review scheduled findings to free space.';
      const { fresh } = dedupeFindings(
        records(),
        findings.map((f) => ({ ...f, id: 'mail-' + f.id, source: 'mail', sourceId: f.id, revision: f.through || 0 })),
      );
      for (const f of fresh) {
        await save({
          id: f.id,
          kind: 'finding',
          source: 'mail',
          sourceId: f.sourceId,
          dedupeKey: f.dedupeKey,
          name: 'Email check',
          status: 'open',
          receipts: f.receipts,
          deliveries: f.deliveries,
          openCall: f.openCall,
          receiptScan: f.receiptScan,
          capped: f.capped,
          through: f.through,
        });
      }
    });
  }
  async function check(g) {
    if (!ready() || g.conflict) throw Error('Waiting for current shop data.');
    if (g.bookId && !app.context().books[g.bookId]) throw Error('A goal refers to a missing title.');
    const r = inspect(app.context(), g.area, g.bookId, g);
    if (r.rows.some((x) => x.unavailable)) throw Error('Some books have not loaded yet.');
    const s = g.bookId && r.rows[0]?.stock;
    const summary =
      r.signals.length +
      ' checks · ' +
      today() +
      (r.quietStores ? ' · ' + r.quietStores + ' quiet stores' : '') +
      (s ? ' · Pack ' + s.packed + ' of ' + s.target + ' · Short ' + s.shortage : '');
    const evidence=r.signals.map(x=>x.id);
    const prior=get(g.id);
    if(!prior || prior.summary!==summary || JSON.stringify(prior.evidence)!==JSON.stringify(evidence)) {
      await save({id:crypto.randomUUID(),kind:'check',goal:g.id,name:g.name,status:'Checked',summary,evidence});
    }
    await save({ ...g, checked: today(), summary, evidence });
    return r;
  }
  async function refresh() {
    if (!authorized()) return hide();
    if (!active || !intel || running || document.hidden) return;
    running = true;
    try {
      await trackStep('Refresh shop review', async () => {
        if (ready()) {
          const reconciled = reconcileWorkAgainstLive(records(), app.context());
          for (const item of reconciled.resolved) await save(item);
          for (const g of goals().filter((g) => goalDue(g, today()) && !g.conflict)) await check(g);
          lastSuccessAt = new Date().toISOString();
        }
        if (navigator.onLine) {
          await findings().catch((e) => {
            error = e.message;
          });
          await sync(true);
          await settleSheetExports();
          void plans.watch().catch((e) => console.warn('Agent: could not read what became of a plan', e));
          void home.load().then(() => home.tell()).catch((e) => console.warn('Agent: could not reach the shared record', e));
        }
      });
      if (!edit && !inlineEdit && !expenseDraft && !root.contains(document.activeElement)) draw();
      else briefing();
    } catch (e) {
      error = e.message;
    } finally {
      running = false;
    }
  }
  async function settleSheetExports() {
    for (const op of records().filter((x) => x.sheetExportStatus === 'queued' && x.sheetsId && !x.conflict)) {
      const next = settleQueuedExport(op, await app.sheetRowState?.(op.sheetsId)?.catch(() => null));
      if (next) await save(next);
    }
  }
  async function sync(pull = false) {
    if (syncing && !pull) return;
    syncing = true;
    try {
      await trackStep(pull ? 'Sync updates' : 'Save cloud sync', () => db.sync(pull));
    } catch {
      error = 'Private work saved on this device. Cloud sync needs attention.';
    } finally {
      syncing = false;
    }
  }
  async function ask(text, given) {
    if (!text.trim() && !given) throw Error('Enter a question first.');
    home.toChat({ talk: true });
    navigate('assistant');
    el('intel-input').value = text;
    providerOutOfCredits = false;
    await trackStep('Ask assistant', () => intel.sendIntelMessage(given));
    // Nothing was sent (offline, or no AI yet): back to today's list.
    if (!home.chatting()) home.toChat({ talk: false });
  }
  async function restage(items, undo = false, agentId) {
    const ctx = intel.intelContext();
    const edits = items.map((i) => ({
      target: i.target,
      id: i.id,
      bookId: i.bookId,
      field: i.fieldName,
      value: undo ? i.before : i.after,
    }));
    if (undo && items.some((i) => i.sidePatch || i.before == null))
      throw Error('Review this correction in its original screen.');
    const out = runIntelTool(
      'proposeEdits',
      { edits, summary: undo ? 'Undo selected changes' : 'Revised changes' },
      ctx,
    );
    if (
      !out.ok ||
      out.batch.items.length !== items.length ||
      out.batch.items.some((v, i) => v.before !== (undo ? items[i].after : items[i].before))
    )
      throw Error('Records have changed. Review the current values before proceeding.');
    intel.stageAgentBatch(out.batch, agentId);
    navigate('approvals');
    return true;
  }
  async function action(a, id) {
    if (!authorized()) return hide();
    const last = stepBack;
    stepBack = null;
    error = '';
    notice = '';
    if (a === 'enable') {
      storageSet('lm-agent-owner', uid);
      storageSet('lm-agent-enabled', '1');
      active = true;
      await init();
      return;
    }
    if (!active) return;
    const x = get(id);
    const text = el('ag-request')?.value || '';
    switch (a) {
      case 'disable':
        intel.stopIntelTurn();
        active = false;
        storageRemove('lm-agent-enabled');
        hide();
        show();
        return;
      case 'close':
        drawer.close();
        return;
      case 'drawer':
        open();
        return;
      case 'page':
        edit = null;
        expenseDraft = null;
        inlineEdit = null;
        report = null;
        monthEndPanelHtml = '';
        navigate(id);
        if (id === 'settings' && navigator.onLine) void loadSwitches().then(() => page === 'settings' && draw());
        return;
      case 'month-end':
      case 'month-end-reload': {
        if (!ready()) throw Error('Waiting for current records.');
        const requestedMonth = a === 'month-end-reload' ? String(el('ag-me-month')?.value || '').trim() : id || '';
        if (a === 'month-end-reload' && requestedMonth && !/^\d{4}-\d{2}$/.test(requestedMonth)) {
          throw Error('Choose a valid month (YYYY-MM).');
        }
        const { loadAndRenderMonthEndPanel } = await import('./views/month-end-panel.js');
        if (!authorized() || !ready()) return;
        const currentUid = cloud.auth?.currentUser?.uid || '';
        const ctx = app.context();
        const html = await loadAndRenderMonthEndPanel({
          context: {
            ...ctx,
            ...(typeof app.monthEndFeeds === 'function' ? { monthEndFeeds: () => app.monthEndFeeds() } : {}),
          },
          month: requestedMonth,
          session: {
            signedIn: Boolean(currentUid),
            uid: currentUid,
            isPublisher: Boolean(app.allowed()),
            isAuthor: !app.allowed(),
          },
          expectedPublisherUid: uid,
          esc,
        });
        if (!authorized() || !ready()) return;
        monthEndPanelHtml = html;
        if (a === 'month-end-reload') draw({ preserveDrafts: false });
        else navigate('approvals');
        return;
      }
      case 'close-month-end':
        monthEndPanelHtml = '';
        draw();
        return;
      case 'stock-case-event': {
        if (!ready()) throw Error('Waiting for current records.');
        const sep = id.indexOf(':');
        if (sep < 1) return;
        const evType = id.slice(0, sep);
        const bookId = id.slice(sep + 1);
        const ctx = app.context();
        const book = ctx.books[bookId];
        if (!book) throw Error('Open a valid title before updating a stock case.');
        const projection = buildStockProjection(book, ctx.states[bookId], today(), edit || {});
        if (projection.unavailable) throw Error('Stock records are unavailable.');
        hydrateStockCases();
        const existing = stockCaseMap.get(bookId) || null;
        const event =
          evType === 'close'
            ? { type: 'close', physicalCountVerified: true }
            : evType === 'pickup_promised'
              ? { type: 'pickup_promised', note: 'Store pickup promised' }
              : evType === 'delivery_slipped'
                ? { type: 'delivery_slipped', note: 'Printer delivery slipped' }
                : null;
        if (!event) return;
        const nextCase = updateStockCase(existing, projection, event);
        const stored = {
          ...nextCase,
          id: `stock-case-${bookId}`,
          kind: 'stock-case',
          name: `Stock case · ${book.title || bookId}`,
          summary: `Status: ${nextCase.status}`,
        };
        const earlier = get(stored.id);
        await save(stored);
        offerUndo(earlier, stored.id, 'Stock case updated.');
        stockCaseMap.set(bookId, stored);
        stockCaseNotice =
          evType === 'close' && nextCase.status !== 'closed'
            ? 'Case stays open — recount store shelves or clear shortage first.'
            : '';
        report = { ...(report || {}), area: 'inventory' };
        edit = { ...(edit || {}), bookId, area: 'inventory' };
        draw({ preserveDrafts: false });
        return;
      }
      case 'chip': {
        const req = el('ag-request');
        if (!req) return;
        req.value = id;
        req.focus();
        return;
      }
      case 'act-filter':
        activityFilter = ACTIVITY_FILTERS.includes(id) ? id : 'all';
        draw();
        return;
      case 'review-next': {
        const items = [...root.querySelectorAll('[data-ag-item]')];
        if (!items.length) return;
        const target = items[reviewCursor % items.length];
        reviewCursor = (reviewCursor + 1) % items.length;
        target.scrollIntoView?.({ block: 'nearest' });
        target.focus?.({ preventScroll: true });
        return;
      }
      case 'cancel-inline-edit':
        inlineEdit = null;
        break;
      case 'inline-prev': {
        if (inlineEdit?.mode !== 'intel' || inlineEdit.itemIndex <= 0) return;
        const values = [...inlineEdit.values];
        const currentInput = el('ag-inline-value');
        if (currentInput) values[inlineEdit.itemIndex] = currentInput.value;
        inlineEdit = intelInlineState({ ...inlineEdit, values }, inlineEdit.itemIndex - 1);
        draw({ preserveDrafts: false });
        return;
      }
      case 'new-plan': {
        const ctx = app.context();
        const bid = ctx.activeBook && ctx.activeBook !== 'all' && ctx.books[ctx.activeBook]
          ? ctx.activeBook
          : Object.keys(ctx.books)[0] || '';
        const book = ctx.books[bid];
        if (!book) throw Error('Load a title before creating a linked proposal.');
        const stores = ctx.states[bid]?.stores || [];
        const unbilled = (ctx.states[bid]?.ledger || []).filter(e => e && !e.voided && e.type === 'Sale' && e.status === 'pending' && !e.invoiceId);
        const items = unbilled.slice(0, 10).map((e) => ({
          id: 'sale-' + e.id,
          kind: 'consignmentMove',
          bookId: bid,
          moveType: 'Sale',
          before: { status: e.status, invoiceId: null },
          after: { type: 'Sale', storeName: e.storeName || stores.find(st => st.id === e.storeId)?.name || 'Store', qty: e.qty, amountDue: e.amountDue },
          sources: ['ledger:' + e.id],
        }));
        if (items.length) {
          items.push({
            id: 'inv-draft-' + bid,
            kind: 'invoice',
            ownerBookId: bid,
            dependsOn: items.map((x) => x.id),
            after: { taxRate: 0 },
          });
        }
        if (!items.length) throw Error('No unbilled pending consignment sales found on this title.');
        const graph = createProposalGraph({
          id: 'pg-' + crypto.randomUUID(),
          summary: `Unbilled consignment sales & draft invoice · ${book.title}`,
          items,
          ctx: { ...ctx, bankData: app.bankData?.() || null },
        });
        await save({ ...graph, kind: 'proposal-graph', name: graph.summary, status: 'open' });
        navigate('approvals');
        return;
      }
      case 'pg-toggle': {
        const [gid, itemId, nextStatus] = JSON.parse(id);
        const g = get(gid);
        if (!g) return;
        const updated = setProposalItemStatus(g, itemId, nextStatus, {
          ...app.context(),
          bankData: app.bankData?.() || null,
        });
        await save({ ...updated, kind: 'proposal-graph', name: updated.summary, status: 'open' });
        break;
      }
      case 'pg-edit': {
        const [gid, itemId] = JSON.parse(id);
        const g = get(gid);
        const it = g?.items?.find((x) => x.id === itemId);
        if (!g || !it) return;
        const fieldChoices = Object.keys(it.after || {});
        const fieldName = fieldChoices[0] || 'qty';
        const beforeVal = it.after?.[fieldName] ?? '';
        expenseDraft = null;
        inlineEdit = {
          mode: 'pg',
          graphId: gid,
          itemId,
          recordTitle: g.summary || it.kind,
          fieldChoices: fieldChoices.length ? fieldChoices : [fieldName],
          fieldName,
          fieldLabel: fieldName,
          beforeValue: beforeVal,
          value: String(beforeVal),
          expectedFieldVersion: Number(it.fieldVersions?.[fieldName] || 0),
          inputType: isNumericField(fieldName, beforeVal) ? 'number' : 'text',
          error: '',
        };
        navigate('approvals');
        return;
      }
      case 'pg-drop': {
        if (!x) return;
        await save({ ...x, status: 'dismissed' });
        break;
      }
      case 'new-expense': {
        const ctx = app.context();
        const defaultBook = ctx.activeBook && ctx.activeBook !== 'all' && ctx.books[ctx.activeBook]
          ? ctx.activeBook
          : Object.keys(ctx.books)[0] || '';
        inlineEdit = null;
        expenseDraft = {
          operationId: crypto.randomUUID(),
          bookId: defaultBook,
          date: ctx.today,
        };
        navigate('approvals');
        return;
      }
      case 'cancel-expense':
        expenseDraft = null;
        break;
      case 'verify-op': {
        if (!x || x.opType !== BOOK_EXPENSE_OP_TYPE) return;
        if (!cloud.desk?.verifyBookExpense || !navigator.onLine) {
          throw Error('Reconnect to verify saved records on the server.');
        }
        const verified = await verifyBookExpenseOp(x, {
          ...expenseDeps(null),
          supportsAtomic: true,
        });
        notice = verified.summary;
        break;
      }
      case 'retry-export': {
        if (!x || x.opType !== BOOK_EXPENSE_OP_TYPE) return;
        const retried = await retryBookExpenseExport(x, expenseDeps(null));
        notice = retried.sheetExportStatus === 'exported'
          ? 'Google Sheet export completed.'
          : (retried.sheetExportError || retried.status);
        break;
      }
      case 'review-expense-op': {
        if (!x || x.opType !== BOOK_EXPENSE_OP_TYPE) return;
        inlineEdit = null;
        expenseDraft = {
          operationId: x.operationId,
          bookId: x.bookId,
          ...x.approvedValues,
        };
        navigate('approvals');
        return;
      }
      case 'new':
        edit = {
          area: id || 'overview',
          bookId: id === 'inventory' && app.context().activeBook !== 'all' ? app.context().activeBook : '',
        };
        navigate('goals');
        return;
      case 'edit':
        edit = x;
        break;
      case 'cancel-edit':
        edit = null;
        break;
      case 'pause':
      case 'cancel':
        if (a === 'cancel' && !(await confirmDialog('The agent will stop checking this goal.', {
          title: 'Cancel “' + (x.name || 'this goal') + '”?', okLabel: 'Cancel goal', cancelLabel: 'Keep goal', danger: true,
        }))) return;
        await save({ ...x, status: a === 'cancel' ? 'cancelled' : x.status === 'active' ? 'paused' : 'active' });
        offerUndo(x, id, a === 'cancel' ? 'Goal cancelled.' : x.status === 'active' ? 'Goal paused.' : 'Goal resumed.');
        edit = null;
        break;
      case 'check':
        report = await check(x);
        edit = x;
        navigate('approvals');
        return;
      case 'inspect':
      case 'all':
        edit = null;
        monthEndPanelHtml = '';
        report = { area: id || 'overview' };
        navigate('approvals');
        return;
      case 'book':
        app.switchBook(id);
        app.switchTab('dashboard');
        return;
      case 'route':
        drawer.close();
        app.switchTab(id);
        return;
      case 'bill': {
        const [book, store] = JSON.parse(id);
        if (!ready() || !app.context().states[book]?.stores?.some((st) => st.id === store))
          throw Error('Store changed. Refresh this review.');
        app.switchBook(book);
        if (app.context().activeBook !== book || !ready()) throw Error('Select the invoice owner first.');
        window.openCreateInvoice(store);
        return;
      }
      case 'remind': {
        const [book, key] = JSON.parse(id);
        const inv = app.context().states[book]?.invoices?.find((i) => i.id === key);
        if (!ready() || reminderBlockReason(inv, { today: today(), days: 1 }))
          throw Error('This invoice is no longer eligible.');
        const amountLabel = [
          inv.currencyCode || inv.currency || app.context().books[book].currency,
          invoiceAmountOwed(inv),
        ].join(' ');
        const draft = buildReminderEmail(inv, { amountLabel, attached: false });
        if (await confirmDialog(draft.text, { title: 'Draft reminder · ' + inv.num, okLabel: 'Review invoice' }))
          window.openMoneyRecord({ to: 'invoice', id: key });
        return;
      }
      case 'invoice':
        window.openMoneyRecord({ to: 'invoice', id });
        return;
      case 'chase':
        // The app's own reminder: it asks before anything is emailed. The
        // panel closes first so that question is not hidden behind it.
        drawer.close();
        await app.remindInvoice(id);
        break;
      case 'signal':
        drawer.close();
        app.openTodoItem(id);
        return;
      case 'receipts':
        drawer.close();
        window.openEmailReceiptImportModal();
        return;
      case 'bank':
        drawer.close();
        window.openBankCheck();
        return;
      case 'bulk':
        navigate('bulk');
        el('intel-bulk').open = true;
        return;
      case 'pack': {
        const ctx = app.context();
        const book = ctx.books[id];
        const state = ctx.states[id];
        const prior = report?.rows?.find((r) => r.id === id)?.stock;
        const proj = buildStockProjection(book, state, today(), edit || {});
        const current = inspect(ctx, 'inventory', id, edit || {}).rows[0]?.stock;
        if (
          !ready() ||
          !current?.packed ||
          current.conflict ||
          JSON.stringify(current) !== JSON.stringify(prior) ||
          (prior?.packingFingerprint && !isPackingListValid({ fingerprint: prior.packingFingerprint, qty: current.packed }, proj).valid)
        ) {
          draw();
          throw Error('Stock changed. Review the new quantities.');
        }
        app.openFairKitModal({ packing: { [id]: current.packed } });
        return;
      }
      case 'ask-question':
        await ask(id);
        draw();
        return;
      case 'ask': {
        if (id === 'home') {
          const said = el('ag-ask')?.value || '';
          const part = home.given.part();
          const given = part && { name: part.name, text: part.text };
          const quick = said.trim() && !given ? await app.quick().catch(() => null) : null;
          if (!authorized()) return;
          if (quick?.looksLikeLog?.(said)) {
            if (el('ag-ask')) el('ag-ask').value = '';
            await startDraft(quick, said);
            return;
          }
          justLogged = '';
          const asked = () => el('intel-thread')?.querySelectorAll('.intel-msg').length || 0;
          const before = asked();
          // Sent: the box is free for the next thing while the answer is on its way.
          if (said.trim() && el('ag-ask')) el('ag-ask').value = '';
          const putBack = given && home.given.sent();
          try {
            await ask(said, given);
            draw();
          } finally {
            // Nothing was sent (offline, no key): give back what was typed.
            if (asked() === before) putBack?.();
            if (asked() === before && el('ag-ask') && !el('ag-ask').value) el('ag-ask').value = said;
          }
          return;
        }
        const quick = text.trim() ? await app.quick().catch(() => null) : null;
        if (!authorized()) return;
        if (quick?.looksLikeLog?.(text)) {
          drawer.close();
          await startDraft(quick, text);
          return;
        }
        const ctx = app.context();
        await ask(
          text +
            '\nCurrent title ID: ' +
            ctx.activeBook +
            '; screen: ' +
            (document.querySelector('.tab-panel.active')?.id || 'shop'),
        );
        return;
      }
      case 'log': {
        const quick = await app.quick();
        if (!authorized()) return;
        if (quick._quickLogState.phase === 'review' && text) throw Error('Finish the open Quick Log first.');
        drawer.close();
        quick.openQuickLog({ listen: false });
        if (id !== 'home' && text) await quick.readSentence(text, { localOnly: true });
        return;
      }
      case 'voice': {
        const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!Speech) throw Error('Voice input is unavailable in this browser.');
        const speech = new Speech();
        const input = el(id === 'home' ? 'ag-ask' : 'ag-request');
        speech.onresult = (e) => {
          if (authorized() && (id === 'home' || drawer.open)) input.value = e.results[0][0].transcript;
        };
        drawer.addEventListener('close', () => speech.abort(), { once: true });
        speech.start();
        return;
      }
      case 'work':
        await openWork(x);
        return;
      case 'rewrite': {
        if (!x?.step) return;
        expenseDraft = null;
        inlineEdit = {
          mode: 'rewrite',
          workId: x.id,
          recordTitle: workflows[x.step.area] || x.name || 'Draft',
          fieldName: 'draft',
          fieldLabel: 'Proposed text',
          beforeValue: x.step.draft || '',
          value: String(x.step.draft || ''),
          inputType: 'textarea',
          error: '',
        };
        navigate('approvals');
        return;
      }
      case 'done':
      case 'postpone':
      case 'reject':
      case 'reopen':
        await save({
          ...x,
          status: { done: 'reviewed', postpone: 'postponed', reject: 'rejected', reopen: 'open' }[a],
        });
        offerUndo(x, id, { done: 'Marked done.', postpone: 'Postponed.', reject: 'Rejected.', reopen: 'Back in approvals.' }[a]);
        break;
      case 'cancel-task':
        if (!x) return;
        intel.stopIntelTurn();
        await save({ ...x, status: 'cancelled', summary: 'Stopped by publisher. Remaining steps cancelled.' });
        offerUndo(x, id, 'Stopped.');
        break;
      case 'resume':
        await ask(
          x.name +
            (x.steps?.length
              ? '\nPreviously checked: ' + x.steps.join(', ') + '. Refresh evidence before continuing.'
              : ''),
        );
        return;
      case 'restore':
        if (x.agentId && get('execution-' + x.agentId)) throw Error('Check the existing execution in Activity.');
        if (x.agentId && openBatches().some((b) => b.agentId === x.agentId)) {
          navigate('approvals');
          return;
        }
        if (x.of === 'entries' || x.of === 'press') {
          intel.stageAgentBatch({ kind: x.of, summary: x.name, items: x.items, rejected: [], warnings: [] }, x.agentId);
          navigate('approvals');
        } else await restage(x.items, false, x.agentId);
        return;
      case 'undo':
        await restage(x.items, true);
        return;
      case 'undo-step': {
        if (!last) return;
        const now = get(last.id);
        if (!now || JSON.stringify(bare(now)) !== last.after)
          throw Error('This has changed since, so nothing was undone.');
        // A record that did not exist before is retired: nothing lists this kind.
        await save(last.before || { ...bare(now), kind: 'removed' });
        hydrateStockCases();
        edit = null;
        notice = 'Undone.';
        break;
      }
      case 'undo-edits': {
        if (!x || x.kind !== 'receipt' || x.undoneAt) return;
        if (!ready()) throw Error('Waiting for current records.');
        if (x.conflict) throw Error('Choose which version of this record to keep first.');
        const back = await intel.undoAppliedEdits(x.items);
        if (!back) break;
        if (!back.length) throw Error('Could not save, so nothing was undone.');
        const left = x.items.filter((i) => !back.some((b) => b.ref === i.ref));
        await save(left.length ? { ...x, items: left } : { ...x, status: 'Undone', undoneAt: Date.now() });
        if (!left.length) intel.markUndone(x.id.replace('execution-', ''));
        notice = left.length ? 'Some changes could not be saved. Try Undo again.' : 'Undone.';
        break;
      }
      case 'make-invoice': {
        const [bookId, storeId] = JSON.parse(id);
        if (!ready()) throw Error('Waiting for current records.');
        openMoneyCard('invoice', (await invoicing()).previewShopInvoice(bookId, storeId));
        return;
      }
      case 'mark-paid': {
        if (!ready()) throw Error('Waiting for current records.');
        const preview = (await invoicing()).previewPayment(id);
        openMoneyCard('payment', preview);
        // An invoice in another currency needs its rate straight away.
        if (preview.currency !== preview.bookCurrency) await paymentTyped(true);
        return;
      }
      case 'money-cancel':
        moneyCard = null;
        break;
      case 'full-invoice': {
        if (moneyCard?.type !== 'invoice') return;
        const { bookId, storeId } = moneyCard.preview;
        moneyCard = null;
        draw();
        app.switchBook(bookId);
        if (app.context().activeBook !== bookId || !ready()) throw Error('Select the invoice owner first.');
        window.openCreateInvoice(storeId);
        return;
      }
      case 'save-invoice': {
        if (moneyCard?.type !== 'invoice') return;
        if (!ready()) throw Error('Waiting for current records.');
        const { preview } = moneyCard;
        const dueDate = el('ag-inv-due').value;
        const email = el('ag-inv-email').value.trim();
        const jobs = await invoicing();
        if (!authorized() || moneyCard?.preview !== preview) return;
        const { invoice } = jobs.createShopInvoice(preview, { dueDate, email });
        await recordMoney({
          kind: 'invoice-made',
          title: `Invoice ${invoice.num} · ${amountText(preview.currency, invoice.total)}`,
          detail: [preview.storeName, dueDate && 'due ' + new Date(dueDate + 'T12:00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short' })].filter(Boolean).join(' · '),
          made: { bookId: preview.bookId, invoiceId: invoice.id, num: invoice.num, updatedAt: invoice.updatedAt },
        });
        break;
      }
      case 'save-payment': {
        if (moneyCard?.type !== 'payment') return;
        if (!ready()) throw Error('Waiting for current records.');
        const { preview } = moneyCard;
        const entry = {
          amount: el('ag-pay-amount').value,
          currency: el('ag-pay-cur').value,
          date: el('ag-pay-date').value,
          rate: el('ag-pay-rate').value,
          method: el('ag-pay-method').value,
        };
        const jobs = await invoicing();
        if (!authorized() || moneyCard?.preview !== preview) return;
        const snapshot = jobs.payInvoice(preview.invoiceId, entry);
        await recordMoney({
          kind: 'invoice-paid',
          title: `${preview.num} marked paid · ${snapshot.received}`,
          detail: [preview.storeName, entry.method].filter(Boolean).join(' · '),
          snapshot,
        });
        break;
      }
      case 'email-invoice': {
        if (!x || x.kind !== 'invoice-made' || x.undoneAt) return;
        await (await invoicing()).emailMadeInvoice(x.made.invoiceId);
        await save({ ...x, emailed: true });
        break;
      }
      case 'undo-invoice':
      case 'undo-payment': {
        const kind = a === 'undo-invoice' ? 'invoice-made' : 'invoice-paid';
        if (!x || x.kind !== kind || x.undoneAt) return;
        if (!ready()) throw Error('Waiting for current records.');
        if (x.conflict) throw Error('Choose which version of this record to keep first.');
        const jobs = await invoicing();
        const made = kind === 'invoice-made';
        const question = made
          ? `${x.made.num} is removed and its sales go back to not billed.${x.emailed ? ' You opened the email for it, so if you sent it, tell them it is cancelled.' : ''}`
          : `${x.snapshot.num} goes back to unpaid and ${x.snapshot.storeName} owes it again.${x.snapshot.stripeLink ? ' Its Stripe pay link stays off; make a new one from the invoice.' : ''}`;
        if (made && jobs.madeInvoiceBlock(x.made)) throw Error(jobs.madeInvoiceBlock(x.made));
        if (!(await confirmDialog(question, {
          title: made ? 'Delete this invoice?' : 'Undo this payment?',
          okLabel: made ? 'Delete invoice' : 'Undo payment',
          cancelLabel: 'Keep', danger: true,
        }))) return;
        // Read again: another tap or device may have undone it meanwhile.
        const now = get(x.id);
        if (!authorized() || !now || now.undoneAt) return;
        if (made) jobs.removeMadeInvoice(now.made);
        else jobs.undoPayment(now.snapshot);
        await save({ ...now, status: 'Undone', undoneAt: Date.now() });
        notice = made ? 'Invoice removed.' : 'Payment taken back.';
        break;
      }
      case 'undo-log': {
        if (!x || x.kind !== 'quicklog' || x.undoneAt) return;
        if (!ready()) throw Error('Waiting for current records.');
        if (x.conflict) throw Error('Choose which version of this record to keep first.');
        const quick = await app.quick();
        if (!(await confirmDialog(
          `${x.lines.join('\n')}\n\nOnly this is taken back. Stock and money go back to how they were.`,
          { title: 'Undo this entry?', okLabel: 'Undo', cancelLabel: 'Keep', danger: true },
        ))) return;
        // Read again: another tap or device may have undone it meanwhile.
        const now = get(x.id);
        if (!authorized() || !now || now.undoneAt) return;
        if (quick.missingRows(now.logged))
          throw Error('Not all of this is on this device, so nothing was undone. Let the app sync, or remove it from History or Expenses.');
        const back = quick.takeBack(now.logged);
        await save({ ...now, status: 'Undone', undoneAt: Date.now() });
        notice = back ? 'Taken back out of your books.' : 'Nothing left to undo. It had already been removed.';
        break;
      }
      case 'undo-entries': {
        if (!x || x.of !== 'entries' || x.undoneAt) return;
        if (!ready()) throw Error('Waiting for current records.');
        if (x.conflict) throw Error('Choose which version of this record to keep first.');
        await intel.bankFor(x.logged);
        const stop = intel.whyNotBack(x.logged);
        if (stop) throw Error(stop);
        const [one, many] = x.logged?.[0]?.kind === 'change' ? ['change', 'changes'] : ['entry', 'entries'];
        if (!(await confirmDialog(
          `${x.lines.join('\n')}\n\n${one === 'change' ? 'Only this is taken back. The records go back to how they were.' : 'Only this is taken back. Stock and money go back to how they were.'}`,
          { title: x.lines.length === 1 ? `Undo this ${one}?` : `Undo these ${x.lines.length} ${many}?`, okLabel: 'Undo', cancelLabel: 'Keep', danger: true },
        ))) return;
        // Read again: another tap or device may have undone it, or used it, meanwhile.
        const now = get(x.id);
        if (!authorized() || !now || now.undoneAt) return;
        const since = intel.whyNotBack(now.logged);
        if (since) throw Error(since);
        await intel.takeBackEntries(now.logged);
        await save({ ...now, status: 'Undone', undoneAt: Date.now() });
        intel.markUndone(now.id.replace('execution-', ''));
        notice = 'Taken back out of your books.';
        break;
      }
      case 'undo-expense': {
        if (!x || x.opType !== BOOK_EXPENSE_OP_TYPE) return;
        if (!ready()) throw Error('Waiting for current records.');
        if (x.conflict) throw Error('Choose which version of this record to keep first.');
        const env = () => ({ state: app.context().states[x.bookId], bankData: app.bankData?.() });
        const row = expenseToUndo(x, env());
        const sent = ['exported', 'queued', 'unknown'].includes(x.sheetExportStatus);
        if (!(await confirmDialog(
          `“${row.desc}” comes off ${x.bookTitle}${sent ? ' and its row is removed from your Google Sheet' : ''}. The receipt file is kept.`,
          { title: 'Undo this expense?', okLabel: 'Undo', cancelLabel: 'Keep', danger: true },
        ))) return;
        // Checked again: the books can change while the question is on screen.
        expenseToUndo(x, env());
        await app.removeExpense(x.bookId, row.id, { sheetsId: sent ? x.sheetsId : '' });
        if (env().state.expenses?.some((e) => e?.operationId === x.operationId))
          throw Error('The expense could not be removed. Check the Expenses tab.');
        await save({
          ...x,
          expenseStatus: 'undone',
          sheetExportStatus: sent ? 'removed' : 'not sent',
          sheetExportError: '',
          status: 'Undone',
          undoneAt: Date.now(),
          checkItems: [],
        });
        notice = 'Expense removed from your books.';
        break;
      }
      case 'revise': {
        const b = approvalMap.get(id);
        const items = (b?.items || []).filter((it) => !b.skipped.includes(it.ref));
        if (!items.length) return;
        expenseDraft = null;
        inlineEdit = intelInlineState(
          { mode: 'intel', batchId: id, agentId: b.agentId, items, values: items.map((it) => it.after), recordTitle: b.summary || 'Proposal' },
          0,
        );
        navigate('approvals');
        return;
      }
      case 'later': {
        const b = approvalMap.get(id);
        await save({
          id: 'later-' + crypto.randomUUID(),
          kind: 'proposal',
          name: b.summary,
          status: 'open',
          items: b.items.filter((it) => !b.skipped.includes(it.ref)),
          ...(CARDS.has(b.kind) ? { of: b.kind } : {}),
        });
        intel.dismissIntelProposal(id);
        notice = 'Saved in Activity for later.';
        break;
      }
      case 'limit': {
        const limit = Number(root.querySelector('[name=limit]').value);
        if (!Number.isInteger(limit) || limit < 0 || limit > 1000)
          throw Error('Choose a number of requests between 0 and 1,000.');
        const dollars = root.querySelector('[name=dollars]');
        if (dollars && Number(dollars.value) !== meter?.capDollars) {
          const capDollars = Number(dollars.value);
          if (!Number.isInteger(capDollars) || capDollars < 1 || capDollars > 100)
            throw Error('Choose a whole number of dollars from 1 to 100.');
          await loadMeter({ capDollars });
        }
        await save({ ...settings(), limit });
        notice = 'Limits saved.';
        break;
      }
      case 'ai-switch':
        notice = await pressSwitch(id, id === 'website' ? site?.off === true : meter?.off === true);
        break;
      case 'practise':
        void practising.start().catch(warn);
        return;
      case 'practise-stop':
        practising.stop();
        return;
      case 'forget':
        await practising.forget(id);
        void sync();
        break;
      case 'schedule': {
        if (
          id !== 'status' &&
          !(await confirmDialog('Change scheduled email checks to ' + id + '?', {
            title: 'Google Sheet schedule',
          }))
        )
          return;
        schedule = await sheet('agentschedule', { op: id === 'status' ? 'status' : 'set', cadence: id });
        if (!schedule.cadence) throw Error('Paste the v68 Sheet script and redeploy it.');
        await save({ ...settings(), watch: schedule.cadence !== 'off' });
        await findings();
        break;
      }
      case 'digest': {
        const pending = openBatches().length + records().filter((r) => r.kind === 'work' && r.status === 'open').length;
        const openFindings = records().filter((r) => r.kind === 'finding' && r.status === 'open').length;
        const digestText = `Pending decisions: ${pending}\nScheduled email checks: ${openFindings}\nDate: ${today()}`;
        const gate = await requireSeparateConfirmation(
          'message',
          { record: 'Owner-only shop digest', recipient: 'Your publisher email (Sheet owner)', timing: 'Send now' },
          (opts) => confirmDialog(opts.message, opts),
        );
        if (!gate.confirmed) return;
        await sheet('agentdigest', { summary: digestText });
        notice = 'Owner digest sent to your publisher address.';
        break;
      }
      case 'ack':
        await sheet('agentfindings', { op: 'ack', ids: [id.slice(5)] });
        await save({ ...x, status: 'reviewed' });
        break;
      case 'accept':
        if (!(await confirmDialog('The version you changed on this device will be discarded.', {
          title: 'Keep the newer version?', okLabel: 'Keep newer', cancelLabel: 'Not yet', danger: true,
        }))) return;
        await db.acceptRemote(id);
        break;
    }
    draw();
    void sync();
  }
  let investigation;
  const operations = new Map();
  let writing = Promise.resolve();
  const recorded = new Map();
  function archiveBatches(map) {
    for (const b of map.values()) {
      if (!b.agentId && b.status !== 'open') continue;
      b.agentId ||= crypto.randomUUID();
      const id = 'batch-' + b.agentId;
      const data = {
        id,
        kind: 'proposal',
        name: b.summary || 'Shop edits',
        status: b.status,
        agentId: b.agentId,
        items: b.items.filter((it) => !b.skipped.includes(it.ref)),
        ...(CARDS.has(b.kind) ? { of: b.kind } : {}),
      };
      const key = JSON.stringify(data);
      if (recorded.get(id) === key || get(id)?.conflict) continue;
      recorded.set(id, key);
      writing = writing
        .then(() => save(data))
        .catch((e) => {
          recorded.delete(id);
          warn(e);
        });
    }
    return writing;
  }
  // Puts prepared jobs in Approvals, leaving out any that already wait there.
  async function stageWork(steps) {
    let staged = 0;
    for (const step of steps) {
      const key = JSON.stringify(step);
      const waiting = (x) => x.kind === 'work' && ['open', 'postponed'].includes(x.status) && JSON.stringify(x.step) === key;
      if (records().some(waiting)) continue;
      await save({
        id: crypto.randomUUID(),
        kind: 'work',
        name: workflows[step.area],
        status: 'open',
        step,
        task: investigation?.id,
        summary: step.reason,
      });
      staged++;
    }
    return { staged, skipped: steps.length - staged, location: 'Approvals', executed: false };
  }
  const plans = createPlans({
    esc, get, records, save, context: () => app.context(), intelContext: () => intel.intelContext(), intel: () => intel,
    entries: () => ({ ...intel.entriesContext(), given: Boolean(intel.intelGiven?.()) }),
    task: () => investigation, online: () => navigator.onLine, redraw: () => { if (authorized()) intel.renderIntel({ keep: true }); },
  });
  let timer;
  let websiteOn = false;
  let meter = null;
  async function init() {
    if (!intel) {
      db = journal(uid, authorized);
      await db.load();
      intel = await app.intel();
      approvalMap = intel.INTEL_PROPOSALS;
      timer = setInterval(refresh, 900000);
    }
    if (!authorized()) return hide();
    show();
    draw();
    // Cards kept from last time are drawn by this desk, which wasn't here when the chat was first shown.
    intel.renderIntel?.({ keep: true });
    void home.load();
    void refresh();
    if (navigator.onLine) void websiteLinkOn().then((on) => {
      websiteOn = on;
      if (page === 'assistant') draw();
    });
  }
  const api = {
    uid,
    hide,
    show,
    open,
    ready,
    dispose() {
      hide();
      if (current === api) current = null;
      abort.abort();
      clearInterval(timer);
      nodes.forEach((n) => n.remove());
    },
    changed(map) {
      if (!authorized() || !active) return;
      // A bulk edit's preview is answered in Approvals, like any other change.
      const previewed = page === 'bulk' && [...map.values()].some((b) => b.status === 'open' && !b.agentId);
      approvalMap = map;
      archiveBatches(map).then(() => sync()).then(() => home.tell()).catch(() => {});
      if (previewed) return navigate('approvals');
      if (page === 'approvals' || page === 'assistant') draw();
      else briefing();
    },
    /** What one question may use. Changes are prepared only by the model that passed the practice. */
    turn(tools, status, model) {
      let rounds = 0;
      const question = questionTools({
        tools,
        website: websiteOn,
        mayPrepare: Boolean(model) && practising.passed(model),
        shop: app.context,
        entries: () => ({ ...intel.entriesContext(), given: Boolean(intel.intelGiven?.()) }),
        stage: stageWork,
        layOut: plans.layOut,
        async before(name, args) {
          if (!ready()) throw Error('Wait for current records.');
          if (usesBank(name, args)) await intel.readyBank();
          const area = usesSteps(name, args);
          if (area) await intel.readySteps(area);
          if (!investigation) return;
          investigation.steps.push(name);
          await save(investigation);
        },
      });
      const looked = { id: investigation?.id, history: intel.intelBefore?.() || [], given: intel.intelGiven?.() || null, results: [] };
      return {
        rules: home.shared.state.rules.map((r) => r.text),
        corrections: correctionsOf(practising.lessons()),
        maxRounds: 10,
        fetchImpl: budget,
        callCloudFn: cloudBudget,
        beforeRound() {
          if (++rounds > 10) throw Error('Investigation paused after ten rounds.');
        },
        onToolStep: (name) => status(name === 'planJob' ? 'Working out the plan…' : 'Checking ' + name.replace(/([A-Z])/g, ' $1').toLowerCase() + '…'),
        ...question,
        // Kept on this device, so an answer marked wrong can be asked again on the same figures.
        async executeTool(name, args, ctx) {
          const result = await question.executeTool(name, args, ctx);
          if (looked.id && !PREPARES.has(name)) looked.results.push({ name, args: args ?? {}, result });
          if (looked.id) practising.looks.keep(looked);
          return result;
        },
      };
    },
    /** The bigger jobs planned while answering, to show under the answer. */
    takePlans: () => plans.take(),
    planHtml: (plan, about) => plans.html(plan, about),
    async start(name) {
      plans.take();
      const task = { kind: 'task', id: crypto.randomUUID(), name, status: 'Investigating', askedAt: Date.now() };
      task.steps = [];
      await save(task);
      investigation = task;
      home.busy(true);
      if (page === 'assistant') draw();
      return task;
    },
    /** `about`: { ai, costMicros, batches }, for the record. */
    async finish(task, status, summary, about = {}) {
      investigation = null;
      home.busy(false);
      if (page === 'assistant') draw();
      await save({ ...task, status, summary, ...about });
      void sync().then(() => home.tell()).catch(() => {});
    },
    // Intelligence handles its own errors, so it reports a failed turn here.
    providerFailed(e) {
      if (!isCreditExhaustedError(e)) return;
      providerOutOfCredits = true;
      notice = e.__viaVertex && e.status === 402
        ? e.message
        : 'Your AI provider is out of credits. Showing local checks instead.';
      report = { area: 'overview' };
      navigate('approvals');
    },
    async claim(b, live) {
      if (operations.has(b) || !ready()) return false;
      b.agentId ||= crypto.randomUUID();
      const receipt = {
        kind: 'receipt',
        id: 'execution-' + b.agentId,
        attempt: crypto.randomUUID(),
        name: b.summary || 'Reviewed edits',
        status: 'Executing',
        items: [],
        ...(b.kind === 'press' ? { of: 'press' } : {}),
        summary: live.map((it) => (it.press ? it.afterText : it.entry ? it.record : it.record + ' · ' + it.beforeText + ' → ' + it.afterText)).join('\n'),
      };
      const holds = () => (b.kind === 'press' ? intel.pressStands(b) : b.kind === 'entries' ? !intel.readCard(b).blocked : validatePreview(live,intel.intelContext(),runIntelTool));
      operations.set(b, receipt);
      try {
        if(!holds())throw Error('Preview changed. Review fresh values before approving.');
        await archiveBatches(approvalMap);
        const batch = get('batch-' + b.agentId);
        if (
          !batch ||
          batch.conflict ||
          batch.status !== 'open' ||
          JSON.stringify(batch.items) !== JSON.stringify(live)
        )
          throw Error('Review this changed batch again.');
        await db.sync(false);
        // The claim stops two devices approving one batch at once, which needs the
        // server. Offline, the edit saves like any other offline edit and the
        // receipt syncs later; holding it back would stop work at a fair.
        if (navigator.onLine) await db.claim(receipt, batch.id);
        else if (get(receipt.id)) throw Error('Check the existing execution in Activity.');
        else await save(receipt);
        if(!ready() || !holds()){
          await api.result(b,'Changed',[]);
          throw Error('The records changed while you were reviewing. Prepare a fresh proposal.');
        }
        return true;
      } catch (e) {
        operations.delete(b);
        warn(e);
        return false;
      }
    },
    /** `more`: what an entries card keeps for its Undo ({ of, lines, logged }). */
    async result(b, status, items, more = {}) {
      const op = operations.get(b);
      try {
        await save({ ...op, status, items, ...more, ...(items.length ? { doneAt: Date.now() } : {}) });
        void sync();
      } catch (e) {
        warn(e);
      }
      operations.delete(b);
    },
  };
  current = api;
  for (const node of nodes)
    listen(node, 'click', (e) => {
      // To-do buttons are handled app-wide; get the panel out of their way.
      if (e.target.closest('[data-fix]')) drawer.close();
      const copy = e.target.closest('[data-copy-draft]');
      if (copy) void copyDraft(copy);
      const button = e.target.closest('[data-agent]');
      if (!button || button.disabled) return;
      button.disabled = true;
      const own = active && authorized() && Object.hasOwn(home.acts, button.dataset.agent) && home.acts[button.dataset.agent];
      if (own) {
        error = '';
        notice = '';
        stepBack = null;
      }
      Promise.resolve(own ? own(button.dataset.key) : action(button.dataset.agent, button.dataset.key))
        .catch(warn)
        .finally(() => {
          button.disabled = false;
        });
    });
  listen(draft, 'input', (e) => {
    if (e.target.id === 'ag-pay-amount') void paymentTyped(false).catch(warn);
  });
  listen(draft, 'change', (e) => {
    if (e.target.id === 'ag-pay-cur' || e.target.id === 'ag-pay-date') void paymentTyped(true).catch(warn);
  });
  listen(root, 'input', (e) => {
    if (!authorized() || !inlineEdit || e.target.id !== 'ag-inline-value') return;
    inlineEdit.value = e.target.value;
    if (inlineEdit.mode === 'intel' && Array.isArray(inlineEdit.values)) {
      inlineEdit.values[inlineEdit.itemIndex] = e.target.value;
    }
  });
  listen(root, 'change', (e) => {
    if (e.target.id === 'ag-stock-book') {
      edit = { ...(edit || {}), bookId: e.target.value, area: 'inventory' };
      stockCaseNotice = '';
      report = { ...(report || {}), area: 'inventory' };
      draw({ preserveDrafts: false });
      return;
    }
    if (e.target.name === 'field' && e.target.form?.id === 'ag-inline-edit' && inlineEdit?.mode === 'pg') {
      const g = get(inlineEdit.graphId);
      const it = g?.items?.find((row) => row.id === inlineEdit.itemId);
      const nextField = e.target.value;
      const beforeVal = it?.after?.[nextField] ?? '';
      inlineEdit = {
        ...inlineEdit,
        fieldName: nextField,
        fieldLabel: nextField,
        beforeValue: beforeVal,
        value: String(beforeVal),
        expectedFieldVersion: Number(it?.fieldVersions?.[nextField] || 0),
        inputType: isNumericField(nextField, beforeVal) ? 'number' : 'text',
        error: '',
      };
      draw({ preserveDrafts: false });
    }
  });
  listen(home.desk, 'submit', (e) => {
    e.preventDefault();
    if (!authorized()) return;
    if (e.target.id === 'ag-ask-form') action('ask', 'home').catch(warn);
    if (e.target.id === 'ag-rule-form') void home.addRule(new FormData(e.target).get('rule'));
    if (e.target.id === 'ag-wrong-form') void home.markWrong(new FormData(e.target).get('wanted'));
  });
  listen(root, 'submit', async (e) => {
    e.preventDefault();
    if (!authorized()) return;
    if (e.target.id === 'ag-inline-edit' && inlineEdit) {
      try {
        const fd = new FormData(e.target);
        const rawValue = String(fd.get('value') ?? '');
        if (inlineEdit.inputType === 'number') {
          const num = Number(rawValue.trim());
          if (!rawValue.trim() || !Number.isFinite(num)) {
            inlineEdit = { ...inlineEdit, value: rawValue, error: 'Enter a valid number.' };
            draw();
            return;
          }
        }
        if (inlineEdit.mode === 'intel') {
          const liveBatch = approvalMap?.get(inlineEdit.batchId);
          if (!liveBatch || liveBatch.status !== 'open') {
            inlineEdit = null;
            error = 'This proposal is no longer open. Refresh approvals and try again.';
            draw({ preserveDrafts: false });
            return;
          }
          const values = [...inlineEdit.values];
          values[inlineEdit.itemIndex] = rawValue;
          if (inlineEdit.itemIndex + 1 < inlineEdit.items.length) {
            inlineEdit = intelInlineState({ ...inlineEdit, values }, inlineEdit.itemIndex + 1);
            draw({ preserveDrafts: false });
            return;
          }
          const edits = inlineEdit.items.map((it, idx) => ({
            target: it.target,
            id: it.id,
            bookId: it.bookId,
            field: it.fieldName,
            value: values[idx],
          }));
          const out = runIntelTool('proposeEdits', { edits, summary: 'Revised changes' }, intel.intelContext());
          const mismatchIdx = out.batch?.items?.findIndex(
            (v, i) => v.before !== inlineEdit.items[i].before || v.bookId !== inlineEdit.items[i].bookId,
          ) ?? -1;
          if (!out.ok || out.batch.items.length !== inlineEdit.items.length || mismatchIdx >= 0) {
            const rejected = out.batch?.rejected?.[0] || out.rejected?.[0];
            const failIdx =
              Number.isInteger(rejected?.at) && rejected.at >= 0 && rejected.at < inlineEdit.items.length
                ? rejected.at
                : mismatchIdx >= 0
                  ? mismatchIdx
                  : inlineEdit.itemIndex;
            const reason =
              rejected?.reason ||
              out.error ||
              'Records have changed. Review the current values before proceeding.';
            inlineEdit = { ...intelInlineState({ ...inlineEdit, values }, failIdx), error: reason };
            draw({ preserveDrafts: false });
            return;
          }
          if (approvalMap?.get(inlineEdit.batchId)?.status !== 'open') {
            inlineEdit = null;
            error = 'This proposal is no longer open. Refresh approvals and try again.';
            draw({ preserveDrafts: false });
            return;
          }
          intel.stageAgentBatch(out.batch, inlineEdit.agentId);
          intel.dismissIntelProposal(inlineEdit.batchId);
          inlineEdit = null;
          navigate('approvals');
          void sync();
          return;
        }
        if (inlineEdit.mode === 'pg') {
          const g = get(inlineEdit.graphId);
          if (!g) throw Error('Proposal plan is no longer available.');
          const fieldName = String(fd.get('field') || inlineEdit.fieldName);
          const updated = applyFieldCorrection(g, inlineEdit.itemId, fieldName, rawValue, {
            expectedFieldVersion: inlineEdit.expectedFieldVersion,
            ctx: { ...app.context(), bankData: app.bankData?.() || null },
          });
          await save({ ...updated, kind: 'proposal-graph', name: updated.summary, status: 'open' });
          inlineEdit = null;
          draw();
          void sync();
          return;
        }
        if (inlineEdit.mode === 'rewrite') {
          const w = get(inlineEdit.workId);
          if (!w?.step) throw Error('Draft item is no longer available.');
          if (!rawValue.trim()) {
            inlineEdit = { ...inlineEdit, value: rawValue, error: 'Enter revised text before staging.' };
            draw();
            return;
          }
          const [step] = prepareWork([{ ...w.step, draft: rawValue }], app.context());
          await save({ ...w, step });
          inlineEdit = null;
          draw();
          void sync();
          return;
        }
      } catch (err) {
        inlineEdit = { ...inlineEdit, error: err.message || String(err) };
        draw();
      }
      return;
    }
    if (e.target.id === 'ag-expense') {
      try {
        const fd = new FormData(e.target);
        const bookId = String(fd.get('bookId') || '');
        const ctx = app.context();
        const book = ctx.books[bookId];
        if (!book) throw Error('Select a loaded title.');
        const file = fd.get('receiptFile');
        const hasFile = file instanceof File && file.size > 0;
        const fileHash = hasFile ? await hashFile(file) : '';
        const op = buildBookExpenseOperation({
          operationId: expenseDraft?.operationId || crypto.randomUUID(),
          bookId,
          book,
          expense: {
            desc: String(fd.get('desc') || '').trim(),
            cat: String(fd.get('cat') || 'Other').trim(),
            date: String(fd.get('date') || ''),
            amount: Number(fd.get('amount') || 0),
            ref: String(fd.get('ref') || '').trim(),
          },
          bankAccount: String(fd.get('bankAccount') || '').trim(),
          bankLine: String(fd.get('bankLine') || '').trim(),
          emailMsgId: String(fd.get('emailMsgId') || '').trim(),
          fileHash,
          hasFileToUpload: hasFile,
        });
        const supportsAtomic = !!(
          cloud.desk?.commitBookExpense &&
          navigator.onLine &&
          app.isFirestoreBook?.(bookId)
        );
        const ok = await confirmDialog(
          `Save this book expense to ${book.title}?` +
            (supportsAtomic ? ' The expense and its completion record save together.' : ' Atomic save is unavailable right now, so this will stop before writing.'),
          {
            title: 'Approve book expense',
            okLabel: 'Save expense',
            details: [
              ['Book', book.title],
              ['Date', op.approvedValues.date],
              ['Description', op.approvedValues.desc],
              ['Category', op.approvedValues.cat],
              ['Amount', `${op.approvedValues.amount.toFixed(2)} ${op.approvedValues.currency}`],
              ['Receipt', hasFile ? file.name : (op.approvedValues.emailMsgId ? 'Linked email ID' : 'None')],
            ],
          },
        );
        if (!ok || !authorized()) return;
        const out = await executeBookExpenseOp(op, {
          ...expenseDeps(hasFile ? file : null),
          supportsAtomic,
        });
        expenseDraft = null;
        notice = out.summary;
        navigate('activity');
        void sync();
      } catch (err) {
        warn(err);
      }
      return;
    }
    if (e.target.id !== 'ag-goal') return;
    try {
      const data = Object.fromEntries(new FormData(e.target));
      if (
        !data.bookId &&
        ['reserved', 'buffer', 'incoming', 'target', 'minimum', 'unit'].some((k) => Number(data[k]))
      )
        throw Error('Choose one title for your packing plan.');
      const g = normalizeGoal({ ...data, kind: 'goal', id: edit?.id || crypto.randomUUID(), status: 'active' });
      const earlier = get(g.id);
      report = await check(g);
      edit = g;
      if (earlier) offerUndo(earlier, g.id, 'Goal saved.');
      navigate('approvals');
      void sync();
    } catch (err) {
      warn(err);
    }
  });
  listen(drawer, 'submit', (e) => {
    e.preventDefault();
    action('ask', '').catch(warn);
  });
  listen(drawer, 'change', async (e) => {
    if (e.target.id !== 'ag-file' || !authorized()) return;
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const name = String(file.name || 'upload');
      if (/\.csv$/i.test(name) || file.type === 'text/csv') {
        const text = await file.text();
        const rows = text.split(/\r?\n/).filter(Boolean).length;
        await save({
          id: 'draft-' + crypto.randomUUID(),
          kind: 'work',
          name: 'CSV import draft',
          status: 'open',
          step: { area: 'bank', bookId: '', reason: `Review ${Math.max(0, rows - 1)} CSV rows from ${name}`, draft: '' },
          summary: `Uploaded ${name} (${Math.max(0, rows - 1)} rows). Open Bank Check to import.`,
        });
        notice = `Saved CSV draft (${name}) in Approvals.`;
        drawer.close();
        navigate('approvals');
      } else {
        const ctx = app.context();
        const bid = ctx.activeBook && ctx.activeBook !== 'all' && ctx.books[ctx.activeBook]
          ? ctx.activeBook
          : Object.keys(ctx.books)[0] || '';
        inlineEdit = null;
        expenseDraft = {
          operationId: crypto.randomUUID(),
          bookId: bid,
          date: ctx.today,
          desc: name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').slice(0, 120),
        };
        notice = `Prepared book-expense draft from ${name}. Attach and approve in Approvals.`;
        drawer.close();
        navigate('approvals');
      }
    } catch (err) {
      warn(err);
    }
  });
  listen(trigger, 'click', open);
  listen(document, 'keydown', (e) => {
    if (active && authorized() && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j') {
      e.preventDefault();
      open();
    }
  });
  listen(window, 'inventory-role-change', () => {
    if (!authorized()) hide();
    else show();
  });
  listen(window, 'online', refresh);
  listen(document, 'visibilitychange', refresh);
  if (active) await init();
  else show();
}
