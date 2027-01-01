// Customers: who has unsubscribed, and reading the customer lists from the cloud without losing this device's changes.
//
// Opt-out (suppression) list — Firestore-backed so an unsubscribe on one device
// is honoured everywhere, with a localStorage fallback so it still works offline.
// _customerSuppress is exported as a live binding for the backup writer
// (backups.js) to read; a restore goes through _setCustomerSuppress.
import { cloud } from '../data/cloud.js';
import { readStoredList, writeJson } from '../data/device.js';
import { showToast } from '../lib/toast.js';

const CUSTOMER_SUPPRESS_KEY = 'lm-customer-suppress';
export let _customerSuppress = new Set(); // lowercased emails opted out of mailing

// Stable dedup key for a buyer — lowercased, trimmed email.
export function _custEmailKey(email) { return String(email || '').trim().toLowerCase(); }

export function _isCustomerSuppressed(email) { return _customerSuppress.has(_custEmailKey(email)); }

// Whether the cloud copy of each list has actually been read this session.
// On a bad connection at start-up the screen falls back to this device's copy
// (often empty on a new phone). Saving that over the cloud copy would wipe the
// unsubscribe list or the mailing list, so until the cloud copy has been read,
// a save first reads it and merges this device's changes into it, and if it
// still can't be read, the change stays on this device only.
export const _cloudRead = { customerSuppress: false, mailingList: false, campaigns: false };
export async function _readCloudList(key) {
  const data = await cloud.loadSettings(key, { strict: true });
  _cloudRead[key] = true;
  return data;
}

export async function loadCustomerSuppression() {
  try {
    const stored = await _readCloudList('customerSuppress');
    if (stored && Array.isArray(stored.emails)) { _customerSuppress = new Set(stored.emails.map(_custEmailKey)); return; }
  } catch (_) { _cloudRead.customerSuppress = false; }
  _customerSuppress = new Set(readStoredList(CUSTOMER_SUPPRESS_KEY).map(_custEmailKey));
}
export async function _persistCustomerSuppression() {
  if (!_cloudRead.customerSuppress) {
    try {
      const saved = await _readCloudList('customerSuppress');
      // A union: never drops someone who unsubscribed on another device. (An
      // un-unsubscribe made while the list couldn't be read is the one change
      // this can undo, and that is the safe way round.)
      if (saved && Array.isArray(saved.emails)) saved.emails.forEach(e => _customerSuppress.add(_custEmailKey(e)));
    } catch (_) {
      writeJson(CUSTOMER_SUPPRESS_KEY, Array.from(_customerSuppress));
      showToast('Saved on this device only. The unsubscribe list could not be reached; try again when online.', 'warn', 6000);
      return;
    }
  }
  const emails = Array.from(_customerSuppress);
  await cloud.saveSettings('customerSuppress', { emails });
  writeJson(CUSTOMER_SUPPRESS_KEY, emails);
}

// Backup restore (restoreSystemBackup in backups.js) replaces this wholesale.
export function _setCustomerSuppress(value) { _customerSuppress = value; }
