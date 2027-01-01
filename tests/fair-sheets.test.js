import { describe, it, expect, vi } from 'vitest';

const makeLink = vi.fn(async () => 'https://buy.example/new');
let key = '';
vi.mock('../src/lib/toast.js', () => ({ showToast: vi.fn() }));
vi.mock('../src/features/stripe-payments.js', () => ({ getReconStripeKey: () => key }));
vi.mock('../src/features/stripe-links.js', () => ({ createStripePaymentLinkForAmount: (...a) => makeLink(...a) }));
vi.mock('../src/features/pos.js', () => ({
  codeToSymbol: (c) => ({ CAD: 'CA$', EUR: '€' }[c] || c), convertCurrency: (n, a, b) => (a === b ? n : n * 1.5), currencyToCode: (c) => c || 'CAD', posFormat: (n, c) => `${{ CAD: 'CA$', EUR: '€' }[c] || c}${n.toFixed(2)}`,
}));
const { packingListHtml, payCodeCards, payCodesHtml, priceSignHtml, signPrice, tallySheetHtml } = await import('../src/features/fair-kit.js');

const linked = { id: 'a', title: 'Salt & Tide', author: 'R. Vane', currency: 'CAD', listPrice: 24, stripeLink: 'https://buy.example/a' };
const bare = { id: 'b', title: 'Chapbook', currency: 'CAD', listPrice: 12 };
const cards = (books, over = {}) => payCodeCards({ books: books.map((b) => ({ id: b.id, book: b, price: b.price || null })), currency: 'CAD', currencies: ['CAD'], links: {}, ...over });

describe('the sheets a stall needs', () => {
  const line = { title: '<b>Salt</b>', author: 'R. Vane', qty: 4, priceText: 'CA$20' };

  it('escapes every title', () => {
    for (const html of [packingListHtml({ name: '<i>', books: [line] }), priceSignHtml({ name: '<i>', books: [line] }), tallySheetHtml({ name: '<i>', books: [line] })]) {
      expect(html).toContain('&lt;b&gt;Salt');
      expect(html).not.toContain('<b>Salt</b>');
      expect(html).not.toContain('<i>');
    }
  });

  it('leaves the event and date blank for a pen when they are not known', () => {
    expect(tallySheetHtml({ books: [line] })).toMatch(/Date:<\/span><span class="value">&nbsp;/);
    expect(tallySheetHtml({ start: '2027-01-15', end: '2027-01-17', books: [line] })).toContain('15 to 17 January 2027');
  });

  it('writes whole prices without cents', () => {
    expect(signPrice(20, 'CAD')).toBe('CA$20');
    expect(signPrice(19.5, 'CAD')).toBe('CA$19.50');
    expect(signPrice(0, 'CAD')).toBe('');
  });
});

describe('pay by phone codes', () => {
  it('makes a card for a book with a link and names the one without', async () => {
    key = '';
    const { cards: made, without } = await cards([linked, bare]);
    expect(made).toHaveLength(1);
    expect(without).toEqual(['Chapbook']);
    expect(payCodesHtml({ cards: made })).toContain('Salt &amp; Tide');
  });

  it('says so when the code can only charge the list price', async () => {
    key = '';
    expect((await cards([{ ...linked, price: 20 }])).listPriced).toEqual(['Salt & Tide']);
  });

  it('makes a door-price link once and uses it again next time', async () => {
    key = 'rk_test';
    makeLink.mockClear();
    const first = await cards([{ ...linked, price: 20 }]);
    expect(first.madeLinks.a).toEqual({ price: 20, currency: 'CAD', url: 'https://buy.example/new' });
    await cards([{ ...linked, price: 20 }], { links: first.madeLinks });
    expect(makeLink).toHaveBeenCalledTimes(1);
    // A changed price must never reuse the old link.
    await cards([{ ...linked, price: 22 }], { links: first.madeLinks });
    expect(makeLink).toHaveBeenCalledTimes(2);
  });
});
