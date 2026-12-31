import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { readFeatures } from './helpers/features.js';
import { readStyles } from './helpers/styles.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const features = readFeatures();
const indexHtml = readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const styleCss = readStyles();
const mainJs = readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');

// That a U.S. label cannot be bought without a Declaration ID, and what is shown
// once one is bought, is walked through in tests/canadapost-buying-screen.test.js.
// The ways round it that used to exist must also stay deleted, in every feature file:
// each one ended with a parcel crossing the border with the duty unpaid.
describe('The ways round a U.S. Declaration ID stay deleted', () => {
  it.each(["dutyRoute.route !== 'verified'", 'strictPrepay', 'Carry on without prepaid duty'])('%s', (gone) => {
    expect(features).not.toContain(gone);
  });
});

describe('Nothing in the app offers to generate a Declaration ID', () => {
  it('has removed the auto-generate handler entirely', () => {
    expect(features).not.toContain('autoGenerateZonosDeclarationHandler');
    expect(mainJs).not.toContain('autoGenerateZonosDeclarationHandler');
    expect(indexHtml).not.toContain('autoGenerateZonosDeclarationHandler');
  });

  it('has removed its button and result hint from the panel', () => {
    expect(indexHtml).not.toContain('sp-auto-gen-zonos-btn');
    expect(indexHtml).not.toContain('zonos-auto-result-hint');
    expect(styleCss).not.toContain('.us-zonos-result-hint');
  });
});

describe('The panel presents the buy-then-paste workflow in order', () => {
  it('renders the two steps as an ordered list', () => {
    expect(indexHtml).toMatch(/<ol class="us-zonos-steps">/);
    expect(indexHtml).toContain('Buy the declaration for this parcel');
    expect(indexHtml).toContain('Paste the Declaration ID here');
  });

  it('keeps the Prepay app as the only action button, styled as primary', () => {
    expect(indexHtml).toMatch(/class="btn sm gold us-zonos-action-btn" id="sp-open-zonos-prepay-btn"/);
  });

  it('warns against reusing a declaration across parcels', () => {
    expect(indexHtml).toContain('One declaration covers one parcel');
  });

  it('states that the id must be entered before the label is bought', () => {
    expect(indexHtml).toMatch(/before<\/strong> you buy the label/);
  });

  it('collapses the steps on a narrow container rather than a viewport breakpoint', () => {
    expect(styleCss).toMatch(/@container\s+us-zonos\s*\([^)]*\)\s*\{[\s\S]*?\.us-zonos-step\s*\{/);
  });
});
