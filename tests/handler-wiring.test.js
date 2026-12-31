import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { calledNames } from '../scripts/page-calls.mjs';
import { FEATURE_PATHS, LIB_PATHS, CORE_PATHS } from './helpers/extract-decl.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const mainJs = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');

// Feature modules are part of the app's source for this test's purposes: a
// handler exposed on window may now be *defined* in src/features/ and imported
// into main.js, and those modules render their own HTML strings containing
// on*= handlers. Read from disk rather than listed, so a new feature module is
// covered the moment it exists.
const featureSources = FEATURE_PATHS.map(f => fs.readFileSync(f, 'utf8'));
// src/lib counts too, for the same reason: a handler may now be *defined* in a
// leaf module (confirmDialog and promptDialog moved to lib/modal.js) and merely
// re-exposed on window by main.js. Where it is declared doesn't change whether
// the click resolves — being on window does.
const libSources = LIB_PATHS.map(f => fs.readFileSync(f, 'utf8'));
// src/core too: the shared book data and its helpers (getState, getBook, …)
// are defined in core/store.js and re-exposed on window by main.js.
const coreSources = CORE_PATHS.map(f => fs.readFileSync(f, 'utf8'));
const appSources = [mainJs, ...featureSources, ...libSources, ...coreSources];
const union = (fn) => appSources.reduce((acc, src) => {
  for (const name of fn(src)) acc.add(name);
  return acc;
}, new Set());

// Why this file exists:
//
// A button names the function it calls (src/lib/actions.js) or, in a template
// that hasn't moved over yet, carries an inline on*="…" handler. Either way the
// name is looked up on `window` when it is pressed. If a function is renamed,
// moved, or never handed to exposeToPage, nothing complains: the build
// succeeds, the page loads, the button renders, and pressing it does nothing. On a POS and ledger app that failure can look like a sale that
// just didn't record.
//
// Neither the bundler nor eslint can see across that string boundary, so this
// test walks it explicitly.

// Identifiers that are legitimately called inside a handler without being one
// of the app's own exposed functions.
const BUILTINS = new Set([
  'if', 'for', 'while', 'switch', 'return', 'typeof', 'new', 'delete', 'void',
  'catch', 'function', 'else', 'do', 'try', 'in', 'of', 'await', 'yield',
  'alert', 'confirm', 'prompt', 'parseInt', 'parseFloat', 'isNaN', 'Number',
  'String', 'Boolean', 'Array', 'Object', 'JSON', 'Math', 'Date', 'RegExp',
  'Set', 'Map', 'Promise', 'Error', 'encodeURIComponent', 'decodeURIComponent',
  'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'requestAnimationFrame',
  'console', 'window', 'document', 'event', 'this', 'super',
]);

/**
 * Blank out the parts of a handler body that aren't calls resolved off window
 * at click time:
 *   - `${…}` interpolations, which main.js evaluates in module scope while
 *     building the HTML string, long before any click
 *   - string literals, so CSS like `this.style.background='rgba(0,0,0,.1)'`
 *     doesn't read as a call to rgba()
 * Replaced with spaces rather than removed so offsets stay meaningful.
 */
function stripInert(body) {
  const out = body.split('');
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '$' && body[i + 1] === '{') {
      let depth = 0;
      let j = i + 1;
      for (; j < body.length; j++) {
        if (body[j] === '{') depth++;
        else if (body[j] === '}') { depth--; if (depth === 0) break; }
      }
      for (let k = i; k <= Math.min(j, body.length - 1); k++) out[k] = ' ';
      i = j;
      continue;
    }
    if (body[i] === "'" || body[i] === '"' || body[i] === '`') {
      const quote = body[i];
      let j = i + 1;
      while (j < body.length && body[j] !== quote) {
        if (body[j] === '\\') j++;
        j++;
      }
      for (let k = i; k <= Math.min(j, body.length - 1); k++) out[k] = ' ';
      i = j;
    }
  }
  return out.join('');
}

/**
 * Pull the function names invoked by inline event-handler attributes.
 * Only bare `name(` calls count — `foo.bar()` is a method on some object and is
 * not resolved off window by name.
 */
