// Website orders: the Storage check: what the old database still holds, and copying it over.
import { changeBook } from '../actions/change-book.js';
import { scheduleRender } from '../core/navigation.js';
import { screens } from '../core/screens.js';
import { BOOKS, states } from '../core/store.js';
import { cloud } from '../data/cloud.js';
import { settingLabel } from '../lib/book-size.js';
import { escapeHtml } from '../lib/html.js';
import { deriveOnHand } from '../lib/inventory.js';
import { confirmDialog } from '../lib/modal.js';
import { fmtD } from '../lib/money.js';
import { missingFromNew, restoreRecords } from '../lib/storage-mode.js';
import { showToast } from '../lib/toast.js';
import { chip } from './website-link-cards.js';
import { ago, bookLoaded, bookTitle, copies, online, site } from './website-link-state.js';

// ── Storage check ──────────────────────────────────────────────────────────
// Proof, book by book, that what the app uses now (the new storage) holds every
// record the old storage had. Read-only: it never changes either copy. A book
// with records only in the old copy is listed with them, and the owner decides:
// copy them over, or leave them out. Leaving them out remembers when the old
// copy was last written (OLD_COPY_REVIEWED, kept with the book so every device
// knows): the old storage stopped changing when the book moved, so until
// something new is written there, there is nothing new to show.

const OLD_COPY_REVIEWED = 'oldCopyReviewedTs';

function sold(state) {
  return ((state && state.hist) || []).filter(h => h && !h.voided).length;
}

export async function runStorageCheck() {
  if (site.storageRunning || !online() || typeof cloud.readOldBookCopy !== 'function' || typeof cloud.readNewBookCopy !== 'function') return;
  if (!Object.keys(BOOKS).every(id => states[id])) return;
  site.storageRunning = true;
  screens.renderWebsiteLinkCard();
  const books = [];
  try {
    for (const id of Object.keys(BOOKS)) {
      const entry = { id, title: bookTitle(id), sales: sold(states[id]), onHand: deriveOnHand(states[id], BOOKS[id]) };
      if (!bookLoaded(id)) { books.push({ ...entry, status: 'not-loaded' }); continue; }
      if (!(typeof cloud.bookIsMoved !== 'function' || cloud.bookIsMoved(id))) {
        books.push({ ...entry, status: 'old-storage' });
        continue;
      }
      let old = null;
      let oldTs = null;
      let saved = null;
      try {
        ({ state: old, ts: oldTs } = await cloud.readOldBookCopy(id, { withStamp: true }));
        // Compare with what the server holds, not this device's copy: a save
        // still waiting to upload isn't in the new storage yet.
        if (old) saved = await cloud.readNewBookCopy(id);
      } catch (e) { books.push({ ...entry, status: 'unreadable' }); continue; }
      if (!old) { books.push({ ...entry, status: 'ok' }); continue; }
      if (oldTs != null && states[id][OLD_COPY_REVIEWED] === oldTs) { books.push({ ...entry, status: 'ok', reviewed: true }); continue; }
      const missing = missingFromNew(old, saved);
      books.push({ ...entry, status: missing.length ? 'missing' : 'ok', missing, oldTs });
    }
    site.storage = { at: new Date().toISOString(), books, extras: await readOldExtras() };
  } finally {
    site.storageRunning = false;
    screens.noteWebsiteTodo();
    screens.renderWebsiteLinkCard();
  }
}

// Settings, backups and authors' entries only the old storage has. 'unreadable'
// when it couldn't look, null when there is nothing to compare.
async function readOldExtras() {
  if (typeof cloud.readOldExtras !== 'function') return null;
  try { return await cloud.readOldExtras(Object.keys(BOOKS)); } catch (e) {
    console.warn('[storage check] could not compare settings and backups', e);
    return 'unreadable';
  }
}

export async function copyOldExtras(button) {
  const extras = site.storage && site.storage.extras;
  if (!extras || typeof extras !== 'object') return;
  if (button) button.disabled = true;
  try {
    const n = await cloud.copyOldExtras({ settings: extras.settings, backups: extras.backups });
    showToast(n ? `✓ ${n} item${n === 1 ? '' : 's'} copied to the new storage` : 'The new storage already has them all', 'ok', 5000);
  } catch (e) {
    console.error('[storage check] settings and backups copy failed', e);
    showToast('Couldn’t copy them just now. Once you’re online, press it again.', 'err', 5000);
  }
  await runStorageCheck();
}

