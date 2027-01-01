// Making Stripe payment links: what is asked of Stripe, and the button in the book form.
import { beforeEach, describe, expect, it, vi } from 'vitest';

let key;
let calls;
const showToast = vi.fn();
vi.mock('../src/lib/toast.js', () => ({ showToast: (...a) => showToast(...a) }));
vi.mock('../src/features/stripe-payments.js', () => ({ getReconStripeKey: () => key }));
const { createStripePaymentLinkForAmount, createStripePaymentLinkForBook, generateBookStripeLink } = await import('../src/features/stripe-links.js');

const asked = (part) => Object.fromEntries(new URLSearchParams(calls.find(([url]) => url.includes(part))[1]));
const book = { id: 'tide', title: 'Salt & Tide', listPrice: 24.5, currency: 'CA$', isbn: '—' };

beforeEach(() => {
  key = 'rk_test_1';
  calls = [];
  showToast.mockClear();
  vi.stubGlobal('fetch', vi.fn(async (url, req) => {
    calls.push([String(url), String(req?.body || '')]);
    const out = String(url).includes('payment_links') ? { id: 'pl_1', url: 'https://buy.stripe.com/new' } : { id: 'price_1' };
    return { ok: true, status: 200, json: async () => out, text: async () => JSON.stringify(out) };
  }));
});

describe('a link for a book', () => {
  it('charges the list price and names the book, so the sale files itself', async () => {
    expect(await createStripePaymentLinkForBook(book)).toBe('https://buy.stripe.com/new');
    expect(asked('/prices')).toMatchObject({ unit_amount: '2450', currency: 'cad', 'product_data[name]': 'Salt & Tide', 'metadata[book_id]': 'tide', 'metadata[isbn]': '' });
    expect(asked('/payment_links')).toMatchObject({ 'line_items[0][price]': 'price_1', 'payment_intent_data[metadata][book_id]': 'tide' });
  });

  it('refuses without a usable key or price', async () => {
    await expect(createStripePaymentLinkForBook({ ...book, listPrice: 0.2 })).rejects.toThrow('too small');
    key = 'pk_live_1';
    await expect(createStripePaymentLinkForBook(book)).rejects.toThrow("doesn't look like");
    key = '';
    await expect(createStripePaymentLinkForBook(book)).rejects.toThrow('key not set');
    expect(calls).toHaveLength(0);
  });
});

describe('a link for an amount', () => {
  it('charges yen in whole yen, and sends the payer on afterwards', async () => {
    await createStripePaymentLinkForAmount({ amountMajor: 1200, currencyCode: 'JPY', description: 'Fair', metadata: { sale: 7 }, afterPaidUrl: 'https://stock.example/paid' });
    expect(asked('/prices')).toMatchObject({ unit_amount: '1200', currency: 'jpy', 'metadata[sale]': '7' });
    expect(asked('/payment_links')).toMatchObject({ 'after_completion[redirect][url]': 'https://stock.example/paid', 'payment_intent_data[metadata][sale]': '7' });
  });

  it('refuses nothing and next to nothing', async () => {
    await expect(createStripePaymentLinkForAmount({ amountMajor: 0 })).rejects.toThrow('amount is zero');
    await expect(createStripePaymentLinkForAmount({ amountMajor: 0.3 })).rejects.toThrow('too small');
    expect(calls).toHaveLength(0);
  });
});

describe('the button in the book form', () => {
  const $ = (id) => document.getElementById(id);
  const form = ({ title = 'Salt & Tide', price = '24.50' } = {}) => {
    document.body.innerHTML = '<input id="nb-title"><input id="nb-id" value="Salt Tide"><input id="nb-price"><input id="nb-cur" value="CA$"><input id="nb-isbn"><input id="nb-paylink"><button id="nb-gen-stripe-btn">⚡ Make the link</button>';
    $('nb-title').value = title;
    $('nb-price').value = price;
  };

  it('fills the link in and gives the button back', async () => {
    form();
    const done = generateBookStripeLink();
    expect($('nb-gen-stripe-btn').disabled).toBe(true);
    await done;
    expect($('nb-paylink').value).toBe('https://buy.stripe.com/new');
    expect(asked('/prices')['metadata[book_id]']).toBe('salt-tide');
    expect($('nb-gen-stripe-btn').disabled).toBe(false);
  });

  it('asks for a title and a price first', async () => {
    form({ title: '' });
    await generateBookStripeLink();
    form({ price: '' });
    await generateBookStripeLink();
    expect(showToast.mock.calls.map((c) => c[0])).toEqual(['Set a book ID and title first', 'Set a list price first']);
    expect(calls).toHaveLength(0);
  });

  it('says why when Stripe refuses, and keeps the old link', async () => {
    form();
    $('nb-paylink').value = 'https://buy.stripe.com/old';
    key = '';
    await generateBookStripeLink();
    expect(showToast.mock.calls[0][0]).toContain('key not set');
    expect($('nb-paylink').value).toBe('https://buy.stripe.com/old');
    expect($('nb-gen-stripe-btn').disabled).toBe(false);
  });
});
