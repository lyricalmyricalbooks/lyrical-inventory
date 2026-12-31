import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';
import { readStyles } from './helpers/styles.js';

// The phone Consignment screen: Stores, Invoices and Ledger take turns under a
// tab row, store cards fold their secondary actions, invoices get a full-width
// action row, and the ledger's filters fold behind a counted button. Desktop
// keeps all three sections on the page. String checks pin the markup and the
// CSS; the jsdom check drives the section handler through the real app.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');
const html = read('index.html');
const phone = readStyles();

/** The per-book Consignment tab, sliced out of index.html by its panel id. */
function consignmentPanel() {
  const start = html.indexOf('<div class="tab-panel" id="tab-consignment"');
  const end = html.indexOf('<!-- HISTORY -->', start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

describe('the section tab row', () => {
  it('is a tablist with three tabs, one per section', () => {
    const panel = consignmentPanel();
    expect(panel).toMatch(/<div class="con-section-tabs" id="con-section-tabs" role="tablist"/);
    expect(panel.match(/role="tab"/g) || []).toHaveLength(3);
    for (const name of ['stores', 'invoices', 'ledger']) {
      expect(panel).toMatch(new RegExp(`role="tab"[^>]*data-con-tab="${name}"`));
    }
  });

  it('wires each tab to the section it shows, and marks exactly one selected', () => {
    const panel = consignmentPanel();
    expect(panel).toMatch(/data-con-tab="stores"[^>]*aria-controls="con-sec-stores"/);
    expect(panel).toMatch(/data-con-tab="invoices"[^>]*aria-controls="invoices-section"/);
    expect(panel).toMatch(/data-con-tab="ledger"[^>]*aria-controls="con-sec-ledger"/);
    expect(panel.match(/aria-selected="true"/g) || []).toHaveLength(1);
    expect(panel).toMatch(/id="con-tab-stores"[^>]*aria-selected="true"/);
  });

  it('starts the Invoices tab hidden, as its section is until renderInvoices shows it', () => {
    expect(consignmentPanel()).toMatch(/id="con-tab-invoices"[^>]*\shidden>/);
  });

  it('gives each section its id and data-con-section value', () => {
    const panel = consignmentPanel();
    expect(panel).toMatch(/<div class="overview-section" id="con-sec-stores" data-con-section="stores">/);
    expect(panel).toMatch(/<div class="overview-section" data-con-section="invoices" id="invoices-section"/);
    expect(panel).toMatch(/<div class="overview-section" id="con-sec-ledger" data-con-section="ledger">/);
  });

  it('defaults the panel to the Stores section', () => {
    expect(consignmentPanel()).toMatch(/id="tab-consignment" data-con-active="stores"/);
  });

  it('keeps the tab row out of the desktop layout', () => {
    // The phone block is the only place the row is shown.
    expect(phone.indexOf('#tab-consignment .con-section-tabs {')).toBeGreaterThan(phone.indexOf('CONSIGNMENT ON A PHONE'));
  });
});

describe('the section handler, driven through the real app', () => {
  let app;
  beforeAll(async () => {
    const book = makeBook({ id: 'consign-phone', currency: 'CA$' });
    app = await loadApp({ books: [book] });
    app.window.switchBook('consign-phone');
  }, 30000);

  it('moves the panel to the chosen section, marks its tab selected and remembers it', () => {
    const panel = document.getElementById('tab-consignment');
    app.window.setConSection('ledger');
    expect(panel.dataset.conActive).toBe('ledger');
    expect(document.getElementById('con-tab-ledger').getAttribute('aria-selected')).toBe('true');
    expect(document.getElementById('con-tab-stores').getAttribute('aria-selected')).toBe('false');
    expect(app.window.sessionStorage.getItem('lm-con-section')).toBe('ledger');
  });

  it('falls back to Stores for a section name it does not know', () => {
    app.window.setConSection('nonsense');
    expect(document.getElementById('tab-consignment').dataset.conActive).toBe('stores');
  });
});
