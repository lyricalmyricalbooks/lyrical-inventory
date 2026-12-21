// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import {
  extractActiveRecordContext,
  starterChipsForContext,
  renderDrawerHtml,
} from '../src/agent/drawer.js';
import { renderApprovalsView } from '../src/agent/views/approvals-view.js';
import {
  ACTIVITY_FILTERS,
  filterActivityRecords,
  renderActivityView,
} from '../src/agent/views/activity-view.js';
import { renderSettingsView } from '../src/agent/views/settings-view.js';

const esc = (v) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const btn = (action, label, id = '', primary = false) =>
  `<button type="button" class="btn sys-target ${primary ? 'gold' : 'ghost'}" data-agent="${action}" data-key="${esc(id)}">${esc(label)}</button>`;

function parse(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  return tpl.content;
}

describe('drawer context extraction and rendering', () => {
  const books = {
    b1: { title: 'Harbour Notes', currency: 'CAD' },
  };
  const routes = {
    shipping: 'Shipping',
    consignment: 'Stores',
    pos: 'Register',
    reconcile: 'Payments',
    taxcenter: 'Tax Centre',
    receipts: 'Receipts',
    opencall: 'Open Call',
    website: 'Website',
    bigcartel: 'Big Cartel',
  };

  it('falls back to active book and route when doc is missing', () => {
    expect(
      extractActiveRecordContext({ activeBook: 'b1', books, activeTab: 'shipping', routes, doc: null }),
    ).toEqual({
      subject: 'Harbour Notes',
      routeLabel: 'Shipping',
      recordKind: 'book',
      recordLabel: 'Harbour Notes',
    });

    expect(
      extractActiveRecordContext({ activeBook: '', books, activeTab: 'today', routes, doc: null }),
    ).toEqual({
      subject: 'All books',
      routeLabel: 'today',
      recordKind: null,
      recordLabel: '',
    });
  });

  it('reads open invoice dialog and ignores closed stale dialogs and the agent drawer', () => {
    document.body.innerHTML = `
      <dialog id="stale-closed" data-store-name="Old Closed Shop"><h2>Old Shop</h2></dialog>
      <dialog open id="inv-modal" data-invoice-num="INV-2026-042"><h2>Invoice INV-2026-042</h2></dialog>
      <dialog open class="ag-drawer" data-order-num="IGNORE-ME"><h2>Shop agent</h2></dialog>
    `;
    const ctx = extractActiveRecordContext({
      activeBook: 'b1',
      books,
      activeTab: 'consignment',
      routes,
      doc: document,
    });
    expect(ctx).toEqual({
      subject: 'Harbour Notes',
      routeLabel: 'Stores',
      recordKind: 'invoice',
      recordLabel: 'INV-2026-042',
    });
  });

  it('reads visible active-tab record and ignores hidden or closed elements', () => {
    document.body.innerHTML = `
      <dialog id="closed-inv" data-invoice-num="INV-OLD"></dialog>
      <div class="tab-panel active">
        <div hidden data-active-record="Hidden Store" data-record-kind="store"></div>
        <div data-active-record="Bay Books" data-record-kind="store"></div>
      </div>
    `;
    const ctx = extractActiveRecordContext({
      activeBook: 'b1',
      books,
      activeTab: 'consignment',
      routes,
      doc: document,
    });
    expect(ctx.recordKind).toBe('store');
    expect(ctx.recordLabel).toBe('Bay Books');
  });

  it('reads order heading inside an open visible dialog when no data attribute is set', () => {
    document.body.innerHTML = `
      <dialog open id="order-modal"><h3>Order #1048</h3></dialog>
    `;
    const ctx = extractActiveRecordContext({
      activeBook: 'b1',
      books,
      activeTab: 'website',
      routes,
      doc: document,
    });
    expect(ctx.recordKind).toBe('order');
    expect(ctx.recordLabel).toBe('Order #1048');
  });

  it('strips invisible/bidi control chars, newlines, and caps record labels at 80 chars', () => {
    const dirty =
      '\u202E\u200B\uFEFFStore\n\t  Alpha\u0007 ' + 'X'.repeat(120);
    document.body.innerHTML = `<dialog open data-store-name="${esc(dirty)}"></dialog>`;
    const ctx = extractActiveRecordContext({
      activeBook: 'b1',
      books,
      activeTab: 'consignment',
      routes,
      doc: document,
    });
    expect(ctx.recordKind).toBe('store');
    expect(ctx.recordLabel.length).toBeLessThanOrEqual(80);
    expect(ctx.recordLabel).not.toMatch(/[\u202E\u200B\uFEFF\u0007\n\t]/);
    expect(ctx.recordLabel.startsWith('Store Alpha X')).toBe(true);
  });

  it('returns at most 4 concise route-specific starter chips', () => {
    const routeList = [
      'Shipping',
      'Stores',
      'Register',
      'Payments',
      'Tax Centre',
      'Receipts',
      'Open Call',
      'Website',
      'Big Cartel',
      'today',
    ];
    const promptSets = new Set();
    for (const routeLabel of routeList) {
      const chips = starterChipsForContext({ subject: 'Harbour Notes', routeLabel, recordKind: 'book', recordLabel: 'Harbour Notes' });
      expect(chips.length).toBeGreaterThan(0);
      expect(chips.length).toBeLessThanOrEqual(4);
      for (const c of chips) {
        expect(typeof c.label).toBe('string');
        expect(c.label.length).toBeGreaterThan(0);
        expect(typeof c.prompt).toBe('string');
        expect(c.prompt.length).toBeGreaterThan(0);
      }
      promptSets.add(chips.map((c) => c.label).join('|'));
    }
    expect(promptSets.size).toBeGreaterThanOrEqual(7);
  });

  it('renders drawer HTML with grabber, context pill, chips, inputs, step ledger, and folded extras', () => {
    const html = renderDrawerHtml({
      ctx: {
        subject: 'Harbour Notes',
        routeLabel: 'Stores',
        recordKind: 'store',
        recordLabel: 'Bay Books',
      },
      chips: [
        { label: 'Quiet stores', prompt: 'Check quiet stores' },
        { label: 'Unbilled sales', prompt: 'Check unbilled sales' },
        { label: 'Overdue', prompt: 'Check overdue invoices' },
        { label: 'Shelf diff', prompt: 'Check shelf discrepancies' },
        { label: 'Extra chip', prompt: 'Should be sliced off' },
      ],
      recentStepLedgerHtml: '<details class="ag-ledger"><summary>1 step</summary></details>',
      areas: { overview: 'Shop review', inventory: 'Inventory and fairs' },
      btn,
      esc,
    });
    const frag = parse(html);
    expect(frag.querySelector('.ag-grab')).not.toBeNull();
    const pill = frag.querySelector('.ag-context-pill');
    expect(pill).not.toBeNull();
    expect(pill.getAttribute('style')).toBeNull();
    expect(frag.textContent).toContain('Harbour Notes');
    expect(frag.textContent).toContain('Stores');
    expect(frag.textContent).toContain('Bay Books');

    const chipButtons = frag.querySelectorAll('.ag-filter-bar .ag-chip[data-agent="chip"]');
    expect(chipButtons).toHaveLength(4);
    expect(chipButtons[0].getAttribute('data-key')).toBe('Check quiet stores');

    expect(frag.querySelector('#ag-request')).not.toBeNull();
    expect(frag.querySelector('#ag-file')).not.toBeNull();
    expect(frag.querySelector('[data-agent="ask"]')).not.toBeNull();
    expect(frag.querySelector('[data-agent="voice"]')).not.toBeNull();
    expect(frag.querySelector('[data-agent="log"]')).not.toBeNull();
    expect(frag.querySelector('.ag-ledger')).not.toBeNull();

    const more = frag.querySelector('details[data-fold="drawer-more"]');
    expect(more).not.toBeNull();
    expect(more.open).toBe(false);
    expect(more.querySelector('summary').textContent).toContain('More checks & drafts');
    expect(more.querySelector('[data-agent="inspect"][data-key="inventory"]')).not.toBeNull();
    expect(more.querySelector('[data-agent="new-expense"]')).not.toBeNull();
    expect(more.querySelector('[data-agent="page"][data-key="approvals"]')).not.toBeNull();
    expect(more.querySelector('[data-agent="page"][data-key="goals"]')).not.toBeNull();
  });
});

