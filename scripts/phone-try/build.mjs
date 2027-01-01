#!/usr/bin/env node
// Builds the practice copy: the phone app as it is in src/, on a made-up shop, as plain files that run from any folder.
//
//   node scripts/phone-try/build.mjs [folder]      (default: output/phone-try)
//
// One classic script, so it also runs in a frame that has no origin of its own. Nothing in it reaches a network, and the last
// step refuses to finish if a real address, account or key of the press is in what was made.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { csvToObjects } from '../../src/lib/csv.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'), HERE = path.join(ROOT, 'scripts/phone-try');
const MB = 1024 * 1024, MOST_FILES = 200, MOST_FILE = 32 * MB, MOST_ALL = 40 * MB;

/** The press's own accounts, and what stands in for each. Used on everything that is written. @type {[RegExp, string][]} */
const STAND_INS = [
  [/[\w.+-]*lyricalmyrical[\w.+-]*@gmail\.com/gi, 'books@example.com'], [/[\w.+-]+@(?:www\.)?lyricalmyrical[\w-]*\.com/gi, 'books@example.com'],
  [/lyricalmyrical-37c46/g, 'practice-shop'], [/us-central1-lyricalmyrical-web-v2\.cloudfunctions\.net/g, 'practice.example.com'], [/lyricalmyrical-web-v2\.(?:web\.app|firebaseapp\.com)/g, 'website.example.com'],
  [/paypal\.me\/lyricalmyrical\w*/gi, 'paypal.me/example'], [/lyricalmyricalbooks\.github\.io/g, 'practice.example.com'], [/github\.com\/lyricalmyricalbooks/g, 'practice.example.com'],
  [/(?:www\.)?lyricalmyrical(?:books)?\.com/g, 'books.example.com'], [/AIza[\w-]{30,}/g, 'practice-key'],
  [/1:\d{12}:web:\w+/g, '1:000000000000:web:practice'], [/(messagingSenderId:\s*[`'"])\d+/g, '$1000000000000'], [/Jeremy Ackman/g, 'Sam Reader'], [/[\w.+-]+@gmail\.com/g, 'name@example.com'], [/Jeremy_ackman/g, 'Sam_reader'],
];
/** What may not be in the result at all. */
const NEVER = [/@(?!example\.com)[\w-]*lyricalmyrical/i, /lyricalmyrical[\w.+-]*@/i, /AIza[\w-]{30,}/, /\b(?:sk|rk|pk)_live_\w+/, /lyricalmyrical-37c46/, /lyricalmyrical-web-v2/, /\/macros\/s\/AK\w{20,}/,
  /firebasestorage\.googleapis\.com\/v0\/b\/[\w.-]+\/o\/\w/, /buy\.stripe\.com\/(?!example)\w/, /@(?:gmail|hotmail|outlook|yahoo|icloud)\.\w/i];
/** The catalogue sent to BookNet starts from the press's own file. Its titles, makers and prices are on the books, so they stay; web addresses, blurbs and notes don't. */
const PLAIN_BLURB = 'A photography book from the practice copy. This text is made up, and only as long as a real one so that the page has something to check: what the pictures show, who made them, and why it became a book.';
/** @param {string} csv */
function plainCatalogue(csv) {
  const rows = csvToObjects(csv), heads = Object.keys(rows[0]);
  const cell = (v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return [heads, ...rows.map((r) => heads.map((h) => (/image_url|book_url|^notes$/.test(h) ? '' : /_description$/.test(h) ? PLAIN_BLURB : String(r[h] ?? '').replace(/https?:\/\/[^|;]*/g, ''))))].map((r) => r.map(cell).join(',')).join('\n');
}
const clean = (text) => STAND_INS.reduce((t, [from, to]) => t.replace(from, to), text);

export async function buildTry(folder = path.join(ROOT, 'output/phone-try')) {
  const out = path.resolve(folder);
  await build({
    root: ROOT, configFile: false, base: './', publicDir: false, logLevel: 'error',
    define: { __GIT_COMMIT_DATE__: JSON.stringify(new Date().toISOString()), __AGENT_PRINT__: JSON.stringify('practice') },
    resolve: { alias: [
      { find: /^https:\/\/www\.gstatic\.com\/firebasejs\/[^/]+\/[\w-]+\.js$/, replacement: path.join(ROOT, 'tests/helpers/stubs/firebase-sdk.js') },
      { find: /^virtual:pwa-register$/, replacement: path.join(ROOT, 'tests/helpers/stubs/pwa-register.js') },
    ] },
    build: {
      outDir: out, emptyOutDir: true, sourcemap: false, modulePreload: false, cssCodeSplit: false, assetsInlineLimit: 0, chunkSizeWarningLimit: 20000, reportCompressedSize: false,
      rollupOptions: { output: { format: 'iife', inlineDynamicImports: true, entryFileNames: 'app.js', assetFileNames: 'assets/[name][extname]' } },
    },
    plugins: [{
      name: 'phone-try-page', enforce: 'pre',
      load: { order: 'pre', handler: (id) => (id.endsWith('/onix/catalog.csv?raw') ? `export default ${JSON.stringify(plainCatalogue(fs.readFileSync(id.replace('?raw', ''), 'utf8')))}` : null) },
      // Going to another address (an email, another app) would be refused by the frame, so it is said instead: guards.js.
      transform: (code, id) => (id.startsWith(path.join(ROOT, 'src')) && /\b(?:window|w)\.location\.href\s*=[^=]/.test(code) ? { code: code.replace(/\b(window|w)\.location\.href\s*=(?!=)/g, '$1.__tryGo ='), map: null } : null),
      transformIndexHtml: { order: 'pre', handler: page },
    }],
  });
  fs.cpSync(path.join(HERE, 'covers'), path.join(out, 'covers'), { recursive: true });
  // A classic script, and a style sheet asked for as part of the page: both load from a frame with no origin.
  const index = path.join(out, 'index.html');
  fs.writeFileSync(index, fs.readFileSync(index, 'utf8').replace(/<script type="module" crossorigin src="(\.\/app\.js)"><\/script>/, '<script defer src="$1"></script>').replace(/<link rel="stylesheet" crossorigin /g, '<link rel="stylesheet" '));
  return check(out);
}

/** index.html with the practice entry, and without the lines that would fetch something from another site. @param {string} html */
function page(html) {
  const main = '<script type="module" src="/src/main.js"></script>';
  if (!html.includes(main)) throw new Error('phone-try: index.html no longer loads /src/main.js the expected way');
  return html.replace(main, '<script type="module" src="/scripts/phone-try/entry.js"></script>')
    .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>\s*/, '')
    .replace(/<link [^>]*(?:href="https?:|rel="(?:icon|apple-touch-icon|manifest)")[^>]*>\s*/g, '')
    .replace(/<title>[^<]*<\/title>/, '<title>Inventory, practice copy</title>');
}

/** Nothing private, nothing too big. @param {string} out */
function check(out) {
  const files = fs.readdirSync(out, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name));
  let all = 0;
  const wrong = [];
  for (const file of files) {
    const name = path.relative(out, file);
    if (/\.(js|css|html)$/.test(name)) {
      const text = clean(fs.readFileSync(file, 'utf8'));
      fs.writeFileSync(file, text);
      for (const bad of NEVER) { const hit = bad.exec(text); if (hit) wrong.push(`${name}: ${text.slice(Math.max(0, hit.index - 40), hit.index + 60)}`); }
      if (/sourceMappingURL=/.test(text)) wrong.push(`${name} points at a source map`);
    }
    const { size } = fs.statSync(file);
    all += size;
    if (size > MOST_FILE || name.endsWith('.map')) wrong.push(`${name} is ${(size / MB).toFixed(1)} MB`);
  }
  if (files.length >= MOST_FILES || all > MOST_ALL) wrong.push(`${files.length} files, ${(all / MB).toFixed(1)} MB`);
  if (wrong.length) throw new Error(`The practice copy can’t be used:\n  ${wrong.join('\n  ')}`);
  return { out, files: files.length, bytes: all };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const made = await buildTry(process.argv[2]);
  console.log(`Practice copy: ${made.files} files, ${(made.bytes / MB).toFixed(1)} MB, in ${made.out}`);
}
