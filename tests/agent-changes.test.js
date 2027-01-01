// The assistant's change cards: every change it can make is saved in the real app, then taken back, and the books have to
// come out exactly as they went in.
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';
import { entriesHtml } from '../src/agent/views/entries-view.js';
import { escapeHtml } from '../src/lib/html.js';
import { cloud } from '../src/data/cloud.js';

const TODAY_ISH = /^\d{4}-\d{2}-\d{2}$/;
let app; let rec; let entriesMod; let rules;
const M = () => app.main;
const state = () => M().states.night;
const tax = () => M().TAX_CENTER;
const plain = (v) => JSON.parse(JSON.stringify(v ?? null));
/** What has to come back exactly. Empty and missing are the same thing; times of saving don't count. */
const clean = (v) => (Array.isArray(v) ? v.map(clean) : v && typeof v === 'object'
  ? Object.fromEntries(Object.entries(v).filter(([k, x]) => !['updatedAt', 'voidedAt', 'ts', 'modifiedAt', 'edited', 'after'].includes(k) && x !== '' && x !== null && x !== false && x !== 0 && !(Array.isArray(x) && !x.length)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, clean(x)])) : v);
const snap = () => {
  const { hist, ledger, stores, invoices, artistPayouts, expenses, stockTransfers, stock, sold, revenue, authorStock } = plain(state());
  const { businessExpenses, recurring, trips, tripBudgets } = plain(tax());
  return clean({ hist, ledger, stores, invoices, artistPayouts, expenses, stockTransfers, stock, sold, revenue, authorStock, businessExpenses, recurring, trips, tripBudgets });
};
const prepare = (...changes) => entriesMod.prepareChanges({ changes }, rec.entriesContext());
const tried = new Set();
const run = async (...changes) => {
  for (const c of changes) tried.add(c.do);
  const out = prepare(...changes);
  expect(out.error || '').toBe('');
  expect(out.rejected).toEqual([]);
  const saved = await rec.saveEntries(out.batch.items);
  await app.settle();
  expect(saved.problem).toBe('');
  return { ...saved, batch: out.batch };
};
const undo = async (logged) => {
  const kept = plain(logged); // as it comes back from the journal
  const why = rec.whyNotBack(kept);
  if (why) return why;
  await rec.takeBackEntries(kept);
  await app.settle();
  return '';
};
/** Save, look, take back, and compare. */
const roundTrip = async (changes, look) => {
  const before = snap();
  const { logged, batch } = await run(...[].concat(changes));
  await look?.(batch);
  expect(snap()).not.toEqual(before);
  expect(await undo(logged)).toBe('');
  expect(snap()).toEqual(before);
};
const why = (change) => { const out = prepare(change); return out.error || out.rejected[0]?.reason || ''; };

const SALE = { num: 'S-1', sheetsId: 'S-1', date: '2026-06-02', chan: 'Direct', qty: 4, price: 45, voided: false, type: 'sale' };
const shipped = (over = {}) => ({ id: 11, type: 'Shipment', date: '2026-05-01', qty: 10, storeId: 7, storeName: 'Corner Books', status: 'shipped', ...over });
const shopSale = (over = {}) => ({ id: 12, type: 'Sale', date: '2026-06-03', qty: 3, rate: 40, amountDue: 81, sheetsId: 'C-1', status: 'pending', paid: 'pending', storeId: 7, storeName: 'Corner Books', ...over });
const corner = (over = {}) => ({ id: 7, name: 'Corner Books', rate: 40, sent: 10, sold: 3, returned: 0, outstanding: 7, amountOwed: 81, ...over });
const invoice = (over = {}) => ({ id: 'inv7', num: 'INV-7', storeId: 7, storeName: 'Corner Books', status: 'sent', date: '2026-04-30', dueDate: '2026-05-30', items: [{ description: 'Night Walks', qty: 2, unitPrice: 40, bookId: 'night' }], subtotal: 80, discountType: 'percent', discountRate: 0, discount: 0, taxRate: 0, taxAmount: 0, total: 80, currency: 'CA$', currencyCode: 'CAD', ...over });

