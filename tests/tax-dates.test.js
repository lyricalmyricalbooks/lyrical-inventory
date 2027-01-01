// Tax dates: only the ones that apply, on the right day, and gone once done.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildAttentionSignals } from '../src/lib/attention-signals.js';
import { dueText, taxDates, taxReminders, taxYear } from '../src/lib/tax-dates.js';
import { loadApp, makeBook } from './helpers/load-app.js';
import { cloud } from '../src/data/cloud.js';

const run = (more) => taxDates({ year: 2026, today: '2027-01-10', stockSaved: true, gst: { registered: 'yes', often: 'year' }, type: 'sole', ...more });
const list = (more) => run(more).filter((d) => !d.own).map((d) => [d.id, d.date]);

describe('which dates apply', () => {
  it('gives a sole proprietor the April and June dates, with a yearly GST/HST return inside them', () => {
    expect(list()).toEqual([['pay:2026', '2027-04-30'], ['file:2026', '2027-06-15']]);
    expect(run().find((d) => d.id === 'pay:2026').name).toContain('GST/HST');
    expect(run({ gst: { registered: 'no' } }).find((d) => d.id === 'pay:2026').name).toBe('Pay your income tax');
  });

  it('gives a corporation its own dates, moved off a weekend', () => {
    expect(list({ type: 'corp' })).toEqual([['pay:2026', '2027-03-01'], ['gst:2026', '2027-03-31'], ['file:2026', '2027-06-30']]);
  });

  it('asks for slips only when there are some', () => {
    expect(list({ slips: { t5: 2, nr4: 1, ask: 0 } }).slice(0, 2)).toEqual([['t5:2026', '2027-03-01'], ['nr4:2026', '2027-03-31']]);
  });

  it('follows monthly and quarterly returns, never those from before registering', () => {
    expect(list({ gst: { registered: 'yes', often: 'month' } }).filter(([id]) => id.startsWith('gst'))).toEqual([['gst:2026-11-01', '2026-12-31'], ['gst:2026-12-01', '2027-02-01']]);
    expect(list({ gst: { registered: 'yes', often: 'quarter', since: '2027-01-01' } }).filter(([id]) => id.startsWith('gst'))).toEqual([]);
  });

  it('asks the open questions first, and leaves out dates it can’t know', () => {
    const r = run({ gst: {}, type: '', slips: { t5: 0, nr4: 0, ask: 1 } });
    expect(r.map((d) => d.id)).toEqual(['stock:2026', 'ask:2026']);
    expect(r[1].name).toBe('Answer 3 questions about your taxes');
  });

  it('turns to the new year in December', () => expect([taxYear('2026-11-30'), taxYear('2026-12-01'), taxYear('2027-01-01')]).toEqual([2025, 2026, 2026]));
});

describe('when it reminds', () => {
  const at = (today, more) => taxReminders(run({ today, ...more }), today).map((d) => [d.id, d.status]);
  it('starts a month ahead, gets louder in the last week, and says when it’s late', () => {
    expect(at('2027-03-30')).toEqual([]);
    expect(at('2027-04-01')).toEqual([['pay:2026', 'info']]);
    expect(at('2027-04-24')).toEqual([['pay:2026', 'warn']]);
    expect(at('2027-05-02')).toEqual([['pay:2026', 'blocked']]);
    expect(at('2027-05-02', { done: { 'pay:2026': '2027-04-20' } })).toEqual([]);
  });
  it('never calls the stock count late, and stops once it’s saved', () => {
    expect(at('2026-12-16', { stockSaved: false })).toEqual([]);
    expect(at('2026-12-20', { stockSaved: false })).toEqual([['stock:2026', 'info']]);
    expect(at('2027-01-05', { stockSaved: false })).toEqual([['stock:2026', 'warn']]);
    expect(at('2027-01-05')).toEqual([]);
  });
  it('says the day in words', () => {
    const d = { date: '2027-04-30' };
    expect([dueText(d, '2027-04-30'), dueText(d, '2027-04-29'), dueText(d, '2027-04-20'), dueText(d, '2027-05-01')]).toEqual(['Due today', 'Due Apr 30, 2027, tomorrow', 'Due Apr 30, 2027, in 10 days', 'It was due Apr 30, 2027']);
  });
  it('gives To-do a line that can be ticked off, unless the app sees it itself', () => {
    const all = buildAttentionSignals({ automation: { taxDates: [{ id: 'pay:2026', name: 'Pay', due: 'Due today', small: 'x', status: 'warn' }, { id: 'stock:2026', name: 'Count', due: 'y', small: 'z', status: 'info', own: true }] } }).signals;
    const [a, b] = ['pay', 'stock'].map((k) => all.find((x) => x.id === `tax-date:${k}:2026`));
    expect(a).toMatchObject({ id: 'tax-date:pay:2026', quick: { kind: 'action', tab: 'tax-done', num: 'pay:2026' }, fix: { kind: 'taxcenter', tab: 'yearend' } });
    expect(b.quick).toBeNull();
  });
});

describe('ticking a date off', () => {
  let app, dates;
  beforeAll(async () => {
    app = await loadApp({ books: [makeBook({ id: 'one', title: 'Book One', currency: 'CA$', listPrice: 21, maxPrint: 100 })] });
    dates = await import('../src/features/tax-dates.js');
  }, 30000);
  beforeEach(() => { delete app.main.TAX_CENTER.taxDone; app.main.TAX_CENTER.gst = { registered: 'no' }; app.main.TAX_CENTER.incomeTax = { type: 'sole' }; });

  it('puts the date back when the save fails, and never says it is done', async () => {
    const save = vi.spyOn(cloud, 'saveSettings').mockResolvedValue(false);
    const said = [];
    const watch = new MutationObserver(() => said.push(document.body.textContent));
    watch.observe(document.body, { childList: true, subtree: true, characterData: true });
    await dates.markTaxDone('pay:2026');
    await Promise.resolve();
    watch.disconnect();
    expect(save).toHaveBeenCalledOnce();
    save.mockRestore();
    expect(app.main.TAX_CENTER.taxDone).toEqual({});
    expect(dates.datesFor(2026).find((d) => d.id === 'pay:2026').done).toBe(false);
    expect(said.some((t) => t.includes('That was not saved'))).toBe(true);
    expect(said.some((t) => t.includes('✓ Done. You can undo it'))).toBe(false);
  });

  it('pressed Done then Undo with neither saved, goes back to not done', async () => {
    const save = vi.spyOn(cloud, 'saveSettings').mockResolvedValue(false);
    await Promise.all([dates.markTaxDone('pay:2026'), dates.markTaxDone('pay:2026', false)]);
    save.mockRestore();
    expect(app.main.TAX_CENTER.taxDone).toEqual({});
  });

  it('remembers the day, and can be put back', async () => {
    const { year, id } = { year: 2026, id: 'pay:2026' };
    await dates.markTaxDone(id);
    expect(app.main.TAX_CENTER.taxDone).toEqual({ [id]: app.main.today() });
    expect(dates.datesFor(year).find((d) => d.id === id).done).toBe(true);
    await dates.markTaxDone(id, false);
    expect(app.main.TAX_CENTER.taxDone).toEqual({});
  });
});
