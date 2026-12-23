// The assistant's record card: what the AI may say, what the card shows, and that saving and Undo leave the books right.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';
import { checkEntries, entriesTool, prepareEntries, shopElsewhere } from '../src/agent/entries.js';
import { entriesHtml } from '../src/agent/views/entries-view.js';
import { escapeHtml } from '../src/lib/html.js';
import { questionTools } from '../src/agent/toolset.js';
import { editRows } from '../src/agent/record.js';

const TODAY = '2026-06-16';
const shop = (over = {}) => ({ id: 7, name: 'Corner Books', rate: 40, sent: 10, sold: 3, returned: 0, outstanding: 7, amountOwed: 0, ...over });
const ctx = (over = {}) => ({
  books: {
    night: { id: 'night', title: 'Night Walks', currency: 'CA$', listPrice: 45, maxPrint: 200, productionCost: 3000 },
    salt: { id: 'salt', title: 'Salt Roads', currency: 'US$', listPrice: 40, maxPrint: 80 },
  },
  states: {
    night: { stock: 177, hist: [], ledger: [], stores: [shop()] },
    salt: { stock: 20, hist: [], ledger: [], stores: [] },
  },
  taxCenter: { trips: [{ name: 'Toronto Word Fair' }], tripBudgets: {}, businessExpenses: [] },
  today: TODAY, baseCurrency: 'CAD', categories: ['Travel', 'Events & Exhibitions', 'Other'], ...over,
});
const made = (...entries) => prepareEntries({ entries }, ctx());
const first = (...entries) => made(...entries).batch.items[0];

