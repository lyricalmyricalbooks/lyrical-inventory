import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readStyles } from './helpers/styles.js';

// Phone polish sweep (round 4): one assertion group per backlog item in
// docs/phone-redesign-round-3.md. Phone rules live in the POLISH SWEEP section
// at the end of phone.css, inside the 768px media query.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(__dirname, '..', p), 'utf8');
const html = read('index.html');
const css = readStyles();
const main = read('src/main.js');
// The Website orders queue moved out of main.js into its own feature module.
const websiteOrders = read('src/features/website-orders.js');
const opencall = read('src/features/opencall.js');
const websiteLink = read('src/features/website-link.js');

describe('Phone polish sweep (round 4)', () => {
  describe('#19 consignment store quick-select', () => {
    it('caps the quick-select row and says how many stores are left out', () => {
      expect(main).toMatch(/const STORE_QUICK_CHIP_LIMIT = 6;/);
      expect(main).toMatch(/allStores\.slice\(0, STORE_QUICK_CHIP_LIMIT\)/);
      expect(main).toMatch(/class="add-store-more" role="note">\+ \$\{hiddenCount\} more/);
    });

    it('shows In book as a grey status chip under the store name', () => {
      expect(main).toMatch(/<span class="chip-status gray sm">In book<\/span>/);
      expect(main).not.toMatch(/class="chip-badge">In book/);
    });

    it('keeps the stored store values and the dropdown unchanged', () => {
      expect(main).toMatch(/<option value="\$\{escapeHtml\(st\.name\)\}">/);
      expect(main).toMatch(/— Choose a store to auto-fill —/);
    });
  });

  describe('#23 add-book accent swatches', () => {
    it('keeps one swatch per colour: no second red and no second purple', () => {
      const block = html.slice(html.indexOf('id="nb-accent-swatches"'), html.indexOf('id="nb-accent"'));
      const hexes = [...block.matchAll(/data-accent="(#[0-9a-fA-F]{6})"/g)].map((m) => m[1].toLowerCase());
      expect(hexes).toEqual(['#e8402a', '#10b981', '#6366f1', '#f59e0b', '#0ea5e9', '#64748b']);
      expect(block).not.toMatch(/#f43f5e|#8b5cf6/i);
    });

    it('gives every swatch a visible name and shows the chosen one under the row', () => {
      expect(html).toMatch(/id="nb-accent-name" aria-live="polite">Poster red</);
      expect(main).toMatch(/nameEl\.textContent = matchedName \|\| 'Custom colour'/);
      expect(main).toMatch(/\(btn\.dataset\.accent \|\| ''\)\.toLowerCase\(\) === wanted/);
    });

    it('keeps the stored hex values valid for existing books', () => {
      expect(main).toMatch(/accent: \$\('nb-accent'\)\.value,/);
      expect(main).toMatch(/\$\('nb-accent'\)\.value = book\.accent \|\| '#E8402A';/);
    });
  });

  describe('#30 Big Cartel setup form', () => {
    it('uses a plain text placeholder instead of dots in the token box', () => {
      expect(html).toMatch(/id="bc-password" placeholder="Paste your token here"/);
      expect(html).not.toMatch(/id="bc-password" placeholder="••/);
    });

    it('explains where each value comes from under its field', () => {
      expect(html.match(/class="bc-field-hint"/g).length).toBe(3);
    });
  });

  describe('#31 Website status figures', () => {
    it('shortens the longest label', () => {
      expect(websiteLink).toMatch(/fact\('Website orders', /);
      expect(websiteLink).not.toMatch(/Website orders in your books/);
    });
  });

  describe('#32 Website Scan Gmail and Apply all', () => {
    it('leaves one Scan Gmail button on the screen', () => {
      const at = websiteOrders.indexOf('No orders found for this book');
      expect(at).toBeGreaterThan(-1);
      expect(websiteOrders.slice(at, at + 400)).not.toMatch(/fetchOrders\(\)/);
      expect(html).not.toMatch(/Ready to scan for new orders[\s\S]{0,400}fetchOrders\(\)/);
    });

    it('explains why Apply all is greyed out, under the button', () => {
      expect(html).toMatch(/<p class="apply-all-hint" id="apply-all-hint">Scan Gmail first to find new orders\.<\/p>/);
      expect(websiteOrders).toMatch(/function setApplyAllHint\(text\)/);
      expect(websiteOrders).toMatch(/setApplyAllHint\(canApply \? '' : /);
    });
  });

  describe('#33 Web Analytics setup', () => {
    it('uses a shorter intro and a flat icon instead of the emoji', () => {
      expect(html).toMatch(/class="wa-setup-intro">Link your Umami or Plausible page once/);
      const at = html.indexOf('id="webanalytics-setup-view"');
      expect(html.slice(at, at + 900)).not.toMatch(/📈/);
    });
  });

  describe('#34 Open Call duplicate actions', () => {
    it('shows Add and Import once, in the empty box while the list is empty', () => {
      expect(opencall).toMatch(/\$\{total \|\| ocAddOpen \? `<button type="button" class="btn gold" onclick="ocToggleAddPanel\(\)"/);
      expect(opencall).toMatch(/\$\{total \? `<button type="button" class="btn" id="oc-import-gmail-btn"/);
    });

    it('replaces the faded Check replies button with a plain line while there are no contributors', () => {
      expect(opencall).toMatch(/Add a contributor to check for replies\./);
      expect(opencall).toMatch(/\? `<button type="button" class="btn" id="oc-scan-btn"/);
    });
  });

  describe('#36 Backups wording and actions', () => {
    it('drops Firestore and Publisher mode from what the owner reads', () => {
      const at = html.indexOf('id="tab-backups"');
      expect(html.slice(at, at + 12000)).not.toMatch(/Firestore|Publisher mode/);
    });

    it('explains each backup button in one short line', () => {
      expect(html).toMatch(/Keep it somewhere safe\./);
      expect(html).not.toMatch(/class="bk-howto"/);
    });
  });

  describe('#37 Book Catalog and Sandbox', () => {
    it('gives the Sandbox empty state a next-step button and no shouting tag', () => {
      expect(main).toMatch(/onclick="openAddBookModal\(\)">\+ Add a test book<\/button>/);
      expect(html).not.toMatch(/ISOLATED TEST SANDBOX/);
      expect(html).not.toMatch(/background:rgba\(109,40,217,0\.1\)/);
    });
  });

  describe('#39 Transfer stock preview', () => {
    it('shortens the on-hand label', () => {
      expect(html).toMatch(/<div class="st-balance-label">On hand<\/div>/);
    });
  });

  describe('#40 Shipping preset and Duties label', () => {
    it('puts Save to Preset on its own line under the preset dropdown', () => {
      const i = html.indexOf('id="ship-preset-book"');
      const save = html.indexOf('id="ship-save-preset-quick-btn"');
      expect(save).toBeGreaterThan(i);
      expect(html.slice(i, save)).toMatch(/<\/select>\s*<div class="ship-preset-save-row">/);
      expect(css).toMatch(/\.ship-preset-save-row \{ display: flex;/);
    });

    it('shortens the Duties auto option to Auto', () => {
      expect(html).toMatch(/<option value="auto">Auto<\/option>/);
    });
  });
});
