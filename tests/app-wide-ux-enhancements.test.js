import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { readStyles } from './helpers/styles.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const styleCss = readStyles();
// The Sheets bridge moved out of main.js into src/features/sheets-bridge.js;
// these checks follow it there.
const mainJs = (readFileSync(path.join(__dirname, '../src/main.js'), 'utf8')
  + readFileSync(path.join(__dirname, '../src/features/sheets-bridge.js'), 'utf8'));

describe('App-Wide 5 UX Enhancements Suite (/ux-designer)', () => {
  describe('2. Settings: Zero Blank State Architecture for System Backups', () => {
    it('renders semantic .sys-backup-empty-state with icon and primary snapshot CTA', () => {
      expect(mainJs).toContain('sys-backup-empty-state');
      expect(mainJs).toContain('No online copies yet');
      expect(mainJs).toContain("createSystemBackup('manual')");
      expect(mainJs).toContain('Save a copy now');
    });

    it('formats backup timestamps and book counts with tabular monospace figures (tnum)', () => {
      expect(mainJs).toContain('<td class="tnum">${new Date(b.createdAt).toLocaleString()}</td>');
    });
  });

  describe('3. Google Sheets: Zero Blank State & Webhook Connection CTA', () => {
    it('renders structured .sheets-empty-state with icon and test webhook CTA button', () => {
      expect(mainJs).toContain('sheets-empty-state');
      expect(mainJs).toContain('Nothing sent yet');
      expect(mainJs).toContain('testSheets()');
      expect(mainJs).toContain('Test the link');
    });

    it('applies tabular monospace figures to sync log timestamps', () => {
      expect(mainJs).toContain('<td class="sheets-time tnum">${escapeHtml(l.time)}</td>');
    });
  });

  describe('4. Open Call: Fitts Law 44px Toolbar & OKLCH Photo Tag Chips', () => {
    it('upgrades .oc-photo-chip-remove with circular touch area and OKLCH rose token', () => {
      expect(styleCss).toMatch(/\.oc-photo-chip-remove\s*\{[^}]*min-width:\s*24px;/);
      expect(styleCss).toMatch(/\.oc-photo-chip-remove\s*\{[^}]*min-height:\s*24px;/);
      expect(styleCss).toMatch(/\.oc-photo-chip-remove:hover\s*\{[^}]*oklch\(0\.65 0\.22 25/);
    });
  });

  describe('5. Catalogue: 44px Action Targets, Tabular Figures & Card Kinetics', () => {
    it('formats book prices and IDs with tabular monospace DM Mono figures and adds test books empty state', () => {
      expect(mainJs).toContain('<strong class="tnum">${b.currency}${b.listPrice}</strong>');
      expect(mainJs).toContain('No test books');
    });
  });
});
