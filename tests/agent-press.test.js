// The named buttons: what a card says, that only the press it was drawn for does anything, and that it is done once.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';
import { cloud } from '../src/data/cloud.js';

let app; let intel; let rules; let rec; let customers; let sent; let answer; let claims; let results;
const M = () => app.main;
const state = () => M().states.night;
const invoice = (over = {}) => ({ id: 'inv7', num: 'INV-7', storeId: 7, storeName: 'Corner Books', storeEmail: 'orders@cornerbooks.example', status: 'sent', date: '2026-04-30', dueDate: '2026-05-30', items: [{ description: 'Night Walks', qty: 2, unitPrice: 40, bookId: 'night' }], subtotal: 80, discount: 0, taxRate: 0, taxAmount: 0, total: 80, currency: 'CA$', currencyCode: 'CAD', ...over });
const INV = 'invoice:night:inv7';
const LETTER = { do: 'send_newsletter', group: 'mailing_list', subject: 'Low Tide is out', words: 'Hello {{name}}, it is here.' };

const prepare = (args, more = {}) => rules.preparePress(args, { ...rec.entriesContext(), ...more });
const stage = async (args) => {
  const out = await prepare(args);
  expect(out.error || '').toBe('');
  intel.stageAgentBatch(out.batch, crypto.randomUUID());
  return [...intel.INTEL_PROPOSALS.values()].at(-1);
};
const drawn = (b) => { const d = document.createElement('div'); d.innerHTML = intel.intelBatchHtml(b); return d; };
const press = async (b, card = drawn(b)) => {
  const button = card.querySelector('[data-action="intel.apply"]');
  await intel.intelActions['intel.apply'](button);
  await app.settle();
  return drawn(b);
};
const refusal = async (args, more) => (await prepare(args, more)).error || '';

beforeAll(async () => {
  app = await loadApp({ books: [makeBook({ id: 'night', title: 'Night Walks', author: 'Ada Quill', currency: 'CA$' }), makeBook({ id: 'gone', title: 'Old Zine' })], overrides: { readBackendRoutes: async () => ({ mail: 'cloud' }) } });
  intel = await import('../src/features/intel.js');
  rules = await import('../src/agent/press-rules.js');
  rec = await import('../src/agent/record-entries.js');
  customers = await import('../src/features/customers.js');
  window.jspdf = { jsPDF: class {} };
  window.html2canvas = async () => { throw new Error('no canvas in tests'); };
  cloud.saveSettings = async () => true;
}, 30000);
beforeEach(async () => {
  await app.resetBook('night', { hist: [], ledger: [], stores: [{ id: 7, name: 'Corner Books', rate: 40 }], invoices: [invoice()], artistPayouts: [], expenses: [] });
  M().TAX_CENTER.businessExpenses = [];
  customers._setMailingList({ subs: { a: { email: 'ann@example.com', name: 'Ann', added: '2026-01-01' }, b: { email: 'bo@example.com', name: 'Bo', added: '2026-01-02' } }, autoAdd: false, removed: {} });
  intel.INTEL_PROPOSALS.clear();
  (await import('../src/lib/cloud-api.js')).setRoutesCacheForTest({ mail: 'cloud' });
  sent = []; claims = []; results = []; answer = async () => ({ success: true });
  window.fetch = async (_url, req) => { sent.push(JSON.parse(req.body)); const out = await answer(); return { ok: true, json: async () => out, text: async () => '' }; };
  window.shopAgent = {
    ready: () => true, changed: () => {},
    claim: async (b) => { claims.push(b.agentId); return true; },
    result: async (_b, status, items, more) => { results.push({ status, items: items.length, ...more }); },
  };
});
afterEach(() => { delete window.shopAgent; vi.restoreAllMocks(); });

describe('what a card says', () => {
  it('names the sum on the button and who gets it on the card', async () => {
    const card = drawn(await stage({ do: 'email_reminder', id: INV }));
    expect(card.querySelector('[data-action="intel.apply"]').textContent).toBe('Email the reminder for CA$80.00');
    expect(card.textContent).toContain('orders@cornerbooks.example');
    expect(card.textContent).toContain('no Undo');
  });
  it('never tells the AI a reader’s address', async () => {
    const out = await prepare({ do: 'email_reminder', id: INV });
    expect(JSON.stringify(out)).not.toContain('@');
    expect(out.button).toBe('Email the reminder for CA$80.00');
  });
  it('counts the people a newsletter reaches', async () => {
    expect((await prepare(LETTER)).button).toBe('Send to 2 people');
  });
  it('says why not', async () => {
    state().invoices[0].status = 'paid';
    expect(await refusal({ do: 'email_reminder', id: INV })).toBe('INV-7 is paid already.');
    expect(await refusal({ do: 'delete_book', bookId: 'nope' })).toBe('Which book is it?');
    expect(await refusal({ do: 'refund_everyone' })).toBe('There is no such job.');
    expect(await refusal({ do: 'send_newsletter', subject: 'x', words: 'y' })).toContain('Who does it go to');
  });
  it('is never prepared from what the owner was sent', async () => {
    expect(await refusal({ do: 'delete_book', bookId: 'night' }, { given: true })).toContain('own words');
  });
  it('buys the postage at the prices it was given', async () => {
    const facts = { toShip: [{ orderNumber: '2051', bookId: 'night' }], labelProblem: () => '', quoteLabels: async (o) => ({ test: false, held: [], ready: o.map((orderNumber) => ({ orderNumber, bookId: 'night', quotedAt: 1, rate: { object_id: 'r1', provider: 'Canada Post', servicelevel: { name: 'Expedited' }, amount: '12.40', currency: 'CAD' } })) }) };
    const out = await prepare({ do: 'buy_labels', orders: ['#2051'] }, { press: facts });
    expect(out.button).toMatch(/^Buy 1 label for .*12\.40/);
    expect(await refusal({ do: 'buy_labels', orders: ['9'] }, { press: facts })).toContain('not waiting for a label');
  });
});

