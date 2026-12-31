import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

// Resolved via __dirname rather than `new URL(..., import.meta.url)`: under the
// jsdom test environment the global URL is jsdom's, and node:fs / fileURLToPath
// reject a foreign URL object with "must be of scheme file". Matches how the
// rest of tests/ does it.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const html = readFileSync(path.join(__dirname, '../index.html'), 'utf8');

test('both summary plates share one treatment', () => {
  // Both the currency row and the itemised subtotal must actually wear it.
  expect(html).toMatch(/class="pos-checkout-plate pos-checkout-ccy"/);
  expect(html).toMatch(/id="pos-subtotal-lines" class="pos-checkout-plate pos-checkout-subtotal"/);
});

test('the checkout column carries no inline styling of its own', () => {
  const panel = html.match(/<div class="card pos-cart-panel"[\s\S]*?\n {6}<\/div>/);
  expect(panel).not.toBeNull();
  const body = panel[0];
  // The one exception is the sticky offset on the panel element itself.
  const inlineStyles = [...body.matchAll(/style="([^"]*)"/g)].map((m) => m[1]);
  expect(inlineStyles).toEqual(['position:sticky;top:88px;']);
  // Complete Sale reuses the house 44px hero CTA rather than a bespoke size.
  expect(body).toMatch(/class="btn gold lg pos-checkout-cta" id="pos-checkout-btn"/);
  // Four stages: rates, total, lines, pay.
  expect(body.match(/class="pos-checkout-stage"/g)).toHaveLength(4);
});

test('every element the POS renderer writes into survived the restyle', () => {
  for (const id of [
    'pos-fx-status', 'pos-currency', 'pos-total', 'pos-total-note',
    'pos-cart-items', 'pos-subtotal-lines', 'pos-payment-method',
    'pos-oversell-note', 'pos-checkout-btn', 'pos-sale-qr-btn',
  ]) {
    expect(html, `#${id} is written by renderPOS() and must stay in the markup`)
      .toMatch(new RegExp(`id="${id}"`));
  }
});
