#!/usr/bin/env node
// A fair day in a real browser: the app on a phone-sized screen with no
// network, driven by taps the way a seller uses it.
//
//   1. Sell two copies of Harbour Lights at the register.
//   2. Undo that sale from the bar that appears under the register.
//   3. Sell one more, then void it from History's edit window.
//
// After each step it checks the book's saved history and stock, and it fails
// on any uncaught error in the page. The unit tests run the same code in a
// simulated page (jsdom); this run is the one that would catch a register
// that only breaks in a real browser: layout hiding a button, a module that
// fails to load, an event that never fires.
//
// Setup (dev server, fake cloud, phone page) is shared in ./rig.mjs.
//
//   npm run e2e
//   CHROME_PATH=/path/to/chrome node scripts/e2e/fair-day.mjs
import { startRig } from './rig.mjs';

const BOOK = 'harbour';
const TITLE = 'Harbour Lights';

const rig = await startRig('Fair day');
const { page, step, check } = rig;
// The newest register sale on the book that hasn't been voided.
const newestFairSale = (rows) => rows.find(h => h.chan === 'Book Fair' && !h.voided);

await rig.run(async () => {
  const start = await rig.book(BOOK);

  step('Sell two copies at the register');
  const total = await rig.sell(BOOK, TITLE, 2);
  check(/48/.test(total), `checkout shows the total for two copies (${total})`);
  const afterSale = await rig.book(BOOK);
  const sale = newestFairSale(afterSale.rows);
  check(!!sale && Number(sale.qty) === 2, 'History has the sale, two copies, channel Book Fair', JSON.stringify(sale));
  check(afterSale.stock === start.stock - 2, `stock went down by two (${start.stock} → ${afterSale.stock})`);

  step('Undo it from the register');
  const undo = page.locator('#fm-undo-btn');
  check(await undo.isVisible(), 'the Undo bar is showing');
  await undo.tap();
  await page.waitForFunction(({ id, num }) => window.__shotsMain.states[id].hist.find(h => h.num === num)?.voided, { id: BOOK, num: sale.num });
  const afterUndo = await rig.book(BOOK);
  check(afterUndo.rows.find(h => h.num === sale.num)?.voidedReason === 'Undone at the register', 'the sale is voided, marked as undone at the register');
  check(afterUndo.stock === start.stock, `stock is back where it started (${afterUndo.stock})`);

  step('Sell one more, then void it from History');
  await rig.sell(BOOK, TITLE, 1);
  const second = newestFairSale((await rig.book(BOOK)).rows);
  check(!!second && Number(second.qty) === 1, 'History has the one-copy sale', JSON.stringify(second));
  await page.evaluate((id) => { window.switchBook(id); window.switchTab('history'); }, BOOK);
  const idx = await page.evaluate(({ id, num }) => window.__shotsMain.states[id].hist.findIndex(h => h.num === num), { id: BOOK, num: second.num });
  // On a phone the Edit button sits inside the folded row: open the row first.
  const edit = page.locator(`button[data-action='["openEditHist",${idx}]']`).first();
  await page.locator('#hist-body tr.hist-row', { has: edit }).locator('.hist-num, td').first().tap();
  await edit.tap();
  await page.locator('#edit-void-btn').tap();
  await page.waitForFunction(({ id, num }) => window.__shotsMain.states[id].hist.find(h => h.num === num)?.voided, { id: BOOK, num: second.num });
  const afterVoid = await rig.book(BOOK);
  check(afterVoid.stock === start.stock, `stock is back where it started (${afterVoid.stock})`);
});
