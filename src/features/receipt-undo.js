// Filing one waiting receipt with everything needed to take it back, and taking it back. Used where the app files without a
// press (receipt-jobs.js) and by the assistant's change cards (src/agent/change-bank-saves.js).
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { dismissalKey } from '../lib/receipt-dismissals.js';
import { copyOfReceipt, fileReviewedReceipts, openBankHand, returnReviewedReceipt } from './receipt-review.js';

const plain = (/** @type {any} */ v) => JSON.parse(JSON.stringify(v ?? null));
const same = (/** @type {any} */ a, /** @type {any} */ b) => JSON.stringify(plain(a)) === JSON.stringify(plain(b));
const costs = () => /** @type {any[]} */ (TAX_CENTER.businessExpenses ||= []);
const plans = () => /** @type {any[]} */ (TAX_CENTER.recurring ||= []);
const byId = (/** @type {any[]} */ list) => new Map(list.map((x) => [String(x.id), x]));
/** Put a row back exactly as it was, keeping the object others hold. */
const reset = (/** @type {any} */ row, /** @type {any} */ was) => { for (const k of Object.keys(row)) if (!(k in was)) delete row[k]; Object.assign(row, plain(was)); };

/** @param {any} rec a waiting receipt @param {any} [copy] how it was before anything was filled in for it */
export async function fileWithUndo(rec, copy = copyOfReceipt(rec)) {
  if (!copy) throw Error('That receipt is no longer waiting.');
  const was = byId(plain(costs())), wasPlans = byId(plain(plans()));
  const out = await fileReviewedReceipts([rec]);
  if (!out || out.saved === false || out.held) {
    const said = copyOfReceipt(rec)?._attachError;
    returnReviewedReceipt(copy);
    throw Error(!out ? 'That receipt is no longer waiting.' : out.saved === false ? 'The receipt was not filed. Check your connection and try again.' : said || 'It is not clear what that receipt belongs to. Open Receipts by email to file it.');
  }
  // Filing also posts any subscription that fell due, so only what this receipt touched is its own to take back.
  const ref = dismissalKey(copy);
  const mine = (/** @type {any} */ x) => [x.ref, x.receiptRef].includes(ref) || (copy.msgId && x.emailMsgId === copy.msgId) || (was.has(String(x.id)) && !same(x.receiptFiles, was.get(String(x.id)).receiptFiles));
  const touched = costs().filter((x) => mine(x) && !same(x, was.get(String(x.id))));
  const subs = new Set(touched.map((x) => String(x.recurringId || '')).filter(Boolean));
  return {
    receipt: copy, files: touched[0]?.receiptFiles || [], tax: true,
    rows: touched.map((x) => ({ id: x.id, was: was.get(String(x.id)) || null, now: plain(x) })),
    plans: plans().filter((x) => subs.has(String(x.id)) && !same(x, wasPlans.get(String(x.id)))).map((x) => ({ id: x.id, was: wasPlans.get(String(x.id)), now: plain(x) })),
  };
}

/** Why a filed receipt can't be taken back now: 'gone', 'since' (somebody changed it), or ''. @param {any} l */
export function whyReceiptStays(l) {
  const now = byId(costs()), subs = byId(plans());
  for (const r of l.rows || []) { if (!now.has(String(r.id))) return 'gone'; if (!same(now.get(String(r.id)), r.now)) return 'since'; }
  for (const p of l.plans || []) { if (!subs.has(String(p.id))) return 'gone'; if (!same(subs.get(String(p.id)), p.now)) return 'since'; }
  return '';
}

/** Takes the cost out again and puts the receipt back with the ones waiting. Refuses when a finished bank month counts on it. @param {any} l */
export async function takeReceiptBack(l) {
  const gone = (l.rows || []).filter((/** @type {any} */ r) => !r.was).map((/** @type {any} */ r) => String(r.id));
  const hand = gone.length ? await openBankHand() : null, locked = hand?.lockedOn(gone);
  if (locked) throw Error(locked);
  for (const { id, was } of l.rows || []) {
    if (was) reset(costs().find((x) => String(x.id) === String(id)), was);
    else TAX_CENTER.businessExpenses = costs().filter((x) => String(x.id) !== String(id));
  }
  for (const { id, was } of l.plans || []) reset(plans().find((x) => String(x.id) === String(id)), was);
  const saved = l.rows?.length ? await saveTaxCenter() : true;
  returnReviewedReceipt(l.receipt, l.files);
  // A bank charge that had settled on this cost stands on its own again, so it is never left with no cost at all.
  await hand?.unlink(gone);
  return saved !== false;
}
