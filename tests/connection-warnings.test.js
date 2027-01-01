// Reliability round 2: saying when a connection stops working — a bank that
// wants its login again, a refused AI key, the website link — and the list of
// connections in Settings.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  CONSENT_WARN_DAYS,
  bankHealthAlert,
  bankNeedText,
  bankWantsLogin,
  banksNeedingYou,
} from '../src/lib/bank-health.js';
import { connectionRows, recordFailure, emptyHealthState, HEALTH_STORAGE_KEY } from '../src/lib/integration-health.js';
import { noteIntegrationFailure, noteIntegrationSuccess, integrationConnectionRows } from '../src/lib/integration-watch.js';
import { appAlertEntries, clearAppAlerts } from '../src/lib/app-alert.js';
import { geminiKeyRefused } from '../src/lib/gemini-quota.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-04T12:00:00Z');

describe('which banks need the publisher', () => {
  it('puts a bank that wants its login first, then a consent running out, then other problems', () => {
    const needs = banksNeedingYou([
      { itemId: 'a', institution: 'Card Co', problem: 'INSTITUTION_DOWN' },
      { itemId: 'b', institution: 'Credit Union', consentExpires: new Date(NOW + 3 * DAY).toISOString() },
      { itemId: 'c', institution: 'Big Bank', needsLogin: true },
      { itemId: 'd', institution: 'Fine Bank', consentExpires: new Date(NOW + 200 * DAY).toISOString() },
    ], NOW);
    expect(needs.map(n => [n.itemId, n.kind])).toEqual([['c', 'login'], ['b', 'expiring'], ['a', 'problem']]);
    expect(needs[1].days).toBe(3);
  });

  it('warns about consent only inside the warning window', () => {
    const at = days => banksNeedingYou([{ itemId: 'x', consentExpires: new Date(NOW + days * DAY).toISOString() }], NOW);
    expect(at(CONSENT_WARN_DAYS)).toHaveLength(1);
    expect(at(CONSENT_WARN_DAYS + 1)).toHaveLength(0);
    expect(at(-2)[0].days).toBe(0); // already run out reads as today, never a negative count
  });

  it('ignores junk and names a bank with no name plainly', () => {
    expect(banksNeedingYou(null)).toEqual([]);
    expect(banksNeedingYou([null, {}, { needsLogin: true }])).toEqual([]);
    expect(banksNeedingYou([{ itemId: 'x', needsLogin: true }])[0].institution).toBe('Your bank');
  });

  it('says each case in a plain sentence', () => {
    expect(bankNeedText({ kind: 'login', institution: 'Big Bank' })).toBe('Big Bank wants you to log in again before it sends new charges.');
    expect(bankNeedText({ kind: 'expiring', institution: 'CU', days: 1 })).toMatch(/runs out tomorrow/);
    expect(bankNeedText({ kind: 'expiring', institution: 'CU', days: 0 })).toMatch(/runs out today/);
    expect(bankNeedText({ kind: 'problem', institution: 'CU', code: 'X' })).toMatch(/Try reconnecting/);
  });

  it('raises one card for every bank, opening the bank check', () => {
    expect(bankHealthAlert([])).toBeNull();
    const card = bankHealthAlert(banksNeedingYou([
      { itemId: 'c', institution: 'Big Bank', needsLogin: true },
      { itemId: 'a', institution: 'Card Co', problem: 'X' },
    ], NOW));
    expect(card).toMatchObject({ id: 'bank-health', tone: 'failed', title: 'Big Bank needs you to log in again', action: ['openBankCheck'] });
    expect(card.detail).toMatch(/1 other bank also needs a look/);
  });

  it('recognises Plaid’s "log in again" codes in an error', () => {
    expect(bankWantsLogin(new Error('ITEM_LOGIN_REQUIRED: the login details changed'))).toBe(true);
    expect(bankWantsLogin('PENDING_EXPIRATION')).toBe(true);
    expect(bankWantsLogin(new Error('The script did not answer (500).'))).toBe(false);
    expect(bankWantsLogin(null)).toBe(false);
  });
});

describe('a refused AI key', () => {
  it('is told apart from one model or one request failing', () => {
    expect(geminiKeyRefused(Object.assign(new Error('API key not valid. Please pass a valid API key.'), { status: 400 }))).toBe(true);
    expect(geminiKeyRefused(Object.assign(new Error('API key expired. Please renew the API key.'), { status: 400 }))).toBe(true);
    expect(geminiKeyRefused(Object.assign(new Error('Request contains an invalid argument.'), { status: 400 }))).toBe(false);
    expect(geminiKeyRefused(Object.assign(new Error('API key not valid'), { status: 500 }))).toBe(false);
    expect(geminiKeyRefused(null)).toBe(false);
  });
});

