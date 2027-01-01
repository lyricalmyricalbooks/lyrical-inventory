// Customers: the newsletter list itself: who is on it, keeping it, and drawing it.
//
// A persistent, editable subscriber list (Firestore-backed) layered on top of
// the auto-discovered buyers: add anyone by hand, bulk-add the buyers we found,
// or flip on auto-add so new buyers join by themselves. Copy / Export / Email
// here always act on this curated list, minus anyone who has unsubscribed.
//
// MAILING_LIST is exported as a live binding for the backup writer (backups.js)
// to read; a restore goes through _setMailingList.
import { cloud } from '../data/cloud.js';
import { readJson, writeJson } from '../data/device.js';
import { on } from '../lib/actions.js';
import { today } from '../lib/calendar-day.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { fmtD } from '../lib/money.js';
import { showToast } from '../lib/toast.js';
import { personHtml } from './bento.js';
import { buildCustomerList } from './customers-buyers.js';
import { _cloudRead, _custEmailKey, _isCustomerSuppressed, _readCloudList } from './customers-unsubscribed.js';

const MAILING_LIST_KEY = 'lm-mailing-list';
export let MAILING_LIST = { subs: {}, autoAdd: false, removed: {} };

export function mailingSubsArray() {
  // ⚡ Bolt Optimization: Use string comparison instead of localeCompare for sorting ISO "YYYY-MM-DD" dates
  return Object.values(MAILING_LIST.subs || {}).sort((a, b) => {
    const dA = a.added || '';
    const dB = b.added || '';
    return dA > dB ? -1 : (dA < dB ? 1 : 0);
  });
}
export function mailingListHas(email) { return !!MAILING_LIST.subs[_custEmailKey(email)]; }

export async function loadMailingList() {
  let data = null;
  try { data = await _readCloudList('mailingList'); } catch (_) { _cloudRead.mailingList = false; }
  data ||= readJson(MAILING_LIST_KEY, null);
  if (data && typeof data === 'object') MAILING_LIST = _mailingListShape(data);
}
function _mailingListShape(data) {
  return { subs: (data.subs && typeof data.subs === 'object') ? data.subs : {}, autoAdd: !!data.autoAdd, removed: (data.removed && typeof data.removed === 'object') ? data.removed : {} };
}
// This device's list folded into the cloud copy: this device decides for every
// address it knows about (on the list, or removed), and the cloud copy fills in
// the addresses only it has, so nothing added elsewhere is lost.
export function _mergeMailingLists(saved, local) {
  const subs = { ...saved.subs, ...local.subs };
  const removed = { ...saved.removed, ...local.removed };
  Object.keys(local.removed).forEach(k => { delete subs[k]; });
  Object.keys(local.subs).forEach(k => { delete removed[k]; });
  return { subs, autoAdd: local.autoAdd, removed };
}
export async function _persistMailingList() {
  if (!_cloudRead.mailingList) {
    try {
      const saved = await _readCloudList('mailingList');
      if (saved && typeof saved === 'object') MAILING_LIST = _mergeMailingLists(_mailingListShape(saved), MAILING_LIST);
    } catch (_) {
      writeJson(MAILING_LIST_KEY, MAILING_LIST);
      showToast('Saved on this device only. The newsletter list could not be reached; try again when online.', 'warn', 6000);
      return;
    }
  }
  await cloud.saveSettings('mailingList', MAILING_LIST);
  writeJson(MAILING_LIST_KEY, MAILING_LIST);
}

// Upsert one subscriber. Returns true only when a brand-new entry is created.
export function _mailingUpsert(email, name, source) {
  const key = _custEmailKey(email);
  if (!key) return false;
  const existing = MAILING_LIST.subs[key];
  if (existing) {
    if (name && name.length > (existing.name || '').length) existing.name = name;
    return false;
  }
  if (MAILING_LIST.removed) delete MAILING_LIST.removed[key]; // explicit re-add clears the tombstone
  MAILING_LIST.subs[key] = { email: String(email).trim(), name: String(name || '').trim(), source: source || 'Manual', added: today() };
  return true;
}

