// The Google Sheet page: the "Sync all data" push, the log on screen, the test
// and verify buttons, the rows each book should have on the sheet, the e-mails
// the Apps Script sends, and the lazily fetched copy of that script for the
// "Connect your Google Sheet" tab. Sending one row, and the list of rows still
// waiting, is src/core/sheet-queue.js.
import { bookInSyncWithCloud, saveState } from '../core/book-saves.js';
import { activeBook, BOOKS, getBook, states } from '../core/store.js';
import { confirmDialog } from '../lib/modal.js';
import { escapeHtml } from '../lib/html.js';
import { cadEquivalentForSale, fmt, getBookCurrencyCode, normalizeCurrencyCode, salePayment } from '../lib/money.js';
import { calcArtistEarnings } from '../lib/earnings.js';
import { sortSheetPayloads } from '../lib/sheet-sync.js';
import {
  _sheetsQueue, addSheetsLog, enqueueSheetWrite, makeEventId, postToSheets, realSheetsUrl, sheetsDestination, sheetsLog,
  syncBatchToSheets, syncToSheets,
} from '../core/sheet-queue.js';
import { consignmentSyncPayload } from '../lib/consignment.js';
import { diffSheetRows, isMoneyOutRow, moneyOutSheetRows } from '../lib/sheet-rows.js';
import { callCloud, hasBackend, isCloudRoute, makeIdempotencyKey, queueSheetsOutbox } from '../lib/cloud-api.js';
import { on } from '../lib/actions.js';
import { today } from '../lib/calendar-day.js';
import { $ } from '../lib/dom.js';
import { EXPECTED_SCRIPT_VERSION, notifyUrl, sheetsUrl } from '../core/sheet-address.js';
import { isAuthor } from '../core/session.js';
import { isTestBook } from '../lib/test-book.js';
import { showToast } from '../lib/toast.js';
import { isTestBookId } from '../core/test-books.js';
import { shippingPurchaseRowPayload } from '../lib/shipping-row.js';
import { screens } from '../core/screens.js';

// Write one row and say what actually happened to it.
//
// This used to hand the row to syncToSheets with `book: 'Test'`. isTestBookId()
// treats any title containing "test" as the practice book, so syncToSheets
// dropped the row on the spot — and the button then announced "Test row sent"
// regardless. The one control the publisher had for checking the connection
// could not fail, because it never sent anything. It posts directly now, waits
// for the answer, and reports the sheet's own words when it refuses.
async function testSheets() {
  if (isCloudRoute('sheets')) {
    const btn = $('cloud-test-sheets-btn') || document.querySelector(`[data-action='["testSheets"]']`);
    const prev = btn ? btn.textContent : '';
    if (btn) { btn.textContent = 'Testing…'; btn.disabled = true; }
    try {
      const check = await callCloud('sheets', 'verify');
      showToast(`✓ Cloud Sheet connected: "${check.sheetName || 'OK'}"`);
    } catch (err) {
      showToast(`⚠ Cloud Sheet test failed: ${err.message}`, 'err', 5000);
    } finally {
      if (btn) { btn.textContent = prev; btn.disabled = false; }
    }
    return;
  }
  if (!sheetsUrl) { showToast('Connect your Google Sheet first', 'warn'); return; }
  const btn = document.querySelector(`[data-action='["testSheets"]']`);
  const prev = btn ? btn.textContent : '';
  if (btn) { btn.textContent = 'Testing…'; btn.disabled = true; }
  const num = 'TEST-' + Date.now().toString().slice(-4);
  const payload = {
    action: 'add',
    type: 'order',
    book: 'Connection check',
    date: today(),
    num,
    chan: 'Test',
    qty: 0,
    price: 0,
    total: 0,
    stockAfter: 0,
    currency: 'CAD',
    notes: 'Connection test — safe to delete this row',
    sheetsId: 'conn-test-' + Date.now()
  };
  try {
    const res = await postToSheets({
      version: 2,
      eventId: payload.sheetsId,
      action: 'add',
      sentAt: new Date().toISOString(),
      payload
    }, sheetsUrl, { simulate: isTestBookId(activeBook) });
    if (res === 'unknown') {
      addSheetsLog('Connection check', 'Order', `${num} · Test · 0×`, 'unknown');
      showToast('Sent, but your browser could not read the reply — check the sheet for ' + num, 'warn', 6000);
    } else {
      addSheetsLog('Connection check', 'Order', `${num} · Test · 0×`, 'ok');
      showToast('✓ Connection works — row ' + num + ' is in your sheet');
    }
  } catch (e) {
    const why = (e && e.message) || 'the sheet did not answer';
    addSheetsLog('Connection check', 'Order', `${num} · Test · 0× [${why}]`, 'err');
    showToast('⚠ Test failed: ' + why, 'err', 8000);
  } finally {
    if (btn) { btn.textContent = prev || 'Test connection'; btn.disabled = false; }
  }
  screens.checkSheetsVersion();
}

