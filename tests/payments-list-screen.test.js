// The Payments page, run in the real app against a stand-in for Stripe: what
// each payment is taken for, recording it once and only once, setting it aside,
// Undo, the search, and the Stripe key row.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';

let app;
let charges;
let asked;
let refuse;

const $ = (id) => document.getElementById(id);
const all = (sel, root = document) => [...root.querySelectorAll(sel)];
const text = (el) => (el?.textContent || '').replace(/\s+/g, ' ').trim();
const hist = (book) => app.main.states[book].hist;
const live = (book) => hist(book).filter((h) => !h.voided);
const row = (id) => document.querySelector(`#recon-needs [data-recon-id="${id}"]`);
const doneRow = (id) => document.querySelector(`#recon-matched [data-recon-id="${id}"]`);
const type = (el, value, event = 'input') => { el.value = value; el.dispatchEvent(new Event(event, { bubbles: true })); };
const press = async (el) => { el.click(); await app.settle(); };
const byText = (root, label) => all('button', root).find((b) => text(b) === label);

/** A charge as Stripe sends it: minor units, seconds, the intent expanded. */
const charge = (id, amount, over = {}) => ({
  id, amount: Math.round(amount * 100), currency: 'cad', created: Math.floor(Date.now() / 1000) - 60, status: 'succeeded', paid: true,
  billing_details: { name: `Buyer ${id}`, email: `${id}@example.com` }, metadata: {}, ...over,
});

async function sync(...list) {
  charges = list;
  await app.window.reconcileSync();
  await app.settle();
}

beforeAll(async () => {
  app = await loadApp({ books: [
    makeBook({ id: 'bk', title: 'Harbour Lights', listPrice: 40 }), makeBook({ id: 'other', title: 'Night Walks', listPrice: 25 }),
    makeBook({ id: 'twin', title: 'Tide Tables', listPrice: 25 }),
  ] });
}, 30000);

beforeEach(async () => {
  for (const id of ['bk', 'other', 'twin']) await app.resetBook(id, { hist: [], invoices: [] });
  localStorage.removeItem('lm-stripe-reconcile');
  app.main.TAX_CENTER.settings = { stripeKey: 'rk_test_abcd1234' };
  for (const k of Object.keys(app.main.TAX_CENTER)) if (/^stripe/i.test(k)) delete app.main.TAX_CENTER[k];
  asked = [];
  refuse = null;
  vi.stubGlobal('fetch', vi.fn(async (url, req) => {
    if (!String(url).startsWith('https://api.stripe.com/v1/charges')) throw new Error('network disabled in tests');
    asked.push({ url: new URL(url), auth: req?.headers?.Authorization });
    if (refuse) return { ok: false, status: 403, json: async () => ({ error: { message: refuse } }) };
    return { ok: true, status: 200, json: async () => ({ data: charges, has_more: false }) };
  }));
  app.window.switchTab('reconcile');
  $('stripe-sale-auto-cb').checked = false;
  app.window.toggleStripeSaleAuto();
  app.window.reconClearFilters();
});

