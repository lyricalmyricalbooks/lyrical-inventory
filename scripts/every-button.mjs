// Every button of the app beside the way the assistant does the same thing (scripts/every-button.map.mjs). A new button
// the assistant can't use, or a line about one that is gone, fails here, so nothing is left out by accident.
//
//   node scripts/every-button.mjs          the check (npm run lint:buttons, also in CI)
//   node scripts/every-button.mjs --list   what is still missing, one a line
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { calledNames } from './page-calls.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// The assistant's own panel is how it is asked, not something to ask it for.
// What draws text or runs the actions only names buttons in its comments.
const SKIP = ['src/agent', 'src/lib/actions.js', 'src/lib/html.js'].map(path.normalize);

const files = (dir) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((f) => {
  const at = path.join(dir, f.name);
  if (SKIP.includes(at)) return [];
  return f.isDirectory() ? files(at) : /\.(js|html)$/.test(f.name) ? [at] : [];
});

/** The names a page's markup runs when something is clicked, changed, typed or sent: inline calls and named actions. */
export function namesIn(text) {
  const names = new Set();
  // data-action="fair.pay", data-on-change="…": the name itself.
  for (const m of text.matchAll(/data-(?:action|on-change|on-input)=\\?["']([\w.-]+)\\?["']/g)) names.add(m[1]);
  // data-action='["saveInvoice","x"]' in a page, on.click('saveInvoice', id) in a template: the function's name.
  for (const name of [...calledNames(text, { page: true }), ...calledNames(text)]) names.add(name);
  // onclick="saveInvoice('x')": every call that isn't something's method.
  for (const m of text.matchAll(/\bon(?:click|change|submit|input|blur|keydown|drop)=(\\?)(["'])([\s\S]*?)\1\2/g)) {
    for (const call of m[3].matchAll(/(?<![\w.$])(?:window\.)?([A-Za-z_$][\w$]*)\s*\(/g)) names.add(call[1]);
  }
  for (const not of ['if', 'function', 'return', 'String', 'Number', 'parseInt', 'parseFloat', 'setTimeout', 'escapeHtml', 'esc', 'encodeURIComponent', 'alert', 'print']) names.delete(not);
  return names;
}

export function everyButton() {
  const found = new Map();
  for (const file of ['index.html', ...files('src')]) {
    for (const name of namesIn(fs.readFileSync(path.join(ROOT, file), 'utf8'))) if (!found.has(name)) found.set(name, file);
  }
  return found;
}

const abilities = async () => {
  const [changes, press, entries, jobs] = await Promise.all(['change-rules', 'press-rules', 'entries', 'jobs'].map((f) => import(`../src/agent/${f}.js`)));
  const { BANK_CHANGES } = await import('../src/agent/change-bank.js');
  const { settingsTool } = await import('../src/agent/change-settings.js');
  const { STEPS } = await import('../src/agent/steps/index.js');
  return new Set([
    ...STEPS,
    ...changes.CHANGES, ...BANK_CHANGES, ...press.JOBS, ...entries.ENTRY_TYPES, ...jobs.JOBS, 'proposeEdits',
    ...settingsTool.parameters.properties.changes.items.properties.do.enum,
  ]);
};

/** What is wrong with the map, in words: buttons it leaves out, names it still has, and abilities there are none of. */
export async function problems(found, map, can) {
  const named = new Map();
  const twice = [];
  const put = (names, where) => { for (const n of names) { if (named.has(n)) twice.push(n); named.set(n, where); } };
  put(map.LOOKS, 'LOOKS');
  for (const group of ['BY', 'OWN', 'NOT_YET']) for (const [k, names] of Object.entries(map[group])) put(names, `${group}: ${k}`);
  return {
    missing: [...found].filter(([n]) => !named.has(n) && !map.LOOKS_LIKE.test(n)).map(([n, file]) => `${n} (${file})`),
    gone: [...named.keys()].filter((n) => !found.has(n)),
    twice,
    unable: Object.keys(map.BY).filter((k) => !can.has(k)),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const map = await import('./every-button.map.mjs');
  const found = everyButton();
  if (process.argv.includes('--list')) {
    for (const [where, names] of Object.entries(map.NOT_YET)) console.log(`${where} (${names.length})\n  ${names.join('\n  ')}`);
  }
  const wrong = await problems(found, map, await abilities());
  const say = {
    missing: 'Buttons the assistant knows nothing about. Put each in scripts/every-button.map.mjs, under what the assistant does instead:',
    gone: 'In scripts/every-button.map.mjs but no longer in the app. Take them out:',
    twice: 'In scripts/every-button.map.mjs twice:',
    unable: 'Named in scripts/every-button.map.mjs as something the assistant does, but it can not:',
  };
  for (const [k, list] of Object.entries(wrong)) if (list.length) console.error(`${say[k]}\n  ${list.join('\n  ')}`);
  const waiting = Object.values(map.NOT_YET).flat().length;
  if (Object.values(wrong).some((l) => l.length)) process.exitCode = 1;
  else console.log(`Every button OK: ${found.size} in the app, ${Object.values(map.BY).flat().length} the assistant does too, ${waiting} it can't do yet.`);
}
