import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { MAIN_JS_PATH } from './helpers/extract-decl.js';

// Switching between the two is driven for real in fair-setup.test.js.
describe('the register and the fair set-up share one tab', () => {
  const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
  const main = fs.readFileSync(MAIN_JS_PATH, 'utf8');

  it('has a button and a panel for each', () => {
    for (const tab of ['register', 'fairkit']) {
      expect(html).toContain(`id="btn-pos-subtab-${tab}"`);
      expect(html).toContain(`id="pos-subpanel-${tab}"`);
      expect(html).toContain(`onclick="switchPOSSubTab('${tab}')"`);
    }
    expect(html).toContain('id="m-fair-kit"');
  });

  it('is wired up in main.js', () => {
    expect(main).toMatch(/import \{[^}]*\bswitchPOSSubTab\b[^}]*\} from '\.\/features\/fair-setup\.js'/);
    expect(main).toContain('switchPOSSubTab(activePOSSubTab)');
    const exposed = main.match(/function exposeLegacyInlineHandlers\(\)\s*\{([\s\S]+?)\n\}/)[1];
    expect(exposed).toContain('switchPOSSubTab');
  });
});
