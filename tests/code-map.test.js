// The map of the code, docs/code-map.md: every file with the first sentence of the note at its top. It is written from the
// files themselves, so it can't fall behind: `npm run map` after adding, moving or renaming one.
import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

const src = path.resolve(import.meta.dirname, '../src');
const FOLDERS = {
  '': 'Starting the app',
  app: 'Joins it up: pages, sign-in, what the buttons may call',
  'app/phone': 'The phone app: its own screens below 769px',
  actions: 'What may be done to a book, always through changeBook',
  core: 'The books, saving, who is signed in',
  features: 'One file per screen or job',
  agent: 'The assistant',
  'agent/steps': 'The small steps the assistant can put behind a button',
  'agent/views': "The assistant's pages and cards, as markup",
  data: 'The doors to the cloud, this device and the Google Sheet',
  'data/firebase': 'The cloud, behind its door (data/cloud.js)',
  lib: 'Helpers that know nothing about the app',
  'lib/carriers': 'The shipping companies',
};
const LONGEST = 240;

const files = fs.readdirSync(src, { recursive: true }).map((f) => String(f).replaceAll(path.sep, '/'))
  .filter((f) => f.endsWith('.js')).sort();

/** The first sentence of the comment a file opens with, or '' when it opens with code. */
function purpose(file) {
  const top = fs.readFileSync(path.join(src, file), 'utf8').match(/^(?:\/\*[\s\S]*?\*\/|(?:\/\/.*\n)+)/)?.[0] || '';
  const lines = top.split('\n').map((l) => l.replace(/^\s*(?:\/\/|\/\*+|\*+\/?)\s?|\s*\*\/\s*$/g, '').trim());
  // A line drawn across is a title, not a sentence.
  const from = lines.findIndex((l) => l && !/^[─\s]/.test(l));
  if (from < 0) return '';
  const to = lines.findIndex((l, i) => i > from && !l);
  const text = lines.slice(from, to < 0 ? undefined : to).join(' ').replace(/^[\w-]+\.js\s+—\s+/, '');
  const first = text.split(/(?<=[.?!])\s+(?=[A-Z`"“])/)[0].replace(/[.:]$/, '');
  const sentence = first.charAt(0).toUpperCase() + first.slice(1);
  if (sentence.length <= LONGEST) return sentence;
  return `${sentence.slice(0, LONGEST).replace(/[\s,;:(]*\S*$/, '')}…`;
}

it('every file says what it is for, in the note at its top', () => {
  expect(files.filter((f) => !purpose(f))).toEqual([]);
});

it('the map is up to date (npm run map writes it again)', async () => {
  const folders = [...new Set(files.map((f) => path.posix.dirname(f).replace(/^\.$/, '')))];
  expect(folders.filter((f) => !FOLDERS[f]), 'say what a new folder is for, above').toEqual([]);
  const map = Object.keys(FOLDERS).filter((f) => folders.includes(f)).map((folder) => [
    `## src/${folder ? `${folder}/` : ''}`, '', `${FOLDERS[folder]}.`, '',
    ...files.filter((f) => path.posix.dirname(f) === (folder || '.')).map((f) => `- \`${path.posix.basename(f)}\` ${purpose(f)}`), '',
  ].join('\n')).join('\n');
  await expect(`# The map of the code\n\nWritten by \`npm run map\` from the note at the top of each file. Change the note, not this page.\n\n${map}`)
    .toMatchFileSnapshot('../docs/code-map.md');
});
