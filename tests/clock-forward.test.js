// Reliability round 7: "works a year from now". Runs the parts of the app that
// reason about dates with the clock wound forward, across New Year, the tax
// year, a leap day and several years ahead, with a year of activity behind
// them. Nothing here can be checked by using the app today.
import { describe, it, expect } from 'vitest';
import { readDate } from '../src/lib/quick-log.js';
import { recurringDueCharges, chargesBetween, nextRecurringDate } from '../src/lib/recurring.js';
import { feeSweepFromYear, isYearEndDay, startOfYear, yearOf } from '../src/lib/stripe-fee-schedule.js';
import { localDay, localDayPlus } from '../src/lib/calendar-day.js';

const at = (iso) => new Date(`${iso}T12:00:00`);

describe('over New Year', () => {
  it('reads "December 30" said on January 2 as last year, not a day in the future', () => {
    expect(readDate('sold two on December 30', '2027-01-02')).toBe('2026-12-30');
    expect(readDate('yesterday', '2027-01-01')).toBe('2026-12-31');
    expect(readDate('last friday', '2027-01-02')).toBe('2027-01-01');
    expect(readDate('on Thursday', '2027-01-02')).toBe('2026-12-31');
  });

  it('counts calendar days across the year end', () => {
    expect(localDayPlus(1, at('2026-12-31'))).toBe('2027-01-01');
    expect(localDayPlus(-1, at('2027-01-01'))).toBe('2026-12-31');
    expect(localDay(at('2027-01-01').getTime())).toBe('2027-01-01');
  });

  it('closes last year’s Stripe fees on the first run of the new year', () => {
    const lastRun = at('2026-12-20').getTime();
    expect(feeSweepFromYear({ lastRunAt: lastRun, now: at('2027-01-03').getTime() })).toBe(2026);
    expect(feeSweepFromYear({ lastRunAt: at('2027-01-03').getTime(), now: at('2027-01-17').getTime() })).toBe(2027);
    expect(isYearEndDay(new Date('2026-12-31T15:00:00'))).toBe(true);
    expect(yearOf(startOfYear(2027))).toBe(2027);
  });
});

describe('a year of monthly bills', () => {
  const sub = { id: 's', desc: 'Web host', amount: 12, frequency: 'monthly', startDate: '2026-01-15', lastInjected: '' };

  it('posts every month of the year and then the January after, each once', () => {
    const due = recurringDueCharges(sub, at('2027-01-20'));
    expect(due).toHaveLength(13);
    expect(due[0].date).toBe('2026-01-15');
    expect(due.at(-1).date).toBe('2027-01-15');
    expect(new Set(due.map(d => d.monthKey)).size).toBe(13);
  });

  it('carries on from where it stopped after New Year', () => {
    const due = recurringDueCharges({ ...sub, lastInjected: '2026-12' }, at('2027-02-16'));
    expect(due.map(d => d.date)).toEqual(['2027-01-15', '2027-02-15']);
  });

  it('counts the charges inside a range that spans two tax years', () => {
    expect(chargesBetween(sub, '2026-12-01', '2027-01-31')).toHaveLength(2);
  });

  it('keeps a month-end bill on the last day of short months and a leap February', () => {
    const monthEnd = { ...sub, startDate: '2027-01-31' };
    const dates = recurringDueCharges(monthEnd, at('2028-03-31')).map(d => d.date);
    expect(dates).toContain('2027-02-28');
    expect(dates).toContain('2028-02-29');
    expect(dates.at(-1)).toBe('2028-03-31');
  });

  it('still answers years ahead', () => {
    const yearly = { ...sub, frequency: 'annual', startDate: '2026-02-01' };
    const next = nextRecurringDate(yearly, at('2030-06-01'));
    expect(String(next)).toMatch(/^2031-02-01/);
  });
});

describe('the start-of-year check-up', () => {
  it('is on the To-do list through January only, once per year', async () => {
    const { buildAttentionSignals } = await import('../src/lib/attention-signals.js');
    const find = (today) => buildAttentionSignals({ today, sheets: { connected: true } }).signals.find(s => s.id.startsWith('setup-new-year:'));
    expect(find('2027-01-01')).toMatchObject({ id: 'setup-new-year:2027', label: 'Start-of-year check-up for 2027' });
    expect(find('2027-01-01').detail).toMatch(/2026’s books/);
    expect(find('2027-01-31').items).toHaveLength(4);
    expect(find('2027-02-01')).toBeUndefined();
    expect(find('2026-12-31')).toBeUndefined();
    expect(find('2028-01-15').id).toBe('setup-new-year:2028');
  });
});
