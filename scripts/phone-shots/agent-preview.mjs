// The assistant's screens in the real app, on made-up books: chat, open jobs drawer, stock, month end, record and settings,
// in day and night, on a phone and a computer. Saves a picture of each and checks what a picture can't prove: nothing
// scrolls sideways, buttons are big enough for a thumb, the header's number fits, and stillness is respected.
//   node scripts/phone-shots/agent-preview.mjs [folder]
import fs from 'node:fs';
import path from 'node:path';
import { startRig } from '../e2e/rig.mjs';

const OUT = path.resolve(process.argv[2] || 'scripts/phone-shots/out/agent');
const rig = await startRig('Assistant screens', { port: 5211 });
const { page, check } = rig;

const RECORDS = [
  { id: 'goal-1', kind: 'goal', name: 'Protect stock for Montreal Indie Fair', area: 'inventory', bookId: 'harbour', cadence: 'weekly', priority: 'urgent', status: 'active', deadline: '2027-01-18', success: '25 packable copies ready', summary: '14 copies available to pack today.' },
  { id: 'op-unknown-1', opType: 'bookExpense', kind: 'receipt', name: 'Paper stock · Harbour Lights', status: 'unknown', expenseStatus: 'unknown', receiptStatus: 'saved', sheetExportStatus: 'pending', summary: 'The save stopped half way. Check before trying again.' },
  { id: 'case-harbour-1', kind: 'stock-case', bookId: 'harbour', caseId: 'case-harbour-1', name: 'Stock case · Harbour Lights', status: 'pickup_promised', openedAt: '2026-12-01T10:00:00Z', history: [{ type: 'pickup_promised', note: 'Bay Books promised 3 copies back', at: '2026-12-05T14:00:00Z' }], summary: 'Bay Books promised 3 copies back' },
];

