import { areas, inspect, executeTool, shopTool } from './planner.js';
import { buildAttentionSignals } from '../lib/attention-signals.js';
import { journal } from './journal.js';
import { escapeHtml } from '../lib/html.js';
import { runIntelTool } from '../lib/publisher-intel-tools.js';
import { buildReminderEmail, reminderBlockReason } from '../lib/payment-reminders.js';
import { invoiceAmountOwed } from '../lib/invoice-payments.js';
import { confirmDialog } from '../lib/modal.js';
import { workflows, workTool, prepareWork, evidenceForModel, validatePreview } from './work.js';
import {
  BOOK_EXPENSE_OP_TYPE,
  buildBookExpenseOperation,
  executeBookExpenseOp,
  recoveryActionsForOp,
  retryBookExpenseExport,
  verifyBookExpenseOp,
} from './expense-op.js';
import {
  applyFieldCorrection,
  createProposalGraph,
  irreversibilityInfo,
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
import { buildStockProjection, isPackingListValid } from './stock-plan.js';
import './desk.css';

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
  backups: 'Backups',
};
const card = (title, content, buttons = '') =>
  `<article class="ag-card"><h3>${esc(title)}</h3>${content}<div class="ag-line">${buttons}</div></article>`;
const field = (key, label, value = '', type = 'number') =>
  `<label>${label}<input name="${key}" type="${type}" value="${esc(value)}" ${type === 'number' ? 'min="0" step="' + (['unit', 'season'].includes(key) ? '0.01' : '1') + '" max="100000"' : ''}></label>`;
