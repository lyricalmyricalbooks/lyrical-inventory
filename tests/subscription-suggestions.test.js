import { describe, it, expect } from 'vitest';
import {
  buildSubscriptionSuggestions,
  collectSubscriptionEvidence,
  detectCadence,
  detectDayShift,
  detectPriceChange,
  detectPriceDrift,
  detectResume,
  detectStop,
  detectUntrackedSeries,
} from '../src/lib/subscription-suggestions.js';
import { normalizeRecurring } from '../src/lib/recurring.js';

const NOW = new Date(2026, 11, 6, 12, 0, 0); // 2026-12-06 local

function sub(overrides = {}) {
  return {
    id: 'rec_phone',
    desc: 'Phone Bill',
    vendor: 'Freedom mobile',
    cat: 'Home Office',
    currency: 'CAD',
    amount: 56.5,
    startDate: '2026-06-16',
    endDate: '',
    frequency: 'monthly',
    paused: false,
    lastInjected: '2026-11',
    bankMatch: 'freedom mobile',
    rateChanges: [],
    ...overrides,
  };
}

function bankLine(overrides = {}) {
  return {
    id: `bl_${Math.random().toString(36).slice(2, 8)}`,
    date: '2026-11-16',
    description: 'FREEDOM MOBILE',
    amount: 56.5,
    currency: 'CAD',
    source: 'td-chequing',
    ...overrides,
  };
}

describe('collectSubscriptionEvidence', () => {
  it('merges bank-linked ledger rows, raw Bank Check lines, and receipts without duplicating periods', () => {
    const s = sub();
    const expenses = [
      { id: 'e1', recurringId: 'rec_phone', recurringPeriod: '2026-10', date: '2026-10-16', amount: 56.5, currency: 'CAD', bankLine: 'bl_oct', bankDate: '2026-10-16', bankAmount: 56.5 },
      { id: 'e2', recurringId: 'rec_phone', recurringPeriod: '2026-11', date: '2026-11-16', amount: 56.5, currency: 'CAD', receiptDate: '2026-11-16', receiptAmount: 59.99, receiptCurrency: 'CAD' },
    ];
    const bankData = {
      lines: [
        bankLine({ id: 'bl_oct', date: '2026-10-16', amount: 56.5 }),
        bankLine({ id: 'bl_nov', date: '2026-11-17', amount: 61.0 }),
      ],
      answers: {},
      links: {},
    };
    const ev = collectSubscriptionEvidence(s, { expenses, bankData, now: NOW });
    expect(ev.observations).toHaveLength(2);
    expect(ev.observations[0].source).toBe('bank');
    // Bank observation replaces receipt observation for the same 2026-11 period
    expect(ev.observations[1].source).toBe('bank');
    expect(ev.observations[1].amount).toBe(61.0);
    expect(ev.latestBankDate).toBe('2026-11-17');
  });

  it('ignores bank lines explicitly marked personal, transfer, cash, or nomatch', () => {
    const s = sub();
    const bankData = {
      lines: [
        bankLine({ id: 'b1', date: '2026-10-16', amount: 65 }),
        bankLine({ id: 'b2', date: '2026-11-16', amount: 65 }),
      ],
      answers: { b1: { as: 'personal', at: 1 } },
      links: { b2: 'nomatch' },
    };
    const ev = collectSubscriptionEvidence(s, { bankData, now: NOW });
    expect(ev.observations).toHaveLength(0);
  });
});