describe('approvals view', () => {
  const baseReport = {
    area: 'overview',
    signals: [],
    rows: [],
    missingReceipts: [],
    checks: {},
    repeatBuyers: 0,
  };

  it('renders humanized diff blocks with zero raw JSON braces and permission tier badges', () => {
    const html = renderApprovalsView({
      ready: true,
      report: baseReport,
      books: { b1: { title: 'Harbour Notes', currency: 'CAD' } },
      proposalBundles: [
        {
          id: 'pg-1',
          kind: 'proposal-graph',
          summary: 'Store sale bundle',
          status: 'open',
          stockDeltasByBook: { b1: -2 },
          moneyDeltasByCurrency: { CAD: 40 },
          blockedReasons: { 'it-locked': 'Period is reconciled and locked.' },
          items: [
            {
              id: 'it-sale',
              kind: 'consignmentMove',
              bookId: 'b1',
              status: 'selected',
              sensitiveKind: 'payment',
              before: { status: 'pending', amountDue: 20 },
              after: { status: 'billed', amountDue: 40, storeName: 'Bay Books' },
              sources: ['ledger:e1'],
            },
            {
              id: 'it-inv',
              kind: 'invoice',
              ownerBookId: 'b1',
              currency: 'CAD',
              status: 'selected',
              after: { num: 'HARB-2026-001', total: 40 },
            },
            {
              id: 'it-locked',
              kind: 'bankDecision',
              bookId: 'b1',
              status: 'blocked',
              before: { category: 'Other' },
              after: { category: 'Printing' },
            },
          ],
        },
      ],
      recoveryOps: [
        {
          id: 'op-1',
          opType: 'bookExpense',
          name: 'Paper stock',
          summary: 'Printer invoice',
          expenseStatus: 'unknown',
          checkItems: ['Check Expenses tab for Paper stock.'],
          updated: Date.parse('2026-12-01T12:00:00Z'),
        },
      ],
      workItems: [],
      openBatches: [],
      findings: [],
      coverage: { lastSuccessAt: null, gaps: [] },
      routes: { shipping: 'Shipping' },
      btn,
      esc,
    });
    const frag = parse(html);
    expect(frag.textContent).toContain('Needs recovery');
    expect(frag.textContent).toContain('Ready for review');
    expect(frag.textContent).toContain('Unknown — verify first');
    expect(frag.textContent).toContain('Bay Books');
    expect(frag.textContent).toContain('HARB-2026-001');
    expect(frag.querySelectorAll('.ag-diff').length).toBeGreaterThanOrEqual(2);
    expect(frag.querySelector('[data-tier="separate-confirm"]')).not.toBeNull();
    expect(frag.querySelector('[data-tier="locked"]')).not.toBeNull();
    expect(frag.querySelectorAll('[data-agent="pg-toggle"]')).toHaveLength(4);
    expect(frag.textContent).not.toContain('{');
    expect(frag.textContent).not.toContain('}');
    expect(frag.querySelectorAll('.btn.gold')).toHaveLength(1);
    expect(frag.querySelector('.btn.gold').textContent).toContain('Review next item');
    const prepare = [...frag.querySelectorAll('details')].find((d) =>
      d.querySelector('summary')?.textContent.includes('Prepare work'),
    );
    expect(prepare).toBeTruthy();
    expect(prepare.open).toBe(false);
  });

  it('renders inline editor with decimal keypad and validation alert instead of window.prompt', () => {
    const html = renderApprovalsView({
      ready: true,
      report: baseReport,
      books: { b1: { title: 'Harbour Notes', currency: 'CAD' } },
      inlineEdit: {
        mode: 'intel',
        recordTitle: 'Harbour Notes',
        fieldLabel: 'List price',
        fieldName: 'listPrice',
        beforeValue: '20',
        value: 'abc',
        inputType: 'number',
        error: 'Enter a valid number.',
      },
      proposalBundles: [],
      recoveryOps: [],
      workItems: [],
      openBatches: [],
      findings: [],
      coverage: { lastSuccessAt: null, gaps: [] },
      routes: {},
      btn,
      esc,
    });
    const frag = parse(html);
    const form = frag.querySelector('form#ag-inline-edit');
    expect(form).not.toBeNull();
    const input = form.querySelector('input[name="value"]');
    expect(input.getAttribute('inputmode')).toBe('decimal');
    expect(form.querySelector('[role="alert"]').textContent).toContain('Enter a valid number.');
    expect(form.textContent).toContain('Harbour Notes');
    expect(form.textContent).toContain('List price');
    expect(form.textContent).toContain('20');
    expect(form.querySelector('button[type="submit"]').textContent).toContain('Stage revised proposal');
    expect(form.querySelector('[data-agent="cancel-inline-edit"]')).not.toBeNull();
    expect(frag.querySelectorAll('.btn.gold')).toHaveLength(1);
  });

  it('keeps inlineEdit mutually exclusive with expenseDraft and renders textarea for rewrite or multiline values', () => {
    const html = renderApprovalsView({
      ready: true,
      report: baseReport,
      books: { b1: { title: 'Harbour Notes', currency: 'CAD' } },
      expenseDraft: { operationId: 'op-1', bookId: 'b1', date: '2026-12-01' },
      expenseFormHtml: '<form id="ag-expense"><button type="submit" class="btn gold">Review and approve</button></form>',
      inlineEdit: {
        mode: 'rewrite',
        recordTitle: 'Customer follow-up',
        fieldLabel: 'Proposed text',
        fieldName: 'draft',
        beforeValue: 'Line one\nLine two',
        value: 'Line one\nLine two',
        inputType: 'textarea',
        error: '',
      },
      proposalBundles: [],
      recoveryOps: [],
      workItems: [],
      openBatches: [],
      findings: [],
      coverage: { lastSuccessAt: null, gaps: [] },
      routes: {},
      btn,
      esc,
    });
    const frag = parse(html);
    expect(frag.querySelector('form#ag-inline-edit')).not.toBeNull();
    expect(frag.querySelector('form#ag-expense')).toBeNull();
    const ta = frag.querySelector('textarea#ag-inline-value[name="value"]');
    expect(ta).not.toBeNull();
    expect(ta.value).toBe('Line one\nLine two');
    expect(frag.querySelectorAll('.btn.gold')).toHaveLength(1);
  });

  it('renders Item X of N progress and Previous button for multi-item intel edits', () => {
    const makeHtml = (itemIndex) =>
      renderApprovalsView({
        ready: true,
        report: baseReport,
        books: {},
        inlineEdit: {
          mode: 'intel',
          items: [{ id: 'a' }, { id: 'b' }],
          values: ['10', '20'],
          itemIndex,
          recordTitle: 'Harbour Notes',
          fieldLabel: 'List price',
          fieldName: 'listPrice',
          beforeValue: '15',
          value: itemIndex === 0 ? '10' : '20',
          inputType: 'number',
          error: '',
        },
        proposalBundles: [],
        recoveryOps: [],
        workItems: [],
        openBatches: [],
        findings: [],
        coverage: { lastSuccessAt: null, gaps: [] },
        routes: {},
        btn,
        esc,
      });

    const first = parse(makeHtml(0));
    expect(first.textContent).toContain('Item 1 of 2');
    expect(first.querySelector('[data-agent="inline-prev"]').disabled).toBe(true);

    const second = parse(makeHtml(1));
    expect(second.textContent).toContain('Item 2 of 2');
    expect(second.querySelector('[data-agent="inline-prev"]').disabled).toBe(false);
  });

  it('shows Run shop review as the sole primary action and empty state when queue is clear', () => {
    const html = renderApprovalsView({
      ready: true,
      report: baseReport,
      books: {},
      proposalBundles: [],
      recoveryOps: [],
      workItems: [],
      openBatches: [],
      findings: [],
      coverage: { lastSuccessAt: null, gaps: [] },
      routes: {},
      btn,
      esc,
    });
    const frag = parse(html);
    const primaries = frag.querySelectorAll('.btn.gold');
    expect(primaries).toHaveLength(1);
    expect(primaries[0].textContent).toContain('Run shop review');
    expect(frag.querySelector('.ag-empty')).not.toBeNull();
  });

  it('hides proposal bundle controls when blockedReasons marks a selected item blocked', () => {
    const html = renderApprovalsView({
      ready: true,
      report: baseReport,
      books: { b1: { title: 'Harbour Notes', currency: 'CAD' } },
      proposalBundles: [
        {
          id: 'pg-blocked',
          kind: 'proposal-graph',
          summary: 'Blocked bundle',
          status: 'open',
          blockedReasons: { 'it-b': 'Locked period' },
          items: [
            {
              id: 'it-b',
              kind: 'bankDecision',
              bookId: 'b1',
              status: 'selected',
              before: { category: 'Other' },
              after: { category: 'Printing' },
            },
          ],
        },
      ],
      recoveryOps: [],
      workItems: [],
      openBatches: [],
      findings: [],
      coverage: { lastSuccessAt: null, gaps: [] },
      routes: {},
      btn,
      esc,
    });
    const frag = parse(html);
    expect(frag.querySelector('[data-tier="locked"]')).not.toBeNull();
    expect(frag.querySelector('[data-agent="pg-toggle"]')).toBeNull();
    expect(frag.querySelector('[data-agent="pg-edit"]')).toBeNull();
  });
});

