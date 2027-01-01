import { readFeatures } from './helpers/features.js';
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { appSource } from './helpers/extract-decl.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const indexContent = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');

// Device notifications (the phone's or computer's own pop-ups) go through
// lib/device-notify.js; the behaviour is in tests/device-notify.test.js.
describe('device notification wiring', () => {
  const read = (rel) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

  it('no feature builds a notification by hand, which Android refuses', () => {
    expect(read('src/main.js')).not.toContain('new Notification(');
    expect(readFeatures()).not.toContain('new Notification(');
  });

  it('the service worker handles a press, and loads the script that does it', () => {
    expect(read('vite.config.js')).toContain("importScripts: ['sw-notify.js']");
    const sw = read('public/sw-notify.js');
    expect(sw).toContain("addEventListener('notificationclick'");
    expect(sw).toContain("type: 'lm-notification-click'");
    // The destination rides along, both to an open app and on the address of a reopened one.
    expect(sw).toContain("type: 'lm-notification-click', tag, open");
    expect(sw).toContain("url.searchParams.set('open', JSON.stringify(open))");
  });

  it('the notifications panel carries both switches and a test button', () => {
    const panel = indexContent.slice(indexContent.indexOf('id="m-notifications"'), indexContent.indexOf('id="m-confirm"'));
    expect(panel).toContain('data-device-notify="orders" data-on-change="notify.switch"');
    expect(panel).toContain('data-device-notify="payments" data-on-change="notify.switch"');
    expect(panel).toContain('data-action="notify.test"');
    expect(appSource).toContain("'notify.switch':");
  });

  it('short messages are announced to screen readers', () => {
    expect(indexContent).toContain('<div class="toast" id="toast" role="status" aria-live="polite" aria-atomic="true"></div>');
  });
});