describe('detectPriceChange & detectPriceDrift', () => {
  it('suggests a price update after 2 consecutive consistent monthly bank charges at a new price', () => {
    const s = normalizeRecurring(sub());
    const bankData = {
      lines: [
        bankLine({ id: 'b1', date: '2026-10-16', amount: 62.0 }),
        bankLine({ id: 'b2', date: '2026-11-16', amount: 62.0 }),
      ],
    };
    const ev = collectSubscriptionEvidence(s, { bankData, now: NOW });
    const sug = detectPriceChange(ev, NOW);
    expect(sug).not.toBeNull();
    expect(sug.kind).toBe('price-change');
    expect(sug.payload.newAmount).toBe(62);
    expect(sug.fingerprint).toBe('price:62.00');
  });

  it('ignores a single one-off spike on a monthly subscription', () => {
    const s = normalizeRecurring(sub());
    const bankData = {
      lines: [
        bankLine({ id: 'b1', date: '2026-10-16', amount: 56.5 }),
        bankLine({ id: 'b2', date: '2026-11-16', amount: 88.0 }),
      ],
    };
    const ev = collectSubscriptionEvidence(s, { bankData, now: NOW });
    expect(detectPriceChange(ev, NOW)).toBeNull();
  });

  it('triggers after 1 renewal at a new price for annual/quarterly subscriptions', () => {
    const s = normalizeRecurring(sub({ id: 'rec_yr', desc: 'Domain', vendor: 'Namecheap', bankMatch: 'namecheap', frequency: 'annual', amount: 20, startDate: '2025-11-01', lastInjected: '2026-11' }));
    const bankData = {
      lines: [bankLine({ id: 'b1', date: '2026-11-01', description: 'NAMECHEAP', amount: 24.5 })],
    };
    const ev = collectSubscriptionEvidence(s, { bankData, now: NOW });
    const sug = detectPriceChange(ev, NOW);
    expect(sug?.kind).toBe('price-change');
    expect(sug?.payload.newAmount).toBe(24.5);
  });

  it('suppresses price suggestion when a matching future rateChange is already scheduled', () => {
    const s = normalizeRecurring(sub({
      rateChanges: [{ effectiveFrom: '2026-12-16', amount: 62, note: 'Already entered' }],
    }));
    const bankData = {
      lines: [
        bankLine({ id: 'b1', date: '2026-10-16', amount: 62 }),
        bankLine({ id: 'b2', date: '2026-11-16', amount: 62 }),
      ],
    };
    const ev = collectSubscriptionEvidence(s, { bankData, now: NOW });
    expect(detectPriceChange(ev, NOW)).toBeNull();
  });

  it('ignores charges in a different currency', () => {
    const s = normalizeRecurring(sub({ currency: 'CAD', amount: 56.5 }));
    const bankData = {
      lines: [
        bankLine({ id: 'b1', date: '2026-10-16', amount: 42, currency: 'USD' }),
        bankLine({ id: 'b2', date: '2026-11-16', amount: 42, currency: 'USD' }),
      ],
    };
    const ev = collectSubscriptionEvidence(s, { bankData, now: NOW });
    expect(detectPriceChange(ev, NOW)).toBeNull();
  });

  it('detects sustained variable drift over 3 consecutive charges on the same side', () => {
    const s = normalizeRecurring(sub({ amount: 50 }));
    const bankData = {
      lines: [
        bankLine({ id: 'b1', date: '2026-09-16', amount: 56.0 }),
        bankLine({ id: 'b2', date: '2026-10-16', amount: 59.0 }),
        bankLine({ id: 'b3', date: '2026-11-16', amount: 63.0 }),
      ],
    };
    const ev = collectSubscriptionEvidence(s, { bankData, now: NOW });
    expect(detectPriceChange(ev, NOW)).toBeNull();
    const drift = detectPriceDrift(ev, NOW);
    expect(drift?.kind).toBe('price-drift');
    expect(drift?.payload.newAmount).toBe(59);
  });
});

