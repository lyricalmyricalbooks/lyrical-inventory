// Quick log's own reader: everyday sentences into entries, with no AI.
import { describe, it, expect } from 'vitest';
import {
  readQuickLog, readConfidently, readDate, readMoney, splitClauses, wordsToNumbers,
  checkQuickLogEntry, entriesFromAi, describeEntry, gratuityUsed, quickLogAiPrompt, findRefundableSale,
} from '../src/lib/quick-log.js';

const books = {
  hound: { id: 'hound', title: 'The Hound of Heaven', listPrice: 30, currency: 'CA$', pubGratuity: 10, authorGratuity: 5 },
  altrove: { id: 'altrove', title: 'Un Fantastico Altrove', listPrice: 25, currency: 'CA$', pubGratuity: 0 },
  sistema: { id: 'sistema', title: 'Sistema', listPrice: 20, currency: '€' },
};
const today = '2026-11-26'; // a Thursday
const categorize = d => (/postage|stamps/i.test(d) ? 'Shipping & Postage' : /lunch/i.test(d) ? 'Meals & Entertainment' : '');
const read = (text, extra = {}) => readQuickLog(text, { books, today, categorize, ...extra });

describe('reading a gratuity', () => {
  it('reads the example from the plan', () => {
    const { entries, unread } = read('log a gratuity for the hound');
    expect(unread).toEqual([]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ type: 'gratuity', bookId: 'hound', qty: 1, pile: 'publisher', date: today, expense: false, missing: [] });
  });

  it('reads counts said as words, the pile, the recipient and expensing', () => {
    const { entries } = read("gave two copies of the hound to Sarah at the Star from the author's pile and expense it");
    expect(entries[0]).toMatchObject({ type: 'gratuity', bookId: 'hound', qty: 2, pile: 'author', recipient: 'Sarah at the Star', expense: true });
  });

  it('reads sloppy titles the way the Stripe matcher does', () => {
    expect(read('comp a houn').entries[0].bookId).toBe('hound');
    expect(read('review copy of altrove yesterday').entries[0]).toMatchObject({ bookId: 'altrove', date: '2026-11-25' });
  });

  it('flags a gift that names no book, and uses the book on screen only as a flagged guess', () => {
    expect(read('log a gratuity').entries[0].missing).toEqual(['book']);
    const guessed = read('log a gratuity', { activeBookId: 'sistema' }).entries[0];
    expect(guessed).toMatchObject({ bookId: 'sistema', assumedBook: true });
    expect(readConfidently(read('log a gratuity', { activeBookId: 'sistema' }))).toBe(false);
  });
});

describe('reading a sale', () => {
  it('reads count, book, price each, channel and payment', () => {
    const e = read('sold two altrove at the fair for 22 each cash').entries[0];
    expect(e).toMatchObject({ type: 'sale', bookId: 'altrove', qty: 2, price: 22, channel: 'Book Fair', payment: 'Cash' });
  });

  it('reads a price said for several copies as the total', () => {
    expect(read('sold 2 hound for 50').entries[0]).toMatchObject({ qty: 2, price: 25 });
  });

  it('leaves the price empty (list price) when none is said, and reads card', () => {
    expect(read('sold a hound by card').entries[0]).toMatchObject({ qty: 1, price: null, payment: 'Card', channel: 'In Person' });
  });

  it('reads several books in one sale as one entry each', () => {
    const { entries } = read('sold two altrove and a hound');
    expect(entries.map(e => [e.bookId, e.qty])).toEqual([['altrove', 2], ['hound', 1]]);
  });
});

describe('reading an expense', () => {
  it('reads amount, description and category', () => {
    const e = read('spent 18 dollars on postage at canada post').entries[0];
    expect(e).toMatchObject({ type: 'expense', amount: 18, currency: 'CAD', category: 'Shipping & Postage' });
    expect(e.description).toBe('Postage at canada post');
  });

  it('reads dollars and cents, other currencies and unknown categories', () => {
    expect(read('paid $12.50 for lunch').entries[0]).toMatchObject({ amount: 12.5, category: 'Meals & Entertainment' });
    expect(read('spent twenty five euros on a frame').entries[0]).toMatchObject({ amount: 25, currency: 'EUR', category: 'Other' });
    expect(read('spent 18 dollars and 40 cents on stamps').entries[0].amount).toBe(18.4);
  });

  it('flags an expense with no amount', () => {
    expect(read('bought stamps').entries[0].missing).toContain('amount');
  });
});

