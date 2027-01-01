// The steps with copies and this device (app.js), through the same functions as the buttons on their own pages. Whatever
// replaces records makes a fresh copy first, and stops when that copy could not be saved.
import { keepSyncConflict, openSyncClashes, restoreSyncConflict } from '../../features/sync-review.js';
import { _ccFetchRates, restateBook } from '../../features/book-currency.js';
import {
  _restoreBookStats, onlineCopies, openOnlineCopy, putBackEverything, putBackOneBook, readOnlineCopies,
} from '../../features/backups.js';
import { BOOKS, states } from '../../core/store.js';
import { loadReceiptFolderHandle, reclaimCloudReceipts } from '../../features/receipts.js';
import { hasBackend } from '../../lib/cloud-api.js';
import { deviceNotifyActive, toggleDeviceNotify } from '../../lib/device-notify.js';
import { currencyPlan } from './app.js';
import { keyOf, plural } from './frame.js';
import { sheetsUrl } from '../../core/sheet-address.js';
import { showToast } from '../../lib/toast.js';
import { emptyBookRecords, rebuildBookFromSheet, saveSafetyCopy, sheetRowsOf } from '../../features/sheet-restore.js';

/** Rows that make a record; postage rows are folded into their order. */
const records = (rows) => rows.filter((r) => String(r.Type || '').trim().toLowerCase() !== 'shipping').length;
const facts = () => ({
  get copies() { return onlineCopies().filter((b) => b?.id).map((rec) => ({ id: `backup::${rec.id}`, bookId: '', rec })); },
  get clashes() { return openSyncClashes().map((rec) => ({ id: `clash::${rec.id}`, bookId: '', rec })); },
  openCopy: (id) => openOnlineCopy(keyOf(id)), stats: _restoreBookStats, sheet: hasBackend('sheets', sheetsUrl), sheetCount: async (bookId) => records(await sheetRowsOf(bookId)),
  ratesFor: _ccFetchRates, newsOn: deviceNotifyActive, folder: loadReceiptFolderHandle,
});

const done = (said = '') => ({ ok: true, said });
const NO = (problem = 'It could not be saved. Nothing was changed.') => ({ ok: false, unsure: false, problem });
const NO_COPY = NO('A copy of everything could not be saved first, so nothing was changed. Check your connection and try again.');
const GONE = NO('That copy could not be opened. Nothing was changed.');
const safe = () => saveSafetyCopy().catch((e) => { console.error('Assistant: no safety copy', e); return false; });
const settled = (id) => !openSyncClashes().some((e) => e.id === id);

const does = {
  async save_copy() { return (await safe()) ? done() : NO('The copy could not be saved. Check your connection and try again.'); },
  async restore_everything(p) {
    const copy = await openOnlineCopy(keyOf(p.id));
    if (!copy?.BOOKS || !copy.states) return GONE;
    if (!(await safe())) return NO_COPY;
    await putBackEverything(copy);
    return done('The app opens again in a moment.');
  },
  async restore_book(p) {
    const copy = await openOnlineCopy(keyOf(p.id));
    if (!copy?.BOOKS?.[p.book]) return GONE;
    if (!(await safe())) return NO_COPY;
    await putBackOneBook(copy, p.book);
    return done('The app opens again in a moment.');
  },
  async empty_book(p) { return (await safe()) ? ((await emptyBookRecords(p.bookId)) ? done() : NO('It could not be saved online yet. Look at the book before you go on.')) : NO_COPY; },
  async book_from_sheet(p) {
    const rows = await sheetRowsOf(p.bookId);
    if (records(rows) !== p.rows) return NO('The Google Sheet has changed since. Ask me again.');
    if (!(await safe())) return NO_COPY;
    const out = await rebuildBookFromSheet(BOOKS[p.bookId], p.bookId, rows);
    return done(`${plural(out.sales, 'sale')} and ${plural(out.moves, 'shop record')} brought back.`);
  },
  async keep_my_version(p) { keepSyncConflict(keyOf(p.id)); return settled(keyOf(p.id)) ? done() : NO(); },
  async use_other_version(p) { await restoreSyncConflict(keyOf(p.id), { asked: true }); return settled(keyOf(p.id)) ? done() : NO(); },
  async restate_currency(p) {
    if (!(await safe())) return NO_COPY;
    await restateBook(p.bookId, { mode: p.how, from: p.from, to: p.to, plan: p.how === 'convert' ? currencyPlan(p, { states, books: BOOKS }) : null });
    return done(p.how === 'convert' ? 'Send everything to the Google Sheet again so it agrees.' : '');
  },
  async device_news(p) {
    const now = await toggleDeviceNotify(p.about, p.on, showToast);
    return now === (p.on ? 'on' : 'off') ? done() : NO(now === 'blocked' ? 'Your browser blocks notifications from this site. Allow them in its settings, then try again.' : 'This browser can not show notifications.');
  },
  async receipts_to_folder() {
    const { moved = 0, failed = 0 } = (await reclaimCloudReceipts({ interactive: true })) || {};
    if (failed) return moved ? done(`${plural(moved, 'receipt')} moved. ${failed} could not be, and stay online.`) : NO('None could be moved. They are still safe online.');
    return done(moved ? `${plural(moved, 'receipt')} moved.` : 'Nothing was moved. Either none was waiting, or the folder could not be used.');
  },
};

export const appSaves = { ready: readOnlineCopies, facts, does };
