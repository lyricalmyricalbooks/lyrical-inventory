// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  SMALL_BILL_TOLERANCE,
  findAutoAttachableSubscriptionReceipts,
  isSafeAutoPriceDelta,
  planBankSubscriptionLinks,
  runLiveSubscriptionPass,
  subscriptionHealthStatus,
  undoSubscriptionLogEntry,
} from '../src/lib/subscription-monitor.js';
import { amountOnDate, normalizeRecurring } from '../src/lib/recurring.js';

const NOW = new Date(2026, 11, 10); // 2026-12-10

const bankLine = (overrides = {}) => ({
  id: 'b_1',
  date: '2026-11-16',
  description: 'FREEDOM MOBILE #1234',
  amount: 56.5,
  currency: 'CAD',
  account: 'TD Chequing',
  source: 'bank:TD Canada Trust',
  ...overrides,
});

const freedomSub = (overrides = {}) => ({
  id: 'rec_net',
  desc: 'Internet',
  vendor: 'Freedom Mobile',
  bankMatch: 'freedom mobile',
  cat: 'Internet & Phone',
  currency: 'CAD',
  amount: 56.5,
  startDate: '2026-08-09',
  frequency: 'monthly',
  lastInjected: '2026-11',
  ...overrides,
});

describe('isSafeAutoPriceDelta', () => {
  it('permits small absolute variance even on tiny bills and caps percentage jumps on larger bills', () => {
    expect(SMALL_BILL_TOLERANCE).toBe(3);
    expect(isSafeAutoPriceDelta(5, 7.5)).toBe(true); // $2.50 <= $3
    expect(isSafeAutoPriceDelta(56.5, 62)).toBe(true); // +9.7%
    expect(isSafeAutoPriceDelta(300, 1000)).toBe(false); // full rent vs 30% split (+233%)
    expect(isSafeAutoPriceDelta(100, 136)).toBe(false); // +36% and > $3
    expect(isSafeAutoPriceDelta(0, 10)).toBe(false);
  });
});

describe('shared-vendor bank disambiguation', () => {
  it('separates two Freedom Mobile subscriptions cleanly by amount and billing day without cross-linking', () => {
    const internet = freedomSub({ id: 'rec_net', desc: 'Internet', amount: 56.5, startDate: '2026-08-09' });
    const phone = freedomSub({ id: 'rec_phone', desc: 'Phone Bill', amount: 49.72, startDate: '2026-08-16' });
    const expenses = [
      { id: 101, recurringId: 'rec_net', recurringPeriod: '2026-11', amount: 56.5, currency: 'CAD', date: '2026-11-09', desc: 'Internet (Recurring)' },
      { id: 102, recurringId: 'rec_phone', recurringPeriod: '2026-11', amount: 49.72, currency: 'CAD', date: '2026-11-16', desc: 'Phone Bill (Recurring)' },
    ];
    const bankData = {
      lines: [
        bankLine({ id: 'b_net', date: '2026-11-09', amount: 56.5, description: 'FREEDOM MOBILE' }),
        bankLine({ id: 'b_phone', date: '2026-11-16', amount: 49.72, description: 'FREEDOM MOBILE' }),
      ],
    };

    const plans = planBankSubscriptionLinks({ subscriptions: [internet, phone], expenses, bankData, now: NOW });
    expect(plans).toHaveLength(2);
    expect(plans.find(p => p.subId === 'rec_net')?.bankLine.id).toBe('b_net');
    expect(plans.find(p => p.subId === 'rec_phone')?.bankLine.id).toBe('b_phone');

    const pass = runLiveSubscriptionPass({ subscriptions: [internet, phone], expenses, bankData, now: NOW });
    expect(pass.linkedBankCount).toBe(2);
    expect(pass.bankUpdates.links.b_net).toBe('101');
    expect(pass.bankUpdates.links.b_phone).toBe('102');
    expect(pass.expenses.find(e => e.id === 101).bankLine).toBe('b_net');
    expect(pass.expenses.find(e => e.id === 102).bankLine).toBe('b_phone');
  });
});

