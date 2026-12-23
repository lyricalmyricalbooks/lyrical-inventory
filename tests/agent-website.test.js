import { describe, expect, it, vi } from 'vitest';
import { askWebsiteHelper, runWebsiteTool, websiteEdits, websiteLinkOn, websiteRows, websiteTools } from '../src/agent/website.js';
import { renderApprovalsView } from '../src/agent/views/approvals-view.js';
import { needsYou } from '../src/agent/views/home-view.js';
import { questionTools } from '../src/agent/toolset.js';
import { prepareWork } from '../src/agent/work.js';
import { runIntelTool } from '../src/lib/publisher-intel-tools.js';

const books = { one: { id: 'one', title: 'Harbour', currency: 'USD', listPrice: 24 } };
const card = (over = {}) => ({
  id: 'website-1', kind: 'work', from: 'website', name: 'From the website', status: 'open',
  step: { area: 'catalog', bookId: 'one', reason: 'Change the price of Harbour.', draft: '' },
  edits: [{ target: 'book', id: 'one', bookId: 'one', field: 'listPrice', value: '26', was: '24' }],
  ...over,
});

describe('asking the website', () => {
  it('sends only known requests, with the rest as input', async () => {
    const ask = vi.fn(async () => ({ answer: [] }));
    await runWebsiteTool('lookAtWebsite', { look: 'orders', from: '2026-12-01' }, ask);
    expect(ask).toHaveBeenLastCalledWith({ op: 'website', look: 'website_sales', input: { from: '2026-12-01' } });
    await runWebsiteTool('prepareWebsiteChange', { change: 'code', code: 'TEN', type: 'percentage', value: 10 }, ask);
    expect(ask).toHaveBeenLastCalledWith({ op: 'website', change: 'make_code', input: { code: 'TEN', type: 'percentage', value: 10 } });
    ask.mockClear();
    for (const change of ['refund', 'constructor', 'ask_inventory', undefined])
      expect(await runWebsiteTool('prepareWebsiteChange', { change }, ask)).toEqual({ error: 'The website cannot do that.' });
    expect(ask).not.toHaveBeenCalled();
  });

  it('says what the website said, never a raw error, and stays off when it cannot be reached', async () => {
    const refused = Object.assign(new Error('That code is in use'), { __alreadyFriendly: true });
    expect(await runWebsiteTool('prepareWebsiteChange', { change: 'code' }, async () => { throw refused; })).toEqual({ error: 'That code is in use' });
    expect((await runWebsiteTool('lookAtWebsite', { look: 'books' }, async () => { throw Error('ECONNRESET 10.0.0.1'); })).error).not.toMatch(/ECONN/);
    expect(await websiteLinkOn(async () => ({ on: true }))).toBe(true);
    expect(await websiteLinkOn(async () => ({ ok: true }))).toBe(false);
    expect(await websiteLinkOn(async () => { throw Error('offline'); })).toBe(false);
  });

  it('offers no way to set stock, refund, send or delete', () => {
    const names = JSON.stringify(websiteTools[1].parameters.properties.items.items.properties.set.properties);
    expect(names).not.toContain('stock');
    expect(websiteTools[1].parameters.properties.change.enum).toEqual(['books', 'startSale', 'endSale', 'code', 'draft', 'openJob', 'tickJob']);
  });

  it('asks the website for the sums both apps share, and for a job to keep open', async () => {
    const asked = [];
    const ask = async (p) => { asked.push(p); return {}; };
    await runWebsiteTool('lookAtWebsite', { look: 'reprint', inventoryId: 'b1', copies: 200 }, ask);
    await runWebsiteTool('prepareWebsiteChange', { change: 'openJob', title: 'Launch', steps: [{ what: 'Book the room' }] }, ask);
    expect(asked).toEqual([
      { op: 'website', look: 'reprint_sums', input: { inventoryId: 'b1', copies: 200 } },
      { op: 'website', change: 'keep_open', input: { title: 'Launch', steps: [{ what: 'Book the room' }] } },
    ]);
  });
});

