import { describe, expect, it } from 'vitest';
import { namesIn, problems } from '../scripts/every-button.mjs';

describe('every button beside what the assistant does', () => {
  it('finds the names a button runs, inline or named', () => {
    const names = namesIn(`<button onclick="saveIt('x'); window.sendIt(1)">a</button><b data-action="fair.pay"></b>
      <input data-on-change="shop.pick" onchange="this.closest('p').remove(); if (ok(1)) go()">\${'<i onclick=\\'draw("a")\\'>'}`);
    expect([...names].sort()).toEqual(['draw', 'fair.pay', 'go', 'ok', 'saveIt', 'sendIt', 'shop.pick']);
  });

  it('names a new button, one that is gone, one listed twice and an ability there is none of', async () => {
    const map = { LOOKS_LIKE: /^open(?=[A-Z])/, LOOKS: ['peek'], BY: { cost: ['spend'], fly: ['takeOff'] }, OWN: { Keys: ['key'] }, NOT_YET: { Later: ['spend', 'old'] } };
    const found = new Map(['openBook', 'peek', 'spend', 'takeOff', 'key', 'brandNew'].map((n) => [n, 'a.js']));
    expect(await problems(found, map, new Set(['cost']))).toEqual({ missing: ['brandNew (a.js)'], gone: ['old'], twice: ['spend'], unable: ['fly'] });
  });
});
