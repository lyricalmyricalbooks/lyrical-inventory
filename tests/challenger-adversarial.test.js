import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { appSource } from './helpers/extract-decl.js';
import { readStyles } from './helpers/styles.js';
import { readScreen } from './helpers/features.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const html = readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const css = readStyles();
// main.js plus the feature and lib modules (invoices live in features/invoices.js).
const js = appSource;
const customersJs = readScreen('customers');

describe('Challenger 1 Adversarial Suite: Liquid Spring Motion Physics Verification', () => {

  it('includes reduced-motion accessibility bypass', () => {
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
  });
});

describe('Challenger 1 Adversarial Suite: Zero Blank States & Miller Chunking', () => {
  it('renders Miller-chunked Mailing List empty state with iconography and actionable CTAs', () => {
    expect(customersJs).toContain('class="empty-state sys-empty"');
    expect(customersJs).toContain('✉️');
    expect(customersJs).toContain('addAllBuyersToMailingList()');
    expect(customersJs).toContain('focusMailingListAdd()');
  });

  it('renders Miller-chunked Email Campaign Drafts and Sent empty states with CTAs', () => {
    expect(customersJs).toMatch(/<div class="empty-state sys-empty"[\s\S]*?📝[\s\S]*?No saved drafts/);
    expect(customersJs).toMatch(/<div class="empty-state sys-empty"[\s\S]*?📣[\s\S]*?Nothing sent yet/);
  });

  it('renders Miller-chunked Book Catalog empty state with 📚 icon and + Add your first book CTA', () => {
    expect(js).toContain('No books yet');
    expect(js).toContain('📚');
    expect(js).toContain('+ Add your first book');
    expect(js).toContain('openAddBookModal()');
  });

  it('renders Miller-chunked Backup Snapshots empty state with 💾 icon and CTA button', () => {
    expect(html).toContain('No online copies yet');
    expect(html).toContain('💾');
    expect(html).toContain('Save a copy now');
    expect(html).toContain(`data-action='["createSystemBackupNow"]'`);
  });
});

describe('Challenger 1 Adversarial Suite: Touch Screen & Mobile Ergonomics', () => {
  it('guarantees coarse pointer discoverability for inline edit buttons', () => {
    expect(css).toMatch(/@media\s*\(hover:\s*none\),\s*\(pointer:\s*coarse\)\s*\{[\s\S]*?\.edit-btn\s*\{[^}]*opacity:\s*0\.85/);
  });
});

