// The rules of CLAUDE.md that were only written down, checked on every change. They read the code itself, so a word in a
// comment is not taken for a call. The other rules have their own: layers, code-size, lazy-screens, page-policy,
// features-boundary.
import fs from 'node:fs';
import path from 'node:path';
import { parseAst } from 'vite';
import { describe, expect, it } from 'vitest';

const src = path.resolve(import.meta.dirname, '../src');
const files = fs.readdirSync(src, { recursive: true }).map((f) => String(f).replaceAll(path.sep, '/')).filter((f) => f.endsWith('.js')).sort();

/** Where a book may still be saved without `changeBook`: what it saves through, and whole books brought in or moved. */
const SAVES_A_BOOK = [
  'actions/change-book.js', 'app/load-books.js', 'app/move-to-firestore.js', 'core/book-saves.js',
  'core/missing-rates.js', 'features/book-catalogue.js', 'features/practice-books.js', 'features/sheet-restore.js',
];
/** Places that still write `innerHTML` themselves. Only ever lower this: new drawing goes through `draw` (lib/draw.js). */
const WRITES_MARKUP = 231;

const found = { boxes: [], saves: [], markup: [], vague: [] };
/** A question's button says what it does. "Yes, it arrived" answers the question; a bare "Yes" or "Continue" doesn't. */
const namesItsJob = (call) => {
  const options = call.arguments.flatMap((a) => (a.type === 'ObjectExpression' ? a.properties : []));
  const label = options.find((p) => /^(okLabel|confirmText)$/.test(p.key?.name));
  const passedOn = call.arguments.length > 1 && call.arguments[1].type === 'Identifier';
  return label ? !/^(ok|yes|confirm|continue|proceed)[.!]?$/i.test(label.value.value ?? '') : passedOn;
};
const nameOf = (node) => node.property?.name || node.property?.value;
for (const file of files) {
  const text = fs.readFileSync(path.join(src, file), 'utf8');
  const at = (node) => `${file}:${text.slice(0, node.start).split('\n').length}`;
  const visit = (node) => {
    if (node.type === 'CallExpression') {
      const to = node.callee;
      const own = to.type === 'Identifier' ? to.name : to.type === 'MemberExpression' && /^(window|globalThis|self)$/.test(to.object.name) ? nameOf(to) : '';
      if (/^(alert|confirm|prompt)$/.test(own) && file !== 'lib/modal.js') found.boxes.push(at(node));
      if (own === 'saveState') found.saves.push(file);
      if (own === 'confirmDialog' && file !== 'lib/modal.js' && !namesItsJob(node)) found.vague.push(at(node));
    }
    if (node.type === 'AssignmentExpression' && node.left.type === 'MemberExpression' && nameOf(node.left) === 'innerHTML' && file !== 'lib/draw.js') found.markup.push(at(node));
    for (const value of Object.values(node)) for (const child of Array.isArray(value) ? value : [value]) if (typeof child?.type === 'string') visit(child);
  };
  visit(parseAst(text));
}

describe('new code keeps to the house rules', () => {
  it('asks with the app\'s own pop-ups, never the browser\'s boxes', () => {
    expect(found.boxes, 'use confirmDialog or promptDialog (lib/modal.js)').toEqual([]);
  });

  it('names a question\'s button for what it does', () => {
    expect(found.vague, 'give confirmDialog an okLabel such as "Remove sale"').toEqual([]);
  });

  it('changes a book only through changeBook', () => {
    expect([...new Set(found.saves)], 'use changeBook (actions/change-book.js)').toEqual(SAVES_A_BOOK);
  });

  it('draws with draw(), so only what changed is made again', () => {
    expect(found.markup.length, `use draw(el, html) (lib/draw.js):\n${found.markup.join('\n')}`).toBeLessThanOrEqual(WRITES_MARKUP);
    expect(found.markup.length, 'well under the limit now: lower WRITES_MARKUP to match').toBeGreaterThan(WRITES_MARKUP - 15);
  });
});
