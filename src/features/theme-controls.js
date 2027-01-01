// Day and night mode: the Appearance buttons, and following the device while
// the choice is "Auto". The choice itself lives in lib/theme.js.
import { exposeToPage, on } from '../lib/actions.js';
import { draw } from '../lib/draw.js';
import { moreIconHtml } from '../lib/more-icons.js';
import {
  THEME_LABELS, THEME_PREFERENCES, applyThemeToDocument, nextThemePreference, normalizeThemePreference, oppositeThemePreference,
  readThemePreference, writeThemePreference,
} from '../lib/theme.js';
import { showToast } from '../lib/toast.js';

let themePreference = readThemePreference();
// The theme actually on screen. Under 'system' that is whatever the device
// says, and the header button has to flip what is on screen, not the choice.
let resolvedTheme = 'light';

const THEME_OPTION_ICONS = { system: moreIconHtml('contrast'), light: moreIconHtml('sun'), dark: moreIconHtml('moon') };
const THEME_SUB_COPY = {
  system: 'Following your device',
  light: 'Always light',
  dark: 'Always dark',
};

/** Draws every [data-theme-seg] group on the page, so they always agree. */
function renderThemeControls() {
  document.querySelectorAll('[data-theme-seg]').forEach((group) => {
    const index = THEME_PREFERENCES.indexOf(themePreference);
    group.style.setProperty('--tseg-index', String(Math.max(0, index)));
    // Built once; afterwards only its state changes, so a click never destroys
    // the button the person is still using.
    if (!group.children.length) {
      draw(group, THEME_PREFERENCES.map((pref) => `
        <button type="button" class="theme-seg-opt" role="radio"
                data-theme-opt="${pref}" ${on.click('setThemePreference', pref)}
                title="${THEME_SUB_COPY[pref]}">
          <span class="tso-ico" aria-hidden="true">${THEME_OPTION_ICONS[pref]}</span
          ><span class="tso-txt">${THEME_LABELS[pref]}</span>
        </button>`).join(''));
    }
    group.querySelectorAll('[data-theme-opt]').forEach((btn) => {
      const chosen = btn.dataset.themeOpt === themePreference;
      btn.setAttribute('aria-checked', chosen ? 'true' : 'false');
      // One stop for the whole group; the arrows move within it.
      btn.tabIndex = chosen ? 0 : -1;
    });
  });
  document.querySelectorAll('#theme-sub-header, #theme-sub-side').forEach((el) => {
    el.textContent = THEME_SUB_COPY[themePreference];
  });

  // The phone side menu names the mode it switches TO, which is what someone
  // reaching for it wants to know.
  const drawerTheme = document.getElementById('more-sheet-theme');
  if (drawerTheme) {
    drawerTheme.textContent = resolvedTheme === 'dark' ? 'Day mode' : 'Night mode';
    drawerTheme.setAttribute('aria-pressed', resolvedTheme === 'dark' ? 'true' : 'false');
  }
}

/** Choose day, night or the device's own, and remember it. */
export function setThemePreference(preference, { announce = true } = {}) {
  const next = normalizeThemePreference(preference);
  const changed = next !== themePreference;
  themePreference = next;
  resolvedTheme = applyThemeToDocument(next);
  const stored = writeThemePreference(next);
  renderThemeControls();
  if (announce && changed) {
    showToast(stored
      ? `Appearance: ${THEME_LABELS[next]}`
      : `Appearance: ${THEME_LABELS[next]} — couldn't save the preference`,
    stored ? 'ok' : 'warn');
  }
  return resolvedTheme;
}

/** Auto, then Light, then Dark, then Auto. */
export function cycleThemePreference() {
  return setThemePreference(nextThemePreference(themePreference));
}

/** The header button: flip to the opposite of what is on screen. */
export function toggleTheme() {
  return setThemePreference(oppositeThemePreference(resolvedTheme));
}

/**
 * Apply the remembered choice, then keep following the device for as long as
 * the choice is 'system': a phone crossing into its night mode mid-event
 * should not leave the person on a white screen.
 */
export function startTheme() {
  resolvedTheme = applyThemeToDocument(themePreference);
  renderThemeControls();
  try {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    media?.addEventListener?.('change', (e) => {
      if (themePreference !== 'system') return;
      resolvedTheme = applyThemeToDocument('system', { prefersDark: e.matches });
      renderThemeControls();
    });
  } catch (_) { /* matchMedia unavailable — the remembered choice still applies */ }

  // The arrow keys move between the buttons, as in any group of choices.
  document.addEventListener('keydown', (e) => {
    if (!['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    const opt = e.target?.closest?.('[data-theme-opt]');
    if (!opt) return;
    e.preventDefault();
    const step = (e.key === 'ArrowRight' || e.key === 'ArrowDown') ? 1 : -1;
    const i = THEME_PREFERENCES.indexOf(themePreference);
    const next = THEME_PREFERENCES[(i + step + THEME_PREFERENCES.length) % THEME_PREFERENCES.length];
    setThemePreference(next);
    opt.closest('[data-theme-seg]')?.querySelector(`[data-theme-opt="${next}"]`)?.focus();
  });
  exposeToPage({ setThemePreference, cycleThemePreference, toggleTheme });
}
