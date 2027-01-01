// Google Sheets sandbox simulator — what the practice (test) book writes to
// instead of a real spreadsheet. Rows land in localStorage under
// lm-mock-sheet-data and are drawn as a fake spreadsheet on the Sheets tab,
// so a publisher can rehearse syncing without touching their real sheet.
//
// Lifted out of src/main.js as one unit. main.js and this module import from
// each other; that cycle is fine because nothing here reads an imported name
// at module-evaluation time — every export is a function called later. The
// the page's buttons reach these through the Object.assign(window, …)
// list in main.js's startup, as before.
import { confirmDialog } from '../lib/modal.js';
import { activeBook } from '../core/store.js';
import { escapeHtml } from '../lib/html.js';
import { isCloudRoute } from '../lib/cloud-api.js';
import { on } from '../lib/actions.js';
import { $ } from '../lib/dom.js';
import { sheetsSpreadsheetUrl, sheetsUrl } from '../core/sheet-address.js';
import { showToast } from '../lib/toast.js';
import { isTestBookId } from '../core/test-books.js';

let activeSimTab = 'Overview';

async function simulatePostToSheets(body) {
  // Simulate network latency (800ms)
  await new Promise(resolve => setTimeout(resolve, 800));

  const payload = body;
  const action = (payload.action || (payload.payload && payload.payload.action) || 'add').toString().toLowerCase();

  let mockData = {};
  try {
    mockData = JSON.parse(localStorage.getItem('lm-mock-sheet-data')) || {};
  } catch (e) {
    mockData = {};
  }

  if (!mockData['Overview']) mockData['Overview'] = [];
  if (!mockData['test1']) mockData['test1'] = [];

  const headers = [
    '_eventId', 'Date', 'Book', 'Type', 'Event/Num', 'Store/Chan',
    'Qty', 'Currency', 'Price/Rate', 'Total/Amount', 'CAD Equivalent',
    'Status', 'Notes', 'Invoice'
  ];

  if (action === 'reset' || action === 'rebuild') {
    Object.keys(mockData).forEach(k => {
      mockData[k] = [];
    });
    localStorage.setItem('lm-mock-sheet-data', JSON.stringify(mockData));
    if (typeof renderMockSpreadsheet === 'function') renderMockSpreadsheet();
    return { ok: true, reset: true, replaced: 0, removed: 0 };
  }

  let rows = [];
  if (action === 'batch') {
    rows = (payload.payload && payload.payload.rows) || payload.rows || [];
  } else if (action === 'notifypublisher') {
    return { ok: true, notified: true };
  } else if (action === 'emailauthor') {
    return { ok: true, emailed: true, via: 'mock-provider' };
  } else {
    rows = [payload.payload || payload];
  }

  let added = 0, deleted = 0, voided = 0, replaced = 0;

  for (let i = 0; i < rows.length; i++) {
    const item = rows[i] || {};
    const rowAction = String(item.action || action || 'add').toLowerCase();
    const stableId = item.sheetsId || item.id || '';

    // Deletions / Voids
    if (rowAction === 'void' || rowAction === 'delete' || /VOID|CANCEL/i.test(String(item.status || ''))) {
      if (stableId) {
        Object.keys(mockData).forEach(tab => {
          const origLen = mockData[tab].length;
          mockData[tab] = mockData[tab].filter(r => r[0] !== stableId);
          deleted += (origLen - mockData[tab].length);
        });
        if (rowAction === 'void' || /VOID|CANCEL/i.test(String(item.status || ''))) {
          voided++;
        }
      }
      continue;
    }

    // Upsert: delete existing first
    if (stableId) {
      Object.keys(mockData).forEach(tab => {
        const origLen = mockData[tab].length;
        mockData[tab] = mockData[tab].filter(r => r[0] !== stableId);
        if (origLen > mockData[tab].length) replaced++;
      });
    }

    const currency = item.currency || item.paymentCurrency || 'EUR';
    const total = item.amountDue ?? item.total ?? 0;

    let cad = '';
    if (currency === 'CAD') {
      cad = total;
    } else if (item.convertedTotal !== undefined && item.convertedTotal !== '' && item.convertedTotal !== null) {
      cad = item.convertedTotal;
    } else if (item.paymentRate && total !== '') {
      cad = Math.round(total * parseFloat(item.paymentRate) * 100) / 100;
    } else {
      cad = Math.round(total * 1.5 * 100) / 100; // Mock exchange rate
    }

    const row = new Array(headers.length).fill('');
    row[0] = stableId;
    row[1] = item.date ?? '';
    row[2] = item.book ?? '';
    row[3] = item.type ?? '';
    row[4] = item.event ?? item.num ?? '';
    row[5] = item.store ?? item.chan ?? '';
    row[6] = item.qty ?? '';
    row[7] = currency;
    row[8] = item.rate ?? item.price ?? '';
    row[9] = total;
    row[10] = cad;
    row[11] = item.status ?? 'OK';
    row[12] = item.notes ?? '';
    row[13] = item.invoiceNum ?? '';

    const rawName = item.book ? String(item.book).trim() : 'Overview';
    let sheetName = rawName.replace(/[:*?/\[\]\\]/g, '').substring(0, 95);
    if (!sheetName) sheetName = 'Overview';

    if (!mockData[sheetName]) mockData[sheetName] = [];
    mockData[sheetName].push(row);

    if (sheetName !== 'Overview') {
      if (!mockData['Overview']) mockData['Overview'] = [];
      mockData['Overview'].push(row);
    }

    added++;
  }

  localStorage.setItem('lm-mock-sheet-data', JSON.stringify(mockData));
  if (typeof renderMockSpreadsheet === 'function') renderMockSpreadsheet();

  return { ok: true, count: rows.length, added, deleted, voided, replaced };
}