describe('what each payment is taken for', () => {
  it('puts payments it can place in one pile, one Confirm each, and the rest under "Needs a book"', async () => {
    await sync(charge('ch_tag', 40, { metadata: { book_id: 'bk' } }), charge('ch_price', 40, { created: 1700000000 }), charge('ch_which', 25));
    expect(asked[0].auth).toBe('Bearer rk_test_abcd1234');
    expect(text($('recon-sec-ready'))).toBe('Worked out by the app · 2 to confirm');
    expect(text($('recon-sec-need'))).toBe('Needs a book · 1 waiting');
    expect(text(row('ch_tag'))).toContain('Payment link');
    expect(text(row('ch_price'))).toContain('Price match');
    // Two books cost 25, so nothing is picked, both are offered first, and it can't be recorded yet.
    expect($('recon-book-ch_which').value).toBe('');
    expect(all('optgroup', $('recon-book-ch_which'))[0].textContent).toMatch(/Night Walks.*Tide Tables/);
    expect($('recon-rec-ch_which').disabled).toBe(true);
    expect($('recon-hint-ch_which').hidden).toBe(false);
  });

  it('keeps website, refunded, author and already logged payments out of the way, under Done', async () => {
    const today = new Date().toISOString().slice(0, 10);
    await app.resetBook('twin', { hist: [{ id: 1, num: 'A1', qty: 1, price: 31, date: today, chan: 'Website', payment: { currency: 'CAD', amount: 31 } }] });
    await sync(
      charge('ch_back', 40, { refunded: true, amount_refunded: 4000 }),
      charge('ch_author', 12, { metadata: { kind: 'artist_transfer', transfer_num: 'S-9' } }),
      charge('ch_typed', 31),
      charge('ch_failed', 40, { status: 'failed' }),
    );
    expect(text($('recon-needs'))).toBe('All caught up — every payment is sorted.');
    expect(text(doneRow('ch_back'))).toContain('Refunded in Stripe — no stock to deduct.');
    expect(text(doneRow('ch_author'))).toContain('Author transfer');
    expect(text(doneRow('ch_typed'))).toContain('Likely logged');
    expect(doneRow('ch_failed')).toBeNull();
    expect(live('bk')).toEqual([]);
  });

  it('sends a payment naming an unpaid invoice to that invoice, never to a new sale', async () => {
    await app.resetBook('other', { hist: [], invoices: [{ id: 'i1', num: 'INV-2026-7', status: 'sent', date: '2026-11-01', storeName: 'Quay Books', currency: 'CA$', total: 60, subtotal: 60, items: [] }] });
    await sync(charge('ch_inv', 60, { description: 'Invoice INV-2026-7' }), charge('ch_lost', 60, { description: 'Invoice INV-2026-99' }));
    expect(text(row('ch_lost'))).toContain('invoice INV-2026-99 isn’t in this app');
    expect(row('ch_inv').querySelector('select')).toBeNull();
    await press(byText(row('ch_inv'), 'Open invoice INV-2026-7'));
    expect($('tab-consignment').classList.contains('active')).toBe(true);
  });

  it('never picks a part-refunded or disputed payment for her', async () => {
    await sync(charge('ch_part', 40, { amount_refunded: 500, metadata: { book_id: 'bk' } }), charge('ch_fight', 40, { disputed: true, metadata: { book_id: 'bk' } }));
    expect($('recon-sec-ready')).toBeNull();
    expect(text(row('ch_part'))).toContain('Part refunded');
    expect(text(row('ch_fight'))).toContain('Disputed');
  });
});

