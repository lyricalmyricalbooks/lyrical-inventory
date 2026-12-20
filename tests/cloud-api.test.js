import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  BACKEND_FEATURES,
  callCloud,
  extractSpreadsheetId,
  isCloudRoute,
  isRetryableCloudError,
  makeIdempotencyKey,
  queueSheetsOutbox,
  routeFor,
  setRoutesCacheForTest,
} from '../src/lib/cloud-api.js';

describe('cloud-api.js', () => {
  beforeEach(() => {
    setRoutesCacheForTest({});
    delete window._fbCallCloud;
    delete window._fbWriteSheetsOutbox;
    sessionStorage.clear();
  });

  it('defaults every feature safely to appsScript until flipped in backendRoutes', () => {
    expect(BACKEND_FEATURES.map(f => f.key)).toEqual(['shipping', 'plaid', 'receiptAi', 'mail', 'gmail', 'sheets']);
    for (const f of BACKEND_FEATURES) {
      expect(routeFor(f.key)).toBe('appsScript');
      expect(isCloudRoute(f.key)).toBe(false);
    }
    setRoutesCacheForTest({ shipping: 'cloud', mail: 'appsScript' });
    expect(isCloudRoute('shipping')).toBe(true);
    expect(isCloudRoute('mail')).toBe(false);
  });

  it('classifies permanent auth/validation errors as non-retryable', () => {
    expect(isRetryableCloudError({ code: 'functions/permission-denied' })).toBe(false);
    expect(isRetryableCloudError({ code: 'functions/unauthenticated' })).toBe(false);
    expect(isRetryableCloudError({ code: 'functions/invalid-argument' })).toBe(false);
    expect(isRetryableCloudError({ code: 'functions/unavailable' })).toBe(true);
    expect(isRetryableCloudError({ code: 'functions/deadline-exceeded' })).toBe(true);
    expect(isRetryableCloudError(new Error('network down'))).toBe(true);
  });

  it('routes callCloud through window._fbCallCloud with idempotencyKey and blocks Test Profile', async () => {
    const spy = vi.fn(async () => ({ ok: true }));
    window._fbCallCloud = spy;
    const key = makeIdempotencyKey('cp');
    expect(key.startsWith('cp:')).toBe(true);

    const out = await callCloud('shipping', 'canadapost', { endpoint: 'https://example.test' }, { idempotencyKey: key });
    expect(out).toEqual({ ok: true });
    expect(spy).toHaveBeenCalledWith('shipping', {
      op: 'canadapost',
      payload: { endpoint: 'https://example.test' },
      idempotencyKey: key,
    });

    sessionStorage.setItem('lm-test-profile', '1');
    await expect(callCloud('shipping', 'canadapost', {})).rejects.toThrow(/Test Profile/);
  });

  it('queues Sheets outbox writes and schedules a debounced drain', async () => {
    vi.useFakeTimers();
    const writeSpy = vi.fn(async () => ({ ok: true }));
    const callSpy = vi.fn(async () => ({ ok: true }));
    window._fbWriteSheetsOutbox = writeSpy;
    window._fbCallCloud = callSpy;

    await queueSheetsOutbox('evt-1', { book: 'Hound', qty: 1 });
    expect(writeSpy).toHaveBeenCalledWith('evt-1', { book: 'Hound', qty: 1 });
    expect(callSpy).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1600);
    await Promise.resolve();
    expect(callSpy).toHaveBeenCalledWith('sheets', { op: 'drain', payload: {} });
    vi.useRealTimers();
  });

  it('extracts Google Spreadsheet IDs from full URLs or raw IDs', () => {
    expect(extractSpreadsheetId('https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit#gid=0'))
      .toBe('1AbCdEfGhIjKlMnOpQrStUvWxYz');
    expect(extractSpreadsheetId('1AbCdEfGhIjKlMnOpQrStUvWxYz')).toBe('1AbCdEfGhIjKlMnOpQrStUvWxYz');
    expect(extractSpreadsheetId('not-a-sheet')).toBe('');
  });
});
