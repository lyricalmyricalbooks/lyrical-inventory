// @vitest-environment jsdom
// The Tax Centre's tabs and windows, pressed for real. These replaced checks that only read the source as text.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';

let app, centre;
const el = (id) => document.getElementById(id);
const shown = (id) => el(id).style.display !== 'none' && !el(id).hidden;
const ledger = () => el('tc-ledger-body').textContent;
const cost = (over) => ({ id: 1, date: '2026-03-01', desc: 'Ink', cat: 'Office Supplies', amount: 10, baseAmount: 10, currency: 'CAD', receipt: '', ...over });

beforeAll(async () => {
  app = await loadApp({ books: [makeBook({ id: 'bk', currency: 'CAD' })] });
  centre = await import('../src/features/taxcentre.js');
}, 30000);

beforeEach(() => {
  Object.assign(app.main.TAX_CENTER, {
    businessExpenses: [cost(), cost({ id: 2, desc: 'Envelopes', receipt: 'https://example.com/envelopes.jpg' }), cost({ id: 3, desc: 'Glue', receipt: 'https://example.com/glue.jpg' })],
    recurring: [], pendingExpenses: [], trips: [],
  });
  centre.tcClearLedgerFilters();
  centre.renderTaxCenter();
  centre.tcYearChange('all');
});

describe('the Tax Centre tabs', () => {
  it('shows one part at a time and marks its tab', () => {
    centre.switchTaxCenterSubTab('deductions');
    expect(shown('tc-sec-deductions')).toBe(true);
    expect(shown('tc-sec-ledger')).toBe(false);
    expect(el('btn-tctab-deductions').getAttribute('aria-selected')).toBe('true');
    centre.switchTaxCenterSubTab('ledger');
    expect(shown('tc-sec-ledger')).toBe(true);
    expect(el('btn-tctab-deductions').getAttribute('aria-selected')).toBe('false');
  });

  it('moves along the tabs with the arrow keys', () => {
    centre.switchTaxCenterSubTab('ledger');
    el('btn-tctab-ledger').focus();
    let stopped = false;
    centre.tcSubNavKeydown({ key: 'ArrowRight', target: el('btn-tctab-ledger'), currentTarget: el('btn-tctab-ledger').parentElement, preventDefault: () => { stopped = true; } });
    expect(stopped).toBe(true);
    expect(el('btn-tctab-ledger').getAttribute('aria-selected')).toBe('false');
  });

  it('does the same on the Receipts page', () => {
    centre.switchReceiptsSubTab('email-import');
    expect(shown('recp-sec-email-import')).toBe(true);
    expect(shown('recp-sec-vault')).toBe(false);
    centre.switchReceiptsSubTab('vault');
    expect(shown('recp-sec-vault')).toBe(true);
  });
});

describe('the ledger', () => {
  it('narrows to the costs with no receipt, and back again', () => {
    centre.tcFilterLedgerByReceiptStorage('missing');
    expect(ledger()).toContain('Ink');
    expect(ledger()).not.toContain('Envelopes');
    centre.tcClearLedgerFilters();
    expect(ledger()).toContain('Envelopes');
  });

  it('comes back to a page that exists when the list gets shorter', () => {
    app.main.TAX_CENTER.businessExpenses = Array.from({ length: 120 }, (_, i) => cost({ id: 100 + i, desc: `Cost ${i}` }));
    centre.renderTaxCenter();
    centre.setTcLedgerPage(1);
    app.main.TAX_CENTER.businessExpenses = [cost({ desc: 'The only one' })];
    centre.renderTaxCenter();
    expect(ledger()).toContain('The only one');
  });
});

describe('bills still to come', () => {
  it('shows a new one each time the page is drawn, and keeps it out of the ledger', () => {
    app.main.TAX_CENTER.pendingExpenses = [{ id: 'p1', desc: 'Printer deposit', amount: 400, currency: 'CAD', expectedDate: '2027-02-01' }];
    centre.renderTaxCenter();
    expect(document.querySelector('.tc-pending-row').textContent).toContain('Printer deposit');
    expect(ledger()).not.toContain('Printer deposit');
  });
});

describe('the check before tax season', () => {
  it('says what is missing and leads to it', () => {
    centre.openTaxSeasonPreflightModal();
    expect(shown('m-tc-preflight')).toBe(true);
    expect(el('tc-preflight-content').textContent).toContain('1 expense(s) without attached receipts');
    centre.tcJumpToFixPreflightIssues();
    expect(ledger()).toContain('Ink');
    expect(ledger()).not.toContain('Glue');
  });
});

describe('the receipts gallery', () => {
  it('shows every receipt and opens one to look at, turn and step through', () => {
    centre.tcSetVaultView('gallery');
    expect(shown('tc-vault-gallery-view')).toBe(true);
    expect(shown('tc-vault-overview-view')).toBe(false);
    expect(el('tc-gallery-grid').textContent).toContain('Envelopes');
    centre.openReceiptLightbox(0);
    const first = el('tc-lightbox-title').textContent;
    centre.tcLightboxNav(1);
    expect(el('tc-lightbox-title').textContent).not.toBe(first);
    centre.tcLightboxRotate();
    centre.tcLightboxZoom(0.5);
    expect(el('tc-lightbox-viewport').style.transform).toBe('scale(1.5) rotate(90deg)');
    centre.tcLightboxReset();
    expect(el('tc-lightbox-viewport').style.transform).toBe('scale(1) rotate(0deg)');
    centre.tcSetVaultView('overview');
    expect(shown('tc-vault-overview-view')).toBe(true);
  });
});