describe('runLiveSubscriptionPass auto-monitoring', () => {
  it('links safe bank charges and updates period amount even when legacy monitorMode is undefined', () => {
    const adobe = {
      id: 'rec_adobe',
      desc: 'Adobe',
      vendor: 'Adobe Inc.',
      bankMatch: 'adobe',
      cat: 'Software & Subscriptions',
      currency: 'CAD',
      amount: 28,
      startDate: '2026-09-01',
      frequency: 'monthly',
      lastInjected: '2026-11',
    };
    const expenses = [
      { id: 201, recurringId: 'rec_adobe', recurringPeriod: '2026-11', amount: 28, currency: 'CAD', date: '2026-11-01', desc: 'Adobe (Recurring)' },
    ];
    const bankData = {
      lines: [bankLine({ id: 'b_adobe', date: '2026-11-01', description: 'ADOBE *CREATIVE', amount: 30.5 })],
    };

    const pass = runLiveSubscriptionPass({ subscriptions: [adobe], expenses, bankData, now: NOW });
    expect(pass.changed).toBe(true);
    expect(pass.bankChanged).toBe(true);
    expect(pass.linkedBankCount).toBe(1);

    const updatedExp = pass.expenses.find(e => e.id === 201);
    expect(updatedExp.amount).toBe(30.5);
    expect(updatedExp.baseAmount).toBe(30.5);
    expect(updatedExp.bankAmountBefore).toBe(28);
    expect(updatedExp.bankLine).toBe('b_adobe');
    expect(pass.bankUpdates.answers.b_adobe.as).toBe('subscription');
    expect(pass.bankUpdates.links.b_adobe).toBe('201');
    expect(pass.newLogs).toHaveLength(1);
    expect(pass.newLogs[0].kind).toBe('charge-amount');
  });

  it('auto-applies a 2-charge confirmed price change within the safety cap, while keeping large jumps ask-first', () => {
    const subOk = freedomSub({ id: 'rec_ok', amount: 56.5, startDate: '2026-06-16', lastInjected: '2026-09' });
    const rentSplit = {
      id: 'rec_rent',
      desc: 'Rent (30% of space)',
      vendor: 'Landlord',
      bankMatch: 'landlord rent',
      cat: 'Rent',
      currency: 'CAD',
      amount: 300,
      startDate: '2026-06-01',
      frequency: 'monthly',
      lastInjected: '2026-09',
    };
    const bankData = {
      lines: [
        bankLine({ id: 'b_ok1', date: '2026-10-16', amount: 62, description: 'FREEDOM MOBILE' }),
        bankLine({ id: 'b_ok2', date: '2026-11-16', amount: 62, description: 'FREEDOM MOBILE' }),
        bankLine({ id: 'b_r1', date: '2026-10-01', amount: 1000, description: 'LANDLORD RENT' }),
        bankLine({ id: 'b_r2', date: '2026-11-01', amount: 1000, description: 'LANDLORD RENT' }),
      ],
    };

    const pass = runLiveSubscriptionPass({ subscriptions: [subOk, rentSplit], expenses: [], bankData, now: NOW });
    const nextOk = normalizeRecurring(pass.subscriptions.find(s => s.id === 'rec_ok'));
    const nextRent = normalizeRecurring(pass.subscriptions.find(s => s.id === 'rec_rent'));

    expect(amountOnDate(nextOk, '2026-12-16')).toBe(62);
    expect(pass.newLogs.some(l => l.subId === 'rec_ok' && l.kind === 'price-change')).toBe(true);
    expect(pass.healthBySubId.get('rec_ok')?.label).toBe('Auto-adjusted');

    // Rent 30% split saw full rent ($1000 vs $300 -> +233%): must NOT auto-adjust or auto-link.
    expect(amountOnDate(nextRent, '2026-12-01')).toBe(300);
    expect(pass.newLogs.some(l => l.subId === 'rec_rent')).toBe(false);
    expect(pass.pendingSuggestions.some(s => s.subId === 'rec_rent' && s.kind === 'price-change')).toBe(true);
    expect(pass.bankUpdates.links.b_r1).toBeUndefined();
  });

  it('auto-applies confirmed billing-day shifts on active subscriptions', () => {
    const sub = freedomSub({ id: 'rec_day', amount: 56.5, startDate: '2026-06-05', lastInjected: '2026-11' });
    const bankData = {
      lines: [
        bankLine({ id: 'b1', date: '2026-10-16', amount: 56.5 }),
        bankLine({ id: 'b2', date: '2026-11-16', amount: 56.5 }),
      ],
    };

    const pass = runLiveSubscriptionPass({ subscriptions: [sub], expenses: [], bankData, now: NOW });
    const updated = pass.subscriptions.find(s => s.id === 'rec_day');
    expect(updated.rateChanges.some(r => r.movesCharge === true)).toBe(true);
    expect(pass.newLogs.some(l => l.subId === 'rec_day' && l.kind === 'day-shift')).toBe(true);
  });

  it('auto-resumes a paused subscription when a verified charge lands after pause', () => {
    const bigCartel = {
      id: 'rec_bc',
      desc: 'Big Cartel Website',
      vendor: 'Big Cartel',
      bankMatch: 'big cartel',
      cat: 'Hosting',
      currency: 'USD',
      amount: 19.99,
      startDate: '2026-01-12',
      paused: true,
      frequency: 'monthly',
      lastInjected: '2026-08',
    };
    const expenses = [
      { id: 301, recurringId: 'rec_bc', recurringPeriod: '2026-08', amount: 19.99, currency: 'USD', date: '2026-08-12' },
    ];
    const bankData = {
      lines: [
        bankLine({ id: 'b_bc', date: '2026-11-12', description: 'BIG CARTEL SUB', amount: 19.99, currency: 'USD' }),
      ],
    };

    const pass = runLiveSubscriptionPass({ subscriptions: [bigCartel], expenses, bankData, now: NOW });
    const updated = pass.subscriptions.find(s => s.id === 'rec_bc');
    expect(updated.paused).toBe(false);
    expect(updated.endDate).toBe('');
    expect(pass.newLogs.some(l => l.subId === 'rec_bc' && l.kind === 'resume')).toBe(true);
  });

  it('keeps stop, cadence, and new-subscription signals as ask-first suggestions without mutating state', () => {
    const missing = freedomSub({ id: 'rec_stop', desc: 'Missing Service', vendor: 'Missing Co', bankMatch: 'missing co', startDate: '2026-06-16', lastInjected: '2026-11' });
    const wrongCadence = freedomSub({ id: 'rec_cad', desc: 'Adobe', vendor: 'Adobe', bankMatch: 'adobe cloud', amount: 25, frequency: 'monthly', startDate: '2026-01-10', lastInjected: '2026-11' });
    const bankData = {
      lines: [
        bankLine({ id: 'b_miss', date: '2026-09-16', description: 'MISSING CO', amount: 56.5 }),
        bankLine({ id: 'b_cad1', date: '2026-10-10', description: 'ADOBE CLOUD', amount: 250 }),
        bankLine({ id: 'b_cov', date: '2026-12-09', description: 'COFFEE SHOP', amount: 6 }),
        // Repeating untracked series
        bankLine({ id: 'b_u1', date: '2026-10-03', description: 'CANVA PTY', amount: 16.99 }),
        bankLine({ id: 'b_u2', date: '2026-11-03', description: 'CANVA PTY', amount: 16.99 }),
        bankLine({ id: 'b_u3', date: '2026-12-03', description: 'CANVA PTY', amount: 16.99 }),
      ],
    };

    const pass = runLiveSubscriptionPass({ subscriptions: [missing, wrongCadence], expenses: [], bankData, now: NOW });
    expect(pass.newLogs).toHaveLength(0);
    expect(Boolean(pass.subscriptions.find(s => s.id === 'rec_stop').paused)).toBe(false);
    expect(pass.subscriptions.find(s => s.id === 'rec_cad').frequency).toBe('monthly');
    expect(pass.subscriptions).toHaveLength(2);
    expect(pass.pendingSuggestions.some(s => s.subId === 'rec_stop' && s.kind === 'stop')).toBe(true);
    expect(pass.pendingSuggestions.some(s => s.subId === 'rec_cad' && s.kind === 'cadence')).toBe(true);
    expect(pass.pendingSuggestions.some(s => s.kind === 'new-subscription')).toBe(true);
  });

  it('never mutates subscriptions set to alert or manual mode', () => {
    const alertSub = freedomSub({ id: 'rec_alert', monitorMode: 'alert', amount: 56.5, startDate: '2026-07-16', lastInjected: '2026-11' });
    const manualSub = freedomSub({ id: 'rec_manual', desc: 'Rent (30% of space)', vendor: 'Landlord', bankMatch: 'landlord rent', monitorMode: 'manual', amount: 300, startDate: '2026-07-01', lastInjected: '2026-11' });
    const expenses = [
      { id: 401, recurringId: 'rec_alert', recurringPeriod: '2026-11', amount: 56.5, currency: 'CAD', date: '2026-11-16' },
      { id: 402, recurringId: 'rec_manual', recurringPeriod: '2026-11', amount: 300, currency: 'CAD', date: '2026-11-01' },
    ];
    const bankData = {
      lines: [
        bankLine({ id: 'b_a1', date: '2026-10-16', amount: 62, description: 'FREEDOM MOBILE' }),
        bankLine({ id: 'b_a2', date: '2026-11-16', amount: 62, description: 'FREEDOM MOBILE' }),
        bankLine({ id: 'b_m1', date: '2026-10-01', amount: 320, description: 'LANDLORD RENT' }),
        bankLine({ id: 'b_m2', date: '2026-11-01', amount: 320, description: 'LANDLORD RENT' }),
      ],
    };

    const pass = runLiveSubscriptionPass({ subscriptions: [alertSub, manualSub], expenses, bankData, now: NOW });
    expect(pass.changed).toBe(false);
    expect(pass.bankChanged).toBe(false);
    expect(pass.newLogs).toHaveLength(0);
    // Alert mode still suggests; manual mode stays quiet.
    expect(pass.pendingSuggestions.some(s => s.subId === 'rec_alert' && s.kind === 'price-change')).toBe(true);
    expect(pass.pendingSuggestions.some(s => s.subId === 'rec_manual')).toBe(false);
    expect(pass.healthBySubId.get('rec_manual')?.label).toBe('Manual');
    expect(subscriptionHealthStatus(alertSub, null, { now: NOW }).label).toBe('Alert only');
  });
});

