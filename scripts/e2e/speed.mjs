// Speed check, run with the walk-throughs on every change that can touch the app.
//
//   node scripts/e2e/speed.mjs     (about half a minute)
//
// 1. Adding one small thing to a page must not make the browser restyle the
//    page. This counts elements, not time, so a slow machine can't fail it.
//    In December 2026 a restyle took this from about 1 to 600-2,200 and every
//    screen lagged. The usual cause is a `:has()` rule Chrome can't narrow
//    down (CLAUDE.md, "Never ask :has()").
// 2. The heavy screens must open in a few seconds with a busy shop's records
//    (?big=1). These limits are loose, about five times today's times: they
//    catch a screen that freezes, not a small slip. For exact times use
//    `npm run perf`.
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromeLaunchOptions } from '../chrome-path.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// Most elements one addition may restyle. The phone layout still does more
// than it should; lower its limit when that is fixed, never raise it.
const SIZES = [
  { name: 'desktop', width: 1280, height: 860, most: 50 },
  { name: 'phone', width: 390, height: 844, most: 350 },
];
const TABS = ['today', 'pos', 'history', 'expenses', 'taxcenter', 'customers'];
const OPEN_WITHIN_MS = 3000;
const HEAVY = [
  ['Book dashboard', "switchBook('harbour'); switchTab('dashboard')"],
  ['Tax Centre', "switchTab('taxcenter')"],
  ['Shipping', "switchTab('shipping')"],
  ['All books', "switchBook('all')"],
];

process.env.CI = 'true';
const server = await createServer({
  configFile: path.join(ROOT, 'scripts/phone-shots/vite.shots.config.js'),
  server: { port: Number(process.env.PORT || 5397), strictPort: false }, logLevel: 'error',
});
await server.listen();
const base = new URL('/', server.resolvedUrls?.local?.[0]).href;
const browser = await chromium.launch(chromeLaunchOptions());
const problems = [];

/** Elements restyled by each style pass while `work` runs. */
async function restyled(cdp, work) {
  const counts = [];
  const collect = ({ value }) => {
    for (const e of value) if (e.name === 'UpdateLayoutTree' && e.args?.elementCount) counts.push(e.args.elementCount);
  };
  cdp.on('Tracing.dataCollected', collect);
  await cdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['blink', 'devtools.timeline'] } });
  await work();
  const done = new Promise(resolve => cdp.once('Tracing.tracingComplete', resolve));
  await cdp.send('Tracing.end');
  await done;
  cdp.off('Tracing.dataCollected', collect);
  return counts;
}

try {
  for (const size of SIZES) {
    const context = await browser.newContext({ viewport: { width: size.width, height: size.height } });
    const page = await context.newPage();
    page.on('pageerror', e => problems.push(`${size.name}: page error: ${e.message}`));
    await page.route('**/*', route => (route.request().url().startsWith(base) ? route.continue() : route.abort()));
    const cdp = await context.newCDPSession(page);
    await page.goto(`${base}?big=1`);
    await page.waitForFunction(() => window.__shotsReady === true, null, { timeout: 120000 });
    await page.waitForTimeout(2500); // sign-in follow-ups settle

    for (const tab of TABS) {
      await page.evaluate(name => window.switchTab(name), tab);
      await page.waitForTimeout(500);
      const counts = await restyled(cdp, () => page.evaluate(() => {
        const panel = document.querySelector('.tab-panel.active');
        for (let i = 0; i < 5; i++) {
          panel.append(document.createElement('i'));
          void document.body.offsetHeight; // style and lay out now, one pass per addition
        }
      }));
      // Something else on the page may update once in the same moment; the
      // five additions are the rule, so take the middle of the largest five.
      const count = counts.sort((a, b) => b - a)[2];
      const ok = count !== undefined && count <= size.most;
      console.log(`${ok ? '✓' : '✗'} ${size.name} ${tab}: one addition restyles ${count ?? 'an unknown number of'} element(s), at most ${size.most}`);
      if (count === undefined) problems.push(`${size.name} ${tab}: Chrome reported no style passes, so nothing was measured`);
      else if (!ok) problems.push(`${size.name} ${tab}: adding one element restyles ${count}, more than ${size.most}`);
    }

    if (size.name === 'desktop') {
      for (const [label, code] of HEAVY) {
        // The better of two visits, so one hiccup on a shared machine is not a failure.
        let best = Infinity;
        for (let visit = 0; visit < 2 && best > OPEN_WITHIN_MS; visit++) {
          await page.evaluate(() => window.switchTab('today'));
          await page.waitForTimeout(500);
          best = Math.min(best, await page.evaluate(async (js) => {
            const start = performance.now();
            (0, eval)(js);
            await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
            return performance.now() - start;
          }, code));
        }
        const ok = best <= OPEN_WITHIN_MS;
        console.log(`${ok ? '✓' : '✗'} ${label} opens in ${Math.round(best)} ms, at most ${OPEN_WITHIN_MS}`);
        if (!ok) problems.push(`${label} took ${Math.round(best)} ms to open with a busy shop's records`);
      }
    }
    await context.close();
  }
} finally {
  await browser.close();
  await server.close();
}

if (problems.length) {
  console.error(`\nSpeed: failed\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log('\nSpeed: passed');
process.exit(0);