describe('recording', () => {
  it('Confirm records that one payment as the line shows it', async () => {
    await sync(charge('ch_two', 80, { metadata: { book_id: 'bk' } }), charge('ch_other', 40, { metadata: { book_id: 'bk' } }));
    const line = row('ch_two');
    await press(byText(line, 'Confirm'));
    expect(line.open).toBe(false);
    expect(live('bk')).toHaveLength(1);
    expect(live('bk')[0]).toMatchObject({ qty: 2, price: 40, sheetsId: 'stripe-ch_two', shipEmail: 'ch_two@example.com' });
    expect(app.main.states.bk.stock).toBe(98);
    expect(app.toast()).toBe('✓ Logged 2× Harbour Lights → stock 98');
    expect(text($('recon-needs'))).toContain('✓ Confirmed');
    expect(app.cloud.lastSave('bk').state.hist[0].sheetsId).toBe('stripe-ch_two');
  });

  it('Confirm all asks once, records each payment once, and says no more the second time', async () => {
    await sync(charge('ch_a', 40, { metadata: { book_id: 'bk' } }), charge('ch_b', 25, { metadata: { book_id: 'other' } }));
    byText($('recon-needs'), 'Confirm all 2').click();
    await vi.waitFor(() => expect(text($('m-confirm'))).toContain('Record 2 sales?'));
    await app.answerConfirm(false);
    expect(live('bk')).toEqual([]);
    byText($('recon-needs'), 'Confirm all 2').click();
    await app.answerConfirm(true);
    await vi.waitFor(() => expect(live('other')).toHaveLength(1));
    expect(live('bk')).toHaveLength(1);
    await sync(...charges);
    expect($('recon-sec-ready')).toBeNull();
    expect(text(doneRow('ch_a'))).toContain('Recorded against Harbour Lights.');
    expect(live('bk')).toHaveLength(1);
  });

  it('records the book, copies and order number she picked, and remembers the book for next time', async () => {
    await sync(charge('ch_pick', 50, { description: 'market stall' }));
    type($('recon-book-ch_pick'), 'twin', 'change');
    await app.settle();
    expect($('recon-hint-ch_pick').hidden).toBe(true);
    expect($('recon-qty-ch_pick').value).toBe('2');
    $('recon-num-ch_pick').value = 'FAIR-1';
    await press($('recon-rec-ch_pick'));
    expect(live('twin')[0]).toMatchObject({ qty: 2, price: 25, num: 'FAIR-1' });
    await sync(...charges, charge('ch_next', 50, { description: 'market stall' }));
    expect(text(row('ch_next'))).toContain('Tide Tables');
    expect(text(row('ch_next'))).toContain('Picked before');
  });

  it('converts another currency at the rate she types, and keeps what was really paid', async () => {
    await sync(charge('ch_eur', 40, { currency: 'eur' }));
    type($('recon-book-ch_eur'), 'bk', 'change');
    await vi.waitFor(() => expect(text($('recon-fx-ch_eur'))).toMatch(/Couldn’t get the exchange rate/), { timeout: 5000 });
    await press($('recon-rec-ch_eur'));
    expect(app.toast()).toBe('Enter how much CAD equals 1 EUR');
    expect(live('bk')).toEqual([]);
    type($('recon-rate-ch_eur'), '1.5');
    await vi.waitFor(() => expect(text($('recon-fx-ch_eur'))).toContain('Your exchange rate'));
    await press($('recon-rec-ch_eur'));
    expect(live('bk')[0].payment).toMatchObject({ currency: 'EUR', amount: 40, rate: 1.5, convertedTotal: 60, ref: 'ch_eur', rateSource: 'manual' });
  });

  it('refuses a payment that was recorded behind the list’s back', async () => {
    await sync(charge('ch_race', 40, { metadata: { book_id: 'bk' } }));
    hist('bk').push({ id: 7, qty: 1, price: 40, date: '2026-12-01', sheetsId: 'stripe-ch_race' });
    app.window.reconcileRecordSale('ch_race');
    expect(app.toast()).toBe('This payment is already in your order history');
    expect(hist('bk')).toHaveLength(1);
    expect(row('ch_race')).toBeNull();
  });
});

describe('setting aside and Undo', () => {
  it('Dismiss sets a payment aside on every device, and Undo brings it back with no question', async () => {
    await sync(charge('ch_gift', 7));
    await press(byText(row('ch_gift'), 'Dismiss'));
    expect(row('ch_gift')).toBeNull();
    expect(text(doneRow('ch_gift'))).toContain('Not a book sale');
    // A device with an empty memory still knows, through the shared Tax Centre.
    localStorage.removeItem('lm-stripe-reconcile');
    app.window.renderReconcile();
    expect(row('ch_gift')).toBeNull();
    await press(byText(doneRow('ch_gift'), 'Undo'));
    expect(row('ch_gift')).not.toBeNull();
  });

  it('Undo voids the sale, puts the copies back, and lets it be recorded against the right book', async () => {
    await sync(charge('ch_wrong', 40, { metadata: { book_id: 'bk' } }));
    await press(byText(row('ch_wrong'), 'Confirm'));
    await sync(...charges);
    byText(doneRow('ch_wrong'), 'Undo').click();
    await app.answerConfirm(true);
    await vi.waitFor(() => expect(hist('bk')[0].voided).toBeTruthy());
    expect(app.main.states.bk.stock).toBe(100);
    type($('recon-book-ch_wrong'), 'twin', 'change');
    await app.settle();
    await press($('recon-rec-ch_wrong'));
    expect(live('twin')[0]).toMatchObject({ qty: 1, sheetsId: 'stripe-ch_wrong-r1' });
    expect(live('bk')).toEqual([]);
  });
});

