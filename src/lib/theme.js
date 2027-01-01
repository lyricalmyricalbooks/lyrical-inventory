/**
 * theme.js — appearance preference: storage, resolution, and application.
 *
 * Three preferences, two rendered themes:
 *
 *   'system' (default) — follow the device, live.
 *   'light' / 'dark'   — stay on that one whatever the device says.
 *
 * <html data-theme> always carries the theme on screen ('light' or 'dark'), so
 * the stylesheets have one night-mode selector: [data-theme="dark"]. What the
 * publisher picked is kept in storage, not on the page; features/theme-controls.js
 * listens for the device changing while the pick is 'system'. The .theme-dark
 * and .theme-light classes say the same thing for older rules and scripts.
 *
 * Kept free of DOM lookups by id and of app imports so it is unit-testable and
 * so the pre-paint bootstrap in index.html can inline the same logic.
 */

import { getLocalStorage } from '../data/device.js';

export const THEME_STORAGE_KEY = 'lm-theme';

/** Preferences the app will accept. Anything else falls back to 'system'. */
export const THEME_PREFERENCES = ['system', 'light', 'dark'];

/** The <meta name="theme-color"> value per resolved theme — the page
 *  ground of one-style.css, so the mobile
 *  browser/PWA status bar blends seamlessly into the top bar. */
export const THEME_COLORS = { light: '#EFEDE8', dark: '#171614' };

/**
 * Narrows an arbitrary value (localStorage returns strings, null, or whatever
 * an older build wrote) to a valid preference.
 */
export function normalizeThemePreference(value) {
  return THEME_PREFERENCES.includes(value) ? value : 'system';
}

/**
 * Reads the stored preference. Storage access throws in Safari private mode
 * and when cookies are blocked, so this never propagates — appearance is not
 * worth breaking boot over.
 */
export function readThemePreference(storage = getLocalStorage()) {
  try {
    return normalizeThemePreference(storage?.getItem(THEME_STORAGE_KEY));
  } catch (_) {
    return 'system';
  }
}

/**
 * Persists the preference. 'system' is written explicitly rather than removing
 * the key: "I chose to follow my OS" and "I have never touched this" behave
 * identically today, but only the stored value survives a future default flip.
 */
export function writeThemePreference(preference, storage = getLocalStorage()) {
  try {
    storage?.setItem(THEME_STORAGE_KEY, normalizeThemePreference(preference));
    return true;
  } catch (_) {
    return false;
  }
}

/** preference + OS signal -> the theme actually rendered. */
export function resolveTheme(preference, prefersDark) {
  const pref = normalizeThemePreference(preference);
  if (pref === 'system') return prefersDark ? 'dark' : 'light';
  return pref;
}

/** True when the OS asks for dark. Safe on browsers without matchMedia. */
export function systemPrefersDark(win = globalThis) {
  try {
    return !!win?.matchMedia?.('(prefers-color-scheme: dark)')?.matches;
  } catch (_) {
    return false;
  }
}

/**
 * Writes the resolved theme onto the document.
 *
 * - data-theme and .theme-dark/.theme-light carry the theme on screen.
 * - <meta name="theme-color"> is updated so the PWA status bar tracks.
 *
 * Returns the resolved theme.
 * @param {string} preference
 * @param {{ document?: Document, prefersDark?: boolean }} [options]
 */
export function applyThemeToDocument(preference, { document: doc = globalThis.document, prefersDark } = {}) {
  const pref = normalizeThemePreference(preference);
  const dark = prefersDark === undefined ? systemPrefersDark() : prefersDark;
  const resolved = resolveTheme(pref, dark);
  const root = doc?.documentElement;
  if (!root) return resolved;

  root.setAttribute('data-theme', resolved);

  root.classList.toggle('theme-dark', resolved === 'dark');
  root.classList.toggle('theme-light', resolved === 'light');

  // The pre-paint bootstrap in index.html paints <html> inline to kill the
  // launch flash. By the time this runs the stylesheet owns the background, so
  // that inline value has to go — left in place it would pin the page dark
  // through a later switch to light.
  root.style?.removeProperty?.('background-color');

  const meta = doc.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEME_COLORS[resolved]);

  return resolved;
}

/** Human-readable labels for the appearance control and its toasts. */
export const THEME_LABELS = { system: 'Auto', light: 'Light', dark: 'Dark' };

/**
 * Order used by the three-way cycle: Auto → Light → Dark → Auto.
 */
export function nextThemePreference(preference) {
  const i = THEME_PREFERENCES.indexOf(normalizeThemePreference(preference));
  return THEME_PREFERENCES[(i + 1) % THEME_PREFERENCES.length];
}

/**
 * What the one-tap header button should set, given the theme currently ON
 * SCREEN (not the stored preference).
 *
 * Two decisions are baked in here rather than at the call site, because both
 * are easy to get wrong and neither is obvious from the outside:
 *
 *  - It reads the RESOLVED theme. Under a 'system' preference the stored value
 *    is 'system', which says nothing about what the user is looking at; a
 *    toggle keyed off the preference would flip to 'light' for someone already
 *    staring at a dark screen.
 *  - It always returns an EXPLICIT preference, never 'system'. Tapping a
 *    light/dark button IS a choice; handing control back to the OS would quietly
 *    undo it at sunset. 'Auto' stays reachable in the three-way control.
 */
export function oppositeThemePreference(resolvedTheme) {
  return resolvedTheme === 'dark' ? 'light' : 'dark';
}
