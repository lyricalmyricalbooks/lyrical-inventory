// The Consignment tab's bookshops, run in the real app: send, sell, return, get paid, and the ledger under them.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';
import { calls } from '../src/lib/actions.js';

const download = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/download.js', async (load) => ({ ...await load(), downloadCsv: download }));

let app;
const $ = (id) => document.getElementById(id);
const all = (sel, root = document) => [...root.querySelectorAll(sel)];
const state = () => app.main.states.bk;
const shop = (id) => state().stores.find((s) => s.id === id);
const saved = () => app.cloud.lastSave('bk').state;
const type = (id, value) => {
  $(id).value = value;
  $(id).dispatchEvent(new Event('input', { bubbles: true }));
  $(id).dispatchEvent(new Event('change', { bubbles: true }));
};
const isOpen = (id) => $(`m-${id}`).style.display === 'flex' && !$(`m-${id}`).classList.contains('closing');

const store = (id, name, over = {}) => ({ id, name, city: 'Guelph', rate: 40, sent: 0, sold: 0, returned: 0, outstanding: 0, amountOwed: 0, ...over });
const row = (id, s, type_, qty, over = {}) => ({ id, storeId: s.id, storeName: s.name, type: type_, qty, rate: 40, amountDue: 0, date: '2026-12-01', status: 'sent', notes: '', ...over });
const corner = () => store(7, 'Corner Books', { sent: 10, sold: 2, outstanding: 8, amountOwed: 48 });
const dock = () => store(8, 'Dockside', { sent: 5, sold: 1, outstanding: 4 });
const rows = () => [
  row(1, corner(), 'Shipment', 10),
  row(2, dock(), 'Shipment', 5),
  row(3, corner(), 'Sale', 2, { amountDue: 48, status: 'pending', paid: 'pending', date: '2026-12-10' }),
  row(4, dock(), 'Sale', 1, { amountDue: 24, status: 'paid', paid: 'paid', date: '2026-12-11' }),
];

beforeAll(async () => {
  app = await loadApp({ books: [makeBook({ id: 'bk', title: 'Harbour Lights', listPrice: 40, maxPrint: 65 }), makeBook({ id: 'other', title: 'Night Walks' })] });
  app.window.switchBook('bk');
}, 30000);

beforeEach(async () => {
  for (const id of ['send-books', 'record-sale', 'return', 'consign-payment', 'bulk-send', 'edit-store', 'add-store']) app.window.closeM(id);
  // 65 printed and 15 sent out leaves 50 with you.
  await app.resetBook('bk', { stock: 50, stores: [corner(), dock()], ledger: rows(), hist: [] });
  app.window.clearConLedgerFilter();
  app.window.switchTab('consignment');
  app.window.renderStores();
  app.window.renderLedger();
});

