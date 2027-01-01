// Filing found receipts one at a time, so one that fails does not hold up the rest.
import { receiptDuplicate, receiptExpense, receiptProblems } from './receipt-finder.js';

function flattenSavedFiles(files) {
  if (files && !Array.isArray(files) && typeof files === 'object') {
    const att = Array.isArray(files.attachmentRefs) ? files.attachmentRefs : [];
    const body = files.bodyRef || '';
    return [...att.filter(Boolean), ...(body ? [body] : [])];
  }
  return Array.isArray(files) ? files.filter(Boolean) : [];
}

// Processing is sequential, so a failed upload/FX lookup cannot drop the rest.
// The server transaction is the final duplicate check, including cross-device.
export async function flushReceiptOutbox(state, deps) {
  for (const draft of state.drafts.filter(row => row.status === 'queued')) {
    if (!deps.canSync()) break;
    try {
      if (receiptProblems(draft).length) throw new Error(receiptProblems(draft).join('. '));
      const duplicate = receiptDuplicate(draft, deps.expenses());
      if (duplicate) {
        draft.status = 'imported'; draft.error = ''; draft.updatedAt = Date.now();
        await deps.save();
        continue;
      }
      const source = state.emails[`${draft.account}:${draft.messageId}`];
      if (!source) throw new Error('Original email is missing. Scan this email again.');
      // A receipt for a charge a subscription already counts is that charge's
      // proof, not a second expense: kept with it, skipped as a copy, or held
      // with a reason when only the owner can say what it is.
      const subscription = deps.subscription ? await deps.subscription(draft, source) : null;
      if (subscription?.kind === 'hold') throw new Error(subscription.message);
      if (subscription?.kind === 'skip' || subscription?.kind === 'attach') {
        if (subscription.kind === 'attach') {
          const files = await deps.files(source, draft);
          if (!deps.canSync()) break;
          const flatFiles = flattenSavedFiles(files);
          if (!flatFiles.length) throw new Error('Could not save the receipt file locally or to cloud storage. Unlock your folder or reconnect and try again.');
          await subscription.attach(flatFiles);
        }
        draft.status = 'imported'; draft.error = ''; draft.selected = false; draft.updatedAt = Date.now();
        await deps.save();
        deps.render();
        continue;
      }
      // The rate for the invoice's own date, not whatever it is the day it is filed.
      const rate = await deps.rate(draft.currency, draft.date);
      if (!Number.isFinite(rate) || rate <= 0) throw new Error('Waiting for a currency conversion rate');
      const receiptFiles = await deps.files(source, draft);
      if (!deps.canSync()) break;
      if (!flattenSavedFiles(receiptFiles).length) {
        throw new Error('Could not save the receipt file locally or to cloud storage. Unlock your folder or reconnect and try again.');
      }
      const expense = receiptExpense(draft, rate, receiptFiles);
      const result = await deps.commit(expense, draft);
      if (!deps.canSync()) break;
      deps.accept(result.expense);
      draft.status = 'imported'; draft.error = ''; draft.selected = false; draft.updatedAt = Date.now();
      await deps.save();
    } catch (error) {
      draft.error = error.message || 'Import failed. Retry when connected.';
      draft.updatedAt = Date.now();
      await deps.save();
    }
    deps.render();
  }
}