describe('several things in one breath', () => {
  it('splits entries on "and" only when a new kind of entry starts', () => {
    expect(splitClauses('gratuity for the hound and sold two altrove')).toEqual(['gratuity for the hound', 'sold two altrove']);
    expect(splitClauses('sold two altrove and a hound')).toEqual(['sold two altrove and a hound']);
    const { entries } = read('gratuity for the hound, sold one sistema for 20, then spent 5 dollars on stamps');
    expect(entries.map(e => e.type)).toEqual(['gratuity', 'sale', 'expense']);
  });

  it('returns what it could not read, so the AI can be asked', () => {
    const r = read('the weather was nice');
    expect(r.entries).toEqual([]);
    expect(r.unread).toEqual(['the weather was nice']);
    expect(readConfidently(r)).toBe(false);
  });
});

describe('helpers', () => {
  it('turns spoken numbers into digits', () => {
    expect(wordsToNumbers('a couple of hound')).toBe('2 hound');
    expect(wordsToNumbers('twenty-five dollars')).toBe('25 dollars');
  });

  it('reads dates, never into the future', () => {
    expect(readDate('on saturday', today)).toBe('2026-11-21');
    expect(readDate('last thursday', today)).toBe('2026-11-19');
    expect(readDate('thursday', today)).toBe(today);
    expect(readDate('november 20', today)).toBe('2026-11-20');
    expect(readDate('december 3', today)).toBe('2025-12-03');
    expect(readDate('nothing', today)).toBe(today);
  });

  it('reads money and does not take a copy count for a price', () => {
    expect(readMoney('for 25 each')).toMatchObject({ amount: 25, each: true });
    expect(readMoney('$18')).toMatchObject({ amount: 18, each: false });
    expect(readMoney('2 copies of the hound')).toBeNull();
  });

  it('counts gift piles like the form does (voided gifts excluded)', () => {
    expect(gratuityUsed([
      { gratuity: true, gratSource: 'publisher', qty: 2 },
      { gratuity: true, gratSource: 'author', qty: 1 },
      { gratuity: true, gratSource: 'publisher', qty: 4, voided: true },
      { qty: 3 },
    ])).toEqual({ publisher: 2, author: 1 });
  });
});

describe('checking an entry before it is logged', () => {
  const states = {
    hound: { stock: 3, hist: [{ gratuity: true, gratSource: 'publisher', qty: 9 }] },
    altrove: { stock: 10, hist: [] },
  };
  const ctx = { books, states, today };

  it('blocks when there are not enough copies, counting rows above it on the card', () => {
    expect(checkQuickLogEntry({ type: 'sale', bookId: 'hound', qty: 4, price: 30 }, ctx).blocking[0]).toMatch(/Only 3 copies/);
    expect(checkQuickLogEntry({ type: 'sale', bookId: 'hound', qty: 2, price: 30 }, { ...ctx, pendingQty: { hound: 2 } }).blocking[0]).toMatch(/Only 1 copy/);
  });

  it('notes a gift pile going over and an odd price, without blocking', () => {
    const g = checkQuickLogEntry({ type: 'gratuity', bookId: 'hound', qty: 2, pile: 'publisher' }, ctx);
    expect(g.blocking).toEqual([]);
    expect(g.notes[0]).toMatch(/1 of 10 left/);
    const s = checkQuickLogEntry({ type: 'sale', bookId: 'altrove', qty: 1, price: 5 }, ctx);
    expect(s.notes[0]).toMatch(/far from the list price/);
  });

  it('blocks a missing book or amount, and notes a future date', () => {
    expect(checkQuickLogEntry({ type: 'gratuity', bookId: '', qty: 1 }, ctx).blocking).toEqual(['Pick the book.']);
    const e = checkQuickLogEntry({ type: 'expense', amount: null, description: 'x', date: '2026-12-01' }, ctx);
    expect(e.blocking[0]).toMatch(/how much/);
    expect(e.notes[0]).toMatch(/future/);
  });
});