// Stamp a stable sheetsId on every existing record that lacks one so future
// edits/voids can be matched against the corresponding sheet row.
// Operates on the in-memory `states` object and persists each touched book.
async function backfillSheetsIds() {
  let hist = 0, ledger = 0, transfers = 0;
  const touched = new Set();
  for (const bookId of Object.keys(states || {})) {
    const s = states[bookId];
    // A book that never loaded is a stand-in, not its data; the practice book
    // never reaches the sheet.
    if (!s || s._loadFailed || isTestBookId(bookId)) continue;
    let dirty = false;
    if (Array.isArray(s.hist)) {
      for (const h of s.hist) if (!h.sheetsId) { h.sheetsId = makeEventId(); hist++; dirty = true; }
    }
    if (Array.isArray(s.ledger)) {
      for (const e of s.ledger) if (!e.sheetsId) { e.sheetsId = makeEventId(); ledger++; dirty = true; }
    }
    // A held transfer is the same sheet row as its sale, so it takes the sale's
    // id. A fresh id of its own made receiving the transfer write the sale to
    // the sheet a second time.
    if (Array.isArray(s.artistTransfers)) {
      for (const t of s.artistTransfers) {
        if (t.sheetsId) continue;
        const sale = (s.hist || []).find(h => h.sheetsId && h.artistPending && h.num === t.num);
        if (sale) { t.sheetsId = sale.sheetsId; transfers++; dirty = true; }
      }
    }
    if (dirty) touched.add(bookId);
  }
  await Promise.all(Array.from(touched).map(bookId => saveState(bookId)));
  return { hist, ledger, transfers, books: touched.size };
}

async function backfillAndResync() {
  if (!hasBackend('sheets', sheetsUrl)) { showToast('Connect Google Sheets first', 'warn'); return; }
  if (!(await confirmDialog(
    'This repairs the Google Sheet in one pass:\n' +
    '1. Stamps a stable ID on every record missing one\n' +
    '2. Clears the sheet, then re-adds a clean copy of every live record\n\n' +
    'Result: duplicate rows disappear, CAD equivalents refill, and voided\n' +
    'entries drop off. Your app data is untouched. Continue?',
    { title: 'Repair legacy rows', okLabel: 'Continue' }
  ))) return;
  const counts = await backfillSheetsIds();
  showToast(`Stamped IDs on ${counts.hist + counts.ledger + counts.transfers} record(s) across ${counts.books} book(s)`);
  if (typeof pushAllToSheets === 'function') pushAllToSheets({ rebuild: true, skipConfirm: true });
}

async function notifyPublisherSubmission(kind, data, summary) {
  if (isCloudRoute('mail')) {
    try {
      const book = (typeof getBook === 'function') ? getBook() : (BOOKS && BOOKS[activeBook]) || {};
      await callCloud(
        'mail',
        'notifypublisher',
        {
          kind,
          bookId: activeBook,
          bookTitle: book.title || activeBook || '',
          submittedAt: new Date().toISOString(),
          summary: summary || '',
          data,
        },
        { idempotencyKey: makeIdempotencyKey('notify') },
      );
      return;
    } catch (e) {
      console.warn('notifyPublisher via Cloud Functions failed', e);
    }
  }
  // Prefer the local Sheet URL (publisher device); fall back to the shared
  // endpoint loaded from cloud settings (artist devices that never set up the
  // Sheet) so the approval email fires no matter who submitted.
  const url = sheetsUrl || notifyUrl;
  if (!url) return;
  try {
    const book = (typeof getBook === 'function') ? getBook() : (BOOKS && BOOKS[activeBook]) || {};
    await postToSheets({
      version: 2,
      action: 'notifyPublisher',
      eventId: 'notify-' + Date.now(),
      payload: {
        action: 'notifyPublisher',
        kind,
        bookId: activeBook,
        bookTitle: book.title || activeBook || '',
        authorEmail: book.authorEmail || '',
        submittedAt: new Date().toISOString(),
        summary: summary || '',
        data
      }
    }, url);
  } catch (e) {
    // Don't fail silently: a misconfigured/stale endpoint means the publisher
    // never learns a submission is waiting. Surface it so it can be fixed.
    console.warn('notifyPublisher failed', e);
    showToast('⚠ Submitted, but could not alert the publisher by email', 'warn', 4000);
  }
}

// Publisher-only: fire a harmless notifyPublisher probe so the whole approval-
// email chain (Web App reachable + MailApp authorised + correct deployment) can
// be confirmed end-to-end without staging a real submission.
async function sendTestNotification() {
  if (isCloudRoute('mail')) {
    const btn = (isCloudRoute('sheets') ? $('cloud-test-notify-btn') : $('test-notify-btn'))
      || $('cloud-test-notify-btn')
      || $('test-notify-btn');
    const prev = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }
    try {
      const res = await callCloud(
        'mail',
        'notifypublisher',
        {
          kind: 'Test Notification',
          bookId: activeBook || '',
          bookTitle: 'Test — please ignore',
          submittedAt: new Date().toISOString(),
          summary: 'This is a test of the approval-notification email. If it reached your inbox, alerts are working.',
          data: { test: true },
        },
        { idempotencyKey: makeIdempotencyKey('notify-test') },
      );
      if (res && res.ok && res.notified) {
        showToast('✓ Test email sent to lyricalmyricalbooks@gmail.com');
      } else {
        showToast('Sent — check lyricalmyricalbooks@gmail.com to confirm', 'warn', 4500);
      }
    } catch (e) {
      showToast('⚠ Test failed: ' + (e.message || 'could not reach the notifier'), 'err', 5000);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = prev; }
    }
    return;
  }
  const url = sheetsUrl || notifyUrl;
  if (!url) { showToast('Connect your Google Sheet first', 'warn'); return; }
  const btn = $('test-notify-btn');
  const prev = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }
  try {
    const res = await postToSheets({
      version: 2,
      action: 'notifyPublisher',
      eventId: 'notify-test-' + Date.now(),
      payload: {
        action: 'notifyPublisher',
        kind: 'Test Notification',
        bookId: activeBook || '',
        bookTitle: 'Test — please ignore',
        authorEmail: '',
        submittedAt: new Date().toISOString(),
        summary: 'This is a test of the approval-notification email. If it reached your inbox, alerts are working.',
        data: { test: true }
      }
    }, url);
    if (res && res.ok && res.notified) {
      showToast('✓ Test email sent to lyricalmyricalbooks@gmail.com');
    } else {
      // no-cors fallback (res === 'unknown') can't read the response — the POST
      // went out but we can't confirm the send. Tell the user to check.
      showToast('Sent — check lyricalmyricalbooks@gmail.com to confirm', 'warn', 4500);
    }
  } catch (e) {
    showToast('⚠ Test failed: ' + (e.message || 'could not reach the notifier'), 'err', 5000);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = prev; }
  }
}