describe('one press', () => {
  it('sends the owner’s own words once, and says it is done', async () => {
    const b = await stage({ do: 'email_reminder', id: INV });
    const card = drawn(b);
    const box = card.querySelector('textarea');
    box.value = 'Hope the shop is well.';
    intel.intelActions['intel.words'](box);
    const after = await press(b, card);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('orders@cornerbooks.example');
    expect(JSON.stringify(sent[0])).toContain('Hope the shop is well.');
    expect(after.querySelector('.ag-tag').textContent).toBe('Done');
    expect(after.querySelector('[data-action]')).toBeNull();
    expect(results).toEqual([{ status: 'Done', items: 1, of: 'press' }]);
    await press(b, card);
    expect(sent).toHaveLength(1);
  });
  it('does nothing when the card has changed since, and shows it again', async () => {
    const b = await stage({ do: 'email_reminder', id: INV });
    const card = drawn(b);
    state().invoices[0].total = 90;
    const after = await press(b, card);
    expect(sent).toEqual([]);
    expect(claims).toEqual([]);
    expect(after.textContent).toContain('has changed since');
    expect(after.querySelector('[data-action="intel.apply"]').textContent).toContain('90.00');
    await press(b, after);
    expect(sent).toHaveLength(1);
  });
  it('takes the button away when it can’t be done any more', async () => {
    const b = await stage({ do: 'email_reminder', id: INV });
    const card = drawn(b);
    state().invoices[0].status = 'paid';
    const after = await press(b, card);
    expect(sent).toEqual([]);
    expect(after.textContent).toContain('paid already');
    expect(after.querySelector('[data-action="intel.apply"]')).toBeNull();
  });
  it('waits for the parts in brackets', async () => {
    const b = await stage({ ...LETTER, words: 'See us on [date].' });
    const after = await press(b);
    expect(sent).toEqual([]);
    expect(after.textContent).toContain('[brackets]');
  });
  it('writes to everyone in the group once', async () => {
    const b = await stage(LETTER);
    await press(b);
    expect(sent.map((s) => s.to).sort()).toEqual(['ann@example.com', 'bo@example.com']);
    expect(sent.find((s) => s.to === 'ann@example.com').body).toContain('Ann');
  });
  it('sends a bookshop the invoice for its website order, by the shop’s name', async () => {
    state().invoices.push(invoice({ id: 'inv-web-T1', webOrderId: 'T1', num: 'INV-TRADE-2026-001', storeId: null, billTo: 'person', storeName: 'Dockside Books', storeContact: 'Rowan', storeEmail: 'orders@dockside.example', status: 'draft' }));
    const b = await stage({ do: 'email_invoice', id: 'invoice:night:inv-web-T1' });
    expect(drawn(b).textContent).toContain('Send INV-TRADE-2026-001 to Dockside Books');
    await press(b);
    expect(sent.map((s) => s.to)).toEqual(['orders@dockside.example']);
    expect(state().invoices.find((i) => i.id === 'inv-web-T1').status).toBe('sent');
    expect((await prepare({ do: 'email_reminder', id: 'invoice:night:inv-web-T1' })).summary || '').not.toContain('@');
  });
  it('can be pressed again after a sure no, as a new try', async () => {
    const b = await stage({ do: 'email_invoice', id: INV });
    const first = b.agentId;
    answer = async () => { throw new Error('The address was refused'); };
    const after = await press(b);
    expect(after.textContent).toContain('address was refused');
    expect(b.status).toBe('open');
    expect(b.agentId).not.toBe(first);
    answer = async () => ({ success: true });
    await press(b, after);
    expect(results.map((r) => r.status)).toEqual(['Not done', 'Done']);
  });
  it('is never offered again when nobody knows whether it went', async () => {
    const b = await stage({ do: 'email_reminder', id: INV });
    answer = async () => { throw new TypeError('Failed to fetch'); };
    const after = await press(b);
    expect(after.querySelector('.ag-tag').textContent).toBe('Check this one');
    expect(after.querySelector('[data-action="intel.apply"]')).toBeNull();
    expect(results[0]).toMatchObject({ status: 'Check this one', items: 0 });
  });
  it('needs a connection', async () => {
    const b = await stage({ do: 'delete_invoice', id: INV });
    app.setOnline(false);
    const after = await press(b);
    app.setOnline(true);
    expect(after.textContent).toContain('offline');
    expect(state().invoices).toHaveLength(1);
  });
  it('deletes an invoice and a book', async () => {
    await press(await stage({ do: 'delete_invoice', id: INV }));
    expect(state().invoices).toHaveLength(0);
    const b = await stage({ do: 'delete_book', bookId: 'gone' });
    const after = await press(b);
    expect(after.querySelector('.ag-tag').textContent).toBe('Done');
    expect(M().BOOKS.gone).toBeUndefined();
    expect(M().BOOKS.night).toBeDefined();
  });
  it('turns the reminders on', async () => {
    await press(await stage({ do: 'reminders_on' }));
    expect(await refusal({ do: 'reminders_on' })).toContain('already');
  });
});
