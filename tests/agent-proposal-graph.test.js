import { describe, it, expect, vi } from 'vitest';
import {
  applyFieldCorrection,
  createProposalGraph,
  irreversibilityInfo,
  previewReversal,
  requireSeparateConfirmation,
  SEPARATE_CONFIRM_KINDS,
  setProposalItemStatus,
} from '../src/agent/proposal-graph.js';
import { carrierQuoteDisclosure } from '../src/lib/carriers/quote-disclosure.js';

function makeCtx(activeBook = 'harbour') {
  return {
    activeBook,
    today: '2026-12-20',
    books: {
      harbour: { id: 'harbour', title: 'Harbour', currency: 'CA$' },
      sea: { id: 'sea', title: 'Sea', currency: 'US$' },
    },
    states: {
      harbour: { invoices: [{ num: 'INV-HARBOU-2026-004' }] },
      sea: { invoices: [] },
    },
    bankData: {
      reconciliations: {
        rec1: { id: 'rec1', account: 'TD Chequing', statementDate: '2026-11-30', status: 'locked', clearedIds: ['bl-1'] },
      },
    },
  };
}

describe('Cross-screen proposal graph (Phase 2 Step 2)', () => {
  it('recalculates dependent invoice when a sale is deselected or postponed', () => {
    const ctx = makeCtx('harbour');
    const graph = createProposalGraph({
      id: 'pg-1',
      summary: 'Store settlement',
      ctx,
      items: [
        {
          id: 's1',
          kind: 'consignmentMove',
          bookId: 'harbour',
          moveType: 'Sale',
          currency: 'CAD',
          after: { type: 'Sale', storeName: 'Bay Books', qty: 3, amountDue: 45 },
          sources: ['ledger-1'],
        },
        {
          id: 's2',
          kind: 'consignmentMove',
          bookId: 'harbour',
          moveType: 'Sale',
          currency: 'CAD',
          after: { type: 'Sale', storeName: 'Bay Books', qty: 2, amountDue: 30 },
          sources: ['ledger-2'],
        },
        {
          id: 'inv1',
          kind: 'invoice',
          ownerBookId: 'harbour',
          currency: 'CAD',
          dependsOn: ['s1', 's2'],
          after: { taxRate: 13 },
        },
      ],
    });

    const invInitial = graph.items.find(i => i.id === 'inv1');
    expect(invInitial.after.num).toBe('INV-HARBOU-2026-005');
    expect(invInitial.after.subtotal).toBe(75);
    expect(invInitial.after.total).toBe(84.75);
    expect(graph.moneyDeltasByCurrency).toEqual({ CAD: 75 });

    // Deselect s1 -> invoice updates immediately to only s2
    const afterDeselect = setProposalItemStatus(graph, 's1', 'deselected', ctx);
    const invUpdated = afterDeselect.items.find(i => i.id === 'inv1');
    expect(invUpdated.after.items).toHaveLength(1);
    expect(invUpdated.after.subtotal).toBe(30);
    expect(invUpdated.after.total).toBe(33.9);
    expect(afterDeselect.moneyDeltasByCurrency).toEqual({ CAD: 30 });

    // Postpone s2 -> invoice becomes skipped-empty
    const afterPostpone = setProposalItemStatus(afterDeselect, 's2', 'postponed', ctx);
    const invEmpty = afterPostpone.items.find(i => i.id === 'inv1');
    expect(invEmpty.effectiveStatus).toBe('skipped-empty');
    expect(invEmpty.after.total).toBe(0);
  });

  it('preserves original invoice ownerBookId and currency when switching books', () => {
    const graph = createProposalGraph({
      id: 'pg-book',
      ctx: makeCtx('harbour'),
      items: [
        { id: 'sale-1', kind: 'sale', bookId: 'harbour', currency: 'CAD', after: { qty: 2, price: 20 } },
        { id: 'inv-1', kind: 'invoice', ownerBookId: 'harbour', currency: 'CAD', dependsOn: ['sale-1'], after: {} },
      ],
    });

    // Switch activeBook to USD book "sea" and toggle something
    const switchedCtx = makeCtx('sea');
    const afterSwitch = setProposalItemStatus(graph, 'sale-1', 'selected', switchedCtx);
    const inv = afterSwitch.items.find(i => i.id === 'inv-1');
    expect(inv.ownerBookId).toBe('harbour');
    expect(inv.bookId).toBe('harbour');
    expect(inv.currency).toBe('CAD');
    expect(() => applyFieldCorrection(afterSwitch, 'inv-1', 'currency', 'USD', { ctx: switchedCtx })).toThrow();
    expect(() => applyFieldCorrection(afterSwitch, 'inv-1', 'ownerBookId', 'sea', { ctx: switchedCtx })).toThrow();
  });

  it('correcting one field leaves newer edits on sibling fields untouched and checks conflicts', () => {
    const ctx = makeCtx();
    let graph = createProposalGraph({
      id: 'pg-edit',
      ctx,
      items: [
        {
          id: 'cat-1',
          kind: 'catalogChange',
          target: 'book',
          bookId: 'harbour',
          before: { listPrice: 20, title: 'Harbour' },
          after: { listPrice: 20, title: 'Harbour' },
        },
      ],
    });
    // Newer edit lands on `title`
    graph = applyFieldCorrection(graph, 'cat-1', 'title', 'Harbour (Revised)', { expectedFieldVersion: 0, ctx });
    // Separate correction lands on `listPrice` using version 0 of `listPrice`
    graph = applyFieldCorrection(graph, 'cat-1', 'listPrice', '24.50', { expectedFieldVersion: 0, ctx });

    const item = graph.items[0];
    expect(item.after.title).toBe('Harbour (Revised)');
    expect(item.after.listPrice).toBe(24.5);
    expect(item.fieldVersions).toEqual({ title: 1, listPrice: 1 });

    // Stale edit to `title` at version 0 is rejected
    expect(() => applyFieldCorrection(graph, 'cat-1', 'title', 'Old Title', { expectedFieldVersion: 0, ctx })).toThrow();
  });

  it('keeps currencies separate, blocks locked bank periods & settled author records, and gates sensitive actions', async () => {
    const ctx = makeCtx();
    const graph = createProposalGraph({
      id: 'pg-mix',
      ctx,
      items: [
        { id: 's-cad', kind: 'sale', bookId: 'harbour', currency: 'CAD', after: { qty: 1, price: 20 } },
        { id: 's-usd', kind: 'sale', bookId: 'sea', currency: 'USD', after: { qty: 2, price: 15 } },
        { id: 'bd-1', kind: 'bankDecision', bankLineId: 'bl-1', after: { answer: 'business', date: '2026-11-15' } },
        { id: 'sub-1', kind: 'authorSubmission', bookId: 'harbour', settled: true, after: { status: 'approved' } },
        { id: 'msg-1', kind: 'sale', bookId: 'harbour', currency: 'CAD', sensitiveKind: 'message', after: { qty: 0, price: 0 } },
      ],
    });

    expect(graph.moneyDeltasByCurrency).toEqual({ CAD: 20, USD: 30 });
    expect(graph.stockDeltasByBook).toEqual({ harbour: -1, sea: -2 });
    expect(graph.items.find(i => i.id === 'bd-1').status).toBe('blocked');
    expect(graph.items.find(i => i.id === 'sub-1').status).toBe('blocked');
    expect(graph.requiresSeparateConfirm.map(x => x.kind)).toEqual(['message']);

    for (const kind of ['message', 'payment', 'refund', 'labelPurchase', 'labelVoid', 'manifest', 'deletion', 'automationChange']) {
      expect(SEPARATE_CONFIRM_KINDS[kind]).toBeTruthy();
      expect(irreversibilityInfo(kind).cannotUndo.length).toBeGreaterThan(10);
      const confirmFn = vi.fn().mockResolvedValue(false);
      const res = await requireSeparateConfirmation(kind, { record: 'Test', amount: 10, currency: 'CAD' }, confirmFn);
      expect(confirmFn).toHaveBeenCalledOnce();
      expect(res.confirmed).toBe(false);
    }
  });

  it('previews reversals safely and refuses conflicting or irreversible reversals', () => {
    expect(previewReversal(
      { kind: 'expense', before: { cat: 'Other' }, after: { cat: 'Supplies' } },
      { liveRecord: { cat: 'Supplies' } },
    )).toEqual({
      canReverse: true,
      restore: { cat: 'Other' },
      correctiveWorkflow: expect.stringContaining('Expenses'),
    });

    expect(previewReversal(
      { kind: 'expense', before: { cat: 'Other' }, after: { cat: 'Supplies' } },
      { liveRecord: { cat: 'Marketing' } },
    ).canReverse).toBe(false);

    expect(previewReversal(
      { kind: 'invoice', sent: true, before: {}, after: {} },
      { liveRecord: {} },
    )).toMatchObject({ canReverse: false, correctiveWorkflow: expect.stringContaining('credit note') });
  });

  it('discloses temporary carrier records for Chit Chats and Shippo quotes, not Canada Post', () => {
    expect(carrierQuoteDisclosure('chitchats').createsTempRecord).toBe(true);
    expect(carrierQuoteDisclosure('shippo').createsTempRecord).toBe(true);
    expect(carrierQuoteDisclosure('canadapost').createsTempRecord).toBe(false);
  });
});