// Publisher-only: email the book's artist a payment request via the connected
// Apps Script Web App (free Gmail send — no API key in the client). Triggered
// by the "Email artist for payment" button on the per-book dashboard.
// `asked`: the owner has already said yes, on the assistant's own button. Throws then, instead of a message on screen.
async function emailArtistForPayment({ bookId = activeBook, asked = false } = {}) {
  if (isAuthor()) { showToast('Publisher only', 'warn'); return; }
  if (!bookId || bookId === 'all') { showToast('Open a book first', 'warn'); return; }
  if (!hasBackend('mail', sheetsUrl)) { showToast('Connect your Google Sheet or Cloud mail first to send email', 'warn'); return; }
  const book = asked ? BOOKS[bookId] : getBook();
  const to = (book.authorEmail || '').trim();
  if (!to) { showToast('No artist email on file for this book', 'warn'); return; }
  if (!asked && !(await confirmDialog(`The artist gets an email asking for this book's payment.`, { title: `Send a payment request to ${to}?`, okLabel: 'Send email' }))) return;
  const title = book.title || bookId;
  const authorName = book.author || '';
  const currency = book.currency || 'CAD';
  // What the author owes, not what the shops do.
  const owed = states[bookId] ? calcArtistEarnings(book, states[bookId]).owedByArtist : 0;
  const amountDue = owed > 0 ? fmt(owed, book.currency) : '';
  const subject = `Payment request — ${title}`;
  const body = [
    `Hi${authorName ? ' ' + authorName : ''},`,
    '',
    `This is a friendly reminder regarding outstanding payments for "${title}".`,
    'When you have a moment, please log in to the inventory app and submit or forward any payments due so the ledger stays up to date.',
    '',
    'Thank you,',
    'Lyricalmyrical Books'
  ].join('\n');
  const btn = asked ? null : $('d-email-artist-btn');
  const prev = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }
  try {
    if (isCloudRoute('mail')) {
      const res = await callCloud(
        'mail',
        'emailauthor',
        { to, authorName, bookId, bookTitle: title, subject, body, amountDue, currency },
        { idempotencyKey: makeIdempotencyKey('emailauthor') },
      );
      if (res?.error) throw new Error(res.error);
    } else {
      await postToSheets({
        version: 2,
        action: 'emailAuthor',
        eventId: 'emailauthor-' + Date.now(),
        payload: { action: 'emailAuthor', to, authorName, bookId, bookTitle: title, subject, body, amountDue, currency }
      });
    }
    showToast('✓ Payment request sent to ' + to);
  } catch (e) {
    console.warn('emailAuthor failed', e);
    if (asked) throw e;
    showToast('⚠ Could not send email', 'err');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = prev; }
  }
}

let _isBulkSync = false;
let _bulkTotal = 0;
let _bulkDone = 0;
let _bulkFailed = 0;
// One batch is one Apps Script execution: it scans every managed tab for
// existing ids, deletes the rows it is replacing, appends the new ones and
// re-sorts. At 200 rows that regularly ran past the point where the browser
// gave up waiting, and the whole queue stalled behind the row that hung.
const SHEETS_BULK_BATCH_SIZE = 60;

// Cache the backend's advertised capabilities for this session so the rebuild
// flow can tell whether the deployed Apps Script understands the 'reset'
// action. An out-of-date backend would otherwise mistake the control message
// for a blank data row, so we only send it when support is confirmed.
let _sheetsCaps = null;
const CLOUD_SHEETS_CAPS = { reset: true, batchSync: true, expenseRows: true, prune: true, renameBook: true };
const sheetsDestKey = () => (isCloudRoute('sheets') ? 'firebase-cloud-sheets' : realSheetsUrl());
async function fetchSheetsCapabilities() {
  const isTest = isTestBookId(activeBook);
  if (isTest) {
    return { reset: true, batchSync: true };
  }
  if (isCloudRoute('sheets')) return { ...CLOUD_SHEETS_CAPS };
  if (_sheetsCaps) return _sheetsCaps;
  if (!sheetsUrl) return {};
  // Only cache a backend that actually advertises capabilities. An older
  // deployment returns none — leave the cache empty so a retry after the
  // user redeploys can detect the new support without a page reload.
  const caps = await readSheetsCapabilities(sheetsUrl);
  if (caps && Object.keys(caps).length) { _sheetsCaps = caps; return _sheetsCaps; }
  return {};
}

