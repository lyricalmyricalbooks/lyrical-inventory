// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { buildStockProjection, replayPastFairs, updateStockCase } from '../src/agent/stock-plan.js';
import { buildSampleShopFixture, runMonthEndReview } from '../src/agent/month-end-review.js';
import { renderApprovalsView } from '../src/agent/views/approvals-view.js';
import { renderStockPlanPanel } from '../src/agent/views/stock-panel.js';
import {
  renderMonthEndPanel,
  loadAndRenderMonthEndPanel,
} from '../src/agent/views/month-end-panel.js';

function parse(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  return tpl.content;
}

describe('renderStockPlanPanel', () => {
  const baseBook = { id: 'harbour', title: 'Harbour Notes', currency: 'CA$', maxPrint: 30, threshold: 5 };

  it('renders empty state when projection is missing or unavailable', () => {
    for (const input of [undefined, { projection: null }, { projection: { unavailable: true } }]) {
      const frag = parse(renderStockPlanPanel(input));
      expect(frag.querySelector('.ag-empty')).toBeTruthy();
      expect(frag.textContent).toContain('Stock plan unavailable');
    }
  });

  it('separates all 4 locations, renders all 3 options with separate CAD/USD currencies, and renders sparse-history guidance', () => {
    const state = {
      authorStock: 4,
      hist: [{ id: 's-ord-1', num: 'ORD-100', qty: 2, date: '2026-11-28' }],
      stores: [
        { id: 'oak', name: 'Oak Press', sent: 6, sold: 1, returned: 0 },
        { id: 'bay', name: 'Bay Books', sent: 4, sold: 1, returned: 0 },
      ],
      ledger: [
        { id: 'l-oak', storeId: 'oak', type: 'Shipment', qty: 6, date: '2026-09-01' },
        { id: 'l-oak-s', storeId: 'oak', type: 'Sale', qty: 1, date: '2026-09-10' },
        { id: 'l-bay', storeId: 'bay', type: 'Shipment', qty: 4, date: '2026-09-01' },
        { id: 'l-bay-s', storeId: 'bay', type: 'Sale', qty: 1, date: '2026-11-20' },
      ],
    };
    const projection = buildStockProjection(baseBook, state, '2026-12-01', {
      target: 28,
      buffer: 2,
      orders: [{ num: 'ORD-200', qty: 3, date: '2026-12-01' }],
      incomingList: [{ id: 'po-1', qty: 50, arrivalDate: '2026-12-10', confirmed: true }],
      deadline: '2026-12-12',
      leadDays: 7,
      minimumRun: 25,
      unitCost: 4.5,
      unitCurrency: 'CAD',
      freightCost: 15,
      freightCurrency: 'USD',
    });
    const stockCase = updateStockCase(null, projection, { at: '2026-12-01T10:00:00Z' });
    const html = renderStockPlanPanel({
      projection,
      stockCase,
      bookTitle: baseBook.title,
      currency: 'CAD',
    });
    const frag = parse(html);
    const stats = [...frag.querySelectorAll('.ag-stat')].map((row) => ({
      label: row.querySelector('span')?.textContent?.trim() || '',
      value: row.querySelector('strong')?.textContent?.trim() || '',
    }));

    // 4 distinct location stats
    expect(stats.find((s) => /available to pack today/i.test(s.label))?.value).toBe('9'); // 30 - 2 hist - 10 sent to stores - 4 author - 2 buffer - 3 order
    expect(stats.find((s) => /author-held/i.test(s.label))?.value).toBe('4');
    expect(stats.find((s) => /store shelves/i.test(s.label))?.value).toContain('8');
    expect(stats.find((s) => /store shelves/i.test(s.label))?.value).toContain('2 stores');
    const incomingStat = stats.find((s) => /confirmed incoming/i.test(s.label));
    expect(incomingStat?.label).toMatch(/expected arrivals/i);
    expect(incomingStat?.label).toMatch(/not packable today/i);
    expect(incomingStat?.value).toContain('50');

    // Sparse history badge, range, and clarifying questions
    const text = frag.textContent || '';
    expect(text).toContain('Sparse history');
    expect(text).toMatch(/demand range/i);
    expect(text).toContain('Fewer than 3 ordinary sales across 30+ days');

    // Scenario comparison present with Unknown demand rather than coerced 0
    expect(text).toMatch(/typical/i);
    expect(text).toMatch(/seasonal/i);
    expect(text).toMatch(/event/i);
    expect(text).toContain('Unknown');

    // All 3 options rendered
    expect(text).toContain('Reduce pack');
    expect(text).toContain('Retrieve copies');
    expect(text).toContain('Oak Press');
    expect(text).toContain('Order reprint');
    expect(text).toContain('2026-12-05');

    // CAD and USD landed costs kept separate — never summed to 127.50
    const cadCost = stats.find((s) => s.label === 'CAD');
    const usdCost = stats.find((s) => s.label === 'USD');
    expect(cadCost?.value).toBe('CAD 112.50');
    expect(usdCost?.value).toBe('USD 15.00');
    expect(text).not.toContain('127.50');

    // Open stock case and source references
    expect(text).toContain('Follow-up: open');
    expect(text).not.toContain(stockCase.caseId);
    expect(text).toContain('s-ord-1');
    expect(text).toContain('po-1');
  });

  it('shows conflict badge and past fair replay comparison table', () => {
    const state = {
      hist: [
        { date: '2026-06-01', qty: 1 },
        { date: '2026-07-01', qty: 1 },
        { date: '2026-08-01', qty: 1 },
      ],
      stores: [{ id: 'bay', name: 'Bay Books', sent: 6, sold: 1, returned: 0 }],
      ledger: [{ id: 'l1', storeId: 'bay', type: 'Shipment', qty: 6, date: '2026-09-01' }],
    };
    const projection = buildStockProjection(baseBook, state, '2026-12-01', { target: 10 });
    const replay = replayPastFairs(baseBook, state, [
      {
        id: 'summer-fair',
        decisionDate: '2026-08-15',
        eventDate: '2026-08-29',
        target: 28,
        stockOnHandForFair: 25,
        actualSold: 28,
        leadDays: 14,
      },
    ]);
    const frag = parse(renderStockPlanPanel({ projection, replay, bookTitle: baseBook.title }));
    expect(frag.textContent).toContain('Conflict — recount before packing');
    expect(frag.textContent).toContain('Past fair replay');
    expect(frag.querySelectorAll('.ag-table-scroll table')).toHaveLength(2);
    expect(frag.querySelector('.ag-table-scroll > table.ag-replay-table')).toBeTruthy();
    const rows = [...frag.querySelectorAll('table tr')].map((r) => r.textContent.replace(/\s+/g, ' ').trim());
    expect(rows.some((r) => /missed shortages/i.test(r) && r.includes('0') && r.includes('1'))).toBe(true);
    expect(rows.some((r) => /avg advance warning/i.test(r) && r.includes('14'))).toBe(true);
  });

  it('shows No reprint needed when suggestedQty is 0, preserves negative shelf totals, and omits duplicate Sparse history badge', () => {
    const frag = parse(
      renderStockPlanPanel({
        projection: {
          bookId: 'b1',
          currency: 'CAD',
          asOf: '2026-12-01',
          locations: {
            publisher: { onHand: 10, availableToPackToday: 10, buffer: 0, authorHeld: 0 },
            stores: [{ id: 's1', name: 'Negative Shop', shelf: -2, discrepancy: 0 }],
            incoming: { confirmedArrivingInHorizon: 0, items: [] },
          },
          conflict: false,
          uncertain: true,
          uncertaintyQuestions: ['Confirm shelf count.'],
          options: {
            reducePack: { packQty: 10, shortfall: 0 },
            retrieveCopies: { retrievableCopies: 0, stores: [], remainingShortfall: 0 },
            orderReprint: { suggestedQty: 0, minimumRun: 10, landedCostByCurrency: {} },
          },
          scenarios: {
            typical: { projectedDemand: null, shortage: 0, suggestedQty: 0, likelyDepletionDate: null },
          },
        },
        bookTitle: 'Calm Title',
      }),
    );
    expect(frag.textContent).toContain('No reprint needed');
    expect(frag.textContent).not.toContain('Add unit print cost to estimate');
    expect(frag.textContent).toContain('-2 across 1 store');
    const sparseBadges = [...frag.querySelectorAll('.ag-badge')].filter((el) =>
      el.textContent?.includes('Sparse history'),
    );
    expect(sparseBadges).toHaveLength(1);
    expect(frag.querySelector('.ag-table-scroll > table')).toBeTruthy();
  });

  it('escapes dynamic XSS payloads across book title, stores, notes, questions, case, and sources', () => {
    const xss = '<img src=x onerror="window.__xss=1">';
    const projection = {
      bookId: 'b1',
      currency: `CAD${xss}`,
      asOf: '2026-12-01',
      locations: {
        publisher: { onHand: 5, availableToPackToday: 4, buffer: 1, authorHeld: 2 },
        stores: [{ id: 's1', name: `Evil Store ${xss}`, shelf: 3, discrepancy: 0 }],
        incoming: { confirmedArrivingInHorizon: 10, nextArrivalDate: '2026-12-15', items: [] },
      },
      conflict: false,
      uncertain: true,
      demandRange: { low: 1, high: 4 },
      uncertaintyQuestions: [`Question ${xss}`],
      lastOrderDate: '2026-12-05',
      minimumRun: 10,
      scenarios: {
        typical: { name: 'typical', projectedDemand: null, shortage: 2, suggestedQty: 10, likelyDepletionDate: null },
      },
      options: {
        reducePack: { packQty: 4, shortfall: 2, note: `Note ${xss}` },
        retrieveCopies: {
          retrievableCopies: 3,
          stores: [{ id: 's1', name: `Quiet Store ${xss}`, qty: 3 }],
          remainingShortfall: 0,
          note: `Ret ${xss}`,
        },
        orderReprint: {
          suggestedQty: 10,
          minimumRun: 10,
          landedCostByCurrency: { [`CAD${xss}`]: 50 },
          lastOrderDate: '2026-12-05',
          note: `Order ${xss}`,
        },
      },
      sources: {
        ordinarySales: [{ kind: 'sale', id: `src-${xss}`, qty: 1, date: '2026-11-01' }],
      },
    };
    const html = renderStockPlanPanel({
      projection,
      bookTitle: `Title ${xss}`,
      stockCase: { caseId: `case-${xss}`, status: `open-${xss}` },
      replay: {
        results: [{ fairId: `fair-${xss}`, decisionDate: '2026-08-01', eventDate: '2026-08-15', actualShortage: true, projWarned: true, legacyWarned: false }],
        projection: { missedShortages: 0, falseWarnings: 0, avgAdvanceWarningDays: 14 },
        legacyThreshold: { missedShortages: 1, falseWarnings: 0, avgAdvanceWarningDays: null },
      },
    });
    const frag = parse(html);
    expect(frag.querySelector('img')).toBeNull();
    expect(frag.querySelector('script')).toBeNull();
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
  });
});

