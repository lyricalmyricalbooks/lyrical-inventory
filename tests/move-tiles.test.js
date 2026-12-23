import { describe, expect, it } from 'vitest';
import { moveHtml } from '../src/features/bento.js';

describe('moveHtml: what a send, sale or return will move', () => {
  it('says where the copies go in words as well as an arrow', () => {
    const html = moveHtml([{ label: 'With you', from: 51, to: 41, tone: 'mint' }, { label: 'On their shelf', from: 6, to: 16, tone: 'sky' }]);
    const box = document.createElement('div');
    box.innerHTML = html;
    expect([...box.querySelectorAll('small')].map(e => e.textContent)).toEqual(['With you', 'On their shelf']);
    box.querySelectorAll('[aria-hidden]').forEach(e => e.remove());
    expect([...box.querySelectorAll('b')].map(e => e.textContent)).toEqual(['51 to 41', '6 to 16']);
  });

  it('shows money as given and never as markup', () => {
    expect(moveHtml([{ label: '<b>x', text: 'CA$14.40', tone: 'mint' }])).toContain('&lt;b&gt;x');
    expect(moveHtml([{ label: 'You’re owed', text: 'CA$14.40', tone: 'mint' }])).toContain('CA$14.40');
  });
});
