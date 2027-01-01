// The app is built in layers, and each may only lean on the ones under it:
//   main.js      starts everything; nothing imports it
//   app          going from page to page, signing in, what the buttons may call
//   features     one file per screen or job          agent   the assistant, which works the screens
//   core         the books, saving, who is signed in
//   lib          helpers that know nothing about the app
// Nor may files need each other in a circle: then none can be understood, tested or loaded without the rest. When one
// screen has to have another redrawn or opened, it asks through `screens` (src/core/screens.js).
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const src = path.resolve(import.meta.dirname, '../src');
const MAY_USE = {
  lib: ['lib'],
  core: ['core', 'lib', 'test-profile-boot.js'],
  features: ['features', 'agent', 'core', 'lib', 'test-profile-boot.js'],
  agent: ['agent', 'features', 'core', 'lib'],
  app: ['app', 'agent', 'features', 'core', 'lib', 'test-profile-boot.js'],
  'main.js': ['app', 'features', 'core', 'lib', 'firebase.js', 'test-profile-boot.js'],
  'firebase.js': ['lib'],
  'test-profile-boot.js': ['lib'],
};
// Circles still to be untied, with how many files are in each. They may only get smaller.
const KNOWN_CIRCLES = { 'features/receipts.js': 16, 'features/shipping-costs.js': 20, 'features/taxcentre.js': 10 };

const files = fs.readdirSync(src, { recursive: true }).map(String).filter((f) => f.endsWith('.js')).map((f) => f.replaceAll(path.sep, '/'));
const layer = (file) => file.split('/')[0];
/** @type {Record<string, string[]>} what each file loads along with itself; a screen fetched later with import() is not counted */
const uses = Object.fromEntries(files.map((file) => {
  const text = fs.readFileSync(path.join(src, file), 'utf8');
  const found = [...text.matchAll(/^(?:import|export)\s(?:[\w\s{},*$]+?\sfrom\s)?'(\.[^']+\.js)'/gm)].map((m) => path.posix.join(path.posix.dirname(file), m[1]));
  return [file, [...new Set(found)]];
}));

/** Groups of files that all need each other (Tarjan). */
function circles() {
  const order = {}, low = {}, open = new Set(), stack = [], out = [];
  let n = 0;
  const visit = (file) => {
    order[file] = low[file] = n++;
    stack.push(file); open.add(file);
    for (const other of uses[file] || []) {
      if (!(other in order)) { visit(other); low[file] = Math.min(low[file], low[other]); }
      else if (open.has(other)) low[file] = Math.min(low[file], order[other]);
    }
    if (low[file] !== order[file]) return;
    const group = stack.splice(stack.indexOf(file));
    group.forEach((f) => open.delete(f));
    if (group.length > 1) out.push(group.sort());
  };
  for (const file of files) if (!(file in order)) visit(file);
  return out;
}

describe('the layers', () => {
  it('reads what every file uses', () => {
    expect(uses['main.js'].length).toBeGreaterThan(40);
    expect(Object.values(uses).flat().filter((f) => !files.includes(f))).toEqual([]);
  });

  it('lean only on the ones under them', () => {
    const wrong = files.flatMap((file) => uses[file].filter((other) => !MAY_USE[layer(file)]?.includes(layer(other))).map((other) => `${file} uses ${other}`));
    expect(wrong).toEqual([]);
  });

  it('need nothing in a circle', () => {
    const left = {};
    const fresh = circles().filter((group) => {
      const known = Object.keys(KNOWN_CIRCLES).find((file) => group.includes(file));
      if (known) left[known] = group.length;
      return !known;
    });
    expect(fresh, 'Ask through src/core/screens.js, or move what both need to core or lib').toEqual([]);
    // Lower the number (or take the line away) when one shrinks.
    expect(left).toEqual(KNOWN_CIRCLES);
  });
});

describe('asking another screen', () => {
  const offered = [...fs.readFileSync(path.join(src, 'app/screens.js'), 'utf8').split('offerScreens({')[1].matchAll(/\b([a-zA-Z_]\w*)\b/g)].map((m) => m[1]);
  const asked = new Set(files.filter((f) => f !== 'app/screens.js' && uses[f].includes('core/screens.js')).flatMap((f) => [...fs.readFileSync(path.join(src, f), 'utf8').matchAll(/\bscreens\.(?!js\b)(\w+)/g)].map((m) => m[1])));

  it('only ever asks for something a screen offers, and offers nothing nobody asks for', () => {
    expect([...asked].filter((name) => !offered.includes(name))).toEqual([]);
    expect(offered.filter((name) => !asked.has(name))).toEqual([]);
  });
});