describe('the shops', () => {
  const cards = () => all('#stores-list .store-card');

  it('puts the main step first and Remove last on every card', () => {
    const words = all('.store-actions button', cards()[0]).map((b) => b.textContent.trim()).filter((t) => t !== 'More');
    expect(words.slice(-4)).toEqual(['Return', 'Ledger', 'Edit', 'Remove']);
    expect(words.length).toBeGreaterThan(4);
  });

  it('counts the shops, the entries and what is owed', () => {
    expect(document.querySelector('[data-con-count="stores"]').textContent).toBe('2');
    expect(document.querySelector('[data-con-count="ledger"]').textContent).toBe('4');
    expect($('stores-phone-head').textContent).toMatch(/Owed.*48.*On shelves12.*Stores2/s);
  });

  it('shows one kind of shop at a time on a phone, and opens a card', () => {
    all('#stores-phone-head .book-chip').find((b) => b.textContent.startsWith('Owe you')).click();
    expect($('stores-list').dataset.phoneFilter).toBe('owe');
    const line = cards()[0].querySelector('.store-row');
    line.click();
    expect(line.getAttribute('aria-expanded')).toBe('true');
    app.window.setStoresPhoneFilter('all');
  });

  it('flags the figure that disagrees with the ledger, and explains it', () => {
    expect(all('.store-balance-flag')).toHaveLength(0);
    shop(7).sold = 3;
    app.window.renderStores();
    const flag = cards()[0].querySelector('button.store-balance-flag');
    expect(flag.className).toContain('pill red');
    expect(flag.title).toBeTruthy();
    expect(flag.getAttribute('aria-label')).toBeTruthy();
    const pop = $(flag.getAttribute('popovertarget'));
    expect(pop.hasAttribute('popover')).toBe(true);
    expect($(pop.getAttribute('aria-labelledby')).textContent).toContain("don't match the ledger");
    expect(all('th', pop).map((t) => t.textContent)).toEqual(['Figure', 'On the card', 'In the ledger']);
    expect(all('tr.is-off', pop).map((t) => t.textContent)).toEqual(['Sold by the store32']);
    expect(all('.sk', cards()[0]).filter((k) => k.querySelector('.is-off')).map((k) => k.textContent)).toEqual(['Sold3']);
    expect(cards()[1].querySelector('.store-balance-flag')).toBeNull();
  });

  it('adds a shop copied from another book, and saves it', async () => {
    app.main.states.other.stores = Array.from({ length: 8 }, (_, i) => store(100 + i, `Shop ${i} & Co`, { email: `shop${i}@example.com`, rate: 35 }));
    state().stores = [];
    app.window.openM('add-store');
    app.window.populateAddStoreDirectory();
    expect(all('#add-store-quick-chips .store-quick-chip')).toHaveLength(6);
    expect(document.querySelector('.add-store-more').textContent).toContain('+ 2 more');
    expect($('ns-existing-store-select').options).toHaveLength(9);

    all('#add-store-quick-chips .store-quick-chip')[0].click();
    expect([$('ns-name').value, $('ns-email').value, $('ns-rate').value]).toEqual(['Shop 0 & Co', 'shop0@example.com', '35']);
    app.window.addStore();
    await app.settle();
    expect(saved().stores).toMatchObject([{ name: 'Shop 0 & Co', email: 'shop0@example.com', rate: 35, outstanding: 0, amountOwed: 0 }]);
    expect($('ns-name').value).toBe('');

    app.window.populateAddStoreDirectory();
    expect(document.querySelector('#add-store-quick-chips .chip-status.gray').textContent).toBe('Has this book');
    app.main.states.other.stores = [];
  });

  it('will not add a shop with no name or an impossible commission', () => {
    app.window.clearAddStoreForm();
    app.window.addStore();
    $('ns-name').value = 'Too Much';
    $('ns-rate').value = '140';
    app.window.addStore();
    expect(state().stores).toHaveLength(2);
    app.window.clearAddStoreForm();
  });

  it('edits a shop, and remembers the money it sells in', async () => {
    app.window.openEditStore(7);
    expect($('es-name').value).toBe('Corner Books');
    type('es-name', 'Corner Books Ltd');
    type('es-rate', '45');
    $('es-currency').value = 'EUR';
    app.window.confirmEditStore();
    await app.settle();
    expect(saved().stores[0]).toMatchObject({ name: 'Corner Books Ltd', rate: 45, currency: 'EUR', outstanding: 8, amountOwed: 48 });
  });

  it('removes a shop only after a yes', async () => {
    const no = app.window.removeStore(8);
    await app.answerConfirm(false);
    await no;
    expect(state().stores).toHaveLength(2);
    const yes = app.window.removeStore(8);
    await app.answerConfirm(true);
    await yes;
    await app.settle();
    expect(saved().stores.map((s) => s.id)).toEqual([7]);
  });
});

