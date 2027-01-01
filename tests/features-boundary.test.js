import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_PATHS } from './helpers/extract-decl.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const mainJs = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');
const featureDir = path.join(root, 'src/features');
// What goes on around the pages (src/app) and the doors to screens that are fetched later (src/core/lazy-screens.js).
const aroundSources = [...APP_PATHS, path.join(root, 'src/core/lazy-screens.js')].map(f => fs.readFileSync(f, 'utf8'));
const featureFiles = fs.existsSync(featureDir)
  ? fs.readdirSync(featureDir).filter(f => f.endsWith('.js'))
  : [];

// src/main.js and src/features/*.js import from each other. That cycle is
// legitimate — every export on both sides is a hoisted function declaration
// called long after start-up — but it is only safe while neither side *runs*
// anything at module-evaluation time.
//
// A feature module that called a main.js helper at its top level would read an
// uninitialised binding and throw during page load, and it would do so only in
// dev: the production build flattens the graph into one chunk and hides it. So
// the no-side-effects property is asserted rather than assumed.
// Calls that may run on import, because they touch only the module's own state and a src/lib leaf. The saved Intelligence
// chat has always been read this way; an uneven backtick earlier in the file used to hide it from the scan below.
const RUNS_ON_IMPORT = {
  'intel.js': ['loadIntelThread();'],
  // These load when first needed, and say then what other files may ask of them (src/core/screens.js).
  'shipping.js': ['offerScreens({'], 'taxcentre.js': ['offerScreens({'], 'receipts.js': ['offerScreens({'], 'opencall.js': ['offerScreens({ renderOpenCall, renderOcList });'],
};

describe('feature module boundary', () => {
  it('has at least one feature module to check', () => {
    expect(featureFiles.length).toBeGreaterThan(0);
  });

  featureFiles.forEach(file => {
    describe(`src/features/${file}`, () => {
      const src = fs.readFileSync(path.join(featureDir, file), 'utf8');

      it('runs nothing at module-evaluation time', () => {
        // Names this module pulls from src/lib, or from the door to this device. Those modules are leaves — they
        // import nothing from main.js or from each other's cycle — so they are
        // fully evaluated before this module's body runs. Deriving a value from
        // one at import time is safe, and several modules legitimately do.
        const libImported = new Set(
          [...src.matchAll(/import\s*\{([^}]*)\}\s*from\s*'\.\.\/(?:lib\/[^']+|data\/device\.js)'/g)]
            .flatMap(m => m[1].split(',').map(s => s.trim().split(/\s+as\s+/).pop()))
            .filter(Boolean),
        );

        // Strip block comments and line comments so prose can't read as code.
        const stripped = src
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/^\s*\/\/.*$/gm, '');

        // Template literals must be skipped too, and a regex can't do it: this
        // codebase builds whole printable documents and email previews as
        // template strings, and their embedded markup and script bodies sit at
        // column 0. `renderQRs();` inside a print window's markup is not a
        // module-evaluation-time call, but it is indistinguishable from one
        // line-by-line. So track backtick parity and ignore any line that
        // *began* inside a template.
        const lines = stripped.split('\n');
        const offending = [];
        let inTemplate = false;

        for (const line of lines) {
          const startedInTemplate = inTemplate;
          const ticks = (line.match(/(?<!\\)`/g) || []).length;
          if (ticks % 2 === 1) inTemplate = !inTemplate;
          if (startedInTemplate) continue;

          if (!/^\S/.test(line)) continue;                // indented: inside a block
          if (/^(\}|\)|\]|`)/.test(line)) continue;

          // A bare call or control statement at column 0 runs on import. So
          // does `window.x = …`, which is how inline handlers used to be
          // registered — hence `window` in the list below.
          const bareCall = /^[A-Za-z_$][\w$.]*\s*\(/.test(line)
            || /^(if|for|while|switch|do|try|document|window)\b/.test(line);

          // So does a declaration whose initialiser CALLS something —
          // `let x = f();`. The previous version skipped every line starting
          // with let/const/var and so missed exactly that shape, which is the
          // dangerous one: an initialiser that reads back into main.js gets an
          // uninitialised binding and throws during page load — in dev only,
          // because the production build flattens the graph and hides it.
          //
          // Browser built-ins and values derived from a src/lib leaf are fine;
          // neither can reach across the cycle. `new X()` and
          // `const f = function …` are not calls at all.
          const initialiser = line.match(
            /^(?:export\s+)?(?:const|let|var)\s+[\w$]+\s*=\s*([A-Za-z_$][\w$]*)[\w$.]*\s*\(/);
          const SAFE_GLOBALS = new Set([
            'localStorage', 'sessionStorage', 'JSON', 'Object', 'Array', 'Date',
            'Math', 'String', 'Number', 'Boolean', 'Symbol', 'navigator',
            'window', 'document', 'parseInt', 'parseFloat', 'structuredClone',
            'function', 'async', 'new',
          ]);
          const callingInitialiser = !!initialiser
            && !SAFE_GLOBALS.has(initialiser[1])
            && !libImported.has(initialiser[1]);

          if (bareCall || callingInitialiser) offending.push(line.trim());
        }

        expect(offending.filter(line => !RUNS_ON_IMPORT[file]?.includes(line))).toEqual([]);
      });

      it('takes nothing from main.js, which only starts the app', () => {
        expect(src).not.toMatch(/(?:from |import\()'\.\.\/main\.js'/);
      });
    });
  });
});

// What a file hands out: its own export block, `export const`, and what a front door (shipping.js, receipts.js) passes on.
const exportsOf = (src) => new Set([
  ...[...src.matchAll(/^export \{([^}]*)\}/gm)].flatMap(m => m[1].split(',').map(n => n.trim().split(/\s+as\s+/).pop()).filter(Boolean)),
  ...[...src.matchAll(/^export (?:const|let|function|async function) ([A-Za-z_$][\w$]*)/gm)].map(m => m[1]),
]);

