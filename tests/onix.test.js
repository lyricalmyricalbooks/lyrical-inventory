// The BookNet file's rules (src/lib/onix.js), checked against the file the
// command-line tool in onix/ writes from the same starting details.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  availability, buildOnix, changesSince, checkTitle, isbn13Valid, linkRecords, newRecord, onixDate, onixFileName,
  personFromName, readTitles, resolveTitle, showIsbn, startRecords,
} from '../src/lib/onix.js';
import { csvToObjects } from '../src/lib/csv.js';
import publisher from '../onix/publisher.json';

const file = (p) => fs.readFileSync(path.resolve(__dirname, '../onix', p), 'utf8');
const rows = csvToObjects(file('catalog.csv'));
const book = (id, title, extra = {}) => ({ id, title, author: '', isbn: '—', listPrice: 40, currency: 'CA$', maxPrint: 100, ...extra });
const books = [
  book('altrove', 'Un Fantastico Altrove', { listPrice: 64 }), book('hound', 'The Hound', { isbn: '978-1-0691011-5-0', listPrice: 70 }),
  book('archaeology', 'Archaeology of Presence', { currency: '€' }), book('sistema', 'Sistema_non_autorizzato', { listPrice: 50 }),
  book('collective', 'Collective Photobook', { listPrice: 65 }),
];
const readAll = (records, list = books, count = 12) => readTitles({ records, books: list, countFor: () => count, publisherName: publisher.publisher_name });
const build = (entries, number = 3) => buildOnix({ titles: entries.filter((e) => e.included), publisher, number, sentAt: new Date('2026-12-22T23:26:48Z') });

describe('the file', () => {
  it('is the same, line for line, as the one onix_tool.py writes from the same details', () => {
    const entries = readAll(startRecords(rows, books));
    const tool = file('out/lyricalmyrical_onix_3.0.xml').replace(/\r/g, '');
    const number = Number(/<MessageNumber>(\d+)</.exec(tool)[1]);
    const sent = (x) => x.replace(/<SentDateTime>[^<]*</, '<SentDateTime><').trim();
    expect(sent(build(entries, number).xml)).toBe(sent(tool));
  });

  it('follows the app: a new price, no copies left, and a book out of print by choice', () => {
    const records = startRecords(rows, books);
    const cheaper = books.map((b) => (b.id === 'hound' ? { ...b, listPrice: 75 } : b));
    const xml = build(readAll(records, cheaper, 0)).xml;
    const product = (isbn) => xml.split('<Product>').find((p) => p.includes(isbn));
    expect(product('9781069101150')).toContain('<PriceAmount>75.00</PriceAmount>');
    expect(product('9781069101150')).toContain('<ProductAvailability>31</ProductAvailability>');
    expect(product('9781069101105')).toContain('<PublishingStatus>07</PublishingStatus>');
    expect(product('9781069101105')).toContain('<ProductAvailability>51</ProductAvailability>');
  });

  it('escapes what XML can’t hold, so one odd character can’t spoil the whole file', () => {
    const records = startRecords(rows, books).map((r) => (r.id === 'the-hound' ? { ...r, short_description: 'Dogs & <b>wolves</b>\u0001' } : r));
    expect(build(readAll(records)).xml).toContain('<Text>Dogs &amp; &lt;b&gt;wolves&lt;/b&gt;</Text>');
  });

  it('gives every download its own name, in Toronto time', () => {
    const at = new Date('2026-12-22T23:26:48Z');
    expect(onixFileName(at)).toBe('lyricalmyricalbooks_delta_20261222_182648.xml');
    expect(onixFileName(at, onixFileName(at))).toBe('lyricalmyricalbooks_delta_20261222_182649.xml');
  });

  it('knows what changed since the last one', () => {
    const records = startRecords(rows, books);
    const before = build(readAll(records)).prints;
    const after = build(readAll(records, books.map((b) => (b.id === 'hound' ? { ...b, listPrice: 80 } : b)))).prints;
    expect(changesSince(null, after)).toBeNull();
    expect(changesSince(before, before)).toEqual({ added: [], changed: [], gone: [] });
    expect(changesSince(before, after).changed).toHaveLength(1);
  });
});

