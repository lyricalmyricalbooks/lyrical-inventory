// Emails the owner said are not receipts, remembered on this device.
import { getLocalStorage } from '../data/device.js';

const STORAGE_KEY = 'lm-dismissed-email-receipts-v1';

export function dismissalKey(receipt = {}) {
  if (receipt.ref) return String(receipt.ref);
  if (receipt._inboxId) return `inbox:${receipt._inboxId}`;
  if (receipt.msgId) return `receipt-email:${receipt.msgId}:${Number(receipt.rowIndex) || 0}`;
  return '';
}

function dismissedKeys(storage = getLocalStorage()) {
  try {
    const saved = JSON.parse(storage?.getItem(STORAGE_KEY) || '[]');
    return new Set(Array.isArray(saved) ? saved.filter(key => typeof key === 'string') : []);
  } catch (_) {
    return new Set();
  }
}

export function filterDismissedReceipts(receipts = [], storage = getLocalStorage()) {
  const dismissed = dismissedKeys(storage);
  return (receipts || []).filter(receipt => !dismissed.has(dismissalKey(receipt)));
}

export function rememberDismissedReceipt(receipt, storage = getLocalStorage()) {
  const key = dismissalKey(receipt);
  if (!key) return false;
  const dismissed = dismissedKeys(storage);
  dismissed.add(key);
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify([...dismissed]));
    return true;
  } catch (_) {
    return false;
  }
}

/** A discarded receipt that is wanted after all. */
export function forgetDismissedReceipt(receipt, storage = getLocalStorage()) {
  const dismissed = dismissedKeys(storage);
  if (!dismissed.delete(dismissalKey(receipt))) return;
  try { storage?.setItem(STORAGE_KEY, JSON.stringify([...dismissed])); } catch (_) { /* it stays discarded on this device */ }
}