// Merge every non-suppressed discovered buyer into the list. Returns count added.
export function _mailingMergeBuyers(list, { respectRemoved = false } = {}) {
  let added = 0;
  (list || buildCustomerList()).forEach(r => {
    if (_isCustomerSuppressed(r.email)) return;
    if (respectRemoved && MAILING_LIST.removed && MAILING_LIST.removed[_custEmailKey(r.email)]) return;
    if (_mailingUpsert(r.email, r.name, 'Buyer')) added++;
  });
  return added;
}

// When auto-add is on, fold any newly discovered buyers in (persist only if changed).
export function _mailingAutoSync(list) {
  if (!MAILING_LIST.autoAdd) return;
  if (_mailingMergeBuyers(list, { respectRemoved: true }) > 0) _persistMailingList();
}

export function renderMailingList() {
  const body = $('ml-body');
  if (!body) return;
  const cb = $('ml-autoadd');
  if (cb) cb.checked = !!MAILING_LIST.autoAdd;
  const subs = mailingSubsArray();
  // Use imperative counting to eliminate array allocation and reduce GC pressure
  let unsub = 0;
  for (const s of subs) {
    if (_isCustomerSuppressed(s.email)) unsub++;
  }
  const countEl = $('ml-count');
  if (countEl) countEl.textContent = `${subs.length} subscriber${subs.length === 1 ? '' : 's'}` + (unsub ? ` · ${unsub} unsubscribed (excluded from sends)` : '');
  const rows = subs.length
    ? subs.map(s => {
      const sup = _isCustomerSuppressed(s.email);
      const emailCell = sup
        ? `<span style="text-decoration:line-through;color:var(--os-muted);">${escapeHtml(s.email)}</span> <span class="pill gray" style="font-size:12.5px;">unsubscribed</span>`
        : `<a href="mailto:${escapeHtml(s.email)}" style="color:var(--os-ink-hover);">${escapeHtml(s.email)}</a>`;
      return `<tr${sup ? ' style="opacity:.55;"' : ''}>
          <td class="lead-cell"><span class="ppl">${personHtml(s.name || s.email)}<span>${escapeHtml(s.name) || '<span style="color:var(--os-muted);/* faint-ok: em-dash placeholder */">—</span>'}</span></span></td>
          <td>${emailCell}</td>
          <td class="date-cell">${s.added ? fmtD(s.added) : '—'}</td>
          <td><span class="pill gray" style="font-size:12.5px;">${escapeHtml(s.source || 'Manual')}</span></td>
          <td><button class="btn sm cust-action-btn" ${on.click('removeFromMailingList', String(encodeURIComponent(s.email)))} title="Remove from newsletter list">Remove</button></td>
        </tr>`;
    }).join('')
    : `<tr class="sys-empty-row"><td colspan="5">
        <div class="empty-state sys-empty" style="padding: 2.5rem 1.5rem;">
          <div class="e-icon" aria-hidden="true">✉️</div>
          <strong>Your newsletter list is empty</strong>
          <span>Add readers above, or bring in everyone who has bought.</span>
          <div class="sys-empty-actions" style="margin-top: 1rem; display: flex; gap: 8px; justify-content: center; flex-wrap: wrap;">
            <button class="btn gold lg" ${on.click('addAllBuyersToMailingList')}>Add all buyers</button>
          </div>
        </div>
      </td></tr>`;
  draw(body, rows);
}

export function focusMailingListAdd() {
  const el = $('ml-add-email') || $('ml-add-name');
  if (el) {
    el.focus();
    if (typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }
}

// Backup restore (restoreSystemBackup in backups.js) replaces this wholesale.
export function _setMailingList(value) { MAILING_LIST = value; }
