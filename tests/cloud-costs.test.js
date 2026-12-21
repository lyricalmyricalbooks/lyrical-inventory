import { describe, expect, it } from 'vitest';
import { costMoney, monthName, costsView, costsRowStatus } from '../src/lib/cloud-costs.js';

const project = (id, name, billed, items = [], note = '') => ({ id, name, note, billed, credits: 0, items });
const summary = {
  version: 1, exportedAt: '2026-12-05T10:00:00Z', status: 'ok', currency: 'CAD', updatedAt: '2026-12-05T11:10:00Z',
  months: [
    { month: '2026-12', current: true, billed: 162, credits: 40, forecast: 410, projects: [project('lmb-test-shop', 'Test shop', 162, [{ label: 'Running code', amount: 162 }])] },
    { month: '2026-11', current: false, billed: 1032, credits: 991, forecast: null, projects: [
      project('lmb-platform-prod', 'Colophon platform', 470, [{ label: 'Timers that wake jobs up', amount: 246 }, { label: 'Reading the database', amount: 174 }]),
      project('lmb-test-shop', 'Test shop', 388, [{ label: 'Running code', amount: 188 }]),
      project('lyricalmyrical-web-v2', 'Your website', 170, [{ label: 'Timers that wake jobs up', amount: 87 }]),
      project('ecommerce-shops-514319', 'Colophon shops', 4, [], 'Where paying shops will live'),
      project('lyricalmyrical-37c46', 'This stockroom app', 0),
    ] },
  ],
};

describe('cloud costs screen', () => {
  it('writes money and months plainly', () => {
    expect(costMoney(1032)).toBe('CA$10.32');
    expect(costMoney(5, 'USD')).toBe('US$0.05');
    expect(monthName('2026-11')).toBe('November 2026');
    expect(monthName('2026-11', { short: true })).toBe('Nov 2026');
    expect(monthName('nope')).toBe('');
  });

  it('opens on the last finished month, with this month alongside', () => {
    const v = costsView(summary, { now: new Date('2026-12-05T15:00:00Z') });
    expect(v.state).toBe('ready');
    expect(v.month).toBe('2026-11');
    expect(v.tiles.map((t) => [t.label, t.value])).toEqual([['Billed for November', 'CA$10.32'], ['December so far', 'CA$1.62']]);
    expect(v.tiles[0].note).toContain('CA$9.91');
    expect(v.tiles[1].note).toBe('Expected for the month: about CA$4.10');
    expect(v.rows.map((r) => [r.name, r.amount, r.share])).toEqual([
      ['Colophon platform', 'CA$4.70', '46%'], ['Test shop', 'CA$3.88', '38%'], ['Your website', 'CA$1.70', '16%'],
      ['Colophon shops', 'CA$0.04', 'under 1%'], ['This stockroom app', 'CA$0.00', 'free'],
    ]);
    expect(v.rows[0].sub).toBe('Mostly: timers that wake jobs up');
    expect(v.rows[3].sub).toBe('Where paying shops will live');
    expect(v.rows[4].sub).toBe("Inside Google's free allowance");
    expect(v.rows[0].width).toBe(100);
    expect(v.rows[4].width).toBe(0);
    expect(v.options.map((o) => o.label)).toEqual(['December 2026 (so far)', 'November 2026']);
    expect(v.upToDate).toBe(true);
    expect(v.problem).toBe('');
  });

  it('shows this month with its forecast when chosen', () => {
    const v = costsView(summary, { month: '2026-12' });
    expect(v.tiles.map((t) => [t.label, t.value])).toEqual([['December so far', 'CA$1.62'], ['Expected for the month', 'about CA$4.10']]);
    expect(v.rowLabel).toBe('December 2026 so far, before tax');
  });

  it('has a state for before the export, while waiting, and a failed morning', () => {
    expect(costsView(null).state).toBe('empty');
    expect(costsView({ status: 'waiting' }).state).toBe('waiting');
    expect(costsView({ status: 'error', months: [] }).state).toBe('error');
    const stale = costsView({ ...summary, status: 'error' });
    expect(stale.state).toBe('ready');
    expect(stale.problem).toContain('tries again tomorrow morning');
    expect(stale.upToDate).toBe(false);
  });

  it('puts last month\'s total on the All settings row', () => {
    expect(costsRowStatus(summary).status).toBe('CA$10.32 in Nov');
    expect(costsRowStatus({ status: 'waiting' }).status).toBe('Waiting for Google');
    expect(costsRowStatus(null).status).toBe('Open');
  });
});

it('only confirms freshness when both the read and the export are recent', () => {
  const now = new Date('2026-12-05T15:00:00Z');
  for (const exportedAt of [undefined, 'invalid', '2026-12-02T00:00:00Z']) {
    expect(costsView({ ...summary, exportedAt }, { now }).upToDate).toBe(false);
  }
  expect(costsView(summary, { now: new Date('2026-12-07') }).upToDate).toBe(false);
  expect(costsView({ ...summary, exportedAt: String(now.getTime() / 1000) }, { now }).upToDate).toBe(true);
});

it('distinguishes small charges and refunds from free projects', () => {
  const projects = [{ billed: 0, subCent: true }, { billed: -2 }, { billed: 6 }];
  const view = costsView({ ...summary, months: [{ month: '2026-12', projects, billed: 4 }] });
  expect(view.rows[0].amount).toBe('< CA$0.01');
  expect(view.rows[1].sub).toBe('Net credit');
  expect(view.rows[2].share).toBe('100%');
});
