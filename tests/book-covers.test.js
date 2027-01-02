// A book's cover is the website's photo of it, over the printed one, on every page that is already drawn or drawn later.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadApp } from './helpers/load-app.js';

let bento, heard;
// As the app hears it: the watch on what the website last sent.
const send = (linked) => heard({ website: null, app: null, catalog: { at: new Date().toISOString(), books: [], linked } });
const row = (cover, over = {}) => ({ inventoryBookId: 'harbour', title: 'Harbour Lights', isbn: '', cover, ...over });
const photoIn = (html) => { const t = document.createElement('template'); t.innerHTML = html; return t.content.querySelector('img')?.getAttribute('src') || ''; };

beforeAll(async () => {
  await loadApp({ books: [{ id: 'harbour', title: 'Harbour Lights', author: 'M. Okafor', isbn: '978-1-23456-789-7' }, { id: 'meadow', title: 'Meadow', author: 'A. Ruiz' }, { id: 'tide-hb', title: 'Tide', author: 'B' }, { id: 'tide-pb', title: 'Tide', author: 'B' }], overrides: { watchWebsiteLinkStatus: (cb) => { heard = cb; return () => {}; } } });
  bento = await import('../src/features/bento.js');
  await vi.waitFor(() => { if (!heard) throw new Error('the app is not watching yet'); }, { timeout: 8000 });
});
beforeEach(() => { document.getElementById('cover-try')?.remove(); send([]); });

describe('covers from the website', () => {
  it('shows the photo of the linked book, and the printed cover where there is none', () => {
    send([row('https://x.test/a.webp')]);
    expect(photoIn(bento.bookCoverHtml('harbour'))).toBe('https://x.test/a.webp');
    expect(photoIn(bento.coverHtml({ title: 'Harbour Lights' }))).toBe('https://x.test/a.webp');
    expect(photoIn(bento.bookCoverHtml('meadow'))).toBe('');
    expect(bento.bookCoverHtml('meadow')).toContain('<b>Meadow</b>');
  });
  it('finds a book the website has not linked by its ISBN, and never gives a stranger somebody else’s photo', () => {
    send([row('https://x.test/i.webp', { inventoryBookId: 'other', isbn: '9781234567897' })]);
    expect(photoIn(bento.bookCoverHtml('harbour'))).toBe('https://x.test/i.webp');
    expect(photoIn(bento.coverHtml({ title: 'Not in the catalogue' }, 0))).toBe('');
  });
  it('never puts one edition’s photo on another that shares its title', () => {
    send([row('https://x.test/hb.webp', { inventoryBookId: 'tide-hb' }), row('https://x.test/pb.webp', { inventoryBookId: 'tide-pb' })]);
    expect(photoIn(bento.coverHtml({ title: 'Tide', author: 'B' }, 3))).toBe('');
    expect(photoIn(bento.coverHtml({ id: 'tide-pb', title: 'Tide' }))).toBe('https://x.test/pb.webp');
  });
  it('refuses an address that is not a plain https one', () => {
    send([row('javascript:alert(1)')]);
    expect(photoIn(bento.bookCoverHtml('harbour'))).toBe('');
  });
  it('brings covers already on the page up to date: added, changed, then taken away', () => {
    document.body.insertAdjacentHTML('beforeend', `<div id="cover-try">${bento.bookCoverHtml('harbour')}</div>`);
    const now = () => [...document.querySelectorAll('#cover-try img')].map((i) => i.getAttribute('src'));
    expect(now()).toEqual([]);
    send([row('https://x.test/a.webp')]); expect(now()).toEqual(['https://x.test/a.webp']);
    send([row('https://x.test/b.webp')]); expect(now()).toEqual(['https://x.test/b.webp']);
    send([row('')]); expect(now()).toEqual([]);
  });
});
