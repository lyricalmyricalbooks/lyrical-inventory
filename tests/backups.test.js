// Copies of everything, in the real app: making one, putting everything or one book back, and the spreadsheet.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';
import { cloud } from '../src/data/cloud.js';

let app;
let kept;
let files;
const $ = (id) => document.getElementById(id);
const read = (blob) => new Promise((done) => { const r = new FileReader(); r.onload = () => done(r.result); r.readAsText(blob); });
const sale = (num, qty = 1) => ({ num, qty, price: 40, date: '2026-12-01', chan: 'Direct' });
const booksNow = () => ({ bk: app.main.states.bk.hist.map((h) => h.num), other: app.main.states.other.hist.map((h) => h.num) });
const copies = () => app.cloud.settings.systemBackups || [];
/** Press a button that asks first, and say yes. */
const press = async (el) => { el.click(); await app.settle(4); app.answerConfirm(true); await app.settle(20); };

beforeAll(async () => {
  app = await loadApp({ books: [makeBook({ id: 'bk', title: 'Harbour Lights' }), makeBook({ id: 'other', title: 'Night Walks' })] });
}, 30000);

beforeEach(async () => {
  kept = {}; files = [];
  cloud.saveBackupSnapshot = async (id, snap) => { kept[id] = JSON.parse(JSON.stringify(snap)); };
  cloud.loadBackupSnapshot = async (id) => kept[id] || null;
  cloud.deleteBackupSnapshot = async (id) => { delete kept[id]; };
  window.URL.createObjectURL = (blob) => { files.push(blob); return 'blob:copy'; };
  window.URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  app.cloud.settings.systemBackups = [];
  await app.resetBook('bk', { hist: [sale('#1')], ledger: [], expenses: [] });
  await app.resetBook('other', { hist: [sale('#9')], ledger: [], expenses: [] });
  await window.loadSystemBackups();
  // Putting a copy back opens the app afresh a moment later; that part can't run here.
  const later = window.setTimeout;
  vi.spyOn(window, 'setTimeout').mockImplementation((fn, ms, ...rest) => (ms === 1500 ? 0 : later(fn, ms, ...rest)));
});
afterEach(() => { vi.restoreAllMocks(); });

describe('online copies', () => {
  it('says there are none yet, with a button that makes the first', async () => {
    const list = $('system-backup-list');
    expect(list.textContent).toContain('No online copies yet');
    list.querySelector('button').click();
    await app.settle(10);
    expect(copies()).toHaveLength(1);
    expect(list.textContent).toContain('Manual');
    expect(list.textContent).toContain('Restore 1 book');
    expect(kept[copies()[0].id].states.bk.hist[0].num).toBe('#1');
    // The list holds no whole copies: a year of them would not fit in one record.
    expect(copies()[0].snapshot).toBeUndefined();
  });

  it('makes one automatic copy a day', async () => {
    expect(await window.createSystemBackup('auto')).toBe(true);
    expect(await window.createSystemBackup('auto')).toBe(false);
    expect(copies()).toHaveLength(1);
  });

  it('keeps the newest 30 and removes the rest', async () => {
    app.cloud.settings.systemBackups = Array.from({ length: 30 }, (_, i) => ({ id: `old-${i}`, type: 'auto', createdAt: 1e12 - i * 864e5, bookCount: 2 }));
    kept['old-29'] = { BOOKS: {} };
    await window.loadSystemBackups();
    await window.createSystemBackup('manual');
    expect(copies()).toHaveLength(30);
    expect(copies().some((c) => c.id === 'old-29')).toBe(false);
    expect(kept['old-29']).toBeUndefined();
  });

  it('puts one book back and leaves the other as it is now', async () => {
    await window.createSystemBackup('manual');
    app.main.states.bk.hist = [];
    app.main.states.other.hist.push(sale('#10'));
    $('system-backup-list').querySelector('button').click();
    await app.settle(6);
    expect($('restore-book-list').textContent).toContain('Night Walks');
    const row = [...$('restore-book-list').querySelectorAll('.rb-row')].find((r) => r.textContent.includes('Harbour Lights'));
    await press(row.querySelector('button'));
    expect(booksNow()).toEqual({ bk: ['#1'], other: ['#9', '#10'] });
    expect(app.cloud.lastSave('bk').state.hist).toHaveLength(1);
    expect(app.toast()).toContain('safety backup saved');
    // The safety copy holds what was there just before.
    expect(Object.values(kept).some((c) => c.states.bk.hist.length === 0)).toBe(true);
  });

  it('puts everything back, books removed since and till-only books included', async () => {
    app.main.TAX_CENTER.businessExpenses = [{ id: 'ink', amount: 12 }];
    await window.createSystemBackup('manual');
    const copy = kept[copies()[0].id];
    copy.posExtra = { tote: { id: 'tote', title: 'Tote bag', sold: 3, revenue: 60 } };
    delete app.main.BOOKS.other;
    app.main.TAX_CENTER.businessExpenses = [];
    app.main.states.bk.hist = [];
    await press([...$('system-backup-list').querySelectorAll('button')].find((b) => b.textContent === 'Restore all'));
    expect(app.main.BOOKS.other.title).toBe('Night Walks');
    expect(app.main.posExtraBooks.tote.sold).toBe(3);
    expect(app.main.TAX_CENTER.businessExpenses).toEqual([{ id: 'ink', amount: 12 }]);
    expect(app.cloud.lastSave('bk').state.hist[0].num).toBe('#1');
    expect(app.cloud.settings.taxCenter.businessExpenses).toHaveLength(1);
  });

  it('keeps today’s till-only books when the copy is too old to have any', async () => {
    await app.main.putBackCatalog({ ...app.main.BOOKS }, { tote: { id: 'tote', title: 'Tote bag', sold: 3 } });
    await app.main.putBackCatalog({ ...app.main.BOOKS }, undefined);
    expect(app.main.posExtraBooks.tote.sold).toBe(3);
  });
});

describe('files on this computer', () => {
  it('saves everything as one file, and remembers when', async () => {
    await window.exportToJSON();
    const copy = JSON.parse(await read(files[0]));
    expect(copy.states.bk.hist[0].num).toBe('#1');
    expect(Object.keys(copy.BOOKS)).toEqual(expect.arrayContaining(['bk', 'other']));
    expect($('last-backup-display').textContent).not.toContain('Never');
  });

  it('puts one consignment sale in the spreadsheet once, and marks what was voided', async () => {
    app.main.states.bk.hist = [sale('#1'), { ...sale('#2'), voided: true }, { ...sale('#3'), consignmentLink: 'l1' }];
    app.main.states.bk.ledger = [{ id: 'l1', date: '2026-12-02', event: 'sale', storeName: 'Type Books', qty: 1, amountDue: 24 }, { id: 'l2', event: 'sale', storeName: 'Type Books', voided: true }];
    window.exportAllToCSV();
    const rows = (await read(files[0])).split('\n').filter((r) => r.includes('Harbour Lights'));
    expect(rows).toHaveLength(4);
    expect(rows.some((r) => r.includes('#3'))).toBe(false);
    expect(rows.filter((r) => r.includes('VOID'))).toHaveLength(2);
  });
});
