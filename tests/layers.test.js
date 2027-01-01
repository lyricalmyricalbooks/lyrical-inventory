// The app is built in layers, and each may only lean on the ones under it:
//   main.js      starts everything; nothing imports it
//   app          going from page to page, signing in, what the buttons may call
//   features     one file per screen or job          agent   the assistant, which works the screens
//   actions      what may be done to a book: a sale, a void, copies to a shop. The only place that changes its records
//   core         the books, saving, who is signed in
//   data         where things are kept: the cloud, behind one door (src/data/cloud.js), and this device, behind another
//                (src/data/device.js)
//   lib          helpers that know nothing about the app; the few that keep something ask at those doors
// Nor may files need each other in a circle: then none can be understood, tested or loaded without the rest. When one
// screen has to have another redrawn or opened, it asks through `screens` (src/core/screens.js).
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const src = path.resolve(import.meta.dirname, '../src');
const MAY_USE = {
  lib: ['lib', 'data/cloud.js', 'data/device.js', 'data/sheet-script.js'],
  data: ['data', 'lib'],
  core: ['core', 'data', 'lib', 'test-profile-boot.js'],
  actions: ['actions', 'core', 'data', 'lib'],
  features: ['features', 'agent', 'actions', 'core', 'data', 'lib', 'test-profile-boot.js'],
  agent: ['agent', 'features', 'actions', 'core', 'data', 'lib'],
  app: ['app', 'agent', 'features', 'actions', 'core', 'data', 'lib', 'test-profile-boot.js'],
  'main.js': ['app', 'features', 'actions', 'core', 'data', 'lib', 'firebase.js', 'test-profile-boot.js'],
  'firebase.js': ['data', 'lib'],
  'test-profile-boot.js': ['lib'],
};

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
    const wrong = files.flatMap((file) => uses[file].filter((other) => ![layer(other), other].some((name) => MAY_USE[layer(file)]?.includes(name))).map((other) => `${file} uses ${other}`));
    expect(wrong).toEqual([]);
  });

  it('reach the cloud only at its door', () => {
    const inside = files.filter((f) => !f.startsWith('data/firebase/') && uses[f].some((other) => other.startsWith('data/firebase/')));
    expect(inside).toEqual(['firebase.js']);
  });

  it('keep things on this device only at its door', () => {
    const code = (file) => fs.readFileSync(path.join(src, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '');
    const around = files.filter((f) => /\b(localStorage|sessionStorage|indexedDB)\b/.test(code(f)));
    // The practice profile lives one floor down: it swaps what the door opens onto.
    expect(around.sort()).toEqual(['data/device.js', 'firebase.js', 'lib/test-profile.js', 'test-profile-boot.js']);
  });

  it('send the Google Sheet script nothing except at its door', () => {
    const around = files.filter((f) => f !== 'data/sheet-script.js' && /fetch(Impl)?\((sheetsUrl|destUrl|endpoint)\b|action: '(proxy|receipt|oc|plaid|getmail|sendcampaign)/i.test(fs.readFileSync(path.join(src, f), 'utf8')));
    expect(around).toEqual([]);
  });

  it('need nothing in a circle', () => {
    expect(circles(), 'Ask through src/core/screens.js, or move what both need to core or lib').toEqual([]);
  });
});

describe('asking another screen', () => {
  const read = (file) => fs.readFileSync(path.join(src, file), 'utf8');
  /** What each file offers: app/screens.js for the screens that are always there, and the ones that load when first needed. */
  const offers = Object.fromEntries(['app/screens.js', 'features/shipping.js', 'features/taxcentre.js', 'features/receipts.js', 'features/opencall.js'].map((file) => {
    const list = read(file).split('offerScreens({')[1].split('}')[0];
    return [file, [...list.matchAll(/[a-zA-Z_]\w*/g)].map((m) => m[0])];
  }));
  const asks = Object.fromEntries(files.filter((f) => uses[f].includes('core/screens.js'))
    .map((f) => [f, [...new Set([...read(f).matchAll(/\bscreens\.(?!js\b|d\.ts)(\w+)/g)].map((m) => m[1]))]]));

  it('only ever asks for something a screen offers, and offers nothing nobody asks for', () => {
    const offered = Object.values(offers).flat(), asked = new Set(Object.values(asks).flat());
    expect([...asked].filter((name) => !offered.includes(name))).toEqual([]);
    expect(offered.filter((name) => !asked.has(name))).toEqual([]);
    expect(offered.length).toBe(new Set(offered).size);
  });

  it('asks Shipping, the Tax Centre, Receipts and Open Call only from files that load with them', () => {
    const together = (start) => {
      const seen = new Set([start]);
      for (const file of seen) uses[file].forEach((other) => seen.add(other));
      return seen;
    };
    // Everything that can arrive by itself: the app's first download, and each file fetched later with import().
    const fetched = files.flatMap((file) => [...read(file).matchAll(/^(?!\s*(?:\/\/|\*|\/\*)).*?\bimport\('(\.[^']+\.js)'\)/gm)]
      .map((m) => path.posix.join(path.posix.dirname(file), m[1])));
    expect(fetched).toEqual(expect.arrayContaining(['features/shipping.js', 'features/taxcentre.js', 'features/receipts.js', 'features/opencall.js', 'agent/desk.js']));
    const wrong = [...new Set(['main.js', ...fetched])].flatMap((start) => {
      const here = together(start);
      return Object.entries(offers).slice(1).filter(([door]) => !here.has(door))
        .flatMap(([door, names]) => [...here].flatMap((file) => (asks[file] || []).filter((n) => names.includes(n)).map((n) => `${start}: ${file} asks ${door} for ${n}`)));
    });
    expect(wrong, 'It may not be loaded yet: go through its *-door.js').toEqual([]);
  });
});
