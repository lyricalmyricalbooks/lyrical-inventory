// Quick log end to end in the real app: say it, check the card, log it, undo.
// Nothing reaches the ledger before Log it, and what it saves is the same row
// the regular form saves.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';

const HOUND = 'hound';
let app;
let ql;
const state = () => app.main.states[HOUND];
let start = 0; // copies on hand at the start of each test (the print run decides it)
const $ = id => document.getElementById(id);

beforeAll(async () => {
  app = await loadApp({ books: [makeBook({ id: HOUND, title: 'The Hound of Heaven', currency: 'CA$', listPrice: 30, maxPrint: 100, productionCost: 500, pubGratuity: 10 })] });
  ql = await import('../src/features/quick-log.js');
}, 30000);

beforeEach(async () => {
  await app.resetBook(HOUND, { expenses: [], hist: [], stock: 20 });
  app.main.TAX_CENTER.businessExpenses = [];
  ql.closeQuickLog();
  ql.openQuickLog({ listen: false });
  start = state().stock;
});

async function say(text) {
  $('ql-text').value = text;
  await ql.readSentence(text);
  await app.settle();
}

const logButton = () => [...$('ql-foot').querySelectorAll('button')].find(b => b.dataset.action === 'ql.log');

describe('a spoken gratuity', () => {
  it('shows a card first and saves nothing until Log it', async () => {
    await say('log a gratuity for the hound');
    expect($('ql-body').textContent).toContain('Gratuity · The Hound of Heaven · 1 copy');
    expect(state().hist).toHaveLength(0);
    expect(state().stock).toBe(start);
    expect(logButton().disabled).toBe(false);
  });

  it('logs the same row the Log Gratuity form makes, then undoes it', async () => {
    await say("gave two copies of the hound to Sarah from the publisher's pile and expense it");
    await ql.logAll();
    await app.settle();
    const row = state().hist[0];
    expect(row).toMatchObject({ chan: 'Gratuity', qty: 2, price: 0, gratuity: true, gratSource: 'publisher' });
    expect(row.notes).toContain('Sarah');
    expect(state().stock).toBe(start - 2);
    expect(state().revenue).toBe(0);
    expect(state().expenses[0]).toMatchObject({ gratuity: true, ref: row.num, amount: 10, cat: 'Marketing & Advertising' });
    expect(app.cloud.lastSave(HOUND).state.hist[0].num).toBe(row.num);
    expect($('ql-body').textContent).toContain('Logged 1 entry');

    await ql.undoAll();
    await app.settle();
    expect(state().hist[0].voided).toBe(true);
    expect(state().stock).toBe(start);
    expect(state().expenses).toHaveLength(0);
    // Back on the card, ready to fix and log again.
    expect(logButton()).toBeTruthy();
  });

  it('blocks a gift larger than the stock on hand', async () => {
    await say(`gratuity of ${start + 1} hound`);
    expect($('ql-body').textContent).toContain(`Only ${start} copies on hand`);
    expect(logButton().disabled).toBe(true);
    await ql.logAll();
    expect(state().hist).toHaveLength(0);
  });
});

describe('a spoken sale and expense together', () => {
  it('logs both from one sentence through the normal save paths', async () => {
    await say('sold two hound at the fair for 25 each cash, then spent 12 dollars on stamps');
    expect($('ql-body').querySelectorAll('.ql-entry')).toHaveLength(2);
    expect(logButton().textContent).toContain('Log 2');
    await ql.logAll();
    await app.settle();
    expect(state().hist[0]).toMatchObject({ chan: 'Book Fair', qty: 2, price: 25, enteredBy: 'Publisher' });
    expect(state().revenue).toBe(50);
    expect(state().stock).toBe(start - 2);
    const exp = app.main.TAX_CENTER.businessExpenses[0];
    expect(exp).toMatchObject({ amount: 12, cat: 'Shipping & Postage' });

    await ql.undoAll();
    await app.settle();
    expect(state().revenue).toBe(0);
    expect(state().stock).toBe(start);
    expect(app.main.TAX_CENTER.businessExpenses).toHaveLength(0);
  });

  it('lets one row be unticked so only the other is logged', async () => {
    await say('gratuity for the hound and sold one hound');
    const boxes = $('ql-body').querySelectorAll('input[data-on-change="ql.include"]');
    boxes[1].checked = false;
    boxes[1].dispatchEvent(new Event('change', { bubbles: true }));
    expect(logButton().textContent).toContain('Log it');
    await ql.logAll();
    await app.settle();
    expect(state().hist).toHaveLength(1);
    expect(state().hist[0].gratuity).toBe(true);
  });
});

