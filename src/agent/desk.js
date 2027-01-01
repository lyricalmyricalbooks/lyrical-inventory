// The assistant, put together: what its files share, its buttons, and when its page and panel are drawn again.
import { cloud } from '../data/cloud.js';
import { btn, card, el, esc, routes } from './desk-parts.js';
import { createHome } from './home.js';
import { storageRead, storageSet } from '../data/device.js';
import { stepLedgerHtml } from './ui-primitives.js';
import { callCloud } from '../lib/cloud-api.js';
import { vertexOn } from '../lib/vertex-chat.js';
import { websiteLinkOn, websiteSwitches } from './website.js';
import { createPractising } from './practising.js';
import { renderNeedsHtml } from './views/home-view.js';
import { extractActiveRecordContext, renderDrawerHtml, starterChipsForContext } from './drawer.js';
import { areas } from './planner.js';
import { CARDS } from './views/approvals-view.js';
import { validatePreview, workflows } from './work.js';
import { createPlans } from './plans.js';
import { journal } from './journal.js';
import { PREPARES, questionTools, usesBank, usesSteps } from './toolset.js';
import { correctionsOf } from './lessons.js';
import { isCreditExhaustedError } from './reconcile.js';
import { runIntelTool } from '../lib/publisher-intel-tools.js';
import { action } from './desk-actions.js';
import { changeField, submitForm, takeFile } from './desk-forms.js';
import { paintDraft, startDraft, openMoneyCard, recordMoney, paymentTyped, recordLog } from './desk-money.js';
import {
  goalView, review, activity, preferences, needRows, draw, updateTriggerBadge, clearTriggerBadge, briefing,
} from './desk-pages.js';
import {
  openWebsiteRequest, openWork, hashFile, expenseDeps, sheet, findings, check, refresh, settleSheetExports, sync,
  ask, restage, pressSwitch, loadMeter,
} from './desk-jobs.js';
import './desk.css';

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

/** The boxes the assistant draws in, put where they belong on the page. */
function buildParts() {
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
  return { root, draft, drawer, trigger, briefs };
}

/** What is on screen and being worked on, before anything has loaded. */
const startingState = () => ({
  db: undefined,
  intel: undefined,
  page: 'assistant',
  report: undefined,
  edit: undefined,
  expenseDraft: undefined,
  inlineEdit: null,
  activityFilter: 'all',
  notice: '',
  stepBack: null,
  syncing: false,
  running: false,
  lastSuccessAt: null,
  providerOutOfCredits: false,
  schedule: undefined,
  error: '',
  approvalMap: undefined,
  monthEndPanelHtml: '',
  stockCaseNotice: '',
  reviewCursor: 0,
  quickLog: null,
  drafting: false,
  justLogged: '',
  typed: '',
  // The invoice or payment being checked on the home screen.
  moneyCard: null,
});

