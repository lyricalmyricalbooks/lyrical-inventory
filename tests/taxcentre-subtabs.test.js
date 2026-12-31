import { TAX_CENTRE_WINDOW_NAMES } from '../src/lib/lazy-screen-names.js';
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const html = readFileSync(resolve(__dirname, '../index.html'), 'utf8');
const mainJs = readFileSync(resolve(__dirname, '../src/main.js'), 'utf8');
const taxcentreJs = readFileSync(resolve(__dirname, '../src/features/taxcentre.js'), 'utf8');

describe('Tax Centre, Receipts & Stripe Sub-Navigation Layout', () => {
  it('defines the Tax Centre subtab buttons (Expenses & Ledger, Missing Costs) in index.html', () => {
    expect(html).toContain('id="btn-tctab-ledger"');
    expect(html).toContain('id="btn-tctab-deductions"');
    expect(html).toContain(`data-action='["switchTaxCenterSubTab","ledger"]'`);
    expect(html).toContain(`data-action='["switchTaxCenterSubTab","deductions"]'`);
  });

  it('defines the Receipts page subtab buttons (Receipts Vault, Email Receipt Import) in index.html', () => {
    expect(html).toContain('id="tab-receipts"');
    expect(html).toContain('id="btn-recptab-vault"');
    expect(html).toContain('id="btn-recptab-email-import"');
    expect(html).toContain(`data-action='["switchReceiptsSubTab","vault"]'`);
    expect(html).toContain(`data-action='["switchReceiptsSubTab","email-import"]'`);
  });

  it('defines the Stripe page subtab buttons (Payments to reconcile, Stripe fees) in index.html', () => {
    expect(html).toContain('id="tab-reconcile"');
    expect(html).toContain('id="btn-stripetab-payments"');
    expect(html).toContain('id="btn-stripetab-fees"');
    expect(html).toContain(`data-action='["switchStripeSubTab","payments"]'`);
    expect(html).toContain(`data-action='["switchStripeSubTab","fees"]'`);
  });

  it('defines the section container elements in index.html', () => {
    expect(html).toContain('id="tc-sec-ledger"');
    expect(html).toContain('id="tc-sec-deductions"');
    expect(html).toContain('id="recp-sec-vault"');
    expect(html).toContain('id="recp-sec-email-import"');
    expect(html).toContain('id="stripe-sec-payments"');
    expect(html).toContain('id="stripe-sec-fees"');
  });

  it('declares switchTaxCenterSubTab and switchReceiptsSubTab in taxcentre.js and exports them', () => {
    expect(taxcentreJs).toContain('function switchTaxCenterSubTab(');
    expect(taxcentreJs).toContain('switchTaxCenterSubTab,');
    expect(taxcentreJs).toContain('function switchReceiptsSubTab(');
    expect(taxcentreJs).toContain('switchReceiptsSubTab,');
  });

  it('puts the sub-tab switches within reach of the page', () => {
    expect(TAX_CENTRE_WINDOW_NAMES).toEqual(expect.arrayContaining(['switchTaxCenterSubTab', 'switchReceiptsSubTab']));
    expect(mainJs).toContain('switchStripeSubTab,');
  });
});