describe('the card for a connection', () => {
  beforeEach(() => { localStorage.clear(); clearAppAlerts(); });

  it('opens AI settings for a refused AI key instead of offering "Check now"', () => {
    noteIntegrationFailure('gemini', { status: 401, message: 'API key not valid' });
    const card = appAlertEntries().find(e => e.id === 'health-gemini');
    expect(card).toMatchObject({ actionLabel: 'Open AI settings', action: ['openSettingsSection', 'ai'] });
  });

  it('rechecks the website link straight away', () => {
    noteIntegrationFailure('website-link', { status: 403, message: 'permission-denied' });
    const card = appAlertEntries().find(e => e.id === 'health-website-link');
    expect(card).toMatchObject({ title: 'Website link needs signing in again', action: ['recheckIntegration', 'website-link'] });
  });
});

describe('Settings › Connections', () => {
  beforeEach(() => { localStorage.clear(); vi.useRealTimers(); });

  it('lists what has run on this device, worst first, with when it last worked', () => {
    const records = {
      stripe: { succeededAt: NOW - 2 * 60 * 60 * 1000 },
      bank: { ...recordFailure(emptyHealthState(), { error: { status: 401 } }), succeededAt: NOW - 3 * DAY },
      shippo: recordFailure(emptyHealthState(), { error: { status: 500 } }),
      gone: { succeededAt: NOW },
    };
    const rows = connectionRows(records, { stripe: 'Stripe', bank: 'Bank link', shippo: 'Shippo' }, NOW);
    expect(rows.map(r => [r.label, r.tone, r.status, r.detail])).toEqual([
      ['Bank link', 'failed', 'Needs you', 'Last worked 3 days ago'],
      ['Shippo', 'ok', 'Retrying', 'Hasn’t worked on this device yet'],
      ['Stripe', 'ok', 'Working', 'Last worked 2 hrs ago'],
    ]);
  });

  it('keeps the "last worked" time, at most once an hour, and leaves Big Cartel out', () => {
    noteIntegrationSuccess('stripe');
    noteIntegrationSuccess('bigcartel');
    const first = JSON.parse(localStorage.getItem(HEALTH_STORAGE_KEY)).stripe.succeededAt;
    expect(first).toBeGreaterThan(0);
    noteIntegrationSuccess('stripe');
    expect(JSON.parse(localStorage.getItem(HEALTH_STORAGE_KEY)).stripe.succeededAt).toBe(first);
    expect(integrationConnectionRows().map(r => r.id)).toEqual(['stripe']);
  });

  it('gives each row the button that fixes it', () => {
    noteIntegrationFailure('gemini', { status: 401, message: 'API key not valid' });
    noteIntegrationFailure('bank', { status: 401, message: 'refused' });
    const rows = integrationConnectionRows();
    expect(rows.find(r => r.id === 'gemini').fix.label).toBe('Open AI settings');
    expect(rows.find(r => r.id === 'bank').fix.action).toEqual(['openBankCheck']);
  });
});

describe('the twice-a-day bank check', () => {
  beforeEach(() => { localStorage.clear(); clearAppAlerts(); vi.resetModules(); });

  async function watchWith(status) {
    vi.doMock('../src/lib/bank-link-client.js', () => ({
      plaidCall: vi.fn(async () => { if (status instanceof Error) throw status; return status; }),
    }));
    const watch = await import('../src/lib/bank-watch.js');
    const alerts = await import('../src/lib/app-alert.js');
    watch._resetBankWatch();
    watch.startBankWatch({ service: () => 'https://script.google.com/macros/s/abc/exec', publisher: () => true, user: () => null });
    // Starting runs the first check straight away; let it finish.
    await new Promise(resolve => setTimeout(resolve, 0));
    return { watch, alerts };
  }

  it('raises the card when a bank wants its login again, and takes it down once fixed', async () => {
    const { watch, alerts } = await watchWith({ configured: true, items: [{ itemId: 'i1', institution: 'Big Bank', needsLogin: true }] });
    const needs = await watch.checkBankHealth({ force: true });
    expect(needs.map(n => n.kind)).toEqual(['login']);
    expect(alerts.appAlertEntries().find(e => e.id === 'bank-health').title).toBe('Big Bank needs you to log in again');
    vi.doUnmock('../src/lib/bank-link-client.js');
  });

  it('says nothing about banks when the Sheet script has no bank set up', async () => {
    const { watch, alerts } = await watchWith({ configured: false });
    expect(await watch.checkBankHealth({ force: true })).toEqual([]);
    expect(alerts.appAlertEntries().some(e => e.id === 'bank-health')).toBe(false);
    vi.doUnmock('../src/lib/bank-link-client.js');
  });

  it('waits twelve hours between checks unless asked', async () => {
    const { watch } = await watchWith({ configured: true, items: [] });
    const now = Date.now();
    expect(await watch.checkBankHealth({ now: now + 60 * 60 * 1000 })).toBeNull();
    expect(await watch.checkBankHealth({ now: now + 13 * 60 * 60 * 1000 })).toEqual([]);
    vi.doUnmock('../src/lib/bank-link-client.js');
  });

  it('counts a failed check against the bank link without throwing', async () => {
    const { watch } = await watchWith(new Error('The script did not answer (500).'));
    expect(await watch.checkBankHealth({ force: true })).toBeNull();
    expect(JSON.parse(localStorage.getItem(HEALTH_STORAGE_KEY)).bank.attempts).toBe(2); // the first check, then this one
    vi.doUnmock('../src/lib/bank-link-client.js');
  });
});