function renderMockSpreadsheet() {
  const headers = [
    'Date', 'Book', 'Type', 'Event/Num', 'Store/Chan',
    'Qty', 'Currency', 'Price/Rate', 'Total/Amount', 'CAD Equivalent',
    'Status', 'Notes', 'Invoice'
  ];

  const headerRow = $('sim-sheet-headers');
  const rowsBody = $('sim-sheet-rows');
  const tabsContainer = $('sim-sheet-tabs');
  const countEl = $('sim-sheet-row-count');

  if (!headerRow || !rowsBody || !tabsContainer) return;

  const NUMBERS = [6, 8, 9, 10];
  headerRow.innerHTML = '<th class="sim-n" aria-hidden="true"></th>'
    + headers.map((h, i) => `<th scope="col"${NUMBERS.includes(i + 1) ? ' class="r"' : ''}>${h}</th>`).join('');

  let mockData = {};
  try {
    mockData = JSON.parse(localStorage.getItem('lm-mock-sheet-data')) || {};
  } catch (e) {
    mockData = {};
  }

  if (!mockData['Overview']) mockData['Overview'] = [];
  if (!mockData['test1']) mockData['test1'] = [];

  if (!mockData[activeSimTab]) activeSimTab = 'Overview';

  tabsContainer.innerHTML = Object.keys(mockData).map(tab =>
    `<button type="button" ${on.click('selectSimSheetTab', String(tab))} class="mock-sheets-tab${tab === activeSimTab ? ' active' : ''}" aria-pressed="${tab === activeSimTab}">${escapeHtml(tab)}</button>`).join('');

  const rows = mockData[activeSimTab] || [];
  if (countEl) countEl.textContent = `${rows.length} row${rows.length === 1 ? '' : 's'}`;

  if (rows.length === 0) {
    rowsBody.innerHTML = `<tr class="sim-empty"><td colspan="${headers.length + 1}"><strong>Nothing here yet</strong><span>Record a sale in the Test Profile, or press Sync all data.</span></td></tr>`;
    return;
  }

  // Each kind of row keeps one colour, so a page can be read at a glance.
  const kinds = { Sale: 'mint', Order: 'mint', Shipment: 'sky', Return: 'apricot' };
  let rowsHtml = '';
  rows.forEach((r, idx) => {
    let cellsHtml = `<td class="sim-n">${idx + 1}</td>`;
    let off = false;
    for (let c = 1; c < r.length; c++) {
      let val = r[c] ?? '';
      if (NUMBERS.includes(c) && c !== 6 && typeof val === 'number') val = val.toFixed(2);
      const text = escapeHtml(String(val));
      if (c === 3 && text) cellsHtml += `<td><span class="sim-kind ${kinds[val] || ''}">${text}</span></td>`;
      else if (c === 11 && text) {
        off = /VOID|CANCEL/i.test(String(val));
        cellsHtml += `<td><span class="sim-state${off ? ' is-off' : /OK/i.test(String(val)) ? ' is-ok' : ''}">${text}</span></td>`;
      } else cellsHtml += `<td class="${NUMBERS.includes(c) ? 'r' : ''}${c === 2 ? ' sim-book' : ''}">${text}</td>`;
    }
    rowsHtml += `<tr${off ? ' class="is-void"' : ''}>${cellsHtml}</tr>`;
  });
  rowsBody.innerHTML = rowsHtml;
}

function selectSimSheetTab(tab) {
  activeSimTab = tab;
  renderMockSpreadsheet();
}

async function clearSimulatedSheet() {
  if (await confirmDialog('Your books and sales in the app are not affected.', { title: 'Clear the practice spreadsheet?', okLabel: 'Clear it', danger: true })) {
    localStorage.removeItem('lm-mock-sheet-data');
    activeSimTab = 'Overview';
    renderMockSpreadsheet();
    showToast("Simulated sheet cleared!");
  }
}

// The spreadsheet link is typed by the publisher (or restored from a backup),
// so it is only ever put in an href once it parses as an https: URL. Anything
// else — a javascript: link above all — leaves the Open button hidden.
function httpsHref(raw) {
  try {
    const u = new URL(String(raw || ''));
    return u.protocol === 'https:' ? u.href : '';
  } catch (e) {
    return '';
  }
}