function handlerNamesIn(source) {
  const names = new Set();
  // on<event>="<body>" — both quote styles, across the whole file.
  const attrRe = /\son[a-z]+\s*=\s*(["'])([\s\S]*?)\1/gi;
  let m;
  while ((m = attrRe.exec(source)) !== null) {
    const body = stripInert(m[2]);
    const callRe = /(^|[^.\w$])([A-Za-z_$][\w$]*)\s*\(/g;
    let c;
    while ((c = callRe.exec(body)) !== null) {
      if (BUILTINS.has(c[2])) continue;
      names.add(c[2]);
    }
  }
  return names;
}

/** The names a screen that loads later (src/lib/lazy-feature.js) puts on the page: an exported list in src/lib. */
function lateNames(screen) {
  // Shipping's is made in features/shipping-door.js, so look past main.js too.
  const decl = appSources.map(src => src.match(new RegExp(`const ${screen} = lazyFeature\\([^,]+,\\s*([A-Za-z_$][\\w$]*)`))).find(Boolean);
  const listSrc = decl && libSources.find(src => src.includes(`export const ${decl[1]} = [`));
  if (!listSrc) return [];
  const list = listSrc.slice(listSrc.indexOf(`export const ${decl[1]} = [`)).match(/\[([\s\S]*?)\]/)[1];
  return [...list.matchAll(/'([A-Za-z_$][\w$]*)'/g)].map((q) => q[1]);
}

/** Names a button may call: what main.js hands to exposeToPage and allowOnPage. */
function callableNames(source) {
  const names = new Set();
  // exposeToPage({ a, b, c: d })
  for (const m of source.matchAll(/exposeToPage\(\s*\{/g)) {
    // Walk braces from the opening one so nested objects don't end it early.
    let i = source.indexOf('{', m.index);
    let depth = 0;
    let end = i;
    for (; end < source.length; end++) {
      if (source[end] === '{') depth++;
      else if (source[end] === '}') { depth--; if (depth === 0) break; }
    }
    const block = source.slice(i + 1, end);
    // Strip comments, then take each entry's key (`foo` or `foo: bar`).
    const clean = block.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const entry of clean.split(',')) {
      const key = entry.trim().split(':')[0].trim();
      if (/^[A-Za-z_$][\w$]*$/.test(key)) names.add(key);
    }
  }
  // exposeToPage(screen.stubs), one at a time or in a loop over several.
  const screens = [...source.matchAll(/exposeToPage\((\w+)\.stubs\)/g)].map((m) => m[1]).filter((name) => name !== 'screen');
  for (const m of source.matchAll(/for \(const screen of \[([^\]]*)\]\) exposeToPage\(screen\.stubs\)/g)) screens.push(...m[1].split(',').map((s) => s.trim()));
  for (const screen of screens) for (const name of lateNames(screen)) names.add(name);
  for (const m of source.matchAll(/allowOnPage\(\[([\s\S]*?)\]\)/g)) for (const q of m[1].matchAll(/'([\w$]+)'/g)) names.add(q[1]);
  return names;
}

/** Names main.js puts on window, however it does it. */
function exposedNames(source) {
  const names = callableNames(source);
  for (const m of source.matchAll(/(?:^|\s)window\.([A-Za-z_$][\w$]*)\s*=/g)) names.add(m[1]);
  return names;
}

/** Names a module defines at module scope. */
function definedNames(source) {
  const names = new Set();
  // `export ` prefix is optional: main.js exports the handful of helpers the
  // feature modules import, and those declarations are still definitions.
  for (const m of source.matchAll(/^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]);
  for (const m of source.matchAll(/^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]);
  for (const m of source.matchAll(/(?:^|\s)window\.([A-Za-z_$][\w$]*)\s*=/g)) names.add(m[1]);
  return names;
}

// Keep this explicit so any temporarily accepted dead control remains visible
// in review. Inventory adjustment handlers were removed from this list when
// the Section 10 valuation and disposal workflows were implemented.
const KNOWN_DEAD_HANDLERS = [];

const exposed = exposedNames(mainJs);
const defined = union(definedNames);
const callable = callableNames(mainJs);
const htmlHandlers = calledNames(html, { page: true });
const templateHandlers = union(handlerNamesIn);

describe('inline handler wiring', () => {
  it('finds handlers to check in both index.html and main.js templates', () => {
    // Guards the extractor itself: if a refactor changes how handlers are
    // written and these drop to zero, the assertions below would pass
    // vacuously and this file would be worthless.
    expect(htmlHandlers.size).toBeGreaterThan(100);
    expect(templateHandlers.size).toBeGreaterThan(50);
    expect(exposed.size).toBeGreaterThan(100);
  });

  it('has no code in the attributes of index.html', () => {
    expect(html.match(/<[^>]*\son[a-z]+=/gi) || []).toEqual([]);
  });

  it('lets a button call every name the templates hand to on.click and the like', () => {
    // actions.js itself only names made-up ones, in its comments.
    const named = union((src) => (src.includes('export function exposeToPage') ? [] : calledNames(src)));
    expect([...named].filter(n => !callable.has(n)).sort()).toEqual([]);
  });

  it('lets the page call every function index.html names, apart from the known-dead list', () => {
    const missing = [...htmlHandlers]
      .filter(n => !callable.has(n) && !KNOWN_DEAD_HANDLERS.includes(n))
      .sort();
    expect(missing).toEqual([]);
  });

  it('keeps the known-dead list exact', () => {
    // Both directions matter. A name that is still dead but dropped from the
    // list would slip past the assertion above; a name that has since been
    // implemented but left on the list would quietly re-open the hole for it.
    const stillDead = KNOWN_DEAD_HANDLERS.filter(n => !exposed.has(n)).sort();
    expect(stillDead).toEqual([...KNOWN_DEAD_HANDLERS].sort());
  });

  it('exposes every handler main.js renders into HTML strings', () => {
    const missing = [...templateHandlers].filter(n => !exposed.has(n)).sort();
    expect(missing).toEqual([]);
  });

  it('defines every name it exposes on window', () => {
    const undefinedNames = [...exposed].filter(n => !defined.has(n)).sort();
    expect(undefinedNames).toEqual([]);
  });

  it('has promptDialog wired up', () => {
    // Regression guard for the specific bug this suite was written after: the
    // "Relink" button in the edit-expense receipt list called promptDialog(),
    // which existed nowhere, so the click rejected silently.
    expect(defined.has('promptDialog')).toBe(true);
    expect(exposed.has('promptDialog')).toBe(true);
    expect(html).toContain('id="m-prompt-input"');
  });
});