// The made-up subscription was last charged in December 2026, so the day is fixed:
// in a later month its own charge would file itself in the middle of a change.
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T12:00:00') });
  app = await loadApp({ books: [makeBook({ id: 'night', title: 'Night Walks', author: 'Ada Quill', currency: 'CA$', listPrice: 45, maxPrint: 100, productionCost: 500, profitTiers: [{ label: 'All sales', artistPct: 50 }] })] });
  rec = await import('../src/agent/record-entries.js');
  entriesMod = await import('../src/agent/entries.js');
  rules = await import('../src/agent/change-rules.js');
  cloud.saveSettings = async () => true;
}, 30000);
beforeEach(async () => {
  await app.resetBook('night', { expenses: [{ id: 'e1', date: '2026-05-15', desc: 'Proofreading', cat: 'Other', amount: 300, currency: 'CAD' }], hist: [plain(SALE), { num: 'C-1', sheetsId: 'C-1', chan: 'Consignment', date: '2026-06-03', qty: 3, price: 27, notes: 'Corner Books', paidState: 'pending', consignmentLink: true, cur: 'CAD' }], ledger: [shipped(), shopSale()], stores: [corner()], invoices: [invoice()], artistPayouts: [], stockTransfers: [], authorStock: 0, stock: 86, sold: 7, revenue: 261 });
  Object.assign(tax(), {
    businessExpenses: [{ id: 'b1', date: '2026-06-05', desc: 'Train', cat: 'Travel', amount: 120, currency: 'CAD', trip: 'Pier Market' }],
    recurring: [{ id: 'r1', desc: 'Newsletter', cat: 'Software & Subscriptions', amount: 26, currency: 'CAD', frequency: 'monthly', startDate: '2026-12-01', endDate: '', lastInjected: '2026-12-01', paused: false, rateChanges: [] }],
    trips: [{ id: 't1', name: 'Pier Market', destination: 'Halifax', startDate: '2026-06-05', endDate: '2026-06-06' }], tripBudgets: { 'Pier Market': 200 },
  });
});

const saleId = 'sale:night:S-1';
const shopSaleId = 'shop_entry:night:12';