// What the deployment at `url` says it can do, or null when it could not be
// asked (offline, a blocked request, not our script). A successful answer is
// remembered per address so the automatic expense rows can be queued offline,
// when the deployment cannot be asked.
const SHEETS_CAPS_KEY = 'lm-sheets-caps-v1';
async function readSheetsCapabilities(url) {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (!data || typeof data.service !== 'string') return null;
    const caps = data.capabilities || {};
    try { localStorage.setItem(SHEETS_CAPS_KEY, JSON.stringify({ url, caps })); } catch (_) { /* keep going */ }
    return caps;
  } catch (_) { return null; }
}
function savedSheetsCaps(url) {
  try {
    const saved = JSON.parse(localStorage.getItem(SHEETS_CAPS_KEY) || 'null');
    return saved && saved.url === url && saved.caps && typeof saved.caps === 'object' ? saved.caps : null;
  } catch (_) { return null; }
}
// A deployment's answer is reused for this long before it is asked again, so an
// old script that lacks a capability is not pinged on every save. The answer
// belongs to one sheet address; connecting a different sheet asks afresh.
const SHEETS_CAPS_RECHECK_MS = 10 * 60 * 1000;
let _capsProbe = null;   // { url, promise } while a question is in flight
let _capsAnswer = null;  // { url, at, caps } — the last answer that came back
async function sheetsSupports(cap) {
  if (isCloudRoute('sheets')) return !!CLOUD_SHEETS_CAPS[cap];
  const url = realSheetsUrl();
  if (!url) return false;
  const saved = savedSheetsCaps(url);
  if (saved && saved[cap]) return true;
  if (_capsAnswer && _capsAnswer.url === url && Date.now() - _capsAnswer.at < SHEETS_CAPS_RECHECK_MS) {
    return !!_capsAnswer.caps[cap];
  }
  if (!_capsProbe || _capsProbe.url !== url) {
    const promise = readSheetsCapabilities(url).then(caps => {
      // No answer at all (offline): ask again next time rather than waiting.
      if (caps) _capsAnswer = { url, at: Date.now(), caps };
      return caps;
    }).finally(() => { if (_capsProbe && _capsProbe.promise === promise) _capsProbe = null; });
    _capsProbe = { url, promise };
  }
  const caps = await _capsProbe.promise;
  return !!(caps && caps[cap]);
}

// Build the Sheets payload for one in-app order (history) entry. Voided entries
// are never turned into rows — they are removed from the sheet instead.
function orderRowPayload(book, nativeCur, h) {
  const totalNative = h.qty * h.price;
  const cadEquiv = cadEquivalentForSale({ nativeCurrency: nativeCur, totalNative, payment: salePayment(h) });
  return {
    type: 'order', book: book.title, date: h.date, num: h.num, chan: h.chan,
    qty: h.qty, price: h.price, total: totalNative, stockAfter: h.after,
    notes: h.notes || '',
    sheetsId: h.sheetsId || '',
    currency: nativeCur,
    paymentCurrency: normalizeCurrencyCode(h.payment?.currency || nativeCur, 'CAD'),
    paymentAmount: salePayment(h)?.amount ?? totalNative,
    paymentRate: h.payment?.rate ?? '',
    convertedTotal: cadEquiv,
    status: 'OK'
  };
}

// Every row a book should have on the sheet right now, built by the same
// helpers the live writes use: each sale, the postage a customer paid on it,
// each consignment movement and, when asked, each expense and artist payment.
// Null when this device is not sure of the book — it never loaded, or it is the
// practice book — so nothing is sent, or removed, on its behalf.
//
// "Sync all data" used to build consignment rows with its own copy of this
// code, which read a book with no currency set as CAD where every live write
// (and the rest of the app) reads it as EUR.
function liveSheetRowsForBook(bid, { moneyOut = false } = {}) {
  const book = BOOKS[bid];
  const s = states[bid];
  if (!book || !s || s._loadFailed) return null;
  if (isTestBook(book) || isTestBookId(bid)) return null;
  const nativeCur = normalizeCurrencyCode(getBookCurrencyCode(book), 'CAD');
  const rows = [];
  (s.hist || []).forEach(h => {
    if (h.consignmentLink || h.voided) return; // ledger is the canonical consignment row
    rows.push(orderRowPayload(book, nativeCur, h));
    if ((Number(h.shippingPaid || 0) || 0) > 0) rows.push(shippingPurchaseRowPayload(book, nativeCur, h));
  });
  (s.ledger || []).forEach(e => {
    if (!e.voided) rows.push(consignmentSyncPayload(book, e));
  });
  if (moneyOut) rows.push(...moneyOutSheetRows(book, bid, s));
  return rows;
}

// ── Tidying rows the app no longer has ─────────────────────────────────────
// "Sync all data" adds and updates rows but never removed one whose record had
// left the app without being voided: a duplicate the app cleaned up, a website
// order taken back to New, a sale moved to another book. The sheet kept
// counting that money until a full rebuild. After the sync, one more request
// asks the sheet to drop any row of the synced books whose id the app does not
// hold.
//
// The list of ids to keep is worked out when the request is sent, from the
// books as they are then, so a sale recorded while the sync was running (here,
// or on another device and already received) is kept. A request that sat
// unsent for over 15 minutes is dropped instead — after that long the app
// could be missing records the sheet has.

function queueSheetsPrune(bookIds) {
  if (!hasBackend('sheets', realSheetsUrl()) || !bookIds.length) return;
  const summary = `Remove rows no longer in the app · ${bookIds.length} book${bookIds.length === 1 ? '' : 's'}`;
  if (isCloudRoute('sheets')) {
    const scope = pruneScope(bookIds);
    if (!scope || !Array.isArray(scope.books) || !scope.books.length) return;
    const outboxId = 'prune-' + makeEventId();
    addSheetsLog('All books', 'Tidy', summary, 'queued');
    void queueSheetsOutbox(outboxId, { action: 'prune', books: scope.books, keepIds: scope.keepIds, sheetsId: outboxId })
      .then(() => addSheetsLog('All books', 'Tidy', summary, 'ok'))
      .catch((err) => addSheetsLog('All books', 'Tidy', `${summary} [${err.message}]`, 'err'));
    return;
  }
  enqueueSheetWrite({
    id: 'prune-' + makeEventId(),
    payload: { action: 'prune', bookIds },
    summary,
    book: 'All books',
    type: 'Tidy',
    count: 0,
    bulk: true,
    queuedAt: Date.now(),
    attempts: 0,
    nextTryAt: Date.now(),
    ...sheetsDestination()
  });
}

