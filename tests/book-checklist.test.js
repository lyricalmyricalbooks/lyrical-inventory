// What counts as done on a new book's checklist, and what a book with one shows and saves in the real app.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bookSteps, checklistOn, checklistView, givenAway, libraryCopies, libraryRule } from '../src/lib/book-checklist.js';
import { loadApp, makeBook } from './helpers/load-app.js';

const money = (n) => `CA$${n}`;
const READY = { state: 'known', entry: { included: true, blocks: [], record: {} } };
const PAGE = { inventoryBookId: 'harbour', bookId: 'w1', price: 24, status: 'published' };
const gift = (qty, notes = '', more = {}) => ({ gratuity: true, qty, notes, ...more });
const book = (more = {}) => makeBook({ isbn: '978-1-7700-0101-4', maxPrint: 120, checklist: { on: true }, ...more });
const steps = (more = {}) => bookSteps({ book: book(), hist: [], booknet: READY, linked: [PAGE], money, ...more });
const step = (id, more) => steps(more).find((s) => s.id === id);

describe('what the library is owed', () => {
  it('is 2 from 100 printed, 1 from 4, none under 4, and the most when the run is not known', () => {
    expect([100, 120, 99, 4, 3, 0, undefined, 'x'].map(libraryCopies)).toEqual([2, 2, 1, 1, 0, 2, 2, 2]);
    expect(libraryRule(120)).toBe('You printed 120, so Library and Archives Canada asks for 2 copies. Under 100, it’s 1.');
    expect(libraryRule(60)).toContain('asks for 1 copy. From 100, it’s 2.');
  });
  it('is counted from the gifts themselves, apart from press copies, leaving voided ones out', () => {
    expect(givenAway([gift(2, 'Library and Archives Canada · Legal deposit'), gift(1, 'library and archives canada', { voided: true }), gift(3, 'Quill'), { qty: 9 }])).toEqual({ library: 2, press: 3 });
    expect(step('library', { hist: [gift(1, 'Library and Archives Canada')] })).toMatchObject({ state: 'todo', words: '1 sent, 1 to go', left: 1 });
    expect(step('library', { hist: [gift(2, 'Library and Archives Canada')] })).toMatchObject({ state: 'done', words: '2 sent' });
    expect(step('library', { book: book({ maxPrint: 3 }) }).state).toBe('skip');
  });
});

describe('each step', () => {
  it('needs an ISBN', () => {
    expect(step('isbn').state).toBe('done');
    for (const isbn of ['—', '', undefined]) expect(step('isbn', { book: book({ isbn }) }).state).toBe('todo');
  });
  it('follows BookNet’s own reading of the book', () => {
    const at = (booknet) => { const { state, words } = step('booknet', { booknet }); return [state, words]; };
    expect(at(READY)).toEqual(['done', 'Ready in your file']);
    expect(at({ state: 'known', entry: { included: false, blocks: [{}, {}], record: {} } })).toEqual(['todo', '2 things missing']);
    expect(at({ state: 'known', entry: { included: false, blocks: [], record: { leaveOut: true } } })[0]).toBe('skip');
    expect(at({ state: 'known', entry: null })[0]).toBe('todo');
    expect(at({ state: 'loading' })).toEqual(['check', 'Checking']);
  });
  it('calls the website done only when the book can be bought there', () => {
    const at = (linked) => { const { state, words } = step('website', { linked }); return [state, words]; };
    expect(at([PAGE])).toEqual(['done', 'On sale at CA$24']);
    expect(at([PAGE, { ...PAGE, price: 90 }])).toEqual(['done', 'On sale from CA$24']);
    expect(at([{ ...PAGE, status: undefined }])[0]).toBe('done');
    expect(at([{ ...PAGE, status: 'draft' }])).toEqual(['todo', 'Still a draft']);
    expect(at([{ ...PAGE, status: 'archived' }])).toEqual(['todo', 'Archived on the website']);
    expect(at([{ ...PAGE, status: 'scheduled' }])).toEqual(['todo', 'Set to go live later']);
    expect(at([{ ...PAGE, price: null }])).toEqual(['todo', 'No price on it yet']);
    expect(at([{ ...PAGE, inventoryBookId: 'other' }])[0]).toBe('todo');
    expect(at(null)[0]).toBe('check');
  });
  it('leaves out what is not for this book, unless it was done anyway', () => {
    const view = checklistView(steps({ book: book({ checklist: { on: true, skip: ['press', 'isbn'] } }) }));
    expect(view).toMatchObject({ says: '3 of 4 done', finished: false });
    expect(view.next.id).toBe('library');
  });
  it('is finished when nothing is left, and never while something is still being looked up', () => {
    const hist = [gift(2, 'Library and Archives Canada'), gift(1, 'Quill')];
    expect(checklistView(steps({ hist })).finished).toBe(true);
    expect(checklistView(steps({ hist, linked: null }))).toMatchObject({ finished: false, next: null });
    expect(checklistView(steps({ hist, booknet: { state: 'failed' } }))).toMatchObject({ finished: false, next: { id: 'booknet', press: 'Try again' } });
    expect([{}, { checklist: { on: false } }, { checklist: { on: true, finished: '2027-01-01' } }].some(checklistOn)).toBe(false);
  });
});

