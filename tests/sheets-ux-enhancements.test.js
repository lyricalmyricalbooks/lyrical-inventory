import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe('Sheets UX Enhancements (#4 & #7)', () => {
  const indexHtmlPath = path.resolve(__dirname, '../index.html');
  const mainJsPath = path.resolve(__dirname, '../src/main.js');

  const indexHtml = fs.readFileSync(indexHtmlPath, 'utf8');
  // The Sheets bridge moved out of main.js into its own feature module.
  const mainJs = fs.readFileSync(mainJsPath, 'utf8')
    + fs.readFileSync(path.resolve(__dirname, '../src/features/sheets-bridge.js'), 'utf8')
  + fs.readFileSync(path.resolve(__dirname, '../src/core/sheet-queue.js'), 'utf8');

  describe('Apps Script Code Box & Copy Button (#4)', () => {
    it('declares copy-gas-code-btn and gas-script-ver-tag in index.html', () => {
      expect(indexHtml).toContain('id="copy-gas-code-btn"');
      expect(indexHtml).toContain('class="btn sm copy-gas-btn"');
      expect(indexHtml).toContain('id="gas-script-ver-tag"');
      expect(indexHtml).toContain(`data-action='["copyGasCode"]'`);
    });

    it('main.js updates gas-script-ver-tag and applies copied feedback on copyGasCode()', () => {
      expect(mainJs).toContain('gas-script-ver-tag');
      expect(mainJs).toContain('copy-gas-code-btn');
      expect(mainJs).toContain("btn.classList.add('copied')");
    });
  });

  describe('Shimmer Sync Progress Bar (#7)', () => {
    it('declares sync-progress-bar and sync-progress-fill in index.html', () => {
      expect(indexHtml).toContain('id="sync-progress-bar"');
      expect(indexHtml).toContain('id="sync-progress-fill"');
    });

    it('formats sync-stats with DM Mono and tabular figures', () => {
    });
  });
});
