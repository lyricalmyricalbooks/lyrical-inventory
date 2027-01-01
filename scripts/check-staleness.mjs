// Weekly look at the things that go stale by the calendar rather than by a
// code change (run by the scheduled CI job, never on a PR):
//   · the Node version in .nvmrc nearing or past its end of support;
//   · the Firebase SDK the app loads from Google's CDN falling a major
//     version behind (dependabot can't see a CDN address).
// Each finding is a GitHub warning and a line in the run's summary. It never
// fails the run: these need a person to plan the upgrade, not a red badge.
//
//   node scripts/check-staleness.mjs            (looks up Firebase online)
//   node scripts/check-staleness.mjs --offline  (Node only)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// End of support for each Node major (nodejs.org/en/about/previous-releases).
export const NODE_EOL = { 20: '2026-04-30', 22: '2027-04-30', 24: '2028-04-30', 26: '2029-04-30' };
export const WARN_DAYS = 180;

export function nodeFinding(major, now = new Date()) {
  const eol = NODE_EOL[Number(major)];
  if (!eol) return `Node ${major} in .nvmrc isn't in this script's support table: check its end-of-support date and add it.`;
  const days = Math.ceil((Date.parse(`${eol}T00:00:00Z`) - now.getTime()) / 86400000);
  if (days < 0) return `Node ${major} (in .nvmrc) went out of support on ${eol}. Move .nvmrc to the current LTS.`;
  if (days <= WARN_DAYS) return `Node ${major} (in .nvmrc) goes out of support on ${eol}, in ${days} days. Plan the move to the next LTS.`;
  return '';
}

export function pinnedFirebase(source) {
  const m = String(source).match(/gstatic\.com\/firebasejs\/(\d+)\.(\d+)\.(\d+)\//);
  return m ? { major: Number(m[1]), version: `${m[1]}.${m[2]}.${m[3]}` } : null;
}

export function firebaseFinding(pinned, latest) {
  if (!pinned || !latest) return '';
  const latestMajor = Number(String(latest).split('.')[0]);
  if (!(latestMajor > pinned.major)) return '';
  return `The app loads Firebase ${pinned.version}, and ${latest} is out (a new major version). Read the release notes and move src/data/firebase/sdk.js and the service worker's cached copy together.`;
}

async function main() {
  const findings = [];
  const nvmrc = fs.readFileSync(path.join(root, '.nvmrc'), 'utf8').trim();
  findings.push(nodeFinding(nvmrc.replace(/^v/, '').split('.')[0]));
  if (!process.argv.includes('--offline')) {
    const pinned = pinnedFirebase(fs.readFileSync(path.join(root, 'src/data/firebase/sdk.js'), 'utf8'));
    try {
      const res = await fetch('https://registry.npmjs.org/firebase/latest');
      findings.push(firebaseFinding(pinned, (await res.json()).version));
    } catch (e) {
      console.log(`Couldn't look up the latest Firebase SDK: ${e.message}`);
    }
  }
  const real = findings.filter(Boolean);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  const lines = real.length ? real.map(f => `- ${f}`) : ['- Nothing is going stale.'];
  if (summary) fs.appendFileSync(summary, `### Calendar check\n${lines.join('\n')}\n`);
  for (const f of real) console.log(`::warning title=Going stale::${f}`);
  if (!real.length) console.log('Nothing is going stale.');
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) main();
