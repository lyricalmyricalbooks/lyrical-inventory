/**
 * check-contrast.mjs — static guard against low-contrast text in the app's markup.
 *
 * Computes real WCAG 2.1 contrast ratios (not a light/dark guess): it walks
 * the markup tracking the *resolved* effective background and text colour
 * at each tag (inheriting through ancestors, compositing alpha, resolving
 * CSS custom properties from src/styles/one-style.css's `:root` block), and flags any
 * point where the ratio drops below the WCAG AA threshold (4.5:1 normal
 * text, 3:1 large text — see isLargeText below).
 *
 * BOTH THEMES ARE SWEPT. index.html is walked once per shipped palette:
 * light, and light-with-its night block overlaid. A single light-only sweep was correct when light
 * was the only palette; it stopped being correct the moment dark mode landed,
 * because an inline `color:var(--os-muted)` resolves to a different RGB pair per
 * theme and can clear AA on cream while failing on charcoal. Findings are
 * keyed by RESOLVED colour, so the two sweeps produce disjoint keys and carry
 * separate baselines — a light exemption can never silence dark markup.
 *
 * This catches the bug class found in PR #303/#304 generally, not just the
 * exact light-on-cream shape: any tag that explicitly sets its own `color`
 * is checked against its real resolved background (inherited through
 * ancestors, with alpha-translucent layers composited in) — so it equally
 * catches a low-opacity rgba() caption that looks fine in isolation but
 * composites to a poor ratio against the card behind it, or a mid-tone
 * custom-property pairing that merely "looks dark enough" but fails AA.
 *
 * It only checks tags with an explicit inline (or class-driven, see
 * CLASS_PAIRS/CLASS_TEXT_TOKENS below) `color`, not every tag that merely
 * inherits text colour — verifying *inherited* text would also require
 * modeling every CSS-class-driven colour in the style sheets (.kpi-label,
 * .header-wordmark, .section-hed, …), which this script intentionally
 * doesn't attempt. It is a tokenizer over inline styles plus a small
 * explicit table of this app's component classes (.app-header, .card,
 * .modal, .pill.*, .btn.*, .kpi-value.*, …) — not a full CSS cascade engine.
 * Backgrounds it cannot resolve (gradients, url(), currentColor, unknown
 * vars) mark that subtree "unknown" and are silently skipped rather than
 * guessed at, so the script trades a little blindness for no false alarms
 * on decorative gradients.
 *
 * Pre-existing colour pairings that fail strict AA but are this app's
 * established secondary/meta-text design language (e.g. var(--os-muted) muted
 * labels, used 80+ times) are recorded in scripts/contrast-baseline.json so
 * the checker gates on new regressions rather than failing on every
 * already-shipped screen — see loadBaseline()/partitionFindings() below.
 *
 * RENDERED HTML IS SWEPT TOO. index.html is only the app's skeleton; the
 * screens a publisher reads during a sale — POS cart rows, order history, the
 * expense ledger — are built as template literals in src/main.js and
 * src/features/*.js and never appear in it. Those fragments are extracted and
 * walked with an UNKNOWN root background, so a tag is checked only once the
 * fragment itself establishes one (see scanJsSources).
 *
 * Run standalone (`node scripts/check-contrast.mjs`) or via the Vitest
 * suite (test/contrast.test.js).
 */
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, relative, resolve } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const INDEX_HTML = join(__dirname, '..', 'index.html');
/** The one list of colours, day and night. */
export const STYLE_CSS = join(__dirname, '..', 'src', 'styles', 'one-style.css');
export const BASELINE_JSON = join(__dirname, 'contrast-baseline.json');

/** Palettes this script sweeps index.html against. Both ship, so both gate. */
export const THEMES = ['light', 'dark'];

const WCAG_AA_NORMAL = 4.5;
const WCAG_AA_LARGE = 3.0;

// ---------------------------------------------------------------------------
// :root custom-property resolution
// ---------------------------------------------------------------------------

/** Parses declarations out of a `<selector> { … }` body into a name -> value map. */
function parseDeclarations(body, into = new Map()) {
  for (const decl of body.split(';')) {
    const m = decl.match(/--([\w-]+)\s*:\s*(.+)/s);
    if (m) into.set(m[1].trim(), m[2].trim());
  }
  return into;
}

