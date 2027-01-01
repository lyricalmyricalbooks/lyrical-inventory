import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

// Resolved via __dirname rather than `new URL(..., import.meta.url)` — jsdom's
// global URL is not a node file URL and node:fs rejects it. Matches the rest
// of tests/.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mainJs = ['lib/channel-colors', 'features/channel-chart'].map((f) => readFileSync(path.join(__dirname, `../src/${f}.js`), 'utf8')).join('\n').replace(/\r\n/g, '\n');

// The channel mix is the one place in the app where colour carries identity
// across many series at once. The owner chose the Colophon pastels for it
// (1 January 2027) over the Okabe-Ito set that was here. Pastels sit closer
// together for a colour-blind reader, so the words beside every bar carry the
// meaning: the tests below keep both halves of that bargain.

const baseCss = readFileSync(path.join(__dirname, '../src/styles/base.css'), 'utf8');

test('every channel takes its colour from a chart token that day and night both set', () => {
  const block = mainJs.match(/const CHANNEL_COLORS = \{([\s\S]*?)\};/);
  expect(block, 'CHANNEL_COLORS present').not.toBeNull();
  const colours = [...block[1].matchAll(/: '([^']+)'/g)].map(m => m[1]);
  expect(colours.length).toBeGreaterThan(6);
  for (const c of colours) {
    expect(c).toMatch(/^var\(--viz-[a-z]+\)$/);
    expect(baseCss).toContain(`${c.slice(4, -1)}:`);
  }
  // The channels that sell the most never share a colour.
  const of = (name) => block[1].match(new RegExp(`'${name}': '([^']+)'`))[1];
  expect(new Set(['in person', 'website', 'direct', 'book fair', 'stripe', 'consignment'].map(of)).size).toBe(6);
});

test('an unknown channel folds into one neutral rather than a generated hue', () => {
  // Hashing a name into a colour looks like identity and is not: two unknown
  // channels can collide, and one can land beside a named channel it cannot be
  // told apart from.
  expect(mainJs).toMatch(/const CHAN_OTHER = 'var\(--viz-other\)';/);
  expect(mainJs).toMatch(/CHANNEL_COLORS\[k\] != null \? CHANNEL_COLORS\[k\] : CHAN_OTHER/);
});

test('every row states its identity in text, not only in colour', () => {
  // Most of them sit below 3:1 against the light page. That is allowed for
  // a chart mark, but only where something other than colour carries the
  // meaning — so the direct labels below are load-bearing, not decoration.
  const render = mainJs.match(/const chartRows = chans\.map\(\(x\) => \{[\s\S]*?\}\)\.join\(''\);/);
  expect(render, 'chartRows builder present').not.toBeNull();
  const src = render[0];
  expect(src).toMatch(/class="ch-row-name"/);       // the channel's name
  expect(src).toMatch(/class="ch-row-pct/);          // its share as a number
  expect(src).toMatch(/class="ch-row-rev/);          // its revenue
  expect(src).toMatch(/aria-label="\$\{name\} generated/); // and for a screen reader
});

test('the channel mix is built as markup, so the contrast sweep can see it', () => {
  // Worth pinning: it was long assumed to be a <canvas>, which would have put
  // it outside every automated check the app has. Drawing it to a canvas later
  // would silently remove it from the sweep.
  const fn = mainJs.match(/function renderChannelAnalytics\(\)[\s\S]*?\n\}\n/);
  expect(fn, 'renderChannelAnalytics present').not.toBeNull();
  expect(fn[0]).not.toMatch(/getContext|<canvas/);
});
