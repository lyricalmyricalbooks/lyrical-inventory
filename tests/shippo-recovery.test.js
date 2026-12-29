import { describe, it, expect } from 'vitest';
import {
  describePendingShippoTx,
  findMatchingShippoTransaction,
  isAmbiguousShippoError,
  pendingShippoBlock,
  clearPendingShippo,
  findPendingShippoBlock,
  notePendingShippo,
  pendingShippoPurchases,
} from '../src/lib/carriers/shippo-recovery.js';

describe('Shippo interrupted purchase recovery', () => {
  it('blocks buying another label for the same order or when transaction identity is unknown', () => {
    const withId = { objectId: 'tx_1', rateId: 'rate_1', orderNumber: '#ABCD-1234', status: 'pending' };
    expect(pendingShippoBlock(withId, 'ABCD-1234')).toBe(withId);
    expect(pendingShippoBlock(withId, '#WXYZ-9999')).toBeNull();
    expect(pendingShippoBlock(withId, '')).toBe(withId);
    // Unidentifiable bare numbers cannot prove two orders differ, so block safely.
    expect(pendingShippoBlock(withId, '#9999')).toBe(withId);

    const timedOutBeforeId = { objectId: '', rateId: 'rate_1', orderNumber: '#ABCD-1234', status: 'unknown' };
    expect(pendingShippoBlock(timedOutBeforeId, '#WXYZ-9999')).toBe(timedOutBeforeId);
    expect(pendingShippoBlock({ ...withId, status: 'resolved' }, '#ABCD-1234')).toBeNull();
    expect(describePendingShippoTx(timedOutBeforeId)).toContain('rate_1');
  });

  it('distinguishes definite rejections from ambiguous timeouts and network errors', () => {
    expect(isAmbiguousShippoError({ status: 400, message: 'Bad request' })).toBe(false);
    expect(isAmbiguousShippoError({ status: 422, message: 'Invalid rate' })).toBe(false);
    expect(isAmbiguousShippoError({ status: 504, message: 'Gateway timeout' })).toBe(true);
    expect(isAmbiguousShippoError(new TypeError('Failed to fetch'))).toBe(true);
    expect(isAmbiguousShippoError(Object.assign(new Error('Aborted'), { name: 'TimeoutError' }))).toBe(true);
    expect(isAmbiguousShippoError({ definite: true, message: 'Insufficient funds' })).toBe(false);
  });

  it('matches an existing Shippo transaction by object_id first, then rateId', () => {
    const list = [
      { object_id: 'tx_old', rate: 'rate_0', status: 'SUCCESS' },
      { object_id: 'tx_new', rate: { object_id: 'rate_7' }, status: 'SUCCESS' },
    ];
    expect(findMatchingShippoTransaction(list, { objectId: 'tx_old', rateId: 'rate_7' })?.object_id).toBe('tx_old');
    expect(findMatchingShippoTransaction(list, { objectId: '', rateId: 'rate_7' })?.object_id).toBe('tx_new');
    expect(findMatchingShippoTransaction(list, { objectId: 'tx_missing', rateId: 'rate_none' })).toBeNull();
  });

  it('keeps every unfinished purchase, and forgets only the one that was settled', () => {
    const first = { objectId: 'tx_1', rateId: 'rate_1', orderNumber: '#ABCD-1234', status: 'pending', at: '2026-12-29T10:00:00Z' };
    const second = { objectId: '', rateId: 'rate_2', orderNumber: '#WXYZ-9999', status: 'pending', at: '2026-12-29T10:05:00Z' };
    const settings = { pendingShippoTx: first }; // saved by an older version of the app
    notePendingShippo(settings, second);
    notePendingShippo(settings, { ...second, objectId: 'tx_2' });
    expect(pendingShippoPurchases(settings).map(tx => tx.objectId)).toEqual(['tx_1', 'tx_2']);
    expect(findPendingShippoBlock(settings, 'WXYZ-9999').objectId).toBe('tx_2');
    clearPendingShippo(settings, second);
    expect(findPendingShippoBlock(settings, 'WXYZ-9999')).toBeNull();
    expect(findPendingShippoBlock(settings, 'ABCD-1234')).toEqual(first);
    clearPendingShippo(settings, first);
    expect(settings).toEqual({});
  });
});