await rig.run(async () => {
  page.setDefaultTimeout(8000);
  await page.evaluate((records) => {
    localStorage.setItem('lm_intel_disclosure_v1', 'yes');
    const rows = new Map(records.map((r) => [r.id, { id: r.id, revision: 1, payload: JSON.stringify({ updated: Date.now(), ...r }) }]));
    window.__shotsDoor.desk = {
      async pull() { return [...rows.values()]; },
      async push(_uid, record) {
        const next = { id: record.id, revision: (rows.get(record.id)?.revision || 0) + 1, payload: record.payload };
        rows.set(record.id, next);
        return next;
      },
    };
    window.switchBook('harbour');
    window.switchTab('intel');
  }, RECORDS);
  await page.locator('[data-agent="enable"]').click();
  await page.waitForSelector('.ag-desk:not([hidden])');
  await page.waitForFunction(() => window.shopAgent?.ready());

  for (const theme of ['light', 'dark']) {
    for (const [width, height] of [[375, 812], [1280, 860]]) {
      const tag = `${theme}-${width}`;
      rig.step(tag);
      const phone = width < 700;
      fs.mkdirSync(path.join(OUT, tag), { recursive: true });
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      const seen = async (name, scope = '.ag-root') => {
        await page.waitForTimeout(350);
        await page.screenshot({ path: path.join(OUT, tag, `${name}.png`) });
        const found = await page.evaluate(({ scope: s, phone: small }) => {
          const shown = (e) => e.checkVisibility({ visibilityProperty: true }) && e.getBoundingClientRect().width > 1;
          const tiny = [...document.querySelectorAll(`${s} :is(button, summary, select, input:not([type="hidden"]))`)].filter(shown).filter((e) => {
            // A tick keeps its looks small and widens what a thumb can press.
            const r = e.getBoundingClientRect(), more = getComputedStyle(e, '::after'), pad = more.content !== 'none' && more.position === 'absolute' ? -2 * Math.min(0, parseFloat(more.top) || 0) : 0;
            return Math.max(r.height, r.height + pad) < 43.5 && !e.closest('label');
          }).map((e) => `${(e.getAttribute('aria-label') || e.textContent || e.id).trim().slice(0, 40)} (${Math.round(e.getBoundingClientRect().height)})`);
          return { sideways: document.documentElement.scrollWidth - innerWidth, tiny: small ? [...new Set(tiny)] : [] };
        }, { scope, phone });
        check(found.sideways <= 0, `${name}: nothing scrolls sideways`, `${found.sideways}px`);
        if (phone) check(!found.tiny.length, `${name}: every button fits a thumb`, found.tiny.join(', '));
      };
      const go = (key) => page.evaluate((k) => {
        const b = document.querySelector(`.ag-root [data-agent="page"][data-key="${k}"]`) || Object.assign(document.createElement('button'), { hidden: true });
        if (!b.isConnected) { b.dataset.agent = 'page'; b.dataset.key = k; document.querySelector('.ag-desk').append(b); }
        b.click();
      }, key);

      await go('assistant');
      await seen('chat');
      await page.locator('.ag-seg [data-key="record"]').click();
      await seen('record');
      await page.locator('.ag-seg [data-key="chat"]').click();
      await go('settings');
      await seen('settings');
      await page.locator('.ag-trigger').click();
      await page.waitForSelector('.ag-drawer');
      await seen('drawer', '.ag-drawer');
      if (phone) {
        const edges = await page.evaluate(() => { const r = document.querySelector('.ag-drawer').getBoundingClientRect(); return { left: r.left, right: innerWidth - r.right, bottom: innerHeight - r.bottom }; });
        check(Object.values(edges).every((n) => Math.abs(n) < 1), 'the drawer reaches every edge', JSON.stringify(edges));
      }
      await page.evaluate(() => {
        document.querySelector('.ag-drawer details[data-fold="drawer-more"]').open = true;
        document.querySelector('.ag-drawer [data-agent="inspect"][data-key="inventory"]').click();
      });
      await seen('stock');
      const months = page.locator('.ag-root [data-agent="month-end"]').first();
      if (await months.count()) {
        await months.evaluate((b) => b.click());
        await page.waitForSelector('[data-ag-panel="month-end"]');
        await page.locator('[data-ag-panel="month-end"]').evaluate((p) => p.scrollIntoView());
        await seen('month-end');
      }

      await page.evaluate(() => scrollTo(0, 0));
      const badges = await page.evaluate(() => {
        const t = document.querySelector('.ag-trigger'), was = t.innerHTML;
        const out = ['1', '99+', '99+!'].map((n) => {
          for (const e of t.querySelectorAll('.ag-trigger-count, .ag-trigger-dot')) e.remove();
          t.insertAdjacentHTML('beforeend', `<span class="ag-trigger-count">${n.replace('!', '')}</span>${n.endsWith('!') ? '<span class="ag-trigger-dot">!</span>' : ''}`);
          const [c, d] = ['.ag-trigger-count', '.ag-trigger-dot'].map((s) => t.querySelector(s)?.getBoundingClientRect());
          const fits = (r) => !r || (r.left >= 0 && r.right <= innerWidth && r.top >= 0);
          return { n, ok: fits(c) && fits(d) && !(d && c.left < d.right - 1 && d.left < c.right - 1 && c.top < d.bottom - 1 && d.top < c.bottom - 1), c: c?.toJSON(), d: d?.toJSON() };
        });
        t.innerHTML = was;
        return out;
      });
      check(badges.every((b) => b.ok), "the header's number and mark never overlap or clip", JSON.stringify(badges.filter((b) => !b.ok)));
      const moving = await page.evaluate(() => document.querySelector('.ag-root').getAnimations({ subtree: true }).filter((a) => a.playState === 'running' && a.effect.getComputedTiming().activeDuration > 50).length);
      check(moving === 0, 'nothing moves when stillness is asked for');
      await go('assistant');
      await page.locator('#ag-ask').focus();
      await page.keyboard.press('Shift+Tab');
      const ring = await page.evaluate(() => { const s = getComputedStyle(document.activeElement); return { what: document.activeElement.className, ok: (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2) || s.boxShadow !== 'none' }; });
      check(ring.ok, 'the keyboard shows where it is', ring.what);
    }
  }
  console.log(`\nPictures in ${OUT}`);
});