describe('detectStop', () => {
  it('suggests pausing when 2 consecutive monthly periods are missed and fresh bank statements cover past the window', () => {
    const s = normalizeRecurring(sub({ startDate: '2026-06-16', lastInjected: '2026-11' }));
    const bankData = {
      lines: [
        bankLine({ id: 'b1', date: '2026-09-16', amount: 56.5 }),
        // Latest bank statement is Dec 5, which is > 15 days past Nov 16 (and Oct 16)
        bankLine({ id: 'other', date: '2026-12-05', description: 'COFFEE SHOP', amount: 5.0 }),
      ],
    };
    const ev = collectSubscriptionEvidence(s, { bankData, now: NOW });
    const stop = detectStop(ev, NOW);
    expect(stop?.kind).toBe('stop');
    expect(stop?.payload.missedCount).toBe(2);
    expect(stop?.payload.lastConfirmedDate).toBe('2026-09-16');
  });

  it('does NOT suggest stopping when bank statements are stale (not past the billing window)', () => {
    const s = normalizeRecurring(sub({ startDate: '2026-06-16', lastInjected: '2026-11' }));
    const bankData = {
      lines: [
        bankLine({ id: 'b1', date: '2026-09-16', amount: 56.5 }),
        // Latest statement is Oct 20 — doesn't even cover Nov 16 + 15 days
        bankLine({ id: 'other', date: '2026-10-20', description: 'COFFEE SHOP', amount: 5.0 }),
      ],
    };
    const ev = collectSubscriptionEvidence(s, { bankData, now: NOW });
    expect(detectStop(ev, NOW)).toBeNull();
  });

  it('falls back to receipt-silence when there is no bank trail and 3 recent posted charges lack receipts after 3 receipted ones', () => {
    const s = normalizeRecurring(sub({ bankMatch: '', startDate: '2026-06-16', lastInjected: '2026-11' }));
    const expenses = [
      { id: '1', recurringId: 'rec_phone', date: '2026-06-16', amount: 56.5, receipt: 'r1.pdf', receiptDate: '2026-06-16', receiptAmount: 56.5 },
      { id: '2', recurringId: 'rec_phone', date: '2026-07-16', amount: 56.5, receipt: 'r2.pdf', receiptDate: '2026-07-16', receiptAmount: 56.5 },
      { id: '3', recurringId: 'rec_phone', date: '2026-08-16', amount: 56.5, receipt: 'r3.pdf', receiptDate: '2026-08-16', receiptAmount: 56.5 },
      { id: '4', recurringId: 'rec_phone', date: '2026-09-16', amount: 56.5 },
      { id: '5', recurringId: 'rec_phone', date: '2026-10-16', amount: 56.5 },
      { id: '6', recurringId: 'rec_phone', date: '2026-11-16', amount: 56.5 },
    ];
    const ev = collectSubscriptionEvidence(s, { expenses, bankData: null, now: NOW });
    const stop = detectStop(ev, NOW);
    expect(stop?.kind).toBe('stop');
    expect(stop?.payload.reason).toBe('receipts');
  });
});

describe('detectResume', () => {
  it('flags a paused subscription that was charged in the bank after its last posted period', () => {
    const s = normalizeRecurring(sub({
      id: 'rec_bc',
      desc: 'Big Cartel Website',
      vendor: 'Big Cartel',
      bankMatch: 'big cartel',
      currency: 'USD',
      amount: 15,
      startDate: '2026-01-05',
      lastInjected: '2026-10',
      paused: true,
    }));
    const bankData = {
      lines: [
        bankLine({ id: 'bc1', date: '2026-11-18', description: 'BIG CARTEL', amount: 15, currency: 'USD' }),
      ],
    };
    const ev = collectSubscriptionEvidence(s, { bankData, now: NOW });
    const resume = detectResume(ev, NOW);
    expect(resume?.kind).toBe('resume');
    expect(resume?.pillTone).toBe('red');
    expect(resume?.payload.observedDate).toBe('2026-11-18');
  });

  it('does not flag charges that occurred before the subscription ended', () => {
    const s = normalizeRecurring(sub({
      endDate: '2026-10-31',
      lastInjected: '2026-10',
    }));
    const bankData = {
      lines: [bankLine({ id: 'b1', date: '2026-10-16', amount: 56.5 })],
    };
    const ev = collectSubscriptionEvidence(s, { bankData, now: NOW });
    expect(detectResume(ev, NOW)).toBeNull();
  });
});

