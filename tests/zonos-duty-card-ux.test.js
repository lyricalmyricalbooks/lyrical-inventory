import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { readStyles } from './helpers/styles.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const styleCss = readStyles();
const indexHtml = readFileSync(path.join(__dirname, '../index.html'), 'utf8');

describe('US Zonos Duty Prepayment Card UX/UI Compliance', () => {
  it('declares Container Queries on .us-zonos-duty-card', () => {
    expect(styleCss).toMatch(/\.us-zonos-duty-card\s*\{[^}]*container-type:\s*inline-size;/);
    expect(styleCss).toMatch(/\.us-zonos-duty-card\s*\{[^}]*container-name:\s*us-zonos;/);
    expect(styleCss).toMatch(/@container\s+us-zonos\s*\(\s*max-width:\s*480px\s*\)/);
  });

  it('index.html contains all required elements, ARIA labels, and action hooks', () => {
    expect(indexHtml).toContain('id="us-zonos-duty-card"');
    expect(indexHtml).toContain('class="us-zonos-duty-card"');
    expect(indexHtml).toContain('id="sp-zonos-declaration-id"');
    expect(indexHtml).toContain('id="us-zonos-char-counter"');
    expect(indexHtml).toContain('id="sp-open-zonos-prepay-btn"');
    // The auto-generate button and its result hint are deliberately gone: a
    // Declaration ID is bought in the Prepay app and pasted in by hand, so
    // nothing in the app offers to conjure one.
    expect(indexHtml).not.toContain('sp-auto-gen-zonos-btn');
    expect(indexHtml).not.toContain('zonos-auto-result-hint');
  });
});