describe('sending books', () => {
  it('sends to one shop, saying first what will move', async () => {
    app.window.openSend(8);
    type('send-qty', '60');
    app.window.updateSendPreview();
    expect($('send-preview').textContent).toBe('Only 50 in stock');
    app.window.confirmSend();
    expect(state().stock).toBe(50);

    type('send-qty', '6');
    type('send-date', '2026-12-20');
    app.window.updateSendPreview();
    expect($('send-preview').textContent).toMatch(/With you.*50.*44.*On their shelf.*4.*10/s);
    app.window.confirmSend();
    await app.settle();
    expect(saved().stock).toBe(44);
    expect(saved().stores[1]).toMatchObject({ sent: 11, outstanding: 10 });
    expect(saved().ledger.at(-1)).toMatchObject({ type: 'Shipment', qty: 6, storeId: 8, date: '2026-12-20' });
    expect(isOpen('send-books')).toBe(false);
  });

  it('sends to several at once, never more than there are', async () => {
    app.window.openBulkSend();
    type('bulk-qty', '30');
    app.window.bulkApplyQty();
    expect([$('bulk-send-total').textContent, $('bulk-send-count').textContent]).toEqual(['60', '2']);
    app.window.confirmBulkSend();
    expect(app.toast()).toContain('Only 50 in stock');
    expect(state().stock).toBe(50);

    const [first, second] = all('#bulk-send-list .bulk-send-qty');
    type('bulk-qty', '5');
    app.window.bulkApplyQty();
    second.value = '0';
    app.window.bulkQtyChanged(8);
    expect(first.value).toBe('5');
    type('bulk-rate', '30');
    app.window.confirmBulkSend();
    await app.settle();
    expect(saved().stock).toBe(45);
    expect(saved().stores.map((s) => s.outstanding)).toEqual([13, 4]);
    expect(saved().ledger).toHaveLength(5);
    expect(saved().ledger.at(-1)).toMatchObject({ qty: 5, rate: 30, storeId: 7 });
  });
});

describe('what a shop sells and sends back', () => {
  it('records a sale at the shop’s share', async () => {
    app.window.openSale(7);
    expect($('sale-price').value).toBe('40.00');
    type('sale-qty', '9');
    app.window.confirmSale();
    expect(state().ledger).toHaveLength(4);

    type('sale-qty', '3');
    type('sale-date', '2026-12-21');
    $('sale-paid').value = 'pending';
    app.window.updateConsignSalePreview();
    expect($('sale-preview').textContent).toContain('72.00');
    app.window.confirmSale();
    await app.settle();
    expect(saved().stores[0]).toMatchObject({ sold: 5, outstanding: 5, amountOwed: 120 });
    expect(saved().ledger.at(-1)).toMatchObject({ type: 'Sale', qty: 3, amountDue: 72, status: 'pending' });
    expect(saved().hist).toHaveLength(1);
  });

  it('asks for a rate when a shop sells in other money', async () => {
    shop(7).currency = 'EUR';
    app.window.openSale(7);
    await vi.waitFor(() => expect($('sale-fx-note').textContent).toContain('Couldn’t look up a rate'));
    expect($('sale-cur').value).toBe('EUR');
    expect($('sale-fx-row').hidden).toBe(false);
    type('sale-qty', '1');
    type('sale-price', '20');
    app.window.confirmSale();
    expect(state().ledger).toHaveLength(4);

    type('sale-fx-rate', '1.5');
    $('sale-paid').value = 'pending';
    app.window.confirmSale();
    await app.settle();
    expect(saved().ledger.at(-1)).toMatchObject({ amountDue: 18, sale: { currency: 'EUR', due: 12, rate: 1.5 } });
    expect(saved().stores[0].amountOwed).toBe(66);
  });

  it('puts good returns back in stock and writes off damaged ones', async () => {
    app.window.openRet(7);
    type('ret-qty', '9');
    expect($('ret-preview').textContent).toBe('Only 8 on their shelf');
    app.window.confirmReturn();
    expect(shop(7).outstanding).toBe(8);

    type('ret-qty', '2');
    expect($('ret-preview').textContent).toMatch(/On their shelf8.*6.*With you50.*52/s);
    app.window.confirmReturn();
    await app.settle();
    expect(saved().stock).toBe(52);
    expect(saved().stores[0]).toMatchObject({ returned: 2, outstanding: 6 });

    app.window.openRet(7);
    type('ret-qty', '1');
    $('ret-cond').selectedIndex = 1;
    $('ret-cond').dispatchEvent(new Event('input', { bubbles: true }));
    expect($('ret-preview').textContent).toContain('1 copy');
    app.window.confirmReturn();
    await app.settle();
    expect(saved().stock).toBe(52);
    expect(saved().stores[0].outstanding).toBe(5);
    $('ret-cond').selectedIndex = 0;
  });
});

