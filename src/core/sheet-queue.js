// The one way a row reaches the publisher's Google Sheet: the list of rows waiting on this device, sending them one at a
// time, trying again after a failure, and the log of what happened to each. A change to a book hands its row to
// syncToSheets and carries on; being offline only means the row waits. The Sheet page (features/sheets-bridge.js) draws
// the log and the "Sync all data" bar, and is asked through `screens` because this file draws nothing itself.
import { BOOKS, activeBook } from './store.js';
import { sheetsUrl } from './sheet-address.js';
import { isTestBookId } from './test-books.js';
import { screens } from './screens.js';
import { sheetLogLabel, sheetLogSummary, sortSheetPayloads } from '../lib/sheet-sync.js';
import { readStoredList } from '../lib/stored-list.js';
import { hasBackend, isCloudRoute, queueSheetsOutbox } from '../lib/cloud-api.js';
import { isTestBook } from '../lib/test-book.js';
import { showToast } from '../lib/toast.js';

const SHEETS_QUEUE_KEY = 'lm-sheets-write-queue-v2';
const SHEETS_LOG_KEY = 'lm-sheets-log-v2';
// About four minutes of trying per row with the 60s backoff cap. Six tries ran
// out in ~37 seconds, so Wi-Fi without real internet at a market dropped rows.
const MAX_SHEETS_RETRIES = 10;
const RETRY_BASE_MS = 1200;
// A write that never answers used to park the queue forever: `fetch` has no
// default timeout, so one hung Apps Script call left `_sheetsWriting` true and
// every later row queued silently behind it. Nothing may take longer than this.
const SHEETS_WRITE_TIMEOUT_MS = 45000;
const SHEETS_BATCH_TIMEOUT_MS = 120000;
// A tidy-up of rows the app no longer has is only worked out from fresh records.
const PRUNE_MAX_AGE_MS = 15 * 60 * 1000;
// Read at module load: a truncated or corrupt saved value used to throw here,
// and the whole app failed to start.
export let _sheetsQueue = (() => readStoredList(SHEETS_QUEUE_KEY))();
let _sheetsWriting = false;
export let sheetsLog = (() => readStoredList(SHEETS_LOG_KEY))();

// Both of these are called from inside the delivery loop, including from its
// error path. A QuotaExceededError thrown here used to escape `_processQueue`
// before it could release its lock, which stopped Sheets syncing altogether
// until the tab was reloaded. Losing the on-disk copy of the queue is bad;
// losing the ability to deliver anything at all is worse.
let _sheetsQuotaWarned = false;
function mergeForeignSheetsQueue() {
  const stored = readStoredList(SHEETS_QUEUE_KEY);
  if (!stored.length) return;
  const knownIds = new Set(_sheetsQueue.map(x => x?.id || x?.sheetsId).filter(Boolean));
  for (const item of stored) {
    const key = item?.id || item?.sheetsId;
    if (key && !knownIds.has(key)) {
      _sheetsQueue.push(item);
      knownIds.add(key);
    }
  }
}
export function persistSheetsQueue() {
  try {
    localStorage.setItem(SHEETS_QUEUE_KEY, JSON.stringify(_sheetsQueue));
    _sheetsQuotaWarned = false;
  } catch (e) {
    console.warn('Could not persist the Sheets queue', e);
    if (!_sheetsQuotaWarned && typeof showToast === 'function') {
      _sheetsQuotaWarned = true;
      showToast('⚠ Browser storage is full — keep this tab open until Google Sheets finishes syncing', 'warn', 7000);
    }
  }
}
export function persistSheetsLog() {
  try {
    localStorage.setItem(SHEETS_LOG_KEY, JSON.stringify(sheetsLog));
  } catch (e) {
    // Trim the log and try once more — it is the expendable half of the pair.
    try {
      sheetsLog = sheetsLog.slice(0, 40);
      localStorage.setItem(SHEETS_LOG_KEY, JSON.stringify(sheetsLog));
    } catch (_) { /* give up on persisting history, keep delivering rows */ }
  }
}
export function makeEventId() { return `evt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`; }

