import { GoogleAuth } from 'google-auth-library';
import { formatLocalDay, formatLocalMonth } from './config.js';
import { getDb, readCloudConfig, writeDoc, withLease } from './store.js';

const SHEETS_API = 'https://sheets.googleapis.com/v4/spreadsheets';
const SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const FX_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_DRAIN_DOCS = 100;
const MAX_OUTBOX_ATTEMPTS = 5;

export const HEADERS = [
  '_eventId', 'Date', 'Book', 'Type', 'Event/Num', 'Store/Chan',
  'Qty', 'Currency', 'Price/Rate', 'Total/Amount', 'CAD Equivalent',
  'Status', 'Notes', 'Invoice',
];

const RESERVED_TABS = new Set(['Overview', '__Summary', 'Monthly (CAD)']);
const SUMMARY_LAYOUT = 'v57';

let googleAuthClient = null;
async function getSheetsAccessToken(overrideToken) {
  if (overrideToken) return overrideToken;
  if (!googleAuthClient) {
    googleAuthClient = new GoogleAuth({ scopes: [SHEETS_SCOPE] });
  }
  const client = await googleAuthClient.getClient();
  const tok = await client.getAccessToken();
  return typeof tok === 'string' ? tok : tok?.token || '';
}

export function bookSheetName(title) {
  const clean = String(title || '').replace(/[:*?/\[\]\\]/g, '').trim().slice(0, 95);
  return clean || 'Overview';
}

export function normalizeCcy(raw) {
  const s = String(raw || '').trim().toUpperCase();
  if (!s || s === '$' || s === 'CA$' || s === 'C$' || s === 'CDN$' || s === '$CAD' || s === 'CAD') return 'CAD';
  if (s === 'US$' || s === 'USD$' || s === '$US' || s === 'USD') return 'USD';
  if (s === '€' || s === 'EUR€' || s === 'EUR') return 'EUR';
  if (s === '£' || s === 'GBP') return 'GBP';
  if (s === '¥' || s === 'JPY') return 'JPY';
  if (s === 'A$' || s === 'AU$' || s === 'AUD') return 'AUD';
  if (s === 'CHF') return 'CHF';
  return /^[A-Z]{3}$/.test(s) ? s : s;
}

export function numOrBlank(v) {
  if (v === '' || v === null || v === undefined) return '';
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : '';
}

export function rowSortKey(value) {
  if (!value) return '9999-12-31';
  const s = String(value).trim();
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return '9999-12-31';
  return formatLocalDay(d);
}

export function rowFingerprint(row) {
  // Indices: Date(1), Book(2), Type(3), Event/Num(4), Store/Chan(5), Qty(6), Currency(7), Price/Rate(8), Total/Amount(9), Notes(12)
  const parts = [
    rowSortKey(row[1]),
    String(row[2] ?? '').trim(),
    String(row[3] ?? '').trim(),
    String(row[4] ?? '').trim(),
    String(row[5] ?? '').trim(),
    row[6] === '' || row[6] == null ? '' : String(Math.round((Number(row[6]) || 0) * 100) / 100),
    normalizeCcy(row[7]),
    row[8] === '' || row[8] == null ? '' : String(Math.round((Number(row[8]) || 0) * 100) / 100),
    row[9] === '' || row[9] == null ? '' : String(Math.round((Number(row[9]) || 0) * 100) / 100),
    String(row[12] ?? '').trim(),
  ];
  return parts.join('\u0001');
}

function isTestRow(row) {
  const id = String(row[0] || '');
  const book = String(row[2] || '').trim();
  const num = String(row[4] || '').trim();
  const chan = String(row[5] || '').trim();
  return (
    /^conn-test-/.test(id) ||
    /^(test\d*|connection check)$/i.test(book) ||
    /^(test|verify url)$/i.test(chan) ||
    /^(TEST|VERIFY)-/i.test(num)
  );
}

