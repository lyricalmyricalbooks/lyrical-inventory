import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { readStyles } from './helpers/styles.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const html = readFileSync(path.join(root, 'index.html'), 'utf8');
const styles = readStyles();
const receipts = readFileSync(path.join(root, 'src/features/receipts.js'), 'utf8');

test('email importer has a separate Gmail no-AI mode and a scrollable results list', () => {
  expect(html).toMatch(/id="email-tab-direct"[\s\S]*?Gmail Import/);
  expect(html).toMatch(/id="email-panel-direct"/);
  expect(html).toMatch(/No AI reads this mail/);
  expect(html).toContain(`data-action='["handleEmailImportPrimaryAction"]'`);

  // Lives inline in its Tax Centre sub-tab now, not a floating dialog — the
  // results list still bounds itself to a sensible scroll height so a long
  // Gmail search doesn't push the primary action off the screen.
  const resultsRule = styles.match(/^\.email-results-viewport \{([\s\S]*?)\n\}/m)?.[1] || '';
  expect(resultsRule).toMatch(/overflow-y:\s*auto/);
  expect(resultsRule).toMatch(/max-height:/);
});

test('direct Gmail import archives originals without using the AI extraction path', () => {
  const directImport = receipts.match(/async function importDirectGmailEmails\(\)\s*\{([\s\S]*?)\n\}\s*\n\s*async function importEmailReceiptDrafts\(/)?.[1] || '';
  expect(directImport).toContain('_fetchEmailContent');
  expect(directImport).toContain('_saveDraftReceiptFiles');
  expect(directImport).toContain('amountUnknown: true');
  expect(directImport).toContain('importedWithoutAi: true');
  expect(directImport).not.toContain('_callAiForReceipts');
});