describe("handing the website's part to its own assistant", () => {
  it('passes on the words, and says whether a change may be prepared', async () => {
    const ask = vi.fn(async () => ({ answer: { said: 'Two are on hold.' } }));
    expect(await askWebsiteHelper({ request: ' Which orders are on hold? ' }, false, ask)).toEqual({ answer: { said: 'Two are on hold.' } });
    expect(ask).toHaveBeenLastCalledWith({ op: 'website', ask: 'Which orders are on hold?', mayPrepare: false });
    await askWebsiteHelper({ request: 'Hold order 7' }, true, ask);
    expect(ask).toHaveBeenLastCalledWith({ op: 'website', ask: 'Hold order 7', mayPrepare: true });
    expect((await askWebsiteHelper({}, true, ask)).error).toBeTruthy();
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('counts as something prepared only when the website says a change is ready', async () => {
    const turn = (answer, mayPrepare = true) => questionTools({ tools: [], mayPrepare, website: true, askWebsite: async () => ({ answer }) });
    const look = turn({ said: 'None.' });
    await look.executeTool('askWebsiteHelper', { request: 'Any on hold?' }, {});
    expect(look.review('It is ready for your yes.')).toMatch(/Nothing has been prepared/);
    const change = turn({ said: 'Ready.', ready: [{ change: 'Hold order 7' }] });
    await change.executeTool('askWebsiteHelper', { request: 'Hold order 7' }, {});
    expect(change.review('It is ready for your yes.')).toBe('');
  });

  it("takes a sale's percent said the way a code's is", async () => {
    const ask = vi.fn(async () => ({}));
    await runWebsiteTool('prepareWebsiteChange', { change: 'startSale', productIds: ['w'], type: 'percentage', value: 20 }, ask);
    expect(ask).toHaveBeenLastCalledWith({ op: 'website', change: 'start_sale', input: { productIds: ['w'], percentOff: 20 } });
  });
});

describe('a request from the website', () => {
  it('only ever becomes a price, name or ISBN change to a book, checked by the app itself', () => {
    const edits = websiteEdits(card({ edits: [...card().edits, { target: 'bookExpense', id: 'e', field: 'amount', value: '1' }, { target: 'book', id: 'one', field: 'splits', value: '{}' }, null] }));
    expect(edits).toHaveLength(1);
    const out = runIntelTool('proposeEdits', { edits }, { books, states: {} });
    expect(out.batch.items[0]).toMatchObject({ before: 24, after: 26, record: 'Harbour' });
    expect(websiteEdits({ ...card(), from: 'elsewhere' })).toEqual([]);
  });

  it('shows the price as it is now, and says when it moved since', () => {
    expect(websiteRows(card(), books)).toEqual([{ label: 'Price', from: '24.00 USD', to: '26.00 USD', moved: false }]);
    const moved = { one: { ...books.one, listPrice: 25 } };
    const html = renderApprovalsView({ ready: true, books: moved, records: [card()] });
    expect(html).toContain('25.00 USD → 26.00 USD');
    expect(html).toContain('changed here since the website asked');
    expect(html).toContain('Check and approve');
  });

  it('escapes its words and gives a to-do its own buttons', () => {
    const todo = card({ edits: undefined, step: { area: 'other', bookId: '', reason: '<img src=x onerror=alert(1)>' } });
    const html = renderApprovalsView({ ready: true, books, records: [todo] });
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('Mark done');
    expect(html).not.toContain('data-agent="work"');
    expect(needsYou({ records: [todo] })[0]).toMatchObject({ title: 'From the website', key: 'approvals' });
  });
});

it('finds the book of an invoice a reminder names', () => {
  const ctx = { books: { one: {} }, states: { one: { invoices: [{ id: 'i7', num: 'INV-7', status: 'sent' }] } } };
  expect(prepareWork([{ area: 'reminder', invoiceId: 'i7', reason: 'Overdue', draft: 'Hello' }], ctx)[0]).toMatchObject({ bookId: 'one', number: 'INV-7' });
  expect(() => prepareWork([{ area: 'reminder', invoiceId: 'i8', reason: 'Overdue' }], ctx)).toThrow('Select a loaded title.');
});
