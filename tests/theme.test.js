import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  THEME_STORAGE_KEY, THEME_PREFERENCES, THEME_COLORS, THEME_LABELS,
  normalizeThemePreference, readThemePreference, writeThemePreference,
  resolveTheme, systemPrefersDark, applyThemeToDocument, nextThemePreference,
  oppositeThemePreference,
} from '../src/lib/theme.js';
import {
  parseRootVars, makeColorResolver, contrastRatio, paletteFor,
} from '../scripts/check-contrast.mjs';
import { readStyles } from './helpers/styles.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const styleCss = readStyles();
const indexHtml = readFileSync(join(root, 'index.html'), 'utf8');
const themeJs = readFileSync(join(root, 'src/features/theme-controls.js'), 'utf8');

// ---------------------------------------------------------------------------
// Preference plumbing
// ---------------------------------------------------------------------------

/** Minimal Storage stand-in; `fail` makes every call throw the way Safari
 *  private mode and a blocked-cookies profile do. */
function fakeStorage({ fail = false, seed = {} } = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem(k) { if (fail) throw new Error('denied'); return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { if (fail) throw new Error('denied'); map.set(k, String(v)); },
    _map: map,
  };
}

describe('normalizeThemePreference', () => {
  it('accepts the three real preferences', () => {
    for (const p of THEME_PREFERENCES) expect(normalizeThemePreference(p)).toBe(p);
  });

  it('falls back to system for anything else', () => {
    for (const bad of [null, undefined, '', 'DARK', 'sepia', 0, {}]) {
      expect(normalizeThemePreference(bad)).toBe('system');
    }
  });
});

describe('readThemePreference / writeThemePreference', () => {
  it('round-trips a stored preference', () => {
    const s = fakeStorage();
    expect(writeThemePreference('dark', s)).toBe(true);
    expect(s._map.get(THEME_STORAGE_KEY)).toBe('dark');
    expect(readThemePreference(s)).toBe('dark');
  });

  it('persists an explicit "system" choice rather than deleting the key', () => {
    const s = fakeStorage({ seed: { [THEME_STORAGE_KEY]: 'dark' } });
    writeThemePreference('system', s);
    expect(s._map.get(THEME_STORAGE_KEY)).toBe('system');
  });

  it('sanitises junk already in storage', () => {
    expect(readThemePreference(fakeStorage({ seed: { [THEME_STORAGE_KEY]: 'neon' } }))).toBe('system');
  });

  // Appearance is never worth breaking boot over — both paths swallow.
  it('survives storage that throws', () => {
    expect(readThemePreference(fakeStorage({ fail: true }))).toBe('system');
    expect(writeThemePreference('dark', fakeStorage({ fail: true }))).toBe(false);
    expect(readThemePreference(undefined && null)).toBe('system');
  });
});

describe('resolveTheme', () => {
  it('follows the OS only for "system"', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
  });

  it('lets an explicit choice override the OS in BOTH directions', () => {
    // The light case is the one that regresses silently: a publisher who wants
    // the light UI under bright book-fair lights must keep it on a dark phone.
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });
});

describe('nextThemePreference', () => {
  it('cycles system -> light -> dark -> system', () => {
    expect(nextThemePreference('system')).toBe('light');
    expect(nextThemePreference('light')).toBe('dark');
    expect(nextThemePreference('dark')).toBe('system');
  });
});

describe('oppositeThemePreference', () => {
  it('flips relative to what is on screen', () => {
    expect(oppositeThemePreference('dark')).toBe('light');
    expect(oppositeThemePreference('light')).toBe('dark');
  });

  // The bug this prevents: keying the toggle off the stored PREFERENCE instead
  // of the resolved theme. Under 'system' on a dark phone the preference is
  // 'system', so a preference-keyed toggle would send someone already looking
  // at a dark screen to... dark.
  it('never returns "system", so a tap is not undone at sunset', () => {
    for (const resolved of ['light', 'dark', 'system', undefined, null]) {
      expect(oppositeThemePreference(resolved)).not.toBe('system');
    }
  });

  it('treats anything that is not dark as light-on-screen', () => {
    expect(oppositeThemePreference(undefined)).toBe('dark');
  });
});

