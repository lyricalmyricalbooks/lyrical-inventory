#!/usr/bin/env node
// Makes the practice copy and opens it with no browser, the way a strict frame would: no network, and no storage at all. It
// has to start, show something on each screen, ring up a sale and take it back. tests/phone-try-build.test.js runs this, as its
// own process because the page needs a window of its own. The same in a real browser: scripts/e2e/phone-try.mjs.
//
//   node scripts/phone-try/open.mjs [folder]      (default: a temporary one, deleted after)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';
import { buildTry } from './build.mjs';

const given = process.argv[2], folder = given || fs.mkdtempSync(path.join(os.tmpdir(), 'phone-try-'));
/** @type {string[]} */
const wrong = [], good = [];
const check = (ok, what, more = '') => { (ok ? good : wrong).push(`${what}${ok ? '' : ` ${more}`}`); };
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const read = (name) => fs.readFileSync(path.join(folder, name), 'utf8');

const made = await buildTry(folder);
check(made.files < 40 && made.bytes < 12 * 1024 * 1024, 'a few small files', `${made.files} files, ${made.bytes} bytes`);
const elsewhere = [...(read('index.html').match(/<(?:script|link|img)[^>]*(?:src|href)="(?:https?:)?\/[^"]*"/g) || []), ...(read('assets/style.css').match(/url\(["']?(?:https?:|\/)[^)]*\)/g) || [])];
check(!elsewhere.length, 'nothing loads from another place', elsewhere.join(' '));

const says = new VirtualConsole();
says.on('error', (...a) => wrong.push(`logged: ${a.map((x) => x?.stack || String(x)).join(' ').slice(0, 400)}`));
says.on('jsdomError', (e) => { if (!/Not implemented|Could not parse CSS/.test(e.message)) wrong.push(`threw: ${(e.cause?.stack || e.stack || e.message).slice(0, 400)}`); });
const dom = new JSDOM(read('index.html').replace('<script defer src="./app.js"></script>', ''), { url: 'https://practice.example/inventory/index.html', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: says });
const { window } = dom;
for (const name of ['localStorage', 'sessionStorage']) Object.defineProperty(window, name, { configurable: true, get() { throw new window.DOMException('The document is sandboxed', 'SecurityError'); } });
window.scrollTo = () => {};
window.Element.prototype.scrollIntoView = () => {};
Object.assign(window, { structuredClone, Response, Request, Headers });

const root = () => window.document.getElementById('ph-app');
const layer = () => root()?.querySelector('.scr:not([inert])');
const words = () => (layer()?.textContent || '').replace(/\s+/g, ' ').trim();
async function until(fn, what, ms = 8000) {
  for (let left = ms / 50; left; left--) { if (fn()) return true; await wait(50); }
  wrong.push(`${what}: ${words().slice(0, 200) || 'nothing on the screen'}`);
  return false;
}
async function press(text) {
  const name = (b) => (b.getAttribute('aria-label') || b.textContent).replace(/\s+/g, ' ').trim(), all = [...layer().querySelectorAll('button')].filter((b) => !b.disabled);
  const hit = all.find((b) => name(b).includes(text));
  if (!hit) { wrong.push(`nothing to press says "${text}", there is: ${all.map(name).join(' | ').slice(0, 400)}`); return; }
  hit.click();
  await wait(120);
}

window.eval(read('app.js'));
if (await until(() => window.__tryReady && layer(), 'it starts', 20000)) {
  check(/Sold today/.test(words()), 'it opens on today', words().slice(0, 200));
  const places = [['books', '', /The Hound/], ['shops', '', /North Quay/], ['money', '', /\$/], ['history', '', /The Hound/], ['invoice', 'inv-hound-3', /North Quay/], ['artist', 'altrove', /Silvia/], ['receipts', '', /Hill Street Print/], ['todo', '', /things/],
    ['tax', '', /Kept in|More went out/], ['shipping', '', /Omar Kerr/], ['bank', '', /have an answer/], ['booknet', '', /In the file/], ['people', '', /Nell Grant/], ['call', '', /Collections #2/]];
  for (const [screen, arg, has] of places) {
    window.openPhoneScreen(screen, arg);
    await wait();
    if (await until(() => has.test(words()), screen)) check(!/This screen stopped working/.test(words()), screen);
  }

  const stock = () => window.__tryStock('hound'), before = stock();
  window.openPhoneScreen('sell');
  await wait();
  await press('Add The Hound'); await press('Charge'); await press('Card reader');
  await until(() => stock() === before - 1, 'a sale takes one off the shelf') && good.push('a sale takes one off the shelf');
  await press('Take it back');
  await until(() => stock() === before, 'taking it back puts it on the shelf again') && good.push('taking it back puts it on the shelf again');

  const answer = await window.fetch('https://api.example.com/send', { method: 'POST', body: '{}' });
  check(!answer.ok && JSON.stringify(await answer.json()).includes('Practice page: nothing was sent'), 'a call to a server says nothing was sent');
  check(window.open('https://example.com') === null, 'no new window opens');
}
window.close();
if (!given) fs.rmSync(folder, { recursive: true, force: true });
for (const line of good) console.log(`✓ ${line}`);
for (const line of wrong) console.error(`✗ ${line}`);
process.exit(wrong.length ? 1 : 0);