export function computeOverviewKpis(rows, nowMs = Date.now()) {
  const thisMonth = formatLocalMonth(nowMs);
  let unitsSold = 0;
  let bookCAD = 0;
  let shippingCAD = 0;
  let expenseCAD = 0;
  let payoutCAD = 0;
  let monthCAD = 0;
  let liveEntries = 0;
  const byBook = new Map();
  const byChan = new Map();

  for (const r of rows) {
    const status = String(r[11] || '').toUpperCase();
    if (status.includes('VOID') || status.includes('CANCEL')) continue;
    const book = String(r[2] || '').trim();
    const num = String(r[4] || '').trim();
    if (!book && !num) continue;
    if (isTestRow(r)) continue;
    liveEntries++;
    const type = String(r[3] || '').toLowerCase();
    const total = Number(r[9]) || 0;
    const ccy = normalizeCcy(r[7]);
    const cadRaw = r[10] !== '' && r[10] != null ? Number(r[10]) : ccy === 'CAD' ? total : 0;
    const cad = Number.isFinite(cadRaw) ? cadRaw : 0;

    if (type === 'expense') { expenseCAD += cad; continue; }
    if (type === 'payout') { payoutCAD += cad; continue; }
    const isShip = type === 'shipping';
    const isSale = type === 'order' || (type === 'consignment' && num.toLowerCase() === 'sale');
    if (!isShip && !isSale) continue;

    if (isShip) {
      shippingCAD += cad;
    } else {
      bookCAD += cad;
      unitsSold += Number(r[6]) || 0;
    }
    const day = rowSortKey(r[1]);
    if (day.startsWith(thisMonth)) monthCAD += cad;
    if (book) byBook.set(book, (byBook.get(book) || 0) + cad);
    const chan = String(r[5] || '').trim();
    if (chan) byChan.set(chan, (byChan.get(chan) || 0) + cad);
  }

  const topOf = (map) => {
    let best = '—';
    let max = 0;
    for (const [k, v] of map.entries()) {
      if (v > max) { max = v; best = k; }
    }
    return best;
  };
  const round2 = (n) => Math.round(n * 100) / 100;
  return {
    unitsSold,
    revenueCAD: round2(bookCAD + shippingCAD),
    bookCAD: round2(bookCAD),
    shippingCAD: round2(shippingCAD),
    expenseCAD: round2(expenseCAD),
    payoutCAD: round2(payoutCAD),
    monthCAD: round2(monthCAD),
    thisMonth,
    liveEntries,
    topBook: topOf(byBook),
    topChannel: topOf(byChan),
  };
}

export async function getFxRate(from, to = 'CAD', { db, fetchImpl = globalThis.fetch, nowMs = Date.now() } = {}) {
  const f = normalizeCcy(from);
  const t = normalizeCcy(to);
  if (!f || !t || f === t) return 1;
  const key = `${f}_${t}`;
  const ref = getDb(db).collection('opsState').doc('fxCache');
  const snap = await ref.get().catch(() => null);
  const cache = snap?.exists ? (snap.data() || {}) : {};
  const cached = cache[key];
  if (cached && nowMs - (cached.ts || 0) < FX_TTL_MS && Number(cached.rate) > 0) {
    return Number(cached.rate);
  }
  try {
    const res = await fetchImpl(`https://open.er-api.com/v6/latest/${encodeURIComponent(f)}`);
    if (res.ok) {
      const json = await res.json();
      const rate = Number(json?.rates?.[t]);
      if (rate > 0) {
        await writeDoc('opsState', 'fxCache', { [key]: { rate, ts: nowMs } }, { db }).catch(() => {});
        return rate;
      }
    }
  } catch { /* fall back to stale cache */ }
  return cached && Number(cached.rate) > 0 ? Number(cached.rate) : null;
}

export async function buildSheetRowValues(item, deps = {}) {
  const ccy = normalizeCcy(item.currency || item.paymentCurrency || 'CAD');
  const qty = item.qty === '' || item.qty == null ? '' : Number(item.qty);
  const price = numOrBlank(item.rate ?? item.price);
  const total = numOrBlank(item.amountDue ?? item.total);
  let cad = '';
  if (ccy === 'CAD' && total !== '') {
    cad = total;
  } else if (item.convertedTotal !== undefined && item.convertedTotal !== '' && item.convertedTotal !== null) {
    cad = numOrBlank(item.convertedTotal);
  } else if (item.paymentRate && total !== '') {
    cad = Math.round(Number(total) * parseFloat(item.paymentRate) * 100) / 100;
  } else if (ccy && total !== '') {
    const rate = await getFxRate(ccy, 'CAD', deps);
    if (rate) cad = Math.round(Number(total) * rate * 100) / 100;
  }
  return [
    String(item.sheetsId || item.eventId || ''),
    rowSortKey(item.date) === '9999-12-31' ? String(item.date || '') : rowSortKey(item.date),
    String(item.book || ''),
    String(item.type || ''),
    String(item.event ?? item.num ?? ''),
    String(item.store ?? item.chan ?? ''),
    Number.isFinite(qty) ? qty : '',
    ccy,
    price,
    total,
    cad,
    String(item.status || 'OK'),
    String(item.notes || ''),
    String(item.invoiceNum || ''),
  ];
}

