// Reliability round 4: the reports the app files when a screen breaks are read
// back in Settings, trimmed after 60 days, and a weekly run watches the calendar.
import { describe, it, expect } from 'vitest';
import { PROBLEM_WINDOW_MS, problemMeta, problemsHtml, pruneDue, screenName, summarizeProblems } from '../src/lib/problem-report.js';
import { NODE_EOL, firebaseFinding, nodeFinding, pinnedFirebase } from '../scripts/check-staleness.mjs';

const NOW = Date.parse('2026-12-04T17:00:00Z');
const H = 60 * 60 * 1000;

describe('Problems this week', () => {
  const rows = [
    { kind: 'submit-expense-failed', message: 'permission-denied', tab: 'tab-expenses', ua: 'phone', ts: NOW - 2 * H },
    { kind: 'batch-expense-submit-failed', message: 'permission-denied', tab: 'tab-receipts', ua: 'laptop', ts: NOW - 30 * H },
    { kind: 'error', message: "Cannot read properties of undefined (reading 'qty')", tab: 'tab-pos', role: 'author', ua: 'phone', ts: NOW - 5 * H },
    { kind: 'error', message: 'old', tab: 'tab-pos', ts: NOW - PROBLEM_WINDOW_MS - 1 },
    null, 'junk',
  ];

  it('groups the week’s reports by problem, most frequent first, in plain words', () => {
    const list = summarizeProblems(rows, NOW);
    expect(list.map(p => [p.title, p.count])).toEqual([
      ['An expense didn’t save', 2],
      ['A screen ran into an error', 1],
    ]);
    expect(list[0].screens).toEqual(['Expenses', 'Receipts']);
    expect(list[0].devices).toBe(2);
  });

  it('says how often, where, for whom and when last', () => {
    const [expense, crash] = summarizeProblems(rows, NOW);
    expect(problemMeta(expense, NOW)).toBe('2 times · on Expenses and Receipts · last 2 hrs ago');
    expect(problemMeta(crash, NOW)).toBe('Once · on Event POS · for an author · last 5 hrs ago');
  });

  it('shows all clear, a list, or that it couldn’t load', () => {
    expect(problemsHtml([], NOW)).toMatch(/Nothing went wrong in the app this week/);
    expect(problemsHtml(null, NOW)).toMatch(/Couldn’t load/);
    const html = problemsHtml(summarizeProblems([{ kind: 'render', message: '<b>x</b>', ts: NOW }], NOW), NOW);
    expect(html).toMatch(/A screen couldn’t be drawn/);
    expect(html).not.toMatch(/<b>x<\/b>/);
  });

  it('names screens it knows and leaves the rest out', () => {
    expect(screenName('tab-taxcenter')).toBe('Tax Centre');
    expect(screenName('tab-mystery')).toBe('');
    expect(screenName(undefined)).toBe('');
  });

  it('trims old reports at most once a day per device', () => {
    const mem = {};
    const store = { getItem: k => mem[k] ?? null, setItem: (k, v) => { mem[k] = v; } };
    expect(pruneDue(store, NOW)).toBe(true);
    expect(pruneDue(store, NOW + H)).toBe(false);
    expect(pruneDue(store, NOW + 25 * H)).toBe(true);
    expect(pruneDue({ getItem: () => { throw new Error('blocked'); } }, NOW)).toBe(false);
  });
});

describe('the weekly calendar check', () => {
  it('warns about Node six months before its end of support, and after', () => {
    expect(nodeFinding(24, new Date('2026-12-04'))).toBe('');
    expect(nodeFinding(22, new Date('2026-12-04'))).toMatch(/goes out of support on 2027-04-30, in 147 days/);
    expect(nodeFinding(22, new Date('2027-05-01'))).toMatch(/went out of support/);
    expect(nodeFinding(99)).toMatch(/isn't in this script's support table/);
    expect(Object.keys(NODE_EOL).length).toBeGreaterThan(2);
  });

  it('notices when the Firebase SDK on the CDN is a major version behind', () => {
    const pinned = pinnedFirebase('import x from "https://www.gstatic.com/firebasejs/12.19.0/firebase-app.js";');
    expect(pinned).toEqual({ major: 12, version: '12.19.0' });
    expect(firebaseFinding(pinned, '12.20.1')).toBe('');
    expect(firebaseFinding(pinned, '13.4.0')).toMatch(/13\.4\.0 is out/);
    expect(firebaseFinding(null, '13.0.0')).toBe('');
  });
});
