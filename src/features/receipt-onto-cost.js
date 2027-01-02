// A receipt that waits for a yes goes onto a cost that is already in the books, instead of being filed as a second one. The Money
// page uses it when a bank charge and its emailed receipt are answered together.
import { screens } from '../core/screens.js';
import { _saveDraftReceiptFiles } from './email-receipts-file.js';
import { ensureReceiptFolderPermission } from './receipt-folder.js';
import { copyOfReceipt, discardReviewedReceipt, returnReviewedReceipt } from './receipt-review.js';

/** @typedef {{ expenseId?: string, bookId?: string, bankLine?: string }} Place */
/**
 * @param {any} draft the waiting receipt
 * @param {Place | Place[]} where the cost it belongs to, or each part of one that was shared between books
 * @returns {Promise<null | (() => Promise<string>)>} how to take it off again (it answers why it couldn't, or ''), or null when it couldn't be kept there
 */
export async function putReceiptOnCost(draft, where) {
  const copy = copyOfReceipt(draft);
  if (!copy) return null;
  await ensureReceiptFolderPermission().catch(() => false);
  const meta = { date: draft.date || '', vendor: draft.vendor || '', desc: draft.description || draft.vendor || 'Email receipt', cat: draft.category || 'Other', amount: Number(draft.amount) || 0, currency: draft.currency || 'CAD' };
  const files = (await _saveDraftReceiptFiles(draft, { gmailSavedByMsg: {}, savedReceiptPaths: [], draftIdx: 0, meta })).filter(Boolean);
  const books = screens.receiptFinderDependencies(), email = draft.msgId ? { emailMsgId: draft.msgId } : {};
  if (!files.length) return null;
  /** @type {Place[]} */
  const on = [];
  const takeOff = async () => { while (on.length) { if (!(await books.releaseEmailReceipt(on[on.length - 1], files, email))) return false; on.pop(); } return true; };
  for (const place of [where].flat()) {
    if (!(await books.keepEmailReceipt(place, files, email))) { await takeOff(); return null; }
    on.push(place);
  }
  await discardReviewedReceipt(draft, { quiet: true });
  return async () => {
    if (!(await takeOff())) return 'The receipt couldn’t be taken off that cost. Check your connection and try again.';
    returnReviewedReceipt(copy, files);
    return '';
  };
}
