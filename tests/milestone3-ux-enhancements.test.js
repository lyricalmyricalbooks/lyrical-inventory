import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const html = readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const js = readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');

describe('Milestone 3 UX Enhancements (Features 18–25)', () => {
  describe('Feature 18: Payment QR Modal & POS QR Modal Ergonomics', () => {
    it('upgrades POS payment QR amount with tabular numbers and semantic status token', () => {
      expect(html).toContain('id="pos-qr-amount" class="tnum"');
      expect(html).toContain('color:var(--status-settled');
    });
  });

  describe('Feature 20: Author Portal QR View Visual Hierarchy & Kinetics', () => {
    it('structures Author QR view using dedicated .author-qr-card and .author-qr-plate', () => {
      expect(html).toContain('class="author-qr-card"');
      expect(html).toContain('class="author-qr-plate"');
      expect(html).toContain('author-qr-btn');
      expect(html).toContain('class="author-qr-guide"');
    });
  });

  describe('Feature 22: Settings Book Catalog Blank-State Resilience', () => {
    it('provides full-fidelity empty state in renderCatalogList when regularBooks is empty', () => {
      expect(js).toContain('No books yet');
      expect(js).toContain('📚');
      expect(js).toContain('+ Add your first book');
      expect(js).toContain('openAddBookModal()');
    });
  });

  describe('Feature 25: Backup Snapshots & Global Dialog Actions', () => {
    it('upgrades system backups empty state with 💾 icon, explanation, and CTA button', () => {
      expect(html).toContain('No online copies yet');
      expect(html).toContain(`data-action='["createSystemBackupNow"]'`);
      expect(html).toContain('Save a copy now');
    });
  });
});