describe('renderMonthEndPanel & loadAndRenderMonthEndPanel', () => {
  it('renders empty state when review is missing', () => {
    const frag = parse(renderMonthEndPanel(null));
    expect(frag.querySelector('.ag-empty')).toBeTruthy();
    expect(frag.textContent).toContain('Month-end review unavailable');
  });

  it('keeps CAD and USD profit traces separate when fx.status is incomplete-missing-rates and shows missing-evidence callouts', () => {
    const fixture = buildSampleShopFixture();
    const review = runMonthEndReview(fixture);
    const html = renderMonthEndPanel(review);
    const frag = parse(html);

    const cadSection = frag.querySelector('[data-me-currency="CAD"]');
    const usdSection = frag.querySelector('[data-me-currency="USD"]');
    const eurSection = frag.querySelector('[data-me-currency="EUR"]');
    expect(cadSection).toBeTruthy();
    expect(usdSection).toBeTruthy();
    expect(eurSection).toBeTruthy();

    expect(cadSection.textContent).toContain('CAD 250.00');
    expect(usdSection.textContent).toContain('USD 100.00');
    expect(eurSection.textContent).toContain('EUR 60.00');
    // EUR postage and net profit are null in fixture — must render Unknown, never 0.00
    expect(eurSection.textContent).toContain('Unknown');

    // Unconverted currencies get Missing historical FX rate badge and NO fake combined total
    expect(usdSection.textContent).toContain('Missing historical FX rate');
    expect(eurSection.textContent).toContain('Missing historical FX rate');
    expect(frag.textContent).toMatch(/no combined total/i);
    expect(frag.textContent).not.toContain('350.00');
    expect(frag.textContent).not.toContain('410.00');

    // Conflicts badge & list rendered cleanly
    expect(frag.querySelector('.ag-badge-bad')).toBeTruthy();
    expect(frag.textContent).toContain(`${review.conflicts.length} conflict`);
    expect(frag.querySelector('[data-agent="close-month-end"]')?.classList.contains('ghost')).toBe(true);
    expect(frag.textContent).toMatch(/\d+ evidence gap/);

    // Sections show conclusions and inline missing-evidence badges
    expect(frag.textContent).toContain(review.sections.tax.conclusion);
    expect(frag.textContent).toContain(review.sections.submissions.conclusion);
    expect(frag.textContent).toContain(review.sections.openCall.conclusion);
    expect(frag.textContent).toContain(review.sections.backups.conclusion);
    expect(frag.textContent).toContain(review.sections.sync.conclusion);
    expect(frag.querySelectorAll('.ag-badge-warn').length).toBeGreaterThanOrEqual(2);
  });

  it('uses ok badge when 0 conflicts and fx.status is complete, and warn badge when incomplete-missing-rates with 0 conflicts', () => {
    const clean = {
      month: '2026-11',
      baseCurrency: 'CAD',
      profitTrace: {
        CAD: { currency: 'CAD', status: 'complete', grossSales: 100, netSales: 100, netProfit: 60, sources: ['s1'], missingEvidence: [] },
      },
      fx: { baseCurrency: 'CAD', converted: [], unconverted: [], consolidatedBaseTotal: 100, status: 'complete', missingEvidence: [] },
      sections: { sales: { conclusion: '1 sale reviewed.', missingEvidence: [], sources: ['s1'] } },
      conflicts: [],
      missingEvidence: [],
      sources: ['s1'],
      conclusion: 'Clean month.',
    };
    const cleanFrag = parse(renderMonthEndPanel(clean));
    expect(cleanFrag.querySelector('.ag-badge-ok')).toBeTruthy();
    expect(cleanFrag.textContent).toContain('CAD 100.00');

    const incomplete = {
      ...clean,
      fx: {
        baseCurrency: 'CAD',
        converted: [],
        unconverted: [{ sourceId: 's-usd', from: 'USD', amount: 20, date: '2026-11-12' }],
        consolidatedBaseTotal: null,
        status: 'incomplete-missing-rates',
        missingEvidence: [{ id: 'fx-1', area: 'fx', reason: 'Missing USD->CAD rate' }],
      },
    };
    const incompleteFrag = parse(renderMonthEndPanel(incomplete));
    expect(incompleteFrag.querySelector('.ag-badge-warn')).toBeTruthy();
    expect(incompleteFrag.querySelector('.ag-badge-bad')).toBeNull();
    expect(incompleteFrag.textContent).toContain('Incomplete FX rates');
  });

  it('handles conflict sources fallback, null fx.unconverted entries, and evidence gap pluralization', () => {
    const html = renderMonthEndPanel({
      month: '2026-11',
      baseCurrency: 'CAD',
      profitTrace: {},
      fx: {
        baseCurrency: 'CAD',
        converted: [],
        unconverted: [null, { from: 'USD', sourceId: 's-1', date: '2026-11-05' }],
        consolidatedBaseTotal: null,
        status: 'incomplete-missing-rates',
        missingEvidence: [],
      },
      sections: {
        tax: { conclusion: 'Check receipt.', missingEvidence: [{ id: 'm1', reason: 'One gap' }], sources: [] },
        sync: {
          conclusion: 'Two gaps.',
          missingEvidence: [
            { id: 'm2', reason: 'Gap A' },
            { id: 'm3', reason: 'Gap B' },
          ],
          sources: [],
        },
      },
      conflicts: [{ message: 'Shelf mismatch', sources: ['ldg-1', 'ldg-2'] }],
      missingEvidence: [],
      sources: [],
      conclusion: 'Needs review.',
    });
    const frag = parse(html);
    expect(frag.textContent).toContain('Shelf mismatch (ldg-1, ldg-2)');
    expect(frag.textContent).toContain('1 evidence gap');
    expect(frag.textContent).toContain('2 evidence gaps');
    expect(frag.textContent).toContain('Foreign');
    expect(frag.textContent).not.toContain('missing evidence');
  });

  it('surfaces unsectioned missingEvidence (e.g. failed book load) in Unresolved data gaps and never coerces null consolidatedBaseTotal to 0.00', () => {
    const html = renderMonthEndPanel({
      month: '2026-11',
      baseCurrency: 'CAD',
      profitTrace: {},
      fx: {
        baseCurrency: 'CAD',
        converted: [],
        unconverted: [],
        consolidatedBaseTotal: null,
        status: 'complete',
        missingEvidence: [],
      },
      sections: {
        sales: {
          conclusion: '0 sales reviewed.',
          missingEvidence: [{ id: 'sales-1', area: 'sales', reason: 'Already shown in sales section' }],
          sources: [],
        },
      },
      conflicts: [],
      missingEvidence: [
        { id: 'sales-1', area: 'sales', reason: 'Already shown in sales section' },
        { id: 'missing-state:b2', area: 'books', reason: 'Book "Canal" did not load; excluded from month totals.' },
        { id: 'unknown-1', area: 'mystery', reason: 'Unrecognized feed check failed.' },
      ],
      sources: [],
      conclusion: 'Partial review.',
    });
    const frag = parse(html);
    const gapsCard = frag.querySelector('[data-me-unresolved-gaps]');
    expect(gapsCard).toBeTruthy();
    expect(gapsCard.textContent).toContain('Unresolved data gaps');
    expect(gapsCard.textContent).toContain('Book "Canal" did not load');
    expect(gapsCard.textContent).toContain('Unrecognized feed check failed.');
    expect(gapsCard.textContent).not.toContain('Already shown in sales section');
    expect(frag.textContent).not.toContain('Consolidated CAD total');
    expect(frag.textContent).not.toContain('CAD 0.00');
  });

  it('escapes XSS payloads in conclusion, conflicts, sections, missing evidence, and sources', () => {
    const xss = '<script>alert(1)</script><img src=x onerror=alert(2)>';
    const html = renderMonthEndPanel({
      month: `2026-11${xss}`,
      baseCurrency: 'CAD',
      profitTrace: {
        [`USD${xss}`]: {
          currency: `USD${xss}`,
          status: 'unknown',
          grossSales: 10,
          netProfit: null,
          sources: [`src-${xss}`],
          missingEvidence: [{ id: 'm1', area: 'sales', reason: `Missing ${xss}` }],
        },
      },
      fx: {
        baseCurrency: 'CAD',
        converted: [],
        unconverted: [{ sourceId: `fx-${xss}`, from: `USD${xss}`, amount: 10, date: '2026-11-01' }],
        consolidatedBaseTotal: null,
        status: 'incomplete-missing-rates',
        missingEvidence: [],
      },
      sections: {
        tax: {
          conclusion: `Tax ${xss}`,
          missingEvidence: [{ id: 't1', area: 'tax', reason: `Reason ${xss}` }],
          sources: [`tax-${xss}`],
        },
      },
      conflicts: [{ reason: `Conflict ${xss}`, sourceId: `cf-${xss}` }],
      missingEvidence: [],
      sources: [`all-${xss}`],
      conclusion: `Summary ${xss}`,
    });
    const frag = parse(html);
    expect(frag.querySelector('script')).toBeNull();
    expect(frag.querySelector('img')).toBeNull();
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('loadAndRenderMonthEndPanel passes honest empty/null feeds to runReviewFn and loads real runner when omitted', async () => {
    const spy = vi.fn(async (args) => ({
      month: args.month,
      baseCurrency: args.baseCurrency,
      profitTrace: {},
      fx: { baseCurrency: args.baseCurrency, converted: [], unconverted: [], consolidatedBaseTotal: 0, status: 'complete', missingEvidence: [] },
      sections: {},
      conflicts: [],
      missingEvidence: [],
      sources: [],
      conclusion: `Reviewed ${args.month}`,
    }));

    const mockedHtml = await loadAndRenderMonthEndPanel({
      context: {
        today: '2026-12-01',
        books: { b1: { id: 'b1', title: 'Test Book', currency: 'CAD' } },
        states: { b1: { hist: [], expenses: [], stores: [], ledger: [], invoices: [] } },
        input: { taxCenter: { businessExpenses: [] }, sync: { online: true, pending: 0, failed: false }, sheets: { connected: false } },
      },
      runReviewFn: spy,
    });
    expect(spy).toHaveBeenCalledTimes(1);
    const passed = spy.mock.calls[0][0];
    expect(passed.month).toBe('2026-11');
    expect(passed.fxRates).toEqual([]);
    expect(passed.stripe).toBeNull();
    expect(passed.website).toBeNull();
    expect(passed.bigCartel).toBeNull();
    expect(passed.subscriptions).toBeNull();
    expect(passed.customers).toBeNull();
    expect(passed.submissions).toBeNull();
    expect(passed.backups).toBeNull();
    expect(mockedHtml).toContain('Reviewed 2026-11');

    // Default lazy import path runs real runMonthEndReview cleanly
    const realHtml = await loadAndRenderMonthEndPanel({
      context: {
        today: '2026-12-01',
        books: { b1: { id: 'b1', title: 'Test Book', currency: 'CAD' } },
        states: { b1: { hist: [], expenses: [], stores: [], ledger: [], invoices: [] } },
        input: { taxCenter: { businessExpenses: [] }, openCall: [], sync: { online: true, pending: 0, failed: false }, sheets: { connected: true } },
      },
    });
    expect(realHtml).toContain('Month-end review');
    expect(realHtml).toContain('2026-11');
  });
});

describe('renderApprovalsView slots', () => {
  it('renders Month-end review secondary button plus optional stockPanelHtml and monthEndPanelHtml while keeping a single primary button', () => {
    const html = renderApprovalsView({
      ready: true,
      report: { area: 'inventory', signals: [], rows: [], missingReceipts: [], checks: {}, repeatBuyers: 0 },
      books: {},
      stockPanelHtml: '<section data-test-stock="1">Stock Plan Slot</section>',
      monthEndPanelHtml: '<section data-test-month-end="1">Month-End Slot</section>',
    });
    const frag = parse(html);
    const monthEndBtn = frag.querySelector('[data-agent="month-end"]');
    expect(monthEndBtn).toBeTruthy();
    expect(monthEndBtn.textContent?.trim()).toBe('Month-end review');
    expect(monthEndBtn.classList.contains('gold')).toBe(false);
    expect(frag.querySelectorAll('.btn.gold')).toHaveLength(1);
    expect(frag.querySelector('[data-test-stock="1"]')).toBeTruthy();
    expect(frag.querySelector('[data-test-month-end="1"]')).toBeTruthy();
  });
});

describe('stock planner book switcher and persistent stock cases', () => {
  it('renders a book switcher when multiple books exist and case actions + history + notice', () => {
    const html = renderStockPlanPanel({
      projection: {
        bookId: 'b2',
        currency: 'CAD',
        asOf: '2026-12-21',
        locations: {
          publisher: { onHand: 10, availableToPackToday: 8, buffer: 2, authorHeld: 0 },
          stores: [],
          incoming: { confirmedArrivingInHorizon: 0, nextArrivalDate: null, items: [] },
        },
        scenarios: {},
        options: {},
        sources: {},
      },
      bookTitle: 'Second Book',
      bookOptions: [
        { id: 'b1', title: 'First Book' },
        { id: 'b2', title: 'Second Book' },
      ],
      selectedBookId: 'b2',
      stockCase: {
        caseId: 'case-b2-2026-12-01',
        status: 'pickup_promised',
        openedAt: '2026-12-01T10:00:00Z',
        history: [{ type: 'pickup_promised', note: 'Store pickup promised', at: '2026-12-02T10:00:00Z' }],
      },
      caseNotice: 'Case stays open — recount store shelves or clear shortage first.',
      ready: true,
    });
    expect(html).toContain('id="ag-stock-book"');
    expect(html).toContain('<option value="b2" selected>Second Book</option>');
    expect(html).toContain('data-agent="stock-case-event"');
    expect(html).toContain('data-key="pickup_promised:b2"');
    expect(html).toContain('data-key="delivery_slipped:b2"');
    expect(html).toContain('data-key="close:b2"');
    expect(html).toContain('Store pickup promised');
    expect(html).toContain('Case stays open — recount store shelves or clear shortage first.');
  });

  it('keeps the same caseId across pickup_promised and delivery_slipped and blocks close while shortage persists', async () => {
    const { updateStockCase } = await import('../src/agent/stock-plan.js');
    const proj = {
      bookId: 'b1',
      conflict: false,
      locations: {
        publisher: { onHand: 4, availableToPackToday: 4, buffer: 0, authorHeld: 0 },
        stores: [{ id: 's1', name: 'Bay', shelf: 2, discrepancy: 0, retrievable: 0, sources: [] }],
        incoming: { confirmedArrivingInHorizon: 0, nextArrivalDate: null, items: [] },
      },
      scenarios: { typical: { projectedDemand: 10, shortage: 6, suggestedQty: 6 } },
    };
    const c1 = updateStockCase(null, proj, { type: 'pickup_promised', at: '2026-12-01T10:00:00Z' });
    const c2 = updateStockCase(c1, proj, { type: 'delivery_slipped', at: '2026-12-03T10:00:00Z' });
    const c3 = updateStockCase(c2, proj, { type: 'close', physicalCountVerified: true, at: '2026-12-04T10:00:00Z' });
    expect(c2.caseId).toBe(c1.caseId);
    expect(c3.caseId).toBe(c1.caseId);
    expect(c3.status).not.toBe('closed');
  });
});
