import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  BACKEND_FEATURES,
  callCloud,
  extractSpreadsheetId,
  hasBackend,
  isCloudRoute,
  isRetryableCloudError,
  makeIdempotencyKey,
  queueSheetsOutbox,
  routeFor,
  setRoutesCacheForTest,
} from '../src/lib/cloud-api.js';
import { renderCloudServices } from '../src/features/cloud-services.js';

describe('cloud-api.js', () => {
  beforeEach(() => {
    setRoutesCacheForTest({});
    delete window._fbCallCloud;
    delete window._fbWriteSheetsOutbox;
    delete window._fbReadBackendRoutes;
    delete window._fbReadCloudConfig;
    delete window._fbReadOpsState;
    document.body.innerHTML = '';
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
    expect(hasBackend('shipping', '')).toBe(true);
    expect(hasBackend('mail', '')).toBe(false);
    expect(hasBackend('mail', 'https://script.google.com/macros/s/abc/exec')).toBe(true);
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

  it('renders Cloud services calmly in Test Profile without calling Cloud Functions', async () => {
    document.body.innerHTML = '<div id="cs-body"></div>';
    sessionStorage.setItem('lm-test-profile', '1');
    const callSpy = vi.fn(async () => ({ ok: true }));
    window._fbCallCloud = callSpy;

    await renderCloudServices();

    const html = document.getElementById('cs-body').innerHTML;
    expect(callSpy).not.toHaveBeenCalled();
    expect(html).toContain('Test Profile active');
    expect(html).toContain('Feature routing');
    expect(html).toContain('Test mode');
    expect(html).not.toContain('Check failed');
  });

  it('shows the selected cloud model without duplicate key warnings and flags failed rows', async () => {
    document.body.innerHTML = '<div id="cs-body"></div>';
    window._fbReadCloudConfig = async () => ({ spreadsheetId: 'linked' });
    window._fbCallCloud = async fn => fn === 'money'
      ? { vertex: { enabled: true, model: 'example-model' } }
      : { pending: 0, failed: 2 };
    await renderCloudServices();
    expect(document.body.textContent).toContain('Needs attention');
    expect(document.body.textContent).toContain('example-model');
    expect(document.body.textContent).not.toContain('Gemini receipt AI key');
    expect(document.querySelector('#cs-outbox-drain').hidden).toBe(true);
    expect(document.querySelector('#cs-outbox-retry').hidden).toBe(false);
    expect(document.querySelector('#cs-save-cfg').closest('details').open).toBe(false);
  });

  it('keeps the current Sheet until the new destination passes verification', async () => {
    document.body.innerHTML = '<div id="cs-body"></div>';
    const spreadsheetId = 'abcdefghij1234567890';
    const save = vi.fn();
    window._fbSaveCloudConfig = save;
    window._fbCallCloud = async () => ({});
    await renderCloudServices();
    const input = document.querySelector('#cs-sheet-url');
    input.value = spreadsheetId;
    const button = document.querySelector('#cs-sheet-save');
    window._fbCallCloud = async () => { throw new Error('Access denied'); };
    button.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(save).not.toHaveBeenCalled();
    window._fbCallCloud = async () => ({ ok: true, spreadsheetId });
    button.click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledWith({ spreadsheetId, spreadsheetUrl: spreadsheetId }));
    delete window._fbSaveCloudConfig;
  });

  it('renders live Cloud services status, active service account, and Gmail OAuth row', async () => {
    document.body.innerHTML = '<div id="cs-body"></div>';
    window._fbReadBackendRoutes = async () => ({ shipping: 'cloud' });
    window._fbReadCloudConfig = async () => ({});
    window._fbReadOpsState = async () => ({ connected: true, email: 'shop@example.com' });
    window._fbCallCloud = async (fn, req) => {
      if (fn === 'money' && req.op === 'aistatus') {
        return { mailMode: 'gmail', plaidConfigured: true, receiptAi: { geminiApiKey: true, openRouterApiKey: true } };
      }
      if (fn === 'sheets' && req.op === 'status') {
        return { serviceAccount: 'inventory-functions@lyricalmyrical-37c46.iam.gserviceaccount.com', dedicatedSaEnabled: true, pending: 0, failed: 0 };
      }
      return { ok: true };
    };

    await renderCloudServices();

    const html = document.getElementById('cs-body').innerHTML;
    expect(html).toContain('inventory-functions@lyricalmyrical-37c46.iam.gserviceaccount.com');
    expect(html).toContain('Email delivery (Gmail OAuth)');
    expect(html).toContain('Connected as shop@example.com');
    expect(html).toContain('Firebase Cloud');
    expect(html).not.toContain('Test Profile active');
    expect(document.getElementById('cs-advanced-legacy').open).toBe(false);
    expect(document.querySelector('[data-cs-mail-extra]').hidden).toBe(true);
    expect(document.querySelector('[data-cs-mailgun-extra]').hidden).toBe(true);
    expect(html).toContain('tc-service-status is-ready');
    expect(html).not.toContain('tc-status-ok');
  });

  it('reveals third-party email and Mailgun fields only when selected', async () => {
    document.body.innerHTML = '<div id="cs-body"></div>';
    window._fbReadBackendRoutes = async () => ({ mail: 'cloud' });
    window._fbReadCloudConfig = async () => ({ mailProvider: 'resend' });
    window._fbReadOpsState = async () => ({ connected: true, email: 'shop@example.com' });
    window._fbCallCloud = async (fn, req) => (fn === 'money' && req.op === 'aistatus'
      ? { mailMode: 'transactional', mailConfigured: true, receiptAi: {} }
      : { serviceAccount: '', pending: 0, failed: 0 });

    await renderCloudServices();

    expect(document.querySelector('[data-cs-mail-extra]').hidden).toBe(false);
    expect(document.querySelector('[data-cs-mailgun-extra]').hidden).toBe(true);

    const sel = document.getElementById('cs-mail-provider');
    sel.value = 'mailgun';
    sel.dispatchEvent(new Event('change'));
    expect(document.querySelector('[data-cs-mailgun-extra]').hidden).toBe(false);

    sel.value = '';
    sel.dispatchEvent(new Event('change'));
    expect(document.querySelector('[data-cs-mail-extra]').hidden).toBe(true);
    expect(document.querySelector('[data-cs-mailgun-extra]').hidden).toBe(true);
  });
});
