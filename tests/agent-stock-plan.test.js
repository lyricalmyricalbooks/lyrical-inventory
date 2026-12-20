import { describe, it, expect } from 'vitest';
import {
  buildStockProjection,
  isPackingListValid,
  replayPastFairs,
  updateStockCase,
} from '../src/agent/stock-plan.js';

describe('Stock & reprint decisions (Phase 2 Step 4)', () => {
  const book = { id: 'harbour', title: 'Harbour', currency: 'CA$', maxPrint: 20, threshold: 5 };

  it('invalidates an old packing list after a last-copy sale', () => {
    const state = {
      authorStock: 4,
      hist: [{ date: '2026-11-15', qty: 2 }],
      stores: [],
      ledger: [],
    };
    const before = buildStockProjection(book, state, '2026-12-01', { target: 12, buffer: 2 });
    expect(before.locations.publisher.onHand).toBe(14); // 20 - 2 sold - 4 authorHeld
    expect(before.locations.publisher.authorHeld).toBe(4);
    expect(before.availableToPackToday).toBe(12);
    expect(before.packedNow).toBe(12);

    const savedList = { fingerprint: before.packingFingerprint, qty: 12 };
    expect(isPackingListValid(savedList, before).valid).toBe(true);

    // Last-copy sale leaves only 11 available
    state.hist.push({ date: '2026-12-01', qty: 1, num: 'WEB-1' });
    const after = buildStockProjection(book, state, '2026-12-01', { target: 12, buffer: 2 });
    expect(isPackingListValid(savedList, after).valid).toBe(false);
    expect(isPackingListValid(savedList, after).reason).toMatch(/rebuild/i);
  });

  it('never turns an unexplained shelf shortage into a sale and excludes discrepant stores from retrieval', () => {
    const state = {
      maxPrint: 20,
      hist: [],
      stores: [
        { id: 'bay', name: 'Bay Books', sent: 6, sold: 1, returned: 0 }, // says 5, ledger says 6 -> discrepancy!
        { id: 'oak', name: 'Oak Press', sent: 4, sold: 0, returned: 0 }, // matches ledger, quiet >60d
      ],
      ledger: [
        { id: 'l1', storeId: 'bay', type: 'Shipment', qty: 6, date: '2026-09-01' },
        { id: 'l2', storeId: 'oak', type: 'Shipment', qty: 4, date: '2026-09-01' },
      ],
    };
    const proj = buildStockProjection(book, state, '2026-12-01', { target: 10 });
    const bay = proj.locations.stores.find(s => s.id === 'bay');
    const oak = proj.locations.stores.find(s => s.id === 'oak');
    expect(bay.discrepancy).toBe(-1);
    expect(bay.inferredSale).toBe(false);
    expect(bay.retrievable).toBe(0);
    expect(oak.quiet).toBe(true);
    expect(oak.retrievable).toBe(4);
    expect(proj.options.retrieveCopies.retrievableCopies).toBe(4);
    expect(proj.uncertaintyQuestions.some(q => /physical count/i.test(q))).toBe(true);
  });

  it('counts each commitment once, separates incoming copies from pack-today stock, and yields a range on sparse history', () => {
    const state = {
      hist: [{ num: 'ORD-100', qty: 2, date: '2026-11-28' }],
      stores: [],
      ledger: [],
    };
    const proj = buildStockProjection(book, state, '2026-12-01', {
      orders: [
        { num: 'ORD-100', qty: 2, date: '2026-11-28' }, // already in hist — must NOT double-count!
        { num: 'ORD-200', qty: 3, date: '2026-12-01' },
        { num: 'ORD-200', qty: 3, date: '2026-12-01' }, // duplicate order row
      ],
      incomingList: [{ id: 'po-1', qty: 50, arrivalDate: '2026-12-10', confirmed: true }],
      deadline: '2026-12-12',
      leadDays: 7,
      minimumRun: 25,
      unitCost: 4.5,
      unitCurrency: 'CAD',
      freightCost: 15,
      freightCurrency: 'USD',
    });

    expect(proj.commitmentsTotal).toBe(3);
    expect(proj.availableToPackToday).toBe(15); // 20 - 2 hist - 3 unrecorded = 15 (does NOT include 50 incoming!)
    expect(proj.locations.incoming.confirmedArrivingInHorizon).toBe(50);
    expect(proj.uncertain).toBe(true);
    expect(proj.demandRange.high).toBeGreaterThanOrEqual(proj.demandRange.low);
    expect(proj.uncertaintyQuestions.length).toBeGreaterThan(0);
    expect(proj.lastOrderDate).toBe('2026-12-05');
  });

  it('replays past fairs without future leakage and compares missed shortages and false warnings vs threshold', () => {
    const state = {
      hist: [
        { date: '2026-06-01', qty: 1 },
        { date: '2026-07-01', qty: 1 },
        { date: '2026-08-01', qty: 1 },
        // Future sale must NOT affect an August replay
        { date: '2026-11-01', qty: 18 },
      ],
      stores: [],
      ledger: [],
    };
    const replay = replayPastFairs(book, state, [
      { id: 'summer-fair', decisionDate: '2026-08-15', eventDate: '2026-08-29', target: 19, stockOnHandForFair: 17, actualSold: 19, leadDays: 14 },
    ]);
    expect(replay.projection.missedShortages).toBe(0);
    expect(replay.projection.avgAdvanceWarningDays).toBe(14);
    expect(replay.legacyThreshold.missedShortages).toBe(1); // on-hand was 17 > threshold 5
  });

  it('keeps the same open case across pickups and slipped deliveries and closes only after count and commitments agree', () => {
    const openProj = buildStockProjection(book, { hist: [], stores: [], ledger: [] }, '2026-12-01', { target: 25 });
    const c1 = updateStockCase(null, openProj, { at: '2026-12-01T10:00:00Z' });
    const c2 = updateStockCase(c1, openProj, { type: 'pickup_promised', note: 'Bay Books Friday', at: '2026-12-02T10:00:00Z' });
    const c3 = updateStockCase(c2, openProj, { type: 'delivery_slipped', newArrival: '2026-12-18', at: '2026-12-03T10:00:00Z' });
    expect(c3.caseId).toBe(c1.caseId);
    expect(c3.status).toBe('delivery_slipped');

    // Cannot close while shortage remains
    const stillOpen = updateStockCase(c3, openProj, { physicalCountVerified: true, at: '2026-12-04T10:00:00Z' });
    expect(stillOpen.status).not.toBe('closed');

    // Closes cleanly once count matches and commitments fit
    const cleanProj = buildStockProjection(book, { hist: [], stores: [], ledger: [] }, '2026-12-05', { target: 10 });
    const closed = updateStockCase(stillOpen, cleanProj, { physicalCountVerified: true, at: '2026-12-05T10:00:00Z' });
    expect(closed.caseId).toBe(c1.caseId);
    expect(closed.status).toBe('closed');
  });
});