// The titles the sheet may tidy and every id to keep for them. A title is only
// included when every book carrying it is one this device is sure of — loaded,
// and with no change still waiting to upload — because two books can share a
// title and the sheet tells them apart by title alone.
function pruneScope(bookIds) {
  const wanted = new Set(bookIds);
  const titleSure = new Map();
  const keepIds = [];
  Object.keys(BOOKS || {}).forEach(bid => {
    const book = BOOKS[bid];
    const title = book && String(book.title || '').trim();
    if (!title) return;
    const sure = wanted.has(bid) && bookInSyncWithCloud(bid);
    const rows = sure ? liveSheetRowsForBook(bid, { moneyOut: true }) : null;
    if (!rows) { titleSure.set(title, false); return; }
    if (!titleSure.has(title)) titleSure.set(title, true);
    rows.forEach(r => { if (r.sheetsId) keepIds.push(String(r.sheetsId)); });
  });
  const books = [...titleSure].filter(([, sure]) => sure).map(([title]) => title);
  return { books, keepIds };
}

// ── Expenses and artist payments, kept up to date automatically ────────────
// A book's expenses and its payments to the artist are changed from more than
// a dozen places (the expense form, receipt imports, gifted copies, shipping
// labels, settlements…). Rather than a sheet write at each, every save of a
// book compares the rows it should have (src/lib/sheet-rows.js) with what was
// last sent for it, and queues only the difference. What was sent is
// remembered per sheet address, so connecting a different sheet sends
// everything again.
const SHEETS_MONEY_OUT_KEY = 'lm-sheets-money-out-v1';
function readMoneyOutSent(url) {
  let v = null;
  try { v = JSON.parse(localStorage.getItem(SHEETS_MONEY_OUT_KEY) || 'null'); } catch (_) { v = null; }
  if (!v || typeof v !== 'object' || v.url !== url || !v.books || typeof v.books !== 'object') return { url, books: {} };
  return v;
}
function writeMoneyOutSent(v) {
  try { localStorage.setItem(SHEETS_MONEY_OUT_KEY, JSON.stringify(v)); } catch (e) { console.warn('Could not remember the expense rows sent', e); }
}
function rememberMoneyOutRows(rowsByBook) {
  const url = sheetsDestKey();
  if (!url) return;
  const sent = readMoneyOutSent(url);
  Object.keys(rowsByBook).forEach(bid => { sent.books[bid] = diffSheetRows({}, rowsByBook[bid]).next; });
  writeMoneyOutSent(sent);
}

const _moneyOutTimers = new Map();
let _moneyOutPagehideBound = false;
function scheduleMoneyOutSheetSync(bid) {
  if (!bid || !sheetsDestKey() || !BOOKS || !BOOKS[bid]) return;
  if (!_moneyOutPagehideBound && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    _moneyOutPagehideBound = true;
    window.addEventListener('pagehide', flushMoneyOutSheetSyncTimers);
  }
  if (_moneyOutTimers.has(bid)) clearTimeout(_moneyOutTimers.get(bid));
  _moneyOutTimers.set(bid, setTimeout(() => {
    _moneyOutTimers.delete(bid);
    syncMoneyOutRows(bid).catch(e => console.warn('Expense rows for the sheet could not be queued', e));
  }, 1500));
}
function scheduleMoneyOutSheetSyncAll() {
  Object.keys(BOOKS || {}).forEach(scheduleMoneyOutSheetSync);
}
function flushMoneyOutSheetSyncTimers() {
  for (const [bid, timer] of _moneyOutTimers.entries()) {
    clearTimeout(timer);
    _moneyOutTimers.delete(bid);
    syncMoneyOutRows(bid).catch(() => {});
  }
}

async function syncMoneyOutRows(bid) {
  const url = sheetsDestKey();
  if (!url) return;
  const book = BOOKS[bid];
  const s = states[bid];
  if (!book || !s || s._loadFailed || isTestBook(book) || isTestBookId(bid)) return;
  // An older script would add these to its revenue table. Nothing is sent, or
  // remembered as sent, until the deployment says it understands them.
  if (!(await sheetsSupports('expenseRows'))) return;
  if (sheetsDestKey() !== url) return;
  const sent = readMoneyOutSent(url);
  const { changed, removed, next } = diffSheetRows(sent.books[bid], moneyOutSheetRows(book, bid, s));
  if (!changed.length && !removed.length) return;
  const deletes = removed.map(id => ({
    action: 'delete', type: id.startsWith('payout-') ? 'payout' : 'expense', book: book.title, sheetsId: id
  }));
  const rows = deletes.concat(changed);
  if (rows.length === 1) syncToSheets(rows[0]);
  else syncBatchToSheets(rows, `${book.title} · expenses & artist payments`);
  sent.books[bid] = next;
  writeMoneyOutSent(sent);
}

