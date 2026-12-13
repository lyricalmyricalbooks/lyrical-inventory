// @vitest-environment jsdom
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { loadApp } from './helpers/load-app.js';
import { appAlertEntries, clearAppAlerts } from '../src/lib/app-alert.js';
import { BANK_LOCAL_KEY } from '../src/lib/bank-match.js';
import { amountOnDate, nextRecurringDate, normalizeRecurring } from '../src/lib/recurring.js';
import {
  _resetSubscriptionMonitorWatch,
  checkSubscriptionsLive,
  readSubscriptionMonitorState,
  syncConnectedBanksInBackground,
} from '../src/lib/subscription-watch.js';

function monthsAgoIso(monthsAgo, day) {
  const now = new Date();
  let y = now.getFullYear();
  let m = now.getMonth() + 1 - monthsAgo;
  while (m <= 0) { y -= 1; m += 12; }
  const maxDay = new Date(y, m, 0).getDate();
  const d = Math.min(day, maxDay);
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function monthsAgoPeriod(monthsAgo) {
  return monthsAgoIso(monthsAgo, 1).slice(0, 7);
}

const settle = async () => {
  for (let i = 0; i < 6; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

describe('live subscription monitoring integration', () => {
  let app;
  let origFetch;
  let origSaveSettings;
  let reconcileSubscriptionsLive;

  beforeAll(async () => {
    app = await loadApp({});
    origSaveSettings = app.window._fbSaveSettings;
    ({ reconcileSubscriptionsLive } = await import('../src/features/taxcentre.js'));
  }, 30000);

  beforeEach(async () => {
    origFetch = globalThis.fetch;
    app.window._fbSaveSettings = origSaveSettings;
    if (app.window._fbAuth) {
      app.window._fbAuth.currentUser = {
        uid: 'publisher',
        email: 'lyricalmyricalbooks@gmail.com',
        getIdToken: async () => 'tok',
      };
    }
    localStorage.clear();
    clearAppAlerts();
    _resetSubscriptionMonitorWatch();
    app.cloud.settings.taxCenter = {
      businessExpenses: [],
      recurring: [],
      subscriptionLog: [],
      settings: { baseCurrency: 'CAD', geminiKey: '' },
    };
    delete app.cloud.settings.bankCheck;
    await app.main.loadTaxCenter();
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    app.window._fbSaveSettings = origSaveSettings;
    _resetSubscriptionMonitorWatch();
  });

  it('renders monitor bar, Check now auto-adjusts and logs to cloud + alert, and Undo restores without re-applying', async () => {
    const start = monthsAgoIso(4, 9);
    const charge1Date = monthsAgoIso(2, 9);
    const charge2Date = monthsAgoIso(1, 9);
    const uid = app.window._fbAuth?.currentUser?.uid || 'publisher';

    app.cloud.settings.taxCenter = {
      businessExpenses: [
        {
          id: 901,
          desc: 'Internet (Recurring)',
          cat: 'Internet & Phone',
          currency: 'CAD',
          amount: 56.5,
          baseAmount: 56.5,
          date: charge2Date,
          recurringId: 'rec_net',
          recurringPeriod: charge2Date.slice(0, 7),
          receipt: '',
        },
      ],
      recurring: [
        {
          id: 'rec_net',
          desc: 'Internet',
          vendor: 'Freedom Mobile',
          bankMatch: 'freedom mobile',
          cat: 'Internet & Phone',
          currency: 'CAD',
          amount: 56.5,
          startDate: start,
          frequency: 'monthly',
          lastInjected: charge2Date.slice(0, 7),
        },
      ],
      subscriptionLog: [],
      settings: { baseCurrency: 'CAD', geminiKey: '' },
    };

    localStorage.setItem(`${BANK_LOCAL_KEY}:${uid}`, JSON.stringify({
      lines: [
        { id: 'b_prev', date: charge1Date, description: 'FREEDOM MOBILE', amount: 62, currency: 'CAD', account: 'TD Chequing', source: 'bank:TD' },
        { id: 'b_curr', date: charge2Date, description: 'FREEDOM MOBILE', amount: 62, currency: 'CAD', account: 'TD Chequing', source: 'bank:TD' },
      ],
      links: {},
      linkTimes: {},
      answers: {},
    }));

    await app.main.loadTaxCenter();
    app.window.switchTab('taxcenter');
    app.window.renderTaxCenter();

    const bar = document.getElementById('tc-recurring-monitor-bar');
    expect(bar.hidden).toBe(false);
    const checkBtn = bar.querySelector('[data-action="tc.rec.checkNow"]');
    expect(checkBtn).not.toBeNull();

    checkBtn.click();
    await vi.waitFor(() => {
      const log = document.getElementById('tc-recurring-log');
      if (!log || log.hidden) throw new Error('waiting for #tc-recurring-log');
    }, { timeout: 3000, interval: 10 });
    await settle();

    const savedRec = normalizeRecurring(app.cloud.settings.taxCenter.recurring.find(s => s.id === 'rec_net'));
    const nextDate = nextRecurringDate(savedRec);
    expect(nextDate).toBeTruthy();
    expect(savedRec.rateChanges.some(r => r.amount === 62)).toBe(true);
    expect(amountOnDate(savedRec, nextDate)).toBe(62);
    expect(app.cloud.settings.taxCenter.businessExpenses.find(e => e.id === 901).amount).toBe(62);
    expect(app.cloud.settings.taxCenter.subscriptionLog.length).toBeGreaterThanOrEqual(2);
    expect(appAlertEntries().some(a => a.id === 'subscription-auto-adjust')).toBe(true);

    // Undo each automatic adjustment from #tc-recurring-log.
    while (document.querySelector('#tc-recurring-log [data-action="tc.rec.undoLog"]')) {
      document.querySelector('#tc-recurring-log [data-action="tc.rec.undoLog"]').click();
      await settle();
    }

    const restoredRec = normalizeRecurring(app.cloud.settings.taxCenter.recurring.find(s => s.id === 'rec_net'));
    const restoredExp = app.cloud.settings.taxCenter.businessExpenses.find(e => e.id === 901);
    expect(app.cloud.settings.taxCenter.subscriptionLog.every(e => e.undone === true)).toBe(true);
    expect(Object.keys(restoredRec.suggestionDismissals || {}).length).toBeGreaterThanOrEqual(2);
    expect(amountOnDate(restoredRec, nextRecurringDate(restoredRec))).toBe(56.5);
    expect(restoredExp.amount).toBe(56.5);

    // Clicking Check now again must not re-apply any undone entry.
    bar.querySelector('[data-action="tc.rec.checkNow"]').click();
    await settle();
    expect(app.cloud.settings.taxCenter.subscriptionLog.every(e => e.undone === true)).toBe(true);
  });

  it('persists monitorMode in the editor and clears learned bank/email links', async () => {
    app.cloud.settings.taxCenter = {
      businessExpenses: [],
      recurring: [
        {
          id: 'rec_edit',
          desc: 'Adobe',
          vendor: 'Adobe Inc.',
          bankMatch: 'adobe',
          receiptSenders: ['billing@adobe.com'],
          monitorMode: 'alert',
          cat: 'Software & Subscriptions',
          currency: 'CAD',
          amount: 28,
          startDate: monthsAgoIso(2, 5),
          frequency: 'monthly',
          lastInjected: monthsAgoPeriod(1),
        },
      ],
      subscriptionLog: [],
      settings: { baseCurrency: 'CAD', geminiKey: '' },
    };
    await app.main.loadTaxCenter();

    app.window.openRecurringEditor('rec_edit');
    expect(document.getElementById('rec-edit-monitor').value).toBe('alert');
    const signals = document.getElementById('rec-edit-signals');
    expect(signals.hidden).toBe(false);
    expect(signals.textContent).toContain('adobe');
    expect(signals.textContent).toContain('billing@adobe.com');

    signals.querySelector('[data-action="tc.rec.clearSignals"]').click();
    await settle();

    expect(signals.hidden).toBe(true);
    const clearedSub = app.cloud.settings.taxCenter.recurring.find(s => s.id === 'rec_edit');
    expect(clearedSub.bankMatch).toBeUndefined();
    expect(clearedSub.receiptSenders).toBeUndefined();

    document.getElementById('rec-edit-monitor').value = 'manual';
    await app.window.saveRecurringEditor();
    await settle();

    const saved = app.cloud.settings.taxCenter.recurring.find(s => s.id === 'rec_edit');
    expect(saved.monitorMode).toBe('manual');
  });

  it('rolls back TAX_CENTER and skips bank updates or alerts when saveTaxCenter fails', async () => {
    const d1 = monthsAgoIso(2, 16);
    const d2 = monthsAgoIso(1, 16);
    const uid = app.window._fbAuth?.currentUser?.uid || 'publisher';
    app.cloud.settings.taxCenter = {
      businessExpenses: [],
      recurring: [
        {
          id: 'rec_fail',
          desc: 'Phone Bill',
          vendor: 'Freedom Mobile',
          bankMatch: 'freedom mobile',
          cat: 'Internet & Phone',
          currency: 'CAD',
          amount: 49.72,
          startDate: monthsAgoIso(4, 16),
          frequency: 'monthly',
          lastInjected: d2.slice(0, 7),
        },
      ],
      subscriptionLog: [],
      settings: { baseCurrency: 'CAD', geminiKey: '' },
    };
    localStorage.setItem(`${BANK_LOCAL_KEY}:${uid}`, JSON.stringify({
      lines: [
        { id: 'bf1', date: d1, description: 'FREEDOM MOBILE', amount: 55, currency: 'CAD', account: 'TD', source: 'bank:TD' },
        { id: 'bf2', date: d2, description: 'FREEDOM MOBILE', amount: 55, currency: 'CAD', account: 'TD', source: 'bank:TD' },
      ],
      links: {},
      linkTimes: {},
      answers: {},
    }));
    await app.main.loadTaxCenter();

    const bankSaves = vi.fn(async () => {});
    app.window._fbSaveSettings = async (key, data) => {
      if (key === 'taxCenter') return false;
      bankSaves(key, data);
      return origSaveSettings(key, data);
    };

    const res = await reconcileSubscriptionsLive({ force: true });
    expect(res.saved).toBe(false);
    expect(bankSaves).not.toHaveBeenCalled();
    expect(appAlertEntries().some(a => a.id === 'subscription-auto-adjust')).toBe(false);
    expect(app.main.TAX_CENTER.recurring.find(s => s.id === 'rec_fail').rateChanges || []).toEqual([]);
    expect(app.main.TAX_CENTER.subscriptionLog).toEqual([]);
  });

  it('handles background Plaid bank sync, offline skips, and ITEM_LOGIN_REQUIRED alerts', async () => {
    const syncDate = monthsAgoIso(1, 9);
    const jsonRes = (payload, status = 200) => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => payload,
      text: async () => JSON.stringify(payload),
    });
    const fetchMock = vi.fn(async (_url, init = {}) => {
      const body = JSON.parse(init.body || '{}');
      const op = body.payload?.op || body.op;
      if (op === 'status') {
        return jsonRes({
          ok: true,
          configured: true,
          items: [{ itemId: 'item_td', institution: 'TD Canada Trust', accounts: [] }],
        });
      }
      if (op === 'sync') {
        return jsonRes({
          ok: true,
          nextCursor: 'cur_2',
          hasMore: false,
          added: [
            { transaction_id: 'tx_1', date: syncDate, name: 'FREEDOM MOBILE', amount: 56.5, iso_currency_code: 'CAD', account_id: 'acc1' },
          ],
          modified: [],
          removed: [],
          accounts: [{ account_id: 'acc1', name: 'TD Chequing' }],
        });
      }
      return jsonRes({}, 404);
    });
    globalThis.fetch = fetchMock;

    let savedBankPayload = null;
    const synced = await syncConnectedBanksInBackground({
      endpoint: 'https://script.google.com/macros/s/fake/exec',
      idToken: 'tok',
      uid: 'u_bg',
      loadSetting: async () => null,
      saveSetting: async (_k, val) => { savedBankPayload = val; return true; },
      now: Date.now(),
    });
    expect(synced.synced).toBe(true);
    expect(synced.added).toBe(1);
    expect(savedBankPayload.cursors.item_td).toBe('cur_2');

    // ITEM_LOGIN_REQUIRED during sync raises a bank-health alert.
    clearAppAlerts();
    globalThis.fetch = vi.fn(async (_url, init = {}) => {
      const body = JSON.parse(init.body || '{}');
      const op = body.payload?.op || body.op;
      if (op === 'status') {
        return jsonRes({
          ok: true,
          configured: true,
          items: [{ itemId: 'item_rbc', institution: 'RBC', needsLogin: true }],
        });
      }
      return jsonRes({ ok: true });
    });
    const needsLoginRes = await syncConnectedBanksInBackground({
      endpoint: 'https://script.google.com/macros/s/fake/exec',
      idToken: 'tok',
      uid: 'u_bg',
      loadSetting: async () => null,
      saveSetting: async () => true,
      now: Date.now(),
    });
    expect(needsLoginRes.needsLogin).toHaveLength(1);
    expect(appAlertEntries().some(a => a.id === 'bank-health')).toBe(true);

    // Offline non-forced live check skips Plaid network requests gracefully.
    app.setOnline(false);
    const offlineFetch = vi.fn();
    globalThis.fetch = offlineFetch;
    const { startSubscriptionMonitorWatch } = await import('../src/lib/subscription-watch.js');
    const reconciled = vi.fn(async () => ({ newLogs: [], linkedBankCount: 0 }));
    startSubscriptionMonitorWatch({
      service: () => 'https://script.google.com/macros/s/fake/exec',
      publisher: () => true,
      user: () => ({ uid: 'u_bg', getIdToken: async () => 'tok' }),
      loadSetting: async () => null,
      saveSetting: async () => true,
      reconcileSubscriptions: reconciled,
    });
    await settle();
    const offRes = await checkSubscriptionsLive({ force: false, syncBanks: true, now: Date.now() + 31 * 60 * 1000 });
    expect(offRes?.ok).toBe(true);
    expect(offRes?.bankSynced).toBe(false);
    expect(offlineFetch).not.toHaveBeenCalled();
    expect(reconciled).toHaveBeenCalled();
    expect(readSubscriptionMonitorState().sources).toContain('ledger');
    app.setOnline(true);
  });
});