describe('on the book’s page', () => {
  let app, list;
  const $ = (id) => document.getElementById(id);
  const tile = () => $('dash-new-book');
  const words = () => tile().textContent.replace(/\s+/g, ' ').trim();
  const state = () => app.main.states.harbour;
  const press = async (el) => { el.click(); await app.settle(20); };
  const button = (action, step = '', where = tile()) => where.querySelector(`[data-action="checklist.${action}"]${step ? `[data-step="${step}"]` : ''}`);

  beforeAll(async () => {
    app = await loadApp({ books: [makeBook({ isbn: '978-1-7700-0101-4', maxPrint: 120 })] });
    list = await import('../src/features/book-checklist.js');
  }, 30000);
  beforeEach(async () => {
    await vi.waitFor(() => { if (document.querySelector('.overlay.closing')) throw new Error('still closing'); });
    await app.resetBook('harbour', { stock: 120, sold: 0, revenue: 0, hist: [], stores: [], ledger: [], invoices: [] });
    app.main.BOOKS.harbour.checklist = undefined; delete app.cloud.catalog.harbour.checklist;
    app.main.switchBook('harbour'); app.main.switchTab('dashboard'); await app.settle(10);
  });

  it('is not there for a book from before it, and comes from the ⋯ menu', async () => {
    expect(tile().hidden).toBe(true);
    await press($('d-book-more-checklist'));
    expect(tile().hidden).toBe(false);
    expect(words()).toContain('National library copies');
    expect(app.cloud.catalog.harbour.checklist).toEqual({ on: true, skip: [] });
    await press(button('hide'));
    expect(tile().hidden).toBe(true);
    expect(app.cloud.catalog.harbour.checklist.on).toBe(false);
  });

  it('keeps what was left out when it is hidden and shown again, and a finished one starts over', async () => {
    const saved = () => app.main.BOOKS.harbour.checklist;
    await list.showChecklist('harbour'); await list.skipStep('harbour', 'booknet');
    await list.hideChecklist('harbour'); await list.showChecklist('harbour');
    expect(saved()).toEqual({ on: true, skip: ['booknet'] });
    app.cloud.catalog.harbour.checklist = { on: true, skip: ['booknet'], finished: '2027-01-01' };
    await list.showChecklist('harbour');
    expect(saved()).toEqual({ on: true, skip: [] });
  });

  it('takes the library’s copies off the stock as given away, and voiding them brings the step back', async () => {
    await list.showChecklist('harbour'); await app.settle(10);
    await list.skipStep('harbour', 'booknet'); await list.skipStep('harbour', 'website'); await app.settle(10);
    await press(button('do', 'library') || (() => { throw new Error(words()); })());
    expect($('lc-qty').value).toBe('2');
    expect($('lc-stock').textContent).toContain('118 will be left');
    await press($('lc-save'));
    expect(state().stock).toBe(118);
    expect(state().hist[0]).toMatchObject({ qty: 2, price: 0, gratuity: true, notes: 'Library and Archives Canada · Legal deposit' });
    expect(words()).toContain('2 sent');
    const { voidSale } = await import('../src/actions/sales-ledger.js');
    voidSale('harbour', state().hist[0]); app.main.updateDash?.(); list.renderBookChecklist();
    expect(words()).toContain('2 to send');
  });

  it('won’t send more than there are', async () => {
    await list.showChecklist('harbour'); state().stock = 1; await app.settle(5);
    await press(button('do', 'library'));
    expect($('lc-save').disabled).toBe(true);
    expect((await list.recordLibraryCopies('harbour', { qty: 2 })).ok).toBe(false);
    expect(state().hist).toHaveLength(0);
  });

  it('goes for good once all of it is done, and Undo brings it back', async () => {
    await list.showChecklist('harbour');
    for (const s of ['booknet', 'website', 'press']) await list.skipStep('harbour', s);
    const done = await list.recordLibraryCopies('harbour', { qty: 2 });
    await app.settle(20);
    expect(tile().hidden).toBe(true);
    expect(app.cloud.catalog.harbour.checklist.finished).toMatch(/^\d{4}-/);
    await done.undo(); await app.settle(20);
    expect(state().stock).toBe(120);
    expect(tile().hidden).toBe(false);
  });
});
