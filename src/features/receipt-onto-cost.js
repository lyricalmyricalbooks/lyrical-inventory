// A receipt that waits for a yes goes onto a cost that is already in the books, instead of being filed as a second one. The Money
// page uses it when a bank charge and its emailed receipt are answered together.
import { screens } from '../core/screens.js';
import { _saveDraftReceiptFiles } from './email-receipts-file.js';
import { ensureReceiptFolderPermission } from './receipt-folder.js';
import { copyOfReceipt, discardReviewedReceipt, returnReviewedReceipt } from './receipt-review.js';

/**
 * @param {any} draft the waiting receipt
 * @param {{ expenseId?: string, bookId?: string, bankLine?: string }} where the cost it belongs to
 * @returns {Promise<null | (() => Promise<string>)>} how to take it off again (it answers why it couldn't, or ''), or null when it couldn't be kept there
 */
export async function putReceiptOnCost(draft, where) {
  const copy = copyOfReceipt(draft);
  if (!copy) return null;
  await ensureReceiptFolderPermission().catch(() => false);
  const meta = { date: draft.date || '', vendor: draft.vendor || '', desc: draft.description || draft.vendor || 'Email receipt', cat: draft.category || 'Other', amount: Number(draft.amount) || 0, currency: draft.currency || 'CAD' };
  const files = (await _saveDraftReceiptFiles(draft, { gmailSavedByMsg: {}, savedReceiptPaths: [], draftIdx: 0, meta })).filter(Boolean);
  const books = screens.receiptFinderDependencies(), email = draft.msgId ? { emailMsgId: draft.msgId } : {};
  if (!files.length || !(await books.keepEmailReceipt(where, files, email))) return null;
  await discardReviewedReceipt(draft, { quiet: true });
  return async () => {
    if (!(await books.releaseEmailReceipt(where, files, email))) return 'The receipt couldn’t be taken off that cost. Check your connection and try again.';
    returnReviewedReceipt(copy, files);
    return '';
  };
}
