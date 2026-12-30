/**
 * Corner sizes come from named variables (the `--corner-*` list in src/styles/system.css, or --r, --r2, --r3,
 * --r-pill, --cl-r), so a redesign can change them in one place. This finds sizes typed straight into a style sheet.
 *
 * Left alone on purpose, because they keep their own look: the sign-in page, Open Call's own sheet, Shipping,
 * the Tax Centre, and printed or emailed paper (which is copied into pages that don't have the variables).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, resolve } from 'node:path';
import postcss from 'postcss';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sheets = (dir) => readdirSync(join(ROOT, dir)).filter((f) => f.endsWith('.css')).map((f) => `${dir}/${f}`);
export const SHEETS = () => ['src/style.css', ...sheets('src/styles'), ...sheets('src/agent')];

const OWN_LOOK_FILES = /(opencall-own|gst-return|tax-dates)\.css$/;
const PAPER = /invoice-paper|\.inv-paper/i; // copied into pages of their own, which don't have the variables
const OWN_LOOK = /shipping|\.ship-|#ship-|taxcent|\.tc-|#tc-|\.auth-|#auth-|login|signin|sign-in|opencall|\.oc-/i;
const CORNER = /^border(-[a-z]+){0,2}-radius$/;

/** A rule keeps its own look only when everything it names does: a shared list that also names one of them doesn't. */
export function ownSelector(sel) {
  if (OWN_LOOK.test(sel.replace(/\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g, ''))) return true;
  return [...sel.matchAll(/:(?:is|where)\(((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)/g)].some((m) => postcss.list.comma(m[1]).every(ownSelector));
}

/** True when the value still holds a length once every var(), and any calc() built on one, is taken out. */
export function typed(value) {
  let v = value.replace(/calc\([^()]*var\([^()]*\)[^()]*\)/g, '');
  for (let prev = ''; prev !== v;) { prev = v; v = v.replace(/var\([^()]*\)/g, ''); }
  return /(^|[\s(,/])\d*\.?[1-9]\d*(\.\d+)?(px|rem|em)\b/.test(v);
}

/** Every corner declaration that should read a variable. */
export function cornerDecls(css, file) {
  const out = [];
  if (OWN_LOOK_FILES.test(file)) return out;
  postcss.parse(css, { from: file }).walkDecls(CORNER, (decl) => {
    for (let p = decl.parent; p && p.type !== 'root'; p = p.parent) {
      if (p.type === 'rule' && (PAPER.test(p.selector) || p.selectors.every(ownSelector))) return;
      if (p.type === 'atrule' && p.name === 'media' && /\bprint\b/.test(p.params)) return;
    }
    out.push(decl);
  });
  return out;
}

export function findTyped(files = SHEETS()) {
  return files.flatMap((file) => cornerDecls(readFileSync(join(ROOT, file), 'utf8'), file)
    .filter((d) => typed(d.value) && !d.raws.value?.raw.includes('corner-ok'))
    .map((d) => `${file}:${d.source.start.line} ${d.prop}: ${d.value}`));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const found = findTyped();
  console.log(found.length ? `Use a corner variable (src/styles/system.css):\n${found.join('\n')}` : `Every corner reads a variable (${relative(process.cwd(), ROOT) || '.'}).`);
  process.exit(found.length ? 1 : 0);
}
