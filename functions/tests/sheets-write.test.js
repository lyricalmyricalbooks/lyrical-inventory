// The Google Sheet as the server writes it, against a made-up Sheet that behaves like Google's: a typed date comes back
// as a count of days, empty cells at the end of a row are left out, and a write past the last row is refused (tabs start tiny here).
import { beforeEach, describe, expect, it } from 'vitest';
import { applySheetsOperations, drainSheetsOutbox, getSheetBookData, HEADERS } from '../src/sheets.js';

const DAY = 86_400_000;
let tabs, docs, onWrite;

const typed = (v) => {
  if (typeof v !== 'string') return v;
  if (v.startsWith("'")) return v.slice(1);
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return Date.parse(v) / DAY + 25_569;
  if (v.startsWith('=')) return '#RAN';
  return v !== '' && Number.isFinite(Number(v)) ? Number(v) : v;
};
const props = (t) => ({ sheetId: t.id, title: t.title, gridProperties: { rowCount: t.rows, columnCount: t.cols } });
const bad = (text) => new Response(text, { status: 400 });

async function google(url, { method, body } = {}) {
  const u = new URL(url), sent = body ? JSON.parse(body) : null, path = decodeURIComponent(u.pathname);
  const range = /\/values\/'(.+)'!([A-Z]+)(\d*)(?::([A-Z]+)(\d*))?(:clear)?$/.exec(path);
  if (!range && method !== 'POST') return Response.json({ properties: { title: 'Books' }, sheets: tabs.map((t) => ({ properties: props(t) })) });
  if (!range) {
    return Response.json({ replies: sent.requests.map((r) => {
      if (r.addSheet) {
        const t = { id: tabs.length + 1, title: r.addSheet.properties.title, ...(r.addSheet.properties.gridProperties ? { rows: 4, cols: 14 } : { rows: 1000, cols: 26 }), cells: [] };
        tabs.push(t);
        return { addSheet: { properties: props(t) } };
      }
      if (r.appendDimension) tabs.find((t) => t.id === r.appendDimension.sheetId)[r.appendDimension.dimension === 'ROWS' ? 'rows' : 'cols'] += r.appendDimension.length;
      return {};
    }) });
  }
  const t = tabs.find((x) => x.title === range[1]), first = Number(range[3] || 1) - 1;
  if (range[6]) { t.cells.length = Math.min(t.cells.length, first); return Response.json({}); }
  if (method === 'PUT') {
    await onWrite?.(t);
    if (first + sent.values.length > t.rows || sent.values.some((r) => range[2] === 'A' && r.length > t.cols)) return bad('exceeds grid limits');
    if (range[2] === 'A') sent.values.forEach((row, i) => {
      const old = t.cells[first + i] || [];
      row.forEach((v, c) => { if (v !== null && v !== undefined) old[c] = u.searchParams.get('valueInputOption') === 'RAW' ? v : typed(v); });
      t.cells[first + i] = old;
    });
    return Response.json({});
  }
  return Response.json({ values: t.cells.map((r) => { const row = [...r]; while (row.length && row.at(-1) === '') row.pop(); return row; }) });
}

const db = {
  collection: (col) => {
    const q = { where: () => q, orderBy: () => q, limit: () => q, get: async () => {
      const list = Object.entries(docs).filter(([k, d]) => k.startsWith(`${col}/`) && d.status === 'pending')
        .sort(([a, x], [b, y]) => x.nextTryAt - y.nextTryAt || (a < b ? -1 : 1))
        .map(([k, d]) => ({ id: k.split('/')[1], ref: ref(k), updateTime: d.v, data: () => d }));
      return { empty: !list.length, docs: list };
    } };
    return { ...q, doc: (id) => ref(`${col}/${id}`) };
  },
  runTransaction: (fn) => fn({ get: (r) => r.get(), set: (r, v) => r.set(v) }),
  batch: () => { const todo = []; return { set: (r, v) => todo.push(() => r.set(v)), commit: async () => { for (const f of todo) await f(); } }; },
};
const ref = (key) => ({
  get: async () => ({ exists: key in docs, data: () => docs[key] }),
  set: async (v) => { docs[key] = { ...docs[key], ...v }; },
  delete: async (only) => {
    if (only && only.lastUpdateTime !== docs[key]?.v) throw Object.assign(new Error('changed'), { code: 9 });
    delete docs[key];
  },
});
const deps = () => ({ db, fetchImpl: google, accessToken: 't', spreadsheetId: 'a-made-up-sheet-id-000', nowMs: Date.parse('2026-12-22T15:00:00Z') });
const sale = (id, date, extra) => ({ action: 'add', type: 'order', book: 'Tides', sheetsId: id, date, num: id, qty: 1, currency: 'CAD', price: 20, total: 20, ...extra });
const queue = (id, payload, more) => { docs[`sheetsOutbox/${id}`] = { sheetsId: id, payload, status: 'pending', attempts: 0, nextTryAt: 1, createdAt: 1, v: 1, ...more }; };
const tab = (title) => tabs.find((t) => t.title === title).cells;
const ids = (title) => tab(title).slice(1).map((r) => r[0]);

