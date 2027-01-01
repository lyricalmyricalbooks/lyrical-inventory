#!/usr/bin/env node
// A busy shop after ten years, on a slow phone: about 12,500 sales on each of three books.
//
//   1. The pages used while selling open in time, on a processor slowed down four times.
//   2. A sale at the register is quick, and in the records.
//   3. Ten years of records are too big for the phone's small storage. A sale made with no signal must still be kept when
//      the app is closed, and reach the cloud once when it is opened again.
//
// The time limits are loose, several times today's times: they catch a page that freezes, not a small slip.
//
//   npm run e2e
//   node scripts/e2e/years-of-sales.mjs
import { startRig } from './rig.mjs';
import { createSharedCloud } from './shared-cloud.mjs';

const BOOK = 'harbour';
const TITLE = 'Harbour Lights';
const SLOWER = 4;
const LIMITS = { open: 12000, sell: 15000 };
const PAGES = ['today', 'pos', 'history', 'dashboard', 'customers'];

const rig = await startRig('Years of sales', { port: 5307, openFirst: false });
const { step, check } = rig;
const cloud = createSharedCloud();
const open = (context = null) => rig.openDevice({
  query: '?shared=1&big=1&years=10', context, before: (own, page) => cloud.connect(own, page, 'phone'),
});
const inCloud = (id) => cloud.part(BOOK, 'hist').filter((h) => h.sheetsId === id).length;

await rig.run(async () => {
  let phone = await open();
  const slow = await phone.context.newCDPSession(phone.page);
  const start = await phone.book(BOOK);
  const size = await phone.page.evaluate((id) => JSON.stringify(window.__shotsMain.states[id]).length, BOOK);
  step(`Ten years: ${start.rows.length.toLocaleString('en')} sales on one book, ${(size / 1e6).toFixed(1)} million characters`);
  check(start.rows.length > 12000, 'the book is that big');

  step('The pages open');
  await slow.send('Emulation.setCPUThrottlingRate', { rate: SLOWER });
  await phone.page.evaluate((id) => window.switchBook(id), BOOK);
  for (const name of PAGES) {
    let best = Infinity;
    // The better of two visits, so one hiccup on a shared machine is not a failure.
    for (let visit = 0; visit < 2 && best > LIMITS.open; visit++) {
      await phone.page.evaluate((to) => window.switchTab(to), name === 'today' ? 'pos' : 'today');
      await phone.page.waitForTimeout(300);
      best = Math.min(best, await phone.page.evaluate(async (to) => {
        const from = performance.now();
        window.switchTab(to);
        await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
        return performance.now() - from;
      }, name));
    }
    check(best <= LIMITS.open, `${name} opens in ${Math.round(best)} ms, at most ${LIMITS.open}`);
  }

  step('A sale at the register');
  const add = phone.page.getByRole('button', { name: new RegExp(`^Add one: ${TITLE}`) });
  await phone.page.evaluate(() => window.switchTab('pos'));
  await add.tap();
  await phone.page.locator('#fm-charge-btn').tap();
  const pay = phone.page.getByRole('button', { name: 'Card reader' });
  await pay.waitFor();
  const took = Date.now();
  await pay.tap();
  await phone.page.waitForFunction(({ id, n }) => window.__shotsMain.states[id].hist.length > n, { id: BOOK, n: start.rows.length });
  const ms = Date.now() - took;
  check(ms <= LIMITS.sell, `is recorded in ${ms} ms, at most ${LIMITS.sell}`);
  const first = (await phone.book(BOOK)).rows[0].sheetsId;
  for (let i = 0; i < 100 && !inCloud(first); i++) await phone.page.waitForTimeout(100);
  check(inCloud(first) === 1, 'and is in the cloud');
  await slow.send('Emulation.setCPUThrottlingRate', { rate: 1 });

  step('A sale with no signal, and the app is closed');
  await phone.context.setOffline(true);
  await phone.sell(BOOK, TITLE, 2);
  const offline = (await phone.book(BOOK)).rows[0].sheetsId;
  await phone.page.waitForTimeout(1000); // the larger storage takes a moment
  const small = await phone.page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('lm-sync-queue')).reduce((n, k) => n + localStorage.getItem(k).length, 0));
  console.log(`    (${small ? `${(small / 1e6).toFixed(1)} million characters in the small storage` : 'kept in the larger storage'})`);
  await phone.page.close();
  await phone.context.setOffline(false);
  check(inCloud(offline) === 0, 'it is only on the phone');

  step('The app is opened again');
  phone = await open(phone.context);
  for (let i = 0; i < 300 && !inCloud(offline); i++) await phone.page.waitForTimeout(100);
  await phone.page.waitForTimeout(1500); // room for a second, duplicate save to show up if there is one
  check(inCloud(offline) === 1, 'the sale reached the cloud, once', String(inCloud(offline)));
  const now = await phone.book(BOOK);
  const sold = (rows) => rows.filter((h) => !h.voided).reduce((n, h) => n + Number(h.qty), 0);
  check(now.rows.length === start.rows.length + 2 && sold(now.rows) - sold(start.rows) === 3, 'every other sale is still there, and only the three copies were added', `${now.rows.length - start.rows.length} rows, ${sold(now.rows) - sold(start.rows)} copies`);
});