export function parseRootVars(css) {
  const rootMatch = css.match(/:root\s*\{([^}]*)\}/);
  return rootMatch ? parseDeclarations(rootMatch[1]) : new Map();
}

/** name -> value map for a theme. Night re-points only the values it changes; the rest keep their day value. */
export function paletteFor(theme, css) {
  const vars = parseRootVars(css);
  const night = theme === 'dark' && css.match(/\[data-theme="dark"\]\s*\{([^}]*)\}/);
  return night ? parseDeclarations(night[1], vars) : vars;
}

function resolveVarChain(name, vars, seen = new Set()) {
  if (seen.has(name)) return null;
  seen.add(name);
  const val = vars.get(name);
  if (val === undefined) return null;
  const m = val.match(/^var\(\s*--([\w-]+)\s*\)$/i);
  return m ? resolveVarChain(m[1], vars, seen) : val;
}

// ---------------------------------------------------------------------------
// Colour parsing: var()/hex/rgb(a)/named -> {r,g,b,a}
// ---------------------------------------------------------------------------

const NAMED_COLORS = {
  white: { r: 255, g: 255, b: 255, a: 1 },
  black: { r: 0, g: 0, b: 0, a: 1 },
  transparent: { r: 0, g: 0, b: 0, a: 0 },
};

function hexToRgba(hex) {
  let h = hex;
  if (h.length === 3 || h.length === 4) {
    h = [...h].map(c => c + c).join('');
  }
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
  return { r, g, b, a };
}

export function makeColorResolver(vars) {
  function resolve(raw, seen = new Set()) {
    if (!raw) return null;
    const v = raw.trim();
    if (seen.has(v)) return null;
    seen.add(v);

    let m = v.match(/^var\(\s*--([\w-]+)\s*\)$/i);
    if (m) {
      const inner = resolveVarChain(m[1], vars);
      return inner ? resolve(inner, seen) : null;
    }

    m = v.match(/^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
    if (m) return hexToRgba(m[1].toLowerCase());

    m = v.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+))?\)$/i);
    if (m) {
      return {
        r: parseFloat(m[1]), g: parseFloat(m[2]), b: parseFloat(m[3]),
        a: m[4] !== undefined ? parseFloat(m[4]) : 1,
      };
    }

    const lower = v.toLowerCase();
    if (lower === 'inherit' || lower === 'initial' || lower === 'unset' || lower === 'none') return null;
    if (NAMED_COLORS[lower]) return NAMED_COLORS[lower];

    return null; // gradient, currentColor, unrecognised var, etc.
  }
  return resolve;
}

function compositeOver(fg, bg) {
  const a = fg.a ?? 1;
  if (a >= 1) return { r: fg.r, g: fg.g, b: fg.b };
  if (a <= 0) return { r: bg.r, g: bg.g, b: bg.b };
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
  };
}

// ---------------------------------------------------------------------------
// WCAG relative luminance / contrast ratio
// ---------------------------------------------------------------------------

