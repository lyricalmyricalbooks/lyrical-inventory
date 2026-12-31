import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const html = readFileSync(path.join(__dirname, '../index.html'), 'utf8');

test('the toast and the update banner are siblings after the app, so ~ selectors reach them', () => {
  const app = html.indexOf('<div id="pw-app"');
  const appEnd = html.indexOf('<div id="pwa-update-prompt"');
  expect(app).toBeGreaterThan(-1);
  expect(appEnd).toBeGreaterThan(app);
  expect(html.indexOf('<div class="toast" id="toast"')).toBeGreaterThan(appEnd);
});

