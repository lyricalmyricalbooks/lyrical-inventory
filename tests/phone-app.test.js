// The phone app (src/app/phone/): every screen opens and says something, and the things done on it land in the books exactly as
// they do from the desktop forms. The numbers are checked on the book itself, not on the screen.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';
import { today } from '../src/lib/calendar-day.js';

/** @type {Awaited<ReturnType<typeof loadApp>>} */
let app;
let phone;
const states = {
  harbour: {
    stock: 20, sold: 3, revenue: 120,
    stores: [{ id: 11, name: 'Driftwood Books', city: 'Halifax', email: 'shop@example.com', phone: '902 555 0100', rate: 40, sent: 8, sold: 2, returned: 0, outstanding: 6, amountOwed: 48 }],
    ledger: [
      { id: 101, type: 'Shipment', storeId: 11, storeName: 'Driftwood Books', qty: 8, date: '2026-11-02', amountDue: 0 },
      { id: 102, type: 'Sale', storeId: 11, storeName: 'Driftwood Books', qty: 2, date: '2026-12-01', amountDue: 48, status: 'pending' },
    ],
    hist: [{ num: 'POS-1', chan: 'Book Fair', qty: 1, price: 40, date: today(), notes: 'Card', sheetsId: 'evt_1' }],
    invoices: [{ id: 'inv1', num: 'HAR-001', storeId: 11, storeName: 'Driftwood Books', total: 48, currency: 'CAD', status: 'sent', date: '2026-12-01', dueDate: '2026-12-20', items: [] }],
  },
  tides: { stock: 4, sold: 0, revenue: 0, stores: [], ledger: [], hist: [], invoices: [] },
};
const fresh = () => structuredClone(states);
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const root = () => document.getElementById('ph-app');
const topLayer = () => root().querySelector('.scr:not([inert])');
const words = (el = topLayer()) => (el?.textContent || '').replace(/\s+/g, ' ').trim();
/** Press what a person would press, by what it says. */
async function press(text, where = topLayer()) {
  const all = [...where.querySelectorAll('button, a, label')].filter((b) => !b.disabled);
  const hit = all.find((b) => (b.getAttribute('aria-label') || b.textContent).replace(/\s+/g, ' ').trim() === text) || all.find((b) => (b.getAttribute('aria-label') || b.textContent).includes(text));
  if (!hit) throw new Error(`Nothing to press says "${text}". There is: ${all.map((b) => b.getAttribute('aria-label') || b.textContent.trim()).join(' | ')}`);
  hit.click();
  await wait(60);
}
const sheet = () => root().querySelector('.sheet');
const sheetOpen = () => root().querySelector('.stage').classList.contains('open');
async function open(screen, arg = '') { window.openPhoneScreen(screen, arg); await wait(60); }
async function home() { if (sheetOpen()) { window.closePhoneSheet(); await wait(60); } window.openPhoneTab('today'); await wait(60); }

