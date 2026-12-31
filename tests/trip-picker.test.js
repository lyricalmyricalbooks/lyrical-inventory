import { describe, it, expect } from 'vitest';
import { appSource } from './helpers/extract-decl.js';
import fs from 'fs';
import path from 'path';

describe('Trip Combobox & Visualizer Unit Tests', () => {
  it('verifies HTML elements for trip picker combobox and visual cards exist', () => {
    const htmlPath = path.join(process.cwd(), 'index.html');
    const html = fs.readFileSync(htmlPath, 'utf8');

    expect(html).toContain('id="tc-exp-trip"');
    expect(html).toContain('id="tc-trip-quick-chips"');
    expect(html).toContain('id="tc-exp-trip-menu"');
    expect(html).toContain('id="tc-trip-selected-preview"');
    expect(html).toContain('id="tc-trips-btn-cards"');
    expect(html).toContain('id="tc-trips-btn-table"');
    expect(html).toContain('id="tc-trip-stats-bar"');
    expect(html).toContain('id="tc-trip-cards-grid"');
  });

  it('verifies trip functions are declared and exposed in main.js', () => {
    const js = appSource;

    expect(js).toContain('function tcSetTripsView');
    expect(js).toContain('function _tcGetTripsSummaryAll');
    expect(js).toContain('function tcRenderQuickTripChips');
    expect(js).toContain('function tcUpdateTripSelectedPreview');
    expect(js).toContain('function tcOpenTripDropdown');
    expect(js).toContain('function tcFilterTripDropdown');
    expect(js).toContain('function tcSelectTripOption');
    expect(js).toContain('function exportTripCSV');
    expect(js).toContain('function setTripBudgetPrompt');
  });
});
