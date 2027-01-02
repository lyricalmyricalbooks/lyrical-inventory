// @vitest-environment node
// The finished parts (src/lib/parts.js, src/styles/one-parts.css): the two apps share them, and screens stop drawing their own.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as parts from '../src/lib/parts.js';

const root = join(import.meta.dirname, '..');
const read = (f) => readFileSync(join(root, f), 'utf8');
const code = [...readdirSync(join(root, 'src'), { recursive: true }).map((f) => `src/${String(f).replaceAll('\\', '/')}`)
  .filter((f) => f.endsWith('.js') && f !== 'src/lib/parts.js'), 'index.html'].map(read).join('\n');
const times = (what) => (code.match(what) || []).length;

/** What screens still draw by hand. Only ever lower these: a new one comes from src/lib/parts.js. */
const HANDMADE = [
  ['tables (listHtml)', /<table[\s>]/g, 62],
  ['pop-ups (popupHtml)', /class="modal[ "]/g, 58],
  ['empty pages (firstHtml, noneHtml)', /class="[^"]*(?:empty-state|zero-state|sys-empty(?!-row)|-empty)[ "]/g, 37],
];

describe('the shared parts', () => {
  it.each(HANDMADE)('has no new handmade %s', (_, what, most) => {
    expect(times(what), 'draw it with the part named in this test (src/lib/parts.js)').toBeLessThanOrEqual(most);
    expect(times(what), 'fewer now: lower the number in HANDMADE to match').toBe(most);
  });

  it('are the same file in the website admin (change both, then these numbers; its oneStyle.test.ts has them too)', () => {
    const mark = (f) => createHash('sha256').update(read(f)).digest('hex').slice(0, 16);
    expect({ style: mark('src/styles/one-style.css'), parts: mark('src/styles/one-parts.css') }).toEqual({ style: '86d14c69a4da9988', parts: '009dead24d45cb39' });
  });

  it('show typed words as words, never as markup', () => {
    const bad = '<b onclick="x">';
    const all = [
      parts.headHtml({ title: bad, line: bad }), parts.tileHtml({ title: bad, big: bad, unit: bad, note: bad, late: [{ name: bad, amount: bad, late: bad }] }),
      parts.listHtml({ title: bad, rows: [bad], empty: '', columns: [{ head: bad, cell: (r) => r }] }), parts.fieldHtml({ id: 'a', label: bad, hint: bad, value: bad }),
      parts.popupHtml({ id: 'a', title: bad, line: bad, body: '', main: { label: bad } }), parts.firstHtml({ title: bad, line: bad, main: { label: bad } }),
      parts.noneHtml({ title: bad, line: bad, press: { label: bad } }), parts.failedHtml({ title: bad, line: bad, main: { label: bad } }),
      parts.headsHtml({ title: bad, line: bad }), parts.toastHtml({ text: bad }), parts.waitHtml(bad), parts.menuHtml({ id: 'a', items: [{ label: bad }] }),
    ];
    for (const html of all) expect(html).not.toContain(bad);
  });

  it('give a pop-up a name, a way out and one main button, and close before they remove', () => {
    const html = parts.popupHtml({ id: 'rm', title: 'Remove it?', body: '', question: true, cancel: 'Keep it', main: { label: 'Remove', danger: true, press: ['removeStore', 1] } });
    expect(html).toContain('aria-labelledby="rm-title"');
    expect(html.match(/is-main/g)).toHaveLength(1);
    expect(html.indexOf('Keep it')).toBeLessThan(html.indexOf('>Remove<'));
  });

  it('say a failure out loud, and stop a count at its most', () => {
    expect(parts.failedHtml({ title: 'No', line: 'Safe', main: { label: 'Try again' } })).toMatch(/^<div role="alert"/);
    const plus = (value) => parts.fieldHtml({ id: 'n', label: 'Copies', type: 'count', value, max: 14 }).match(/aria-label="One more"( disabled)?/)[1];
    expect([plus(13), plus(14)]).toEqual([undefined, ' disabled']);
  });
});
