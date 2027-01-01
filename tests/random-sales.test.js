// @vitest-environment jsdom
//
// Random days at the shop, and a paper notebook beside them. Every kind of sale, gift, correction, void and shop move is
// made through the app's own actions, in random order; the notebook below writes down the same things its own, simpler way.
// After every single step the app's copies, money, channels and shops must say what the notebook says, to the cent, and the
// rows sent to the Google Sheet must be the ones the book holds. A failure prints its seed and the last steps, so it can be
// run again.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';

// Every row on its way to the Google Sheet, in order.
const sent = vi.hoisted(() => /** @type {any[]} */ ([]));
vi.mock('../src/core/sheet-queue.js', async (original) => ({ ...await original(), syncToSheets: (row) => { sent.push(structuredClone(row)); } }));

const BOOK = 'harbour';
const PRINTED = 400;
const SHOPS = [{ id: 7, name: 'Paper Moon', rate: 40 }, { id: 8, name: 'Blue Heron', rate: 35 }, { id: 9, name: 'Corner Shelf', rate: 33.3 }];
const CHANNELS = ['Website', 'Book Fair', 'Manual', 'Stripe'];
// Prices that don't divide evenly, which is where cents go missing.
const PRICES = [10, 19.99, 24.95, 33.33, 40, 0.1];

let app;
let sales;
let moves;
let changeBook;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-02T10:00:00Z') });
  app = await loadApp({
    books: [makeBook({ id: BOOK, maxPrint: PRINTED })],
    storage: { 'lm-sheets-url': 'https://script.google.com/macros/s/AKfycbMadeUp/exec' },
  });
  // After the app has started, so they find the Sheet's address this device kept.
  sales = await import('../src/actions/sales-ledger.js');
  moves = await import('../src/actions/consignment-moves.js');
  ({ changeBook } = await import('../src/actions/change-book.js'));
}, 30000);
afterAll(() => vi.useRealTimers());

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const cents = (amount) => Math.round(amount * 100 + 1e-7);

/** What the notebook's lines add up to. Each line: { kind, chan, qty, each (cents), due (cents), shop, paid, good, voided }. */
function notebookTotals(lines) {
  const t = { stock: PRINTED, sold: 0, revenue: 0, channels: {}, shops: {} };
  for (const { id } of SHOPS) t.shops[id] = { sent: 0, sold: 0, returned: 0, owed: 0 };
  for (const l of lines) {
    if (l.voided) continue;
    const money = l.kind === 'shop sale' ? l.due : l.qty * l.each;
    if (l.kind === 'sale' || l.kind === 'gift') t.stock -= l.qty;
    if (l.kind === 'shipment') { t.stock -= l.qty; t.shops[l.shop].sent += l.qty; }
    if (l.kind === 'return') { if (l.good) t.stock += l.qty; t.shops[l.shop].returned += l.qty; }
    if (l.kind === 'shop sale') { t.shops[l.shop].sold += l.qty; if (l.paid === 'pending') t.shops[l.shop].owed += l.due; }
    if (l.kind === 'sale' || l.kind === 'shop sale') { t.sold += l.qty; t.revenue += money; }
    if (l.kind === 'sale' || l.kind === 'shop sale' || l.kind === 'gift') {
      const c = t.channels[l.chan] ||= { txns: 0, units: 0, revenue: 0 };
      c.txns += 1; c.units += l.qty; c.revenue += money;
    }
  }
  t.stock = Math.max(0, t.stock);
  for (const shop of Object.values(t.shops)) shop.outstanding = Math.max(0, shop.sent - shop.sold - shop.returned);
  return t;
}

/** The same figures, as the app has them. */
function appTotals(s) {
  const channels = {};
  for (const [name, c] of Object.entries(s.chStats)) if (c.txns) channels[name] = { txns: c.txns, units: c.units, revenue: cents(c.revenue) };
  const shops = {};
  for (const st of s.stores) shops[st.id] = { sent: st.sent, sold: st.sold, returned: st.returned, owed: cents(st.amountOwed), outstanding: st.outstanding };
  return { stock: s.stock, sold: s.sold, revenue: cents(s.revenue), channels, shops };
}

