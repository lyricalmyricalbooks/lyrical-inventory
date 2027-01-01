// How close a book is to the most the cloud can save for it.
//
// In Firestore mode a book is saved as one document per part (see
// splitState in merge-state.js). A document is capped at 1 MiB, so a part
// that outgrows one is kept in pieces (lib/stored-chunks.js) and no longer
// hits that cap. What still bounds a part is the save itself: every changed
// part goes up in one request, and Firestore refuses a request over 10 MiB.
// The sales history is the part that grows: a website order with its
// shipping details is about 600 bytes, a register sale about 220, so 9 MiB is
// some fifteen thousand website orders. Past it the whole save is refused,
// so the book stops saving everywhere, at the register too. In Realtime
// Database mode the whole book is one string, capped at 10 MB.
//
// bookSizeReport() says how full the fullest part is, so saveState can warn
// well before a book gets there and say plainly why a save can't go out once
// it does.
import { splitState } from './merge-state.js';

/** Firestore's cap on one document; a part past it is stored in pieces. */
export const FIRESTORE_DOC_LIMIT = 1024 * 1024;
/** The most one part may hold: one save request is capped at 10 MiB, less room for the other parts. */
export const FIRESTORE_PART_LIMIT = 9 * 1024 * 1024;
export const RTDB_STRING_LIMIT = 10 * 1024 * 1024;
export const WARN_SHARE = 0.7;

const utf8 = new TextEncoder();
const bytesOf = (text) => utf8.encode(text).length;

/** Bytes each stored part of `state` takes as the JSON string it's saved as. */
export function partSizes(state) {
  const parts = splitState(state);
  const out = {};
  for (const [name, value] of Object.entries(parts)) out[name] = bytesOf(JSON.stringify(value));
  return out;
}

/**
 * { level: 'ok' | 'warn' | 'over', part, bytes, limit, share } for the
 * fullest record. `json` is the state already stringified, when the caller
 * has it: a book that can't be near any limit is answered from its length
 * alone, without splitting it again.
 */
export function bookSizeReport(state, { firestore = true, json = null } = {}) {
  const limit = firestore ? FIRESTORE_PART_LIMIT : RTDB_STRING_LIMIT;
  const whole = json ?? JSON.stringify(state);
  // A UTF-8 byte count is at most three per UTF-16 code unit.
  if (whole.length * 3 < limit * WARN_SHARE) return { level: 'ok', part: null, bytes: 0, limit, share: 0 };
  let part = 'book';
  let bytes;
  if (firestore) {
    const sizes = partSizes(state);
    part = Object.keys(sizes).reduce((a, b) => (sizes[b] > sizes[a] ? b : a));
    bytes = sizes[part];
  } else {
    bytes = bytesOf(whole);
  }
  const share = bytes / limit;
  const level = share >= 1 ? 'over' : share >= WARN_SHARE ? 'warn' : 'ok';
  return { level, part, bytes, limit, share };
}

const PART_LABELS = {
  hist: 'sales history', ledger: 'consignment ledger', expenses: 'expenses', stores: 'store list',
  artistTransfers: 'artist transfers', artistPayouts: 'artist payouts', artistReceivables: 'artist receivables',
  doneIds: 'applied-order list', metadata: 'book settings', book: 'book record',
};

/** What to tell the owner about a 'warn' or 'over' report, or '' for 'ok'. */
export function bookSizeMessage(report, title) {
  if (!report || report.level === 'ok') return '';
  const what = PART_LABELS[report.part] || 'records';
  if (report.level === 'over') {
    return `⚠ The ${what} for ${title} is too big for the cloud to take, so it can't save. Your changes are kept on this device. Older years need archiving.`;
  }
  return `⚠ The ${what} for ${title} is ${Math.round(report.share * 100)}% of the most the cloud can save for one book. Older years need archiving before it fills.`;
}

// Shared records (the Tax Centre, the mailing list…) are each one Firestore
// document, still capped at 1 MiB: they aren't stored in pieces, because the
// Google Sheet script reads the Tax Centre document directly. The Tax Centre
// is the one that grows (every business expense, all years), so warn well
// before a shared record fills, the same way a book is warned.
const SETTING_LABELS = {
  taxCenter: 'Tax Centre', mailingList: 'newsletter list', customerSuppress: 'unsubscribe list',
  campaigns: 'saved newsletters', openCalls: 'open calls', catalog: 'book list',
  bankCheck: 'bank check', booknetFeed: 'BookNet details', fairPlans: 'fair set-up',
  analyticsConfig: 'sales chart connection', bigCartelConfig: 'Big Cartel connection (retired)',
  notifyEndpoint: 'Google Sheet address', sheetsConnection: 'Google Sheet connection',
  receiptSenders: 'receipt finder senders', systemBackups: 'list of backups',
  websiteKeptDetails: 'website details you kept', websitePaymentMethods: 'website payment choices',
};

/** A shared record's name in plain words: "bankCheckLines2" → "bank check". */
export function settingLabel(key) {
  const name = String(key || '');
  if (/^bankCheckLines\d+$/.test(name)) return SETTING_LABELS.bankCheck;
  return SETTING_LABELS[name] || name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase() || 'your change';
}

/** { level, bytes, limit, share } for one shared record's saved text. */
export function settingSizeReport(json, limit = FIRESTORE_DOC_LIMIT - 16 * 1024) {
  const text = String(json || '');
  if (text.length * 3 < limit * WARN_SHARE) return { level: 'ok', bytes: 0, limit, share: 0 };
  const bytes = bytesOf(text);
  const share = bytes / limit;
  return { level: share >= 1 ? 'over' : share >= WARN_SHARE ? 'warn' : 'ok', bytes, limit, share };
}

/** What to tell the owner about a shared record that is filling up, or ''. */
export function settingSizeMessage(report, key) {
  if (!report || report.level === 'ok') return '';
  const what = settingLabel(key);
  if (report.level === 'over') return `⚠ Your ${what} is too big for one cloud record, so it can't save. Your change is kept on this device.`;
  return `⚠ Your ${what} is ${Math.round(report.share * 100)}% of what one cloud record holds. Ask Claude to split it before it fills.`;
}