describe('undoSubscriptionLogEntry', () => {
  it('reverses charge-amount linking and suppresses re-applying on the next pass', () => {
    const sub = freedomSub({ id: 'rec_net', amount: 56.5, startDate: '2026-09-09', lastInjected: '2026-11' });
    const expenses = [
      { id: 501, recurringId: 'rec_net', recurringPeriod: '2026-11', amount: 56.5, baseAmount: 56.5, currency: 'CAD', date: '2026-11-09' },
    ];
    const bankData = {
      lines: [bankLine({ id: 'b_net', date: '2026-11-09', amount: 58.2, description: 'FREEDOM MOBILE' })],
    };

    const pass = runLiveSubscriptionPass({ subscriptions: [sub], expenses, bankData, now: NOW });
    expect(pass.newLogs).toHaveLength(1);
    const logId = pass.newLogs[0].id;

    const undone = undoSubscriptionLogEntry({
      entryId: logId,
      subscriptions: pass.subscriptions,
      expenses: pass.expenses,
      subscriptionLog: pass.subscriptionLog,
      now: NOW,
    });
    expect(undone.ok).toBe(true);
    expect(undone.bankReleaseIds).toEqual(['b_net']);
    const restoredExp = undone.expenses.find(e => e.id === 501);
    expect(restoredExp.amount).toBe(56.5);
    expect(restoredExp.bankLine).toBeUndefined();

    // Re-running with released bank line must NOT re-apply the undone adjustment.
    const nextBank = { ...bankData, answers: { b_net: { as: '', at: NOW.getTime() } }, links: {} };
    const secondPass = runLiveSubscriptionPass({
      subscriptions: undone.subscriptions,
      expenses: undone.expenses,
      bankData: nextBank,
      subscriptionLog: undone.subscriptionLog,
      now: NOW,
    });
    expect(secondPass.newLogs).toHaveLength(0);
    expect(secondPass.expenses.find(e => e.id === 501).amount).toBe(56.5);
  });

  it('reverses price-change and resume adjustments and records dismissal fingerprints', () => {
    const sub = freedomSub({ id: 'rec_p', amount: 56.5, startDate: '2026-06-16', lastInjected: '2026-09' });
    const paused = freedomSub({ id: 'rec_z', desc: 'Big Cartel', vendor: 'Big Cartel', bankMatch: 'big cartel', amount: 19.99, currency: 'USD', paused: true, startDate: '2026-01-12', lastInjected: '2026-08' });
    const bankData = {
      lines: [
        bankLine({ id: 'b1', date: '2026-10-16', amount: 62 }),
        bankLine({ id: 'b2', date: '2026-11-16', amount: 62 }),
        bankLine({ id: 'b3', date: '2026-11-12', description: 'BIG CARTEL', amount: 19.99, currency: 'USD' }),
      ],
    };

    const pass = runLiveSubscriptionPass({ subscriptions: [sub, paused], expenses: [], bankData, now: NOW });
    const priceLog = pass.newLogs.find(l => l.subId === 'rec_p' && l.kind === 'price-change');
    const resumeLog = pass.newLogs.find(l => l.subId === 'rec_z' && l.kind === 'resume');
    expect(priceLog).toBeTruthy();
    expect(resumeLog).toBeTruthy();

    const u1 = undoSubscriptionLogEntry({
      entryId: priceLog.id,
      subscriptions: pass.subscriptions,
      expenses: pass.expenses,
      subscriptionLog: pass.subscriptionLog,
      now: NOW,
    });
    const u2 = undoSubscriptionLogEntry({
      entryId: resumeLog.id,
      subscriptions: u1.subscriptions,
      expenses: u1.expenses,
      subscriptionLog: u1.subscriptionLog,
      now: NOW,
    });

    const restoredP = normalizeRecurring(u2.subscriptions.find(s => s.id === 'rec_p'));
    const restoredZ = normalizeRecurring(u2.subscriptions.find(s => s.id === 'rec_z'));
    expect(amountOnDate(restoredP, '2026-12-16')).toBe(56.5);
    expect(restoredZ.paused).toBe(true);

    // Subsequent pass must respect the dismissal fingerprints set by Undo.
    const replay = runLiveSubscriptionPass({
      subscriptions: u2.subscriptions,
      expenses: u2.expenses,
      bankData,
      subscriptionLog: u2.subscriptionLog,
      now: NOW,
    });
    expect(replay.newLogs.some(l => l.subId === 'rec_p' && l.kind === 'price-change')).toBe(false);
    expect(replay.newLogs.some(l => l.subId === 'rec_z' && l.kind === 'resume')).toBe(false);
  });
});

