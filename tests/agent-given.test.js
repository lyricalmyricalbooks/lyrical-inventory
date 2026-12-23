// @vitest-environment jsdom
// What the owner hands the assistant to read. reading.js keeps the website's own rules, so these are its tests too.
import { deflateRawSync } from 'node:zlib';
import { DecompressionStream } from 'node:stream/web';
import { describe, expect, it, vi } from 'vitest';
import { givenLine, isLongPaste, partOf, readMessage, readSheet, splitCsv, withoutPrivate } from '../src/agent/reading.js';
import { readGivenFile } from '../src/agent/given-file.js';
import { createGiven, givenBlock, shortGiven } from '../src/agent/given.js';
import { prepareEntries, cardOf } from '../src/agent/entries.js';
import { escapeHtml } from '../src/lib/html.js';

describe("people's details never go on", () => {
  it('takes contact details out, and leaves dates, ISBNs, prices and counts', () => {
    const { text, gone } = withoutPrivate('Mail ada@example.com or call (416) 555-0199, 12 Birch Street, M5V 2T6. On 2026-12-03 we sold 14 at 1,250.00, ISBN 978-0-306-40615-7, order 1042.');
    expect(text).toBe('Mail [email] or call [number], [address], [postcode]. On 2026-12-03 we sold 14 at 1,250.00, ISBN 978-0-306-40615-7, order 1042.');
    expect(gone).toBe(4);
  });
  it('takes names out of a message and whole columns out of a sheet', () => {
    expect(readMessage('From: Ada Quill <ada@example.com>\nHi Rosa,\n\nWe sold 3 Harbour Light.\n\nThanks,\nAda Quill\nPier Shop').lines.join('\n')).toBe('Hi [name],\n\nWe sold 3 Harbour Light.\n\nThanks,\n[name]\nPier Shop');
    const g = readSheet([['Order #', 'Name', 'Email', 'Book name', 'Qty'], ['1', 'Ada', 'ada@example.com', 'Fog Zine', '2']]);
    expect([g.head, g.lines[0], g.left]).toEqual(['Order #\tBook name\tQty', '1\tFog Zine\t2', ['Name', 'Email']]);
    expect(givenLine(g, partOf(g))).toBe('1 row. Left out: Name, Email.');
  });
  it('reads quotes, semicolons and long pastes', () => {
    expect(splitCsv('Livre;Prix\n"Fog; Zine";17,50')).toEqual([['Livre', 'Prix'], ['Fog; Zine', '17,50']]);
    expect([isLongPaste('Fog\t2\nNight\t3'), isLongPaste('Which books are low?')]).toEqual([true, false]);
  });
});

function zip(files) {
  const bodies = [], list = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text), data = deflateRawSync(raw), head = Buffer.alloc(30), entry = Buffer.alloc(46);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(8, 8); head.writeUInt16LE(name.length, 26);
    entry.writeUInt16LE(8, 10); entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(raw.length, 24); entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(at, 42);
    bodies.push(head, Buffer.from(name), data); list.push(entry, Buffer.from(name));
    at += 30 + name.length + data.length;
  }
  const end = Buffer.alloc(22), index = Buffer.concat(list);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(list.length / 2, 10); end.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...bodies, index, end]));
}
const file = (name, data) => Object.assign(new File([data], name), { arrayBuffer: async () => (typeof data === 'string' ? new TextEncoder().encode(data) : data).slice().buffer });

// Every browser has it; the pretend one these tests run in doesn't.
vi.stubGlobal('DecompressionStream', DecompressionStream);

describe('a file', () => {
  it('opens an Excel sheet without any library, dates included', async () => {
    const g = await readGivenFile(file('Sales.xlsx', zip({
      'xl/workbook.xml': '<workbook xmlns="m" xmlns:r="rel"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': '<Relationships xmlns="p"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
      'xl/sharedStrings.xml': '<sst xmlns="m"><si><t>Book</t></si><si><t>Date</t></si><si><t>Fog Zine</t></si></sst>',
      'xl/styles.xml': '<styleSheet xmlns="m"><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>',
      'xl/worksheets/sheet1.xml': '<worksheet xmlns="m"><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row><c r="A2" t="s"><v>2</v></c><c r="B2" s="1"><v>46391</v></c></row></sheetData></worksheet>',
    })));
    expect(g).toMatchObject({ head: 'Book\tDate', lines: ['Fog Zine\t2027-01-04'] });
  });
  it('says in plain words what it cannot open', async () => {
    await expect(readGivenFile(file('a.pdf', 'x'))).rejects.toThrow('paste them here');
    await expect(readGivenFile(file('a.xlsx', 'just words, not a spreadsheet'))).rejects.toThrow("couldn't be opened");
  });
});

