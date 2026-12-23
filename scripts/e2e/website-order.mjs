#!/usr/bin/env node
// A website order in a real browser, from the shop's website to the books:
//
//   1. The website sends a paid order for two copies of Harbour Lights. It
//      becomes a Website sale in History, stock goes down by two, the book is
//      saved, and the website is told the order is in the books.
//   2. The website sends the same order again (another device hadn't seen it).
//      Still one sale, stock unchanged.
//   3. The buyer is refunded and both copies come back: the sale is voided and
//      the stock returns.
//   4. The Website orders screen says the order came in.
//   5. A bookshop orders on invoice: the copies go out and one draft invoice
//      waits at the top of Invoices with "Check and send". Paid on the website, it is settled.
//
// The website is the stand-in in scripts/phone-shots/fake-website.js: its
// publish runs the real server rules (planWebsitePublish) against what the app
// saved, so "told the order is in the books" means the same thing it does live.
//
//   npm run e2e
//   node scripts/e2e/website-order.mjs
import { startRig } from './rig.mjs';
import { tradeOrder } from '../../tests/helpers/trade-order.js';

const BOOK = 'harbour';
const ID = 'WEB-E2E1';

/** A paid website order, in the shape the shop's website writes (docs/website-link.md). */
function webOrder(over = {}) {
  const now = new Date();
  return {
    v: 1,
    orderId: ID,
    number: `#${ID}`,
    hash: 'h1',
    test: false,
    paidAt: now.toISOString(),
    paidDay: now.toISOString().slice(0, 10),
    paymentMethod: 'Stripe',
    paymentStatus: 'paid',
    refundState: 'none',
    refund: null,
    stripePaymentIntentId: 'pi_e2e1',
    totals: { subtotal: 48, discount: 0, discountCode: '', shipping: 12, tax: 0, total: 60, giftCard: 0 },
    charged: { currency: 'CAD', amountMinor: 6000 },
    customer: { name: 'Dana Reader', email: 'dana@example.com', phone: '', address: { street: '1 Main St', unit: '', city: 'Toronto', state: 'ON', zip: 'M4B 1B3', country: 'CA' } },
    fulfillment: { method: 'shipping', status: 'paid', trackingNumber: '', trackingCarrier: '', trackingUrl: '', shippedDay: null, labelSource: null },
    books: { [BOOK]: { net: 2, sold: 2, restocked: 0, unitCAD: 24, merchCAD: 48, preorder: false, titles: ['Harbour Lights'] } },
    firstBook: BOOK,
    unlinked: [],
    ...over,
  };
}

const rig = await startRig('Website order');
const { page, step, check } = rig;
const send = (order) => page.evaluate((o) => window.__shotsWeb.push(o), order);
const inbox = () => page.evaluate((id) => JSON.parse(JSON.stringify(window.__shotsWeb.docs[id] || null)), ID);
const savedRows = () => page.evaluate(({ book, id }) => {
  const json = window.__shotsCloud.books[book];
  return json ? JSON.parse(json).hist.filter(h => h.webOrderId === id) : [];
}, { book: BOOK, id: ID });
const orderRows = async () => (await rig.book(BOOK)).rows.filter(h => h.webOrderId === ID);
const waitInBooks = (hash) => page.waitForFunction(({ id, hash }) => {
  const d = window.__shotsWeb.docs[id];
  return d && !d.pending && d.imported?.hash === hash;
}, { id: ID, hash }, { timeout: 10000 });

await rig.run(async () => {
  const start = await rig.book(BOOK);
  await page.evaluate(() => window.__shotsWeb.connect());

  step('The website sends a paid order for two copies');
  await send(webOrder());
  await waitInBooks('h1');
  const [row] = await orderRows();
  check(!!row && row.chan === 'Website' && Number(row.qty) === 2 && Number(row.price) === 24, 'History has a Website sale of two copies at CA$24', JSON.stringify(row));
  check(row?.num === `#${ID}` && row?.shipName === 'Dana Reader', 'it carries the order number and the buyer', `${row?.num} ${row?.shipName}`);
  const afterOrder = await rig.book(BOOK);
  check(afterOrder.stock === start.stock - 2, `stock went down by two (${start.stock} → ${afterOrder.stock})`);
  check((await savedRows()).length === 1, 'the sale is saved to the cloud copy of the book');
  const doc = await inbox();
  check(doc?.imported?.effect?.[BOOK] === 2, 'the website is told the order is in the books (two copies)', JSON.stringify(doc?.imported));

  step('The website sends the same order again');
  await page.evaluate((id) => { window.__shotsWeb.docs[id].pending = true; window.__shotsWeb.deliver(); }, ID);
  await waitInBooks('h1');
  check((await orderRows()).length === 1, 'still one sale for the order');
  check((await rig.book(BOOK)).stock === afterOrder.stock, 'stock unchanged');

  step('The buyer is refunded and both copies come back');
  await send(webOrder({ hash: 'h2', paymentStatus: 'refunded', refundState: 'full', books: { [BOOK]: { net: 0, sold: 2, restocked: 2, unitCAD: 24, merchCAD: 48 } } }));
  await waitInBooks('h2');
  const refunded = await orderRows();
  check(refunded.length === 1 && refunded[0].voided === true, 'the sale is voided, not deleted', JSON.stringify(refunded.map(r => r.voided)));
  check((await rig.book(BOOK)).stock === start.stock, `stock is back where it started (${start.stock})`);

  step('The Website orders screen shows it');
  await page.evaluate(() => window.switchTab('website'));
  const card = (await page.locator('#web-link-card').innerText()).replace(/\s+/g, ' ');
  check(/Up to date/i.test(card) && /just now/i.test(card), 'the card says up to date, last brought in just now', card.slice(0, 160));

  step('A bookshop orders on invoice');
  const before = (await rig.book(BOOK)).stock;
  const shop = tradeOrder();
  const inBooks = (hash) => page.waitForFunction(({ id, hash }) => window.__shotsWeb.docs[id]?.imported?.hash === hash, { id: shop.orderId, hash }, { timeout: 10000 });
  await send(shop);
  await inBooks('h1');
  check((await rig.book(BOOK)).stock === before - 5, 'its five copies leave the count');
  await page.evaluate((b) => { window.switchBook(b); window.switchTab('consignment'); window.setConSection('invoices'); }, BOOK);
  const first = page.locator('#invoices-list .invoice-card').first();
  const words = (await first.innerText()).replace(/\s+/g, ' ');
  check(/INV-TRADE-2026-001/.test(words) && /From your website/.test(words) && /CA\$141\.23/.test(words) && /Draft/i.test(words), 'its draft invoice is first in the list, at the order’s exact total', words);
  await first.getByRole('button', { name: 'Check and send' }).click();
  check(await page.locator('#inv-send-btn').isVisible() && !(await page.locator('#inv-mark-paid-btn').isVisible()), 'opening it offers Send invoice as the one main button');
  await page.evaluate(() => window.closeM('invoice-view'));
  await send(tradeOrder({ hash: 'h2', sourceUpdatedAt: '2026-12-27T15:00:00.000Z', paymentStatus: 'paid' }));
  await inBooks('h2');
  await page.evaluate(() => window.renderInvoices());
  const after = (await page.locator('#invoices-list .invoice-card').filter({ hasText: 'INV-TRADE-2026-001' }).innerText()).replace(/\s+/g, ' ');
  check(/Paid/i.test(after) && !/Check and send/.test(after), 'marked paid on the website, the invoice is settled here', after);
});
