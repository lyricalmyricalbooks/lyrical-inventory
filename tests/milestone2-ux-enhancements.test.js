import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { readStyles } from './helpers/styles.js';
import { readScreen } from './helpers/features.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const styles = readStyles();
const customersJs = readScreen('customers');

describe('Milestone 2 UX Enhancements (Features 10–17)', () => {
  describe('Feature 13: Discovered Buyers Table Action Geometry & Tabular Alignment', () => {
    test('renderCustomers assigns cust-action-btn to row action buttons', () => {
      expect(customersJs).toMatch(/<button class="btn sm(?: gold)? cust-action-btn"/);
    });
  });

  describe('Feature 14: Customer Directory & Mailing List Empty State', () => {
    test('renderMailingList includes canonical .empty-state.sys-empty with ✉️ icon and CTAs', () => {
      const mlFn = customersJs.match(/function renderMailingList\(\)\s*\{([\s\S]*?)\n\}/);
      expect(mlFn).not.toBeNull();
      expect(mlFn[1]).toMatch(/<div class="empty-state sys-empty"/);
      expect(mlFn[1]).toMatch(/✉️/);
      expect(mlFn[1]).toMatch(/Your newsletter list is empty/);
      expect(mlFn[1]).toContain("on.click('addAllBuyersToMailingList')");
      expect(mlFn[1]).toMatch(/Add all buyers/);
    });
  });

  describe('Feature 15: Campaign Composer Helper Tags & Mode Indicator', () => {
    test('campaign mode row uses semantic state classes in CSS and customers.js', () => {
      expect(styles).toMatch(/\.campaign-mode-row\.is-mock\s*\{/);
      expect(styles).toMatch(/\.campaign-mode-row\.is-warn\s*\{/);
      expect(styles).toMatch(/\.campaign-mode-row\.is-live\s*\{/);

      expect(customersJs).toMatch(/row\.classList\.add\('is-mock'\)/);
      expect(customersJs).toMatch(/row\.classList\.add\('is-warn'\)/);
      expect(customersJs).toMatch(/row\.classList\.add\('is-live'\)/);
    });

    test('campaign drafts and sent lists render canonical sys-empty states with icons and CTAs', () => {
      expect(customersJs).toMatch(/<div class="empty-state sys-empty"[\s\S]*?📝[\s\S]*?No saved drafts/);
      expect(customersJs).toMatch(/<div class="empty-state sys-empty"[\s\S]*?📣[\s\S]*?Nothing sent yet/);
    });
  });

});