describe('what the AI said, read against the records', () => {
  it('puts a market sale and its cost on one card, with the count after', () => {
    const out = made({ type: 'sale', bookId: 'night', copies: 4, priceEach: 25, channel: 'Book Fair' }, { type: 'cost', what: 'Market table', amount: 30, category: 'Events & Exhibitions' });
    expect(out.rejected).toEqual([]);
    expect(out.batch.items[0].line).toMatchObject({ title: 'Sold 4 copies of Night Walks', was: 177, now: 173, money: 100 });
    expect(out.batch.items[1].line).toMatchObject({ money: -30, title: 'Market table' });
    expect(out.batch.items[0].entry).toMatchObject({ date: TODAY, price: 25 });
  });

  it('works out the price of one from a total, and says so when it does not split evenly', () => {
    expect(first({ type: 'sale', bookId: 'night', copies: 2, total: 80 }).entry.price).toBe(40);
    const odd = first({ type: 'sale', bookId: 'night', copies: 3, total: 100 });
    expect(odd.entry.price).toBe(33.33);
    expect(odd.said[0]).toContain('99.99');
  });

  it('counts down through the card, and stops at the last copy', () => {
    const out = made({ type: 'sale', bookId: 'night', copies: 170 }, { type: 'gift', bookId: 'night', copies: 8 });
    expect(out.batch.items).toHaveLength(1);
    expect(out.rejected[0].reason).toMatch(/7/);
  });

  it('refuses a shop it does not know, and takes one that is being added', () => {
    expect(made({ type: 'sent_to_shop', bookId: 'night', copies: 5, shop: 'Pier Shop' }).error).toMatch(/Pier Shop is not one of the shops/);
    const out = made({ type: 'new_shop', bookId: 'night', shop: 'Pier Shop', commission: 35 }, { type: 'sent_to_shop', bookId: 'night', copies: 5, shop: 'Pier Shop' });
    expect(out.rejected).toEqual([]);
    expect(out.batch.items.map((i) => i.entry.type)).toEqual(['newshop', 'dropoff']);
  });

  it('takes the book of a new shop from the copies going to it', () => {
    const out = made({ type: 'new_shop', shop: 'Quay Books', commission: 35, place: 'Halifax' }, { type: 'sent_to_shop', bookId: 'night', copies: 6, shop: 'quay books' });
    expect(out.rejected).toEqual([]);
    expect(out.batch.items[0].entry).toMatchObject({ type: 'newshop', bookId: 'night', rate: 35, city: 'Halifax' });
    expect(made({ type: 'new_shop', shop: 'Quay Books' }).error).toBe('Which book is it?');
  });

  it('puts a shop that sells another book on this one too', () => {
    const out = made({ type: 'sent_to_shop', bookId: 'salt', copies: 5, shop: 'corner books' });
    expect(out.batch.items.map((i) => i.entry.type)).toEqual(['newshop', 'dropoff']);
    expect(out.batch.items[0].entry).toMatchObject({ shopName: 'Corner Books', rate: 40 });
  });

  it('sells copies of a book added on the same card', () => {
    const out = made({ type: 'new_book', name: 'Low Tide', author: 'Mara Voss', priceEach: 34, copies: 100 }, { type: 'sale', bookId: 'Low Tide', copies: 1 });
    expect(out.rejected).toEqual([]);
    expect(out.batch.items[1].line).toMatchObject({ was: 100, now: 99, money: 34 });
  });

  it('adds up two reprints of one book', () => {
    const out = made({ type: 'reprint', bookId: 'night', copies: 50, amount: 400 }, { type: 'reprint', bookId: 'night', copies: 10 });
    expect(out.batch.items.at(-1).line.now).toBe(237);
    expect(checkEntries(out.batch.items.map((i) => i.entry), ctx()).every((r) => !r.result.blocking.length)).toBe(true);
  });

  it.each([
    [{ type: 'refund', bookId: 'night' }, /not something/],
    [{ type: 'sale', bookId: 'teapot', copies: 1 }, /no book/],
    [{ type: 'sale', copies: 1 }, /Which book/],
    [{ type: 'sale', bookId: 'night' }, /How many/],
    [{ type: 'sale', bookId: 'night', copies: 1.5 }, /How many/],
    [{ type: 'sale', bookId: 'salt', copies: 1, currency: 'CAD' }, /counted in USD/],
    [{ type: 'sale', bookId: '__proto__', copies: 1 }, /no book/],
    [{ type: 'new_fair', name: 'toronto word fair', date: '2026-07-01' }, /already/],
    [{ type: 'new_book', name: 'Night walks', priceEach: 10, copies: 5 }, /already/],
    [{ type: 'new_book', name: 'Low Tide', priceEach: 10, copies: 5, isbn: '9780306406158' }, /not a valid ISBN/],
    [{ type: 'new_shop', bookId: 'night', shop: 'Pier Shop', commission: 140 }, /between 0 and 100/],
  ])('refuses %j', (entry, why) => {
    const out = made(entry);
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(why);
  });

  it('keeps emails and phone numbers out of what is recorded', () => {
    expect(JSON.stringify(made({ type: 'gift', bookId: 'night', copies: 1, to: 'Sam sam@example.com 416 555 0100' }).batch)).not.toMatch(/example\.com|555/);
  });

  it('offers no refund, payment or delete', () => {
    expect(entriesTool.parameters.properties.entries.items.properties.type.enum.join(' ')).not.toMatch(/refund|pay|delete|void/);
  });

  it('finds a shop on any book', () => expect(shopElsewhere(ctx().states, 'CORNER BOOKS').id).toBe(7));
});

describe('the tool in a question', () => {
  const turn = () => questionTools({ tools: [], mayPrepare: true, entries: ctx });
  it('never puts one thing on two cards', async () => {
    const t = turn();
    const args = { entries: [{ type: 'sale', bookId: 'night', copies: 1 }] };
    const out = await t.executeTool('recordEntries', args, {});
    expect(out.batch.items).toHaveLength(1);
    expect(JSON.parse(JSON.stringify(out)).batch).toBeUndefined();
    expect((await t.executeTool('recordEntries', args, {})).batch).toBeUndefined();
  });
  it('leaves an AI that may not prepare changes with looking up only', () => {
    expect(questionTools({ tools: [], entries: ctx }).tools.map((t) => t.name)).toEqual(['lookUpRecords']);
  });
});