describe('getting paid', () => {
  const preview = () => $('cp-preview').textContent;

  it('takes the sale off what the shop owes', async () => {
    all('#ledger-body button').find((b) => b.textContent === 'Mark paid').click();
    expect($('cp-expected').textContent).toContain('48.00');
    expect(preview()).toMatch(/^Corner Books owes .*48\.00 → .*0\.00\. Matches what’s owed\.$/);
    app.window.confirmConsignPayment();
    await app.settle();
    expect(saved().stores[0].amountOwed).toBe(0);
    expect(saved().ledger[2]).toMatchObject({ status: 'paid', paid: 'paid' });
    expect(saved().ledger[2].payment).toBeUndefined();
    app.window.markPaid(3);
    expect(isOpen('consign-payment')).toBe(false);
  });

  it('never takes what a shop owes below nothing', () => {
    shop(7).amountOwed = 30;
    app.window.markPaid(3);
    expect(preview()).toMatch(/30\.00 → .*0\.00\./);
    app.window.confirmConsignPayment();
    expect(shop(7).amountOwed).toBe(0);
  });

  it('keeps what really arrived when it is short', async () => {
    app.window.markPaid(3);
    type('cp-amount', '45');
    app.window.updateConsignPaymentPreview();
    expect(preview()).toContain('3.00 less than recorded');
    app.window.confirmConsignPayment();
    await app.settle();
    expect(saved().ledger[2]).toMatchObject({ status: 'paid', payment: { amount: 45, difference: -3 } });
    expect(saved().stores[0].amountOwed).toBe(0);
  });

  it('marks an invoice paid with its last unpaid sale', () => {
    const s = state();
    s.invoices = [{ id: 'inv1', num: 'HL-1', status: 'sent', total: 48, items: [{ _ledgerId: 3 }, { _ledgerId: 4 }] }];
    s.ledger[2].invoiceId = 'inv1';
    s.ledger[2].invoiceNum = 'HL-1';
    app.window.renderLedger();
    expect($('ledger-body').textContent).toContain('🧾 HL-1');
    app.window.markPaid(3);
    app.window.confirmConsignPayment();
    expect(s.invoices[0]).toMatchObject({ status: 'paid', paidMethod: 'Ledger' });
  });

  it('finds the ledger entry for a sale opened from the history', () => {
    state().hist = [{ num: '#9', notes: 'Corner Books', date: '2026-12-10', qty: 2, price: 24 }, { num: '#10', notes: 'Nobody', date: '2026-12-10', qty: 1, price: 1 }];
    app.window.markHistoryConsignmentPaid('#9');
    expect(isOpen('consign-payment')).toBe(true);
    expect($('cp-sname').textContent).toBe('Corner Books');
    app.window.markHistoryConsignmentPaid('#10');
    expect(app.toast()).toContain('Could not find');
  });
});