function srgbChannelToLinear(c) {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance({ r, g, b }) {
  return 0.2126 * srgbChannelToLinear(r) + 0.7152 * srgbChannelToLinear(g) + 0.0722 * srgbChannelToLinear(b);
}

function rgbHex({ r, g, b }) {
  const ch = v => Math.round(v).toString(16).padStart(2, '0');
  return `#${ch(r)}${ch(g)}${ch(b)}`;
}

export function contrastRatio(c1, c2) {
  const L1 = relativeLuminance(c1);
  const L2 = relativeLuminance(c2);
  const lighter = Math.max(L1, L2);
  const darker = Math.min(L1, L2);
  return (lighter + 0.05) / (darker + 0.05);
}

// ---------------------------------------------------------------------------
// Known component classes that set background/color independent of inline
// style — a deliberately small, explicit table (not a CSS cascade engine).
// Keep in sync with src/styles/parts.css if these selectors change.
// ---------------------------------------------------------------------------

const DARK_BG_CLASSES = new Set(['gas-code-container']);
// Every entry is a value from one-style.css, never a literal, so night is checked for real.
const CLASS_BG = {
  'gas-code-header': 'var(--os-rail)',
  card: 'var(--os-tile)',
  'store-card': 'var(--os-tile)',
  'tbl-wrap': 'var(--os-tile)',
  'needs-you-line': 'var(--os-tile)',
  'count-pill': 'var(--os-tile)',
  modal: 'var(--os-tile)',
};

// className -> { base, modifiers: { modifierClass -> color } }
const CLASS_TEXT_TOKENS = {
  'page-line': { base: 'var(--os-muted)', modifiers: {} },
  'needs-you-sum': { base: 'var(--os-muted)', modifiers: {} },
};

// className -> { modifierClass -> {background, color} }, the parts that pair a background with a text colour.
// Matched to src/styles/parts.css.
const TAB = { __default: { background: 'var(--os-tile)', color: 'var(--os-ink)' }, active: { background: 'var(--os-ink)', color: 'var(--os-on-ink)' } };
const CLASS_PAIRS = {
  pill: {
    __default: { background: 'var(--os-inset)', color: 'var(--os-second)' },
    gold: { background: 'var(--os-apricot)', color: 'var(--os-on-colour)' },
    green: { background: 'var(--os-mint)', color: 'var(--os-on-colour)' },
    amber: { background: 'var(--os-apricot)', color: 'var(--os-on-colour)' },
    red: { background: 'var(--os-red)', color: 'var(--os-text-bad)' },
  },
  btn: {
    __default: { background: 'var(--os-tile)', color: 'var(--os-ink)' },
    gold: { background: 'var(--os-ink)', color: 'var(--os-on-ink)' },
    ink: { background: 'var(--os-ink)', color: 'var(--os-on-ink)' },
    'danger-btn': { background: 'var(--os-tile)', color: 'var(--os-text-bad)' },
  },
  'modal-tab-btn': TAB, 'settings-sub-tab': TAB, 'pos-subtab-btn': TAB,
};

function classStyle(classes) {
  const set = new Set(classes);
  let background;
  let color;

  if ([...set].some(c => DARK_BG_CLASSES.has(c))) background = 'var(--os-rail)';
  for (const [cls, bg] of Object.entries(CLASS_BG)) if (set.has(cls)) background = bg;

  for (const [base, spec] of Object.entries(CLASS_TEXT_TOKENS)) {
    if (!set.has(base)) continue;
    color = spec.base;
    for (const [mod, modColor] of Object.entries(spec.modifiers)) if (set.has(mod)) color = modColor;
  }

  for (const [base, spec] of Object.entries(CLASS_PAIRS)) {
    if (!set.has(base)) continue;
    let pair = spec.__default;
    for (const [mod, modPair] of Object.entries(spec)) {
      if (mod !== '__default' && set.has(mod)) pair = modPair;
    }
    if (pair) { background = pair.background; color = pair.color; }
  }

  return { background, color };
}

// ---------------------------------------------------------------------------
// Inline style parsing
// ---------------------------------------------------------------------------

function extractProp(style, prop) {
  const re = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'i');
  const m = style.match(re);
  return m ? m[1].trim() : null;
}

/** A size typed in px; anything else stays unknown and takes the strict threshold. */
export function resolveFontSize(raw) {
  const px = raw?.match(/^([\d.]+)px/);
  return px ? parseFloat(px[1]) : null;
}

export function isLargeText(style) {
  const fsMatch = style.match(/(?:^|;)\s*font-size\s*:\s*([^;]+)/i);
  const fontSize = resolveFontSize(fsMatch && fsMatch[1].trim());
  if (fontSize == null) return false; // unknown size -> assume normal (stricter threshold)
  const fwMatch = style.match(/(?:^|;)\s*font-weight\s*:\s*(\d+|bold|bolder)/i);
  const weight = fwMatch ? fwMatch[1].toLowerCase() : null;
  const isBold = weight === 'bold' || weight === 'bolder' || (weight && parseInt(weight, 10) >= 700);
  if (fontSize >= 24) return true;
  if (fontSize >= 18.5 && isBold) return true;
  return false;
}

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

