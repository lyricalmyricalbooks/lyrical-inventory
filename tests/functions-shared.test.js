// The server runs its own copies of a few src/lib files (scripts/sync-functions-shared.mjs). If one starts to use a file that
// is not copied with it, the whole server stops starting, and nothing in the app itself shows that.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '..');
const shared = path.join(root, 'functions/src/shared');

it('the server\'s copies match the app\'s', () => {
  expect(() => execFileSync(process.execPath, [path.join(root, 'scripts/sync-functions-shared.mjs'), '--check'], { stdio: 'pipe' })).not.toThrow();
});

it('the server\'s copies only use each other', () => {
  const missing = fs.readdirSync(shared).filter((f) => f.endsWith('.js')).flatMap((file) =>
    [...fs.readFileSync(path.join(shared, file), 'utf8').matchAll(/^(?:import|export)\s(?:[^'\n]*?\sfrom\s)?'(\.[^']+)'/gm)]
      .filter((m) => !fs.existsSync(path.resolve(shared, m[1]))).map((m) => `${file} needs ${m[1]}`));
  expect(missing).toEqual([]);
});
