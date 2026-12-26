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
    expect(readFileSync(at('CLAUDE.md'), 'utf8').length, 'Move detail to docs/ or .agents/skills/').toBeLessThan(20_500);
  });
});