const TAG_RE = /<\/?([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;

function getAttr(attrs, name) {
  const m = attrs.match(new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i'));
  return m ? (m[2] ?? m[3] ?? '') : '';
}

function getClasses(attrs) {
  return getAttr(attrs, 'class').split(/\s+/).filter(Boolean);
}

function lineOf(html, index) {
  return html.slice(0, index).split('\n').length;
}

// Color-emoji glyphs (📤, 📊, 🧾, …) render from their own embedded colour,
// not the CSS `color` property — an icon badge styled `color:var(--text2)`
// around a single emoji isn't a real contrast bug. Narrow on purpose: only
// skip short, letter/digit-free content that actually contains an emoji
// codepoint, so real (non-Latin) text content still gets checked.
const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2190}-\u{21FF}\u{2B00}-\u{2BFF}]/u;

function isEmojiOnlyContent(html, afterIndex) {
  const nextTagIdx = html.indexOf('<', afterIndex);
  if (nextTagIdx === -1) return false;
  const content = html.slice(afterIndex, nextTagIdx).trim();
  if (!content || content.length > 8) return false;
  if (/[A-Za-z0-9]/.test(content)) return false;
  return EMOJI_RE.test(content);
}

function resolveBackground(raw, parentBg, resolveColor) {
  if (!raw) return parentBg;
  const lower = raw.toLowerCase();
  if (lower === 'transparent' || lower === 'none' || lower === 'inherit') return parentBg;
  const parsed = resolveColor(raw);
  if (!parsed) return null; // unresolvable (gradient, url(), unknown var) -> unknown
  if ((parsed.a ?? 1) >= 1) return { r: parsed.r, g: parsed.g, b: parsed.b };
  if (!parentBg) return null; // need a known parent to composite a translucent layer
  return compositeOver(parsed, parentBg);
}

function resolveText(raw, ownBg, resolveColor) {
  if (!raw) return undefined; // "not set" — caller decides whether to inherit
  const parsed = resolveColor(raw);
  if (!parsed) return null; // unresolvable -> unknown
  if ((parsed.a ?? 1) >= 1) return { r: parsed.r, g: parsed.g, b: parsed.b };
  if (!ownBg) return null;
  return compositeOver(parsed, ownBg);
}

/**
 * Returns an array of { line, tag, ratio, required, textColor, bgColor } findings.
 *
 * `rootBg`/`rootText` seed the ancestry. index.html gets the real page colours,
 * because it IS the page. A fragment lifted out of a template literal gets
 * `null` instead — see scanJsSources for why that distinction is load-bearing.
 */
export function findLowContrastText(html, cssVars, { rootBg, rootText } = {}) {
  const resolveColor = makeColorResolver(cssVars);
  const findings = [];

  const seedBg = rootBg === undefined ? resolveColor('var(--os-ground)') : rootBg;
  const seedText = rootText === undefined ? resolveColor('var(--os-ink)') : rootText;
  const stack = [{ bg: seedBg, text: seedText }];

  let m;
  TAG_RE.lastIndex = 0;
  while ((m = TAG_RE.exec(html)) !== null) {
    const [, rawTag, attrs, selfClose] = m;
    const tag = rawTag.toLowerCase();
    const isClose = m[0].startsWith('</');

    if (isClose) {
      if (stack.length > 1) stack.pop();
      continue;
    }

    const parent = stack[stack.length - 1];
    const style = getAttr(attrs, 'style');
    const classes = getClasses(attrs);
    const cls = classStyle(classes);

    const rawBg = extractProp(style, 'background(?:-color)?') ?? cls.background ?? null;
    const rawColor = extractProp(style, 'color') ?? cls.color ?? null;

    const ownBg = rawBg ? resolveBackground(rawBg, parent.bg, resolveColor) : parent.bg;
    const ownText = rawColor !== null
      ? (resolveText(rawColor, ownBg, resolveColor) ?? null)
      : parent.text;

    // Only check where this tag explicitly sets its own text colour. Inferring
    // contrast for *inherited* text would also need every CSS-class-driven
    // colour in the style sheets (.kpi-label, .header-wordmark, .section-hed, …) to
    // be modeled — this script intentionally doesn't attempt a full cascade,
    // so an unstyled container is assumed to get correct colour from a class
    // this script doesn't track, not flagged as broken.
    const reviewedOk = /contrast-ok/i.test(style);
    const emojiOnly = isEmojiOnlyContent(html, m.index + m[0].length);
    if (rawColor && ownBg && ownText && !reviewedOk && !emojiOnly) {
      const ratio = contrastRatio(ownText, ownBg);
      const required = isLargeText(style) ? WCAG_AA_LARGE : WCAG_AA_NORMAL;
      if (ratio < required) {
        // `key` identifies the *resolved* colour pairing (not the raw token,
        // which can be the ambiguous literal "(inherited)" for many distinct
        // actual backgrounds) — this is what scripts/contrast-baseline.json
        // entries are keyed by.
        findings.push({
          line: lineOf(html, m.index),
          tag,
          ratio: Math.round(ratio * 100) / 100,
          required,
          textColor: rawColor ?? '(inherited)',
          bgColor: rawBg ?? '(inherited)',
          key: `${rgbHex(ownText)}::${rgbHex(ownBg)}`,
        });
      }
    }

    const isVoid = VOID_TAGS.has(tag) || selfClose === '/';
    if (!isVoid) stack.push({ bg: ownBg, text: ownText });
  }
  return findings;
}

// ---------------------------------------------------------------------------
// Rendered HTML — the template literals in src/main.js and src/features/*.js
//
// index.html is the app's skeleton. The screens a publisher actually reads
// during a sale — POS cart rows, order history, the expense ledger, consignment
// tables — are built as HTML strings in JS and never appear in it. Checking
// only index.html left the larger half of the app's inline styles unverified.
// ---------------------------------------------------------------------------

/**
 * Every template literal in a JS source, with its offset.
 *
 * Hand-rolled rather than regex because interpolations nest: `${xs.map(x =>
 * `<td>${x}</td>`).join('')}` contains a whole second literal, and a regex that
 * stops at the first backtick would truncate the outer one mid-tag and invent
 * unbalanced markup. Tracks backtick depth, `${` depth, and escapes.
 */
export function extractTemplateLiterals(js) {
  const out = [];
  let i = 0;
  while (i < js.length) {
    if (js[i] === '\\') { i += 2; continue; }
    // Skip over line and block comments, and over quoted strings, so a
    // backtick inside one of them cannot open a phantom literal.
    if (js.startsWith('//', i)) { const nl = js.indexOf('\n', i); i = nl === -1 ? js.length : nl; continue; }
    if (js.startsWith('/*', i)) { const end = js.indexOf('*/', i + 2); i = end === -1 ? js.length : end + 2; continue; }
    if (js[i] === '"' || js[i] === "'") {
      const quote = js[i];
      i += 1;
      while (i < js.length && js[i] !== quote) { i += js[i] === '\\' ? 2 : 1; }
      i += 1;
      continue;
    }
    if (js[i] !== '`') { i += 1; continue; }

    const start = i;
    i += 1;
    let depth = 0; // ${ } nesting inside this literal
    while (i < js.length) {
      const c = js[i];
      if (c === '\\') { i += 2; continue; }
      if (c === '$' && js[i + 1] === '{') { depth += 1; i += 2; continue; }
      if (c === '}' && depth > 0) { depth -= 1; i += 1; continue; }
      if (c === '`' && depth === 0) { i += 1; break; }
      // A nested literal inside an interpolation: let the outer scan run
      // through it, and pick it up separately on its own pass.
      i += 1;
    }
    out.push({ text: js.slice(start, i), index: start });
  }
  return out;
}

/** A literal is worth walking only if it opens a real tag. */
const HTML_LITERAL_RE = /<\s*(div|span|td|tr|th|tbody|thead|table|button|p|h[1-6]|label|input|select|option|section|a|ul|ol|li|strong|b|em|small|img|svg)\b/i;

/**
 * Blanks `${…}` interpolations, preserving length and newlines.
 *
 * The value of an interpolation is unknowable statically, so blanking is the
 * honest move: `style="color:${c}"` becomes an unresolvable colour, which the
 * walker already treats as "unknown" and skips rather than guessing. Preserving
 * length and newlines keeps reported line numbers exact.
 */
export function blankInterpolations(text) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] === '$' && text[i + 1] === '{') {
      let depth = 1;
      let j = i + 2;
      while (j < text.length && depth > 0) {
        if (text[j] === '{') depth += 1;
        else if (text[j] === '}') depth -= 1;
        j += 1;
      }
      out += text.slice(i, j).replace(/[^\n]/g, ' ');
      i = j;
      continue;
    }
    out += text[i];
    i += 1;
  }
  return out;
}

