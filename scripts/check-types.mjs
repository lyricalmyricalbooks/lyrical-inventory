#!/usr/bin/env node
/**
 * Type-check every file in src/ and refuse anything new.
 *
 *   node scripts/check-types.mjs            fails when a file reports more than it did
 *   node scripts/check-types.mjs --list src/lib/money.js   what a file still reports
 *   node scripts/check-types.mjs --update   lower the counts after fixing some
 *
 * scripts/types-baseline.json holds, for each file that isn't clean yet, how
 * often it breaks each rule. A file that isn't in it must stay clean. The
 * counts only go down: --update refuses to raise one, so new code can't be
 * waved through by accident.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = path.join(ROOT, 'scripts/types-baseline.json');

// A name that doesn't exist crashes the moment that line runs, so it is never let in.
export const NEVER = new Set(['TS2304', 'TS2552']);

/** tsc's lines, as { file, line, code, text }. */
export function parseReport(output) {
  return output.split('\n').flatMap((row) => {
    const m = row.match(/^(.+?)\((\d+),\d+\): error (TS\d+): (.*)$/);
    return m ? [{ file: m[1].replace(/\\/g, '/'), line: Number(m[2]), code: m[3], text: m[4] }] : [];
  });
}

/** { file: { code: count } }, in a steady order. */
export function countByFile(found) {
  const counts = {};
  for (const { file, code } of [...found].sort((a, b) => a.file.localeCompare(b.file) || a.code.localeCompare(b.code))) {
    counts[file] ||= {};
    counts[file][code] = (counts[file][code] || 0) + 1;
  }
  return counts;
}

/** What got worse, and what got better, against the counts on record. */
export function compare(now, before) {
  const worse = [];
  const better = [];
  for (const file of new Set([...Object.keys(now), ...Object.keys(before)])) {
    for (const code of new Set([...Object.keys(now[file] || {}), ...Object.keys(before[file] || {})])) {
      const is = now[file]?.[code] || 0;
      const was = before[file]?.[code] || 0;
      if (is > was || (is && NEVER.has(code))) worse.push({ file, code, is, was });
      else if (is < was) better.push({ file, code, is, was });
    }
  }
  return { worse, better };
}

function main(args) {
  const run = spawnSync(process.execPath, [path.join(ROOT, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.json', '--pretty', 'false'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 });
  const output = `${run.stdout || ''}${run.stderr || ''}`;
  const found = parseReport(output);
  // tsc failing without a report means it never checked anything.
  if (run.error || (run.status && !found.length)) {
    console.error(output || String(run.error));
    return 1;
  }

  const listed = args.indexOf('--list');
  if (listed >= 0) {
    const file = args[listed + 1];
    for (const f of found) if (!file || f.file === file) console.log(`${f.file}:${f.line} ${f.code} ${f.text}`);
    return 0;
  }

  const now = countByFile(found);
  const first = !fs.existsSync(BASELINE);
  const { worse, better } = compare(now, first ? now : JSON.parse(fs.readFileSync(BASELINE, 'utf8')));
  if (worse.length) {
    console.error('✗ check-types: new problems. Fix them; the counts only go down.\n');
    for (const { file, code, is, was } of worse) {
      console.error(`${file}: ${code} ${was} → ${is}`);
      for (const f of found) if (f.file === file && f.code === code) console.error(`    ${f.file}:${f.line} ${f.text}`);
    }
    return 1;
  }
  if (args.includes('--update')) fs.writeFileSync(BASELINE, `${JSON.stringify(now, null, 1)}\n`);
  const left = `${found.length} older reports in ${Object.keys(now).length} files`;
  if (better.length && !args.includes('--update')) {
    console.error(`✗ check-types: ${better.length} counts went down. Keep it that way: node scripts/check-types.mjs --update`);
    return 1;
  }
  console.log(`✓ check-types: nothing new (${left})`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