describe('the page around the list', () => {
  it('keeps the book, copies, paid, currency and rate in one row, with the look left to the stylesheet', async () => {
    await sync(charge('ch_card', 7), charge('ch_line', 40, { metadata: { book_id: 'bk' } }));
    expect(all('.sp-fields label', row('ch_card')).map(text)).toEqual(['Book', 'Qty', 'Paid', 'Currency', 'Rate']);
    expect(row('ch_card').querySelector('details.sp-order input').id).toBe('recon-num-ch_card');
    expect(all('#recon-needs [style]')).toEqual([]);
    await press(byText(row('ch_card'), 'Dismiss'));
    // The phone turns this table into cards by the id of its body.
    expect($('recon-matched-body').contains(doneRow('ch_card'))).toBe(true);
  });

  it('opens the payment methods on a wide screen once, then leaves them as she put them', () => {
    const fold = $('pm-settings');
    delete fold.dataset.foldInit;
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    app.window.renderReconcile();
    expect(fold.open).toBe(true);
    fold.open = false;
    app.window.renderReconcile();
    expect(fold.open).toBe(false);
  });

  it('offers the search for a long list only, and finds a payment by name or amount', async () => {
    const many = Array.from({ length: 7 }, (_, i) => charge(`ch_${i}`, 3 + i));
    await sync(...many.slice(0, 6));
    expect($('recon-toolbar').style.display).toBe('none');
    await sync(...many);
    expect($('recon-toolbar').style.display).toBe('');
    type($('recon-search'), 'buyer ch_4');
    expect(all('#recon-needs .sp-need').map((el) => el.dataset.reconId)).toEqual(['ch_4']);
    type($('recon-search'), 'nobody');
    await press(byText($('recon-needs'), 'Clear search'));
    expect($('recon-search').value).toBe('');
    expect(all('#recon-needs .sp-need')).toHaveLength(7);
  });

  it('shows the saved key by its last four, and Change opens an empty field that Cancel closes', () => {
    app.window.renderReconcile();
    expect(text($('recon-keyrow'))).toContain('••••1234');
    expect($('recon-keyrow').innerHTML).not.toContain('rk_test_abcd1234');
    byText($('recon-keyrow'), 'Change').click();
    expect($('recon-key').value).toBe('');
    byText($('recon-keyrow'), 'Cancel').click();
    expect($('recon-key')).toBeNull();
  });

  it('a new key is used and kept', async () => {
    byText($('recon-keyrow'), 'Change').click();
    $('recon-key').value = 'rk_test_new9999';
    await sync(charge('ch_k', 7));
    expect(asked[0].auth).toBe('Bearer rk_test_new9999');
    expect(app.main.TAX_CENTER.settings.stripeKey).toBe('rk_test_new9999');
    expect(text($('recon-keyrow'))).toContain('••••9999');
  });

  it('says in plain words what a key without permission needs, and leaves the list alone', async () => {
    await sync(charge('ch_stay', 7));
    refuse = 'The provided key does not have the required permission rak_charge_read';
    await app.window.reconcileSync();
    expect(text($('recon-status'))).toMatch(/missing a read scope/);
    expect(row('ch_stay')).not.toBeNull();
    expect($('recon-sync-btn').disabled).toBe(false);
  });

  it('arrow keys move between Payments and Stripe fees', () => {
    $('btn-stripetab-payments').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect($('btn-stripetab-fees').getAttribute('aria-selected')).toBe('true');
    expect($('stripe-sec-payments').style.display).toBe('none');
    app.window.switchStripeSubTab('payments');
    expect($('stripe-sec-payments').style.display).toBe('');
  });
});