beforeEach(() => { tabs = []; docs = {}; onWrite = null; });

describe('writing the Google Sheet', () => {
  it('writes every row of a batch, in order, and applies its removals', async () => {
    await applySheetsOperations([sale('old', '2026-12-01')], deps());
    queue('batch-1', { action: 'batch', rows: [{ action: 'delete', book: 'Tides', sheetsId: 'old' }, sale('b', '2026-12-20'), sale('a', '2026-12-05')] });
    expect(await drainSheetsOutbox(deps())).toMatchObject({ ok: true, added: 2, deleted: 2 });
    expect(ids('Overview')).toEqual(['a', 'b']);
    expect(ids('Tides')).toEqual(['a', 'b']);
  });

  it('keeps the dates of the rows already there', async () => {
    await applySheetsOperations([sale('first', '2026-12-03')], deps());
    await applySheetsOperations([sale('second', '2026-12-10'), sale('earlier', '2026-11-10')], deps());
    expect(ids('Overview')).toEqual(['earlier', 'first', 'second']);
    expect(tab('Monthly (CAD)').map((r) => [r[0], r.at(-1)])).toEqual([['Month', 'Total'], ['2026-11', 20], ['2026-12', 40]]);
    const { rows } = await getSheetBookData('Tides', deps());
    expect(rows.map((r) => r.Date)).toEqual(['2026-11-10', '2026-12-03', '2026-12-10']);
  });

  it('makes room when a tab is full, and a refused write never empties it', async () => {
    const many = Array.from({ length: 9 }, (_, i) => sale(`s${i}`, `2026-12-0${i + 1}`));
    await applySheetsOperations(many, deps());
    expect(ids('Overview')).toHaveLength(9);
    onWrite = () => { throw new Error('Google is down'); };
    await expect(applySheetsOperations([sale('new', '2026-12-11')], deps())).rejects.toThrow('Google is down');
    expect(ids('Overview')).toHaveLength(9);
  });

  it('writes words as words, and blanks what a shorter row leaves', async () => {
    await applySheetsOperations([sale('x', '2026-12-01', { num: '0012', notes: '=IMPORTDATA("https://shop.example")', invoiceNum: 'INV-1' })], deps());
    const row = tab('Overview')[1];
    expect([row[4], row[12]]).toEqual(['0012', '=IMPORTDATA("https://shop.example")']);
    await applySheetsOperations([sale('x', '2026-12-01')], deps());
    await applySheetsOperations([sale('y', '2026-12-02')], deps());
    expect(tab('Overview')[1]).toHaveLength(HEADERS.length);
    expect(tab('Overview')[1].slice(12)).toEqual(['', '']);
  });

  it('keeps a sale that was edited while the last version was being sent', async () => {
    queue('s1', sale('s1', '2026-12-01'));
    onWrite = () => { docs['sheetsOutbox/s1'] = { ...docs['sheetsOutbox/s1'], payload: sale('s1', '2026-12-01', { qty: 3 }), v: 2 }; onWrite = null; };
    await drainSheetsOutbox(deps());
    expect(docs['sheetsOutbox/s1']).toBeTruthy();
    await drainSheetsOutbox(deps());
    expect(tab('Overview')[1][6]).toBe(3);
    expect(docs['sheetsOutbox/s1']).toBeUndefined();
  });

  it('clears the sheet before a rebuild adds its rows, also after a failed try', async () => {
    queue('zz-reset', { action: 'reset', book: 'Overview' }, { createdAt: 1 });
    queue('batch-1', { action: 'batch', rows: [sale('a', '2026-12-05')] }, { createdAt: 2 });
    await drainSheetsOutbox(deps());
    expect(ids('Overview')).toEqual(['a']);
  });
});
