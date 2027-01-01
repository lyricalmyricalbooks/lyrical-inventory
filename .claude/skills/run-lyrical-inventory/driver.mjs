#!/usr/bin/env node
// Agent driver for Lyrical Inventory: boots the real app (signed in as the
// publisher, demo books, no network) in headless Chromium and takes one
// command per line — from argv, from piped stdin, or typed in tmux.
//
//   node .claude/skills/run-lyrical-inventory/driver.mjs 'tab pos' 'ss pos'
//   node .claude/skills/run-lyrical-inventory/driver.mjs < commands.txt
//   node .claude/skills/run-lyrical-inventory/driver.mjs          (REPL)
//
// It reuses the phone-shots dev server (scripts/phone-shots): the real
// index.html and src/, with Firebase swapped for the test suite's fake cloud.
// Screenshots land in shots/driver/ (gitignored). Run `help` for commands.
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromeLaunchOptions } from '../../../scripts/chrome-path.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const OUT = path.join(ROOT, 'shots/driver');
fs.mkdirSync(OUT, { recursive: true });

const SIZES = { phone: { width: 390, height: 844, mobile: true }, desktop: { width: 1280, height: 860, mobile: false } };
const HELP = `commands (one per line; # starts a comment):
  tab <id>              switch screen (per-book ones auto-pick harbour): today pos manual dashboard all-overview todo website consignment
                        history expenses reconcile customers opencall taxcenter shipping sheets backups help ...
  ss [name]             screenshot of the screen -> shots/driver/<name>.png
  full [name]           full-page screenshot
  click <css>           click the first match (taps on phone)
  text <words>          click the first visible element whose text contains <words>
  button <name>         click a button by its accessible name (regex, e.g. ^Add one: Harbour)
  fill <css> <value>    type into an input
  key <key>             press a key (Enter, Escape ...)
  modal <id>            open a pop-up by id with openM(), e.g. modal add-store
  eval <js>             run JS in the page, print the result as JSON (window.__shotsMain = its functions and books)
  use <bookId>          choose the current book (demo ids: harbour meadow ember tidal; all = every book)
  book <id>             print a book's stock and newest 3 History rows
  size phone|desktop|WxH   new browser context at that size (reloads the app)
  squeeze <name> <w,w>  resize the open screen (no reload) through these window widths, print boxes that overlap, spill or get too
                        narrow at each, and save <name>-<width>.png; e.g. squeeze books 1024,1280,1440,1600,1720,1920
  theme light|dark      new context in that colour scheme (reloads the app)
  toasts show|hide      keep pop-up notices in screenshots (hidden by default)
  wait <ms>             sleep
  errors                print uncaught page errors so far
  reload                reload the app with fresh demo data
  quit                  stop the browser and dev server`;

// Google Fonts are the one outside request worth answering (the type is half the
// design); cached under node_modules/.cache by curl, which honours the proxy.
const fontCache = path.join(ROOT, 'node_modules/.cache/phone-shots-fonts');
fs.mkdirSync(fontCache, { recursive: true });
function font(url) {
  const file = path.join(fontCache, Buffer.from(url).toString('base64url').slice(0, 200));
  if (!fs.existsSync(file)) {
    try {
      execFileSync('curl', ['-sSfL', '-A', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36', '-o', file, url], { stdio: 'ignore', timeout: 15000 });
    } catch { return null; }
  }
  return fs.readFileSync(file);
}

// Vite's dev server exits the whole process (code 0, silently) when stdin ends,
// unless CI=true. Piped commands end stdin right away, so without this the
// driver dies in the middle of the first screenshot.
process.env.CI = 'true';
const server = await createServer({
  configFile: path.join(ROOT, 'scripts/phone-shots/vite.shots.config.js'),
  server: { port: Number(process.env.PORT || 5399), strictPort: false },
});
await server.listen();
const base = new URL('/', server.resolvedUrls?.local?.[0]).href;
const browser = await chromium.launch(chromeLaunchOptions());

let size = SIZES[process.env.SIZE || 'phone'];
let theme = process.env.THEME || 'light';
let toasts = process.env.TOASTS === 'show';
let context; let page; const errors = [];

async function boot() {
  await context?.close();
  context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    isMobile: size.mobile, hasTouch: size.mobile, colorScheme: theme, deviceScaleFactor: Number(process.env.DPR || 1),
  });
  page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(8000); // a selector that matches nothing fails in 8s, not 30s
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(base)) return route.continue();
    if (/^https:\/\/fonts\.(googleapis|gstatic)\.com\//.test(url)) {
      const body = font(url);
      if (body) return route.fulfill({ status: 200, body, headers: { 'content-type': url.includes('googleapis') ? 'text/css' : 'font/woff2', 'access-control-allow-origin': '*' } });
    }
    return route.abort();
  });
  // BIG=1: a busy shop's volume (scripts/perf/big-seed.js). EMPTY=1: books only, no records yet.
  await page.goto(process.env.BIG ? `${base}?big=1` : process.env.EMPTY ? `${base}?empty=1` : base);
  await page.waitForFunction(() => window.__shotsReady === true, null, { timeout: 30000 });
  // The "Connecting to database" splash fades for 400ms after sign-in; a shot
  // taken during the fade has ghost text over the screen.
  await page.waitForFunction(() => getComputedStyle(document.getElementById('splash-screen') || document.body).display === 'none' || !document.getElementById('splash-screen'), null, { timeout: 5000 }).catch(() => {});
  console.log(`ready ${size.width}x${size.height} ${theme} at ${base}`);
}