const line = (name, value) => `<div class="ag-stat"><span>${esc(name)}</span><strong>${esc(value)}</strong></div>`;
let current;
export async function mount(app) {
  const uid = window._fbAuth?.currentUser?.uid;
  if (!uid || !app.allowed()) {
    current?.hide();
    return;
  }
  if (current?.uid === uid) return current.show();
  current?.dispose();
  const authorized = () => !abort.signal.aborted && window._fbAuth?.currentUser?.uid === uid && app.allowed();
  const ready = () => active && authorized() && app.ready();
  const abort = new AbortController();
  const listen = (obj, event, handler) => obj.addEventListener(event, handler, { signal: abort.signal });
  const root = document.createElement('section');
  root.className = 'ag-root';
  el('intel-bulk').before(root);
  const drawer = document.createElement('dialog');
  drawer.className = 'ag-drawer ag-root';
  drawer.setAttribute('aria-label', 'Shop agent');
  document.body.append(drawer);
  const trigger = document.createElement('button');
  trigger.className = 'btn ghost sys-target ag-trigger';
  trigger.setAttribute('aria-label', 'Open shop agent');
  trigger.title = 'Shop agent (Ctrl or ⌘ + J)';
  el('app-search-header-btn').before(trigger);
  const briefs = ['.today-next-head', '.overview-rail'].map((sel, i) => {
    const b = document.createElement('section');
    b.className = 'ag-root ag-brief';
    const target = document.querySelector(sel);
    if (i) target?.prepend(b);
    else target?.before(b);
    return b;
  });
  const nodes = [root, drawer, trigger, ...briefs];
  let active = localStorage.getItem('lm-agent-enabled') === '1' && localStorage.getItem('lm-agent-owner') === uid;
  let db,
    intel,
    page = 'assistant',
    report,
    edit,
    expenseDraft,
    notice = '',
    syncing = false,
    running = false,
    lastSuccessAt = null,
    providerOutOfCredits = false,
    schedule,
    error = '',
    approvalMap;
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
  };
  const settings = () => get('settings') || { id: 'settings', kind: 'settings', limit: 80 };
  const usage = () => Number(localStorage.getItem('lm-agent-count:' + uid + ':' + today()) || 0);
  const budget = async (...args) => {
    if (!ready() || usage() >= Number(settings().limit))
      throw Error('Daily AI limit reached. Local reviews are still available.');
    localStorage.setItem('lm-agent-count:' + uid + ':' + today(), String(usage() + 1));
    return fetch(...args);
  };
  function briefing() {
    if (!active || !ready()) return;
    const n = buildAttentionSignals(app.context().input).total;
    for (const b of briefs)
      b.innerHTML = `<div><strong>Shop briefing</strong><p>${n} checks to review · ${openBatches().length + records().filter((x) => x.kind === 'work' && x.status === 'open').length} proposals</p></div>${btn('page', 'Review', 'approvals')}`;
  }
  function hide() {
    for (const n of nodes) n.hidden = true;
    drawer.close();
    drawer.replaceChildren();
    if (!authorized()) {
      intel?.stopIntelTurn();
      root.replaceChildren();
      for (const block of briefs) block.replaceChildren();
      edit=null;
      expenseDraft=null;
      report=null;
      page='assistant';
    }
    el('tab-intel').classList.remove('ag-secondary');
    if (window.shopAgent === api) delete window.shopAgent;
  }
  function show() {
    if (!authorized()) return hide();
    root.hidden = false;
    drawer.hidden = false;
    trigger.hidden = !active;
    for (const b of briefs) b.hidden = !active;
    if (!active) {
      root.innerHTML = card(
        'Shop agent preview',
        '<p>Plan fair stock, follow recurring goals and review proposed changes. You approve every shop edit. Private work syncs with your publisher account.</p>',
        btn('enable', 'Enable preview'),
      );
      return;
    }
    if (!db || !intel) return;
    window.shopAgent = api;
    el('tab-intel').classList.toggle('ag-secondary', page !== 'assistant');
    if (!root.children.length || root.querySelector('[data-agent="enable"]')) draw();
    briefing();
  }
  function navigate(next) {
    drawer.close();
    page = next;
    app.switchTab('intel');
    draw();
    root.scrollIntoView({ block: 'nearest' });
  }
  function form() {
    const g = edit || {};
    const books = Object.fromEntries(Object.entries(app.context().books).map(([id, b]) => [id, b.title]));
    return `<form class="ag-card" id="ag-goal"><h3>${g.id ? 'Edit goal' : 'New standing goal'}</h3>
      <label>Goal<input name="name" required maxlength="160" placeholder="Protect stock for the Toronto fair" value="${esc(g.name)}"></label>
      <div class="ag-fields"><label>Check<select name="area">${options(areas, g.area)}</select></label>
      <label>Title<select name="bookId">${options({ '': 'All titles', ...books }, g.bookId)}</select></label>
      <label>Repeat<select name="cadence">${options({ daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' }, g.cadence)}</select></label>
      <label>Priority<select name="priority">${options({ normal: 'Normal', high: 'High', urgent: 'Urgent' }, g.priority)}</select></label>
      ${field('deadline', 'Deadline', g.deadline, 'date')}${field('followUpDate', 'Follow-up date', g.followUpDate, 'date')}${field('store', 'Store name', g.store, 'text')}</div>
      ${field('success', 'What would count as done?', g.success, 'text')}
      <details ${g.area === 'inventory' ? 'open' : ''}><summary>Fair and reprint planning</summary>
      <p>Choose one title. Enter only commitments that have not already reduced stock. Incoming copies must have a confirmed arrival date.</p>
      <div class="ag-fields">${Object.entries({
        target: 'Fair target',
        reserved: 'Unrecorded commitments',
        buffer: 'Keep in reserve',
        incoming: 'Incoming copies',
        lead: 'Printing days',
        minimum: 'Minimum run',
        unit: 'Cost per copy',
        season: 'Seasonal multiplier',
      })
        .map(([k, l]) => field(k, l, g[k] ?? (k === 'season' ? 1 : '')))
        .join('')}${field('arrival', 'Delivery date', g.arrival, 'date')}</div></details>
      <div class="ag-line"><button type="submit" class="btn gold sys-target">Save and check</button>${btn('cancel-edit', 'Cancel')}</div></form>`;
  }
  function goalView() {
    return (
      (edit ? form() : btn('new', 'Add a goal', '', true)) +
      goals()
        .sort((a, b) => ({ urgent: 2, high: 1, normal: 0 }[b.priority] || 0) - ({ urgent: 2, high: 1, normal: 0 }[a.priority] || 0))
        .map((g) =>
          card(
            g.name,
            `<p>${esc(areas[g.area])} · ${esc(g.cadence)} · ${esc(g.status)} · ${esc(g.priority)} priority${g.store ? ' · ' + esc(g.store) : ''}</p>
      <p>${esc(g.success)} ${g.deadline ? 'Due ' + esc(g.deadline) : ''}${g.followUpDate ? ' · Follow up ' + esc(g.followUpDate) : ''}</p><p>${esc(g.summary || 'Waiting for the first check')}</p>`,
            btn('check', 'Check now', g.id) +
              btn('edit', 'Edit', g.id) +
              btn('pause', g.status === 'paused' ? 'Resume' : 'Pause', g.id) +
              btn('cancel', 'Cancel goal', g.id),
          ),
        )
        .join('')
    );
  }
  function evidence(r) {
    const f = r.stock;
    if (r.unavailable) return card(r.title, '<p>Waiting for this book to load.</p>');
    let content = '';
    if (f)
      content +=
        line('Publisher / author', f.publisherOnHand + ' / ' + f.authorHeld) +
        line('Sales · 30 / 60 / 90 days', f.volume.join(' / ')) +
        line('Fair copies sold separately', f.fairCopies) +
        line('Pack now / target', f.packed + ' / ' + f.target) +
        line('Projected shortage', f.shortage) +
        (f.uncertain
          ? '<p>Too little history to project regular sales. Shortage covers known commitments only.</p>'
          : line('Depletion without delivery', f.depletionWithoutDelivery || 'No date projected')) +
        (f.conflict ? '<p>Stock records need review before packing.</p>' : '') +
        (f.reorder
          ? line('Suggested print run', f.reorder) +
            line(
              'Estimated cost',
              f.estimate == null ? 'Enter a unit cost' : f.estimate + ' ' + (f.currency || ''),
            ) +
            line('Order by', f.orderBy || 'Enter lead time and deadline')
          : '');
    if (r.author)
      content +=
        line('Author net · ' + (r.currency || ''), r.author.netPayable ?? 'No terms set') +
        line('Open Call waiting', r.author.waiting);
    for (const b of r.balances || []) content += line('Stores owe · ' + b.code, b.outstanding);
    for (const st of r.stores || []) {
      content += line(st.name + ' · on shelf', st.shelf);
      if (st.discrepancy) content += line('Store count differs from ledger', st.ledgerShelf);
      if (st.quiet) content += line('Days since last activity', st.daysSinceActivity);
      if (!st.discrepancy && st.unbilled?.length)
        content += btn(
          'bill',
          'Review ' + st.unbilled.length + ' unbilled sales · ' + st.name,
          JSON.stringify([r.id, st.id]),
        );
    }
    for (const i of r.invoices || [])
      content += `<div class="ag-line">${btn('invoice', 'Invoice ' + i.num, i.id)} ${esc(i.owed)} ${esc(i.currency)} · ${esc(i.status)} ${esc(i.due)}${!i.blocked ? btn('remind', 'Draft reminder', JSON.stringify([r.id, i.id])) : ''}</div>`;
    return content
      ? card(
          r.title,
          content,
          btn('book', 'Open title', r.id) +
            (f?.packed && !f.conflict ? btn('pack', 'Review packing list', r.id) : ''),
        )
      : '';
  }
  function workCard(x) {
    return card(
      workflows[x.step.area],
      `<p>${esc(x.step.reason)}</p>
      <p>${esc(app.context().books[x.step.bookId]?.title)} ${esc(x.step.storeName || x.step.number)}</p>
      ${x.step.draft ? '<p>' + esc(x.step.draft) + '</p>' : ''}
      <p>Review in the original screen before saving or sending.</p>`,
      btn('work', 'Review', x.id) +
        (x.step.draft ? btn('rewrite', 'Edit draft', x.id) : '') +
        btn('postpone', 'Postpone', x.id) +
        btn('reject', 'Reject', x.id) +
        btn('done', 'Mark reviewed', x.id),
    );
  }
  async function openWork(x) {
    if (!ready() || x.conflict || x.status !== 'open') throw Error('Refresh the review first.');
    const [step] = prepareWork([x.step], app.context());
    const { bookId, area } = step;
    if (area === 'invoice') return action('bill', JSON.stringify([bookId, step.storeId]));
    if (area === 'reminder') return action('remind', JSON.stringify([bookId, step.invoiceId]));
    if (area === 'bank' || area === 'receipts') return action(area, '');
    if (area === 'catalog') return action('bulk', '');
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
  function expenseForm() {
    const d = expenseDraft || {};
    const books = Object.fromEntries(Object.entries(app.context().books).map(([id, b]) => [id, b.title]));
    const cats = app.expenseCategories?.() || [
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
        <label>Title<select name="bookId" required>${options(books, d.bookId)}</select></label>
        <label>Date<input name="date" type="date" required value="${esc(d.date || today())}"></label>
        <label>Amount<input name="amount" type="number" inputmode="decimal" step="0.01" min="0.01" required value="${esc(d.amount ?? '')}"></label>
        <label>Category<select name="cat">${options(catOpts, d.cat || cats[0])}</select></label>
      </div>
      <label>Description<input name="desc" required maxlength="300" value="${esc(d.desc || '')}" placeholder="Paper stock for second printing"></label>
      <div class="ag-fields">
        <label>Reference (optional)<input name="ref" maxlength="160" value="${esc(d.ref || '')}"></label>
        <label>Bank account (optional)<input name="bankAccount" maxlength="120" value="${esc(d.bankAccount || '')}" placeholder="TD Chequing"></label>
        <label>Bank line ID (optional)<input name="bankLine" maxlength="120" value="${esc(d.bankLine || '')}"></label>
        <label>Email message ID (optional)<input name="emailMsgId" maxlength="120" value="${esc(d.emailMsgId || '')}"></label>
      </div>
      <label>Receipt photo or PDF (optional)<input name="receiptFile" type="file" accept="image/*,application/pdf"></label>
      <div class="ag-line"><button type="submit" class="btn gold sys-target">Review and approve</button>${btn('cancel-expense', 'Cancel')}</div></form>`;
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
        window.agentCloud?.commitBookExpense &&
        navigator.onLine &&
        app.isFirestoreBook?.(expenseDraft?.bookId || '')
      ),
      hasSheets: !!app.hasSheets?.(),
      commitAtomic: (args) => window.agentCloud.commitBookExpense(args),
      verifyExpense: ({ uid: u, bookId, operationId }) => window.agentCloud.verifyBookExpense(u, bookId, operationId),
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
  function proposalBundleCard(g) {
    const stockLines = Object.entries(g.stockDeltasByBook || {})
      .map(([bid, d]) => line(`${app.context().books[bid]?.title || bid} stock`, (d > 0 ? '+' : '') + d))
      .join('');
    const moneyLines = Object.entries(g.moneyDeltasByCurrency || {})
      .map(([cur, amt]) => line(`Money · ${cur}`, `${amt > 0 ? '+' : ''}${Number(amt).toFixed(2)} ${cur}`))
      .join('');
    const rows = g.items
      .map((it) => {
        const blocked = g.blockedReasons?.[it.id];
        const irr = it.irreversibility || irreversibilityInfo(it.sensitiveKind || it.kind);
        const isInv = it.kind === 'invoice';
        const summary = isInv
          ? `${it.after?.num || ''} · Owner: ${app.context().books[it.ownerBookId]?.title || it.ownerBookId} · ${Number(it.after?.total || 0).toFixed(2)} ${it.currency}${it.emptyDueToDeps ? ' (skipped — no sales selected)' : ''}`
          : JSON.stringify(it.after || {});
        const controls =
          it.status === 'blocked'
            ? ''
            : btn('pg-toggle', it.status === 'selected' ? 'Deselect' : 'Select', JSON.stringify([g.id, it.id, it.status === 'selected' ? 'deselected' : 'selected'])) +
              btn('pg-toggle', 'Postpone', JSON.stringify([g.id, it.id, 'postponed'])) +
              (it.kind !== 'invoice' ? btn('pg-edit', 'Correct field', JSON.stringify([g.id, it.id])) : '');
        return `<div class="ag-card">
          <strong>${esc(it.kind)}${it.sensitiveKind ? ' · Separate confirmation required' : ''}</strong>
          <p>Status: ${esc(it.effectiveStatus || it.status)}${it.sources?.length ? ' · Sources: ' + esc(it.sources.join(', ')) : ''}</p>
          ${it.before != null ? `<p>Before: ${esc(typeof it.before === 'object' ? JSON.stringify(it.before) : it.before)}</p>` : ''}
          <p>After: ${esc(summary)}</p>
          <p>${esc(irr.cannotUndo)}</p>
          ${blocked ? `<p><strong>Blocked:</strong> ${esc(blocked)}</p>` : ''}
          <div class="ag-line">${controls}</div>
        </div>`;
      })
      .join('');
    return card(
      g.summary || 'Linked proposal plan',
      stockLines + moneyLines + rows,
      btn('pg-drop', 'Dismiss plan', g.id),
    );
  }
  function review() {
    if (!ready()) return '<p>Waiting for current records.</p>';
    report = inspect(app.context(), report?.area || 'overview', edit?.bookId || '', edit || {});
    const bundles = records()
      .filter((x) => x.kind === 'proposal-graph' && x.status !== 'dismissed')
      .map(proposalBundleCard)
      .join('');
    const coverage = buildCoverageReport({
      lastSuccessAt,
      online: navigator.onLine,
      sheetsConnected: !!app.hasSheets?.(),
      cappedCount: schedule?.full ? 50 : 0,
      providerOutOfCredits,
    });
    const coverageCard = `<details class="ag-card"><summary>Check coverage · ${coverage.lastSuccessAt ? 'Last ok ' + esc(new Date(coverage.lastSuccessAt).toLocaleString()) : 'No completed check yet'}${coverage.gaps.length ? ' · ' + coverage.gaps.length + ' gap' + (coverage.gaps.length === 1 ? '' : 's') : ''}</summary>${coverage.gaps.length ? `<ul>${coverage.gaps.map((g) => `<li>${esc(g)}</li>`).join('')}</ul>` : '<p>All connected checks are up to date.</p>'}</details>`;
    return `<div class="ag-line">${btn('all', 'Review whole shop')}${btn('new-expense', 'Log book expense')}${btn('new-plan', 'Plan linked changes')}${btn('bulk', 'Preview bulk edits')}${btn('receipts', 'Review receipts')}</div>
      ${coverageCard}${expenseDraft ? expenseForm() : ''}${bundles}
      ${records()
        .filter((x) => x.kind === 'work' && x.status === 'open')
        .map(workCard)
        .join('')}
      ${openBatches()
        .map((b) =>
          card(
            b.summary || 'Proposed edits',
            intel.intelBatchHtml(b),
            btn('later', 'Postpone', b.id) + btn('revise', 'Edit proposal', b.id),
          ),
        )
        .join('')}
      ${records()
        .filter((r) => r.kind === 'finding' && r.status === 'open')
        .map((x) =>
          card(
            'Scheduled email check',
            `<p>${x.receiptScan ? 'Receipts found' : 'Possible receipt threads'} · ${esc(x.receipts)}. Possible delivery threads · ${esc(x.deliveries)}. Open Call updates · ${esc(x.openCall || 0)}. ${x.capped ? 'Only the first 50 matches are shown.' : ''} ${x.through ? 'Through ' + esc(new Date(x.through).toLocaleString()) : ''}</p>`,
            btn('receipts', 'Receipts') +
              btn('route', 'Shipping', 'shipping') +
              (x.openCall ? btn('route', 'Open Call', 'opencall') : '') +
              btn('ack', 'Reviewed', x.id),
          ),
        )
        .join('')}
      <h3>${esc(edit?.name || areas[report.area])}</h3>
      ${report.signals.map((s) => card(s.label, `<p>${esc(s.detail)}</p>`, btn('signal', 'Review source', s.id))).join('') || '<p>No open alerts for this check.</p>'}
      <details open><summary>Supporting records</summary>
      ${report.market ? line('In-person copies sold today', report.market.copies) : ''}
      ${report.postage ? line('Shipping net · CAD · ' + report.postage.month, report.postage.netCAD) + line('Matched / unmatched orders', report.postage.orders + ' / ' + report.postage.unmatched) : ''}
      ${report.missingReceipts.length ? line('Business expenses missing receipts', report.missingReceipts.length) : ''}
      <div class="ag-line">${Object.entries(routes)
        .map(([id, label]) => btn('route', label, id))
        .join('')}</div>
      ${Object.entries(report.checks || {})
        .map(([k, v]) =>
          line(
            k.replace(/[A-Z]/g, (m) => ' ' + m.toLowerCase()),
            v,
          ),
        )
        .join('')}
      ${line('Repeat buyers in linked sales', report.repeatBuyers)}
      ${report.rows.map(evidence).join('')}</details>`;
  }
  function activity() {
    return (
      records()
        .filter((x) => x.kind !== 'settings')
        .map((x) => {
          const isExpOp = x.opType === BOOK_EXPENSE_OP_TYPE;
          const rec = isExpOp ? recoveryActionsForOp(x) : null;
          const phases = isExpOp
            ? line('Expense', x.expenseStatus) +
              line('Receipt', x.receiptStatus) +
              line('Sheet export', x.sheetExportStatus) +
              (x.sheetExportError ? `<p>${esc(x.sheetExportError)}</p>` : '') +
              (rec.checkItems.length
                ? `<div><strong>What to check before retrying</strong><ul>${rec.checkItems.map((c) => `<li>${esc(c)}</li>`).join('')}</ul></div>`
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
            (x.kind === 'proposal' && x.status === 'open' && x.items.length && !get('execution-' + x.agentId)
              ? btn('restore', 'Review again', x.id)
              : '') +
            (!isExpOp && x.kind === 'receipt' && x.items?.length ? btn('undo', 'Preview undo', x.id) : '');
          const origin = x.kind === 'finding'
            ? 'Existing scheduled email check'
            : (x.opType === BOOK_EXPENSE_OP_TYPE || x.kind === 'receipt' ? 'Agent-approved change' : 'Review record');
          return card(
            x.name || 'Shop check',
            `<p><strong>${esc(origin)}</strong> · ${esc(x.status)} · ${esc(new Date(x.updated).toLocaleString())} ${x.dirty ? '· On this device' : ''}</p><p>${esc(x.summary)}</p>${phases}
       ${x.conflict ? '<p>Newer copy received. Your unsynced version is preserved below.</p><pre>' + esc(x.conflict) + '</pre>' : ''}`,
            buttons,
          );
        })
        .join('') || '<p>Completed checks and decisions will appear here.</p>'
    );
  }
  function preferences() {
    return (
      card(
        'AI usage',
        line('Requests today on this device', usage()) +
          field('limit', 'Daily request limit', settings().limit) +
          '<p>Local reviews use no AI. Provider choices and consent stay in Assistant.</p>',
        btn('limit', 'Save limit'),
      ) +
      card(
        'Scheduled email checks',
        `<p>Use the connected Google Sheet to count likely receipts and deliveries. Existing scans keep their settings. No customer messages are sent.</p>
        <p>${schedule ? esc(schedule.cadence + ' · Last check ' + (schedule.last || 'never')) : 'Requires the v68 Sheet script. Older scripts still support local checks.'}</p>
        ${schedule?.lastError ? `<p><strong>Last check issue:</strong> ${esc(schedule.lastError)}</p>` : ''}`,
        btn('schedule', 'Check status', 'status') +
          btn('schedule', 'Hourly', 'hourly') +
          btn('schedule', 'Daily around 8', 'daily') +
          btn('schedule', 'Turn off', 'off') +
          btn('digest', 'Send owner digest'),
      ) +
      card(
        'Private workspace',
        '<p>Disabling this preview hides the workspace on this device. Scheduled checks are controlled separately.</p>',
        btn('disable', 'Disable preview'),
      )
    );
  }
  function draw() {
    if (!authorized()) return hide();
    if (!active || !intel) return;
    el('tab-intel').classList.toggle('ag-secondary', page !== 'assistant');
    const body =
      page === 'assistant'
        ? `<div class="ag-line ag-shortcuts">${btn('drawer', 'Open agent')}${btn('all', 'Run shop review')}${btn('new', 'Plan a fair', 'inventory')}</div>`
        : page === 'goals'
          ? goalView()
          : page === 'approvals'
            ? review()
            : page === 'activity'
              ? activity()
              : preferences();
    root.innerHTML = `<nav aria-label="Agent workspace" class="ag-line">${Object.entries(views)
      .map(([k, v]) => btn('page', v, k, k === page))
      .join(
        '',
      )}</nav><label class="ag-mobile">Agent workspace<select id="ag-view">${options(views, page)}</select></label>
      <p role="status">${esc(error || notice)}</p>${body}`;
    briefing();
  }
  function open() {
    if (!authorized() || !active) return;
    const { activeBook, books } = app.context();
    const tab = document.querySelector('.tab-panel.active')?.id?.replace('tab-', '') || 'today';
    const subject = books[activeBook]?.title || 'All books';
    drawer.innerHTML = `<div class="ag-line"><h2>Shop agent</h2>${btn('close', 'Close')}</div>
      <p>${esc(subject)} · ${esc(routes[tab] || tab)}</p>
      <label>What would you like checked?<textarea id="ag-request" rows="4" placeholder="Review sales, expenses and outstanding invoices this month"></textarea></label>
      <div class="ag-line">${btn('ask', 'Ask assistant', '', true)}${btn('voice', 'Speak')}${btn('log', 'Preview Quick Log')}</div>
      <label>Attach receipt image, PDF, or CSV draft<input id="ag-file" type="file" accept="image/*,application/pdf,.csv,text/csv"></label>
      <p>Ask uses your configured AI. Files become local review drafts and are never saved automatically.</p>
      <h3>Local checks</h3><div class="ag-line">${Object.entries(areas)
        .map(([k, v]) => btn('inspect', v, k))
        .join('')}</div>
      <h3>Prepare work</h3><div class="ag-line">${btn('new-expense', 'Log book expense')}${btn('new', 'Plan a fair', 'inventory')}${btn('receipts', 'Receipt photo or PDF')}${btn('bank', 'Bank CSV')}${btn('page', 'Approvals', 'approvals')}${btn('page', 'Goals', 'goals')}</div>
      <p>Purchases, refunds, sending and other sensitive actions require review in their original screen.</p>`;
    if (!drawer.open) drawer.showModal();
    el('ag-request').focus();
  }
  async function sheet(action, data) {
    const url = app.sheets();
    if (!url || !authorized() || !navigator.onLine) throw Error('Connect your Google Sheet and go online first.');
    const idToken = await window._fbAuth.currentUser.getIdToken();
    if (
      !authorized() ||
      app.sheets() !== url ||
      !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)
    )
      throw Error('Check the Sheet connection.');
    const res = await fetch(url, {
      method: 'POST',
      body: JSON.stringify({ action, idToken, payload: data }),
      signal: AbortSignal.timeout(20000),
    });
    const out = await res.json();
    if (!out.ok || !authorized()) throw Error(out.error || 'Paste the v68 Sheet script and redeploy it.');
    return out;
  }
  async function findings() {
    if (!settings().watch || !app.sheets()) return;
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
      }
      if (!edit && !root.contains(document.activeElement)) draw();
      else briefing();
    } catch (e) {
      error = e.message;
    } finally {
      running = false;
    }
  }
  async function sync(pull = false) {
    if (syncing && !pull) return;
    syncing = true;
    try {
      await db.sync(pull);
    } catch {
      error = 'Private work saved on this device. Cloud sync needs attention.';
    } finally {
      syncing = false;
    }
  }
  async function ask(text) {
    if (!text.trim()) throw Error('Enter a question first.');
    navigate('assistant');
    el('intel-input').value = text;
    try {
      await intel.sendIntelMessage();
      providerOutOfCredits = false;
    } catch (err) {
      if (isCreditExhaustedError(err)) {
        providerOutOfCredits = true;
        notice = 'Approved AI provider is out of credits. Showing local checks instead.';
        report = { area: 'overview' };
        navigate('approvals');
        return;
      }
      throw err;
    }
  }
  async function restage(items, undo = false, revise = false, agentId) {
    const ctx = intel.intelContext();
    const edits = items.map((i) => ({
      target: i.target,
      id: i.id,
      bookId: i.bookId,
      field: i.fieldName,
      value: undo ? i.before : i.after,
    }));
    if (revise)
      for (const [i, e] of edits.entries()) {
        const value = window.prompt(items[i].record + ' · ' + items[i].fieldLabel, String(e.value));
        if (value == null) return;
        e.value = value;
      }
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
    error = '';
    notice = '';
    if (a === 'enable') {
      localStorage.setItem('lm-agent-owner', uid);
      localStorage.setItem('lm-agent-enabled', '1');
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
        localStorage.removeItem('lm-agent-enabled');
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
        report = null;
        navigate(id);
        return;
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
        const field = window.prompt('Which field would you like to correct?', Object.keys(it.after || {})[0] || 'qty');
        if (!field) return;
        const expectedFieldVersion = Number(it.fieldVersions?.[field] || 0);
        const value = window.prompt(`New value for ${field}`, String(it.after?.[field] ?? ''));
        if (value == null) return;
        const updated = applyFieldCorrection(g, itemId, field, value, {
          expectedFieldVersion,
          ctx: { ...app.context(), bankData: app.bankData?.() || null },
        });
        await save({ ...updated, kind: 'proposal-graph', name: updated.summary, status: 'open' });
        break;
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
        if (!window.agentCloud?.verifyBookExpense || !navigator.onLine) {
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
        await save({ ...x, status: a === 'cancel' ? 'cancelled' : x.status === 'active' ? 'paused' : 'active' });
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
        report = { area: id || 'overview' };
        navigate('approvals');
        return;
      case 'book':
        app.switchBook(id);
        app.switchTab('dashboard');
        return;
      case 'route':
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
      case 'signal':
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
        navigate('assistant');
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
      case 'ask': {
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
        if (text) await quick.readSentence(text, { localOnly: true });
        return;
      }
      case 'voice': {
        const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!Speech) throw Error('Voice input is unavailable in this browser.');
        const speech = new Speech();
        const input = el('ag-request');
        speech.onresult = (e) => {
          if (authorized() && drawer.open) input.value = e.results[0][0].transcript;
        };
        drawer.addEventListener('close', () => speech.abort(), { once: true });
        speech.start();
        return;
      }
      case 'work':
        await openWork(x);
        return;
      case 'rewrite': {
        const draft = window.prompt('Edit the proposed text', x.step.draft);
        if (draft == null) return;
        const [step] = prepareWork([{ ...x.step, draft }], app.context());
        await save({ ...x, step });
        break;
      }
      case 'done':
      case 'postpone':
      case 'reject':
      case 'reopen':
        await save({
          ...x,
          status: { done: 'reviewed', postpone: 'postponed', reject: 'rejected', reopen: 'open' }[a],
        });
        break;
      case 'cancel-task':
        if (!x) return;
        intel.stopIntelTurn();
        await save({ ...x, status: 'cancelled', summary: 'Stopped by publisher. Remaining steps cancelled.' });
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
        await restage(x.items, false, false, x.agentId);
        return;
      case 'undo':
        await restage(x.items, true);
        return;
      case 'revise': {
        const b = approvalMap.get(id);
        if (
          await restage(
            b.items.filter((it) => !b.skipped.includes(it.ref)),
            false,
            true,
          )
        )
          intel.dismissIntelProposal(id);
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
        });
        intel.dismissIntelProposal(id);
        notice = 'Saved in Activity for later.';
        break;
      }
      case 'limit': {
        const limit = Number(root.querySelector('[name=limit]').value);
        if (!Number.isInteger(limit) || limit < 0 || limit > 1000)
          throw Error('Choose a limit between 0 and 1,000.');
        await save({ ...settings(), limit });
        break;
      }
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
  let timer;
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
    void refresh();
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
      approvalMap = map;
      archiveBatches(map).then(() => sync());
      if (page === 'approvals') draw();
      else briefing();
    },
    turn(tools, status) {
      let rounds = 0;
      return {
        tools: [...tools, shopTool, workTool],
        maxRounds: 10,
        fetchImpl: budget,
        beforeRound() {
          if (++rounds > 10) throw Error('Investigation paused after ten rounds.');
        },
        onToolStep: (name) => status('Checking ' + name.replace(/([A-Z])/g, ' $1').toLowerCase() + '…'),
        executeTool: async (name, args, ctx) => {
          if (!ready()) throw Error('Wait for current records.');
          if (![...tools, shopTool, workTool].some((t) => t.name === name)) return { error: 'Unknown tool' };
          if (investigation) {
            investigation.steps.push(name);
            await save(investigation);
          }
          if (name === 'prepareWork') {
            let steps;
            try {
              steps = prepareWork(args?.steps, app.context());
            } catch (e) {
              return { error: e.message };
            }
            let staged = 0;
            for (const step of steps) {
              const key = JSON.stringify(step);
              if (
                records().some(
                  (x) =>
                    x.kind === 'work' &&
                    ['open', 'postponed'].includes(x.status) &&
                    JSON.stringify(x.step) === key,
                )
              )
                continue;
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
          const result = executeTool(name, args, { ...ctx, agentContext: app.context });
          return name === 'proposeEdits' ? result : evidenceForModel(result);
        },
      };
    },
    async start(name) {
      const task = { kind: 'task', id: crypto.randomUUID(), name, status: 'Investigating' };
      task.steps = [];
      await save(task);
      investigation = task;
      return task;
    },
    async finish(task, status, summary) {
      investigation = null;
      await save({ ...task, status, summary });
      void sync();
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
        summary: live.map((it) => it.record + ' · ' + it.beforeText + ' → ' + it.afterText).join('\n'),
      };
      operations.set(b, receipt);
      try {
        if(!validatePreview(live,intel.intelContext(),runIntelTool))throw Error('Preview changed. Review fresh values before approving.');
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
        await db.claim(receipt,batch.id);
        if(!ready() || !validatePreview(live,intel.intelContext(),runIntelTool)){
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
    async result(b, status, items) {
      const op = operations.get(b);
      try {
        await save({ ...op, status, items });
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
      const button = e.target.closest('[data-agent]');
      if (!button || button.disabled) return;
      button.disabled = true;
      action(button.dataset.agent, button.dataset.key)
        .catch(warn)
        .finally(() => {
          button.disabled = false;
        });
    });
  listen(root, 'change', (e) => {
    if (e.target.id === 'ag-view') action('page', e.target.value).catch(warn);
  });
  listen(root, 'submit', async (e) => {
    e.preventDefault();
    if (!authorized()) return;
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
          window.agentCloud?.commitBookExpense &&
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
      report = await check(g);
      edit = g;
      navigate('approvals');
      void sync();
    } catch (err) {
      warn(err);
    }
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