describe('the AI reader', () => {
  it('keeps only what the app can use', () => {
    const out = entriesFromAi({ entries: [
      { type: 'gratuity', bookId: 'hound', qty: 2, pile: 'author', recipient: 'Ana' },
      { type: 'sale', bookId: 'not-a-book', qty: 1, price: 20, channel: 'Book Fair' },
      { type: 'raffle', bookId: 'hound' },
      { type: 'expense', amount: 9.999, description: 'Tape', category: 'Made up', date: '2030-01-01' },
    ] }, { books, today, categories: ['Office Supplies', 'Other'], categorize: () => 'Office Supplies' });
    expect(out).toHaveLength(3);
    expect(out[0]).toMatchObject({ type: 'gratuity', bookId: 'hound', qty: 2, pile: 'author', recipient: 'Ana', missing: [] });
    expect(out[1]).toMatchObject({ type: 'sale', bookId: '', missing: ['book'] });
    expect(out[2]).toMatchObject({ type: 'expense', amount: 10, category: 'Office Supplies', date: today });
  });

  it('never takes "__proto__" or another inherited name for a book', () => {
    const out = entriesFromAi({ entries: [{ type: 'gratuity', bookId: '__proto__' }, { type: 'sale', bookId: 'toString' }] }, { books, today });
    expect(out.map(e => e.bookId)).toEqual(['', '']);
    expect(checkQuickLogEntry({ type: 'gratuity', bookId: '__proto__', qty: 1 }, { books, states: {}, today }).blocking).toEqual(['Pick the book.']);
  });

  it('gives the AI the catalogue and today', () => {
    const p = quickLogAiPrompt('gift the hound', { books, today, categories: ['Other'] });
    expect(p).toContain('hound: The Hound of Heaven');
    expect(p).toContain(today);
  });
});

it('describes an entry in one readable line', () => {
  expect(describeEntry({ type: 'gratuity', bookId: 'hound', qty: 1, pile: 'publisher' }, books)).toBe("Gratuity · The Hound of Heaven · 1 copy · publisher's pile");
});

describe('round 2: sentences the first reader got wrong', () => {
  it('reads a bare number as an expense amount', () => {
    expect(read('spent 40 on a table fee at the fair').entries[0]).toMatchObject({ amount: 40, description: 'Table fee at the fair', missing: [] });
    expect(read('paid 12.99 for tape and bubble wrap at staples').entries[0]).toMatchObject({ amount: 12.99, description: 'Tape and bubble wrap at staples' });
  });

  it('shares one total across several books by list price', () => {
    const { entries } = read('sold three hound and two altrove for 100 total by e-transfer');
    expect(entries.map(e => [e.bookId, e.qty, e.price, e.payment])).toEqual([['hound', 3, 21.43, 'e-Transfer'], ['altrove', 2, 17.86, 'e-Transfer']]);
  });

  it('gives each book its own price, without counting a book twice', () => {
    expect(read('sold hound and altrove, hound for 30, altrove for 20').entries.map(e => [e.bookId, e.qty, e.price])).toEqual([['hound', 1, 30], ['altrove', 1, 20]]);
    expect(read('sold 2 hound for 30 each and an altrove for 20').entries.map(e => [e.bookId, e.qty, e.price])).toEqual([['hound', 2, 30], ['altrove', 1, 20]]);
    // A book given no price of its own stays at its list price.
    expect(read('sold 2 hound for 30 each and an altrove').entries.map(e => [e.bookId, e.price])).toEqual([['hound', 30], ['altrove', null]]);
  });

  it('reads more ways to pay', () => {
    expect(read('sold a hound by e-transfer').entries[0].payment).toBe('e-Transfer');
    expect(read('sold a hound, tap').entries[0].payment).toBe('Card');
    expect(read('sold a hound through paypal').entries[0].payment).toBe('PayPal');
  });

  it('reads a sentence with no verb', () => {
    expect(read('two hound to sarah').entries[0]).toMatchObject({ type: 'gratuity', bookId: 'hound', qty: 2, recipient: 'sarah' });
    expect(read('a hound, cash').entries[0]).toMatchObject({ type: 'sale', bookId: 'hound', payment: 'Cash' });
    expect(read('two hound').unread).toEqual(['two hound']);
  });
});