describe('each change, saved and taken back', () => {
  it('cancels a sale', () => roundTrip({ do: 'cancel', id: saleId }, () => {
    expect(state().hist[0].voided).toBe(true);
    expect(state().stock).toBe(90);
  }));
  it('brings a cancelled sale back', async () => {
    await run({ do: 'cancel', id: saleId });
    await roundTrip({ do: 'bring_back', id: saleId }, () => expect(state().stock).toBe(86));
  });
  it('cancels a shop sale', () => roundTrip({ do: 'cancel', id: shopSaleId }, () => {
    expect(state().stores[0]).toMatchObject({ outstanding: 10, sold: 0, amountOwed: 0 });
  }));
  it('corrects a sale: copies, price, day and channel', () => roundTrip({ do: 'correct', id: saleId, copies: 6, priceEach: 40, date: '2026-06-01', channel: 'Book Fair', notes: 'At the pier' }, () => {
    expect(state().hist[0]).toMatchObject({ qty: 6, price: 40, date: '2026-06-01', chan: 'Book Fair' });
    expect(state().stock).toBe(84);
  }));
  it('corrects a shop sale', () => roundTrip({ do: 'correct', id: shopSaleId, copies: 5, commission: 35 }, () => {
    expect(state().ledger[1]).toMatchObject({ qty: 5, rate: 35 });
    expect(state().stores[0].outstanding).toBe(5);
  }));
  it('corrects what was sent to a shop', () => roundTrip({ do: 'correct', id: 'shop_entry:night:11', copies: 12 }, () => expect(state().stock).toBe(84)));
  it('notes that a shop paid', () => roundTrip({ do: 'shop_paid', id: shopSaleId, date: '2026-06-10' }, () => {
    expect(state().ledger[1].status).toBe('paid');
    expect(state().stores[0].amountOwed).toBe(0);
  }));
  it('notes that a shop paid less', () => roundTrip({ do: 'shop_paid', id: shopSaleId, amount: 80 }));
  it('notes that an invoice was paid', () => roundTrip({ do: 'invoice_paid', id: 'invoice:night:inv7', method: 'e-Transfer' }, () => expect(state().invoices[0].status).toBe('paid')));
  it('bills a shop for what it sold', () => roundTrip({ do: 'bill_shop', bookId: 'night', shop: 'Corner Books' }, () => {
    expect(state().invoices).toHaveLength(2);
    expect(state().invoices.find((i) => i.id !== 'inv7').total).toBe(81);
  }));
  it('writes a new invoice for a person', () => roundTrip({ do: 'new_invoice', bookId: 'night', billTo: 'Rosa Diaz', lines: [{ what: 'A talk', copies: 1, priceEach: 200 }], taxPercent: 5 }, () => {
    expect(state().invoices.find((i) => i.id !== 'inv7')).toMatchObject({ total: 210, billTo: 'person', status: 'sent' });
  }));
  it('writes a new invoice for a shop', () => roundTrip({ do: 'new_invoice', bookId: 'night', shop: 'Corner Books', lines: [{ what: 'Posters', copies: 3, priceEach: 10 }], discountPercent: 10 }, () => {
    expect(state().invoices.find((i) => i.id !== 'inv7')).toMatchObject({ total: 27, storeId: 7 });
  }));
  it('changes an invoice', () => roundTrip({ do: 'change_invoice', id: 'invoice:night:inv7', dueDate: '2026-07-15', taxPercent: 5, notes: 'Thank you' }, () => {
    expect(state().invoices[0]).toMatchObject({ dueDate: '2026-07-15', total: 84, notes: 'Thank you' });
  }));
  it('names a bookshop’s website invoice, and says what the website still counts', () => {
    const web = (over) => { state().invoices = [invoice({ webOrderId: 'T1', storeId: null, billTo: 'person', storeName: 'Dockside Books', storeContact: 'Rowan', ...over })]; return rules.lookUpRecords({ kind: 'invoice' }, rec.entriesContext()).records[0]; };
    expect(web({ storeName: 'Rowan' }).for).toBe('a bookshop');
    expect(web({})).toMatchObject({ for: 'Dockside Books', orderedOnWebsite: true });
    const said = (change) => { const b = prepare({ id: 'invoice:night:inv7', ...change }).batch; return entriesHtml({ ...b, id: 'x', status: 'open' }, rec.readCard(b), escapeHtml); };
    expect(said({ do: 'invoice_paid' })).toContain('mark it paid there too');
    expect(said({ do: 'change_invoice', taxPercent: 5 })).toContain('agreed to');
  });
  it('changes the lines of an invoice', () => roundTrip({ do: 'change_invoice', id: 'invoice:night:inv7', lines: [{ what: 'Night Walks', copies: 3, priceEach: 40 }] }, () => expect(state().invoices[0].total).toBe(120)));
  it('writes copies off, with their cost', async () => {
    const before = tax().businessExpenses.length;
    const { logged } = await run({ do: 'write_off', bookId: 'night', copies: 3, reason: 'Damaged or defective inventory' });
    expect(state().stock).toBe(83);
    expect(tax().businessExpenses).toHaveLength(before + 1);
    expect(await undo(logged)).toBe('');
    expect(state().stock).toBe(86);
    expect(tax().businessExpenses).toHaveLength(before);
  });
  it('hands copies to the author', () => roundTrip({ do: 'to_author', bookId: 'night', copies: 5 }, () => expect(state().authorStock).toBe(5)));
  it('takes copies back from the author', async () => {
    await run({ do: 'to_author', bookId: 'night', copies: 5 });
    await roundTrip({ do: 'from_author', bookId: 'night', copies: 2 }, () => expect(state().authorStock).toBe(3));
  });
  it('records what an author was paid, and undoes one', async () => {
    await roundTrip({ do: 'author_paid', bookId: 'night', amount: 40, method: 'Cheque' }, () => expect(state().artistPayouts[0]).toMatchObject({ amount: 40, method: 'Cheque' }));
    await run({ do: 'author_paid', bookId: 'night', amount: 40 });
    await roundTrip({ do: 'undo_author_payment', id: `author_payment:night:${state().artistPayouts[0].id}` }, () => expect(state().artistPayouts).toEqual([]));
  });
  it('settles up with an author, and opens it all again', async () => {
    const owed = () => rules.lookUpRecords({ kind: 'author_balance' }, rec.entriesContext()).records[0];
    const before = owed();
    expect(before).toMatchObject({ royaltiesOwed: 130.5, costsToPayBack: 300 });
    const { logged } = await run({ do: 'settle_author', bookId: 'night' });
    expect(owed()).toMatchObject({ royaltiesOwed: 0, authorOwesYou: 0 });
    expect(await undo(logged)).toBe('');
    // The settlement stays on file, struck through, as it does when it is undone on the book's page.
    expect(state().artistPayouts).toMatchObject([{ voided: true }]);
    expect(owed()).toEqual(before);
  });
  it('takes a business cost out', () => roundTrip({ do: 'remove_cost', id: 'cost::b1' }, () => expect(tax().businessExpenses).toEqual([])));
  it("takes a book's cost out", () => roundTrip({ do: 'remove_cost', id: 'cost:night:e1' }, () => expect(state().expenses).toEqual([])));
  it('adds a subscription, with the charges since', () => roundTrip({ do: 'new_subscription', what: 'Web hosting', amount: 12, every: 'monthly', date: '2026-10-05' }, () => {
    expect(tax().recurring).toHaveLength(2);
    expect(tax().businessExpenses.filter((x) => x.desc.includes('Web hosting')).length).toBeGreaterThan(1);
  }));
  it('changes the price of a subscription from a day', () => roundTrip({ do: 'change_subscription', id: 'subscription::r1', amount: 30, date: '2027-02-01' }, () => expect(tax().recurring[0].rateChanges).toMatchObject([{ effectiveFrom: '2027-02-01', amount: 30 }])));
  it('pauses, resumes and stops a subscription', async () => {
    await roundTrip({ do: 'pause_subscription', id: 'subscription::r1' }, () => expect(tax().recurring[0].paused).toBe(true));
    await roundTrip({ do: 'stop_subscription', id: 'subscription::r1' }, () => expect(tax().recurring).toEqual([]));
    await run({ do: 'pause_subscription', id: 'subscription::r1' });
    await roundTrip({ do: 'resume_subscription', id: 'subscription::r1' }, () => expect(tax().recurring[0].paused).toBe(false));
  });
  it('renames a fair with its costs and budget', () => roundTrip({ do: 'change_fair', id: 'fair::t1', name: 'Halifax Pier Market', date: '2026-06-06', endDate: '2026-06-07' }, () => {
    expect(tax().businessExpenses[0].trip).toBe('Halifax Pier Market');
    expect(tax().tripBudgets).toEqual({ 'Halifax Pier Market': 200 });
  }));
  it('takes a fair off', () => roundTrip({ do: 'remove_fair', id: 'fair::t1' }, () => {
    expect(tax().trips).toEqual([]);
    expect(tax().businessExpenses[0].trip).toBeFalsy();
  }));
  it('takes a shop off a book', async () => {
    await app.resetBook('night', { ledger: [], stores: [corner({ sent: 0, sold: 0, outstanding: 0, amountOwed: 0 })], hist: [], invoices: [], stock: 100 });
    await roundTrip({ do: 'remove_shop', bookId: 'night', shop: 'corner books' }, () => expect(state().stores).toEqual([]));
  });
  it('does several at once, and takes all of them back', () => roundTrip([{ do: 'cancel', id: saleId }, { do: 'shop_paid', id: shopSaleId }, { do: 'remove_cost', id: 'cost::b1' }]));
  it('has tried every change on offer', () => expect(rules.CHANGES.filter((c) => !tried.has(c))).toEqual([]));
});

