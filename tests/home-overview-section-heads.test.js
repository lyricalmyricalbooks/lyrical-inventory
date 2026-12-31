import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

// Resolved via __dirname rather than `new URL(..., import.meta.url)`: under the
// jsdom test environment the global URL is jsdom's, and node:fs / fileURLToPath
// reject a foreign URL object with "must be of scheme file". Passing a string
// keeps node's own parser in play, and matches how the rest of tests/ does it.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const html = readFileSync(path.join(__dirname, '../index.html'), 'utf8').replace(/\r\n/g, '\n');

/** The "All books" landing screen, sliced out of index.html by its panel id. */
function overviewPanel() {
  const start = html.indexOf('<div class="tab-panel active" id="tab-all-overview">');
  const end = html.indexOf('<!-- DASHBOARD (per book) -->', start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

test('the three landing-screen sections share one section-head pattern', () => {
  const panel = overviewPanel();

  // Catalogue and channel-mix sections gained the head the consignment panel
  // already had; before this they were bare `.sect` micro-labels.
  expect(panel).toMatch(/<div class="sec-head">/);
  expect(panel).toMatch(/<div class="sec-head is-muted">/);

  // All three headings sit on the app's serif section tier, not the 9px label
  // tier — that mismatch is the thing this change exists to fix.
  const serifHeads = panel.match(/class="section-hed [\w -]*"/g) || [];
  expect(serifHeads).toHaveLength(3);
  expect(panel).toMatch(/class="section-hed sec-head-title">All books</);
  expect(panel).toMatch(/class="section-hed sec-head-title">Where your sales come from</);
  expect(panel).toMatch(/class="section-hed consignment-summary-title">Books in shops</);

  // No section on this screen may fall back to the micro-label tier.
  expect(panel).not.toMatch(/class="sect[">\s]/);
  expect(panel).not.toMatch(/class="sect consignment-summary-title"/);

  // Each head carries a kicker with its dot, and a line of subcopy.
  expect(panel.match(/class="sec-kicker"/g) || []).toHaveLength(2);
  expect(panel.match(/class="sec-kicker-dot"/g) || []).toHaveLength(2);
  expect(panel.match(/class="section-subcopy"/g) || []).toHaveLength(2);
});