describe('findAutoAttachableSubscriptionReceipts', () => {
  it('only picks exact-amount receipts from a learned sender targeting an auto subscription', () => {
    const subs = [
      freedomSub({ id: 'rec_auto', desc: 'Adobe', vendor: 'Adobe', receiptSenders: ['billing@adobe.com'], amount: 30.5, startDate: '2026-09-01', lastInjected: '2026-11' }),
      freedomSub({ id: 'rec_alert', desc: 'Google One', vendor: 'Google', receiptSenders: ['googleplay-noreply@google.com'], amount: 13.99, monitorMode: 'alert', startDate: '2026-09-01', lastInjected: '2026-11' }),
    ];
    const expenses = [
      { id: 601, recurringId: 'rec_auto', recurringPeriod: '2026-11', amount: 30.5, currency: 'CAD', date: '2026-11-01', receipt: '' },
      { id: 602, recurringId: 'rec_alert', recurringPeriod: '2026-11', amount: 13.99, currency: 'CAD', date: '2026-11-01', receipt: '' },
    ];
    const drafts = [
      { msgId: 'm_good', emailFrom: 'Billing <billing@adobe.com>', vendor: 'Adobe', amount: 30.5, currency: 'CAD', date: '2026-11-01', _fromSweep: true },
      { msgId: 'm_unknown', emailFrom: 'random@othervendor.com', vendor: 'Adobe', amount: 30.5, currency: 'CAD', date: '2026-11-01', _fromSweep: true },
      { msgId: 'm_diff', emailFrom: 'billing@adobe.com', vendor: 'Adobe', amount: 44.0, currency: 'CAD', date: '2026-11-01', _fromSweep: true },
      { msgId: 'm_alert', emailFrom: 'googleplay-noreply@google.com', vendor: 'Google', amount: 13.99, currency: 'CAD', date: '2026-11-01', _fromSweep: true },
    ];

    const hits = findAutoAttachableSubscriptionReceipts({ receiptDrafts: drafts, subscriptions: subs, expenses });
    expect(hits.map(h => h.draft.msgId)).toEqual(['m_good']);
  });
});

