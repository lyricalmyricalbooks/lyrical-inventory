import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { roundCents, fmt } from '../src/lib/money.js';
import { getContrastSafeText } from '../src/lib/color.js';
import { readStyles } from './helpers/styles.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const html = readFileSync(path.join(__dirname, '../index.html'), 'utf8').replace(/\r\n/g, '\n');
const css = readStyles();
const mainJs = readFileSync(path.join(__dirname, '../src/main.js'), 'utf8').replace(/\r\n/g, '\n');
const customersJs = readFileSync(path.join(__dirname, '../src/features/customers.js'), 'utf8').replace(/\r\n/g, '\n');

describe('Challenger 2 Empirical Verification: Canonical Surface Token Invariants', () => {
  it('prohibits undefined generic tokens like var(--surface2), var(--surface3), var(--surface4) in style.css', () => {
    expect(css).not.toMatch(/var\(\s*--(surface[0-9]|surface|card)(?![-\w])\s*[^)]*\)/);
  });
});

describe('Challenger 2 Empirical Verification: Modal Shell Scroll Architecture', () => {
  it('does NOT add vertical padding (!important) to .modal class', () => {
    expect(css).not.toMatch(/\.modal\s*\{[^}]*padding:\s*24px/);
    expect(css).not.toMatch(/\.modal\s*\{[^}]*padding-top:\s*24px/);
  });

  it('preserves pinned modal header and footer with scrims', () => {
    expect(css).toMatch(/\.modal-title\s*\{[\s\S]*?position:\s*sticky;/);
    expect(css).toMatch(/\.modal-footer\s*\{[\s\S]*?position:\s*sticky;/);
    expect(css).toMatch(/\.modal-title::after/);
    expect(css).toMatch(/\.modal-footer::before/);
  });
});

describe('Challenger 2 Empirical Verification: Zero Blank States & Miller’s Chunking', () => {
  it('implements Miller-chunked empty state for Mailing List in customers.js', () => {
    expect(customersJs).toContain('class="empty-state sys-empty"');
    expect(customersJs).toContain('✉️');
    expect(customersJs).toContain('Your newsletter list is empty');
    expect(customersJs).toContain('addAllBuyersToMailingList()');
  });

  it('implements Miller-chunked empty states for Campaign drafts and sent lists in customers.js', () => {
    expect(customersJs).toContain('📝');
    expect(customersJs).toContain('No saved drafts');
    expect(customersJs).toContain('📣');
    expect(customersJs).toContain('Nothing sent yet');
  });

  it('implements Miller-chunked empty state for Production Catalog in main.js', () => {
    expect(mainJs).toContain('No books yet');
    expect(mainJs).toContain('📚');
    expect(mainJs).toContain('+ Add your first book');
    expect(mainJs).toContain('openAddBookModal()');
  });

  it('implements Miller-chunked empty state for Cloud Snapshots in index.html', () => {
    expect(html).toContain('No online copies yet');
    expect(html).toContain('💾');
    expect(html).toContain('Save a copy now');
    expect(html).toContain(`data-action='["createSystemBackupNow"]'`);
  });
});

describe('Challenger 2 Empirical Verification: Financial Invariants & Core Calculations', () => {
  it('roundCents handles IEEE 754 precision boundary cases without float drift', () => {
    expect(roundCents(0.1 + 0.2)).toBe(0.3);
    expect(roundCents(1.005)).toBe(1.01);
    expect(roundCents(35.055)).toBe(35.06);
    expect(roundCents(0)).toBe(0);
    expect(roundCents(-0.1 - 0.2)).toBe(-0.3);
    expect(roundCents(null)).toBe(0);
  });

  it('fmt formats monetary quantities with currency symbols and two decimals', () => {
    expect(fmt(19.99, 'CAD')).toBe('CA$19.99');
    expect(fmt(0, 'USD')).toBe('US$0.00');
    expect(fmt(25.5, 'GBP')).toBe('£25.50');
    expect(fmt(100, 'EUR')).toBe('€100.00');
  });

  it('getContrastSafeText ensures dark and light theme legibility for accent colors', () => {
    // Pale color on light background -> darkened
    const paleYellow = '#ffffaa';
    expect(getContrastSafeText(paleYellow, false)).not.toBe(paleYellow);
    // Dark color on dark background -> lightened
    const darkNavy = '#0a1020';
    expect(getContrastSafeText(darkNavy, true)).not.toBe(darkNavy);
  });
});