describe('round 2: shops, refunds and nicknames', () => {
  const shops = [{ id: 's1', name: 'Type Books', bookId: 'hound' }, { id: 's2', name: 'Type Books', bookId: 'altrove' }, { id: 's3', name: 'Paper Moon', bookId: 'hound' }];
  const withShops = text => read(text, { shops });

  it('reads a drop-off, by the shop\'s whole name or its short one', () => {
    expect(withShops('dropped off 5 hound at Type Books').entries[0]).toMatchObject({ type: 'dropoff', bookId: 'hound', qty: 5, shopName: 'Type Books', missing: [] });
    expect(withShops('left 3 altrove at type').entries[0]).toMatchObject({ type: 'dropoff', bookId: 'altrove', qty: 3, shopName: 'Type Books' });
    // "dropped off" needs no shop on the list to be a drop-off, but the card asks which.
    expect(withShops('dropped off 2 hound at the library').entries[0]).toMatchObject({ type: 'dropoff', shopName: 'library', missing: [] });
    expect(withShops('dropped off 2 hound').entries[0].missing).toEqual(['shop']);
  });

  it('reads a shop\'s sale and a shop\'s return, splitting damaged copies off', () => {
    expect(withShops('Type Books sold 3 hound').entries[0]).toMatchObject({ type: 'shopsale', bookId: 'hound', qty: 3, shopName: 'Type Books', paid: 'pending' });
    expect(withShops('sold a hound at type books').entries[0].type).toBe('shopsale');
    const back = withShops('type books returned 2 hound, one damaged').entries;
    expect(back.map(e => [e.type, e.qty, e.condition])).toEqual([['shopreturn', 1, 'Good — return to stock'], ['shopreturn', 1, 'Damaged — write off']]);
    expect(withShops('got back 4 hound from Paper Moon').entries[0]).toMatchObject({ type: 'shopreturn', qty: 4, shopName: 'Paper Moon' });
  });

  it('splits two shops in one breath', () => {
    const { entries } = withShops('dropped off 5 hound at Type Books and Paper Moon sold 2 hound');
    expect(entries.map(e => [e.type, e.shopName, e.qty])).toEqual([['dropoff', 'Type Books', 5], ['shopsale', 'Paper Moon', 2]]);
  });

  it('reads a refund and the day of the sale', () => {
    expect(read('refund a hound').entries[0]).toMatchObject({ type: 'refund', bookId: 'hound', qtySaid: false, saleDate: '', date: today });
    expect(read('refund the hound I sold yesterday').entries[0]).toMatchObject({ type: 'refund', saleDate: '2026-11-25' });
    expect(read('a customer returned 2 hound').entries[0]).toMatchObject({ type: 'refund', qty: 2, qtySaid: true });
  });

  it('reads a nickname the publisher taught it, and offers what it could not read as one', () => {
    const nicknames = [{ words: 'hofh', bookId: 'hound' }];
    expect(read('sold two hofh', { nicknames }).entries[0]).toMatchObject({ bookId: 'hound', qty: 2 });
    expect(read('sold two hofh').entries[0]).toMatchObject({ bookId: '', bookWords: 'hofh', missing: ['book'] });
    // A nickname for a book that is not in the catalogue is ignored.
    expect(read('sold two hofh', { nicknames: [{ words: 'hofh', bookId: '__proto__' }] }).entries[0].bookId).toBe('');
  });

  it('checks a shop entry against that book\'s shelf', () => {
    const states = {
      hound: { stock: 4, hist: [], stores: [{ id: 's1', name: 'Type Books', outstanding: 2, rate: 40 }] },
      altrove: { stock: 4, hist: [], stores: [] },
    };
    const ctx = { books, states, today };
    expect(checkQuickLogEntry({ type: 'dropoff', bookId: 'hound', qty: 5, shopName: 'Type Books' }, ctx).blocking[0]).toMatch(/Only 4 copies on hand/);
    expect(checkQuickLogEntry({ type: 'shopsale', bookId: 'hound', qty: 3, shopName: 'type books' }, ctx).blocking[0]).toMatch(/Type Books only has 2 copies/);
    expect(checkQuickLogEntry({ type: 'shopreturn', bookId: 'hound', qty: 1, shopName: 'Type Books' }, { ...ctx, pendingQty: { 'shop:hound:s1': 2 } }).blocking[0]).toMatch(/only has 0 copies/);
    expect(checkQuickLogEntry({ type: 'dropoff', bookId: 'altrove', qty: 1, shopName: 'Type Books' }, ctx).blocking[0]).toMatch(/isn't in Un Fantastico Altrove's consignment list/);
    expect(checkQuickLogEntry({ type: 'dropoff', bookId: 'hound', qty: 1, shopName: '' }, ctx).blocking).toEqual(['Pick the shop.']);
    expect(checkQuickLogEntry({ type: 'dropoff', bookId: 'hound', qty: 1, shopName: 'Type Books' }, ctx)).toMatchObject({ blocking: [], store: { id: 's1' } });
  });

  it('finds the sale a refund takes back, and never a gift, shop sale or website order', () => {
    const hist = [
      { num: 'G1', chan: 'Gratuity', gratuity: true, qty: 1, price: 0, date: '2026-11-26' },
      { num: 'C1', chan: 'Consignment', consignmentLink: true, qty: 1, price: 20, date: '2026-11-26' },
      { num: 'W1', chan: 'Website', webOrderId: 'w', qty: 1, price: 30, date: '2026-11-26' },
      { num: 'S3', chan: 'In Person', qty: 2, price: 30, date: '2026-11-25' },
      { num: 'S2', chan: 'In Person', qty: 1, price: 30, date: '2026-11-24' },
      { num: 'S1', chan: 'In Person', qty: 1, price: 30, date: '2026-11-20', voided: true },
    ];
    expect(findRefundableSale(hist).num).toBe('S3');
    expect(findRefundableSale(hist, { qty: 1, qtySaid: true }).num).toBe('S2');
    expect(findRefundableSale(hist, { saleDate: '2026-11-24' }).num).toBe('S2');
    expect(findRefundableSale(hist, { saleDate: '2026-11-20' })).toBeNull();
    expect(findRefundableSale(hist, { skip: ['S3'] }).num).toBe('S2');
    const states = { hound: { stock: 4, hist, stores: [] } };
    const r = checkQuickLogEntry({ type: 'refund', bookId: 'hound', qty: 1, qtySaid: true, saleDate: '2026-11-25' }, { books, states, today });
    expect(r.blocking[0]).toMatch(/The sale found was for 2 copies/);
    expect(checkQuickLogEntry({ type: 'refund', bookId: 'hound', qty: 1, saleDate: '2026-11-25' }, { books, states, today })).toMatchObject({ blocking: [], sale: { num: 'S3' } });
  });

  it('keeps only shops on the list from the AI, and describes the new entries', () => {
    const out = entriesFromAi({ entries: [
      { type: 'dropoff', bookId: 'hound', qty: 3, shopName: 'Type Books' },
      { type: 'shopsale', bookId: 'hound', qty: 1, shopName: 'Made Up Shop', paid: 'paid' },
      { type: 'shopreturn', bookId: 'hound', qty: 1, shopName: 'Paper Moon', damaged: true },
      { type: 'refund', bookId: 'hound', date: '2026-11-25' },
    ] }, { books, today, shops });
    expect(out.map(e => [e.type, e.shopName ?? '', e.missing])).toEqual([['dropoff', 'Type Books', []], ['shopsale', '', ['shop']], ['shopreturn', 'Paper Moon', []], ['refund', '', []]]);
    expect(out[1].paid).toBe('paid');
    expect(out[2].condition).toBe('Damaged — write off');
    expect(out[3]).toMatchObject({ saleDate: '2026-11-25', date: today });
    expect(describeEntry(out[0], books)).toBe('Drop-off · The Hound of Heaven · 3 copies · at Type Books');
    expect(describeEntry({ type: 'refund', bookId: 'hound', qty: 1, saleDate: '2026-11-25' }, books)).toBe('Refund · The Hound of Heaven · sale on 2026-11-25');
    expect(quickLogAiPrompt('x', { books, today, shops })).toContain('Shops (use the name exactly as written, or leave shopName empty): Type Books; Paper Moon.');
  });
});
