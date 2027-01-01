// @vitest-environment node
// Every screen the code can draw is on screens/lists/app.txt, so a redesign can say what it hasn't looked at.
// A new one fails here: run `node screens/list.mjs` and commit the list (screens/README.md).
import { cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { judge } from '../screens/compare.mjs';
import { LIST, listText, notListed, stamp } from '../screens/list.mjs';

it('the code draws no screen that is not on the list', () => {
  expect(notListed(), 'new screen: run `node screens/list.mjs` and commit screens/lists/app.txt').toEqual([]);
}, 60000);

it('catches a new pop-up, menu, tab, question and email', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'screens-'));
  try {
    mkdirSync(path.join(root, 'src/app'), { recursive: true });
    cpSync('src/app/pages.js', path.join(root, 'src/app/pages.js'));
    writeFileSync(path.join(root, 'index.html'), '<div class="overlay" id="m-old"></div>');
    const list = path.join(root, 'list.txt');
    writeFileSync(list, listText(root));
    writeFileSync(path.join(root, 'src/new.js'), `function open(el) {
      el.innerHTML = '<div class="overlay" id="m-new"></div><div class="x-menu"></div><button role="tab" id="t-new">New</button>';
      confirmDialog('Delete the new thing?');
      send({ subject: 'A new letter' });
    }`);
    expect(notListed(root, list).map((l) => l.split(':')[0]).sort()).toEqual(['ask', 'email', 'menu', 'popup', 'tab']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

it('marks the practice copy without moving lines', () => {
  const marked = stamp('src/x.js', 'const a = `é<details>\n</details>`;\nconst d = document.createElement("dialog");');
  expect(marked).toContain('<details data-scr-at="src/x.js:1:13">');
  expect(marked).toContain('window.__scrAt("src/x.js:3:11",document.createElement("dialog"))');
  expect(LIST.endsWith(path.join('lists', 'app.txt'))).toBe(true);
});

it('a redesign is not finished while a screen did not change, kept an old value, vanished or was never opened', () => {
  const view = (file, ink) => ({ file, colours: [ink], fonts: [], corners: [], tokens: {} });
  const shots = (ink, list) => ({ screens: list.map(([name, file]) => ({ key: name, name, views: { day: { ...view(file, name === 'skipped' ? 'old' : ink), tokens: { '--ink': { kind: 'colour', value: ink } } } } })) });
  const before = shots('old', [['home', 'a'], ['skipped', 'b'], ['gone', 'c']]);
  const after = shots('new', [['home', 'd'], ['skipped', 'b']]);
  const r = judge(before, after, { same: (a, b) => a === b, never: [{ id: 'popup:x', kind: 'popup' }] });
  expect([r.unchanged, r.old.map((o) => o.name), r.missing, r.unseen]).toEqual([['skipped'], ['skipped'], ['gone'], ['popup:x']]);
});
