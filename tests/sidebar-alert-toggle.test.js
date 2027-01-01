import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dirname = path.dirname(fileURLToPath(import.meta.url));
const html = fs.readFileSync(path.join(dirname, '../index.html'), 'utf8');

describe('sidebar alert control', () => {
  it('lives in the sidebar account menu, not the navigation list', () => {
    expect(html).toMatch(/id="sidebar-alert-toggle"[\s\S]*?role="menuitemcheckbox"[\s\S]*?aria-checked="false"/);
    expect(html).toContain(`data-action='["toggleSidebarAlerts"]'`);
    const menu = html.slice(html.indexOf('id="side-acct-menu"'), html.indexOf('</aside>'));
    expect(menu).toContain('id="sidebar-alert-toggle"');
    const navs = html.slice(html.indexOf('<aside id="pub-sidebar"'), html.indexOf('id="side-acct"'));
    expect(navs).not.toContain('sidebar-alert-toggle');
  });
});