beforeAll(async () => {
  vi.stubGlobal('matchMedia', (query) => ({ matches: query === '(max-width: 768px)', media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  window.scrollTo = () => {};
  app = await loadApp({ books: [makeBook({ maxPrint: 29, productionCost: 900, profitTiers: [{ label: 'Always', artistPct: 30 }] }), makeBook({ id: 'tides', title: 'Low Tides', author: 'Ben Sample', listPrice: 25, threshold: 6, maxPrint: 4 })], states: fresh() });
  await vi.waitFor(() => { if (!root()?.querySelector('.scr')) throw new Error('the phone app has not started'); }, { timeout: 8000 });
  phone = await import('../src/app/phone/index.js');
  await wait(1000);
}, 60000);
beforeEach(async () => { const s = fresh(); await app.resetBook('harbour', s.harbour); await app.resetBook('tides', s.tides); await home(); });
afterAll(() => { phone?.stop(); });

describe('every screen', () => {
  it('lets a step be left out while its answer hasn’t come', async () => {
    const { bookChecklist, showChecklist } = await import('../src/features/book-checklist.js');
    await showChecklist('harbour');
    expect(bookChecklist('harbour').steps.find((s) => s.id === 'website').state).toBe('check');
    await open('book', 'harbour'); window.openPhoneSheet('checklist', 'harbour'); await wait(60);
    await press('Website', sheet());
    await press('Not for this book', sheet()); await wait(100);
    expect(app.main.BOOKS.harbour.checklist.skip).toEqual(['website']);
  });
  it('opens the Stripe link box for “No payment link”, and filling it in clears the to-do', async () => {
    const card = () => topLayer().querySelector('[data-signal="catalogue-paylink:harbour"]');
    await open('todo');
    await press('Add payment link', card());
    await vi.waitFor(() => expect(document.activeElement?.id).toBe('nb-paylink'), { timeout: 4000 });
    /** @type {HTMLInputElement} */ (document.activeElement).value = 'https://buy.stripe.com/harbour';
    await window.saveBookFromModal(); await wait(100);
    expect(app.main.BOOKS.harbour.stripeLink).toBe('https://buy.stripe.com/harbour');
    await home(); await open('todo');
    expect(card()).toBeNull();
    app.main.BOOKS.harbour.stripeLink = '';
  });
  it('opens the form for a copy given away, not the sale form', async () => {
    const form = document.getElementById('tab-manual');
    window.setManualMode('sale');
    await open('book', 'harbour'); window.openPhoneSheet('book', 'harbour'); await wait(60);
    await press('Give a copy away', sheet()); await wait(60);
    expect(form.classList.contains('active')).toBe(true);
    expect(form.classList.contains('is-gift')).toBe(true);
  });
  it('starts on Today, with the old page out of reach behind it', () => {
    expect(document.documentElement.classList.contains('ph-on')).toBe(true);
    expect(words()).toContain('Sold today');
    expect(document.getElementById('main-app').hasAttribute('inert')).toBe(true);
  });

  const places = [['today'], ['books'], ['shops'], ['money'], ['sell'], ['book', 'harbour'], ['shop', 'driftwood books'], ['visit', 'driftwood books'], ['send', 'driftwood books'], ['count', 'tides'], ['history'], ['add'],
    ['pick', 'expenses'], ['more'], ['reorder'], ['fairs'], ['invoices'], ['artists'], ['snap'], ['orders'], ['closeday'], ['invoice', 'inv1'], ['artist', 'harbour'], ['artist', 'tides'], ['payout', 'harbour'], ['receipts'], ['receipt', 'gone'],
    ['todo'], ['tax'], ['checks'], ['ledger'], ['coming'], ['repeating'], ['trips'], ['categories'], ['yearend'], ['shipping'], ['labels'], ['postage'], ['bank'], ['banklines'], ['booknet'], ['people'], ['person', 'nobody@example.com'], ['call'], ['callmail'], ['caller', 'gone']];
  it.each(places)('%s %s opens', async (screen, arg = '') => {
    await open(screen, arg);
    expect(words()).not.toContain('This screen stopped working');
    expect(words().length).toBeGreaterThan(15);
    for (const b of topLayer().querySelectorAll('button')) expect((b.getAttribute('aria-label') || b.textContent).trim(), b.outerHTML.slice(0, 200)).not.toBe('');
  });

  const sheets = [['register'], ['count'], ['book', 'harbour'], ['send-to', 'harbour'], ['shop', 'driftwood books'], ['which', 'edit-shop', 'driftwood books', 'Which?'], ['visit'], ['new-shop'], ['got-paid', 'driftwood books'], ['ask', 'driftwood books'], ['after', 'driftwood books'], ['sale', `Book Fair|POS-1|${today()}`], ['email-book'], ['checklist', 'harbour'],
    ['invoice', 'inv1'], ['inv-hold', 'inv1'], ['inv-paid', 'inv1'], ['artist', 'harbour'], ['payout', 'harbour', 'none'], ['held', 'harbour', 'none'], ['statement', 'harbour'], ['artist-link', 'harbour'],
    ['ask-more'], ['tax'], ['checks'], ['check-no', 'gone'], ['coming', 'gone'], ['repeating', 'gone'], ['repeating-all'], ['trip', 'gone'], ['parcel', '#LM-1'], ['label', 'gone'], ['bank-cat', 'gone'], ['bank-line', 'gone'], ['bank-all'], ['people'], ['call'], ['caller', 'gone']];
  it.each(sheets)('the %s sheet opens', async (name, ...args) => {
    window.openPhoneSheet(name, ...args); await wait(60);
    expect(words(sheet())).not.toContain('Something went wrong');
    expect(sheet().querySelector('#ph-sheet-t').textContent.trim()).not.toBe('');
    expect(sheetOpen()).toBe(true);
  });

  it('shows an older page in the frame, and Back returns', async () => {
    await open('page', 'history/harbour');
    expect(document.documentElement.classList.contains('ph-frame')).toBe(true);
    expect(document.getElementById('main-app').hasAttribute('inert')).toBe(false);
    expect(document.getElementById('tab-history').style.display).toBe('block');
    window.closePhoneScreen(); await wait(450);
    expect(document.documentElement.classList.contains('ph-frame')).toBe(false);
    expect(words()).toContain('Sold today');
  });
});

describe('selling', () => {
  it('records a card sale at the register, and takes it back into the basket', async () => {
    await press('Sell', root().querySelector('.dock'));
    await wait(400);
    await press('Add Harbour Lights'); await press('Add Harbour Lights');
    await press('Charge'); await wait(400);
    expect(words()).toContain('CA$80');
    await press('Card reader'); await app.settle(); await wait(400);
    expect(words()).toContain('Paid by card reader');
    expect(app.main.states.harbour.stock).toBe(18);
    const sale = app.main.states.harbour.hist.find((h) => h.num !== 'POS-1');
    expect(sale).toMatchObject({ qty: 2, price: 40, chan: 'Book Fair' });
    const back = [...topLayer().querySelectorAll('button')].find((x) => x.textContent.includes('Take it back'));
    back.click(); back.click(); await app.settle(); await wait(400);
    expect(app.main.states.harbour.stock).toBe(20);
    expect(app.main.states.harbour.hist.find((h) => h.num === sale.num).voided).toBe(true);
    expect(app.main.states.harbour.hist.find((h) => h.num === 'POS-1').voided).toBeFalsy();
    expect(words()).toContain('CA$80');
    await press('One fewer'); await press('One fewer');
  });

  it('works out the change in cash', async () => {
    await open('sell'); await press('Add Low Tides'); await press('Charge'); await wait(400);
    await press('Cash'); await press('4', sheet()); await press('0', sheet());
    expect(words(sheet())).toContain('Give back');
    expect(words(sheet())).toContain('CA$15');
    await press('I gave back', sheet()); await app.settle(); await wait(500);
    expect(words()).toContain('Give back CA$15');
    expect(app.main.states.tides.stock).toBe(3);
  });
});

describe('bookshops', () => {
  it('counts a shelf, writes the sale at the shop’s share, and undoes it', async () => {
    await open('shops'); await open('shop', 'driftwood books'); await open('visit', 'driftwood books');
    await press('One fewer left of Harbour Lights');
    await press('1 copy sold'); await app.settle(); await wait(500);
    const s = app.main.states.harbour;
    expect(s.stores[0]).toMatchObject({ outstanding: 5, sold: 3, amountOwed: 72 });
    expect(s.ledger.at(-1)).toMatchObject({ type: 'Sale', qty: 1, amountDue: 24 });
    expect(sheetOpen()).toBe(true);
    window.phoneUndo(); await app.settle(); await wait(200);
    expect(s.stores[0]).toMatchObject({ outstanding: 6, sold: 2, amountOwed: 48 });
  });

  it('keeps the money a shop sells in when it gets a new title', async () => {
    const s = fresh(); s.harbour.stores[0].currency = 'EUR'; await app.resetBook('harbour', s.harbour);
    await open('shop', 'driftwood books'); await open('send', 'driftwood books');
    await press('One more of Low Tides'); await press('Send'); await app.settle(); await wait(500);
    expect(app.main.states.tides.stores[0]).toMatchObject({ name: 'Driftwood Books', currency: 'EUR' });
  });

  it('sends a book the shop never had, and undoes it', async () => {
    await open('shop', 'driftwood books'); await open('send', 'driftwood books');
    await press('One more of Low Tides'); await press('Send'); await app.settle(); await wait(500);
    const s = app.main.states.tides;
    expect(s.stock).toBe(3);
    expect(s.stores[0]).toMatchObject({ name: 'Driftwood Books', city: 'Halifax', rate: 40, outstanding: 1 });
    window.phoneUndo(); await app.settle(); await wait(200);
    expect(s.stock).toBe(4);
  });

  it('writes down a payment, and undoes it', async () => {
    await open('shop', 'driftwood books'); window.openPhoneSheet('got-paid', 'driftwood books'); await wait(60);
    await press('They paid CA$48', sheet()); await app.settle(); await wait(200);
    const s = app.main.states.harbour;
    expect(s.ledger.find((e) => e.id === 102).status).toBe('paid');
    expect(s.stores[0].amountOwed).toBe(0);
    window.phoneUndo(); await app.settle(); await wait(200);
    expect(s.ledger.find((e) => e.id === 102).status).toBe('pending');
    expect(s.stores[0].amountOwed).toBe(48);
  });

  it.each([[60, 1.5, 1.5], [45, 1.5, 1.125]])('is paid in its own money for exactly what is owed (%s owed)', async (owed, was, rate) => {
    const s = fresh(); s.harbour.stores[0].amountOwed = owed;
    Object.assign(s.harbour.ledger[1], { amountDue: owed, sale: { currency: 'EUR', unitPrice: 33.33, gross: 66.67, due: 40, rate: was } });
    await app.resetBook('harbour', s.harbour);
    await open('shop', 'driftwood books'); window.openPhoneSheet('got-paid', 'driftwood books'); await wait(60);
    await press('They paid', sheet()); await app.settle(); await wait(200);
    expect(app.main.states.harbour.ledger.find((e) => e.id === 102)).toMatchObject({ status: 'paid', payment: { currency: 'EUR', amount: 40, rate, convertedTotal: owed, difference: 0 } });
  });
  it('opens the invoice again when its payment is taken back', async () => {
    const s = fresh(); s.harbour.ledger[1].invoiceId = 'inv1'; s.harbour.invoices[0].items = [{ desc: 'Two copies', _ledgerId: 102 }];
    await app.resetBook('harbour', s.harbour);
    const inv = () => app.main.states.harbour.invoices[0];
    await open('shop', 'driftwood books'); window.openPhoneSheet('got-paid', 'driftwood books'); await wait(60);
    await press('They paid CA$48', sheet()); await app.settle(); await wait(200);
    expect(inv().status).toBe('paid');
    window.phoneUndo(); await app.settle(); await wait(200);
    expect(inv().status).toBe('sent'); expect(inv()).not.toHaveProperty('paidAt'); expect(inv()).not.toHaveProperty('paidMethod');
    expect(app.main.states.harbour.ledger.find((e) => e.id === 102)).toMatchObject({ status: 'pending' });
  });

  it('a second quick tap neither pays twice nor leaves the screen', async () => {
    const s = fresh(); s.harbour.stores[0].amountOwed = 72;
    s.harbour.ledger.push({ ...s.harbour.ledger[1], id: 103, qty: 1, amountDue: 24, date: '2026-12-05' });
    await app.resetBook('harbour', s.harbour);
    await open('shop', 'driftwood books'); window.openPhoneSheet('got-paid', 'driftwood books'); await wait(60);
    await press('1 copy', sheet());
    const b = [...sheet().querySelectorAll('button')].find((x) => x.textContent.includes('They paid CA$48'));
    b.click(); b.click(); await app.settle(); await wait(300);
    expect(app.main.states.harbour.stores[0].amountOwed).toBe(24);
    expect(app.main.states.harbour.ledger.find((e) => e.id === 103).status).toBe('pending');
    expect(words()).toContain('Driftwood Books');
    expect(sheet().hasAttribute('inert')).toBe(true);
  });

  it('adds a shop and starts its first box', async () => {
    await open('shops'); window.openPhoneSheet('new-shop'); await wait(60);
    const set = (key, v) => { const el = sheet().querySelector(`#ph-${key}`); el.focus(); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
    set('shop-name', 'Mill Road Books'); set('shop-rate', '35');
    await press('Next: their first box', sheet()); await app.settle(); await wait(500);
    expect(words()).toContain('For Mill Road Books');
    expect(app.main.states.harbour.stores.at(-1)).toMatchObject({ name: 'Mill Road Books', rate: 35, outstanding: 0 });
  });
});

describe('an invoice', () => {
  it('is marked paid with its sales, and nothing twice', async () => {
    const s = app.main.states.harbour;
    s.invoices[0].items = [{ description: 'Harbour Lights', qty: 2, rate: 24, _ledgerId: 102 }]; s.ledger[1].invoiceId = 'inv1';
    await open('invoice', 'inv1');
    expect(words()).toContain('Driftwood Books'); expect(words()).toContain('late');
    await press('They paid'); await press('They paid CA$48', sheet()); await app.settle(); await wait(300);
    expect(s.invoices[0]).toMatchObject({ status: 'paid', paidMethod: 'E-transfer' });
    expect(s.ledger.find((e) => e.id === 102).status).toBe('paid');
    expect(s.stores[0].amountOwed).toBe(0);
    expect(words()).toContain('Paid');
    expect(s.hist.filter((h) => !h.voided)).toHaveLength(1);
  });

  it('holds off reminders until the day they promised, and undoes it', async () => {
    await open('invoice', 'inv1'); window.openPhoneSheet('inv-hold', 'inv1'); await wait(60);
    await press('In a week', sheet()); await press('Hold off', sheet()); await app.settle(); await wait(300);
    expect(app.main.states.harbour.invoices[0].remindAfter).toMatch(/^\d{4}-\d\d-\d\d$/);
    window.phoneUndo(); await app.settle(); await wait(100);
    expect(app.main.states.harbour.invoices[0].remindAfter || '').toBe('');
  });
});

describe('an artist', () => {
  it('is paid part of what is owed, and the record comes off again', async () => {
    await open('artist', 'harbour'); await open('payout', 'harbour');
    const was = app.main.states.harbour.artistPayouts?.length || 0, el = topLayer().querySelector('input');
    el.value = '5'; el.dispatchEvent(new Event('input', { bubbles: true }));
    const b = [...topLayer().querySelectorAll('button')].find((x) => x.textContent.includes('Write it down'));
    b.click(); b.click(); await app.settle(); await wait(500);
    const s = app.main.states.harbour;
    expect(s.artistPayouts).toHaveLength(was + 1);
    expect(s.artistPayouts.at(-1)).toMatchObject({ amount: 5, method: 'E-transfer', date: today() });
    expect(words()).toContain('CA$5');
    window.phoneUndo(); await app.settle(); await wait(200);
    expect(s.artistPayouts).toHaveLength(was);
  });

  it('who still holds money for a copy they sold settles both sides in one go', async () => {
    const s = app.main.states.harbour;
    s.hist.push({ num: 'ART-1', chan: 'Direct', qty: 1, price: 40, date: today(), notes: '', artistPending: true });
    s.artistTransfers = [{ id: 't1', num: 'ART-1', date: today(), qty: 1, price: 40, total: 40 }];
    await open('artist', 'harbour');
    expect(words()).toContain('What happened with the money?');
    window.openPhoneSheet('held', 'harbour', 't1'); await wait(60);
    await press('They kept their share and sent me mine', sheet()); await app.answerConfirm(true); await app.settle(); await wait(400);
    expect(s.artistTransfers).toHaveLength(0);
  });

  it('who owes as much as they are owed is cleared without a payment', async () => {
    const s = fresh(); s.harbour.hist[0].price = 70;
    s.harbour.hist.push({ num: 'ART-2', chan: 'Direct', qty: 1, price: 30, date: today(), notes: '', artistPending: true });
    s.harbour.artistTransfers = [{ id: 't2', num: 'ART-2', date: today(), qty: 1, price: 30, total: 30 }];
    await app.resetBook('harbour', s.harbour);
    await open('artist', 'harbour');
    expect(words()).toContain('All square');
    await press('Clear both sides'); expect(words()).toContain('nothing is sent');
    await press('Write it down'); await app.settle(); await wait(500);
    const now = app.main.states.harbour;
    expect(now.artistPayouts.at(-1).settlement.balance.direction).toBe('settled');
    expect(now.artistTransfers).toHaveLength(0);
    expect(words()).not.toContain('Clear both sides');
    window.phoneUndo(); await app.settle(); await wait(300);
    expect(app.main.states.harbour.artistTransfers).toHaveLength(1);
  });

  it('changes a payment on the book’s own page, where its form is', async () => {
    const s = fresh(); s.harbour.artistPayouts = [{ id: 'p9', amount: 4, date: '2026-12-02', method: 'Cash' }];
    await app.resetBook('harbour', s.harbour);
    await open('artist', 'harbour'); window.openPhoneSheet('payout', 'harbour', 'p9'); await wait(60);
    await press('Change it', sheet());
    await vi.waitFor(() => { expect(document.getElementById('artist-payout-form-harbour')?.hidden).toBe(false); }, { timeout: 5000 });
    expect(document.getElementById('tab-dashboard').classList.contains('active')).toBe(true);
    expect(document.getElementById('ap-amount-harbour').value).toBe('4.00');
  });

  it('keeps a payment link, and refuses something that isn’t one', async () => {
    await open('artist', 'harbour'); window.openPhoneSheet('artist-link', 'harbour'); await wait(60);
    const el = sheet().querySelector('input'); el.value = 'nope'; el.dispatchEvent(new Event('input', { bubbles: true }));
    window.phoneArtistLink('harbour'); await wait(60);
    expect(app.main.states.harbour.artistPaymentLink || '').toBe('');
    el.value = 'https://pay.example.com/ada'; el.dispatchEvent(new Event('input', { bubbles: true }));
    window.phoneArtistLink('harbour'); await app.settle(); await wait(200);
    expect(app.main.states.harbour.artistPaymentLink).toBe('https://pay.example.com/ada');
  });
});

describe('website orders found in the email', () => {
  const found = () => { app.main.orders.length = 0; app.main.orders.push({ id: 'bc-7', orderNum: '#WEB-7', bookId: 'tides', hasBook: true, qty: 2, price: 25, date: '2026-10-01', customer: 'Rae Sample', shippingPaid: 0 }); };

  it('puts one in the books, and undoes it', async () => {
    found(); await open('orders');
    expect(words()).toContain('1 to look at');
    await press('#WEB-7'); await press('Put it in', sheet()); await app.settle(); await wait(400);
    const s = app.main.states.tides;
    expect(s.stock).toBe(2);
    expect(s.hist.at(-1)).toMatchObject({ num: '#WEB-7', chan: 'Website', qty: 2, price: 25 });
    window.phoneUndo(); await app.settle(); await wait(200);
    expect(s.stock).toBe(4);
    expect(s.hist.find((h) => h.num === '#WEB-7')).toBeUndefined();
    expect(words()).toContain('1 to look at');
  });

  it('hides one, and brings it back', async () => {
    found(); await open('orders'); await press('#WEB-7'); await press('Hide it', sheet()); await wait(400);
    expect(words()).not.toContain('#WEB-7');
    expect(app.main.states.tides.stock).toBe(4);
    window.phoneUndo(); await wait(200);
    expect(words()).toContain('#WEB-7');
  });
});

describe('going back to the old layout', () => {
  it('leaves, stays away, and comes back', async () => {
    window.openPhoneTool('old-layout'); await wait(80);
    expect(root()).toBeNull();
    expect(localStorage.getItem('lm:phone-view')).toBe('old');
    expect(document.documentElement.classList.contains('ph-on')).toBe(false);
    expect(document.getElementById('main-app').hasAttribute('inert')).toBe(false);
    window.openPhoneApp(); await wait(80);
    expect(words()).toContain('Sold today');
    expect(localStorage.getItem('lm:phone-view')).toBeNull();
  });
});