describe('the ledger', () => {
  const shown = () => all('#ledger-body tr');
  const names = () => shown().map((tr) => tr.children[1].firstChild.textContent);
  const foot = () => $('ledger-foot').textContent;
  const chip = (word) => all('#con-ledger-controls .ledger-toggle-btn').find((b) => b.textContent.includes(word));

  it('narrows to one shop from its card, on a phone too', () => {
    const status = $('con-ledger-status');
    all('#stores-list .store-card')[0].querySelectorAll('.store-actions button').forEach((b) => { if (b.textContent.trim() === 'Ledger') b.click(); });
    expect(names()).toEqual(['Corner Books', 'Corner Books']);
    expect(foot()).toContain('Corner Books');
    expect(foot()).toContain('48.00');
    expect($('tab-consignment').dataset.conActive).toBe('ledger');
    expect($('con-ledger-filter').classList.contains('is-open')).toBe(true);
    expect($('con-ledger-filter-toggle').textContent).toBe('Filter · 1 active');
    expect(document.activeElement).toBe($('con-ledger-store'));
    // The same line on the page each time, so a screen reader reads the change out.
    expect($('con-ledger-status')).toBe(status);
    expect(status.isConnected).toBe(true);
  });

  it('adds up only what is shown, and edits the entry you picked', () => {
    app.window.setConLedgerStore('8');
    expect(foot()).toContain('All settled');
    expect(shown().map((tr) => tr.querySelector('.edit-btn').dataset.action)).toEqual([calls('openEditLedger', 3), calls('openEditLedger', 1)]);
  });

  it('turns a chip on and off, and says when nothing matches', () => {
    chip('Sold').click();
    expect(chip('Sold').getAttribute('aria-pressed')).toBe('true');
    expect(shown()).toHaveLength(2);
    chip('Sold').click();
    expect(shown()).toHaveLength(4);
    chip('Still unpaid').click();
    expect(names()).toEqual(['Corner Books']);
    app.window.setConLedgerStore('8');
    expect($('ledger-body').textContent).toContain('No entries match this filter');
    $('ledger-body').querySelector('button').click();
    expect(shown()).toHaveLength(4);
  });

  it('keeps the way back on screen for a ledger too small to need a filter', () => {
    state().ledger = rows().filter((r) => r.storeId === 7);
    app.window.renderLedger();
    expect($('con-ledger-filter').hidden).toBe(true);
    app.window.showStoreLedger(7);
    expect($('con-ledger-filter').hidden).toBe(false);
    all('#con-ledger-controls button').find((b) => b.textContent.includes('Show everything')).click();
    expect($('con-ledger-filter').hidden).toBe(true);
  });

  it('drops the filter when another book is opened', () => {
    app.window.setConLedgerStore('7');
    expect(shown()).toHaveLength(2);
    app.main.states.other.ledger = [row(20, dock(), 'Shipment', 3), row(21, corner(), 'Shipment', 3)];
    app.window.switchBook('other');
    app.window.renderLedger();
    expect(shown()).toHaveLength(2);
    expect($('con-ledger-status').textContent).not.toContain('Corner Books');
    app.window.switchBook('bk');
  });

  it('moves between the tabs with the arrow keys', () => {
    app.window.setConSection('stores');
    $('con-tab-stores').dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    expect($('tab-consignment').dataset.conActive).toBe('ledger');
    expect(document.activeElement).toBe($('con-tab-ledger'));
  });

  it('makes a spreadsheet of every entry, oldest first', () => {
    state().ledger[1].voided = true;
    app.window.exportConsignmentLedgerCSV();
    const [csv, name] = download.mock.calls.at(-1);
    expect(name).toMatch(/^consignment-ledger-bk-\d{4}-\d\d-\d\d\.csv$/);
    const lines = csv.trim().split('\n');
    expect(lines).toHaveLength(5);
    expect(lines[0]).toContain('Due to you');
    expect(lines[2]).toContain('VOID');
    expect(lines[3]).toContain('"Corner Books","Sale","2","40","48.00","CAD","pending"');
  });
});