describe('systemPrefersDark', () => {
  it('reads matchMedia when present', () => {
    expect(systemPrefersDark({ matchMedia: () => ({ matches: true }) })).toBe(true);
    expect(systemPrefersDark({ matchMedia: () => ({ matches: false }) })).toBe(false);
  });

  it('returns false rather than throwing when matchMedia is missing or broken', () => {
    expect(systemPrefersDark({})).toBe(false);
    expect(systemPrefersDark({ matchMedia() { throw new Error('nope'); } })).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Application to the document
// ---------------------------------------------------------------------------

describe('applyThemeToDocument', () => {
  beforeEach(() => {
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.className = '';
    document.documentElement.style.removeProperty('background-color');
    document.head.innerHTML = '<meta name="theme-color" content="#0e0c0a">';
  });

  const meta = () => document.querySelector('meta[name="theme-color"]').getAttribute('content');

  it('pins an explicit preference with data-theme', () => {
    expect(applyThemeToDocument('dark', { prefersDark: false })).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.classList.contains('theme-dark')).toBe(true);
  });

  // The style sheet has one night block, on data-theme="dark", so "system" is written out as what it resolves to.
  it('writes the resolved theme for "system", whichever way the device is set', () => {
    applyThemeToDocument('system', { prefersDark: false });
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(document.documentElement.classList.contains('theme-light')).toBe(true);
    applyThemeToDocument('system', { prefersDark: true });
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.classList.contains('theme-dark')).toBe(true);
  });

  it('keeps <meta name="theme-color"> in step with the resolved theme', () => {
    applyThemeToDocument('dark', { prefersDark: false });
    expect(meta()).toBe(THEME_COLORS.dark);
    applyThemeToDocument('light', { prefersDark: true });
    expect(meta()).toBe(THEME_COLORS.light);
  });

  // The pre-paint bootstrap paints <html> inline to kill the launch flash.
  // Left behind, that inline value pins the page dark through a later switch.
  it('clears the bootstrap\'s inline background so a switch to light takes', () => {
    document.documentElement.style.backgroundColor = '#14110d';
    applyThemeToDocument('light', { prefersDark: true });
    expect(document.documentElement.style.backgroundColor).toBe('');
  });
});

// ---------------------------------------------------------------------------
// The pre-paint bootstrap duplicates this logic by necessity (an ES module
// import is deferred and would paint first). These guard the duplication.
// ---------------------------------------------------------------------------

describe('index.html theme bootstrap', () => {
  const boot = indexHtml.slice(
    indexHtml.indexOf('<!-- THEME BOOTSTRAP'),
    indexHtml.indexOf('</script>', indexHtml.indexOf('<!-- THEME BOOTSTRAP')),
  );

  it('exists and runs before the module bundle', () => {
    expect(boot).toBeTruthy();
    expect(indexHtml.indexOf('<!-- THEME BOOTSTRAP'))
      .toBeLessThan(indexHtml.indexOf('<script type="module" src="/src/main.js">'));
  });

  it('reads the same storage key the module writes', () => {
    expect(boot).toContain(THEME_STORAGE_KEY);
  });

  it('uses the same dark theme-color as THEME_COLORS', () => {
    expect(boot).toContain(THEME_COLORS.dark);
  });

  it('paints the page colour the stylesheet will settle on', () => {
    expect(boot).toContain(paletteFor('dark', styleCss).get('os-ground'));
  });

  it('writes the resolved theme exactly like applyThemeToDocument', () => {
    expect(boot).toContain("setAttribute('data-theme'");
    expect(boot).not.toContain("removeAttribute('data-theme')");
  });
});

// ---------------------------------------------------------------------------
// One palette, two themes
// ---------------------------------------------------------------------------

describe('night palette', () => {
  const day = parseRootVars(styleCss);
  const night = paletteFor('dark', styleCss);

  it('has one night block and no second copy for the device setting', () => {
    expect(styleCss.match(/\[data-theme="dark"\]\s*\{[^}]*--os-ground/g)).toHaveLength(1);
    expect(styleCss).not.toMatch(/prefers-color-scheme/);
  });

  it('re-points the page, the tile, the ink and the lines', () => {
    for (const name of ['os-ground', 'os-tile', 'os-ink', 'os-muted', 'os-line']) {
      expect(night.get(name), name).toBeTruthy();
      expect(night.get(name), name).not.toBe(day.get(name));
    }
  });

  it.each(['light', 'dark'])('ink and quiet text read on the page and on a tile [%s]', (theme) => {
    const resolve = makeColorResolver(paletteFor(theme, styleCss));
    for (const fg of ['--os-ink', '--os-muted']) {
      for (const bg of ['--os-ground', '--os-tile']) {
        expect(contrastRatio(resolve(`var(${fg})`), resolve(`var(${bg})`)), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// The control itself
// ---------------------------------------------------------------------------

describe('appearance control', () => {
  it('has one home: the More menu in the top bar', () => {
    expect(indexHtml.match(/data-theme-seg/g) ?? []).toHaveLength(1);
    expect(indexHtml).toContain('id="theme-sub-header"');
  });

  it('is announced as a radiogroup', () => {
    expect(indexHtml).toMatch(/role="radiogroup"[^>]*aria-label="Appearance"|aria-label="Appearance"[^>]*role="radiogroup"/);
  });

  it('exposes its handlers to the inline onclick layer', () => {
    expect(themeJs).toMatch(/setThemePreference,\s*cycleThemePreference/);
  });

  it('labels every preference', () => {
    for (const p of THEME_PREFERENCES) expect(THEME_LABELS[p]).toBeTruthy();
  });

});

describe('switching the theme', () => {
  it('exposes toggleTheme to the inline handler layer', () => {
    // main.js is a module, so an inline onclick resolves off window at click
    // time. Missing here = a button that silently does nothing.
    expect(themeJs).toMatch(/setThemePreference,\s*cycleThemePreference,\s*toggleTheme/);
  });

  it('drives the toggle from the RESOLVED theme, not the preference', () => {
    expect(themeJs).toContain('oppositeThemePreference(resolvedTheme)');
    expect(themeJs).toMatch(/resolvedTheme = applyThemeToDocument/);
  });

  it('repaints when the OS flips under a "system" preference', () => {
    // Otherwise the icon keeps advertising the wrong destination after a
    // scheduled night-mode switch.
    const handler = themeJs.slice(themeJs.indexOf("media?.addEventListener"), themeJs.indexOf('} catch (_) { /* matchMedia'));
    expect(handler).toContain('renderThemeControls()');
  });
});

