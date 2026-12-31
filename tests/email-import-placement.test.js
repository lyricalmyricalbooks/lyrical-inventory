import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const html = readFileSync(path.join(root, 'index.html'), 'utf8');

test('email receipt import is a dedicated Receipts sub-tab beside Receipts Vault', () => {
  const nav = html.match(/<div class="settings-sub-nav receipts-sub-nav"[\s\S]*?<\/div>/)?.[0];
  expect(nav).toBeTruthy();
  expect(nav).toMatch(/btn-recptab-vault/);
  expect(nav).toMatch(/btn-recptab-email-import/);
  expect(nav.indexOf('btn-recptab-email-import')).toBeGreaterThan(nav.indexOf('btn-recptab-vault'));
  expect(html).toMatch(/id="recp-sec-email-import"[^>]*role="tabpanel"/);
  expect(html).not.toMatch(/onclick="openEmailReceiptImportModal\(\)" title="Import expenses from forwarded receipt emails"/);
});

