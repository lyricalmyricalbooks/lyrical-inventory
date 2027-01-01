// Customers: taking people out of the app: copying addresses, a Gmail draft to them, and the spreadsheets.
import { today } from '../lib/calendar-day.js';
import { legacyCopy } from '../lib/clipboard.js';
import { toCsv } from '../lib/csv.js';
import { downloadCsv } from '../lib/download.js';
import { showToast } from '../lib/toast.js';
import { _custSpendStr, buildCustomerList } from './customers-buyers.js';
import { _custApplyFilter, _custMailable } from './customers-filters.js';
import { mailingSubsArray } from './customers-mailing.js';
import { _isCustomerSuppressed } from './customers-unsubscribed.js';

// Email / copy helpers shared by the derived segment and the curated list.
export function _uniqueMailable(records) {
  // ⚡ Bolt Optimization: Loop Fusion
  // Combined .filter() and .map() into a single pass to eliminate intermediate array allocations
  const emails = new Set();
  for (const r of records) {
    if (!_isCustomerSuppressed(r.email)) {
      emails.add(r.email);
    }
  }
  return Array.from(emails);
}
// Open Gmail's web compose with the addresses pre-filled as BCC. Chunks past a
// safe URL length so a big list opens what it can and copies the rest.
export function _openGmailBcc(emails, label) {
  if (!emails.length) { showToast(`No mailable addresses${label ? ' (' + label + ')' : ''}`, 'warn'); return; }
  const BUDGET = 1600;
  const chunks = []; let cur = [];
  emails.forEach(e => {
    if (cur.length && encodeURIComponent([...cur, e].join(',')).length > BUDGET) { chunks.push(cur); cur = []; }
    cur.push(e);
  });
  if (cur.length) chunks.push(cur);
  window.open('https://mail.google.com/mail/?view=cm&fs=1&bcc=' + encodeURIComponent(chunks[0].join(',')), '_blank', 'noopener');
  if (chunks.length > 1) {
    legacyCopy(emails.join(', '));
    showToast(`Opened Gmail with ${chunks[0].length} of ${emails.length}. Full list copied — send in batches (Gmail caps recipients per email).`, 'warn');
  } else {
    showToast(`Opened Gmail · ${emails.length} recipient${emails.length === 1 ? '' : 's'} in BCC`);
  }
}
export function emailCustomerSegment() { _openGmailBcc(_uniqueMailable(_custApplyFilter(buildCustomerList())), 'current segment'); }
export function emailMailingList() { _openGmailBcc(_uniqueMailable(mailingSubsArray()), 'newsletter list'); }
export function copyMailingListEmails() {
  const emails = _uniqueMailable(mailingSubsArray());
  if (!emails.length) { showToast('No mailable emails on your list', 'warn'); return; }
  _custCopyEmailList(emails);
}
export function exportMailingListCSV() {
  const subs = mailingSubsArray().filter(s => !_isCustomerSuppressed(s.email));
  if (!subs.length) { showToast('No mailable subscribers to export', 'warn'); return; }
  const rows = [['Name', 'Email', 'Source', 'Added']];
  subs.forEach(s => rows.push([s.name || '', s.email, s.source || '', s.added || '']));
  downloadCsv(toCsv(rows), `lyrical-mailing-list-${today()}.csv`);
  showToast(`✓ Exported ${subs.length} subscriber${subs.length === 1 ? '' : 's'}`);
}

export function copyCustomerEmails() {
  const emails = Array.from(new Set(_custMailable(buildCustomerList()).map(r => r.email)));
  if (!emails.length) { showToast('No mailable emails here (unsubscribed are excluded)', 'warn'); return; }
  _custCopyEmailList(emails);
}
// Copy a comma-separated address list and toast the count. Falls back to the
// hidden-textarea copy when the async clipboard is missing or refuses, and
// toasts either way — the fallback can't report failure.
function _custCopyEmailList(emails) {
  const text = emails.join(', ');
  const done = () => showToast(`✓ Copied ${emails.length} email${emails.length === 1 ? '' : 's'}`);
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(() => { legacyCopy(text); done(); });
  } else { legacyCopy(text); done(); }
}

export function exportCustomersCSV() {
  // Export exactly what's filtered on screen, minus anyone who unsubscribed —
  // so a re-import into a newsletter tool can't re-add opted-out buyers.
  const list = _custMailable(buildCustomerList());
  if (!list.length) { showToast('Nothing to export in this view (unsubscribed are excluded)', 'warn'); return; }
  const rows = [['Name', 'Email', 'Orders', 'Units', 'Books', 'Channels', 'First Order', 'Last Order', 'Spend', 'Sources']];
  list.forEach(r => rows.push([
    r.name, r.email, r.orders, r.units || '',
    Array.from(r.books).join('; '), Array.from(r.channels).join('; '),
    r.first || '', r.last || '', _custSpendStr(r.spend), Array.from(r.sources).join('; '),
  ]));
  downloadCsv(toCsv(rows), `lyrical-customers-${today()}.csv`);
  showToast(`✓ Exported ${list.length} customer${list.length === 1 ? '' : 's'}`);
}
