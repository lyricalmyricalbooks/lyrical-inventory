// The practice copy of the phone app is made, and opens: scripts/phone-try/open.mjs makes it, starts it with no network and no
// storage, opens fourteen screens, rings up a sale and takes it back.
import { expect, it } from 'vitest';
import { execFile } from 'node:child_process';

it('builds the practice copy and opens it', async () => {
  const { code, said } = await new Promise((done) => {
    execFile(process.execPath, ['scripts/phone-try/open.mjs'], { cwd: process.cwd(), maxBuffer: 4e6 }, (error, out, err) => done({ code: error ? 1 : 0, said: `${out}${err}` }));
  });
  expect(code, said).toBe(0);
  expect(said).toContain('✓ taking it back puts it on the shelf again');
}, 90000);