/** { fragment, line } for every HTML-ish template literal in a JS source. */
export function htmlFragments(js) {
  return extractTemplateLiterals(js)
    .filter(({ text }) => HTML_LITERAL_RE.test(text))
    .map(({ text, index }) => ({
      fragment: blankInterpolations(text),
      line: js.slice(0, index).split('\n').length,
    }));
}

/**
 * Walks the rendered-HTML fragments of the given sources.
 *
 * Seeded with an UNKNOWN root background, which is the whole design of this
 * sweep. A fragment's real parent lives somewhere else entirely — a POS cart row
 * is injected into a card, a header menu item into an ink panel — and assuming
 * the page background would flag every light-on-dark label in the app as broken.
 * With an unknown root, a tag is only checked once the fragment ITSELF
 * establishes a background, so what survives is the genuinely self-contained
 * bug: a `style="background:…;color:…"` pair that is wrong on its own terms.
 */
export function scanJsSources(sources, cssVars) {
  const findings = [];
  for (const { file, source } of sources) {
    for (const { fragment, line } of htmlFragments(source)) {
      for (const f of findLowContrastText(fragment, cssVars, { rootBg: null, rootText: null })) {
        findings.push({ ...f, file, line: line + f.line - 1 });
      }
    }
  }
  return findings;
}