it('the header button is in the page for the publisher', () => {
  expect($('quick-log-header-btn')?.dataset.action).toBe('quickLog.open');
});

describe('round 2: shops, refunds and nicknames in the app', () => {
  const shop = () => state().stores.find(st => st.id === 'type');
  beforeEach(async () => {
    await app.resetBook(HOUND, {
      expenses: [], hist: [], stock: 20,
      // Three copies already on Type Books' shelf (the shop's counts are re-derived from its ledger).
      ledger: [{ id: 1, storeId: 'type', storeName: 'Type Books', type: 'Shipment', date: '2026-11-01', qty: 3, rate: 40, amountDue: 0, paid: 'n/a', notes: '', status: 'sent', sheetsId: 'seed-ship' }],
      stores: [{ id: 'type', name: 'Type Books', rate: 40, sent: 3, sold: 0, returned: 0, outstanding: 3, amountOwed: 0 }],
    });
    app.main.TAX_CENTER.settings.quickLogNames = [];
    ql.closeQuickLog();
    ql.openQuickLog({ listen: false });
    start = state().stock;
  });

  it('logs a drop-off the way the Send form does, and undoes it', async () => {
    await say('dropped off 5 hound at Type Books');
    expect($('ql-body').textContent).toContain('Drop-off · The Hound of Heaven · 5 copies · at Type Books');
    await ql.logAll();
    await app.settle();
    expect(state().ledger.at(-1)).toMatchObject({ type: 'Shipment', storeId: 'type', qty: 5, rate: 40, notes: 'Quick log' });
    expect(state().ledger).toHaveLength(2);
    expect(state().stock).toBe(start - 5);
    expect(shop()).toMatchObject({ sent: 8, outstanding: 8 });
    await ql.undoAll();
    await app.settle();
    expect(state().ledger.at(-1).voided).toBe(true);
    expect(state().stock).toBe(start);
    expect(shop()).toMatchObject({ sent: 3, outstanding: 3 });
  });

  it('logs a shop\'s sale as owed at the shop\'s rate, with its history mirror', async () => {
    await say('Type Books sold 2 hound');
    expect($('ql-body').textContent).toContain('Type Books keeps 40%');
    await ql.logAll();
    await app.settle();
    // 2 × 30 list, the shop keeps 40%: 36 owed.
    expect(state().ledger.at(-1)).toMatchObject({ type: 'Sale', qty: 2, amountDue: 36, paid: 'pending' });
    expect(state().hist[0]).toMatchObject({ chan: 'Consignment', consignmentLink: true, qty: 2 });
    expect(shop()).toMatchObject({ sold: 2, outstanding: 1, amountOwed: 36 });
    expect(state().stock).toBe(start);
    await ql.undoAll();
    await app.settle();
    expect(shop()).toMatchObject({ sold: 0, outstanding: 3, amountOwed: 0 });
    expect(state().hist[0].voided).toBe(true);
  });

  it('blocks a shop sale bigger than the shop\'s shelf, and a shop the book is not at', async () => {
    await say('Type Books sold 4 hound');
    expect($('ql-body').textContent).toContain('Type Books only has 3 copies');
    expect(logButton().disabled).toBe(true);
    await say('dropped off 2 hound at the library');
    expect($('ql-body').textContent).toContain("library isn't in The Hound of Heaven's consignment list");
    expect(logButton().disabled).toBe(true);
  });

  it('logs a return with damaged copies written off', async () => {
    await say('type books returned 2 hound, one damaged');
    await ql.logAll();
    await app.settle();
    const rows = state().ledger.slice(-2);
    expect(rows.map(r => [r.type, r.qty, r.status])).toEqual([['Return', 1, 'restocked'], ['Return', 1, 'written off']]);
    expect(state().stock).toBe(start + 1);
    expect(shop()).toMatchObject({ returned: 2, outstanding: 1 });
  });

  it('refunds the latest sale by voiding it, and Undo puts it back', async () => {
    await say('sold two hound for 25 each');
    await ql.logAll();
    await app.settle();
    const sale = state().hist[0];
    ql.closeQuickLog();
    ql.openQuickLog({ listen: false });
    await say('refund the hound');
    expect($('ql-body').textContent).toContain('This takes back the sale of 2 copies');
    await ql.logAll();
    await app.settle();
    expect(sale.voided).toBe(true);
    expect(state().stock).toBe(start);
    expect(state().revenue).toBe(0);
    await ql.undoAll();
    await app.settle();
    expect(sale.voided).toBeFalsy();
    expect(state().stock).toBe(start - 2);
    expect(state().revenue).toBe(50);
  });

  it('remembers what the book was called once it is picked on the card', async () => {
    await say('sold two hofh');
    const pick = $('ql-body').querySelector('select[data-f="bookId"]');
    pick.value = HOUND;
    pick.dispatchEvent(new Event('change', { bubbles: true }));
    await ql.logAll();
    await app.settle();
    expect(app.main.TAX_CENTER.settings.quickLogNames).toEqual([{ words: 'hofh', bookId: HOUND }]);
    ql.closeQuickLog();
    ql.openQuickLog({ listen: false });
    await say('gave a hofh to Ana');
    expect($('ql-body').textContent).toContain('Gratuity · The Hound of Heaven · 1 copy');
  });
});

