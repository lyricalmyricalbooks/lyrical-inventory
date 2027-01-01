// Shared setup for the browser walk-throughs in scripts/e2e: the phone-shots
// dev server (real index.html and src/, Firebase swapped for the test suite's
// fake cloud, signed in as the publisher with demo books), a phone-sized page
// with no network, and the ✓/✗ report every walk-through prints.
//
//   const rig = await startRig('Fair day');
//   await rig.run(async () => {
//     rig.step('Sell two copies');  rig.check(ok, 'stock went down');
//   });                             // prints the result, closes, exits 0 or 1
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromeLaunchOptions } from '../chrome-path.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// `beforeLoad(context, page)` runs before the app is opened, e.g. to take
// over the page's clock (scripts/e2e/long-day.mjs). `query` goes on the address,
// e.g. ?ls=lm:phone-view=new for the phone app (scripts/phone-shots/shots-entry.js).
export async function startRig(name, { port = 5299, beforeLoad = null, query = '' } = {}) {
  const server = await createServer({
    configFile: path.join(ROOT, 'scripts/phone-shots/vite.shots.config.js'),
    server: { port, strictPort: false },
  });
  await server.listen();
  const base = new URL('/', server.resolvedUrls?.local?.[0]).href;
  const browser = await chromium.launch(chromeLaunchOptions());

  const pageErrors = [];
  let failed = false;
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', msg => {
    if (msg.type() === 'error' && msg.text().startsWith('[actions]')) {
      pageErrors.push(msg.text().split(' failed')[0] + ' failed');
    }
    // Something the page's policy refused to run (scripts/page-policy.mjs).
    if (/Content Security Policy/.test(msg.text())) pageErrors.push(msg.text().slice(0, 300));
  });
  // Only the dev server answers; everything else fails like a phone with no signal.
  await page.route('**/*', (route) => (route.request().url().startsWith(base) ? route.continue() : route.abort()));
  if (beforeLoad) await beforeLoad(context, page);
  await page.goto(base + query);
  await page.waitForFunction(() => window.__shotsReady === true, null, { timeout: 30000 });

  return {
    page,
    context,
    pageErrors,
    step(title) { console.log(`\n▸ ${title}`); },
    check(ok, what, detail = '') {
      console.log(`  ${ok ? '✓' : '✗'} ${what}${ok || !detail ? '' : ` — ${detail}`}`);
      if (!ok) failed = true;
    },
    /** What the app holds for a book: its stock and History rows, newest first. */
    book(id) {
      return page.evaluate((bookId) => {
        const s = window.__shotsMain.states[bookId];
        return { stock: s.stock, rows: s.hist };
      }, id);
    },
    /**
     * Sell `copies` of one book at the register the way a seller does on a
     * phone: tap the book's big button, Charge, then how they paid. Resolves
     * once the sale is in the book's History on this device, with the total
     * the pay sheet showed.
     */
    async sell(bookId, title, copies, paidBy = 'Card reader') {
      const before = await page.evaluate((id) => window.__shotsMain.states[id].hist.length, bookId);
      await page.evaluate(() => window.switchTab('pos'));
      const add = page.getByRole('button', { name: new RegExp(`^Add one: ${title}`) });
      for (let i = 0; i < copies; i++) await add.tap();
      await page.locator('#fm-charge-btn').tap();
      const total = (await page.locator('#fm-charge-total').innerText()).trim();
      await page.getByRole('button', { name: paidBy }).tap();
      await page.waitForFunction(({ id, n }) => window.__shotsMain.states[id].hist.length > n, { id: bookId, n: before });
      return total;
    },
    /** Run the walk-through body; any throw is reported as a failure. */
    async run(body) {
      try {
        await body();
        this.step('No errors in the page');
        this.check(pageErrors.length === 0, 'no uncaught errors', pageErrors.join(' | '));
      } catch (err) {
        failed = true;
        console.error('\n✗ The run stopped:', err.message);
        if (pageErrors.length) console.error('  Page errors:', pageErrors.join(' | '));
      } finally {
        await browser.close();
        await server.close();
      }
      console.log(failed ? `\n${name}: FAILED` : `\n${name}: passed`);
      process.exit(failed ? 1 : 0);
    },
  };
}
