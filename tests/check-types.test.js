// The type check over the whole app only ever gets stricter.
import { describe, expect, it } from 'vitest';
import { compare, countByFile, parseReport } from '../scripts/check-types.mjs';

const OUTPUT = [
  "src/lib/a.js(3,5): error TS2339: Property 'x' does not exist on type '{}'.",
  "src/lib/a.js(9,1): error TS2339: Property 'y' does not exist on type '{}'.",
  '  an explanation of the line above',
  "src\\lib\\b.js(1,2): error TS2554: Expected 0 arguments, but got 1.",
].join('\n');

describe('the type check', () => {
  it('counts what each file reports, whichever system it runs on', () => {
    expect(countByFile(parseReport(OUTPUT))).toEqual({ 'src/lib/a.js': { TS2339: 2 }, 'src/lib/b.js': { TS2554: 1 } });
  });

  it('refuses one more in a file, a new kind, and a file that was clean', () => {
    const before = { 'a.js': { TS2339: 2 } };
    expect(compare({ 'a.js': { TS2339: 2 } }, before)).toEqual({ worse: [], better: [] });
    expect(compare({ 'a.js': { TS2339: 3 } }, before).worse).toHaveLength(1);
    expect(compare({ 'a.js': { TS2339: 1, TS2554: 1 } }, before).worse).toEqual([{ file: 'a.js', code: 'TS2554', is: 1, was: 0 }]);
    expect(compare({ ...before, 'b.js': { TS2339: 1 } }, before).worse).toEqual([{ file: 'b.js', code: 'TS2339', is: 1, was: 0 }]);
  });

  it('notices when some were fixed, so the count can come down', () => {
    expect(compare({}, { 'a.js': { TS2339: 2 } }).better).toEqual([{ file: 'a.js', code: 'TS2339', is: 0, was: 2 }]);
  });

  it('never accepts a name that does not exist, even one on record', () => {
    const missing = { 'a.js': { TS2304: 1 } };
    expect(compare(missing, missing).worse).toHaveLength(1);
  });
});