describe('standing above the box', () => {
  const held = (read) => { const node = document.createElement('div'); return { node, given: createGiven({ node, esc: escapeHtml, changed: () => {}, read }) }; };
  it('goes fifty rows at a time, and comes back when nothing was sent', () => {
    const { node, given } = held();
    given.paste(['Book\tQty', ...Array.from({ length: 70 }, (_, i) => `Book ${i + 1}\t1`)].join('\n'));
    expect(node.textContent).toContain('Rows 1 to 50 of 70.');
    const back = given.sent();
    expect(node.textContent).toContain('Rows 51 to 70 of 70.');
    back();
    expect(given.part().from).toBe(1);
    given.sent(); given.sent();
    expect([given.part(), node.hidden]).toEqual([null, true]);
  });
  it('shows what the file says as words, never as page code, and says what went wrong', async () => {
    const { node, given } = held(async () => { throw Object.assign(new Error('Too big.'), { name: 'UnreadableFile' }); });
    given.paste('Book\tNote\n<img src=x>\thi');
    given.see();
    expect(node.querySelector('img')).toBeNull();
    expect(node.querySelectorAll('td')).toHaveLength(4);
    await given.file(new File(['x'], 'a.csv'));
    expect(node.querySelector('[role="alert"]').textContent).toContain('Too big.');
  });
  it('is only told in short to later questions', () => {
    const history = [{ role: 'user', parts: [{ text: `Record these\n\n${givenBlock({ name: 'a.csv', text: 'x'.repeat(9000) })}` }] }, { role: 'model', parts: [{ text: 'Done.' }] }];
    const text = shortGiven(history)[0].parts[0].text;
    expect(text.length).toBeLessThan(2600);
    expect(text).toMatch(/^Record these[\s\S]*<\/given>$/);
  });
});

describe('what a list says that is already recorded', () => {
  const ctx = (over) => ({
    books: { fog: { id: 'fog', title: 'Fog Zine', currency: 'CA$', listPrice: 15, maxPrint: 100 } },
    states: { fog: { stock: 6, hist: [{ date: '2026-06-13', chan: 'Fair', qty: 5, price: 15 }], ledger: [], stores: [] } },
    taxCenter: { businessExpenses: [{ date: '2026-06-13', amount: 30 }] }, today: '2026-06-16', baseCurrency: 'CAD', categories: ['Other'], ...over,
  });
  const entries = [{ type: 'sale', bookId: 'fog', copies: 5, date: '2026-06-13' }, { type: 'sale', bookId: 'fog', copies: 5, date: '2026-06-13' }, { type: 'cost', what: 'Table', amount: 30, date: '2026-06-13' }];
  it('starts unticked, once for each record, and takes no copies', () => {
    const out = prepareEntries({ entries }, ctx({ given: true }));
    expect(out.batch.skipped).toEqual(['r1', 'r3']);
    expect(out.ready).toHaveLength(1);
    expect(out.alreadyRecorded).toHaveLength(2);
    const card = cardOf(out.batch, ctx());
    expect(card.rows.map((r) => r.off)).toEqual([true, false, true]);
    expect(card.rows[1].line).toMatchObject({ was: 6, now: 1 });
    expect(card.rows[0].notes[0]).toMatch(/already recorded/);
  });
  it('is only pointed out when the owner said it themselves', () => {
    const out = prepareEntries({ entries: entries.slice(0, 1) }, ctx());
    expect(out.batch.skipped).toBeUndefined();
    expect(cardOf(out.batch, ctx()).rows[0].notes[0]).toMatch(/Leave this out/);
  });
});
