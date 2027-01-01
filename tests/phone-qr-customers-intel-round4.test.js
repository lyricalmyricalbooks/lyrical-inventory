// Phone round 4: the QR codes, Customers and Intelligence screens.
//   • QR codes: a book with no payment link gets one "Set payment link" action
//     (it opens the book editor) instead of an empty box and dead buttons.
//   • Customers: on phone the filter panel and the export buttons fold behind
//     toggles, closed by default; the filters keep working while closed.
//   • Intelligence: once the privacy note is acknowledged it collapses to one
//     line with a Details toggle.
// All phone rules sit in one @media (max-width: 768px) block at the end of
// src/styles/phone.css, under the round 4 heading.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { readScreen } from './helpers/features.js';
import { loadApp, makeBook } from './helpers/load-app.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(path.join(here, '..', rel), 'utf8');
const qrJs = read('src/features/payment-qr.js');
const customersJs = read('src/features/customers.js');
const intelJs = readScreen('intel');
const indexHtml = read('index.html');

describe('QR codes: a book without a payment link', () => {
  const render = qrJs.match(/function renderAllQRCodes\(\)[\s\S]*?\n\}\n/)[0];

  it('offers one "Set payment link" action that opens the book editor', () => {
    expect(render).toMatch(/addEventListener\('click', \(\) => window\.openEditBookModal\(book\.id\)\)/);
    expect(render).toMatch(/>Set payment link<\/button>/);
    expect(render).toMatch(/qr-card-empty-note/);
    expect(render).not.toMatch(/No Stripe link set/);
  });

  it('renders no QR plate and no disabled action buttons when there is no link', () => {
    const noLink = render.indexOf('if (!url) {');
    const plate = render.indexOf("qrWrap.className = 'qr-frame'");
    expect(noLink).toBeGreaterThan(-1);
    expect(plate).toBeGreaterThan(noLink);
    expect(render).not.toMatch(/\$\{url \? '' : 'disabled'\}/);
  });
});

describe('Customers: filters and exports fold on phone', () => {
  it('folds the filters behind a toggle and the exports into the More menu', () => {
    expect(indexHtml).toMatch(/class="cust-fold cust-filter-fold"[\s\S]*id="cust-filter-toggle"[\s\S]*aria-expanded="false"[\s\S]*class="cust-filter-grid"/);
    expect(indexHtml).toMatch(/id="cust-more-menu"[\s\S]*data-action='\["copyCustomerEmails"\]'/);
    // Existing ids and handlers survive the move.
    for (const keep of ['id="cust-search"', `data-on-input='["filterCustomers","$value"]'`, 'id="cust-body"', `data-action='["exportCustomersCSV"]'`, `data-action='["emailCustomerSegment"]'`]) {
      expect(indexHtml).toContain(keep);
    }
  });

  it('labels the filter toggle with the number of active filters', () => {
    expect(customersJs).toMatch(/function _renderCustFilterToggle\(activeCount\)/);
    expect(customersJs).toMatch(/`Filter · \$\{n\} active`/);
    expect(customersJs).toMatch(/_renderCustFilterToggle\(activeFilters\.length\);/);
  });

  it('toggles a fold through a class, keeping its contents in the DOM', () => {
    expect(customersJs).toMatch(/function toggleCustFold\(btn\)/);
    expect(customersJs).toMatch(/fold\.classList\.toggle\('is-open', open\)/);
    expect(customersJs).toMatch(/btn\.setAttribute\('aria-expanded', String\(open\)\)/);
  });
});

describe('Intelligence: the acknowledged privacy note becomes one line', () => {
  it('adds a one-line summary with a Details toggle beside the full card', () => {
    expect(indexHtml).toMatch(/id="intel-privacy-line"[^>]*hidden/);
    expect(indexHtml).toMatch(/Only chat sends figures to AI/);
    expect(indexHtml).toMatch(/id="intel-privacy-toggle"[^>]*data-action='\["toggleIntelPrivacyDetails"\]'/);
    expect(indexHtml).toContain('id="intel-disclosure"');
  });

  it('shows the line only after acknowledgement and keeps the card hidden until Details is opened', () => {
    expect(intelJs).toMatch(/const accepted = disclosureAccepted\(\);/);
    expect(intelJs).toMatch(/gate\.hidden = accepted && !intel\.intelPrivacyDetailsOpen;/);
    expect(intelJs).toMatch(/privacyLine\.hidden = !accepted;/);
    expect(intelJs).toMatch(/function toggleIntelPrivacyDetails\(\)/);
    expect(intelJs).toMatch(/intel\.intelPrivacyDetailsOpen = false;\s*\n\s*const gate/);
  });
});

describe('Customers filter keeps working with the fold closed (jsdom)', () => {
  let app;
  beforeAll(async () => {
    app = await loadApp({ books: [makeBook({ id: 'bk', listPrice: 40 })] });
  }, 30000);
  beforeEach(() => app.resetBook('bk', { hist: [], revenue: 0 }));

  it('closes the filter fold by default and counts active filters on its toggle', () => {
    const fold = document.querySelector('.cust-filter-fold');
    const toggle = document.getElementById('cust-filter-toggle');
    expect(fold).not.toBeNull();
    expect(fold.classList.contains('is-open')).toBe(false);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    window.setCustomerChannelFilter('Website');
    expect(toggle.textContent).toBe('Filter · 1 active');
    expect(fold.classList.contains('is-open')).toBe(false);

    window.setCustomerChannelFilter('');
    expect(toggle.textContent).toBe('Filter');
  });

  it('opens the fold on a toggle press and restores aria-expanded', () => {
    const fold = document.querySelector('.cust-filter-fold');
    const toggle = document.getElementById('cust-filter-toggle');
    window.toggleCustFold(toggle);
    expect(fold.classList.contains('is-open')).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    window.toggleCustFold(toggle);
    expect(fold.classList.contains('is-open')).toBe(false);
  });
});
