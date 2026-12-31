// @vitest-environment node
// Corner sizes are named variables, so a redesign changes them in one place. See scripts/check-corners.mjs.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { cornerDecls, findTyped, SHEETS, typed } from '../scripts/check-corners.mjs';
import { readStyles } from './helpers/styles.js';

it('no screen style sheet types its own corner size', () => {
  expect(findTyped()).toEqual([]);
});

it('knows a typed size from a named one', () => {
  expect(['14px', '0 18px 18px 0', 'var(--os-r-field) 4px', '.5rem'].map(typed)).toEqual([true, true, true, true]);
  expect(['var(--os-r-field)', 'var(--os-r-tile, 10px)', 'calc(var(--os-r-tile) - 2px)', '0', '50%', 'inherit'].map(typed)).toEqual([false, false, false, false, false, false]);
  expect(cornerDecls('#tab-opencall .a{border-radius:5px} @media print{.b{border-radius:5px}} .c{border-radius:5px}', 'x.css')).toHaveLength(1);
  // A list shared with other screens is shared, even when it names one that keeps its own look.
  expect(cornerDecls('.tab-panel :is(.card, .oc-x){border-radius:5px} .a, #tab-opencall .b{border-radius:5px} .oc-a, :is(.oc-b, .auth-c){border-radius:5px}', 'x.css')).toHaveLength(2);
});

it('every corner variable a sheet uses is defined', () => {
  const defined = new Set([...readStyles().matchAll(/(--os-r-[a-z]+):/g)].map((m) => m[1]));
  const used = SHEETS().flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/var\((--os-r-[\w-]+)/g)].map((m) => m[1]));
  expect(used.filter((v) => !defined.has(v))).toEqual([]);
});
