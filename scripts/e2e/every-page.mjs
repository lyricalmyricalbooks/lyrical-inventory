// Every page at a phone, laptop and wide-screen width, by day and by night: nothing overlaps, spills or is squeezed
// letter by letter, the page never slides sideways, words can be read against what is behind them, and on a phone
// every button is big enough to press.
//
//   node scripts/e2e/every-page.mjs            all pages
//   ONLY=history,pos node scripts/e2e/every-page.mjs
import { readFile } from 'node:fs/promises';
import { startRig } from './rig.mjs';

const rig = await startRig('Every page fits');
const { page } = rig;
const squeeze = await readFile(new URL('../../.claude/skills/run-lyrical-inventory/squeeze.js', import.meta.url), 'utf8');
const ONLY = process.env.ONLY?.split(',');
const PAGES = ['today', 'all-overview', 'dashboard', 'history', 'consignment', 'todo', 'pos', 'manual', 'myqr', 'website', 'shipping', 'reconcile',
  'money', 'money:in', 'money:out', 'money:bank', 'expenses', 'receipts', 'taxcenter', 'customers', 'webanalytics', 'intel', 'booknet', 'sheets', 'backups', 'help', 'opencall', 'choose-a-book'].filter((p) => !ONLY || ONLY.includes(p));
const WIDTHS = [390, 1024, 1280, 1720, 2200];

/** Buttons under a finger's height, and a page wider than its window. */
const measure = (phone) => {
  const root = document.querySelector('.tab-panel.active') || document.body;
  const small = !phone ? [] : [...root.querySelectorAll('button, summary, select, input:not([type="checkbox"], [type="radio"], [type="hidden"], [type="file"], [type="color"])')]
    .filter((el) => el.checkVisibility({ contentVisibilityAuto: true, visibilityProperty: true, opacityProperty: true }) && el.getBoundingClientRect().height < 33.5 && el.getBoundingClientRect().height > 2)
    .map((el) => `${Math.round(el.getBoundingClientRect().height)} ${el.className || el.tagName} "${(el.innerText || el.placeholder || '').trim().slice(0, 30)}"`);
  return { small: [...new Set(small)].slice(0, 12), wide: document.documentElement.scrollWidth - innerWidth };
};

// Long names wrapping, book covers and the menu bar over the last row are how the app is meant to look. A phone moves a
// table's heads out of sight, because each row carries its own labels. A chart's figures
// sit beside their bars, and Add order stays in reach at the foot of its form.
const FINE = /^OUTSIDE \S+ tr "|^(ELLIPSIS|WRAPBTN|NARROW |TALLWRAP [3-5] lines (b|span) )|bn-cover|by (nav\.mnav|button\.mnav-btn|span\.mnav-label|svg )|cf-chart-val|"＋ Add order"/;

/** Words too close in colour to what is behind them. */
const faint = () => {
  const rgba = (c) => { const m = c.match(/[\d.]+/g); if (!m) return null; const v = m.map(Number); return c.startsWith('color(') ? [v[0] * 255, v[1] * 255, v[2] * 255, v[3] ?? 1] : [v[0], v[1], v[2], v[3] ?? 1]; };
  const mix = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3]));
  const lum = (c) => c.slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0);
  const behind = (el) => {
    const layers = [];
    for (let at = el; at; at = at.parentElement) {
      const s = getComputedStyle(at);
      if (s.backgroundImage !== 'none') return null;
      const c = rgba(s.backgroundColor);
      if (c?.[3]) layers.push(c);
      if (c?.[3] === 1) break;
    }
    return layers.reverse().reduce((under, c) => mix(c, under), [255, 255, 255]);
  };
  const out = new Set();
  for (const el of document.querySelectorAll('.tab-panel.active *, .overlay *, #sidebar *, header *')) {
    if (![...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) || el.closest(':disabled, [aria-disabled="true"], [aria-hidden="true"], svg')) continue;
    if (!el.checkVisibility({ contentVisibilityAuto: true, visibilityProperty: true, opacityProperty: true }) || el.getBoundingClientRect().height < 2) continue;
    const under = behind(el); const ink = rgba(getComputedStyle(el).color);
    if (!under || !ink) continue;
    const [a, b] = [lum(mix(ink, under)), lum(under)].sort((x, y) => y - x);
    const ratio = (a + 0.05) / (b + 0.05);
    if (ratio < 3) out.add(`FAINT ${ratio.toFixed(1)} ${el.className || el.tagName} "${el.innerText.trim().slice(0, 30)}"`);
  }
  return [...out].slice(0, 12);
};

await rig.run(async () => {
  await page.evaluate(() => window.switchBook('harbour'));
  for (const id of PAGES) {
    rig.step(id);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: width < 700 ? 844 : 1000 });
      await page.evaluate((tab) => { if (tab.startsWith('money:')) { window.openMoney(tab.slice(6)); return; } if (tab === 'choose-a-book') window.switchBook('all'); window.switchTab(tab === 'choose-a-book' ? 'history' : tab); }, id);
      await page.waitForTimeout(350);
      const { small, wide } = await page.evaluate(measure, width < 700);
      const found = (await page.evaluate(squeeze)).filter((l) => !FINE.test(l));
      if (width === 390 || width === 1280) {
        for (const night of ['light', 'dark']) {
          await page.evaluate((t) => window.setThemePreference(t), night);
          await page.waitForTimeout(250);
          found.push(...(await page.evaluate(faint)).filter((l) => !FINE.test(l)).map((l) => `${night} ${l}`));
        }
        await page.evaluate(() => window.setThemePreference('light'));
      }
      if (wide > 0) found.push(`the page slides sideways by ${wide}`);
      rig.check(!found.length && !small.length, `${width} wide`, [...found, ...small.map((s) => `SMALL ${s}`)].join('; '));
    }
  }
});