export async function copyOldRecords(bookId, button) {
  const entry = site.storage && site.storage.books.find(b => b.id === bookId);
  if (!entry || !entry.missing || !entry.missing.length) return;
  const n = entry.missing.length;
  const ok = await confirmDialog(
    `Add ${n} record${n === 1 ? '' : 's'} from the old storage to ${entry.title}?\n\nOnly do this if ${n === 1 ? 'it belongs' : 'they belong'} in the book: a record you deleted after the move would come back.`,
    { title: 'Copy records over', okLabel: 'Copy them over' },
  );
  if (!ok) return;
  if (button) button.disabled = true;
  try {
    // Compare again right now, so only what is still missing is added.
    const old = await cloud.readOldBookCopy(bookId);
    const s = states[bookId];
    const copy = old && s && changeBook(bookId, 'Records copied from the old storage', () => restoreRecords(s, missingFromNew(old, s)));
    const added = copy ? copy.result : 0;
    if (added) {
      scheduleRender();
      await copy.saved;
    }
    showToast(added ? `✓ ${added} record${added === 1 ? '' : 's'} copied into ${entry.title}` : `${entry.title} already has them all`, 'ok', 5000);
  } catch (e) {
    console.error('[storage check] copy failed', e);
    showToast('Couldn’t copy them just now. Once you’re online, press it again.', 'err', 5000);
  }
  await runStorageCheck();
}

/** Keep the book as it is: stop showing these records until the old copy changes again. */
export async function leaveOldRecords(bookId, button) {
  const entry = site.storage && site.storage.books.find(b => b.id === bookId);
  const s = states[bookId];
  if (!entry || !entry.missing || !entry.missing.length || typeof entry.oldTs !== 'number' || !s) return;
  const n = entry.missing.length;
  const ok = await confirmDialog(
    `Keep ${entry.title} as it is now, without ${n === 1 ? 'this record' : `these ${n} records`} from the old storage?\n\nNothing is deleted: the old copy stays where it is. The warning comes back by itself if anything new is ever saved to the old storage for this book.`,
    { title: 'Leave them out', okLabel: 'Leave them out' },
  );
  if (!ok) return;
  if (button) button.disabled = true;
  try {
    await changeBook(bookId, 'Old storage looked at', () => { s[OLD_COPY_REVIEWED] = entry.oldTs; }).saved;
    showToast(`✓ ${entry.title} kept as it is`, 'ok', 4000);
  } catch (e) {
    console.error('[storage check] could not save the choice', e);
    showToast('Saved on this device; it reaches your other devices once you’re online.', 'warn', 5000);
  }
  await runStorageCheck();
}

function oldRecordLine({ part, row }) {
  const r = row || {};
  if (part === 'hist') {
    return [fmtD(r.date) || r.date, r.chan, r.num, r.qty != null ? `${Math.abs(Number(r.qty) || 0)} cop${Math.abs(Number(r.qty) || 0) === 1 ? 'y' : 'ies'}` : ''].filter(Boolean).join(' · ');
  }
  const label = { ledger: 'Stock record', expenses: 'Expense', stores: 'Store', artistTransfers: 'Artist transfer', artistPayouts: 'Artist payout', artistReceivables: 'Artist receivable' }[part] || part;
  return [label, fmtD(r.date) || r.date, r.type, r.qty != null ? String(r.qty) : '', r.note || r.desc || ''].filter(Boolean).join(' · ');
}

/** An author's entry from the old storage, in one line. */
function oldEntryLine({ bookId, type, data }) {
  let r = {};
  try { r = JSON.parse(data) || {}; } catch (_) { /* unreadable: name the book only */ }
  return [bookTitle(bookId), type === 'sales' ? 'Sale' : 'Expense', fmtD(r.date) || r.date, r.chan, r.qty != null ? copies(r.qty) : '', r.desc || r.note || ''].filter(Boolean).join(' · ');
}

/** The Storage check's second half: settings, backups and authors' entries. */
function extrasHtml(extras) {
  if (!extras) return '';
  if (extras === 'unreadable') return `<p class="wl-note">Settings and backups couldn’t be compared just now. Check again once you’re online.</p>`;
  const names = [...new Set(extras.settings.map(settingLabel))];
  const n = extras.backups.length;
  if (n) names.push(`${n} older backup${n === 1 ? '' : 's'}`);
  const left = names.length
    ? `<ul class="wl-list"><li class="wl-item"><strong>Settings and backups</strong><span>Some are only in the old storage</span>
        <ul class="wl-points">${names.map(t => `<li>${escapeHtml(t[0].toUpperCase() + t.slice(1))}</li>`).join('')}</ul>
        <p class="wl-note">They work as normal today. Copying puts them in the new storage too, and never replaces anything there.</p>
        <div class="wl-actions"><button class="btn gold sm" type="button" data-wl-action="copy-old-extras">Copy these over</button></div></li></ul>`
    : `<p class="wl-note">✓ Settings and backups are all in the new storage.</p>`;
  const entries = extras.entries;
  const sent = entries.length
    ? `<details class="wl-details"><summary>${escapeHtml(`Entries authors sent before the move (${entries.length})`)}</summary>
        <p class="wl-note">Only the old storage has these. Usually you approved or declined them long ago.</p>
        <ul class="wl-points">${entries.slice(0, 50).map(e => `<li>${escapeHtml(oldEntryLine(e))}</li>`).join('')}${entries.length > 50 ? `<li>${escapeHtml(`…and ${entries.length - 50} more`)}</li>` : ''}</ul></details>`
    : '';
  return left + sent;
}