describe('the record both apps share', () => {
  it('never holds who a gift went to', () => {
    const { items } = made({ type: 'gift', bookId: 'night', copies: 1, to: 'Rosa Diaz' }).batch;
    expect(items[0].entry.recipient).toBe('Rosa Diaz');
    expect(JSON.stringify(editRows(items))).not.toContain('Rosa');
    expect(editRows(items)[0]).toEqual({ label: 'Gave away 1 copy of Night Walks', from: '177 here', to: '176 here' });
  });
});

describe('saved in the real app', () => {
  let app; let rec;
  const M = () => app.main;
  const state = () => M().states.night;
  const run = async (...entries) => {
    const out = prepareEntries({ entries }, rec.entriesContext());
    expect(out.rejected).toEqual([]);
    const saved = await rec.saveEntries(out.batch.items);
    await app.settle();
    return { ...saved, batch: out.batch };
  };
  const undo = async (logged) => { const why = rec.whyNotBack(logged); if (why) return why; await rec.takeBackEntries(logged); await app.settle(); return ''; };

  beforeAll(async () => {
    app = await loadApp({ books: [makeBook({ id: 'night', title: 'Night Walks', currency: 'CA$', listPrice: 45, maxPrint: 100, productionCost: 500 })] });
    rec = await import('../src/agent/record-entries.js');
  }, 30000);
  beforeEach(async () => {
    await app.resetBook('night', { expenses: [], hist: [], ledger: [], stores: [], stock: 100 });
    Object.assign(M().TAX_CENTER, { businessExpenses: [], trips: [], tripBudgets: {} });
  });

  it('records a fair, its sale and its cost, and takes all of it back', async () => {
    const { logged, problem } = await run(
      { type: 'new_fair', name: 'Pier Market', date: TODAY, amount: 200 },
      { type: 'sale', bookId: 'night', copies: 4, priceEach: 25, fair: 'Pier Market' },
      { type: 'cost', what: 'Table', amount: 30, fair: 'Pier Market' },
    );
    expect(problem).toBe('');
    expect(state().stock).toBe(96);
    expect(state().hist[0]).toMatchObject({ qty: 4, price: 25 });
    expect(state().hist[0].notes).toContain('Pier Market');
    expect(M().TAX_CENTER.businessExpenses[0]).toMatchObject({ amount: 30, trip: 'Pier Market' });
    expect(M().TAX_CENTER.tripBudgets).toEqual({ 'Pier Market': 200 });
    expect(await undo(logged)).toBe('');
    expect(state().stock).toBe(100);
    expect(M().TAX_CENTER.businessExpenses).toEqual([]);
    expect(M().TAX_CENTER.trips).toEqual([]);
    expect(M().TAX_CENTER.tripBudgets).toEqual({});
  });

  it('adds a shop, sends copies, records its sale, and takes all of it back', async () => {
    const { logged, problem } = await run(
      { type: 'new_shop', bookId: 'night', shop: 'Pier Shop', commission: 40 },
      { type: 'sent_to_shop', bookId: 'night', copies: 10, shop: 'Pier Shop' },
      { type: 'shop_sold', bookId: 'night', copies: 3, shop: 'Pier Shop' },
    );
    expect(problem).toBe('');
    expect(state().stock).toBe(90);
    expect(state().stores[0]).toMatchObject({ name: 'Pier Shop', sent: 10, sold: 3, outstanding: 7 });
    expect(await undo(logged)).toBe('');
    expect(state().stock).toBe(100);
    expect(state().stores).toEqual([]);
  });

  it('keeps a shop that has had copies since', async () => {
    const { logged } = await run({ type: 'new_shop', bookId: 'night', shop: 'Pier Shop' });
    await run({ type: 'sent_to_shop', bookId: 'night', copies: 1, shop: 'Pier Shop' });
    expect(await undo(logged)).toMatch(/has had copies/);
    expect(state().stores).toHaveLength(1);
  });

  it('moves the print run and the cost with a reprint, and back', async () => {
    const { logged } = await run({ type: 'reprint', bookId: 'night', copies: 50, amount: 400 });
    expect(M().BOOKS.night).toMatchObject({ maxPrint: 150, productionCost: 900 });
    expect(state().stock).toBe(150);
    await undo(logged);
    expect(M().BOOKS.night).toMatchObject({ maxPrint: 100, productionCost: 500 });
    expect(state().stock).toBe(100);
  });

  it('will not take back a reprint whose copies are gone', async () => {
    const { logged } = await run({ type: 'reprint', bookId: 'night', copies: 50 });
    await run({ type: 'sale', bookId: 'night', copies: 120 });
    expect(await undo(logged)).toMatch(/gone already/);
    expect(M().BOOKS.night.maxPrint).toBe(150);
    await app.resetBook('night', { hist: [], stock: 150 });
    await undo(logged);
  });

  it('adds a book with a sale of it, and takes both back', async () => {
    const { logged, problem } = await run({ type: 'new_book', name: 'Low Tide', author: 'Mara Voss', priceEach: 34, copies: 80 }, { type: 'sale', bookId: 'Low Tide', copies: 2 });
    expect(problem).toBe('');
    expect(M().BOOKS['low-tide']).toMatchObject({ title: 'Low Tide', listPrice: 34, currency: 'CA$', threshold: 10 });
    expect(M().states['low-tide'].stock).toBe(78);
    expect(await undo(logged)).toBe('');
    expect(M().BOOKS['low-tide']).toBeUndefined();
    expect(M().states['low-tide']).toBeUndefined();
  });

  it("puts a book's own cost on that book, and takes it off", async () => {
    const { logged } = await run({ type: 'cost', bookId: 'night', what: 'Proofreading', amount: 60 });
    expect(state().expenses[0]).toMatchObject({ desc: 'Proofreading', amount: 60, currency: 'CAD', baseAmount: 60 });
    await undo(logged);
    expect(state().expenses).toEqual([]);
  });

  it('stops where the records no longer allow it, and says what was saved', async () => {
    const out = prepareEntries({ entries: [{ type: 'sale', bookId: 'night', copies: 60 }, { type: 'gift', bookId: 'night', copies: 30 }] }, rec.entriesContext());
    await run({ type: 'sale', bookId: 'night', copies: 20 });
    expect(rec.readCard({ ...out.batch, skipped: [] }).blocked).toBe(true);
    const saved = await rec.saveEntries(out.batch.items);
    expect(saved.logged).toHaveLength(1);
    expect(saved.problem).toMatch(/20 copies/);
  });
});