describe('activity view and filters', () => {
  const sampleItems = [
    { id: 'set', kind: 'settings', limit: 80, updated: 9 },
    {
      id: 'op-unk',
      opType: 'bookExpense',
      kind: 'receipt',
      name: 'Paper stock',
      summary: 'Printer charge',
      expenseStatus: 'unknown',
      status: 'Unknown — check before retry',
      goal: 'goal-1',
      dirty: true,
      updated: 8,
    },
    {
      id: 'op-ok',
      opType: 'bookExpense',
      kind: 'receipt',
      name: 'Ink order',
      summary: 'Ink refill',
      expenseStatus: 'verified',
      sheetExportStatus: 'exported',
      status: 'Verified',
      items: [{ id: 'x' }],
      updated: 7,
    },
    {
      id: 'mail-1',
      kind: 'finding',
      source: 'mail',
      name: 'Email check',
      summary: '2 receipts found',
      status: 'open',
      goal: 'goal-1',
      updated: 6,
    },
    {
      id: 'op-fail',
      opType: 'bookExpense',
      kind: 'receipt',
      name: 'Shipping boxes',
      summary: 'Export failed',
      expenseStatus: 'verified',
      sheetExportStatus: 'failed',
      status: 'Needs export retry',
      updated: 5,
    },
  ];

  it('exports the five required filter IDs and filters accurately', () => {
    expect(ACTIVITY_FILTERS).toEqual([
      'all',
      'needs-check',
      'agent-approved',
      'automations',
      'failed',
    ]);
    expect(filterActivityRecords(sampleItems, 'all').map((x) => x.id)).toEqual([
      'op-unk',
      'op-ok',
      'mail-1',
      'op-fail',
    ]);
    expect(filterActivityRecords(sampleItems, 'needs-check').map((x) => x.id)).toEqual([
      'op-unk',
      'mail-1',
    ]);
    expect(filterActivityRecords(sampleItems, 'agent-approved').map((x) => x.id)).toEqual([
      'op-unk',
      'op-ok',
      'op-fail',
    ]);
    expect(filterActivityRecords(sampleItems, 'automations').map((x) => x.id)).toEqual([
      'mail-1',
    ]);
    expect(filterActivityRecords(sampleItems, 'failed').map((x) => x.id)).toEqual([
      'op-fail',
    ]);
  });

  it('renders 5 filter chips, grouped goal headings, and 4-part receipts', () => {
    const html = renderActivityView({
      items: sampleItems,
      filter: 'all',
      hasExecution: () => false,
      btn,
      esc,
    });
    const frag = parse(html);
    const chips = frag.querySelectorAll('.ag-filter-bar .ag-chip[data-agent="act-filter"]');
    expect(chips).toHaveLength(5);
    expect(chips[0].getAttribute('aria-pressed')).toBe('true');
    expect(chips[1].getAttribute('aria-pressed')).toBe('false');

    expect(frag.querySelector('[data-group="goal-1"]')).not.toBeNull();
    expect(frag.textContent).toContain('What changed');
    expect(frag.textContent).toContain('Existing scheduled email check');
    expect(frag.textContent).toContain('Agent-approved change');
    expect(frag.textContent).toContain('On this device');
    expect(frag.querySelector('[data-agent="verify-op"]')).not.toBeNull();
    expect(frag.querySelector('[data-agent="retry-export"]')).not.toBeNull();
  });

  it('renders calm empty state when filtered list has no matches', () => {
    const html = renderActivityView({
      items: [{ id: 'ok', kind: 'check', status: 'Checked', summary: 'All clear', updated: 1 }],
      filter: 'failed',
      btn,
      esc,
    });
    const frag = parse(html);
    expect(frag.querySelector('.ag-empty')).not.toBeNull();
  });

  it('displays Conflict label on conflicted verified records and Unknown time on invalid timestamps', () => {
    const html = renderActivityView({
      items: [
        {
          id: 'op-conflict',
          opType: 'bookExpense',
          kind: 'receipt',
          name: 'Conflicted receipt',
          summary: 'Remote version received',
          expenseStatus: 'verified',
          status: 'Verified',
          conflict: 'local-copy',
          updated: 'not-a-valid-date',
        },
      ],
      filter: 'all',
      btn,
      esc,
    });
    const frag = parse(html);
    expect(frag.querySelector('.ag-badge-warn .ag-badge-label').textContent).toBe('Conflict');
    expect(frag.textContent).toContain('Unknown time');
    expect(frag.textContent).not.toContain('Invalid Date');
  });
});

