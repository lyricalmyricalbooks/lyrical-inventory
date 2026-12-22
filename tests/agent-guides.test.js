import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Two full copies of the rules drifted apart once (one still described a retired design). There is one guide now.
const read = (path) => readFileSync(resolve(process.cwd(), path), 'utf8');

describe('agent guides', () => {
  it('keeps CLAUDE.md a thin file that loads AGENTS.md', () => {
    expect(read('CLAUDE.md')).toContain('@AGENTS.md');
    expect(read('CLAUDE.md').length, 'Put rules in AGENTS.md').toBeLessThan(3_000);
  });

  it('keeps AGENTS.md short enough to load on every task', () => {
    expect(read('AGENTS.md').length, 'Move detail to docs/ or .agents/skills/').toBeLessThan(20_000);
  });
});
