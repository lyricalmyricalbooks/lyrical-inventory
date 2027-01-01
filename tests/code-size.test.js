// A file or a function that keeps growing ends up as the one nobody dares change. A file holds 1,000 lines at most and a
// function 150 of its own (the functions written inside it are counted apart). The few bigger ones are listed with their
// limit, and a limit only ever goes down: split some of it out instead of raising one.
import fs from 'node:fs';
import path from 'node:path';
import { parseAst } from 'vite';
import { expect, it } from 'vitest';

const src = path.resolve(import.meta.dirname, '../src');
const FILE = 1000;
const FUNCTION = 150;
/** A listed limit this far above the real size has to come down with it. */
const SLACK = 100;

const BIG_FILES = {
  'features/opencall.js': 4150,
  'features/bank-check.js': 4000,
  'lib/carriers/canadapost.js': 3250,
  'features/bigcartel.js': 2900,
  'features/invoices.js': 2450,
  'features/receipt-finder.js': 2350,
  'agent/month-end-review.js': 2050,
  'features/dashboard.js': 1750,
  'features/website-link.js': 1750,
  'features/pos.js': 1700,
  'features/tax-entries.js': 1600,
  'features/customers.js': 1550,
  'features/intel.js': 1500,
  'features/email-receipts.js': 1350,
  'lib/ledger-checks.js': 1350,
  'features/canadapost-labels.js': 1250,
  'features/shipping-costs.js': 1250,
  'lib/website-link.js': 1200,
  'agent/mcp-bridge.js': 1200,
  'lib/publisher-intel-tools.js': 1150,
  'features/receipt-batch.js': 1100,
  'features/stripe-fees.js': 1050,
};
/** Both only join up the parts of the assistant. */
const BIG_FUNCTIONS = { 'agent/desk.js mount': 200, 'agent/home.js createHome': 175 };

const files = fs.readdirSync(src, { recursive: true }).map((f) => String(f).replaceAll(path.sep, '/')).filter((f) => f.endsWith('.js')).sort();
const read = (file) => fs.readFileSync(path.join(src, file), 'utf8');

/** Each function in a file with the lines that are its own. */
function functionsIn(file) {
  const text = read(file);
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  const lineOf = (at) => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= at) lo = mid; else hi = mid - 1; }
    return lo;
  };
  const found = [];
  const visit = (node, name, outer) => {
    let inside = outer, called = node.id?.name || node.key?.name || node.key?.value || name;
    if (/Function/.test(node.type)) {
      const lines = lineOf(node.end) - lineOf(node.start) + 1;
      inside = { name: `${file} ${called || '(no name)'}`, lines };
      if (outer) outer.lines -= Math.max(0, lines - 2);
      found.push(inside);
      called = null;
    }
    for (const value of Object.values(node)) {
      for (const child of Array.isArray(value) ? value : [value]) if (typeof child?.type === 'string') visit(child, called, inside);
    }
  };
  visit(parseAst(text), null, null);
  return found;
}

/** What is over its limit, and which limits are out of date. */
function compare(sizes, usual, listed) {
  const wrong = sizes.filter(([name, lines]) => lines > (listed[name] || usual)).map(([name, lines]) => `${name}: ${lines} lines, limit ${listed[name] || usual}`);
  const size = Object.fromEntries(sizes);
  for (const [name, limit] of Object.entries(listed)) {
    if (!(size[name] > usual)) wrong.push(`${name}: no longer over ${usual}, take it off the list`);
    else if (limit - size[name] > SLACK) wrong.push(`${name}: ${size[name]} lines now, lower its limit of ${limit}`);
  }
  return wrong;
}

it('no file grows past its limit', () => {
  expect(compare(files.map((f) => [f, read(f).split('\n').length - 1]), FILE, BIG_FILES)).toEqual([]);
});

it('no function grows past its limit', () => {
  const sizes = files.flatMap(functionsIn).sort((a, b) => a.lines - b.lines).map((f) => [f.name, f.lines]);
  expect(compare(sizes, FUNCTION, BIG_FUNCTIONS)).toEqual([]);
});