// Push every live record to Sheets.
//   • rebuild:true  → clear the managed sheets first (removes duplicates, stale
//     VOID rows and blank-CAD legacy rows), then re-add a clean copy. Requires a
//     backend that advertises the 'reset' capability; falls back to in-place.
//   • rebuild:false → in-place upsert by stable id; voided entries are deleted,
//     then rows the app no longer has are removed (see queueSheetsPrune).
async function pushAllToSheets(opts = {}) {
  const { rebuild = false, skipConfirm = false } = opts;
  if (!hasBackend('sheets', sheetsUrl)) { showToast('Connect Google Sheets first', 'warn'); return; }
  if (!skipConfirm) {
    const msg = rebuild
      ? 'Rebuild the Google Sheet from the app: this clears the current rows, then re-adds every live record so duplicates disappear, CAD equivalents refill, and voided entries drop off. Continue?'
      : 'This sends every live record for all books — sales, consignment, expenses and artist payments — and removes rows for anything no longer in the app. Continue?';
    if (!(await confirmDialog(msg, { okLabel: 'Continue' }))) return;
  }

  const btn = $('push-all-btn');
  const bar = $('sync-progress-bar');
  const fill = $('sync-progress-fill');
  const stats = $('sync-stats');

  _isBulkSync = true;
  if (btn) { btn.disabled = true; btn.textContent = 'Queueing...'; }
  if (bar) bar.style.display = 'block';
  if (stats) stats.style.display = 'block';
  if (fill) fill.style.width = '0%';

  // A true rebuild needs the backend to clear managed sheets first. Only ask for
  // that when the deployed script advertises support.
  const caps = await fetchSheetsCapabilities();
  const canBatch = !!caps.batchSync;
  let willReset = false;
  if (rebuild) {
    willReset = !!caps.reset;
    if (!willReset) {
      showToast('Redeploy your Apps Script to enable a full rebuild — resyncing in place for now', 'warn', 5000);
    }
  }
  // Expense and artist-payment rows need a script that keeps them out of its
  // revenue totals (v56); an older one gets the sales rows only.
  const withMoneyOut = !!caps.expenseRows;

  // A record with no stable id cannot be matched to its row, so every sync
  // appended it again — CSV-imported orders and inventory write-offs never had
  // one. Give every record its id before building the rows.
  try {
    await backfillSheetsIds();
  } catch (e) {
    console.warn('Could not stamp sync ids before syncing', e);
  }

  const control = [];
  if (willReset) control.push({ action: 'reset', type: 'control', book: 'Overview' });

  const toSync = [];
  const deletions = [];
  const syncedBooks = [];
  const moneyOutByBook = {};
  Object.keys(BOOKS).forEach(bid => {
    const rows = liveSheetRowsForBook(bid, { moneyOut: withMoneyOut });
    if (!rows) return;
    const book = BOOKS[bid];
    syncedBooks.push(bid);
    toSync.push(...rows);
    if (withMoneyOut) moneyOutByBook[bid] = rows.filter(isMoneyOutRow);
    // A reset empties the sheet, so only the in-place path needs an explicit
    // delete to clear a previously-synced voided row.
    if (willReset) return;
    const s = states[bid];
    (s.hist || []).forEach(h => {
      if (h.consignmentLink || !h.voided || !h.sheetsId) return;
      deletions.push({ action: 'delete', type: 'order', book: book.title, sheetsId: h.sheetsId });
      if ((Number(h.shippingPaid || 0) || 0) > 0) deletions.push({ action: 'delete', type: 'shipping', book: book.title, sheetsId: h.sheetsId + '-shipping' });
    });
    (s.ledger || []).forEach(e => {
      if (e.voided && e.sheetsId) deletions.push({ action: 'delete', type: 'consignment', book: book.title, sheetsId: e.sheetsId });
    });
  });

  const queue = control.concat(deletions, toSync);
  _bulkTotal = queue.length;
  _bulkDone = 0;
  _bulkFailed = 0;

  if (_bulkTotal === 0) {
    showToast('No records found to sync', 'warn');
    _isBulkSync = false;
    if (btn) { btn.disabled = false; btn.textContent = 'Sync all data'; }
    if (bar) bar.style.display = 'none';
    if (stats) stats.style.display = 'none';
    return;
  }

  if (stats) stats.textContent = `Queueing ${_bulkTotal} records...`;
  if (canBatch) {
    for (const row of control) syncToSheets(row, { bulk: true });
    // Removals first (they clear the rows the additions replace), then the
    // additions oldest-first, so a rebuilt sheet comes back in date order
    // instead of in whichever order the books happened to be iterated.
    const dataRows = deletions.concat(sortSheetPayloads(toSync));
    for (let i = 0; i < dataRows.length; i += SHEETS_BULK_BATCH_SIZE) {
      syncBatchToSheets(dataRows.slice(i, i + SHEETS_BULK_BATCH_SIZE), rebuild ? 'Rebuild batch' : 'Sync batch', { bulk: true });
    }
  } else {
    for (const row of control.concat(deletions, sortSheetPayloads(toSync))) syncToSheets(row, { bulk: true });
  }
  // These rows are now on their way, so the automatic expense updates start
  // from them rather than sending them a second time.
  if (withMoneyOut) rememberMoneyOutRows(moneyOutByBook);
  if (!willReset && caps.pruneOrphans) queueSheetsPrune(syncedBooks);
  if (btn) btn.textContent = canBatch ? 'Syncing batches...' : 'Syncing...';
}

// ── A book renamed in the app ──────────────────────────────────────────────
// Its old rows sat on a tab under the old title while new ones started a
// second tab, so the sheet showed the book in two halves and a restore from
// the sheet saw only the newer one. The sheet now renames the tab and the rows
// (v57). An older script cannot, so it is told nothing and the toast says why.
async function queueSheetsRename(from, to, bookColor) {
  if (!sheetsDestKey() || !from || !to || from === to) return;
  if (!(await sheetsSupports('renameBook'))) {
    showToast('Renamed. To move this book\'s older rows in your Google Sheet to the new name, update the sheet script on the Google Sheet screen, then tap Sync all data.', 'warn', 8000);
    return;
  }
  syncToSheets({ action: 'renamebook', type: 'control', book: to, from, to, bookColor: bookColor || '' });
}