describe('what it will not do', () => {
  it('leaves a website sale to the website', async () => {
    state().hist[0].webOrderId = 'o1';
    expect(why({ do: 'cancel', id: saleId })).toMatch(/follows the website/);
    expect(why({ do: 'correct', id: saleId, copies: 2 })).toMatch(/follow the website/);
  });
  it('will not cancel a sale twice, or bring back one that counts', async () => {
    expect(why({ do: 'bring_back', id: saleId })).toMatch(/not cancelled/);
    await run({ do: 'cancel', id: saleId });
    expect(why({ do: 'cancel', id: saleId })).toMatch(/already/);
  });
  it('knows no record that is not there', () => {
    expect(why({ do: 'cancel', id: 'sale:night:nope' })).toMatch(/not found/);
    expect(why({ do: 'cancel', id: 'sale:__proto__:S-1' })).toMatch(/not found/);
    expect(why({ do: 'invoice_paid', id: saleId })).toMatch(/kind of record/);
  });
  it('has no refund, charge, email or delete', () => expect(rules.CHANGES.join(' ')).not.toMatch(/refund|charge|send|email|delete|publish/));
  it('refuses more copies than are here', () => {
    expect(why({ do: 'correct', id: saleId, copies: 200 })).toMatch(/Only 86 copies/);
    expect(why({ do: 'write_off', bookId: 'night', copies: 200, reason: 'Destroyed inventory' })).toMatch(/You hold/);
  });
  it('takes a shop off only once it is settled', () => expect(why({ do: 'remove_shop', bookId: 'night', shop: 'Corner Books' })).toMatch(/still has 7 copies/));
  it('will not mark an invoice paid twice', async () => {
    await run({ do: 'invoice_paid', id: 'invoice:night:inv7' });
    expect(why({ do: 'invoice_paid', id: 'invoice:night:inv7' })).toMatch(/already/);
  });
  it('changes one record once on a card', () => {
    const out = prepare({ do: 'correct', id: saleId, copies: 2 }, { do: 'cancel', id: saleId });
    expect(out.batch.items).toHaveLength(1);
    expect(out.rejected[0].reason).toMatch(/named twice/);
  });
  it('stops when the record moved on after the card was made', async () => {
    const out = prepare({ do: 'cancel', id: saleId });
    await run({ do: 'correct', id: saleId, copies: 2 });
    const saved = await rec.saveEntries(out.batch.items);
    expect(saved.logged).toHaveLength(0);
    expect(saved.problem).toMatch(/Changed since/);
    expect(state().hist[0].voided).toBeFalsy();
  });
  it('stops a bill whose sales changed after the card was made', async () => {
    const out = prepare({ do: 'bill_shop', bookId: 'night', shop: 'Corner Books' });
    await run({ do: 'correct', id: shopSaleId, copies: 5 });
    expect((await rec.saveEntries(out.batch.items)).problem).toMatch(/Changed since/);
    expect(state().invoices).toHaveLength(1);
  });
  it('will not take back over something done since', async () => {
    const { logged } = await run({ do: 'correct', id: saleId, copies: 6 });
    await run({ do: 'correct', id: saleId, copies: 3 });
    expect(await undo(logged)).toMatch(/changed since/);
    expect(state().hist[0].qty).toBe(3);
  });
});