describe('dedupeSubscriptionLog & non-repeating live pass guards', () => {
  it('collapses duplicate non-undone fingerprint entries, preserves acknowledged state, and keeps undone entries intact', async () => {
    const { dedupeSubscriptionLog } = await import('../src/lib/subscription-monitor.js');
    const entries = [
      { id: 'log1', subId: 's1', kind: 'month-amount', fingerprint: 's1|2026-11|29.94', at: 100, acknowledged: false, msg: 'First' },
      { id: 'log2', subId: 's1', kind: 'month-amount', fingerprint: 's1|2026-11|29.94', at: 200, acknowledged: true, msg: 'Second' },
      { id: 'log3', subId: 's1', kind: 'month-amount', fingerprint: 's1|2026-11|29.94', at: 150, undone: true, msg: 'Undone earlier' },
      { id: 'log4', subId: 's2', kind: 'month-amount', fingerprint: 's2|2026-11|49.72', at: 250, acknowledged: false, msg: 'Other' },
    ];
    const deduped = dedupeSubscriptionLog(entries);
    expect(deduped).toHaveLength(3);
    const active = deduped.filter(e => !e.undone);
    expect(active).toHaveLength(2);
    const collapsed = active.find(e => e.fingerprint === 's1|2026-11|29.94');
    expect(collapsed.acknowledged).toBe(true);
    expect(deduped.some(e => e.id === 'log3' && e.undone)).toBe(true);
  });

  it('skips duplicate bank copies, respects answered business lines, and avoids duplicate logs when repairing unlinked rows', async () => {
    const { runLiveSubscriptionPass } = await import('../src/lib/subscription-monitor.js');
    const sub = {
      id: 'sub_ins',
      desc: 'Apartment Insurance',
      vendor: 'Duuo',
      bankMatch: 'duuo',
      amount: 26,
      currency: 'CAD',
      frequency: 'monthly',
      billingDay: 1,
      startDate: '2026-09-01',
      lastInjected: '2026-11',
      monitorMode: 'auto',
      paused: false,
      endedAt: '',
    };
    const expenses = [
      { id: 801, recurringId: 'sub_ins', recurringPeriod: '2026-11', date: '2026-11-01', desc: 'Apartment Insurance', amount: 26, currency: 'CAD', cat: 'Insurance' },
    ];
    const primaryLine = { id: 'plaid:ins_1', source: 'plaid', date: '2026-11-01', description: 'DUUO INSURANCE', amount: 29.94, currency: 'CAD' };
    const dupCopyLine = { id: 'csv:ins_1', source: 'file:nov.csv', date: '2026-11-01', description: 'DUUO INSURANCE', amount: 29.94, currency: 'CAD' };
    const pass1 = runLiveSubscriptionPass({
      subscriptions: [sub],
      expenses,
      bankData: {
        lines: [primaryLine, dupCopyLine],
        answers: {},
        links: {},
      },
      subscriptionLog: [
        { id: 'existing', subId: 'sub_ins', kind: 'charge-amount', fingerprint: 'charge:2026-11:plaid:ins_1', at: 1000 },
      ],
      now: new Date('2026-11-15T12:00:00Z'),
    });
    expect(pass1.expenses.find(e => e.id === 801).amount).toBe(29.94);
    expect(pass1.expenses.find(e => e.id === 801).bankLine).toBe('plaid:ins_1');
    expect(pass1.subscriptionLog.filter(l => !l.undone && l.fingerprint === 'charge:2026-11:plaid:ins_1')).toHaveLength(1);
    expect(pass1.newLogs).toHaveLength(0);

    // Explicitly answered 'business' line is never matched or adjusted as a subscription charge
    const pass2 = runLiveSubscriptionPass({
      subscriptions: [{ ...sub, id: 'sub_net', desc: 'Internet', bankMatch: 'rogers', amount: 56.61, startDate: '2026-11-01' }],
      expenses: [{ id: 802, recurringId: 'sub_net', recurringPeriod: '2026-11', date: '2026-11-02', desc: 'Internet', amount: 56.61, currency: 'CAD', cat: 'Utilities' }],
      bankData: {
        lines: [{ id: 'b_biz', source: 'plaid', date: '2026-11-02', description: 'ROGERS CABLE', amount: 49.72, currency: 'CAD' }],
        answers: { b_biz: { as: 'business', cat: 'Utilities', at: 500 } },
        links: {},
      },
      now: new Date('2026-11-15T12:00:00Z'),
    });
    expect(pass2.linkedBankCount).toBe(0);
    expect(pass2.newLogs).toHaveLength(0);
    expect(pass2.pendingSuggestions).toHaveLength(0);
    expect(pass2.expenses.find(e => e.id === 802).amount).toBe(56.61);
  });
});