describe('feature modules are the only home of what they own', () => {
  featureFiles.forEach(file => {
    describe(`src/features/${file}`, () => {
      const src = fs.readFileSync(path.join(featureDir, file), 'utf8');
      const exported = [...exportsOf(src)];

      it('hands something out', () => {
        expect(exported.length).toBeGreaterThan(0);
      });

      it('no longer declares those functions in main.js', () => {
        // Two copies would both satisfy no-undef while the app called whichever
        // one main.js declared last — a silent, very confusing divergence.
        const duplicated = exported.filter(n =>
          new RegExp(`^(?:export\\s+)?(?:async\\s+)?function ${n}\\b`, 'm').test(mainJs));
        expect(duplicated).toEqual([]);
      });

      // Something has to ask for it: the app's own wiring or another screen, at start-up or (tests/lazy-screens.test.js) when
      // it is first opened. That each name asked for exists is checked for every file below.
      it('is asked for by the rest of the app', () => {
        const asks = new RegExp(`(?:import\\(|from )'\\.\\.?/(?:features/)?${file.replace('.', '\\.')}'`);
        expect([mainJs, ...aroundSources].some(text => asks.test(text)) || featureFiles.some(other => other !== file && asks.test(fs.readFileSync(path.join(featureDir, other), 'utf8')))).toBe(true);
      });
    });
  });
});

// Every name a module imports must actually be exported by the module it names.
//
// eslint's no-undef does not check this: the identifier *is* imported, so it is
// defined as far as the linter is concerned, and the import only fails when the
// bundler resolves it. Extracting the Tax Centre moved renderTaxCenter and
// saveTaxCenter out of main.js while shipping.js still imported them from
// there — lint stayed clean and `npm run build` failed. Tests run before the
// build in CI, so this puts the failure where it can be read.
describe('cross-module imports resolve', () => {
  const sources = Object.fromEntries(
    featureFiles.map(f => [f, fs.readFileSync(path.join(featureDir, f), 'utf8')]));

  it('main.js and src/app: every name taken from a feature is exported there', () => {
    const missing = [];
    for (const m of [mainJs, ...aroundSources].join('\n').matchAll(/import\s*\{([^}]*)\}\s*from\s*'\.\.?\/features\/([\w.-]+)'/g)) {
      const exported = exportsOf(sources[m[2]] || '');
      m[1].split(',').map(s => s.trim().split(/\s+as\s+/)[0]).filter(Boolean)
        .forEach(n => { if (!exported.has(n)) missing.push(`${n} from ${m[2]}`); });
    }
    expect(missing).toEqual([]);
  });

  featureFiles.forEach(file => {
    const src = sources[file];

    it(`${file}: every name it takes from a sibling module is exported there`, () => {
      const missing = [];
      for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*'\.\/([\w.-]+)'/g)) {
        const sibling = m[2].endsWith('.js') ? m[2] : `${m[2]}.js`;
        const exported = sources[sibling] ? exportsOf(sources[sibling]) : null;
        if (!exported?.size) { missing.push(`${sibling} (exports nothing)`); continue; }
        m[1].split(',').map(s => s.trim()).filter(Boolean)
          .forEach(n => { if (!exported.has(n)) missing.push(`${n} from ${sibling}`); });
      }
      expect(missing).toEqual([]);
    });
  });
});
