/**
 * check-tokens.mjs — static guard against design-token drift in the stylesheets.
 *
 * Colours, corners, type and shadows live in src/styles/one-style.css (shared with the website admin). Every other
 * sheet reads them, so a change there reaches every screen.
 *
 * This script counts token violations per category and compares against
 * scripts/token-baseline.json. It fails only when a category goes UP — so it
 * is a ratchet: pre-existing debt is tolerated, new debt is not, and every
 * migration that removes a violation tightens the baseline for everyone after.
 *
 * Deliberately NOT flagged:
 *   - Anything inside a `:root { … }` block. Tokens have to be defined in raw
 *     values somewhere, and that somewhere is :root.
 *   - `rgba(255,255,255,…)` / `rgba(0,0,0,…)` overlay scrims, which are
 *     compositing primitives rather than palette colours.
 *   - Lines marked `/​* token-ok *​/`, for reviewed exceptions.
 *
 * Usage:
 *   node scripts/check-tokens.mjs                  # check (exit 1 on regression)
 *   node scripts/check-tokens.mjs --write-baseline # accept current counts
 */
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, resolve } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

const SRC = join(ROOT, 'src');
/** Every sheet but the shared one, which is where the values are defined. */
export const SCANNED_FILES = readdirSync(SRC, { recursive: true }).map(String)
  .filter((f) => f.endsWith('.css') && !f.endsWith('one-style.css')).sort().map((f) => join(SRC, f));
export const BASELINE_JSON = join(__dirname, 'token-baseline.json');

/**
 * Blanks out every `:root { … }` block while preserving line numbering, so
 * token *definitions* are never reported as token *violations*.
 * :root blocks don't nest, so a non-greedy brace match is sufficient.
 *
 * Qualified forms count too: `:root[data-theme="dark"]` is where a sheet of its own (Open Call) keeps its night colours.
 */
export function stripRootBlocks(css) {
  const ROOT_BLOCK = /:root(?:\s*(?:\[[^\]]*\]|:not\([^)]*\)|\.[\w-]+))*\s*\{[^}]*\}/g;
  return css.replace(ROOT_BLOCK, (block) => block.replace(/[^\n]/g, ' '));
}