it('the Send form still moves copies through the shared step', async () => {
  await app.resetBook(HOUND, { hist: [], ledger: [], stock: 20, stores: [{ id: 'type', name: 'Type Books', rate: 40, sent: 0, sold: 0, returned: 0, outstanding: 0, amountOwed: 0 }] });
  app.window.switchBook(HOUND);
  const before = state().stock;
  app.window.openSend('type');
  $('send-qty').value = '4';
  $('send-date').value = '2026-11-30';
  app.window.confirmSend();
  await app.settle();
  expect(state().ledger.at(-1)).toMatchObject({ type: 'Shipment', qty: 4, storeId: 'type' });
  expect(state().stock).toBe(before - 4);
  expect(app.cloud.lastSave(HOUND).state.ledger.at(-1).qty).toBe(4);
});

describe('the card under the assistant ask box', () => {
  const host = () => {
    const box = document.createElement('div');
    box.innerHTML = '<p></p><div></div><div></div>';
    document.body.append(box);
    const [note, body, foot] = box.children;
    return { box, note, body, foot, logged: null, gone: 0, onLogged(l) { this.logged = l; }, onGone() { this.gone++; } };
  };
  const press = (h, action) => h.foot.querySelector(`[data-action="${action}"]`).click();

  it('tells a thing that happened from a question', () => {
    expect(ql.looksLikeLog('sold two hound at the fair for 25 each')).toBe(true);
    expect(ql.looksLikeLog('spent 12 dollars on stamps')).toBe(true);
    expect(ql.looksLikeLog('the $42 at the bank was personal')).toBe(false);
    expect(ql.looksLikeLog('how many hound have I sold?')).toBe(false);
    expect(ql.looksLikeLog('show me what I sold')).toBe(false);
    expect(ql.looksLikeLog('what needs doing today')).toBe(false);
    // About something already in the records: the assistant puts it right, it is never logged as a new one.
    for (const said of ['cancel the sale of 2 hound on June 6', 'that last sale of hound never happened', 'It was 12 hound at the fair, not 14', 'Bay Books gave me cash for the 3 hound they sold', 'I paid the author $50 in royalties for hound', 'we pay $12 every month for hosting', 'two hound got damaged, write them off']) expect(ql.looksLikeLog(said), said).toBe(false);
  });

  it('saves nothing until Log it, and takes back only what it saved', async () => {
    ql.closeQuickLog();
    const earlier = host();
    await ql.draftInline(earlier, 'sold one hound for 20 cash');
    press(earlier, 'ql.log');
    await app.settle();

    const h = host();
    await ql.draftInline(h, 'sold two hound at the fair for 25 each cash');
    expect(h.body.textContent).toContain('2 copies');
    expect(state().hist).toHaveLength(1);
    press(h, 'ql.log');
    await app.settle();
    expect(state().stock).toBe(start - 3);
    expect(h.body.textContent).toBe('');

    expect(ql.missingRows(h.logged)).toBe(0);
    expect(ql.missingRows([{ kind: 'expense', id: 'not-here' }])).toBe(1);
    expect(ql.takeBack(h.logged)).toBe(1);
    await app.settle();
    expect(state().stock).toBe(start - 1);
    expect(state().hist.filter(r => !r.voided)).toHaveLength(1);
    expect(state().revenue).toBe(20);
    // A second go finds nothing left.
    expect(ql.takeBack(h.logged)).toBe(0);
    expect(state().stock).toBe(start - 1);
    earlier.box.remove(); h.box.remove();
  });

  it('cancels without saving, and moves to the dialog if Quick log is opened', async () => {
    ql.closeQuickLog();
    const h = host();
    await ql.draftInline(h, 'sold one hound for 20');
    press(h, 'ql.close');
    expect(h.gone).toBe(1);
    expect(h.body.textContent).toBe('');
    expect(state().hist).toHaveLength(0);

    await ql.draftInline(h, 'sold one hound for 20');
    ql.openQuickLog({ listen: false });
    expect(h.gone).toBe(2);
    expect($('ql-body').textContent).toContain('1 copy');
    h.box.remove();
  });
});