function hexToRgb(hex) {
  const m = String(hex || '').match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!m) return null;
  return {
    red: parseInt(m[1], 16) / 255,
    green: parseInt(m[2], 16) / 255,
    blue: parseInt(m[3], 16) / 255,
  };
}

async function sheetsReq(spreadsheetId, path, { method = 'GET', body, token, fetchImpl = globalThis.fetch }) {
  const res = await fetchImpl(`${SHEETS_API}/${encodeURIComponent(spreadsheetId)}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const err = new Error(`Sheets API HTTP ${res.status}: ${text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

export function extractSpreadsheetId(input) {
  const s = String(input || '').trim();
  const urlMatch = s.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (urlMatch) return urlMatch[1];
  if (/^[a-zA-Z0-9-_]{20,}$/.test(s)) return s;
  return '';
}

async function resolveSpreadsheetId(deps = {}) {
  if (deps.spreadsheetId) return extractSpreadsheetId(deps.spreadsheetId);
  const cfg = await readCloudConfig({ db: deps.db });
  const id = extractSpreadsheetId(cfg.spreadsheetId || cfg.spreadsheetUrl);
  if (!id) throw new Error('No Google Sheet connected. Add your Sheet URL in Settings › Cloud Services and share it with the service account.');
  return id;
}

async function loadSheetMeta(spreadsheetId, deps) {
  return sheetsReq(
    spreadsheetId,
    '?fields=properties.title,sheets(properties(sheetId,title,gridProperties,tabColorStyle))',
    deps,
  );
}

async function ensureManagedTab(spreadsheetId, meta, title, colorHex, deps) {
  let sheet = meta.sheets.find((s) => s.properties.title === title);
  const reqs = [];
  let created = false;
  if (!sheet) {
    reqs.push({
      addSheet: {
        properties: {
          title,
          gridProperties: { rowCount: 1000, columnCount: HEADERS.length, frozenRowCount: 1 },
          ...(colorHex && title !== 'Overview' && hexToRgb(colorHex)
            ? { tabColorStyle: { rgbColor: hexToRgb(colorHex) } }
            : {}),
        },
      },
    });
    const out = await sheetsReq(spreadsheetId, ':batchUpdate', { ...deps, method: 'POST', body: { requests: reqs } });
    const newProps = out.replies?.[0]?.addSheet?.properties;
    sheet = { properties: newProps };
    meta.sheets.push(sheet);
    created = true;
  } else if (colorHex && title !== 'Overview' && hexToRgb(colorHex)) {
    await sheetsReq(spreadsheetId, ':batchUpdate', {
      ...deps,
      method: 'POST',
      body: {
        requests: [{
          updateSheetProperties: {
            properties: { sheetId: sheet.properties.sheetId, tabColorStyle: { rgbColor: hexToRgb(colorHex) } },
            fields: 'tabColorStyle',
          },
        }],
      },
    });
  }

  if (created) {
    const sid = sheet.properties.sheetId;
    await sheetsReq(spreadsheetId, `/values/${encodeURIComponent(`'${title}'!A1:N1`)}?valueInputOption=RAW`, {
      ...deps,
      method: 'PUT',
      body: { values: [HEADERS] },
    });
    await sheetsReq(spreadsheetId, ':batchUpdate', {
      ...deps,
      method: 'POST',
      body: {
        requests: [
          {
            updateDimensionProperties: {
              range: { sheetId: sid, dimension: 'COLUMNS', startIndex: 0, endIndex: 1 },
              properties: { hiddenByUser: true },
              fields: 'hiddenByUser',
            },
          },
          {
            repeatCell: {
              range: { sheetId: sid, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: HEADERS.length },
              cell: {
                userEnteredFormat: {
                  backgroundColor: hexToRgb('#0f172a'),
                  textFormat: { bold: true, foregroundColor: hexToRgb('#ffffff') },
                  horizontalAlignment: 'CENTER',
                  verticalAlignment: 'MIDDLE',
                },
              },
              fields: 'userEnteredFormat(backgroundColor,textFormat,horizontalAlignment,verticalAlignment)',
            },
          },
          {
            addProtectedRange: {
              protectedRange: {
                description: 'LMB:header',
                warningOnly: true,
                range: { sheetId: sid, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: HEADERS.length },
              },
            },
          },
        ],
      },
    }).catch(() => {});
  }
  return sheet;
}

async function readManagedTabRows(spreadsheetId, title, deps) {
  const res = await sheetsReq(
    spreadsheetId,
    `/values/${encodeURIComponent(`'${title}'!A:N`)}?valueRenderOption=UNFORMATTED_VALUE`,
    deps,
  );
  const all = res.values || [];
  if (!all.length || all[0][0] !== '_eventId') return { managed: false, rows: [] };
  return { managed: true, rows: all.slice(1).map(rowFromSheet) };
}

// The Sheets API hands a date cell back as a count of days since 30 December 1899.
// Read as it came, "46380" is a year, so the sheet's order, its months and a
// restore from it all went wrong. The empty cells at the end of a row are left
// out of the answer, and are put back so writing the row blanks them.
const DATE_COLUMN = HEADERS.indexOf('Date');
function rowFromSheet(raw) {
  const row = HEADERS.map((_, i) => raw[i] ?? '');
  const day = row[DATE_COLUMN];
  if (typeof day === 'number' && day > 0 && day < 200_000) {
    row[DATE_COLUMN] = new Date(Math.round((Math.floor(day) - 25_569) * 86_400_000)).toISOString().slice(0, 10);
  }
  return row;
}

// Words go in as words. Without the apostrophe Sheets reads an order number like
// "3-12" as a date, and runs a note or a customer's name that begins with "=".
function rowForSheet(row) {
  return HEADERS.map((_, i) => {
    const cell = row[i] ?? '';
    return typeof cell === 'string' && cell && i !== DATE_COLUMN ? `'${cell}` : cell;
  });
}

// A write past a tab's last row or column is refused, so the room is made first.
async function ensureRoom(spreadsheetId, sheet, rows, cols, deps) {
  const grid = sheet?.properties?.gridProperties;
  if (!grid) return;
  const requests = [];
  for (const [dimension, key, need] of [['ROWS', 'rowCount', rows], ['COLUMNS', 'columnCount', cols]]) {
    const have = Number(grid[key]) || 0;
    if (!have || need <= have) continue;
    const length = need - have + (dimension === 'ROWS' ? 500 : 5);
    requests.push({ appendDimension: { sheetId: sheet.properties.sheetId, dimension, length } });
    grid[key] = have + length;
  }
  if (requests.length) await sheetsReq(spreadsheetId, ':batchUpdate', { ...deps, method: 'POST', body: { requests } });
}

async function writeManagedTabRows(spreadsheetId, meta, title, rows, colorHex, deps) {
  const sheet = await ensureManagedTab(spreadsheetId, meta, title, colorHex, deps);
  const sorted = rows
    .map((r, idx) => ({ r, idx, key: rowSortKey(r[1]) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.idx - b.idx))
    .map((x) => rowForSheet(x.r));

  // Write first, then blank what is left below: a write that fails must never
  // leave the owner an empty tab.
  await ensureRoom(spreadsheetId, sheet, sorted.length + 2, HEADERS.length, deps);
  if (sorted.length) {
    await sheetsReq(
      spreadsheetId,
      `/values/${encodeURIComponent(`'${title}'!A2:N${sorted.length + 1}`)}?valueInputOption=USER_ENTERED`,
      { ...deps, method: 'PUT', body: { values: sorted } },
    );
  }
  await sheetsReq(spreadsheetId, `/values/${encodeURIComponent(`'${title}'!A${sorted.length + 2}:N`)}:clear`, {
    ...deps,
    method: 'POST',
    body: {},
  });
}

async function refreshSummaryAndMonthly(spreadsheetId, meta, overviewRows, deps) {
  const kpi = computeOverviewKpis(overviewRows, deps.nowMs);
  for (const tabName of ['__Summary', 'Monthly (CAD)']) {
    if (!meta.sheets.some((s) => s.properties.title === tabName)) {
      const out = await sheetsReq(spreadsheetId, ':batchUpdate', {
        ...deps,
        method: 'POST',
        body: { requests: [{ addSheet: { properties: { title: tabName } } }] },
      });
      meta.sheets.push({ properties: out.replies?.[0]?.addSheet?.properties });
    }
  }

  const kpiRows = [
    ['Key numbers', ''],
    ['Books sold (qty)', kpi.unitsSold],
    ['Revenue (CAD)', kpi.revenueCAD],
    ['  Book sales', kpi.bookCAD],
    ['  Shipping paid by customers', kpi.shippingCAD],
    ['Entries (live)', kpi.liveEntries],
    ['Top book', kpi.topBook],
    ['Top channel', kpi.topChannel],
    [`This month (${kpi.thisMonth})`, kpi.monthCAD],
    ['Expenses (CAD)', kpi.expenseCAD],
    ['Paid to artists (CAD)', kpi.payoutCAD],
  ];
  await sheetsReq(spreadsheetId, `/values/${encodeURIComponent("'__Summary'!F1:G11")}?valueInputOption=RAW`, {
    ...deps,
    method: 'PUT',
    body: { values: kpiRows },
  });

  // Ensure currency table headers/formulas exist on __Summary!A1:D8
  const currencies = ['CAD', 'USD', 'EUR', 'GBP', 'AUD', 'JPY'];
  const ccyRows = [
    ['Currency', 'Revenue rows', 'Revenue (native)', 'Revenue (CAD)'],
    ...currencies.map((c, idx) => {
      const r = idx + 2;
      return [
        c,
        `=COUNTIFS('Overview'!$H$2:$H,"${c}",'Overview'!$D$2:$D,"order",'Overview'!$L$2:$L,"<>VOID",'Overview'!$L$2:$L,"<>CANCEL",'Overview'!$C$2:$C,"<>Connection check")+COUNTIFS('Overview'!$H$2:$H,"${c}",'Overview'!$D$2:$D,"shipping",'Overview'!$L$2:$L,"<>VOID",'Overview'!$L$2:$L,"<>CANCEL",'Overview'!$C$2:$C,"<>Connection check")+COUNTIFS('Overview'!$H$2:$H,"${c}",'Overview'!$D$2:$D,"consignment",'Overview'!$E$2:$E,"Sale",'Overview'!$L$2:$L,"<>VOID",'Overview'!$L$2:$L,"<>CANCEL",'Overview'!$C$2:$C,"<>Connection check")`,
        `=SUMIFS('Overview'!$J$2:$J,'Overview'!$H$2:$H,"${c}",'Overview'!$D$2:$D,"order",'Overview'!$L$2:$L,"<>VOID",'Overview'!$L$2:$L,"<>CANCEL",'Overview'!$C$2:$C,"<>Connection check")+SUMIFS('Overview'!$J$2:$J,'Overview'!$H$2:$H,"${c}",'Overview'!$D$2:$D,"shipping",'Overview'!$L$2:$L,"<>VOID",'Overview'!$L$2:$L,"<>CANCEL",'Overview'!$C$2:$C,"<>Connection check")+SUMIFS('Overview'!$J$2:$J,'Overview'!$H$2:$H,"${c}",'Overview'!$D$2:$D,"consignment",'Overview'!$E$2:$E,"Sale",'Overview'!$L$2:$L,"<>VOID",'Overview'!$L$2:$L,"<>CANCEL",'Overview'!$C$2:$C,"<>Connection check")`,
        `=SUMIFS('Overview'!$K$2:$K,'Overview'!$H$2:$H,"${c}",'Overview'!$D$2:$D,"order",'Overview'!$L$2:$L,"<>VOID",'Overview'!$L$2:$L,"<>CANCEL",'Overview'!$C$2:$C,"<>Connection check")+SUMIFS('Overview'!$K$2:$K,'Overview'!$H$2:$H,"${c}",'Overview'!$D$2:$D,"shipping",'Overview'!$L$2:$L,"<>VOID",'Overview'!$L$2:$L,"<>CANCEL",'Overview'!$C$2:$C,"<>Connection check")+SUMIFS('Overview'!$K$2:$K,'Overview'!$H$2:$H,"${c}",'Overview'!$D$2:$D,"consignment",'Overview'!$E$2:$E,"Sale",'Overview'!$L$2:$L,"<>VOID",'Overview'!$L$2:$L,"<>CANCEL",'Overview'!$C$2:$C,"<>Connection check")`,
      ];
    }),
    ['TOTAL REVENUE (CAD)', '=SUM(B2:B7)', '', '=SUM(D2:D7)'],
  ];
  await sheetsReq(spreadsheetId, `/values/${encodeURIComponent("'__Summary'!A1:D8")}?valueInputOption=USER_ENTERED`, {
    ...deps,
    method: 'PUT',
    body: { values: ccyRows },
  });

  // Monthly (CAD) pivot — written with RAW for col A month strings so Sheets never coerces them to Dates!
  const booksSet = new Set();
  const byMonth = new Map();
  for (const r of overviewRows) {
    const status = String(r[11] || '').toUpperCase();
    if (status.includes('VOID') || status.includes('CANCEL') || isTestRow(r)) continue;
    const type = String(r[3] || '').toLowerCase();
    const num = String(r[4] || '').trim().toLowerCase();
    const isShip = type === 'shipping';
    const isSale = type === 'order' || (type === 'consignment' && num === 'sale');
    if (!isShip && !isSale) continue;
    const day = rowSortKey(r[1]);
    if (day === '9999-12-31') continue;
    const month = day.slice(0, 7);
    const ccy = normalizeCcy(r[7]);
    const cad = r[10] !== '' && r[10] != null ? Number(r[10]) : ccy === 'CAD' ? Number(r[9]) || 0 : 0;
    if (!cad) continue;
    if (!byMonth.has(month)) byMonth.set(month, { Shipping: 0 });
    const bucket = byMonth.get(month);
    if (isShip) bucket.Shipping += cad;
    else {
      const b = String(r[2] || '').trim() || 'Unknown';
      booksSet.add(b);
      bucket[b] = (bucket[b] || 0) + cad;
    }
  }
  const books = [...booksSet].sort();
  const months = [...byMonth.keys()].sort();
  const header = ['Month', ...books.map((b) => `'${b}`), 'Shipping', 'Total'];
  const grid = [header];
  for (const m of months) {
    const b = byMonth.get(m);
    const vals = [...books.map((k) => Math.round((b[k] || 0) * 100) / 100), Math.round((b.Shipping || 0) * 100) / 100];
    const total = Math.round(vals.reduce((a, v) => a + v, 0) * 100) / 100;
    grid.push([`'${m}`, ...vals, total]);
  }
  const monthly = meta.sheets.find((x) => x.properties?.title === 'Monthly (CAD)');
  await ensureRoom(spreadsheetId, monthly, grid.length, header.length, deps);
  await sheetsReq(spreadsheetId, `/values/${encodeURIComponent("'Monthly (CAD)'!A1:ZZ")}:clear`, {
    ...deps,
    method: 'POST',
    body: {},
  });
  await sheetsReq(
    spreadsheetId,
    `/values/${encodeURIComponent("'Monthly (CAD)'!A1")}?valueInputOption=USER_ENTERED`,
    { ...deps, method: 'PUT', body: { values: grid } },
  );
  await writeDoc('opsState', 'sheetsMeta', { summaryLayout: SUMMARY_LAYOUT, updatedAt: Date.now() }, { db: deps.db }).catch(() => {});
  return kpi;
}

export async function verifySheetsConnection(deps = {}) {
  const spreadsheetId = await resolveSpreadsheetId(deps);
  const token = await getSheetsAccessToken(deps.accessToken);
  const meta = await loadSheetMeta(spreadsheetId, { token, fetchImpl: deps.fetchImpl });
  return { ok: true, spreadsheetId, sheetName: meta.properties?.title || 'Google Sheet' };
}

export async function getSheetBookData(bookTitle, deps = {}) {
  const spreadsheetId = await resolveSpreadsheetId(deps);
  const token = await getSheetsAccessToken(deps.accessToken);
  const tab = bookSheetName(bookTitle);
  const meta = await loadSheetMeta(spreadsheetId, { token, fetchImpl: deps.fetchImpl });
  if (!meta.sheets.some((s) => s.properties.title === tab)) return { ok: true, book: bookTitle, rows: [] };
  const { managed, rows } = await readManagedTabRows(spreadsheetId, tab, { token, fetchImpl: deps.fetchImpl });
  if (!managed) return { ok: true, book: bookTitle, rows: [] };
  const mapped = rows.map((r) => {
    const obj = {};
    HEADERS.forEach((h, i) => { obj[h] = r[i] ?? ''; });
    return obj;
  });
  return { ok: true, book: bookTitle, rows: mapped };
}

// "Sync all data", a rebuild and the expense updates queue up to a few hundred
// rows as one entry. Each row is worked through as if it had been sent alone.
function rowsOfBatch(op) {
  const payload = op.payload || op;
  if (String(payload.action || '').toLowerCase() !== 'batch') return [op];
  if (!Array.isArray(payload.rows)) throw new Error('A batch for the Google Sheet had no rows in it.');
  return payload.rows.filter(Boolean).map((row) => ({ payload: row }));
}

/**
 * Applies a batch of row operations (add/upsert, void/delete, reset, prune, renamebook)
 * against the target spreadsheet under a single distributed Firestore lease.
 */
export async function applySheetsOperations(ops = [], deps = {}) {
  const spreadsheetId = await resolveSpreadsheetId(deps);
  const token = await getSheetsAccessToken(deps.accessToken);
  const sDeps = { token, fetchImpl: deps.fetchImpl };
  const db = deps.db;

  const lockResult = await withLease('sheetsWriteLock', 120_000, async () => {
    const meta = await loadSheetMeta(spreadsheetId, sDeps);
    const managedTabs = new Set(['Overview']);
    const tabRows = new Map();
    for (const s of meta.sheets) {
      const title = s.properties.title;
      if (RESERVED_TABS.has(title) && title !== 'Overview') continue;
      const data = await readManagedTabRows(spreadsheetId, title, sDeps);
      if (data.managed || title === 'Overview') {
        managedTabs.add(title);
        tabRows.set(title, data.rows);
      }
    }
    if (!tabRows.has('Overview')) tabRows.set('Overview', []);

    const dirtyTabs = new Set();
    const tabColors = new Map();
    let added = 0;
    let deleted = 0;
    let cleared = 0;
    let removed = 0;
    let duplicates = 0;

    const removeIdEverywhere = (id) => {
      if (!id) return 0;
      let count = 0;
      for (const [title, rows] of tabRows.entries()) {
        const next = rows.filter((r) => String(r[0] || '') !== id);
        if (next.length !== rows.length) {
          count += rows.length - next.length;
          tabRows.set(title, next);
          dirtyTabs.add(title);
        }
      }
      return count;
    };

    for (const op of ops.flatMap(rowsOfBatch)) {
      const payload = op.payload || op;
      const action = String(payload.action || 'add').toLowerCase();

      if (action === 'reset' || action === 'rebuild') {
        for (const [title, rows] of tabRows.entries()) {
          cleared += rows.length;
          tabRows.set(title, []);
          dirtyTabs.add(title);
        }
        continue;
      }

      if (action === 'prune') {
        const books = new Set(Array.isArray(payload.books) ? payload.books : []);
        const keepIds = new Set(Array.isArray(payload.keepIds) ? payload.keepIds : []);
        for (const [title, rows] of tabRows.entries()) {
          const ownedFp = new Set();
          for (const r of rows) {
            if (books.has(String(r[2] || '').trim()) && keepIds.has(String(r[0] || ''))) {
              ownedFp.add(rowFingerprint(r));
            }
          }
          const next = rows.filter((r) => {
            const book = String(r[2] || '').trim();
            if (!books.has(book)) return true;
            const id = String(r[0] || '');
            if (!id) {
              if (ownedFp.has(rowFingerprint(r))) { duplicates++; removed++; return false; }
              return true;
            }
            if (/^conn-test-/.test(id) || keepIds.has(id)) return true;
            removed++;
            return false;
          });
          if (next.length !== rows.length) {
            tabRows.set(title, next);
            dirtyTabs.add(title);
          }
        }
        continue;
      }

      if (action === 'renamebook') {
        const from = String(payload.from || '').trim();
        const to = String(payload.to || '').trim();
        if (!from || !to || from === to) continue;
        const fromTab = bookSheetName(from);
        const toTab = bookSheetName(to);
        if (payload.bookColor && toTab !== 'Overview') tabColors.set(toTab, payload.bookColor);
        for (const [title, rows] of tabRows.entries()) {
          let changed = false;
          const updated = rows.map((r) => {
            if (String(r[2] || '').trim() === from) {
              changed = true;
              const copy = [...r];
              copy[2] = to;
              return copy;
            }
            return r;
          });
          if (changed) { tabRows.set(title, updated); dirtyTabs.add(title); }
        }
        if (fromTab !== toTab && !RESERVED_TABS.has(fromTab) && !RESERVED_TABS.has(toTab) && tabRows.has(fromTab)) {
          const moved = tabRows.get(fromTab);
          tabRows.set(toTab, [...(tabRows.get(toTab) || []), ...moved]);
          tabRows.set(fromTab, []);
          dirtyTabs.add(fromTab);
          dirtyTabs.add(toTab);
        }
        continue;
      }

      const id = String(payload.sheetsId || op.sheetsId || payload.eventId || '');
      const status = String(payload.status || 'OK');
      if (action === 'void' || action === 'delete' || /VOID|CANCEL/i.test(status)) {
        deleted += removeIdEverywhere(id);
        continue;
      }

      if (id) removeIdEverywhere(id);
      const values = await buildSheetRowValues({ ...payload, sheetsId: id }, { db, fetchImpl: deps.fetchImpl });
      const bookTab = bookSheetName(payload.book);
      if (payload.bookColor && bookTab !== 'Overview') tabColors.set(bookTab, payload.bookColor);
      if (!tabRows.has(bookTab)) tabRows.set(bookTab, []);
      tabRows.get(bookTab).push(values);
      dirtyTabs.add(bookTab);
      if (bookTab !== 'Overview') {
        tabRows.get('Overview').push(values);
        dirtyTabs.add('Overview');
      }
      added++;
    }

    for (const title of dirtyTabs) {
      await writeManagedTabRows(spreadsheetId, meta, title, tabRows.get(title) || [], tabColors.get(title), sDeps);
    }
    if (dirtyTabs.size) {
      await refreshSummaryAndMonthly(spreadsheetId, meta, tabRows.get('Overview') || [], { ...sDeps, db, nowMs: deps.nowMs });
    }
    return { ok: true, added, deleted, cleared, removed, duplicates, tabsUpdated: dirtyTabs.size, sorted: true };
  }, { db: deps.db, now: deps.nowMs });

  if (lockResult.skipped) return { ok: true, skipped: true, busy: true };
  return lockResult.result;
}

/**
 * Drains up to 100 pending documents from Firestore `sheetsOutbox` in one batched
 * Sheets API v4 pass. Avoids 1:1 per-doc triggers and respects Sheets' 60 writes/min cap.
 */
export async function drainSheetsOutbox(deps = {}) {
  const db = getDb(deps.db);
  const nowMs = deps.nowMs || Date.now();
  const snap = await db
    .collection('sheetsOutbox')
    .where('status', '==', 'pending')
    .where('nextTryAt', '<=', nowMs)
    .orderBy('nextTryAt', 'asc')
    .limit(MAX_DRAIN_DOCS)
    .get();

  if (snap.empty) return { ok: true, drained: 0 };

  // Entries that failed together share one retry time, so the order they were
  // queued in decides: a rebuild's "clear the sheet" has to come before its rows.
  const docs = snap.docs
    .map((d) => ({ ...(d.data() || {}), ref: d.ref, id: d.id, readAt: d.updateTime }))
    .sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));
  const ops = docs.map((d) => ({ sheetsId: d.sheetsId || d.id, payload: d.payload || {} }));

  try {
    const res = await applySheetsOperations(ops, deps);
    if (res.busy) return res;
    // A sale edited while this ran was queued again under the same id. It is
    // only taken off the list if it is still the version that was just sent.
    await Promise.all(docs.map((d) => d.ref
      .delete(d.readAt ? { lastUpdateTime: d.readAt } : undefined)
      .catch((err) => {
        if (err?.code !== 9 && err?.code !== 5) throw err; // changed since, or already gone
      })));
    await writeDoc('opsState', 'sheetsStatus', { lastDrainAt: new Date(nowMs).toISOString(), lastError: '', pendingHint: 0 }, { db }).catch(() => {});
    return { ok: true, drained: docs.length, ...res };
  } catch (err) {
    const errMsg = String(err?.message || 'Sheets write failed').slice(0, 500);
    const batch = db.batch();
    for (const d of docs) {
      const attempts = Number(d.attempts || 0) + 1;
      const failed = attempts >= MAX_OUTBOX_ATTEMPTS;
      const delay = Math.min(60 * 60_000, 30_000 * Math.pow(2, attempts - 1));
      batch.set(
        d.ref,
        {
          attempts,
          status: failed ? 'failed' : 'pending',
          nextTryAt: nowMs + delay,
          lastError: errMsg,
          updatedAt: nowMs,
        },
        { merge: true },
      );
    }
    await batch.commit();
    await writeDoc('opsState', 'sheetsStatus', { lastError: errMsg, lastErrorAt: new Date(nowMs).toISOString() }, { db }).catch(() => {});
    return { ok: false, error: errMsg, affected: docs.length };
  }
}

export async function retryFailedOutbox({ db } = {}) {
  const firestore = getDb(db);
  const snap = await firestore.collection('sheetsOutbox').where('status', '==', 'failed').limit(200).get();
  if (snap.empty) return { ok: true, reset: 0 };
  const nowMs = Date.now();
  const batch = firestore.batch();
  for (const d of snap.docs) {
    batch.set(d.ref, { status: 'pending', attempts: 0, nextTryAt: nowMs, lastError: '', updatedAt: nowMs }, { merge: true });
  }
  await batch.commit();
  return { ok: true, reset: snap.size };
}