export function retryDelayMs(attempt) { return Math.min(60000, RETRY_BASE_MS * Math.pow(2, Math.max(0, attempt - 1))); }

// One POST with a hard deadline. `fetch` waits forever by default, and a
// forever-pending write is what stops the whole queue: the delivery loop cannot
// move to the next row until this settles.
async function fetchSheetsWithTimeout(url, payload, mode, timeoutMs) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetch(url, {
      method: 'POST',
      mode,
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: payload,
      ...(controller ? { signal: controller.signal } : {})
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Deliver one payload to a Google Sheet.
 *
 * `opts.simulate` decides whether this goes to the mock spreadsheet, and the
 * caller must decide it. It used to be inferred from whichever book happened
 * to be open (`isTestBookId(activeBook)`), which meant opening the Test Profile
 * while real rows were still waiting sent those real rows into the simulator —
 * where the queue treated the mock's `{ ok: true }` as a successful write and
 * dropped them. Real sales were being silently swallowed and reported as
 * "Written". A queued row now carries its own destination.
 */
export async function postToSheets(body, urlOverride, opts = {}) {
  const simulate = Object.prototype.hasOwnProperty.call(opts, 'simulate')
    ? !!opts.simulate
    : isTestBookId(activeBook);
  if (simulate) {
    return (await import('../features/sheets-simulator.js')).simulatePostToSheets(body);
  }
  const url = urlOverride || sheetsUrl;
  if (!url) throw new Error('No Google Sheet connected');
  const payload = JSON.stringify(body);
  const timeoutMs = opts.timeoutMs || SHEETS_WRITE_TIMEOUT_MS;

  let res;
  try {
    res = await fetchSheetsWithTimeout(url, payload, 'cors', timeoutMs);
  } catch (e) {
    // An abort is a real failure, not a CORS problem: retrying the same slow
    // request opaquely would only hang again, and the caller's retry/backoff is
    // the right place to deal with it.
    if (e && e.name === 'AbortError') {
      throw new Error(`Sheet did not respond within ${Math.round(timeoutMs / 1000)}s`);
    }
    // Nothing came back at all — a blocked request, a dropped connection, a
    // browser that refuses the cross-origin read. Only here is the opaque
    // no-cors path worth trying, and even then the result is 'unknown': sent,
    // but impossible to confirm.
    await fetchSheetsWithTimeout(url, payload, 'no-cors', timeoutMs);
    return 'unknown';
  }

  // A response came back, so we know what happened to this write. Whatever it
  // says is the truth about it, and it must never be re-sent blindly.
  //
  // This used to sit inside the try above, so a *successfully read* rejection —
  // `{ error: 'ReferenceError: ss is not defined' }`, which is what the backend
  // returned for every single row — threw, landed in the no-cors fallback, was
  // POSTed a second time, and came back as 'unknown'. The one thing the sheet
  // had actually told us, the reason it refused the row, was thrown away and
  // replaced with a shrug. Errors are surfaced now.
  if (!res.ok) throw new Error(`Sheet rejected the write (HTTP ${res.status})`);
  const data = await res.json().catch(() => null);
  if (data && data.error) throw new Error(data.error);
  if (data && data.ok) return data;
  return { ok: true };
}

// Re-arm the loop for whatever is still at the head of the queue, honouring
// that row's own backoff. Called from a `finally`, so a delivery that throws in
// an unexpected place still leaves the queue draining.
let _sheetsQueueTimer = null;
function _scheduleQueueDrain() {
  const next = _sheetsQueue[0];
  if (!next) return;
  if (_sheetsQueueTimer) clearTimeout(_sheetsQueueTimer);
  const wait = Math.max(250, (next.nextTryAt || 0) - Date.now());
  _sheetsQueueTimer = setTimeout(() => { _sheetsQueueTimer = null; _processQueue(); }, wait);
}

export async function _processQueue() {
  if (_sheetsWriting || !_sheetsQueue.length || !navigator.onLine) return;

  const item = _sheetsQueue[0];
  // A row remembers the sheet it was destined for at the moment it was queued.
  // Rows left over from an older build carry no address; they fall back to the
  // real sheet rather than to whatever `sheetsUrl` currently points at, which
  // is the simulator whenever the Test Profile is open.
  const destination = item.url || realSheetsUrl();
  if (!item.simulated && !destination) return;

  // A row still inside its backoff window waits. Delivery used to start
  // immediately whenever anything new was enqueued, so a failing endpoint was
  // hammered at the rate the publisher typed rather than the rate it asked for.
  if (item.nextTryAt && item.nextTryAt > Date.now()) { _scheduleQueueDrain(); return; }

  _sheetsWriting = true;
  try {
    let body = item.payload;
    if (item.payload && item.payload.action === 'prune') {
      // Worked out now, not when "Sync all data" was pressed: anything recorded
      // since then — here or on another device — is in the list it keeps.
      const scope = Date.now() - (item.queuedAt || 0) <= PRUNE_MAX_AGE_MS
        ? screens.pruneScope(item.payload.bookIds || [])
        : null;
      if (!scope || !scope.books.length) {
        addSheetsLog(item.book, item.type, item.summary + (scope
          ? ' · nothing to check'
          : ' · skipped, it waited too long to send — tap Sync all data again'), scope ? 'ok' : 'err');
        _sheetsQueue.shift();
        persistSheetsQueue();
        return;
      }
      body = { action: 'prune', books: scope.books, keepIds: scope.keepIds };
    }
    let resp;
    try {
      resp = await postToSheets({
        version: 2,
        eventId: item.id,
        action: body && body.action,
        sentAt: new Date().toISOString(),
        // More rows are waiting right behind this one: the sheet skips
        // rebuilding its totals tabs, and the last write of the run does it
        // once (v57; older scripts ignore it and refresh every time).
        ...(moreWritesBehind(item) ? { deferSummary: true } : {}),
        payload: body
      }, destination, {
        simulate: !!item.simulated,
        timeoutMs: item.count > 1 ? SHEETS_BATCH_TIMEOUT_MS : SHEETS_WRITE_TIMEOUT_MS
      });
    } catch (e) {
      _recordSheetsFailure(item, e);
      return;
    }

    const replaced = resp && typeof resp.replaced === 'number' ? resp.replaced : 0;
    const removed = resp && typeof resp.removed === 'number' ? resp.removed : 0;
    const count = item.count || 1;
    let suffix = '';
    if (item.payload && item.payload.action === 'prune') {
      suffix = removed ? ` · removed ${removed}` : ' · nothing to remove';
    } else if (item.payload && (item.payload.action === 'delete' || item.payload.action === 'void')) {
      suffix = removed ? ` · removed ${removed}` : ' · row not found';
    } else if (replaced > 0) {
      suffix = ` · replaced ${replaced}`;
    }
    // The no-cors fallback returns an opaque response: the POST left the
    // browser, but nothing came back to say the sheet accepted it. Dropping the
    // row here on that basis is how a write that never landed came to be
    // reported as delivered. Retrying is safe — the backend replaces a row by
    // its stable id, so a duplicate send cannot produce a duplicate row — so an
    // unconfirmable write is a failure to retry, not a success to forget.
    if (resp === 'unknown') {
      _recordSheetsFailure(item, new Error('could not confirm the sheet received this row'));
      return;
    }
    addSheetsLog(item.book, item.type, item.summary + suffix, 'ok');
    _sheetsQueue.shift();
    persistSheetsQueue();
    // Only rows "Sync all data" queued move its progress bar; a sale recorded
    // meanwhile used to count too, so the bar could finish before the sync.
    if (item.bulk) screens.updateBulkProgress?.(count);
  } finally {
    // Always, on every path. Leaving this set is what silently stopped Sheets
    // syncing for the rest of the session.
    _sheetsWriting = false;
    _scheduleQueueDrain();
  }
}

// True when the next queued write goes to the same sheet and is ready to send
// now, so it will refresh the sheet's totals itself. A tidy-up request only
// refreshes when it removes something, so it never stands in for this one.
function moreWritesBehind(item) {
  const next = _sheetsQueue[1];
  if (!next || next.simulated || item.simulated) return false;
  if ((next.url || '') !== (item.url || '')) return false;
  if (next.payload && next.payload.action === 'prune') return false;
  return !next.nextTryAt || next.nextTryAt <= Date.now();
}

// Book one failed attempt against the head item, retiring it once it has had
// its full allowance so a single poison row cannot block the queue forever.
function _recordSheetsFailure(item, e) {
  item.attempts = (item.attempts || 0) + 1;
  item.lastError = (e && e.message) || 'network error';
  item.nextTryAt = Date.now() + retryDelayMs(item.attempts);
  if (item.attempts >= MAX_SHEETS_RETRIES) {
    // Say what went wrong, in the log, once. A row that silently disappears is
    // the failure mode this whole engine exists to prevent.
    addSheetsLog(item.book, item.type, `${item.summary} [gave up after ${MAX_SHEETS_RETRIES} tries · ${item.lastError}]`, 'err');
    _sheetsQueue.shift();
    persistSheetsQueue();
    if (item.bulk) screens.updateBulkProgress?.(item.count || 1, item.count || 1);
    _announceSheetsGiveUp();
    return;
  }
  persistSheetsQueue();
  addSheetsLog(item.book, item.type, item.summary + ` [retry ${item.attempts}/${MAX_SHEETS_RETRIES}]`, 'retry');
}

// A row the sheet never got is invisible unless someone opens the log, so say
// so on screen, once per burst of give-ups rather than once per row.
let _sheetsGiveUpTimer = null;
function _announceSheetsGiveUp() {
  if (_sheetsGiveUpTimer) return;
  _sheetsGiveUpTimer = setTimeout(() => {
    _sheetsGiveUpTimer = null;
    showToast('⚠ Some changes didn\'t reach your Google Sheet. Open Google Sheet and tap Sync all data to fill them in.', 'err', 8000);
  }, 1500);
}

export function sheetPayloadWithBookAccent(payload) {
  if (!payload || payload.bookColor || !payload.book) return payload;
  const book = Object.values(BOOKS || {}).find(b => b && b.title === payload.book);
  return book && book.accent ? { ...payload, bookColor: book.accent } : payload;
}

// The publisher's actual Google Sheet, whichever book is open.
//
// Opening the Test Profile swaps `sheetsUrl` for a mock endpoint and parks the
// real one on `window._realSheetsUrl` (see switchBook). Anything that reads the
// bare global while that profile is open is reading the simulator's address.
export function realSheetsUrl() {
  return window._realSheetsUrlSaved ? (window._realSheetsUrl || '') : sheetsUrl;
}

// Where a row queued right now should be delivered, decided once, at enqueue
// time rather than whenever the queue happens to reach it.
//
// Only real records ever get this far — syncToSheets drops test-book rows, and
// nothing seeds the mock spreadsheet through the queue — so a queued row always
// belongs to the real sheet. Resolving the address at delivery time is what let
// a visit to the Test Profile divert real sales into the simulator, where they
// were counted as written and dropped.
export function sheetsDestination() {
  return { url: realSheetsUrl(), simulated: false };
}

/** Put one or more things to send at the end of the list, and start sending. */
export function enqueueSheetWrite(item) {
  _sheetsQueue.push(item);
  mergeForeignSheetsQueue();
  persistSheetsQueue();
  addSheetsLog(item.book, item.type, item.summary, 'queued');
  _processQueue();
}

/** @param {any} payload @param {{ bulk?: boolean }} [opts] */
export function syncToSheets(payload, opts = {}) {
  if (!payload) return;
  const bookIdent = payload.book || payload.bookId || payload.id;
  if ((bookIdent && isTestBookId(bookIdent)) || (payload.bookObj && isTestBook(payload.bookObj))) {
    return;
  }
  if (isCloudRoute('sheets')) {
    payload = sheetPayloadWithBookAccent(payload);
    const outboxId = payload.sheetsId || makeEventId();
    const typeLabel = sheetLogLabel(payload);
    const summary = sheetLogSummary(payload);
    addSheetsLog(payload.book, typeLabel, summary, 'queued');
    void queueSheetsOutbox(outboxId, { ...payload, sheetsId: outboxId })
      .then(() => addSheetsLog(payload.book, typeLabel, summary, 'ok'))
      .catch((err) => addSheetsLog(payload.book, typeLabel, `${summary} [${err.message}]`, 'err'));
    return;
  }
  if (!realSheetsUrl()) return;
  payload = sheetPayloadWithBookAccent(payload);
  // Use the record's own sheetsId as the queue id so the backend can match
  // and replace the row; fall back to a fresh id for first-time writes.
  enqueueSheetWrite({
    id: payload.sheetsId || makeEventId(),
    payload,
    // A postage row is not a consignment and a consignment is not a sale. The
    // single order/else ternary this replaced filed every non-order write under a
    // store partner, and summarised postage as "undefined · undefined · ×".
    summary: sheetLogSummary(payload),
    book: payload.book,
    type: sheetLogLabel(payload),
    attempts: 0,
    nextTryAt: Date.now(),
    ...(opts.bulk ? { bulk: true } : {}),
    ...sheetsDestination()
  });
}

/** @param {any[]} rows @param {string} [label] @param {{ bulk?: boolean }} [opts] */
export function syncBatchToSheets(rows, label = 'Bulk sync', opts = {}) {
  if (!hasBackend('sheets', realSheetsUrl()) || !Array.isArray(rows) || !rows.length) return;
  const filteredRows = rows.filter(row => {
    if (!row) return false;
    const bId = row.book || row.bookId || row.id;
    if (bId && isTestBookId(bId)) return false;
    if (row.bookObj && isTestBook(row.bookObj)) return false;
    return true;
  });
  if (!filteredRows.length) return;
  // Deliver each batch oldest-first so the sheet reads chronologically even
  // before the backend's own sort runs.
  const rowsWithAccents = sortSheetPayloads(filteredRows.map(row => sheetPayloadWithBookAccent(row)));
  const summary = `${label} · ${rows.length} record${rows.length === 1 ? '' : 's'}`;
  if (isCloudRoute('sheets')) {
    const outboxId = 'batch-' + makeEventId();
    addSheetsLog('All books', 'Batch', summary, 'queued');
    void queueSheetsOutbox(outboxId, { action: 'batch', rows: rowsWithAccents, sheetsId: outboxId })
      .then(() => addSheetsLog('All books', 'Batch', summary, 'ok'))
      .catch((err) => addSheetsLog('All books', 'Batch', `${summary} [${err.message}]`, 'err'));
    return;
  }
  enqueueSheetWrite({
    id: 'batch-' + makeEventId(),
    payload: { action: 'batch', rows: rowsWithAccents },
    summary,
    book: 'All books',
    type: 'Batch',
    count: rows.length,
    attempts: 0,
    nextTryAt: Date.now(),
    ...(opts.bulk ? { bulk: true } : {}),
    ...sheetsDestination()
  });
}

export function addSheetsLog(book, type, summary, status) {
  sheetsLog.unshift({ time: new Date().toLocaleTimeString(), book, type, summary, status });
  if (sheetsLog.length > 120) sheetsLog.pop();
  persistSheetsLog();
  screens.renderSheetsLog?.();
}