/** Pure-white / pure-black rgba() — a compositing scrim, not a palette colour. */
const OVERLAY_RGBA = /^rgba?\(\s*(255\s*,\s*255\s*,\s*255|0\s*,\s*0\s*,\s*0)\b/;

/**
 * True when every colour in a box-shadow value is a white/black scrim.
 * Colours sit *after* the offsets (`0 0 0 3px rgba(…)`), so the declaration
 * has to be searched for colour tokens rather than matched from its start.
 */
function onlyScrimColours(decl) {
  const colours = decl.match(/rgba?\([^)]*\)|#[0-9a-fA-F]{3,8}\b/g) || [];
  return colours.length > 0 && colours.every((c) => OVERLAY_RGBA.test(c));
}

/** The named screen sizes. CSS can't put a custom property inside a media query, so the names live here:
 *   phone (max-width: 768px) / (min-width: 769px) for "not a phone"; small phone (max-width: 480px);
 *   narrow window (max-width: 1023px) / (min-width: 1024px); tablet (max-width: 1100px); laptop (max-width: 1279px) / (min-width: 1280px) */
export const NAMED_BREAKPOINTS = { max: [480, 768, 1023, 1100, 1279], min: [769, 1024, 1280] };

/** The type sizes of the shared style (src/styles/one-style.css), plus 12.5 for the smallest label. */
export const TYPE_SIZES = [12.5, 13, 14, 15, 16, 19, 24, 30, 38, 40];

export const RULES = [
  {
    id: 'raw-hex',
    label: 'raw hex colour',
    hint: 'use a colour from src/styles/one-style.css, var(--os-…)',
    // Skips hex inside url(...) data URIs (e.g. the inline SVG noise texture).
    match: (line) => (line.replace(/url\([^)]*\)/g, '').match(/#[0-9a-fA-F]{3,8}\b/g) || []),
  },
  {
    id: 'raw-font-size',
    label: 'type size off the scale',
    hint: `use one of ${TYPE_SIZES.join(', ')}px, or a type style, var(--os-title), var(--os-body) …`,
    // rem/em/% and clamp() are fine; only literal px sizes are drift.
    match: (line) => [...line.matchAll(/font-size\s*:\s*([\d.]+)px/g)].filter((m) => !TYPE_SIZES.includes(Number(m[1]))).map((m) => m[0]),
  },
  {
    id: 'raw-easing',
    label: 'literal easing curve',
    hint: 'use a plain ease',
    match: (line) => (line.match(/cubic-bezier\([^)]*\)/g) || []),
  },
  {
    id: 'off-scale-breakpoint',
    label: 'unnamed screen-size breakpoint',
    hint: 'use a named size: (max-width: 768px) phone, (min-width: 769px), (min-width: 1024px) and (max-width: 1023px) for a narrow window, (max-width: 1279px) a laptop',
    match: (line) => [...line.matchAll(/\((min|max)-width:\s*(\d+)px\)/g)]
      .filter((m) => /@media/.test(line) && !NAMED_BREAKPOINTS[m[1]].includes(Number(m[2])))
      .map((m) => m[0]),
  },
  {
    id: 'raw-shadow',
    label: 'ad-hoc box-shadow colour',
    hint: 'use var(--os-menu-shadow) or var(--os-modal-shadow); tiles have none',
    match: (line) => {
      const m = line.match(/box-shadow\s*:\s*[^;}]+/g) || [];
      // `inset` accent bars are a layout device, not an elevation — and a
      // shadow already built from a var() is by definition tokenised.
      return m.filter((decl) => /rgba?\(|#[0-9a-fA-F]{3,8}\b/.test(decl)
        && !/var\(--os-/.test(decl)
        && !/\binset\b/.test(decl)
        && !onlyScrimColours(decl));
    },
  },
];

export function scanCss(css, filename) {
  const lines = stripRootBlocks(css).split('\n');
  const findings = [];
  lines.forEach((line, i) => {
    if (line.includes('token-ok')) return;
    for (const rule of RULES) {
      for (const sample of rule.match(line)) {
        findings.push({ file: filename, line: i + 1, rule: rule.id, sample: sample.trim().slice(0, 70) });
      }
    }
  });
  return findings;
}

export function scanAll(files = SCANNED_FILES) {
  const findings = [];
  for (const file of files) {
    findings.push(...scanCss(readFileSync(file, 'utf8'), relative(ROOT, file)));
  }
  return findings;
}

export function countByRule(findings) {
  const counts = {};
  for (const rule of RULES) counts[rule.id] = 0;
  for (const f of findings) counts[f.rule]++;
  return counts;
}

export function loadBaseline() {
  try {
    return JSON.parse(readFileSync(BASELINE_JSON, 'utf8')).limits || {};
  } catch (_) {
    return {};
  }
}

/** Categories where the current count exceeds the accepted baseline. */
export function findRegressions(counts, baseline) {
  return RULES
    .map((rule) => ({
      rule: rule.id,
      label: rule.label,
      hint: rule.hint,
      current: counts[rule.id] || 0,
      allowed: baseline[rule.id] ?? 0,
    }))
    .filter((r) => r.current > r.allowed);
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const findings = scanAll();
  const counts = countByRule(findings);

  if (process.argv.includes('--write-baseline')) {
    writeFileSync(BASELINE_JSON, JSON.stringify({
      _comment: [
        'Accepted design-token debt in the stylesheets, as of the last regeneration.',
        'check-tokens.mjs fails when a category exceeds its limit here, so this is a',
        'RATCHET: pre-existing violations are tolerated, new ones are not.',
        'After migrating rules onto tokens, re-run with --write-baseline to lock in',
        'the lower numbers so the debt can never climb back:',
        '  node scripts/check-tokens.mjs --write-baseline',
        'Never raise a limit to make a build pass — tokenise the new CSS instead, or',
        'mark a reviewed exception on the line with a /* token-ok */ comment.',
      ],
      limits: counts,
    }, null, 2) + '\n');
    console.log(`Wrote token baseline (${findings.length} accepted violations):`);
    for (const rule of RULES) console.log(`  ${String(counts[rule.id]).padStart(4)}  ${rule.label}`);
    process.exit(0);
  }

  const regressions = findRegressions(counts, loadBaseline());

  if (regressions.length === 0) {
    console.log(`✓ check-tokens: no new token drift (${findings.length} pre-existing, accepted via scripts/token-baseline.json)`);
    process.exit(0);
  }

  console.error('✗ check-tokens: design-token drift increased:\n');
  for (const r of regressions) {
    console.error(`  ${r.label}: ${r.current} (allowed ${r.allowed}) — ${r.hint}`);
    findings
      .filter((f) => f.rule === r.rule)
      .slice(-Math.min(8, r.current - r.allowed))
      .forEach((f) => console.error(`      ${f.file}:${f.line}  ${f.sample}`));
    console.error('');
  }
  console.error('Tokenise the new CSS (see src/styles/one-style.css), or mark a reviewed');
  console.error('exception on the line with /* token-ok */. Do not raise the baseline.');
  process.exit(1);
}