/** What the Sheet would hold once everything waiting has reached it: each row by its id, the last word counting. */
function sheetRows() {
  const rows = new Map();
  for (const payload of sent) {
    if (payload.action === 'delete') rows.delete(payload.sheetsId);
    else if (payload.type === 'order' || payload.type === 'consignment') rows.set(payload.sheetsId, payload);
  }
  return [...rows.values()].map((r) => `${r.sheetsId} ${r.qty} ${r.type === 'order' ? cents(r.total) : cents(r.amountDue)}`).sort();
}
function bookRows(s) {
  return [
    ...s.hist.filter((h) => !h.voided && !h.consignmentLink).map((h) => `${h.sheetsId} ${h.qty} ${cents(h.qty * h.price)}`),
    ...s.ledger.filter((e) => !e.voided).map((e) => `${e.sheetsId} ${e.qty} ${cents(e.amountDue)}`),
  ].sort();
}

async function randomDays(seed, steps) {
  const rand = rng(seed);
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const upTo = (n) => 1 + Math.floor(rand() * n);
  await app.resetBook(BOOK, { hist: [], ledger: [], stores: SHOPS.map((st) => ({ ...st, sent: 0, sold: 0, returned: 0, outstanding: 0, amountOwed: 0 })) });
  sent.length = 0;
  const s = app.main.states[BOOK];
  /** @type {any[]} */
  const notebook = [];
  const said = [];
  const day = () => `2026-${String(upTo(10)).padStart(2, '0')}-${String(upTo(28)).padStart(2, '0')}`;
  const atShop = (id) => notebook.filter((l) => l.shop === id && !l.voided)
    .reduce((n, l) => n + (l.kind === 'shipment' ? l.qty : -l.qty), 0);

  const steps_ = {
    sell() {
      const line = { kind: 'sale', chan: pick(CHANNELS), qty: upTo(4), each: cents(pick(PRICES)) };
      line.row = sales.writeOrderToLedger(BOOK, { num: `O-${notebook.length}`, chan: line.chan, qty: line.qty, price: line.each / 100, date: day() });
      notebook.push(line);
      return `sell ${line.qty} at ${line.each}`;
    },
    async give() {
      const line = { kind: 'gift', chan: 'Gratuity', qty: 1, each: 0 };
      const out = await sales.recordGratuity(BOOK, { qty: 1, ref: 'A reader', date: day() });
      if (!out.ok) return 'no copies left to give';
      notebook.push({ ...line, row: out.row });
      return 'give one away';
    },
    send() {
      const shop = pick(SHOPS);
      const qty = upTo(8);
      if (qty > s.stock) return 'not enough to send';
      notebook.push({ kind: 'shipment', shop: shop.id, qty, entry: moves.shipToStore(BOOK, shop.id, { qty, date: day() }) });
      return `send ${qty} to ${shop.name}`;
    },
    shopSells() {
      const shop = pick(SHOPS);
      const qty = Math.min(upTo(3), atShop(shop.id));
      if (qty < 1) return `${shop.name} has none`;
      const due = Math.round(qty * cents(pick(PRICES)) * (1 - shop.rate / 100));
      const paid = pick(['pending', 'paid']);
      const { entry } = moves.recordStoreSale(BOOK, shop.id, { qty, amountDue: due / 100, paid, date: day() });
      notebook.push({ kind: 'shop sale', chan: 'Consignment', shop: shop.id, qty, due, paid, entry });
      return `${shop.name} sells ${qty}, owes ${due}`;
    },
    comeBack() {
      const shop = pick(SHOPS);
      const qty = Math.min(upTo(3), atShop(shop.id));
      if (qty < 1) return `${shop.name} has none to return`;
      const good = rand() < 0.7;
      const { entry } = moves.recordStoreReturn(BOOK, shop.id, { qty, date: day(), cond: good ? 'Good condition' : 'Damaged' });
      notebook.push({ kind: 'return', shop: shop.id, qty, good, entry });
      return `${qty} back from ${shop.name}${good ? '' : ', damaged'}`;
    },
    void() {
      const line = pick(notebook.filter((l) => !l.voided));
      if (!line) return 'nothing to void';
      if (line.row) sales.voidSale(BOOK, line.row);
      else moves.voidStoreEntry(BOOK, line.entry);
      line.voided = true;
      return `void the ${line.kind} of ${line.qty}`;
    },
    bringBack() {
      const line = pick(notebook.filter((l) => l.voided));
      if (!line) return 'nothing to bring back';
      if (line.row) sales.unvoidSale(BOOK, line.row);
      else moves.voidStoreEntry(BOOK, line.entry, { undo: true });
      line.voided = false;
      return `bring back the ${line.kind} of ${line.qty}`;
    },
    correct() {
      const line = pick(notebook.filter((l) => l.kind === 'sale'));
      if (!line) return 'nothing to correct';
      const next = { qty: upTo(5), each: cents(pick(PRICES)), chan: pick(CHANNELS) };
      sales.correctSale(BOOK, line.row, { qty: next.qty, price: next.each / 100, chan: next.chan, date: day() });
      Object.assign(line, next);
      return `correct a sale to ${next.qty} at ${next.each}`;
    },
    goWrong() {
      const before = JSON.stringify(s);
      const waiting = sent.length;
      expect(() => changeBook(BOOK, 'A change that goes wrong', (now) => {
        now.hist.unshift({ num: 'HALF', chan: 'Manual', qty: 3, price: 5 });
        now.ledger.length = 0;
        now.stock = 1;
        throw new Error('half way');
      })).toThrow('half way');
      expect(JSON.stringify(s)).toBe(before);
      expect(sent.length).toBe(waiting);
      return 'a change goes wrong and leaves nothing behind';
    },
  };
  const often = ['sell', 'sell', 'sell', 'send', 'send', 'shopSells', 'shopSells', 'comeBack', 'give', 'void', 'void', 'bringBack', 'correct', 'goWrong'];

  for (let i = 0; i < steps; i++) {
    vi.setSystemTime(Date.now() + 61000);
    said.push(await steps_[pick(often)]());
    const where = `seed ${seed}, step ${i + 1}: ${said.slice(-6).join(' > ')}`;
    expect(appTotals(s), where).toEqual(notebookTotals(notebook));
    expect(sheetRows(), `the Sheet, ${where}`).toEqual(bookRows(s));
  }
  // What was saved is what is on screen.
  await app.main.saveState(BOOK);
  await app.settle();
  expect(app.cloud.lastSave(BOOK)?.state, `seed ${seed}: the saved book`).toEqual(JSON.parse(JSON.stringify(s)));
}

describe('random days at the shop', () => {
  // Seed 3 found this: the shop's shelf still held 3 copies that had never gone there.
  it('leaves nothing at a shop once everything sent there has been voided, whatever the order', async () => {
    await app.resetBook(BOOK, { hist: [], ledger: [], stores: [{ ...SHOPS[0], sent: 0, sold: 0, returned: 0, outstanding: 0, amountOwed: 0 }] });
    const out = moves.shipToStore(BOOK, 7, { qty: 3, date: '2026-10-01' });
    const { entry: back } = moves.recordStoreReturn(BOOK, 7, { qty: 3, date: '2026-10-02', cond: 'Good condition' });
    moves.voidStoreEntry(BOOK, out);
    moves.voidStoreEntry(BOOK, back);
    expect(app.main.states[BOOK].stores[0]).toMatchObject({ sent: 0, returned: 0, outstanding: 0 });
    expect(app.main.states[BOOK].stock).toBe(PRINTED);
  });

  for (const seed of Array.from({ length: 30 }, (_, i) => i + 1)) {
    it(`add up like the notebook (${seed})`, () => randomDays(seed, 60), 20000);
  }
});