// ── When the sheet last matched the app ────────────────────────────────────
// Remembered on this device when a "Sync all data" finishes, so the Google
// Sheet screen can say whether the sheet is known to be complete.
const SHEETS_LAST_FULL_SYNC_KEY = 'lm-sheets-last-full-sync-v1';
function rememberFullSync(total, failed) {
  try {
    localStorage.setItem(SHEETS_LAST_FULL_SYNC_KEY, JSON.stringify({ url: realSheetsUrl(), at: Date.now(), total, failed }));
  } catch (_) { /* the line just stays as it was */ }
  renderLastFullSync();
}
function readLastFullSync() {
  try {
    const v = JSON.parse(localStorage.getItem(SHEETS_LAST_FULL_SYNC_KEY) || 'null');
    return v && v.url === realSheetsUrl() && Number.isFinite(v.at) ? v : null;
  } catch (_) { return null; }
}
const _lastSyncFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
function lastFullSyncText(last, waiting) {
  const pending = waiting ? ` ${waiting} change${waiting === 1 ? ' is' : 's are'} still waiting to send.` : '';
  if (!last) return `This device hasn't run Sync all data on this sheet yet, so older records may be missing from it.${pending}`;
  const when = _lastSyncFormat.format(new Date(last.at));
  if (last.failed) {
    return `Last Sync all data: ${when} — ${last.failed} record${last.failed === 1 ? '' : 's'} didn't reach the sheet. Tap Sync all data to send them again.${pending}`;
  }
  return `Last Sync all data: ${when} — every record reached the sheet.${pending}`;
}
function renderLastFullSync() {
  const el = $('sheets-last-sync');
  if (!el) return;
  const last = readLastFullSync();
  el.textContent = lastFullSyncText(last, _sheetsQueue.length);
  el.classList.toggle('is-warn', !last || !!last.failed);
}

/** So many more rows of a "Sync all data" are dealt with; `failed` of them never reached the sheet. */
function updateBulkProgress(done = 1, failed = 0) {
  _bulkFailed += failed;
  if (!_isBulkSync) return;
  _bulkDone += done;
  const pct = Math.min(100, (_bulkDone / _bulkTotal) * 100);
  const fill = $('sync-progress-fill');
  const stats = $('sync-stats');
  const btn = $('push-all-btn');

  if (fill) fill.style.width = pct + '%';
  if (stats) stats.textContent = `Syncing: ${_bulkDone} / ${_bulkTotal} (${Math.round(pct)}%)`;

  if (_bulkDone >= _bulkTotal) {
    _isBulkSync = false;
    rememberFullSync(_bulkTotal, _bulkFailed);
    if (btn) { btn.disabled = false; btn.textContent = 'Sync all data'; }
    if (stats) stats.textContent = `✓ Queue processed: ${_bulkTotal} records.`;
    showToast(`✓ Sheets queue processed: ${_bulkTotal} records.`);
    setTimeout(() => {
      if (!_isBulkSync) {
        if ($('sync-progress-bar')) $('sync-progress-bar').style.display = 'none';
        if ($('sync-stats')) $('sync-stats').style.display = 'none';
      }
    }, 4000);
  }
}

