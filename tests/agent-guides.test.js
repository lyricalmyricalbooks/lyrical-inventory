import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Two full copies of the rules drifted apart once (one still described a retired design). CLAUDE.md is the one guide.
const at = (path) => resolve(process.cwd(), path);

describe('agent guides', () => {
  it('keeps every rule in CLAUDE.md, with no AGENTS.md beside it (owner, 25 December 2026)', () => {
    expect(existsSync(at('AGENTS.md')), 'Put rules in CLAUDE.md').toBe(false);
  });

  it('keeps CLAUDE.md short enough to load on every task', () => {
    expect(readFileSync(at('CLAUDE.md'), 'utf8').length, 'Move detail to docs/, .agents/skills/ or a CLAUDE.md beside the code').toBeLessThan(18_000);
  });

  it('sends anyone changing a screen to the style guide, which keeps the owner\'s never-restyle pages', () => {
    expect(readFileSync(at('CLAUDE.md'), 'utf8')).toContain('src/styles/CLAUDE.md');
    const styles = readFileSync(at('src/styles/CLAUDE.md'), 'utf8');
    for (const page of ['sign-in page', 'Open Call page', 'Shipping and the Tax Centre']) expect(styles).toContain(page);
  });
});
