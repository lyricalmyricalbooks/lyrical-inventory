import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

// Payments screen (#tab-reconcile) on a phone: the worklist first, settings
// folded away. What the list itself draws and does is in
// payments-list-screen.test.js.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(__dirname, '..', p), 'utf8');
const html = read('index.html');
const main = read('src/main.js');
const layout = read('src/lib/phone-layout.js');

// The Payments panel, from its opening comment to the Customers panel.
const panel = html.slice(html.indexOf('id="tab-reconcile"'), html.indexOf('id="tab-customers"'));

describe('payment settings fold away', () => {
  test('key row, auto-record toggle, short codes and notify toggle sit in the open Payment settings card', () => {
    const open = panel.indexOf('<section class="sp-settings" id="recon-settings"');
    expect(open).toBeGreaterThan(-1);
    const block = panel.slice(open, panel.indexOf('id="pm-settings"', open));
    for (const id of ['recon-keyrow', 'stripe-sale-auto-wrap', 'stripe-sale-auto-cb', 'sale-codes-box', 'stripe-sale-codes', 'stripe-paid-notify-wrap', 'stripe-paid-notify-cb']) {
      expect(block).toContain(id);
    }
    expect(block).toMatch(/<h2 class="sp-settings-h" id="recon-settings-h">Payment settings<\/h2>/);
  });

  test('Accepted Payment Methods is its own fold and keeps its container id', () => {
    const open = panel.indexOf('<details class="recon-fold" id="pm-settings">');
    expect(open).toBeGreaterThan(-1);
    const block = panel.slice(open, panel.indexOf('</details>', open));
    expect(block).toMatch(/<summary>Accepted payment methods<\/summary>/);
    expect(block).toContain('id="payment-methods-config-container"');
    expect(block).toContain('id="pm-global-list"');
  });
});

describe('reconciled payments render as record cards', () => {
  test('RECORDS maps recon-matched-body: Customer leads, Date/Amount/Status/Undo summarised', () => {
    expect(layout).toMatch(/'recon-matched-body': \{ lead: 2, summary: \[0, 1, 3, 4\] \}/);
  });

  test('the record observer watches the whole body, so a table rendered later is enhanced', () => {
    expect(layout).toMatch(/observer\.observe\(root, \{ childList: true, subtree: true \}\);/);
    expect(main).toMatch(/initPhoneLayouts\(document\.body\);/);
  });
});

describe('card and summary markup', () => {
  test('there is no four-figure summary card over the list any more', () => {
    expect(panel).not.toContain('id="recon-summary"');
    expect(main).not.toContain('recon-stats');
  });
});

describe('phone layout rules', () => {
  test('the panel wraps its content in .recon-layout', () => {
    expect(panel).toMatch(/<div class="recon-layout">/);
  });
});

describe('one inbox instead of a toolbar of filters', () => {
  test('search is the only control left above the list', () => {
    const toolbar = panel.slice(panel.indexOf('id="recon-toolbar"'), panel.indexOf('</div>', panel.indexOf('id="recon-toolbar"')));
    expect(toolbar).toContain('id="recon-search"');
    for (const gone of ['recon-type', 'recon-sort', 'recon-group', 'recon-cur-chips', 'reconDismissAllShown']) {
      expect(panel).not.toContain(gone);
    }
  });

  test('the settings come after the list', () => {
    expect(panel.indexOf('id="recon-settings"')).toBeGreaterThan(panel.indexOf('id="recon-matched"'));
  });
});