describe('several on one card', () => {
  it('counts on from the change above', () => {
    const { batch } = prepare({ do: 'cancel', id: saleId }, { do: 'write_off', bookId: 'night', copies: 2, reason: 'Destroyed inventory' });
    expect(batch.items.map((i) => [i.line.was, i.line.now])).toEqual([[86, 90], [90, 88]]);
    expect(rec.readCard({ ...batch, skipped: [batch.items[0].ref] }).rows[1].line).toMatchObject({ was: 86, now: 84 });
  });
  it('stops where the two together take more than there is', () => {
    expect(prepare({ do: 'correct', id: saleId, copies: 60 }, { do: 'write_off', bookId: 'night', copies: 60, reason: 'Destroyed inventory' }).rejected[0].reason).toMatch(/more copies than are here/);
  });
  it('moves a fair and keeps it as long as it was', () => expect(rules.lookChange(prepare({ do: 'change_fair', id: 'fair::t1', date: '2026-07-10' }).batch.items[0].entry, rec.entriesContext()).dates).toEqual({ start: '2026-07-10', end: '2026-07-11' }));
});

describe('looking records up', () => {
  const look = (args) => rules.lookUpRecords(args, rec.entriesContext());
  it('gives the id a change needs', () => {
    expect(look({ kind: 'sale', find: 'S-1' }).records[0]).toMatchObject({ id: saleId, copies: 4, order: 'S-1' });
    expect(look({ kind: 'shop_entry', shop: 'corner' }).found).toBe(2);
    expect(look({ kind: 'cost', find: 'train' }).records[0].id).toBe('cost::b1');
    expect(look({ kind: 'subscription' }).records[0]).toMatchObject({ what: 'Newsletter', amountNow: 26 });
    expect(look({ kind: 'fair', from: '2026-06-01', to: '2026-06-30' }).found).toBe(1);
    expect(look({ kind: 'author_balance' }).records[0].author).toBe('Ada Quill');
    expect(look({ kind: 'sale' }).records[0].date).toMatch(TODAY_ISH);
  });
  it('offers the near ones when a word is off, and says where else a cost can be', () => {
    const near = look({ kind: 'cost', find: 'pier train charge' });
    expect(near).toMatchObject({ found: 0, records: [], close: [{ id: 'cost::b1' }] });
    expect(near.note).toContain('ask when it could be another');
    const none = look({ kind: 'cost', find: 'ottawa booth deposit' });
    expect(none).toMatchObject({ found: 0, records: [] });
    expect(none.note).toContain('waiting_cost');
    expect(look({ kind: 'sale', find: 'zzz' })).toEqual({ found: 0, records: [] });
  });
  it('never gives the AI the person on a bill', async () => {
    await run({ do: 'new_invoice', bookId: 'night', billTo: 'Rosa Diaz', lines: [{ what: 'A talk', copies: 1, priceEach: 200 }] });
    expect(JSON.stringify(look({ kind: 'invoice' }))).not.toContain('Rosa');
    expect(look({ kind: 'invoice', find: 'Rosa' }).found).toBe(0);
  });
});

describe('the card', () => {
  const card = (changes, over = {}) => {
    const { batch } = prepare(...changes);
    const b = { ...batch, id: 'b1', agentId: 'a1', status: 'open', skipped: [], ...over };
    document.body.insertAdjacentHTML('beforeend', `<div id="card">${entriesHtml(b, rec.readCard(b), escapeHtml)}</div>`);
    const el = document.getElementById('card');
    el.remove();
    return el;
  };
  it('speaks of a change, not of something to record', () => {
    const el = card([{ do: 'correct', id: saleId, copies: 6 }]);
    expect(el.textContent).toContain('One change');
    expect(el.textContent).toContain('Copies 4 to 6');
    expect(el.querySelector('[data-action="intel.apply"]').textContent).toBe('Yes, do it');
    expect(card([{ do: 'cancel', id: saleId }, { do: 'shop_paid', id: shopSaleId }]).querySelector('[data-action="intel.apply"]').textContent).toBe('Yes to all 2');
  });
});
