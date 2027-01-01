import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { appSource } from './helpers/extract-decl.js';
import { readScreen } from './helpers/features.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const html = readFileSync(path.join(__dirname, '../index.html'), 'utf8');
// main.js plus the feature and lib modules (the register lives in features/pos.js).
const mainJs = appSource;
const customersJs = readScreen('customers');

describe('10 Additional UX/UI Improvements Suite (/ux-designer)', () => {
  describe('1. POS Till: Quick Discount Keyboard Shortcuts & Visual Badges', () => {
    it('declares data-shortcut attributes on pos-discount-btn presets in index.html', () => {
      expect(html).toContain('data-shortcut="1"');
      expect(html).toContain('data-shortcut="2"');
      expect(html).toContain('data-shortcut="3"');
      expect(html).toContain('data-shortcut="5"');
      expect(html).toContain('data-shortcut="0"');
    });

    it('attaches keydown event listener in main.js for single-key discount triggers and Enter save', () => {
      expect(mainJs).toMatch(/e\.key === '1'\) \{ e\.preventDefault\(\); window\.posPriceQuick\(10\); \}/);
      expect(mainJs).toMatch(/e\.key === 'Enter'\) \{[^}]*window\.savePosPrice\(\);/);
    });
  });

  describe('2. Webcam Receipt Capture: Optical Viewfinder Reticle & HUD Guide', () => {
    it('renders #receipt-cam-reticle in index.html inside receipt-cam-stage', () => {
      expect(html).toContain('id="receipt-cam-reticle" class="receipt-cam-reticle"');
      expect(html).toContain('class="reticle-corner top-left"');
      expect(html).toContain('class="reticle-scan-beam"');
      expect(html).toContain('Align receipt within frame');
    });
  });

  describe('3. Consignment Stores: Canonical Zero Blank State with Action CTA', () => {
    it('renders .empty-state.sys-empty with 🏪 icon and primary button in renderStores()', () => {
      expect(mainJs).toMatch(/class="empty-state sys-empty"[^>]*>[\s\S]*?🏪[\s\S]*?No consignment stores yet[\s\S]*?\+ Add consignment store/);
    });
  });

  describe('6. Web Analytics: KPI Cards Inline Sparkline Trajectory Guides', () => {
    it('renders .analytics-kpi-sparkline inside each analytics-kpi-card', () => {
      expect(html).toContain('class="analytics-kpi-sparkline"');
      expect(html).toContain('class="analytics-kpi-sparkline-bar"');
    });
  });

});