describe('settings view', () => {
  it('clamps quota bar percentage to 0..100, switches tone classes, and shows v68 copy', () => {
    const lowHtml = renderSettingsView({
      usage: 10,
      limit: 100,
      schedule: null,
      btn,
      esc,
    });
    const lowFrag = parse(lowHtml);
    expect(lowFrag.querySelector('.ag-quota-fill').getAttribute('style')).toBe('width:10%');
    expect(lowFrag.querySelector('.ag-quota-fill').className).toContain('ag-quota-low');
    expect(lowFrag.querySelector('input[name="limit"]').getAttribute('inputmode')).toBe('numeric');
    expect(lowFrag.textContent).toContain('v68');

    const overHtml = renderSettingsView({
      usage: 150,
      limit: 80,
      schedule: { cadence: 'hourly', last: 'Today 09:00', lastError: 'Quota exceeded' },
      btn,
      esc,
    });
    const overFrag = parse(overHtml);
    expect(overFrag.querySelector('.ag-quota-fill').getAttribute('style')).toContain('width:100%');
    expect(overFrag.querySelector('.ag-quota-fill').className).toContain('ag-quota-high');
    expect(overFrag.querySelector('.ag-badge-bad')).not.toBeNull();
    expect(overFrag.textContent).toContain('Quota exceeded');

    const zeroHtml = renderSettingsView({ usage: 0, limit: 0, schedule: null, btn, esc });
    expect(parse(zeroHtml).querySelector('.ag-quota-fill').getAttribute('style')).toContain('width:0%');
  });
});