/** The JS sources that render HTML, read off disk so a new module is covered. */
export function jsRenderSources(root = join(__dirname, '..')) {
  const files = [join(root, 'src', 'main.js')];
  const featureDir = join(root, 'src', 'features');
  if (existsSync(featureDir)) {
    for (const f of readdirSync(featureDir).filter(n => n.endsWith('.js')).sort()) {
      files.push(join(featureDir, f));
    }
  }
  return files.map(file => ({ file: relative(root, file), source: readFileSync(file, 'utf8') }));
}

// ---------------------------------------------------------------------------
// Theme-blind literal text colours in rendered HTML
//
// A hardcoded dark `color:` cannot follow the theme. On a surface that flips it
// is invisible in dark mode, and unlike a token there is no cascade to save it.
// The only place one is correct is a permanently-light DOCUMENT — a printed
// sheet, an invoice email, an email preview — which is why this is an allowlist
// of builders rather than a heuristic. A new one has to be named to be allowed.
// ---------------------------------------------------------------------------

/**
 * Functions whose HTML is a document or a fixed-dark console, not app chrome.
 * Their colours are deliberately literal: an invoice a store receives is ink on
 * white whatever the operator's screen is set to, and `var()` does not survive
 * a mail client at all.
 */
export const DOCUMENT_BUILDERS = new Set([
  'buildInvoiceEmailHTML',        // outgoing invoice email
  'invoiceEmailPlainText',        // its plain-text twin
  '_emailBodyToReceiptFile',      // receipt saved to disk
  'updateCampaignPreview',        // in-app mock of an outgoing email
  'openOcEmailPreviewModal',      // open-call email preview
  'sendOcBulkEmails',             // open-call email body + send log
  'sendEach',                     // the same send log, one person at a time
  'tripPage',                     // printed trip report
  'printInventoryValuationReport',// printed valuation report
  'tallySheetHtml',               // printed fair tally sheet
  'payCodesPage',                 // printed payment QR sheet
  'packingListHtml',              // printed fair packing list
  'openPrintWindow',              // the fair sheets' print window, its own document
  'renderOpenCall',               // fixed-dark diagnostics console
  'sendNextCampaignEmail',        // fixed-dark send log
  'buildStandaloneInvoiceHTML',   // downloaded/printed invoice — its own document, no :root
  'buildInvoiceJsPdf',            // off-screen holder rasterised into the invoice PDF
]);