describe('detectCadence & detectDayShift', () => {
  it('detects annual billing when a monthly subscription is charged ~12x', () => {
    const s = normalizeRecurring(sub({ amount: 10, frequency: 'monthly' }));
    const bankData = {
      lines: [bankLine({ id: 'b1', date: '2026-11-16', amount: 118 })],
    };
    const ev = collectSubscriptionEvidence(s, { bankData, now: NOW });
    const cad = detectCadence(ev, NOW);
    expect(cad?.kind).toBe('cadence');
    expect(cad?.payload.suggestedFrequency).toBe('annual');
  });

  it('detects a forward billing day shift from bank dates and enables one-click apply', () => {
    const s = normalizeRecurring(sub({ startDate: '2026-06-05', lastInjected: '2026-11' }));
    const bankData = {
      lines: [
        bankLine({ id: 'b1', date: '2026-10-16', amount: 56.5 }),
        bankLine({ id: 'b2', date: '2026-11-16', amount: 56.5 }),
      ],
    };
    const ev = collectSubscriptionEvidence(s, { bankData, now: NOW });
    const shift = detectDayShift(ev, NOW);
    expect(shift?.kind).toBe('day-shift');
    expect(shift?.payload.day).toBe(16);
    expect(shift?.payload.canAutoApply).toBe(true);
    expect(shift?.payload.nextDate).toBe('2026-12-16');
  });

  it('detects a backward billing day shift safely without auto-applying', () => {
    const s = normalizeRecurring(sub({ startDate: '2026-06-20', lastInjected: '2026-11' }));
    const bankData = {
      lines: [
        bankLine({ id: 'b1', date: '2026-10-05', amount: 56.5 }),
        bankLine({ id: 'b2', date: '2026-11-05', amount: 56.5 }),
      ],
    };
    const ev = collectSubscriptionEvidence(s, { bankData, now: NOW });
    const shift = detectDayShift(ev, NOW);
    expect(shift?.kind).toBe('day-shift');
    expect(shift?.payload.day).toBe(5);
    expect(shift?.payload.canAutoApply).toBe(false);
  });

  it('respects legacy dayHintDismissed', () => {
    const s = normalizeRecurring(sub({ startDate: '2026-06-05', lastInjected: '2026-11', dayHintDismissed: 16 }));
    const bankData = {
      lines: [
        bankLine({ id: 'b1', date: '2026-10-16', amount: 56.5 }),
        bankLine({ id: 'b2', date: '2026-11-16', amount: 56.5 }),
      ],
    };
    const ev = collectSubscriptionEvidence(s, { bankData, now: NOW });
    expect(detectDayShift(ev, NOW)).toBeNull();
  });
});

describe('detectUntrackedSeries', () => {
  it('surfaces active repeating bank bills not tracked as subscriptions, excluding personal/transfer lines', () => {
    const bankData = {
      lines: [
        bankLine({ id: 's1', date: '2026-10-03', description: 'SPOTIFY CANADA', amount: 11.99 }),
        bankLine({ id: 's2', date: '2026-11-03', description: 'SPOTIFY CANADA', amount: 11.99 }),
        bankLine({ id: 's3', date: '2026-12-03', description: 'SPOTIFY CANADA', amount: 11.99 }),
        bankLine({ id: 'p1', date: '2026-10-04', description: 'GYM CLUB', amount: 40 }),
        bankLine({ id: 'p2', date: '2026-11-04', description: 'GYM CLUB', amount: 40 }),
      ],
      answers: { p1: { as: 'personal', at: 1 }, p2: { as: 'personal', at: 2 } },
      links: {},
    };
    const out = detectUntrackedSeries({ subscriptions: [sub()], bankData, now: NOW });
    expect(out).toHaveLength(1);
    expect(out[0].kind).toBe('new-subscription');
    expect(out[0].title).toBe('Spotify Canada');
  });
});

describe('buildSubscriptionSuggestions', () => {
  it('ranks zombie resume above stop/price/day/new and honors dismissal fingerprints', () => {
    const pausedSub = sub({ id: 'rec_bc', desc: 'Big Cartel', vendor: 'Big Cartel', bankMatch: 'big cartel', amount: 15, currency: 'USD', lastInjected: '2026-10', paused: true });
    const priceSub = sub({ id: 'rec_ph', desc: 'Phone Bill', amount: 50, lastInjected: '2026-11', suggestionDismissals: { 'price:60.00': 12345 } });
    const bankData = {
      lines: [
        bankLine({ id: 'bc1', date: '2026-11-20', description: 'BIG CARTEL', amount: 15, currency: 'USD' }),
        bankLine({ id: 'ph1', date: '2026-10-16', description: 'FREEDOM MOBILE', amount: 60 }),
        bankLine({ id: 'ph2', date: '2026-11-16', description: 'FREEDOM MOBILE', amount: 60 }),
        bankLine({ id: 'sp1', date: '2026-10-02', description: 'GITHUB', amount: 10 }),
        bankLine({ id: 'sp2', date: '2026-11-02', description: 'GITHUB', amount: 10 }),
        bankLine({ id: 'sp3', date: '2026-12-02', description: 'GITHUB', amount: 10 }),
      ],
    };
    const res = buildSubscriptionSuggestions({
      subscriptions: [priceSub, pausedSub],
      expenses: [],
      bankData,
      now: NOW,
    });
    expect(res.suggestions.map(s => s.kind)).toEqual(['resume', 'new-subscription']);
  });

  it('handles empty/null inputs without throwing', () => {
    const res = buildSubscriptionSuggestions();
    expect(res.suggestions).toEqual([]);
    expect(res.bySubId.size).toBe(0);
  });
});