let _syncLogPage = 0;
function turnSheetsLogPage(by) {
  _syncLogPage = Math.max(0, _syncLogPage + by); // the drawing below stops at the last page
  renderSheetsLog();
}
function renderSheetsLog() {
  renderLastFullSync();
  const b = $('sheets-log-body');
  if (!b) return;
  if (!sheetsLog.length) {
    b.innerHTML = `
      <tr>
        <td colspan="5" style="padding:0;border:none;">
          <div class="empty-state sheets-empty-state" style="padding:32px 16px;text-align:center;">
            <div class="e-icon" aria-hidden="true">📊</div>
            <strong style="font-size:14px;font-weight:700;color:var(--os-ink);display:block;margin-bottom:4px;">Nothing sent yet</strong>
            <p style="font-size:12.5px;color:var(--os-second);max-width:400px;margin:0 auto 12px;line-height:1.45;">Each sale and expense sent to your Google Sheet shows here.</p>
            <div style="display:flex;justify-content:center;gap:8px;flex-wrap:wrap;">
              <button type="button" class="btn sm gold" ${on.click('testSheets')} style="min-height:44px;display:inline-flex;align-items:center;gap:6px;" title="Test connection to Google Sheets">
                <span aria-hidden="true">🔄</span>
                <span>Test the link</span>
              </button>
            </div>
          </div>
        </td>
      </tr>
    `;
    return;
  }
  const PAGE_SIZE = 15;
  const totalPages = Math.ceil(sheetsLog.length / PAGE_SIZE);
  if (_syncLogPage >= totalPages) _syncLogPage = Math.max(0, totalPages - 1);
  const pageItems = sheetsLog.slice(_syncLogPage * PAGE_SIZE, (_syncLogPage + 1) * PAGE_SIZE);

  const labelFor = (st) => st === 'ok' ? 'Written' : st === 'unknown' ? 'Sent (unverified)' : st === 'queued' ? 'Queued' : st === 'retry' ? 'Retrying' : 'Failed';
  const classFor = (st) => st === 'ok' || st === 'unknown' ? 'ok' : st === 'queued' || st === 'retry' ? 'syncing' : 'err';
  const iconFor = (st) => st === 'ok' ? '✓' : st === 'unknown' ? '~' : st === 'queued' ? '…' : st === 'retry' ? '↻' : '⚠';

  let html = pageItems.map(l => `<tr>
      <td class="sheets-time tnum">${escapeHtml(l.time)}</td>
      <td class="sheets-book">${escapeHtml(l.book)}</td>
      <td><span class="sheets-type">${escapeHtml(l.type)}</span></td>
      <td class="sheets-summary">${escapeHtml(l.summary)}</td>
      <td>
        <span class="log-status ${classFor(l.status)}"></span>
        <span class="sheets-status ${classFor(l.status)}">${iconFor(l.status)} ${labelFor(l.status)}</span>
      </td>
    </tr>`).join('');

  if (totalPages > 1) {
    html += `<tr><td colspan="5" class="sheets-pager">
      <button class="btn sm" ${on.click('turnSheetsLogPage', -1)} ${_syncLogPage === 0 ? 'disabled' : ''}>← Prev</button>
      <span class="sheets-page-label">Page ${_syncLogPage + 1} of ${totalPages}</span>
      <button class="btn sm" ${on.click('turnSheetsLogPage', 1)} ${_syncLogPage === totalPages - 1 ? 'disabled' : ''}>Next →</button>
    </td></tr>`;
  }
  b.innerHTML = html;
}
// The Apps Script source (~50 KB) is no longer embedded in index.html — it is
// fetched on demand the first time the "Connect your Google Sheet" tab opens,
// keeping that weight off every page load. Assigned via textContent so the raw
// source needs no HTML-escaping. _gasCodeLoaded guards against re-fetching.
let _gasCodeLoaded = false;
async function loadGasCode() {
  const scriptVerEl = $('gas-script-ver');
  if (scriptVerEl) scriptVerEl.textContent = EXPECTED_SCRIPT_VERSION;
  const scriptVerTagEl = $('gas-script-ver-tag');
  if (scriptVerTagEl) scriptVerTagEl.textContent = EXPECTED_SCRIPT_VERSION;
  const expectedEl = $('sheets-expected-version');
  if (expectedEl) expectedEl.textContent = EXPECTED_SCRIPT_VERSION;
  if (_gasCodeLoaded) return;
  const el = $('gas-code'); if (!el) return;
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}gas-code.txt?v=${encodeURIComponent(EXPECTED_SCRIPT_VERSION)}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    el.textContent = await res.text();
    _gasCodeLoaded = true;
  } catch (e) {
    el.textContent = 'Could not load the backend code. Check your connection and reopen this tab.';
    console.warn('[gas-code] load failed', e);
  }
}
function copyGasCode() {
  const el = $('gas-code');
  const text = el ? el.textContent : '';
  if (!_gasCodeLoaded || !text) { showToast('Code still loading — try again in a moment', 'warn'); return; }
  navigator.clipboard.writeText(text).then(() => {
    showToast('✓ Code copied to clipboard!');
    const btn = $('copy-gas-code-btn');
    if (btn) {
      const origHtml = btn.innerHTML;
      btn.innerHTML = '<span class="copy-gas-btn-icon" aria-hidden="true">✓</span><span class="copy-gas-btn-label">Copied!</span>';
      btn.classList.add('copied');
      setTimeout(() => {
        btn.innerHTML = origHtml;
        btn.classList.remove('copied');
      }, 2000);
    }
  }).catch((err) => {
    console.error('[gas-code] copy failed', err);
    showToast('Failed to copy to clipboard', 'err');
  });
}
async function verifyUrl() {
  if (!sheetsUrl) return;
  const btn = $('verify-url-btn');
  if (btn) { btn.textContent = 'Verifying...'; btn.disabled = true; }

  // A read-only check: it asks the script who it is and never writes a row.
  // "Test connection" is the button that sends a (labelled) test row.
  try {
    const res = await fetch(sheetsUrl);
    if (res.ok) {
      const data = await res.json().catch(() => null);
      if (data && typeof data.service === 'string' && data.service.indexOf('lyrical-sheets-webhook') === 0) {
        showToast(`✓ Connection verified: ${data.sheetName || 'Active'}`);
        addSheetsLog('System', 'Verify', 'Handshake successful', 'ok');

        // Version Check
        const deployedVer = data.scriptVersion || 'unknown';
        const warningEl = $('sheets-version-warning');
        const versionEl = $('sheets-deployed-version');
        if (warningEl) {
          if (deployedVer !== EXPECTED_SCRIPT_VERSION) {
            if (versionEl) versionEl.textContent = deployedVer;
            warningEl.style.display = 'block';
          } else {
            warningEl.style.display = 'none';
          }
        }
      } else {
        showToast('⚠ That link answered, but not as your sheet script. Check you copied the web app link.', 'warn', 7000);
        addSheetsLog('System', 'Verify', 'Link answered, but not as the sheet script', 'err');
      }
    } else {
      showToast('⚠ Your sheet script didn\'t answer. Use "Test connection" to try sending a row.', 'warn', 7000);
      addSheetsLog('System', 'Verify', `No answer (status ${res.status})`, 'err');
    }
  } catch (e) {
    showToast('⚠ Couldn\'t reach your sheet script. Use "Test connection" to try sending a row.', 'warn', 7000);
    addSheetsLog('System', 'Verify', 'Network check failed', 'err');
  }

  setTimeout(() => { if (btn) { btn.textContent = '↗ Verify URL'; btn.disabled = false; } }, 1000);
}

export {
  lastFullSyncText,
  pruneScope,
  queueSheetsRename,
  renderLastFullSync,
  scheduleMoneyOutSheetSync,
  scheduleMoneyOutSheetSyncAll,
  syncMoneyOutRows,
  backfillAndResync,
  backfillSheetsIds,
  copyGasCode,
  emailArtistForPayment,
  fetchSheetsCapabilities,
  loadGasCode,
  notifyPublisherSubmission,
  orderRowPayload,
  pushAllToSheets,
  renderSheetsLog,
  turnSheetsLogPage,
  sendTestNotification,
  testSheets,
  updateBulkProgress,
  verifyUrl,
};