export function storageHtml() {
  const head = `<h4 class="wl-subhead">Storage check</h4>`;
  const again = `<button class="btn sm" type="button" data-wl-action="storage-check"${site.storageRunning ? ' disabled' : ''}>${site.storageRunning ? 'Checking…' : 'Check again'}</button>`;
  if (!site.storage) {
    return `<div class="wl-section">${head}<p class="wl-note">${site.storageRunning ? 'Checking every book’s records against the old storage…' : 'Not checked yet on this device.'}</p><div class="wl-actions">${again}</div></div>`;
  }
  const books = site.storage.books;
  const good = books.filter(b => b.status === 'ok');
  const problems = books.filter(b => b.status !== 'ok');
  const line = b => `${b.title} — ${b.sales} sale${b.sales === 1 ? '' : 's'}, ${b.onHand} on hand`;
  const summary = problems.length
    ? `<p class="wl-note">${chip('active', '!', 'Needs a look')} ${escapeHtml(`${good.length} of ${books.length} books are in the new storage with every record.`)}</p>`
    : `<p class="wl-note">${chip('positive', '✓', 'All good')} ${escapeHtml(`All ${books.length} books are in the new storage, with every record from the old one. Checked ${ago(site.storage.at)}.`)}</p>`;
  // Books held back for the same reason share one row, so the reason is said once.
  const missing = problems.filter(b => b.status === 'missing');
  const held = [...new Set(problems.filter(b => b.status !== 'missing').map(b => b.status))]
    .map(status => ({ status, title: problems.filter(b => b.status === status).map(b => b.title).join(', ') }));
  const problemList = [...missing, ...held].map(b => {
    if (b.status === 'missing') {
      const shown = b.missing.slice(0, 10).map(m => `<li>${escapeHtml(oldRecordLine(m))}</li>`).join('');
      const more = b.missing.length > 10 ? `<li>${escapeHtml(`…and ${b.missing.length - 10} more`)}</li>` : '';
      return `<li class="wl-item"><strong>${escapeHtml(b.title)}</strong><span>${escapeHtml(`${b.missing.length} record${b.missing.length === 1 ? ' is' : 's are'} only in the old storage`)}</span>
          <ul class="wl-points">${shown}${more}</ul>
          <p class="wl-note">Usually these are records you deleted or changed after the book moved: the old storage still has them as they were then. If the book looks right to you, leave them out. Copy them only if they belong in the book.</p>
          <div class="wl-actions">${typeof b.oldTs === 'number' ? `<button class="btn sm" type="button" data-wl-action="leave-old" data-book="${escapeHtml(b.id)}">The book is right — leave them out</button>` : ''}<button class="btn gold sm" type="button" data-wl-action="copy-old" data-book="${escapeHtml(b.id)}">Copy these over</button></div></li>`;
    }
    // The row lays out as a column, so the reason reads as its own line under
    // the title and starts with a capital, not as ": its old copy…".
    const why = { 'old-storage': 'Still in the old storage. This moves by itself the next time the app opens online', unreadable: 'The old copy couldn’t be read just now. Check again once you’re online', 'not-loaded': 'Didn’t load — reload the app' }[b.status] || b.status;
    return `<li class="wl-item"><strong>${escapeHtml(b.title)}</strong><span>${escapeHtml(why)}</span></li>`;
  }).join('');
  const goodList = good.length ? `<details class="wl-details"><summary>${escapeHtml(`Books checked (${good.length})`)}</summary><ul class="wl-points">${good.map(b => `<li>✓ ${escapeHtml(line(b))}</li>`).join('')}</ul></details>` : '';
  return `<div class="wl-section">${head}${summary}${problemList ? `<ul class="wl-list">${problemList}</ul>` : ''}${goodList}${extrasHtml(site.storage.extras)}<div class="wl-actions">${again}</div></div>`;
}
