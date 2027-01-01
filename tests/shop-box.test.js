// @vitest-environment jsdom
// A shop's next box, clicked through: seen on its card, changed, sent or put off.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ BOOKS: {}, states: {}, saved: [], said: [], sent: [] }));
vi.mock('../src/core/session.js', () => ({ isAuthor: () => false }));
vi.mock('../src/core/book-saves.js', () => ({ saveState: id => h.saved.push(id) }));
vi.mock('../src/lib/toast.js', () => ({ showToast: text => h.said.push(text) }));
vi.mock('../src/lib/calendar-day.js', async (original) => ({ ...await original(), today: () => '2026-12-31' }));
vi.mock('../src/features/todo-screens.js', () => ({ refreshAttentionSurfaces: vi.fn() }));
vi.mock('../src/core/store.js', () => ({ BOOKS: h.BOOKS, states: h.states, activeBook: 'harbour' }));
vi.mock('../src/features/dashboard.js', () => ({ updateDash: vi.fn() }));
vi.mock('../src/features/consignment-moves.js', () => ({
  shipToStore: (bookId, storeId, o) => { h.sent.push([bookId, storeId, o.qty]); h.states[bookId].stock -= o.qty; h.states[bookId].ledger.push({ type: 'Shipment', qty: o.qty, date: o.date, storeName: 'Driftwood Books' }); },
}));
const box = await import('../src/features/shop-box.js');
const { offerScreens } = await import('../src/core/screens.js');
offerScreens({ refreshAttentionSurfaces: vi.fn(), updateDash: vi.fn() });

const ago = n => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
const $ = id => document.getElementById(id);
const press = sel => { document.querySelector(sel).dispatchEvent(new MouseEvent('click', { bubbles: true })); };

beforeEach(() => {
  vi.useFakeTimers({ now: Date.now() + Math.random() * 1e6 + 60000, toFake: ['Date'] });
  h.saved.length = h.said.length = h.sent.length = 0;
  for (const [id, title] of [['harbour', 'Harbour Lights'], ['meadow', 'Meadow Hymns']]) {
    h.BOOKS[id] = { title };
    h.states[id] = { stock: 20, invoices: [], stores: [{ id: `${id}-s`, name: 'Driftwood Books' }],
      ledger: [['Shipment', 7, 60], ['Sale', 3, 40], ['Sale', 3, 10]].map(([type, qty, n]) => ({ type, qty, date: ago(n), storeName: 'Driftwood Books', amountDue: 10, status: 'paid' })) };
  }
  document.body.innerHTML = `<div id="stores-list"><div class="store-card"><span class="phone-pill is-grey">Settled</span><div class="store-actions"><button data-send-to="harbour-s" data-action='["openSend","s1"]'>Send books</button></div></div></div>
    <div class="overlay" id="m-shop-box" style="display:none"><span id="shop-box-name"></span><p id="shop-box-more"></p><div id="shop-box-rows"></div><p id="shop-box-note"></p>
    <button id="shop-box-print"></button><button data-action="box.not" id="not"></button><button data-action="box.send" id="shop-box-send"></button></div>`;
  box.startShopBoxes();
});

describe('a shop’s next box', () => {
  it('shows on the card, once, and takes over its Send books button', () => {
    box.markBoxes();
    expect(document.querySelectorAll('.store-box')).toHaveLength(1);
    expect(document.querySelector('.store-box').textContent).toBe('A box is ready. 5 Harbour Lights, 5 Meadow Hymns');
    const button = document.querySelector('[data-send-to]');
    expect([button.textContent, button.dataset.action]).toEqual(['See the box', 'box.open']);
    expect(document.querySelector('.phone-pill').textContent).toBe('Box ready');
    expect(box.boxesWaiting()).toEqual([{ store: 'Driftwood Books', copies: 10 }]);
  });

  it('sends what is typed, once, and nothing before that', () => {
    box.openBox();
    const [first] = document.querySelectorAll('.bulk-send-qty');
    expect($('shop-box-send').textContent).toBe('Send 10 books');
    first.value = '99'; first.dispatchEvent(new Event('input', { bubbles: true }));
    expect($('shop-box-send').disabled).toBe(true);
    expect($('shop-box-note').textContent).toContain('up to 20');
    first.value = '2'; first.dispatchEvent(new Event('input', { bubbles: true }));
    expect($('shop-box-send').textContent).toBe('Send 7 books');
    expect(h.sent).toEqual([]);
    press('#shop-box-send'); press('#shop-box-send');
    expect(h.sent.map(s => s[2]).sort()).toEqual([2, 5]);
    expect([h.states.harbour.stock, h.states.meadow.stock].sort()).toEqual([15, 18]);
  });

  it('stays away after Not this time until the shop sells more', () => {
    box.openBox();
    press('#not');
    expect(h.sent).toEqual([]);
    expect(h.saved.sort()).toEqual(['harbour', 'meadow']);
    expect(box.boxesWaiting()).toEqual([]);
    h.states.harbour.ledger.push({ type: 'Sale', qty: 1, date: ago(1), storeName: 'Driftwood Books', amountDue: 10, status: 'paid' });
    vi.setSystemTime(Date.now() + 5000);
    expect(box.boxesWaiting()).toHaveLength(1);
  });
});
