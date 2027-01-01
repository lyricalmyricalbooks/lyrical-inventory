// Money an author is holding, through the real app: what the author sees and can pay, what the publisher sees and can settle,
// and what each way of settling does to the sale, the book's revenue and the author's payouts.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';

const BOOK = 'tern';
let app, w, money, settling, links;
const el = (id) => document.getElementById(id);
const state = () => app.main.states[BOOK];
const sale = (num) => state().hist.find((h) => h.num === num);
const held = (id, num, over = {}) => ({ id, num, qty: 2, price: 30, total: 60, date: '2026-10-0' + id, chan: 'Direct', ...over });
const row = (num, over = {}) => ({ num, qty: 2, price: 30, date: '2026-10-01', chan: 'Direct', artistPending: true, directToArtist: true, ...over });
const live = (t) => ({ ...t, payUrl: `https://buy.stripe.com/${t.id}`, payAmount: t.total, payLinkV: 2 });
const asAuthor = () => w.sessionStorage.setItem('lm-unlocked', `author:${BOOK}`);
const pays = (over = {}) => ({ id: 'ch_1', amount: 120, currency: 'CAD', metadata: { transfer_book: BOOK, transfer_ids: '1,2' }, ...over });

beforeAll(async () => {
  app = await loadApp({ books: [makeBook({ id: BOOK, title: 'Arctic Tern' })] });
  w = app.window;
  money = await import('../src/features/author-money.js');
  settling = await import('../src/features/author-settling.js');
  links = await import('../src/features/author-links.js');
  w.switchBook(BOOK);
}, 30000);

beforeEach(async () => {
  await app.resetBook(BOOK, { hist: [row('A-1'), row('A-2')], revenue: 0, artistTransfers: [live(held(1, 'A-1')), live(held(2, 'A-2'))] });
  w.authorSubmissions[BOOK] = {};
});

afterEach(() => {
  w.sessionStorage.removeItem('lm-unlocked');
  w.localStorage.removeItem('lm-author-paid-v2');
  el('thanks-riso')?.remove();
});

describe('what the publisher sees', () => {
  it('lists each sale the author is holding, and a sale still waiting for approval', () => {
    w.authorSubmissions[BOOK] = { sales: { k1: { data: JSON.stringify({ num: 'A-9', qty: 1, price: 30, date: '2026-10-09', chan: 'Direct-to-Artist', directToArtist: true }) } } };
    money.renderArtistTransfers();
    const cards = [...document.querySelectorAll('#artist-transfers-list .pending-card')];
    expect(cards.map((c) => c.querySelector('.pending-card-num').textContent)).toEqual(['A-1', 'A-2', 'A-9']);
    expect(cards.map((c) => c.classList.contains('is-pending'))).toEqual([false, false, true]);
    expect(cards[0].textContent).toContain('CA$60.00 held');
    expect(cards[2].querySelector('button').textContent).toContain('Approve sale');
  });
});

describe('settling a sale by hand', () => {
  it('counts the whole sale when the author sent the money', async () => {
    expect(settling.markArtistTransferReceived(1)).toBe(true);
    await app.settle();
    expect(state().artistTransfers.map((t) => t.num)).toEqual(['A-2']);
    expect(sale('A-1')).toMatchObject({ artistPending: false, notes: 'Transfer received' });
    expect(state().revenue).toBe(60);
    expect(state().artistPayouts).toEqual([]);
    expect(app.toast()).toContain('CA$60.00 added to revenue');
    expect(app.cloud.lastSave(BOOK).state.artistTransfers).toHaveLength(1);
  });

  it('settles the sale its sheet id names, not the first row with the same number', () => {
    state().hist = [row('A-1', { sheetsId: 'other' }), row('A-1', { sheetsId: 'mine' })];
    state().artistTransfers = [held(1, 'A-1', { sheetsId: 'mine' })];
    settling.markArtistTransferReceived(1);
    expect(state().hist.map((h) => h.artistPending)).toEqual([true, false]);
  });

  it('records the share the author kept as paid, and says the rest was received', async () => {
    app.main.BOOKS[BOOK].profitTiers = [{ label: 'All', revenueUpTo: null, artistPct: 25 }];
    try {
      const done = settling.settleArtistTransferKeepShare(1);
      await app.answerConfirm(true);
      expect(await done).toBe(true);
      expect(state().revenue).toBe(60);
      expect(state().artistPayouts).toMatchObject([{ amount: 15, method: 'Kept from direct sale', sourceNum: 'A-1' }]);
      expect(app.toast()).toBe('✓ Settled — artist kept CA$15.00; your CA$45.00 cut received');

      await settling.settleArtistTransferKeepAll(2, { asked: true });
      expect(state().revenue).toBe(120);
      // The forgiven cut is kept beside the payout, never counted as paid to them.
      expect(state().artistPayouts[1]).toMatchObject({ amount: 15, forgivenCut: 45, sourceNum: 'A-2' });
      expect(state().artistTransfers).toEqual([]);
    } finally { delete app.main.BOOKS[BOOK].profitTiers; }
  });

  it('changes nothing when the answer is no, the price is missing or the sale is gone', async () => {
    const before = () => JSON.stringify([state().hist, state().artistPayouts, state().revenue]);
    const start = before();
    const done = settling.settleArtistTransferKeepShare(1);
    await app.answerConfirm(false);
    expect(await done).toBeUndefined();
    Object.assign(state().artistTransfers[0], { total: undefined, price: undefined });
    expect(settling.markArtistTransferReceived(1)).toBe(false);
    expect(app.toast()).toContain('no amount saved');
    state().artistTransfers[1].num = 'gone';
    await settling.settleArtistTransferKeepAll(2, { asked: true });
    expect(app.toast()).toContain('isn’t in the history');
    expect(before()).toBe(start);
    expect(state().artistTransfers).toHaveLength(2);
  });
});

