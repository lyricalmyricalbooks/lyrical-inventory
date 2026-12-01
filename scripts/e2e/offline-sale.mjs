#!/usr/bin/env node
// Selling with no signal, in a real browser:
//
//   1. The phone loses its connection. The app says so.
//   2. Two sales at the register. Each is in History and the stock straight
//      away, nothing is sent, and the book waits on the device to upload.
//   3. The connection comes back. The book uploads exactly once, with both
//      sales in it, and nothing is left waiting.
//   4. Nothing uploads again afterwards: no sale is counted twice.
//
// The connection is dropped with the browser's own offline switch, so
// navigator.onLine and the online/offline events are the real ones.
//
//   npm run e2e
//   node scripts/e2e/offline-sale.mjs
import { startRig } from './rig.mjs';

const BOOK = 'harbour';
const TITLE = 'Harbour Lights';

const rig = await startRig('Offline sale');
const { page, context, step, check } = rig;
const uploads = () => page.evaluate((id) => window.__shotsCloud.savesFor(id).map(s => s.state.hist.map(h => h.num)), BOOK);
// Every tab keeps its own queue key (lm-sync-queue:<tab id>); gather them all.
const waiting = () => page.evaluate(() => Object.keys(localStorage)
  .filter(k => k.startsWith('lm-sync-queue'))
  .flatMap(k => { try { return JSON.parse(localStorage.getItem(k)) || []; } catch { return []; } })
  .map(e => ({ bookId: e.bookId, nums: (e.state?.hist || []).map(h => h.num) })));
const chip = () => page.evaluate(() => {
  const c = document.getElementById('sync-chip');
  return { hidden: !c || c.hidden, offline: !!c?.classList.contains('is-offline'), text: (c?.innerText || '').replace(/\s+/g, ' ').trim() };
});

await rig.run(async () => {
  const start = await rig.book(BOOK);
  const uploadsBefore = (await uploads()).length;

  step('The phone loses its connection');
  await context.setOffline(true);
  await page.waitForFunction(() => !document.getElementById('sync-chip')?.hidden, null, { timeout: 5000 });
  const off = await chip();
  check(off.offline, `the app shows it is offline ("${off.text}")`);

  step('Two sales at the register while offline');
  await rig.sell(BOOK, TITLE, 2);
  await rig.sell(BOOK, TITLE, 1);
  const offlineBook = await rig.book(BOOK);
  const sales = offlineBook.rows.slice(0, 2);
  check(sales.every(h => h.chan === 'Book Fair' && !h.voided) && sales.map(h => Number(h.qty)).join() === '1,2', 'History has both sales (one copy, then two)', JSON.stringify(sales.map(h => [h.num, h.qty])));
  check(offlineBook.stock === start.stock - 3, `stock went down by three straight away (${start.stock} → ${offlineBook.stock})`);
  check((await uploads()).length === uploadsBefore, 'nothing was sent while offline');
  const queue = await waiting();
  const nums = sales.map(h => h.num);
  check(queue.length === 1 && queue[0].bookId === BOOK && nums.every(n => queue[0].nums.includes(n)), 'the book waits on the device to upload, with both sales in it', JSON.stringify(queue.map(q => q.bookId)));

  step('The connection comes back');
  await context.setOffline(false);
  await page.waitForFunction(({ id, n }) => window.__shotsCloud.savesFor(id).length > n, { id: BOOK, n: uploadsBefore }, { timeout: 10000 });
  await page.waitForTimeout(1500); // room for a second, duplicate upload to show up if there is one
  const after = await uploads();
  const sent = after.slice(uploadsBefore);
  check(sent.length === 1, `the book uploaded exactly once (${sent.length})`);
  check(nums.every(n => sent[sent.length - 1]?.includes(n)), 'the upload has both sales in it');
  check(nums.every(n => sent[sent.length - 1]?.filter(x => x === n).length === 1), 'each sale appears once in it');
  check((await waiting()).length === 0, 'nothing is left waiting on the device');
  await page.waitForFunction(() => document.getElementById('sync-chip')?.hidden, null, { timeout: 5000 }).catch(() => {});
  check((await chip()).hidden, 'the offline notice is gone');

  step('Nothing uploads again afterwards');
  await page.evaluate((id) => window.__shotsMain.saveState(id), BOOK);
  await page.waitForTimeout(500);
  check((await uploads()).length === after.length, 'saving again sends nothing new');
  check((await rig.book(BOOK)).stock === start.stock - 3, 'stock still down by exactly three');
});