describe('the card', () => {
  const card = (status, over = {}) => {
    const { batch } = made({ type: 'sale', bookId: 'night', copies: 4, priceEach: 25 }, { type: 'gift', bookId: 'night', copies: 1, to: '<b>Rosa</b>' });
    const b = { ...batch, id: 'b1', agentId: 'a1', status, skipped: [], ...over };
    const rows = batch.items.map((i) => ({ ref: i.ref, type: i.entry.type, off: b.skipped.includes(i.ref), line: i.line, who: i.entry.recipient || '', stop: '', notes: [] }));
    document.body.innerHTML = entriesHtml(b, { rows, blocked: false, money: null }, escapeHtml);
    return document.body;
  };
  it('shows each entry and asks once', () => {
    const el = card('open');
    expect(el.querySelectorAll('li')).toHaveLength(2);
    expect(el.textContent).toContain('177 → 173 here');
    expect(el.querySelector('[data-action="intel.apply"]').textContent).toBe('Record all 2');
    expect(el.querySelector('li b b')).toBeNull();
  });
  it('offers Undo once recorded, and not after it was taken back', () => {
    expect(card('applied').querySelector('[data-agent="undo-entries"]').dataset.key).toBe('execution-a1');
    expect(card('applied', { undone: true }).querySelector('[data-agent]')).toBeNull();
  });
});
