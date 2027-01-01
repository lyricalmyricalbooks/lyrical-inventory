// Receipts that file themselves, once the owner has said yes to it: complete, under the limit, and from a shop filed the same
// way every time. The switch and the log are the bank check's (bank-check-jobs.js), so every device agrees.
import { _fxRateCache } from '../core/exchange-rates.js';
import { isAuthor } from '../core/session.js';
import { states } from '../core/store.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { allCanonicalExpenses } from '../lib/expense-categories.js';
import { jobDealtWith, mayBeInBooks, mayFileItself } from '../lib/money-jobs.js';
import { dismissalKey } from '../lib/receipt-dismissals.js';
import { isReadyToFile } from '../lib/receipt-ready.js';
import { vendorFilingHabit, vendorHabitIndex } from '../lib/receipt-scan-checks.js';
import { datedCadRate } from '../lib/sale-fx.js';
import { openBankHand } from './receipt-review.js';
import { fileWithUndo, takeReceiptBack, whyReceiptStays } from './receipt-undo.js';
import { reviewQueueSnapshot } from './review-inbox.js';

const refOf = (/** @type {any} */ d) => d.ref || d.msgId || '';

/** The waiting receipts that could file themselves. @param {any} jobs the bank check's jobs */
export function receiptsThatFile(jobs) {
  const { rows } = reviewQueueSnapshot(), log = jobs.log(), limit = jobs.limit();
  /** @type {any[] | null} */
  let index = null, costs = null;
  const waiting = [...rows.values()].filter((r) => r.item.kind === 'receipt' && r.draft).map((r) => r.draft);
  return [...rows.values()].filter(({ item, draft }) => {
    if (item.kind !== 'receipt' || !draft || !isReadyToFile(draft) || jobDealtWith(log, 'file', dismissalKey(draft))) return false;
    costs ||= allCanonicalExpenses({ taxCenter: TAX_CENTER, states });
    index ||= vendorHabitIndex(costs);
    if (mayBeInBooks(draft, costs, waiting.filter((d) => d !== draft))) return false;
    const fx = datedCadRate(draft.currency || 'CAD', draft.date, _fxRateCache);
    return !fx.missing && mayFileItself(item, draft, vendorFilingHabit(draft.vendor, index), limit / (fx.rate || 1));
  }).map(({ draft }) => draft);
}

/** @type {Promise<string[]> | null} */
let running = null;
/** Files them, if the owner said it may. Returns the receipts that left the list. */
export function fileOnTheirOwn() {
  running ||= (async () => {
    if (isAuthor()) return [];
    const jobs = (await openBankHand())?.jobs;
    if (!jobs || jobs.state('file') !== 'on') return [];
    const gone = [];
    for (const draft of receiptsThatFile(jobs)) {
      const ref = refOf(draft), key = dismissalKey(draft);
      const entry = { name: draft.vendor || 'A receipt', what: draft.category, why: 'Filed like the others from this shop', sum: Number(draft.amount), currency: draft.currency || 'CAD' };
      try {
        const undo = await fileWithUndo(draft);
        await jobs.note('file', key, { ...entry, undo });
        gone.push(ref);
      } catch (error) {
        // It stays in the list for the owner, and isn't tried again by itself.
        console.warn('[receipts] could not file by itself', error);
        await jobs.note('file', key, { undone: true });
      }
    }
    return gone;
  })().finally(() => { running = null; });
  return running;
}

/** @param {any} jobs @param {string} key @returns {Promise<string>} why it couldn't be taken back, or '' */
export async function undoFiledReceipt(jobs, key) {
  const a = jobs.log()[key];
  if (!a?.undo) return 'That one was already taken back.';
  const why = whyReceiptStays(a.undo);
  if (why) return why === 'since' ? 'You changed that cost since, so it was left as it is.' : 'That cost isn’t on this device yet. Let the app sync and try again.';
  let saved;
  try { saved = await takeReceiptBack(a.undo); } catch (error) { return /** @type {any} */ (error).message; }
  await jobs.forget(key);
  return saved ? '' : 'Taken back on this device, but not saved yet. Check your connection.';
}
