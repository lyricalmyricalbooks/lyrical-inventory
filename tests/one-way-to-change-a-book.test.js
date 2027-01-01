// A book's records are changed in src/actions, through changeBook: completely or not at all, and saved once.
// These screens still change and save a book by themselves. Each is moved over in turn, so a number here only goes
// down, and a file that is not listed may not save a book at all.
import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

const src = path.resolve(import.meta.dirname, '../src');
const STILL_SAVING = {
  'features/bigcartel.js': 5,
  'features/book-catalogue.js': 1,
  'features/practice-books.js': 1,
  'features/sheet-restore.js': 2,
  'app/load-books.js': 1,
  'app/move-to-firestore.js': 2,
};

it('no other file saves a book itself', () => {
  const found = {};
  for (const dir of ['features', 'agent', 'app']) {
    for (const file of fs.readdirSync(path.join(src, dir)).filter((f) => f.endsWith('.js'))) {
      const calls = fs.readFileSync(path.join(src, dir, file), 'utf8').replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, '').match(/\bsaveState\(/g);
      if (calls) found[`${dir}/${file}`] = calls.length;
    }
  }
  expect(found, 'Use changeBook from src/actions/change-book.js; when a number went down, lower it here').toEqual(STILL_SAVING);
});
