#!/usr/bin/env node
// Two phones selling the same book, each a real browser running the whole app on one shared cloud:
//
//   1. A sale on one is on the other by itself.
//   2. Both lose their signal. Each sells, and one takes back a sale the other still shows. When the signal returns
//      nothing is lost, nothing is counted twice, the sale taken back stays so, and both phones agree with the cloud.
//   3. The line drops in the middle of a save, once before the cloud has it and once after the cloud has it but before
//      the phone hears so. Either way the sale ends up there once.
//   4. A phone sells with no signal and is closed. Opened again later, it sends that sale by itself.
//   5. A phone is closed while a sale is on its way, once before the cloud has it and once after. Either way it counts once.
//
//   npm run e2e
//   node scripts/e2e/two-devices.mjs
import { startRig } from './rig.mjs';
import { createSharedCloud } from './shared-cloud.mjs';

const BOOK = 'harbour';
const TITLE = 'Harbour Lights';

const rig = await startRig('Two devices', { port: 5305, openFirst: false });
const { step, check } = rig;
const cloud = createSharedCloud();
const open = (name, context = null) => rig.openDevice({
  query: '?shared=1', context, before: (own, page) => cloud.connect(own, page, name),
});

const live = (rows) => rows.filter((h) => !h.voided);
const copies = (rows) => live(rows).reduce((n, h) => n + Number(h.qty), 0);
const cents = (rows) => live(rows).filter((h) => !h.artistPending && !h.gratuity).reduce((n, h) => n + Math.round(Number(h.qty) * Number(h.price) * 100), 0);
const latest = async (device) => (await device.book(BOOK)).rows[0].sheetsId;
const inCloud = (id) => cloud.part(BOOK, 'hist').filter((h) => h.sheetsId === id).length;
const waiting = (device) => device.page.evaluate(() => Object.keys(localStorage)
  .filter((k) => k.startsWith('lm-sync-queue')).flatMap((k) => { try { return JSON.parse(localStorage.getItem(k)) || []; } catch { return []; } }).length);

/** Until every one of these sales is in the cloud and no device has anything left to send. */
async function settled(ids, devices) {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    const counts = ids.map(inCloud);
    const left = await Promise.all(devices.map(waiting));
    const shown = await Promise.all(devices.map(async (d) => { const rows = (await d.book(BOOK)).rows; return ids.every((id) => rows.some((h) => h.sheetsId === id)); }));
    if (counts.every((n) => n > 0) && left.every((n) => n === 0) && shown.every(Boolean)) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  await new Promise((r) => setTimeout(r, 800)); // room for a second, duplicate save to show up if there is one
}

/** Every sale once, and the count and the money on each phone are what the rows add up to. */
async function addsUp(start, ids, devices, { takenBack = [] } = {}) {
  check(ids.every((id) => inCloud(id) === 1), 'every sale is in the cloud exactly once', ids.map((id) => `${id}: ${inCloud(id)}`).join(', '));
  const stored = cloud.part(BOOK, 'hist');
  check(takenBack.every((id) => stored.find((h) => h.sheetsId === id)?.voided), takenBack.length ? 'the sale taken back stays taken back' : 'nothing was taken back');
  const sold = copies(stored) - copies(start.rows);
  const meta = cloud.part(BOOK, 'metadata');
  check(Math.round(meta.revenue * 100) === cents(stored), `the cloud's revenue is the sum of its sales (${meta.revenue})`, String(cents(stored) / 100));
  for (const device of devices) {
    const now = await device.page.evaluate((id) => { const s = window.__shotsMain.states[id]; return { stock: s.stock, revenue: s.revenue, ids: s.hist.map((h) => h.sheetsId + (h.voided ? ' void' : '')) }; }, BOOK);
    check(now.stock === start.stock - sold, `${device.name}: ${start.stock} copies less ${sold} sold is ${now.stock}`);
    check(now.revenue === meta.revenue && now.ids.join() === stored.map((h) => h.sheetsId + (h.voided ? ' void' : '')).join(), `${device.name}: shows the same sales and money as the cloud`);
  }
}

