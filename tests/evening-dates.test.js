import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SRC = path.resolve(import.meta.dirname, '../src');

describe('today is the day on the shop’s own clock', () => {
  it('stays on 31 December at 8 in the evening in Toronto', () => {
    const lib = f => JSON.stringify(path.join(SRC, f));
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', `
      const evening = Date.parse('2027-01-01T01:00:00Z');
      const RealDate = Date;
      globalThis.Date = class extends RealDate { constructor(...a) { a.length ? super(...a) : super(evening); } static now() { return evening; } };
      const { planReview } = await import(${lib('lib/bank-brain.js')});
      const { buildWebsiteInvoice } = await import(${lib('lib/website-invoice.js')});
      const { localDay } = await import(${lib('lib/calendar-day.js')});
      const line = { id: 'a', date: '2026-12-26', description: 'STAPLES', amount: 12 };
      const plan = planReview([{ line }], {});
      const same = planReview([{ line }], { today: '2026-12-31' });
      console.log(JSON.stringify({ day: localDay(), plan: JSON.stringify(plan) === JSON.stringify(same), built: typeof buildWebsiteInvoice }));
    `], { env: { ...process.env, TZ: 'America/Toronto' }, encoding: 'utf8' });
    expect(JSON.parse(out)).toEqual({ day: '2026-12-31', plan: true, built: 'function' });
  });

  it('is never read off the UTC clock, which is tomorrow on a Canadian evening', () => {
    const utcToday = /new Date\(\)\.toISOString\(\)\.(?:slice\(0, ?(?:7|10)\)|split\('T'\)\[0\])/;
    const bad = fs.readdirSync(SRC, { recursive: true }).map(String).filter(f => f.endsWith('.js') && utcToday.test(fs.readFileSync(path.join(SRC, f), 'utf8')));
    expect(bad).toEqual([]);
  });
});
