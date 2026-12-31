import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readStyles } from './helpers/styles.js';

// Phone round 4, Tax Centre: the expense form comes first, empty sections fold to
// one line, AI Scan says why it is off, and the cash-flow chart prints its figures.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(__dirname, '..', p), 'utf8');
const html = read('index.html');
const phone = readStyles();
const taxJs = read('src/features/taxcentre.js');

const SECTION = '/* ─── TAX CENTRE (round 4) ─── */';

describe('Tax Centre phone section (round 4)', () => {
  it('uses Riso tokens only: no raw hex or rgb in the new section', () => {
    const section = phone.slice(phone.indexOf(SECTION));
    expect(section).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(section).not.toMatch(/\brgba?\(/);
  });

  it('shows why AI Scan is greyed out as visible text, and keeps its disabled logic', () => {
    expect(html).toMatch(/<div class="tc-field-hint" id="tc-ai-scan-hint">AI Scan turns on once you add a receipt above\.<\/div>/);
    expect(html).toContain('id="tc-ai-scan-btn" disabled');
    expect(taxJs).toContain('aiBtn.disabled = !hasFile;');
    expect(taxJs).toMatch(/const aiHint = \$\('tc-ai-scan-hint'\);\s*if \(aiHint\) aiHint\.style\.display = hasFile \? 'none' : '';/);
  });

  it('labels the amount and its currency so neither is an unlabelled row', () => {
    expect(html).toContain('<label for="tc-exp-amount">Amount</label>');
    expect(html).toContain('<select id="tc-exp-cur" aria-label="Amount currency"');
    expect(phone).toMatch(/#tab-taxcenter \.amount-field \.price-wrap \{ display: flex;/);
  });
});

describe('Income vs Expenses chart (round 4)', () => {
  it('prints each income and expense figure beside its bar, from the same value as the bar title', () => {
    expect(taxJs).toMatch(/<span class="cf-chart-val">\$\{text\}<\/span>/);
    expect(taxJs).toMatch(/const text = escapeHtml\(fmt\(value, baseCurrency\)\);/);
    expect(taxJs).toMatch(/title="\$\{label\} \$\{word\}: \$\{text\}"/);
  });

  it('keeps the bar click and keyboard handlers on each bar', () => {
    expect(taxJs).toContain('onclick="tcSelectCashFlowBucket(${jsArg(b.key)})"');
    expect(taxJs).toContain("onkeydown=\"if(event.key==='Enter'||event.key===' '){event.preventDefault();tcSelectCashFlowBucket(${jsArg(b.key)})}\"");
  });
});