describe('an author paying through Stripe', () => {
  it('settles exactly the sales the link named, once', () => {
    expect(settling.settleArtistTransfersFromStripe(pays())).toMatchObject({ settled: 2, total: 120, extra: 0 });
    expect(state().revenue).toBe(120);
    expect(state().transferReceipts[0]).toMatchObject({ amount: 120, count: 2, chargeId: 'ch_1' });
    expect(sale('A-1').notes).toBe('Transfer received via Stripe (ch_1)');
    expect(settling.settleArtistTransfersFromStripe(pays())).toBeNull();
  });

  it('settles nothing when the money is short or in another currency, and reports what was extra', () => {
    expect(settling.settleArtistTransfersFromStripe(pays({ amount: 119 }))).toMatchObject({ settled: 0, problem: 'short' });
    expect(settling.settleArtistTransfersFromStripe(pays({ currency: 'USD' }))).toMatchObject({ settled: 0, problem: 'currency' });
    expect(state().artistTransfers).toHaveLength(2);
    expect(settling.settleArtistTransfersFromStripe(pays({ metadata: { transfer_book: BOOK, transfer_id: '1' } }))).toMatchObject({ settled: 1, extra: 60 });
    expect(state().artistTransfers.map((t) => t.num)).toEqual(['A-2']);
  });
});

describe('the links an author pays through', () => {
  it('offers a link only while it asks for exactly what is due', () => {
    const [one, two] = state().artistTransfers;
    expect(links.transferPayUrl(one)).toBe('https://buy.stripe.com/1');
    expect(links.transferPayUrl({ ...one, total: 75 })).toBe('');
    state().transferBundle = { key: '1,2', ids: [1, 2], amount: 120, url: 'https://buy.stripe.com/all', v: 2 };
    expect(links.transferBundleFor(state())).toMatchObject({ amount: 120, count: 2 });
    state().artistTransfers = [one, { ...two, total: 75 }];
    expect(links.transferBundleFor(state())).toBeNull();
  });
});

describe('approving a sale from its card', () => {
  it('asks first, then approves that sale', async () => {
    w.authorSubmissions[BOOK] = { sales: { k1: { data: { num: 'A-9', qty: 2, price: 30, directToArtist: true } } } };
    const approve = vi.spyOn(w, 'approveSubmission').mockResolvedValue(undefined);
    try {
      let done = money.approvePendingTransferSale('k1');
      await app.answerConfirm(false);
      await done;
      expect(approve).not.toHaveBeenCalled();
      done = money.approvePendingTransferSale('k1');
      await app.answerConfirm(true);
      await done;
      expect(approve).toHaveBeenCalledWith('sales', 'k1');
      await money.approvePendingTransferSale('nope');
      expect(app.toast()).toContain('already handled');
    } finally { approve.mockRestore(); }
  });
});

describe('the thank-you', () => {
  it('thanks the author once for a payment the publisher received', () => {
    Object.assign(state(), { artistTransfers: [], hist: [], transferReceipts: [{ at: Date.now(), amount: 120, count: 2, chargeId: 'ch_thanks' }] });
    asAuthor();
    money.renderArtistTransfers();
    expect(el('apb-amount').textContent).toBe('All paid — thank you!');
    expect(el('thanks-riso').querySelector('.thanks-sum').textContent).toBe('CA$120.00');
    expect(el('thanks-riso-body').textContent).toContain('payment for 2 sales');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(el('thanks-riso')).toBeNull();
    money.renderArtistTransfers();
    expect(el('thanks-riso')).toBeNull();
  });
});
