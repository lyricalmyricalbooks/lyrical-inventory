#!/usr/bin/env node
// A whole day with the app left open, in a real browser, in a few seconds:
// the page's clock runs fourteen hours forward an hour at a time, so every
// background check, hourly update look and twice-daily watch runs as it would
// at a fair or on the shop computer. Along the way: a sale most hours, a trip
// round the screens, the app hidden and shown, and the signal lost and back.
//
// The day passes if, at the end:
//   · there were no errors in the page;
//   · every sale is in History once and the stock is down by exactly that;
//   · nothing is left waiting to upload;
//   · the page hasn't kept growing (nodes on screen, alert cards, memory),
//     which is how an app that "breaks after a while" usually breaks.
//
//   npm run e2e
//   node scripts/e2e/long-day.mjs
import { startRig } from './rig.mjs';

const BOOK = 'harbour';
const TITLE = 'Harbour Lights';
const HOUR = 60 * 60 * 1000;
const HOURS = 14;
const TABS = ['today', 'history', 'dashboard', 'todo', 'expenses', 'sheets', 'pos'];

const rig = await startRig('Long day', {
  beforeLoad: (context) => context.clock.install({ time: new Date('2026-12-05T09:00:00') }),
});
const { page, context, step, check } = rig;

const measure = async () => {
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable').catch(() => {});
  await cdp.send('HeapProfiler.collectGarbage').catch(() => {});
  const { metrics } = await cdp.send('Performance.getMetrics').catch(() => ({ metrics: [] }));
  await cdp.detach().catch(() => {});
  const m = Object.fromEntries(metrics.map(x => [x.name, x.value]));
  const page_ = await page.evaluate(() => ({
    nodes: document.getElementsByTagName('*').length,
    alerts: document.querySelectorAll('[data-alert-id]').length,
  }));
  return { heapMb: (m.JSHeapUsedSize || 0) / 1048576, listeners: m.JSEventListeners || 0, ...page_ };
};
const waiting = () => page.evaluate(() => Object.keys(localStorage)
  .filter(k => k.startsWith('lm-sync-queue'))
  .reduce((n, k) => { try { return n + (JSON.parse(localStorage.getItem(k)) || []).length; } catch { return n; } }, 0));
const tour = async () => {
  for (const tab of TABS) {
    await page.evaluate((t) => window.switchTab(t), tab);
    await page.clock.runFor(200);
  }
};

await rig.run(async () => {
  const start = await rig.book(BOOK);
  // Warm up: one sale and one trip round the screens, so the baseline is a
  // page that has already drawn everything once.
  await rig.sell(BOOK, TITLE, 1);
  await tour();
  const base = await measure();
  let sold = 1;
  const nums = new Set((await rig.book(BOOK)).rows.slice(0, 1).map(h => h.num));

  step(`${HOURS} hours open`);
  for (let hour = 1; hour <= HOURS; hour++) {
    if (hour === 5) await context.setOffline(true);
    if (hour === 7) await context.setOffline(false);
    if (hour % 4 === 0) {
      await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
      await page.clock.runFor(HOUR);
      await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
    } else {
      await page.clock.runFor(HOUR);
    }
    if (hour % 3 !== 0) {
      const copies = (hour % 2) + 1;
      await rig.sell(BOOK, TITLE, copies);
      sold += copies;
      (await rig.book(BOOK)).rows.slice(0, 1).forEach(h => nums.add(h.num));
    }
    await tour();
  }
  check(true, `the clock ran to ${await page.evaluate(() => new Date().toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' }))}`);

  step('Every sale counted once');
  const end = await rig.book(BOOK);
  const counts = [...nums].map(n => end.rows.filter(h => h.num === n && !h.voided).length);
  check(nums.size > 8 && counts.every(c => c === 1), `${nums.size} sales, each in History once`, JSON.stringify(counts));
  check(end.stock === start.stock - sold, `stock down by exactly ${sold} (${start.stock} → ${end.stock})`);
  await page.clock.runFor(5000);
  check(await waiting() === 0, 'nothing is left waiting to upload');

  step('The page hasn’t kept growing');
  await tour();
  const last = await measure();
  console.log(`  · nodes ${base.nodes} → ${last.nodes}, listeners ${base.listeners} → ${last.listeners}, memory ${base.heapMb.toFixed(1)} → ${last.heapMb.toFixed(1)} MB, cards ${base.alerts} → ${last.alerts}`);
  check(last.nodes <= base.nodes * 1.25 + 200, 'nodes on screen stayed level');
  check(!base.listeners || last.listeners <= base.listeners * 1.5 + 200, 'event listeners stayed level');
  check(!base.heapMb || last.heapMb <= base.heapMb * 1.6 + 10, 'memory stayed level');
  check(last.alerts <= base.alerts + 4, 'alert cards didn’t pile up');
});
