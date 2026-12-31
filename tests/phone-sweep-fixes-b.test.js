import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Phone round 4 sweep B: shipping header and search, Open Call settings headers,
// the Tax Centre batch button, the author view's top gap and bottom clearance,
// the import preview, the payment QR buttons and the payment-link hint.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
import { readStyles } from './helpers/styles.js';
const read = (p) => readFileSync(path.join(__dirname, '..', p), 'utf8');
const html = read('index.html');
const phone = readStyles();
const opencallJs = read('src/features/opencall.js');
const shippingJs = read('src/features/shipping.js');

const SECTION = '/* ─── SWEEP FIXES B (round 4) ─── */';

describe('sweep B phone section', () => {
  it('uses no raw colour values in the new section', () => {
    const section = phone.slice(phone.indexOf(SECTION));
    expect(section).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(section).not.toMatch(/\brgba?\(/);
  });

  it('keeps the shipping header stacked and the sync button at full label height', () => {
    expect(phone).toMatch(/#ship-analysis-hub \.shipping-pnl-header > div:last-child \{[^}]*align-items: stretch/);
    expect(phone).toMatch(/#ship-bc-sync-btn \{[^}]*height: auto !important/);
    expect(shippingJs).toContain('id="ship-bc-sync-btn"');
    expect(shippingJs).toContain('Sync Big Cartel Shipping');
  });

  it('lets the shipping order search take the row so its placeholder is not cut off', () => {
    expect(phone).toMatch(/#ship-analysis-hub \.pill-search-input \{ width: 100%/);
    expect(shippingJs).toContain('placeholder="Order #, name..."');
  });

  it('shortens the contributor search placeholder', () => {
    expect(opencallJs).toContain('placeholder="Search contributors"');
    expect(opencallJs).not.toContain('Search name, email, credit, photo, notes');
  });

  it('shortens the Duties option label without touching its value', () => {
    // Round 4 (#40) shortened this further to 'Auto'; the helper text under the select explains DDP and DDU.
    expect(html).toContain('<option value="auto">Auto</option>');
    expect(html).not.toContain('Auto — DDP to the US, DDU elsewhere');
    expect(html).not.toContain('Auto (DDP US, DDU elsewhere)');
    expect(html).toContain('<select id="sp-incoterm" onchange="onShippoIncotermChange()">');
  });
});
