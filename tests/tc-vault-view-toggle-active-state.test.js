import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const html = readFileSync(path.join(__dirname, '../index.html'), 'utf8');

// Receipts Vault's "Overview & Storage" / "Receipt Gallery" switcher used to render
// as plain `.btn.sm` buttons with a JS-toggled `.active` class that no CSS rule ever
// targeted — so tapping between the two views gave no visual sign of which one was
// selected. The fix reuses the Business Trips view-switcher's proven segmented-track
// look (`.tc-trips-view-toggle` / `.tc-trips-view-btn`) rather than inventing a new one.

test('vault view buttons opt into the shared segmented-toggle styling, not the plain .btn', () => {
  expect(html).toMatch(/<div class="tc-vault-view-switch">/);
  expect(html).toMatch(
    /<button type="button" class="tc-vault-view-btn active" id="btn-vault-view-overview"/
  );
  expect(html).toMatch(
    /<button type="button" class="tc-vault-view-btn" id="btn-vault-view-gallery"/
  );
  // The old dead class combo must not come back.
  expect(html).not.toMatch(/class="btn sm active" id="btn-vault-view-overview"/);
});