/** Nearest preceding top-level declaration name, for attributing a fragment. */
function enclosingTopLevelName(lines, lineNumber) {
  for (let i = lineNumber - 1; i >= 0; i--) {
    const m = lines[i].match(
      /^(?:export\s+)?(?:async\s+)?function\s+([\w$]+)|^(?:export\s+)?(?:const|let|var)\s+([\w$]+)\s*=/,
    );
    if (m) return m[1] || m[2];
  }
  return '(top-level)';
}

/** Relative luminance of a resolved colour. */
function luminanceOf({ r, g, b }) {
  const ch = (c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
}

/**
 * Flags hardcoded DARK text colours in rendered HTML outside the document
 * builders. Threshold is luminance < 0.5 — a colour that light or darker cannot
 * read against the dark theme's #14110d page under any circumstances.
 */
export function findThemeBlindTextColours(sources, cssVars) {
  const resolve = makeColorResolver(cssVars);
  const findings = [];

  for (const { file, source } of sources) {
    const lines = source.split('\n');
    for (const { fragment, line } of htmlFragments(source)) {
      for (const m of fragment.matchAll(/(?<!-)color:\s*(#[0-9a-fA-F]{3,8})\b/g)) {
        const colour = resolve(m[1]);
        if (!colour || luminanceOf(colour) >= 0.5) continue;
        const at = line + fragment.slice(0, m.index).split('\n').length - 1;
        const owner = enclosingTopLevelName(lines, at);
        if (DOCUMENT_BUILDERS.has(owner)) continue;
        findings.push({ file, line: at, colour: m[1], owner });
      }
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------
// Baseline — pre-existing, accepted colour pairings (e.g. this app's
// established muted/secondary-text palette) recorded by resolved RGB pair
// so the checker gates on *new* regressions without relitigating every
// already-shipped screen. See scripts/contrast-baseline.json.
// ---------------------------------------------------------------------------

export function loadBaseline(path = BASELINE_JSON, theme = 'light') {
  try {
    const data = JSON.parse(readFileSync(path, 'utf8'));
    // `themes.<name>.accepted` is the current shape; a bare top-level
    // `accepted` is the pre-dark-mode file and is read as the light baseline,
    // so an un-regenerated checkout degrades to the old behaviour rather than
    // silently accepting everything.
    const accepted = data.themes?.[theme]?.accepted ?? (theme === 'light' ? data.accepted ?? [] : []);
    return new Set(accepted.map(e => e.key));
  } catch {
    return new Set();
  }
}

/** Splits findings into { fresh, known } using a Set of baseline keys. */
export function partitionFindings(findings, baselineKeys) {
  const fresh = [];
  const known = [];
  for (const f of findings) (baselineKeys.has(f.key) ? known : fresh).push(f);
  return { fresh, known };
}

/**
 * Sweeps index.html once per shipped theme.
 *
 * A single light-only sweep was true when light was the only palette. It stopped
 * being true the moment night mode landed: an inline `color:var(--os-muted)`
 * resolves to a different RGB pair per theme, so a rule can clear AA on cream
 * and fail on charcoal with nothing to catch it. Findings are keyed by RESOLVED
 * colour, so the two sweeps produce disjoint keys and need separate baselines.
 */
export function scanThemes(html, css, themes = THEMES, jsSources = jsRenderSources()) {
  return themes.map((theme) => {
    const palette = paletteFor(theme, css);
    return {
      theme,
      findings: [
        ...findLowContrastText(html, palette).map(f => ({ ...f, file: 'index.html' })),
        ...scanJsSources(jsSources, palette),
      ],
    };
  });
}

/** Collapses findings to one entry per resolved pairing, for the baseline file. */
function toAcceptedEntries(findings) {
  const byKey = new Map();
  for (const f of findings) {
    if (!byKey.has(f.key)) {
      byKey.set(f.key, { key: f.key, textColor: f.textColor, bgColor: f.bgColor, ratio: f.ratio, count: 0 });
    }
    byKey.get(f.key).count++;
  }
  return [...byKey.values()].sort((a, b) => a.ratio - b.ratio);
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const html = readFileSync(INDEX_HTML, 'utf8');
  const styleCss = readFileSync(STYLE_CSS, 'utf8');
  const jsSources = jsRenderSources();
  const sweeps = scanThemes(html, styleCss, THEMES, jsSources);

  if (process.argv.includes('--write-baseline')) {
    const out = {
      _comment: [
        "Pre-existing colour pairings that fail strict WCAG AA (4.5:1 normal / 3:1 large)",
        "but are this app's established secondary/meta-text design language, used",
        "consistently across many screens (var(--os-muted) muted labels, var(--os-ink)",
        "accent labels/links, low-opacity rgba() captions on dark cards, etc).",
        "Recorded here so npm run lint:contrast / tests/contrast.test.js gate on NEW",
        'regressions instead of failing on every pre-existing screen. "count" is how',
        "many places (across index.html and the rendered HTML in src/) use this exact",
        "resolved colour pairing as of the",
        "last regeneration — informational only, not enforced.",
        "",
        "Keyed per THEME: index.html is swept once against the light palette and",
        "once against the night colours, and an inline colour resolves to a",
        "different RGB pair in each — so the two sweeps never share a key and an",
        "entry accepted for light does not silence the same markup on dark.",
        "Regenerate after an intentional palette change with:",
        "  node scripts/check-contrast.mjs --write-baseline",
      ],
      themes: Object.fromEntries(
        sweeps.map(({ theme, findings }) => [theme, { accepted: toAcceptedEntries(findings) }]),
      ),
    };
    writeFileSync(BASELINE_JSON, JSON.stringify(out, null, 2) + '\n');
    for (const { theme, findings } of sweeps) {
      const n = out.themes[theme].accepted.length;
      const fromJs = findings.filter(f => f.file !== 'index.html').length;
      console.log(`  ${theme.padEnd(5)} ${String(n).padStart(4)} baseline entries (covering ${findings.length} findings: ${findings.length - fromJs} index.html, ${fromJs} rendered)`);
    }
    console.log('Wrote scripts/contrast-baseline.json');
    process.exit(0);
  }

  // Rule-level guard, dark palette only — that's the theme the misuse breaks in.
  const darkVars = paletteFor('dark', styleCss);
  const themeBlind = findThemeBlindTextColours(jsSources, darkVars);

  let failed = themeBlind.length > 0;
  const notes = [];

  if (themeBlind.length) {
    console.error(`✗ check-contrast: ${themeBlind.length} hardcoded dark text colour(s) in rendered HTML:`);
    for (const f of themeBlind) console.error(`  ${f.file}:${f.line}  color:${f.colour}  (in ${f.owner})`);
    console.error('');
    console.error('A literal dark colour cannot follow the theme, so it vanishes on the dark');
    console.error('surface. Use --os-ink/--os-second/--os-muted, or — if this really is a printed sheet');
    console.error('or an outgoing email — add the function to DOCUMENT_BUILDERS with a reason.');
    console.error('');
  }

  for (const { theme, findings } of sweeps) {
    const { fresh, known } = partitionFindings(findings, loadBaseline(BASELINE_JSON, theme));
    if (fresh.length === 0) {
      notes.push(`${theme}: ok${known.length ? ` (${known.length} accepted)` : ''}`);
      continue;
    }
    failed = true;
    console.error(`✗ check-contrast [${theme}]: ${fresh.length} new contrast failure(s) (WCAG AA):`);
    for (const f of fresh) {
      console.error(
        `  ${f.file ?? 'index.html'}:${f.line}  <${f.tag}> color:${f.textColor} on background:${f.bgColor}` +
        `  ratio=${f.ratio}:1 (needs ${f.required}:1)`
      );
    }
    console.error('');
  }

  if (!failed) {
    console.log(`✓ check-contrast: no new WCAG AA contrast failures — ${notes.join(', ')}`);
    process.exit(0);
  }
  console.error('Fix the colour, add it to scripts/contrast-baseline.json if it matches an already-accepted pairing, or mark a reviewed exception with `/* contrast-ok */`.');
  console.error('A failure under [dark] only means the markup needs a token that flips — see the night colours.');
  process.exit(1);
}
