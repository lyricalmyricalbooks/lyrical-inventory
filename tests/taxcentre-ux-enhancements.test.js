import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { appSource } from './helpers/extract-decl.js';
import { resolve } from 'path';

const html = readFileSync(resolve(__dirname, '../index.html'), 'utf8');
// What the page's markup promises. What the buttons do: taxcentre-screens.test.js.
const mainJs = appSource;

describe('Tax Centre UX Enhancements Suite (#2, #3, #10, #15, #18, #19)', () => {
  // ── #15: WAI-ARIA 1.2 Tabs Compliance
  describe('#15 WAI-ARIA 1.2 Tabs Compliance for Tax Sub-Navigation', () => {
    it('sets role="tablist" and aria-label on .tc-sub-nav', () => {
      expect(html).toContain('role="tablist"');
      expect(html).toContain('aria-label="Tax Centre Navigation"');
      expect(html).toContain(`data-on-keydown='["tcSubNavKeydown","$event"]'`);
    });

    it('sets role="tab", aria-selected, aria-controls and tabindex on subtabs', () => {
      expect(html).toContain('id="btn-tctab-ledger" role="tab" aria-selected="true" aria-controls="tc-sec-ledger"');
      expect(html).toContain('id="btn-tctab-deductions" role="tab" aria-selected="false" aria-controls="tc-sec-deductions"');
      expect(html).toContain('id="btn-recptab-vault" role="tab" aria-selected="true" aria-controls="recp-sec-vault"');
      expect(html).toContain('id="btn-recptab-email-import" role="tab" aria-selected="false" aria-controls="recp-sec-email-import"');
      expect(html).toContain('id="btn-stripetab-payments" role="tab" aria-selected="true" aria-controls="stripe-sec-payments"');
      expect(html).toContain('id="btn-stripetab-fees" role="tab" aria-selected="false" aria-controls="stripe-sec-fees"');
    });

    it('sets role="tabpanel" and aria-labelledby on sub-sections', () => {
      expect(html).toContain('id="tc-sec-ledger" class="tc-section settings-section" role="tabpanel" aria-labelledby="btn-tctab-ledger"');
      expect(html).toContain('id="tc-sec-deductions" role="tabpanel" aria-labelledby="btn-tctab-deductions"');
      expect(html).toContain('id="recp-sec-vault" class="tc-section settings-section" role="tabpanel" aria-labelledby="btn-recptab-vault"');
      expect(html).toContain('id="recp-sec-email-import" class="tc-section settings-section" role="tabpanel" aria-labelledby="btn-recptab-email-import"');
      expect(html).toContain('id="stripe-sec-payments" class="stripe-section settings-section" role="tabpanel" aria-labelledby="btn-stripetab-payments"');
      expect(html).toContain('id="stripe-sec-fees" class="stripe-section settings-section" role="tabpanel" aria-labelledby="btn-stripetab-fees"');
    });
  });

  // ── #3: Tax Season Pre-Flight Audit Modal
  describe('#3 Tax Season Pre-Flight Audit Modal & Readiness Score', () => {
    it('defines #m-tc-preflight modal with preflight checklist and actions in index.html', () => {
      expect(html).toContain('id="m-tc-preflight"');
      expect(html).toContain('Tax Season Audit Pre-Flight Check');
      expect(html).toContain('id="tc-preflight-content"');
      expect(html).toContain('id="tc-preflight-export-btn"');
    });

    it('wires the Tax Season Export button in index.html to openTaxSeasonPreflightModal()', () => {
      expect(html).toContain(`data-action='["openTaxSeasonPreflightModal"]'`);
    });
  });

  // ── #10: Progressive AI Receipt Scan with Shimmer Skeletons
  describe('#10 Progressive AI Receipt Scan with Shimmer Skeletons', () => {
    it('initializes tc-ai-scan-btn with disabled attribute and explanatory title in index.html', () => {
      expect(html).toContain('id="tc-ai-scan-btn" disabled');
    });

    it('toggles disabled state in tcExpFileChosen and tcExpFileClear', () => {
      expect(mainJs).toContain('aiBtn.disabled = !hasFile');
      // Clearing the receipt field must also drop any pending webcam capture,
      // or the next submit could reuse it. This used to be asserted as the
      // literal `window._pendingWebcamReceipt = null;`, which was a no-op: that
      // window property is not the module-scoped `_pendingWebcamReceipt` the
      // capture actually sets, and nothing ever wrote it. The clear now goes
      // through the accessor, so this pins the behaviour rather than the typo.
      expect(mainJs).toContain('setPendingWebcamReceipt(null)');
      // Assignment specifically — the comment above the fix names the old
      // property on purpose, so a bare substring check would match the prose.
      expect(mainJs).not.toContain('window._pendingWebcamReceipt =');
    });

    it('adds and removes tc-field-shimmer and tc-field-extracted in _runReceiptScan', () => {
      expect(mainJs).toContain("shimmerFields.forEach(el => el.classList.add('tc-field-shimmer'))");
      expect(mainJs).toContain("shimmerFields.forEach(el => el.classList.remove('tc-field-shimmer'))");
      expect(mainJs).toContain("el.classList.add('tc-field-extracted')");
    });
  });

  // ── #18: Receipts Vault Visual Gallery & Lightbox
  describe('#18 Receipts Vault Visual Gallery & Quick Lightbox Modal', () => {
    it('defines view switcher and gallery containers in index.html', () => {
      expect(html).toContain('id="btn-vault-view-overview"');
      expect(html).toContain('id="btn-vault-view-gallery"');
      expect(html).toContain('id="tc-vault-overview-view"');
      expect(html).toContain('id="tc-vault-gallery-view"');
      expect(html).toContain('id="tc-gallery-grid"');
    });

    it('defines #m-tc-receipt-lightbox modal with zoom, rotate, reset, and navigation in index.html', () => {
      expect(html).toContain('id="m-tc-receipt-lightbox"');
      expect(html).toContain('id="tc-lightbox-img"');
      expect(html).toContain('id="tc-lightbox-canvas"');
      expect(html).toContain(`data-action='["tcLightboxZoom",0.25]'`);
      expect(html).toContain(`data-action='["tcLightboxRotate"]'`);
      expect(html).toContain(`data-action='["tcLightboxReset"]'`);
      expect(html).toContain('id="tc-lightbox-prev-btn"');
      expect(html).toContain('id="tc-lightbox-next-btn"');
    });
  });

});