await rig.run(async () => {
  const phone = Object.assign(await open('phone'), { name: 'phone' });
  const tablet = Object.assign(await open('tablet'), { name: 'tablet' });
  const start = await phone.book(BOOK);
  const both = [phone, tablet];

  step('One sells, the other sees it');
  await phone.sell(BOOK, TITLE, 1);
  const first = await latest(phone);
  await settled([first], both);
  await addsUp(start, [first], both);

  step('Both lose their signal, and both sell');
  for (const d of both) await d.context.setOffline(true);
  await phone.sell(BOOK, TITLE, 2);
  const fromPhone = [await latest(phone)];
  await phone.sell(BOOK, TITLE, 1);
  fromPhone.push(await latest(phone));
  await tablet.sell(BOOK, TITLE, 3);
  const fromTablet = [await latest(tablet)];
  await tablet.page.evaluate(({ id, sale }) => {
    window.switchBook(id);
    window.switchTab('history');
    window.openEditHist(window.__shotsMain.states[id].hist.findIndex((h) => h.sheetsId === sale));
  }, { id: BOOK, sale: first });
  await tablet.page.locator('#edit-void-btn').tap();
  check([...fromPhone, ...fromTablet].every((id) => inCloud(id) === 0), 'nothing reached the cloud yet');
  check((await waiting(phone)) === 1 && (await waiting(tablet)) === 1, 'each keeps its own change waiting');

  step('The signal comes back, for one and then the other');
  await tablet.context.setOffline(false);
  await phone.context.setOffline(false);
  const sales = [first, ...fromPhone, ...fromTablet];
  await settled(sales, both);
  await addsUp(start, sales, both, { takenBack: [first] });

  for (const [when, what] of [['before', 'before the cloud has it'], ['after', 'after the cloud has it, before the phone hears so']]) {
    step(`The line drops in the middle of a save, ${what}`);
    cloud.dropNextSave('phone', when);
    await phone.sell(BOOK, TITLE, 1);
    sales.push(await latest(phone));
    await settled(sales, both);
    check(!cloud.stillToDrop('phone'), 'the save was cut off once');
    await addsUp(start, sales, both, { takenBack: [first] });
  }

  step('A phone sells with no signal and is closed');
  await phone.context.setOffline(true);
  await phone.sell(BOOK, TITLE, 2);
  sales.push(await latest(phone));
  await phone.page.close({ runBeforeUnload: false });
  await tablet.sell(BOOK, TITLE, 1);
  sales.push(await latest(tablet));
  await phone.context.setOffline(false);
  check(inCloud(sales.at(-2)) === 0, 'its sale is only on that phone');
  const again = Object.assign(await open('phone', phone.context), { name: 'phone' });
  await settled(sales, [again, tablet]);
  await addsUp(start, sales, [again, tablet], { takenBack: [first] });

  step('A phone sells on a very slow line and is closed before the save arrives');
  cloud.slowLine('phone', true);
  await again.sell(BOOK, TITLE, 1);
  sales.push(await latest(again));
  await again.page.close({ runBeforeUnload: false });
  cloud.slowLine('phone', false);
  check(inCloud(sales.at(-1)) === 0, 'its sale is only on that phone');
  const third = Object.assign(await open('phone', phone.context), { name: 'phone' });
  await settled(sales, [third, tablet]);
  await addsUp(start, sales, [third, tablet], { takenBack: [first] });

  step('A phone sells, the cloud has it, but the phone is closed before it hears so');
  cloud.dropNextSave('phone', 'after');
  await third.sell(BOOK, TITLE, 1);
  sales.push(await latest(third));
  for (const end = Date.now() + 10000; !inCloud(sales.at(-1)) && Date.now() < end;) await new Promise((r) => setTimeout(r, 20));
  await third.page.close({ runBeforeUnload: false });
  const fourth = Object.assign(await open('phone', phone.context), { name: 'phone' });
  await settled(sales, [fourth, tablet]);
  await addsUp(start, sales, [fourth, tablet], { takenBack: [first] });
});
