import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { readStyles } from './helpers/styles.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const styleCss = readStyles();
const indexHtml = readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const taxcentreJs = readFileSync(path.join(__dirname, '../src/features/trips.js'), 'utf8');

describe('5 High-Impact UX Improvements Suite', () => {

  describe('3. Tax Centre Trips Container Queries & Fluid Cards', () => {
    it('declares container-type on .tc-trip-grid and defines @container breakpoint', () => {
      expect(styleCss).toMatch(/\.tc-trip-grid\s*\{[^}]*container-type:\s*inline-size;/);
      expect(styleCss).toMatch(/\.tc-trip-grid\s*\{[^}]*container-name:\s*tc-trips;/);
      expect(styleCss).toMatch(/@container\s+tc-trips\s*\(\s*max-width:\s*480px\s*\)/);
    });

    it('renders semantic empty trip card and table rows', () => {
      expect(taxcentreJs).toContain('firstHtml({ small: true, tint: \'sky\', art: \'calendar\'');
      expect(taxcentreJs).toContain('No trips yet');
      expect(taxcentreJs).not.toContain('background:rgba(28,25,23,0.82)');
    });
  });

  describe('5. Tax Centre Ergonomic Search Inputs', () => {
    it('index.html uses tc-search-bar component for ledger and gallery search', () => {
      expect(indexHtml).toContain('id="tc-ledger-search" class="tc-search-input"');
      expect(indexHtml).toContain('id="tc-gallery-search" class="tc-search-input"');
      expect(indexHtml).toContain('class="tc-search-kbd"');
    });

    it('tax-entries.js binds keyboard shortcuts for "/" to focus ledger search', () => {
      const taxEntriesJs = readFileSync(path.join(__dirname, '../src/features/tax-entries.js'), 'utf8');
      expect(taxEntriesJs).toContain("e.key === '/'");
      expect(taxEntriesJs).toContain('tc-ledger-search');
    });
  });
});