const shotName = (n) => path.join(OUT, `${(n || `shot-${Date.now()}`).replace(/[^\w.-]/g, '_').replace(/\.png$/, '')}.png`);
// Notices ("Sale complete", "Daily system backup created") sit over the bottom
// menu and the Sell button; hidden in screenshots unless `toasts show`.
// Same as tapping the notice away; then wait out its 0.22s fade.
const hideToast = async () => {
  if (toasts) return;
  const shown = await page.evaluate(() => {
    const t = document.querySelector('#toast.show');
    t?.classList.remove('show');
    return !!t;
  });
  if (shown) await page.waitForTimeout(300);
};
const press = async (loc) => (size.mobile ? loc.tap() : loc.click());

async function run(line) {
  const [cmd, ...rest] = line.trim().split(/\s+/);
  const arg = line.trim().slice(cmd.length).trim();
  switch (cmd) {
    case 'help': console.log(HELP); break;
    case 'use': await page.evaluate((id) => window.switchBook(id), arg); await page.waitForTimeout(300); console.log('book', arg); break;
    case 'tab': {
      // Per-book screens (history, consignment, ...) show "pick a book" until one
      // is chosen; pick the first demo book so the screen itself shows.
      const on = await page.evaluate(async (t) => {
        window.switchTab(t);
        if (document.querySelector('#tab-select-book.active')) { window.switchBook('harbour'); window.switchTab(t); }
        await new Promise(r => setTimeout(r, 400));
        return document.querySelector('.tab-panel.active')?.id || '?';
      }, arg);
      console.log('on', on);
      break;
    }
    case 'ss': case 'full': {
      const file = shotName(arg);
      await hideToast();
      await page.screenshot({ path: file, fullPage: cmd === 'full' });
      console.log('saved', path.relative(ROOT, file));
      break;
    }
    case 'click': await press(page.locator(arg).first()); await page.waitForTimeout(250); console.log('clicked', arg); break;
    case 'text': await press(page.getByText(arg, { exact: false }).locator('visible=true').first()); await page.waitForTimeout(250); console.log('clicked text', arg); break;
    case 'button': await press(page.getByRole('button', { name: new RegExp(arg) }).locator('visible=true').first()); await page.waitForTimeout(250); console.log('pressed', arg); break;
    case 'fill': await page.locator(rest[0]).first().fill(rest.slice(1).join(' ')); console.log('filled', rest[0]); break;
    case 'key': await page.keyboard.press(arg); break;
    case 'modal': await page.evaluate((id) => window.openM(id), arg); await page.waitForTimeout(300); console.log('opened', arg); break;
    case 'eval': console.log(JSON.stringify(await page.evaluate(`(async () => (${arg}))()`), null, 1)); break;
    case 'book': console.log(JSON.stringify(await page.evaluate((id) => {
      const s = window.__shotsMain.states[id];
      return s ? { stock: s.stock, newest: s.hist.slice(0, 3) } : `no book ${id}; ids: ${Object.keys(window.__shotsMain.states).join(', ')}`;
    }, arg), null, 1)); break;
    case 'squeeze': {
      const check = fs.readFileSync(new URL('./squeeze.js', import.meta.url), 'utf8');
      await hideToast();
      for (const w of rest[1].split(',')) {
        await page.setViewportSize({ width: Number(w), height: Number(process.env.TALL || 1500) });
        await page.waitForTimeout(500);
        for (const l of await page.evaluate(check)) console.log(`${rest[0]} @${w}: ${l}`);
        await page.screenshot({ path: shotName(`${rest[0]}-${w}`) });
      }
      await page.setViewportSize({ width: size.width, height: size.height });
      break;
    }
    case 'size': {
      const m = arg.match(/^(\d+)x(\d+)$/);
      size = m ? { width: +m[1], height: +m[2], mobile: +m[1] < 700 } : SIZES[arg];
      if (!size) throw new Error('size phone|desktop|WxH');
      await boot(); break;
    }
    case 'theme': theme = arg === 'dark' ? 'dark' : 'light'; await boot(); break;
    case 'toasts': toasts = arg === 'show'; console.log(`notices ${toasts ? 'shown' : 'hidden'} in screenshots`); break;
    case 'wait': await page.waitForTimeout(Number(arg) || 500); break;
    case 'errors': console.log(errors.length ? errors.join('\n') : 'no page errors'); break;
    case 'reload': await boot(); break;
    case 'quit': case 'exit': return false;
    default: console.log(`unknown command "${cmd}" (try help)`);
  }
  return true;
}

async function stop() { await browser.close().catch(() => {}); await server.close().catch(() => {}); }

await boot();
const lines = process.argv.slice(2);
const interactive = !lines.length && process.stdin.isTTY;
const source = lines.length ? lines : readline.createInterface({ input: process.stdin, ...(interactive ? { output: process.stdout, terminal: false } : {}), prompt: '> ' });
if (interactive) source.prompt();
let failed = false;
for await (const raw of source) {
  const line = raw.trim();
  if (line && !line.startsWith('#')) {
    if (!interactive) console.log(`> ${line}`);
    try { if ((await run(line)) === false) break; } catch (e) { failed = true; console.log(`error: ${e.message.split('\n')[0]}`); }
  }
  if (interactive) source.prompt();
}
if (errors.length) console.log(`page errors:\n${errors.join('\n')}`);
await stop();
process.exit(failed && !interactive ? 1 : 0);