function updateSheetsTabUI() {
  const isTest = isTestBookId(activeBook);
  const simCard = $('sheets-simulated-card');
  const cloudCard = $('sheets-cloud-connected-card');
  const connectedCard = $('sheets-connected-card');
  const syncCard = $('sheets-sync-card');
  const advDetails = $('sheets-adv-details');
  const legacyDetails = $('sheets-legacy-details');
  const setupCard = $('sheets-setup-card');

  const cloudRouteOn = isCloudRoute('sheets');
  const cloudStatus = typeof window._getCloudStatus === 'function' ? window._getCloudStatus() : {};
  const cloudSheetRaw = cloudStatus.spreadsheetUrl
    || (cloudStatus.spreadsheetId ? `https://docs.google.com/spreadsheets/d/${cloudStatus.spreadsheetId}` : '');
  const cloudSheetLink = httpsHref(cloudSheetRaw);
  const cloudLinked = Boolean(cloudStatus.spreadsheetId || cloudStatus.spreadsheetUrl);

  if (isTest) {
    if (simCard) simCard.style.display = 'block';
    if (cloudCard) cloudCard.style.display = 'none';
    if (connectedCard) connectedCard.style.display = 'none';
    if (syncCard) syncCard.style.display = 'none';
    if (advDetails) advDetails.style.display = 'none';
    if (legacyDetails) legacyDetails.style.display = 'none';
    renderMockSpreadsheet();
    return;
  }

  if (simCard) simCard.style.display = 'none';

  if (cloudRouteOn) {
    if (connectedCard) connectedCard.style.display = 'none';
    if (cloudCard) {
      cloudCard.style.display = 'block';
      cloudCard.classList.toggle('is-connected', cloudLinked);
      cloudCard.classList.toggle('is-needs-setup', !cloudLinked);
      const title = $('sheets-cloud-title');
      const sub = $('sheets-cloud-sub');
      const pillEl = $('sheets-cloud-pill');
      const openBtn = $('cloud-open-sheet-link');
      const testBtn = $('cloud-test-sheets-btn');
      if (title) {
        title.textContent = cloudLinked
          ? 'Google Sheet connected via Firebase Cloud'
          : 'Link your Google Sheet in Cloud services';
      }
      if (sub) {
        sub.textContent = cloudLinked
          ? `Synced automatically through your Cloud outbox — no script needed.${cloudStatus.spreadsheetId ? ` Sheet ID: ${cloudStatus.spreadsheetId}` : ''}`
          : 'Cloud Sheet sync is turned on, but no spreadsheet URL is saved yet. Open Cloud services to share your Sheet and save its link.';
      }
      if (pillEl) {
        pillEl.className = `tc-service-status ${cloudLinked ? 'is-ready' : 'is-attention'}`;
        pillEl.textContent = cloudLinked ? 'Connected' : 'Not linked';
      }
      if (openBtn) {
        if (cloudSheetLink) {
          openBtn.href = cloudSheetLink;
          openBtn.style.display = 'inline-flex';
        } else {
          openBtn.style.display = 'none';
        }
      }
      if (testBtn) testBtn.disabled = !cloudLinked;
    }
    if (syncCard) syncCard.style.display = cloudLinked ? 'block' : 'none';
    if (advDetails) advDetails.style.display = cloudLinked ? 'block' : 'none';
    if (legacyDetails) {
      legacyDetails.style.display = 'block';
      legacyDetails.open = false;
    }
    if (setupCard) setupCard.style.display = 'block';
    return;
  }

  // Legacy Apps Script mode
  if (cloudCard) cloudCard.style.display = 'none';
  if (sheetsUrl) {
    if (connectedCard) connectedCard.style.display = 'block';
    if (syncCard) syncCard.style.display = 'block';
    if (advDetails) advDetails.style.display = 'block';
    if (legacyDetails) {
      legacyDetails.style.display = 'block';
      legacyDetails.open = false;
    }
    if (setupCard) setupCard.style.display = 'block';
    const urlDisplay = $('sheets-url-display');
    if (urlDisplay) urlDisplay.textContent = sheetsUrl;
    const openBtn = $('open-sheet-link');
    if (openBtn) {
      const sheetLink = httpsHref(sheetsSpreadsheetUrl);
      if (sheetLink) {
        openBtn.href = sheetLink;
        openBtn.style.display = 'inline-flex';
      } else {
        openBtn.style.display = 'none';
      }
    }
  } else {
    if (connectedCard) connectedCard.style.display = 'none';
    if (syncCard) syncCard.style.display = 'none';
    if (advDetails) advDetails.style.display = 'none';
    if (legacyDetails) {
      legacyDetails.style.display = 'block';
      legacyDetails.open = true;
    }
    if (setupCard) setupCard.style.display = 'block';
  }
}

export {
  clearSimulatedSheet,
  renderMockSpreadsheet,
  selectSimSheetTab,
  simulatePostToSheets,
  updateSheetsTabUI,
};
