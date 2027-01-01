// The BookNet page in the real app: what it shows, saves and downloads.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';
import { cloud } from '../src/data/cloud.js';

let app;
let page;
const files = [];
const $ = (id) => document.getElementById(id);
const text = (sel) => document.querySelector(sel)?.textContent.replace(/\s+/g, ' ').trim() || '';
const press = async (el) => { el.click(); await app.settle(12); };
const button = (action, id, field) => document.querySelector(`[data-action="booknet.${action}"]${id ? `[data-id="${id}"]` : ''}${field ? `[data-field="${field}"]` : ''}`);
const readBlob = (blob) => new Promise((done) => { const r = new FileReader(); r.onload = () => done(r.result); r.readAsText(blob); });
const record = (id) => app.cloud.settings.booknetFeed.records.find((r) => r.id === id);

const BOOKS = [
  makeBook({ id: 'hound', title: 'The Hound', author: 'Ian Willms', isbn: '978-1-0691011-5-0', listPrice: 70 }),
  makeBook({ id: 'sistema', title: 'Sistema_non_autorizzato', author: 'Maria Luna Tucci', isbn: '—', listPrice: 55 }),
  makeBook({ id: 'tidal', title: 'Tidal Almanac', author: 'Ilse Varga', isbn: '—', listPrice: 18 }),
];

beforeAll(async () => {
  app = await loadApp({ books: BOOKS });
  page = await import('../src/features/booknet.js');
}, 30000);

beforeEach(async () => {
  // A closing pop-up finishes its animation before the next test opens it.
  await vi.waitFor(() => { if (document.querySelector('.overlay.closing')) throw new Error('still closing'); });
  files.length = 0;
  delete app.cloud.settings.booknetFeed;
  app.cloud.catalog.sistema.isbn = '—';
  app.main.BOOKS.sistema.isbn = '—';
  window.URL.createObjectURL = (blob) => { files.push(blob); return 'blob:onix'; };
  window.URL.revokeObjectURL = () => {};
  app.main.switchTab('booknet');
  await page.renderBookNet();
});
afterEach(() => { vi.restoreAllMocks(); });

describe('BookNet page', () => {
  it('lists the books that are ready, the ones left out and why, and writes nothing by being opened', () => {
    expect($('tab-booknet').classList.contains('active')).toBe(true);
    expect(text('.bk-lead')).toContain('8 books');
    expect($('booknet-body').textContent).toContain('It has no ISBN yet');
    expect($('booknet-body').textContent).toContain('Tidal Almanac');
    expect($('booknet-body').textContent).toContain('BookNet has CA$ 50.00. The app has CA$ 55.00.');
    expect(app.cloud.settings.booknetFeed).toBeUndefined();
  });

  it('downloads a numbered file, and the next one is one higher with a new name', async () => {
    const names = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click() { names.push(this.download); });
    await press(button('download'));
    await press(button('download'));
    expect(files).toHaveLength(2);
    expect(await readBlob(files[0])).toContain('<MessageNumber>3</MessageNumber>');
    expect(await readBlob(files[1])).toContain('<MessageNumber>4</MessageNumber>');
    expect(names[0]).toMatch(/^lyricalmyricalbooks_delta_\d{8}_\d{6}\.xml$/);
    expect(names[1]).not.toBe(names[0]);
    expect(app.cloud.settings.booknetFeed).toMatchObject({ messageNumber: 4, last: { n: 4, count: 8 } });
    expect(text('.bk-lead')).toContain('Nothing has changed since your last file');
  });

  it('makes no file when the saved details can’t be read', async () => {
    const load = cloud.loadSettings;
    cloud.loadSettings = async () => { throw new Error('offline'); };
    await press(button('download'));
    cloud.loadSettings = load;
    expect(files).toHaveLength(0);
    expect(app.cloud.settings.booknetFeed).toBeUndefined();
  });

  it('settles a price: the app’s once chosen, or never asked again once kept', async () => {
    await press(button('keep', 'sistema-non-autorizzato', 'price_cad'));
    expect(button('keep', 'sistema-non-autorizzato', 'price_cad')).toBeNull();
    expect(record('sistema-non-autorizzato').price_cad).toBe('50.00');
    delete app.cloud.settings.booknetFeed;
    await page.renderBookNet();
    await press(button('useApp', 'sistema-non-autorizzato', 'price_cad'));
    expect(record('sistema-non-autorizzato').price_cad).toBe('');
    expect(document.querySelector('.bk-row[data-id="sistema-non-autorizzato"]').textContent).toContain('CA$ 55.00');
  });

  it('puts a missing ISBN on the app’s own book', async () => {
    await press(button('isbnToApp', 'sistema-non-autorizzato'));
    expect(app.main.BOOKS.sistema.isbn).toBe('978-1-0691011-6-7');
    expect(button('isbnToApp', 'sistema-non-autorizzato')).toBeNull();
    expect(document.querySelector('.bk-row[data-id="sistema-non-autorizzato"]').textContent).toContain('978-1-0691011-6-7');
  });

  it('saves only what was changed, over what another device saved meanwhile', async () => {
    await press(button('keep', 'sistema-non-autorizzato', 'price_cad'));
    await press(document.querySelector('.bk-row[data-id="the-hound"]'));
    $('bk-f-thickness_mm').value = '18';
    app.cloud.settings.booknetFeed = structuredClone(app.cloud.settings.booknetFeed);
    record('the-hound').weight_gr = '999';
    await press(document.querySelector('[data-action="booknet.save"]'));
    expect(record('the-hound')).toMatchObject({ thickness_mm: '18', weight_gr: '999' });
  });

  it('won’t save a mistyped ISBN and says what is wrong beside it', async () => {
    await press(button('edit', 'tidal'));
    $('bk-f-isbn13').value = '978-1-0691011-5-1';
    await press(document.querySelector('[data-action="booknet.save"]'));
    expect(text('#m-booknet-edit .field-error')).toContain('has a typo');
    expect(app.cloud.settings.booknetFeed).toBeUndefined();
  });

  it('takes a new book in once its details are filled in', async () => {
    await press(button('edit', 'tidal'));
    $('bk-f-isbn13').value = '978-1-0691011-9-8';
    $('bk-f-product_form').value = 'BC';
    $('bk-f-publication_date').value = '2027-01';
    await press(document.querySelector('[data-action="booknet.save"]'));
    expect(record('tidal')).toMatchObject({ bookId: 'tidal', isbn13: '9781069101198', publication_date: '202701' });
    expect(text('.bk-lead')).toContain('9 books');
  });

  it('is part of the backup, and restoring an older one never lowers the file number', async () => {
    app.cloud.settings.booknetFeed = { v: 1, records: [{ id: 'the-hound', note: 'now' }], messageNumber: 9, last: null };
    const backup = app.window.buildBackupPayload();
    await app.window.applyBackupData({ ...backup, booknetFeed: { v: 1, records: [{ id: 'the-hound', note: 'then' }], messageNumber: 5, last: null } });
    expect(app.cloud.settings.booknetFeed).toMatchObject({ messageNumber: 9, records: [{ note: 'then' }] });
  });
});