describe('the starting details', () => {
  it('finds each app book, whatever its title in the app, and never uses one twice', () => {
    const links = linkRecords(startRecords(rows, books), books);
    expect(links.get('lyricalmyrical-collections-1-collective-photobook')).toBe('collective');
    expect(links.get('un-fantastico-altrove')).toBe('altrove');
    expect(new Set(links.values()).size).toBe(links.size);
  });

  it('leaves to the app what it agrees with and keeps BookNet’s value where it doesn’t', () => {
    const wrong = books.map((b) => (b.id === 'sistema' ? { ...b, listPrice: 55 } : b));
    const records = startRecords(rows, wrong);
    const hound = records.find((r) => r.bookId === 'hound');
    const sistema = records.find((r) => r.bookId === 'sistema');
    expect([hound.title, hound.isbn13, hound.price_cad]).toEqual(['', '', '']);
    expect(sistema.price_cad).toBe('50.00');
    const entry = readAll(records, wrong).find((e) => e.book?.id === 'sistema');
    expect(entry.title.price_cad).toBe('50.00');
    expect(entry.diffs.map((d) => [d.field, d.booknet, d.app])).toContainEqual(['price_cad', '50.00', '55.00']);
  });

  it('keeps the zine out until it has an ISBN, then lets it in', () => {
    const records = startRecords(rows, books);
    const zine = (list) => readAll(records, list).find((e) => /injured/i.test(e.title.title));
    expect(zine(books).included).toBe(false);
    expect(zine(books).blocks[0].text).toMatch(/no ISBN yet/);
    const withIsbn = [...books, book('injured', 'INJURED? Zine', { isbn: '978-1-0691011-8-1', listPrice: 20 })];
    expect(zine(withIsbn).included).toBe(true);
  });

  it('asks about copies on hand of a book marked out of print, until told to leave it', () => {
    const list = [...books, book('cream', 'Cream Show', { isbn: '978-1-0691011-1-2', listPrice: 30 })];
    const records = startRecords(rows, list);
    const diff = readAll(records, list, 3).find((e) => e.book?.id === 'cream').diffs.find((d) => d.field === 'status');
    expect(diff.kept).toBe(false);
    const kept = records.map((r) => (r.bookId === 'cream' ? { ...r, kept: { status: diff.sig } } : r));
    expect(readAll(kept, list, 3).find((e) => e.book?.id === 'cream').diffs.find((d) => d.field === 'status').kept).toBe(true);
    expect(readAll(kept, list, 4).find((e) => e.book?.id === 'cream').diffs.find((d) => d.field === 'status').kept).toBe(false);
  });
});

describe('a book BookNet hasn’t heard of', () => {
  const fresh = book('tidal', 'The Tidal Almanac', { author: 'Maria Luna De Rossi', isbn: '978-1-0691011-9-8' });

  it('appears by itself, says what it needs, and goes in once it has it', () => {
    const entry = readAll([], [fresh])[0];
    expect(entry).toMatchObject({ isNew: true, included: false });
    expect(entry.blocks.map((b) => b.field)).toEqual(['product_form', 'publication_date']);
    const record = { ...newRecord(fresh), product_form: 'BC', publication_date: '202701' };
    expect(readAll([record], [fresh])[0].included).toBe(true);
  });

  it('splits a two-word last name and the title’s article', () => {
    expect(personFromName('Ilaria De Benedetto')).toMatchObject({ first: 'Ilaria', last: 'De Benedetto' });
    expect(newRecord(fresh).title_prefix).toBe('The');
  });
});

describe('small checks', () => {
  it('reads ISBNs and dates strictly', () => {
    expect(isbn13Valid('978-1-0691011-5-0')).toBe(true);
    expect(isbn13Valid('978-1-0691011-5-1')).toBe(false);
    expect(showIsbn('9781069101150')).toBe('978-1-0691011-5-0');
    expect([onixDate('2026-05'), onixDate('2026-13'), onixDate('May 2026')]).toEqual(['202605', null, null]);
  });

  it('maps stock to what BookNet is told', () => {
    expect([availability('stock', 4), availability('stock', 0), availability('stock', null)].map((a) => a.code)).toEqual(['21', '31', '20']);
    expect(availability('out-of-print', 9)).toMatchObject({ publishing: '07', code: '51' });
  });

  it('never lets two books share an ISBN', () => {
    const twin = resolveTitle({ ...startRecords(rows, books).find((r) => r.id === 'the-hound') }, books[1], 1);
    expect(checkTitle(twin, { usedIsbns: new Map([['9781069101150', 'Another Book']]) }).blocks[0].text).toMatch(/already used by Another Book/);
  });
});
