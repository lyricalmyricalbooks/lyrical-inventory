#!/usr/bin/env node
// The practice copy of the phone app (scripts/phone-try/) in a real browser, the way it is meant to be opened: as plain files in
// a folder, inside a sandboxed frame whose policy lets nothing load but those files. It is tapped through, a sale is rung up and
// taken back, Back works inside the frame, and the browser logs no error.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { chromeLaunchOptions } from '../chrome-path.mjs';
import { buildTry } from '../phone-try/build.mjs';

const POLICY = "default-src 'self' 'unsafe-inline' data: blob:; connect-src 'self'";
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.jpg': 'image/jpeg', '.woff2': 'font/woff2' };
const HOST = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="icon" href="data:,"><style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%;display:block}</style><iframe sandbox="allow-scripts allow-same-origin allow-forms" src="/kept/inventory/index.html"></iframe>`;

const { out } = await buildTry();
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (url === '/') { res.writeHead(200, { 'content-type': TYPES['.html'] }).end(HOST); return; }
  const file = path.join(out, url.replace(/^\/kept\/inventory\//, ''));
  if (!url.startsWith('/kept/inventory/') || !file.startsWith(out) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'content-security-policy': POLICY }).end(fs.readFileSync(file));
});
await new Promise((ready) => server.listen(0, '127.0.0.1', () => ready(null)));
const base = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;

let failed = false;
const errors = [];
const step = (title) => console.log(`\n▸ ${title}`);
const check = (ok, what, more = '') => { console.log(`  ${ok ? '✓' : '✗'} ${what}${ok || !more ? '' : `: ${more}`}`); if (!ok) failed = true; };

const browser = await chromium.launch(chromeLaunchOptions());
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' || /Content Security Policy|sandboxed/i.test(m.text())) errors.push(m.text().slice(0, 300)); });
  page.on('request', (r) => { if (!r.url().startsWith(base) && !/^(data|blob):/.test(r.url())) errors.push(`asked for ${r.url().slice(0, 200)}`); });
  await page.goto(base);
  const frame = await (await page.waitForSelector('iframe')).contentFrame();
  const top = () => frame.locator('#ph-app .scr:not([inert])');
  const pause = (ms = 450) => page.waitForTimeout(ms);

  step('It opens in the frame');
  await frame.waitForFunction(() => window.__tryReady === true, null, { timeout: 30000 });
  await top().getByText('Sold today').first().waitFor({ timeout: 15000 });
  check(true, 'on today');
  check(await frame.evaluate(() => document.fonts.ready.then(() => [...document.fonts].some((f) => f.status === 'loaded'))), 'its own letters load');

  step('Its screens');
  const bad = [];
  const SCREENS = ['today', 'books', 'shops', 'money', 'sell', 'book hound', 'history', 'orders', 'invoices', 'artists', 'receipts', 'todo', 'tax', 'checks', 'shipping', 'bank', 'banklines', 'booknet', 'people', 'call', 'caller c2', 'ask', 'more'];
  for (const name of SCREENS) {
    const [screen, arg = ''] = name.split(' ');
    await frame.evaluate(([s, a]) => window.openPhoneScreen(s, a), [screen, arg]);
    await pause();
    const seen = await frame.evaluate(() => {
      const box = document.querySelector('#ph-app .scr:not([inert])'), W = document.documentElement;
      return { words: (box?.textContent || '').replace(/\s+/g, ' ').trim(), wide: W.scrollWidth > W.clientWidth + 1, blank: [...(box?.querySelectorAll('img') || [])].filter((i) => i.complete && !i.naturalWidth).length };
    });
    if (seen.words.length < 9 || /stopped working/.test(seen.words) || seen.wide || seen.blank) bad.push(`${name}: ${seen.wide ? 'runs off the side ' : ''}${seen.blank ? `${seen.blank} pictures missing ` : ''}${seen.words.slice(0, 80)}`);
  }
  check(!bad.length, `${SCREENS.length} screens`, bad.join(' | '));

  step('Ring up two copies with taps, then take the sale back');
  const stock = () => frame.evaluate(() => window.__tryStock('hound'));
  const before = await stock();
  await frame.evaluate(() => window.openPhoneTab('today')); await pause();
  await frame.locator('#ph-app .dock .go').tap(); await pause();
  check(!await frame.locator('#app-alert-region').isVisible(), 'no news card is over the till');
  const add = top().getByRole('button', { name: /^Add The Hound/ });
  await add.tap(); await add.tap();
  await top().getByRole('button', { name: /^Charge/ }).tap(); await pause();
  await top().getByRole('button', { name: /Card reader/ }).tap();
  await top().getByText('Paid by card reader').first().waitFor({ timeout: 8000 });
  check(await stock() === before - 2, 'two fewer on the shelf');
  await top().getByRole('button', { name: /Take it back/ }).tap();
  await frame.waitForFunction((n) => window.__tryStock('hound') === n, before, { timeout: 8000 }).catch(() => {});
  check(await stock() === before, 'and back again');

  step('Back, inside the frame');
  await frame.evaluate(() => window.openPhoneTab('shops')); await pause();
  await frame.evaluate(() => window.openPhoneScreen('shop', 'north quay books')); await pause();
  check(/North Quay/.test(await top().innerText()), 'a shop opens');
  // The browser's own Back, from the page around the frame: page.goBack() would wait for that page to move, and it stays.
  await page.evaluate(() => history.back()); await pause(900);
  check(page.url().startsWith(base) && /Add a shop/.test(await top().innerText()), 'Back goes to Shops', (await top().innerText()).slice(0, 120));

  step('No errors');
  check(!errors.length, 'the browser logged nothing wrong', errors.slice(0, 8).join(' | '));
} catch (e) {
  failed = true;
  console.error('\n✗ The run stopped:', e.message, errors.length ? `\n  ${errors.slice(0, 8).join('\n  ')}` : '');
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? '\nPractice copy: FAILED' : '\nPractice copy: passed');
process.exit(failed ? 1 : 0);
