import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { extractDecl } from './helpers/extract-decl.js';

// Switching between the two is driven for real in fair-setup.test.js.
describe('the register and the fair set-up share one tab', () => {
  const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
  const pages = fs.readFileSync(path.resolve('src/app/pages.js'), 'utf8');

  it('has a button and a panel for each', () => {
    for (const tab of ['register', 'fairkit']) {
      expect(html).toContain(`id="btn-pos-subtab-${tab}"`);
      expect(html).toContain(`id="pos-subpanel-${tab}"`);
      expect(html).toContain(`data-action='["switchPOSSubTab","${tab}"]'`);
    }
    expect(html).toContain('id="m-fair-kit"');
  });

  it('is opened by the page switcher, and the page may call it', () => {
    expect(pages).toMatch(/import \{[^}]*\bswitchPOSSubTab\b[^}]*\} from '\.\.\/features\/fair-setup\.js'/);
    expect(pages).toContain('switchPOSSubTab(activePOSSubTab)');
    const exposed = extractDecl('startPageNames');
    expect(exposed).toContain('switchPOSSubTab');
  });
});