export async function mount(app) {
  /** Everything the assistant's files share: what is on screen, what is being worked on, and what each can do. @type {Record<string, any>} */
  const hq = {};
  const uid = cloud.auth?.currentUser?.uid;
  if (!uid || !app.allowed()) {
    current?.hide();
    return;
  }
  if (current?.uid === uid) return current.show();
  current?.dispose();
  const authorized = () => !abort.signal.aborted && cloud.auth?.currentUser?.uid === uid && app.allowed();
  const ready = () => hq.active && authorized() && app.ready();
  const abort = new AbortController();
  const listen = (obj, event, handler) => obj.addEventListener(event, handler, { signal: abort.signal });
  const { root, draft, drawer, trigger, briefs } = buildParts();
  const home = createHome({
    uid, esc, listen,
    patch: (node, html) => patchView(node, html),
    records: () => records(),
    needs: () => hq.needRows(),
    ready: () => ready(),
    // Before its first pass. Once it has passed and then failed, that is a line of its own in the list (needRows).
    resting: () => Boolean(ai()) && !practising.on() && !practising.resting() && !practising.passed(ai().model),
    busyWith: () => hq.drafting || Boolean(hq.moneyCard),
    fixHtml: app.fixControl,
    async teach(id, wanted) {
      await practising.teach(id, wanted);
    },
    forget: (id) => practising.forget(id),
    linked: () => hq.websiteOn,
    planned: (job, words) => hq.intel.askPlan(words, () => plans.fromButton(job, words)),
    plans: () => plans,
    intel: () => hq.intel,
    redraw: () => { if (hq.page === 'assistant' && hq.active && authorized()) hq.draw(); },
  });
  root.after(home.desk);
  home.draftSlot.append(draft);
  const nodes = [root, home.desk, drawer, trigger, ...briefs];
  hq.active = storageRead('lm-agent-enabled') === '1' && storageRead('lm-agent-owner') === uid;
  let liveSteps = [];
  Object.assign(hq, startingState());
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
    if (!authorized() || !hq.active) return;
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
        return [...scope.querySelectorAll('[name]')].find((field) => field.getAttribute('name') === ref.name) || null;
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
  const records = () => hq.db?.list().sort((a, b) => b.updated - a.updated) || [];
  const get = (id) => records().find((x) => x.id === id);
  const goals = () => records().filter((x) => x.kind === 'goal' && x.status !== 'cancelled');
  const openBatches = () => [...(hq.approvalMap?.values() || [])].filter((b) => b.status === 'open');
  const warn = (e) => {
    hq.error = e.message || String(e);
    app.showToast(hq.error, 'warn', 5000);
  };
  const today = () => app.context().today;
  const save = async (data) => {
    if (!hq.active || !authorized()) throw Error('Publisher required');
    await hq.db.save(data);
    // One part of a plan was answered: its card in the chat says so.
    if (data.from === 'plan' && hq.page === 'assistant') hq.intel.renderIntel({ keep: true });
  };
  // Changes to the agent's own records (goals, drafts, stock cases) can be taken
  // back from the notice, as long as nothing has touched the record since.
  const bare = (r) => ({ ...r, updated: undefined, dirty: undefined, conflict: undefined });
  const offerUndo = (before, id, said) => {
    hq.stepBack = { id, before: before && bare(before), after: JSON.stringify(bare(get(id))) };
    hq.notice = said;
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
  function hide() {
    hq.drafting = false;
    hq.justLogged = '';
    hq.moneyCard = null;
    hq.quickLog?.cancelInline?.();
    for (const n of nodes) n.hidden = true;
    home.unwrap();
    home.reset();
    drawer.close();
    drawer.replaceChildren();
    hq.clearTriggerBadge();
    hq.error = '';
    hq.notice = '';
    hq.inlineEdit = null;
    liveSteps = [];
    hq.activityFilter = 'all';
    hq.monthEndPanelHtml = '';
    hq.stockCaseNotice = '';
    hq.reviewCursor = 0;
    stockCaseMap.clear();
    if (!authorized()) {
      hq.intel?.stopIntelTurn();
      root.replaceChildren();
      for (const block of briefs) block.replaceChildren();
      hq.edit = null;
      hq.expenseDraft = null;
      hq.report = null;
      hq.schedule = undefined;
      hq.lastSuccessAt = null;
      hq.providerOutOfCredits = false;
      hq.page = 'assistant';
    }
    el('tab-intel').classList.remove('ag-secondary', 'ag-home');
    if (window.shopAgent === api) delete window.shopAgent;
  }
  function show() {
    if (!authorized()) return hide();
    root.hidden = false;
    drawer.hidden = false;
    trigger.hidden = !hq.active;
    for (const b of briefs) b.hidden = !hq.active;
    if (!hq.active) {
      el('tab-intel').classList.remove('ag-secondary', 'ag-home');
      root.innerHTML = card(
        'Shop agent preview',
        '<p>Plan fair stock, follow recurring goals and review proposed changes. You approve every shop edit. Private work syncs with your publisher account.</p>',
        btn('enable', 'Enable preview'),
      );
      return;
    }
    if (!hq.db || !hq.intel) return;
    window.shopAgent = api;
    if (!root.children.length || root.querySelector('[data-agent="enable"]')) hq.draw();
    else placePage();
    hq.paintDraft();
    hq.briefing();
  }
  // Puts up the assistant's own page, or makes room for one of the pages opened from it.
  function placePage() {
    const front = hq.page === 'assistant';
    el('tab-intel').classList.toggle('ag-secondary', !front);
    el('tab-intel').classList.toggle('ag-home', front);
    el('tab-intel').classList.toggle('ag-bulk', hq.page === 'bulk');
    home.wrap();
    home.desk.hidden = !front;
  }
  function navigate(next) {
    if (next !== 'assistant') {
      hq.justLogged = '';
      hq.moneyCard = null;
    }
    drawer.close();
    hq.page = next;
    hq.reviewCursor = 0;
    app.switchTab('intel');
    hq.draw({ preserveDrafts: false });
    root.scrollIntoView({ block: 'nearest' });
  }
  // The AI the owner chose in Settings, when it is on.
  const ai = () => {
    const chosen = hq.intel?.intelContext().taxCenter?.settings;
    return vertexOn(chosen) ? { model: chosen.vertexModel, location: chosen.vertexLocation } : null;
  };
  /** Both switches as the two servers have them. One that can't be reached stays unknown. */
  hq.site = null;
  const loadSwitches = () => Promise.allSettled([hq.loadMeter(), websiteSwitches().then((s) => { hq.site = s; hq.websiteOn = s.on; })]);
  const practising = createPractising({
    uid, get, records, save, ready, ai, signal: abort.signal, aiName: 'DeepSeek', websiteOn: () => hq.websiteOn,
    context: () => app.context(), intelContext: () => hq.intel.intelContext(), entriesContext: () => hq.intel.entriesContext(),
    changed: () => { if (authorized() && hq.page === 'settings') hq.draw(); },
    ended() {
      if (!authorized()) return;
      void hq.loadMeter().catch(() => {}).finally(hq.draw);
      void hq.sync().then(() => home.tell()).catch(() => {});
    },
  });
  const needsHtml = () =>
    renderNeedsHtml({
      rows: hq.needRows(), ready: ready(), esc, btn, fixHtml: app.fixControl,
      quiet: Boolean(hq.moneyCard || hq.drafting || hq.justLogged),
    });
  const amountText = (currency, amount) => `${currency}\u00a0${Number(amount).toFixed(2)}`;
  function open() {
    if (!authorized() || !hq.active) return;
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
    esc, get, records, save, context: () => app.context(), intelContext: () => hq.intel.intelContext(), intel: () => hq.intel,
    entries: () => ({ ...hq.intel.entriesContext(), given: Boolean(hq.intel.intelGiven?.()) }),
    task: () => investigation, online: () => navigator.onLine, redraw: () => { if (authorized()) hq.intel.renderIntel({ keep: true }); },
  });
  let timer;
  hq.websiteOn = false;
  hq.meter = null;
  async function init() {
    if (!hq.intel) {
      hq.db = journal(uid, authorized);
      await hq.db.load();
      hq.intel = await app.intel();
      hq.approvalMap = hq.intel.INTEL_PROPOSALS;
      timer = setInterval(hq.refresh, 900000);
    }
    if (!authorized()) return hide();
    show();
    hq.draw();
    // Cards kept from last time are drawn by this desk, which wasn't here when the chat was first shown.
    hq.intel.renderIntel?.({ keep: true });
    void home.load();
    void hq.refresh();
    if (navigator.onLine) void websiteLinkOn().then((on) => {
      hq.websiteOn = on;
      if (hq.page === 'assistant') hq.draw();
    });
  }
  // What the files beside this one need from here, and what they bring.
  Object.assign(hq, {
    app, uid, authorized, ready, root, draft, drawer, trigger, briefs, home, invoicing, stockCaseMap,
    hydrateStockCases, isNumericField, intelInlineState, homeLedger, trackStep, patchView, records, get,
    goals, openBatches, warn, today, save, bare, offerUndo, settings, usage, hide, show, placePage,
    navigate, loadSwitches, practising, amountText, open, plans, init,
  });
  for (const [name, run] of Object.entries({
    action, paintDraft, startDraft, openMoneyCard, recordMoney, paymentTyped, recordLog, goalView,
    review, activity, preferences, needRows, draw, updateTriggerBadge, clearTriggerBadge, briefing,
    openWebsiteRequest, openWork, hashFile, expenseDeps, sheet, findings, check, refresh,
    settleSheetExports, sync, ask, restage, pressSwitch, loadMeter,
  })) hq[name] = (...given) => run(hq, ...given);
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
      if (!authorized() || !hq.active) return;
      // A bulk edit's preview is answered in Approvals, like any other change.
      const previewed = hq.page === 'bulk' && [...map.values()].some((b) => b.status === 'open' && !b.agentId);
      hq.approvalMap = map;
      archiveBatches(map).then(() => hq.sync()).then(() => home.tell()).catch(() => {});
      if (previewed) return navigate('approvals');
      if (hq.page === 'approvals' || hq.page === 'assistant') hq.draw();
      else hq.briefing();
    },
    /** What one question may use. Changes are prepared only by the model that passed the practice. */
    turn(tools, status, model) {
      let rounds = 0;
      const question = questionTools({
        tools,
        website: hq.websiteOn,
        mayPrepare: Boolean(model) && practising.passed(model),
        shop: app.context,
        entries: () => ({ ...hq.intel.entriesContext(), given: Boolean(hq.intel.intelGiven?.()) }),
        stage: stageWork,
        layOut: plans.layOut,
        async before(name, args) {
          if (!ready()) throw Error('Wait for current records.');
          if (usesBank(name, args)) await hq.intel.readyBank();
          const area = usesSteps(name, args);
          if (area) await hq.intel.readySteps(area);
          if (!investigation) return;
          investigation.steps.push(name);
          await save(investigation);
        },
      });
      const looked = { id: investigation?.id, history: hq.intel.intelBefore?.() || [], given: hq.intel.intelGiven?.() || null, results: [] };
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
      if (hq.page === 'assistant') hq.draw();
      return task;
    },
    /** `about`: { ai, costMicros, batches }, for the record. */
    async finish(task, status, summary, about = {}) {
      investigation = null;
      home.busy(false);
      if (hq.page === 'assistant') hq.draw();
      await save({ ...task, status, summary, ...about });
      void hq.sync().then(() => home.tell()).catch(() => {});
    },
    // Intelligence handles its own errors, so it reports a failed turn here.
    providerFailed(e) {
      if (!isCreditExhaustedError(e)) return;
      hq.providerOutOfCredits = true;
      hq.notice = e.__viaVertex && e.status === 402
        ? e.message
        : 'Your AI provider is out of credits. Showing local checks instead.';
      hq.report = { area: 'overview' };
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
      const holds = () => (b.kind === 'press' ? hq.intel.pressStands(b) : b.kind === 'entries' ? !hq.intel.readCard(b).blocked : validatePreview(live,hq.intel.intelContext(),runIntelTool));
      operations.set(b, receipt);
      try {
        if(!holds())throw Error('Preview changed. Review fresh values before approving.');
        await archiveBatches(hq.approvalMap);
        const batch = get('batch-' + b.agentId);
        if (
          !batch ||
          batch.conflict ||
          batch.status !== 'open' ||
          JSON.stringify(batch.items) !== JSON.stringify(live)
        )
          throw Error('Review this changed batch again.');
        await hq.db.sync(false);
        // The claim stops two devices approving one batch at once, which needs the
        // server. Offline, the edit saves like any other offline edit and the
        // receipt syncs later; holding it back would stop work at a fair.
        if (navigator.onLine) await hq.db.claim(receipt, batch.id);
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
        void hq.sync();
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
      const own = hq.active && authorized() && Object.hasOwn(home.acts, button.dataset.agent) && home.acts[button.dataset.agent];
      if (own) {
        hq.error = '';
        hq.notice = '';
        hq.stepBack = null;
      }
      Promise.resolve(own ? own(button.dataset.key) : hq.action(button.dataset.agent, button.dataset.key))
        .catch(warn)
        .finally(() => {
          button.disabled = false;
        });
    });
  listen(draft, 'input', (e) => {
    if (e.target.id === 'ag-pay-amount') void hq.paymentTyped(false).catch(warn);
  });
  listen(draft, 'change', (e) => {
    if (e.target.id === 'ag-pay-cur' || e.target.id === 'ag-pay-date') void hq.paymentTyped(true).catch(warn);
  });
  listen(root, 'input', (e) => {
    if (!authorized() || !hq.inlineEdit || e.target.id !== 'ag-inline-value') return;
    hq.inlineEdit.value = e.target.value;
    if (hq.inlineEdit.mode === 'intel' && Array.isArray(hq.inlineEdit.values)) {
      hq.inlineEdit.values[hq.inlineEdit.itemIndex] = e.target.value;
    }
  });
  listen(root, 'change', (e) => changeField(hq, e));
  listen(home.desk, 'submit', (e) => {
    e.preventDefault();
    if (!authorized()) return;
    if (e.target.id === 'ag-ask-form') hq.action('ask', 'home').catch(warn);
    if (e.target.id === 'ag-rule-form') void home.addRule(new FormData(e.target).get('rule'));
    if (e.target.id === 'ag-wrong-form') void home.markWrong(new FormData(e.target).get('wanted'));
  });
  listen(root, 'submit', (e) => submitForm(hq, e));
  listen(drawer, 'submit', (e) => {
    e.preventDefault();
    hq.action('ask', '').catch(warn);
  });
  listen(drawer, 'change', (e) => takeFile(hq, e));
  listen(trigger, 'click', open);
  listen(document, 'keydown', (e) => {
    if (hq.active && authorized() && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j') {
      e.preventDefault();
      open();
    }
  });
  listen(window, 'inventory-role-change', () => {
    if (!authorized()) hide();
    else show();
  });
  listen(window, 'online', hq.refresh);
  listen(document, 'visibilitychange', hq.refresh);
  if (hq.active) await init();
  else show();
}
