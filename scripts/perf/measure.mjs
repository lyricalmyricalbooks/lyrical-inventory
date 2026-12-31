#!/usr/bin/env node
// Speed check: how long the app takes to answer a tap, with a busy shop's data.
//
//   npm run perf                       phone (4x slower CPU) and desktop
//   npm run perf -- --size=phone --profile   + the slowest functions per step
//   npm run perf -- --json=before.json       save the numbers to compare later
//
// Boots the real app through the phone-shots server with ?big=1 (two years of
// sales, 3,000 bank lines, see big-seed.js). For each step it records:
//   paint  time from the tap to the next drawn frame (what feels like lag)
//   block  main-thread time over 50 ms in the 1.5 s after (later stutter)
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromeLaunchOptions } from '../chrome-path.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = Object.fromEntries(process.argv.slice(2).map(a => { const [k, v] = a.replace(/^--/, '').split('='); return [k, v ?? true]; }));
const SIZES = { phone: { width: 390, height: 844, mobile: true, cpu: 4 }, desktop: { width: 1280, height: 860, mobile: false, cpu: 1 } };
const sizes = args.size ? [args.size] : ['phone', 'desktop'];
const runs = Number(args.runs || 3);

// [label, code run in the page]. Each tab is visited after another, as a person would.
const STEPS = [
  ['Today', "switchTab('today')"],
  ['Sell (register)', "switchTab('pos')"],
  ['Book dashboard', "switchBook('harbour'); switchTab('dashboard')"],
  ['History', "switchTab('history')"],
  ['Consignment', "switchTab('consignment')"],
  ['Expenses', "switchTab('expenses')"],
  ['Tax Centre', "switchTab('taxcenter')"],
  ['Tax Centre › Checks', "switchTaxCenterSubTab('deductions')"],
  ['Receipts', "switchTab('receipts')"],
  ['Receipts › Bank check', "switchReceiptsSubTab('bank')"],
  ['Customers', "switchTab('customers')"],
  ['All books', "switchBook('all')"],
  ['Today again', "switchTab('today')"],
];

process.env.CI = 'true';
const server = await createServer({ configFile: path.join(ROOT, 'scripts/phone-shots/vite.shots.config.js'), server: { port: Number(process.env.PORT || 5398), strictPort: false }, logLevel: 'error' });
await server.listen();
const base = new URL('/', server.resolvedUrls?.local?.[0]).href;
const browser = await chromium.launch(chromeLaunchOptions());

async function profileTop(cdp, profile, n = 8) {
  const self = new Map();
  const byId = new Map(profile.nodes.map(node => [node.id, node]));
  const dt = profile.timeDeltas; const samples = profile.samples;
  for (let i = 0; i < samples.length; i++) {
    const f = byId.get(samples[i]).callFrame;
    if (!f.url || f.functionName === '(idle)' || f.functionName === '(program)') continue;
    const key = `${f.functionName || '(anon)'} ${f.url.replace(/^.*\/src\//, 'src/').replace(/\?.*$/, '')}:${f.lineNumber + 1}`;
    self.set(key, (self.get(key) || 0) + (dt[i] || 0) / 1000);
  }
  return [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, ms]) => `${ms.toFixed(0).padStart(5)} ms  ${k}`);
}

const results = {};
for (const sizeName of sizes) {
  const size = SIZES[sizeName];
  const all = {};
  for (let run = 0; run < runs; run++) {
    const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, isMobile: size.mobile, hasTouch: size.mobile });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => (route.request().url().startsWith(base) ? route.continue() : route.abort()));
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: size.cpu });
    const t0 = Date.now();
    await page.goto(`${base}?big=1`);
    await page.waitForFunction(() => window.__shotsReady === true, null, { timeout: 120000 });
    (all.Open ||= []).push({ paint: Date.now() - t0, block: 0 });
    await page.evaluate(() => {
      window.__lt = [];
      new PerformanceObserver(list => { for (const e of list.getEntries()) window.__lt.push(e.duration); }).observe({ type: 'longtask', buffered: false });
    });
    await page.waitForTimeout(2500); // sign-in follow-ups settle
    if (args.profile && run === 0) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 }); }
    for (const [label, code] of STEPS) {
      if (args.profile && run === 0) await cdp.send('Profiler.start');
      const paint = await page.evaluate(async (js) => {
        window.__lt = [];
        const start = performance.now();
        (0, eval)(js);
        await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
        return performance.now() - start;
      }, code);
      await page.waitForTimeout(1500);
      // A step still working after 1.5 s is only counted once it stops: the
      // browser reports a long task when it ends (Bank check hid ten seconds here).
      const block = await page.evaluate(async () => {
        for (let seen = -1; seen !== window.__lt.length;) { seen = window.__lt.length; await new Promise(r => setTimeout(r, 300)); }
        return window.__lt.reduce((a, d) => a + Math.max(0, d - 50), 0);
      });
      (all[label] ||= []).push({ paint, block });
      if (args.profile && run === 0) {
        const { profile } = await cdp.send('Profiler.stop');
        console.log(`\n[${sizeName}] ${label}: paint ${paint.toFixed(0)} ms`);
        for (const line of await profileTop(cdp, profile)) console.log('   ', line);
      }
    }
    if (errors.length) console.log(`[${sizeName}] page errors:\n  ${errors.join('\n  ')}`);
    await context.close();
  }
  const median = list => { const s = [...list].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
  results[sizeName] = Object.fromEntries(Object.entries(all).map(([k, v]) => [k, { paint: Math.round(median(v.map(x => x.paint))), block: Math.round(median(v.map(x => x.block))) }]));
  console.log(`\n${sizeName}${size.cpu > 1 ? ` (CPU ${size.cpu}x slower)` : ''}, median of ${runs}:`);
  console.log('  step                       paint ms   block ms');
  for (const [k, v] of Object.entries(results[sizeName])) console.log(`  ${k.padEnd(26)} ${String(v.paint).padStart(8)} ${String(v.block).padStart(10)}`);
}

if (args.json) fs.writeFileSync(path.resolve(args.json), JSON.stringify(results, null, 1));
if (args.compare) {
  const before = JSON.parse(fs.readFileSync(path.resolve(args.compare), 'utf8'));
  for (const [sizeName, steps] of Object.entries(results)) {
    console.log(`\n${sizeName}: before → after (paint ms)`);
    for (const [k, v] of Object.entries(steps)) { const b = before[sizeName]?.[k]; if (b) console.log(`  ${k.padEnd(26)} ${String(b.paint).padStart(6)} → ${String(v.paint).padEnd(6)} block ${b.block} → ${v.block}`); }
  }
}
await browser.close();
await server.close();
process.exit(0);
