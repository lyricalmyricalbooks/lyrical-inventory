// Saves what a change card says about the bank and the emailed receipts (change-bank.js), and takes it back. A line is
// answered with Bank check's own working (features/bank-check.js bankDesk) and a receipt is filed the way its own page
// files it. Bank answers are written down one by one and saved together once the card is through (settleBank), because
// one save brings the whole ledger into step.
import {
  copyOfReceipt, discardReviewedReceipt, editReviewedReceipt, fileReviewedReceipts, openBankDesk,
  returnReviewedReceipt, reviewableReceiptDrafts
} from '../features/receipts.js';
import { cleanBankRules } from '../lib/bank-sort.js';
import { cleanEnterpriseRules } from '../lib/bank-rules.js';
import { dismissalKey } from '../lib/receipt-dismissals.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { changeBook } from '../actions/change-book.js';
import { cloud } from '../data/cloud.js';

const plain = (v) => JSON.parse(JSON.stringify(v ?? null));
const LATER = 'Your bank lines are still opening, so nothing was undone. Try again in a moment.';
const SINCE = 'It has been changed since, so nothing was undone.';
const GONE = 'Not all of this is on this device, so nothing was undone. Let the app sync and try again.';

let desk = null;
let openFor = '';
/** @type {Promise<any> | null} */
let opening = null;
const who = () => cloud.auth?.currentUser?.uid || '';
/** Open the bank lines of whoever is signed in. Safe to call any number of times. */
export function readyBank() {
  if (desk && openFor === who()) return Promise.resolve(desk);
  desk = null;
  const uid = who();
  opening ||= openBankDesk()
    .then((got) => { if (uid === who()) { desk = got; openFor = uid; } return desk; })
    .catch((err) => { console.error('Assistant: the bank lines did not open', err); return null; })
    .finally(() => { opening = null; });
  return opening;
}
export const bankNow = () => (openFor === who() ? desk : null);
/** A bank rule with one set of words, or one with several parts. */
export const bankRulesNow = () => {
  const raw = bankNow()?.rules();
  return raw ? [...new Map([...cleanBankRules(raw), ...cleanEnterpriseRules(raw)].map((r) => [String(r.id), r])).values()] : null;
};
export function receiptsNow() {
  const { drafts, isDuplicate, subscriptionMatch, shippoMatch } = reviewableReceiptDrafts({ refresh: false });
  return { drafts, duplicate: isDuplicate, subscription: subscriptionMatch, shippo: shippoMatch };
}

const costs = () => (TAX_CENTER.businessExpenses ||= []);
const plans = () => (TAX_CENTER.recurring ||= []);
const byId = (list) => new Map(list.map((x) => [String(x.id), x]));
const same = (a, b) => JSON.stringify(plain(a)) === JSON.stringify(plain(b));
const insert = (list, row, index) => { if (!list.some((x) => String(x.id) === String(row.id))) list.splice(Math.min(index, list.length), 0, plain(row)); };
/** Put a row back exactly as it was, keeping the object others hold. */
const reset = (row, was) => { for (const k of Object.keys(row)) if (!(k in was)) delete row[k]; Object.assign(row, plain(was)); };

export const BANK_SAVES = {
  async file_bank(e, { rec }) {
    const kept = bankNow().keep(rec.id);
    bankNow().file(rec.id, { as: e.as, cat: e.category, bookId: e.forBook, trip: e.trip, amount: e.amount, subId: e.subId });
    return { line: rec.id, bank: kept, tax: true };
  },
  async match_bank(e, { rec, answer, to }) {
    const kept = bankNow().keep(rec.id);
    bankNow().match(rec.id, e.ids, { answer: answer || 'payout', label: to });
    return { line: rec.id, bank: kept, tax: true };
  },
  async bank_back(_e, { rec }) {
    const kept = bankNow().keep(rec.id);
    bankNow().back(rec.id);
    return { line: rec.id, bank: kept, tax: true };
  },
  async file_receipt(e, { rec }) {
    const copy = copyOfReceipt(rec);
    if (!copy) throw Error('That receipt is no longer waiting.');
    for (const [field, value] of Object.entries(e.fix)) editReviewedReceipt(rec, field, value);
    const was = byId(plain(costs()));
    const wasPlans = byId(plain(plans()));
    const out = await fileReviewedReceipts([rec]);
    if (!out || out.saved === false || out.held) {
      const said = copyOfReceipt(rec)?._attachError;
      returnReviewedReceipt(copy);
      throw Error(!out ? 'That receipt is no longer waiting.' : out.saved === false ? 'The receipt was not filed. Check your connection and try again.' : said || 'It is not clear what that receipt belongs to. Open Receipts by email to file it.');
    }
    // Filing also posts any subscription that fell due, so only what this receipt touched is its own to take back.
    const ref = dismissalKey(copy);
    const mine = (x) => [x.ref, x.receiptRef].includes(ref) || (copy.msgId && x.emailMsgId === copy.msgId) || (was.has(String(x.id)) && !same(x.receiptFiles, was.get(String(x.id)).receiptFiles));
    const touched = costs().filter((x) => mine(x) && !same(x, was.get(String(x.id))));
    const subs = new Set(touched.map((x) => String(x.recurringId || '')).filter(Boolean));
    return {
      receipt: copy, files: touched[0]?.receiptFiles || [], tax: true,
      rows: touched.map((x) => ({ id: x.id, was: was.get(String(x.id)) || null, now: plain(x) })),
      plans: plans().filter((x) => subs.has(String(x.id)) && !same(x, wasPlans.get(String(x.id)))).map((x) => ({ id: x.id, was: wasPlans.get(String(x.id)), now: plain(x) })),
    };
  },
  async drop_receipt(_e, { rec }) {
    const copy = copyOfReceipt(rec);
    if (!copy || !(await discardReviewedReceipt(rec))) throw Error('That receipt is no longer waiting.');
    return { receipt: copy };
  },
};

const settledAs = (line) => (line ? JSON.stringify([line.place, line.as, line.locked]) : '');
/**
 * Save every bank answer the card wrote down, in one go. Each logged line learns how it was left. One that did not hold
 * (Bank check would not take it) is put back and leaves the log; what to tell the owner about it comes back, or "".
 */
export async function settleBank(logged) {
  const mine = logged.filter((l) => l.bank || l.rule?.list === 'bank');
  if (!mine.length || !bankNow()) return '';
  await bankNow().commit();
  let lines = byId(bankNow().lines());
  const held = (l) => !l.bank || ['waiting', 'maybe'].includes(lines.get(l.line)?.place) === (l.do === 'bank_back');
  const loose = mine.filter((l) => !held(l));
  if (loose.length) {
    for (const l of loose) { bankNow().restore(l.bank.snapshot); logged.splice(logged.indexOf(l), 1); }
    await bankNow().commit();
    lines = byId(bankNow().lines());
  }
  for (const l of mine) if (l.bank) l.after = settledAs(lines.get(l.line));
  return loose.length ? `${loose.length === 1 ? 'One line' : `${loose.length} lines`} could not be settled that way, so ${loose.length === 1 ? 'it was' : 'they were'} left waiting in Bank check.` : '';
}

/** Why a saved bank answer or receipt can't be taken back now, or "". */
export function whyBankStays(l) {
  if (l.bank) {
    if (!bankNow()) return LATER;
    const line = bankNow().lines().find((x) => x.id === l.line);
    if (!line) return GONE;
    if (line.locked) return 'That month is matched to your bank and finished since, so nothing was undone.';
    return settledAs(line) === l.after ? '' : SINCE;
  }
  const now = byId(costs());
  const subs = byId(plans());
  for (const r of l.rows || []) { if (!now.has(String(r.id))) return GONE; if (!same(now.get(String(r.id)), r.now)) return SINCE; }
  for (const p of l.plans || []) { if (!subs.has(String(p.id))) return GONE; if (!same(subs.get(String(p.id)), p.now)) return SINCE; }
  return '';
}

export async function takeBankBack(l) {
  if (l.bank) {
    const { snapshot, rows } = l.bank;
    const back = l.do === 'bank_back' ? rows : [];
    for (const { list, book, index, row } of back) {
      if (book) await changeBook(list, 'Bank expense put back', (s) => insert(s.expenses ||= [], row, index)).saved;
      else insert(list === 'costs' ? costs() : (TAX_CENTER.businessIncome ||= []), row, index);
    }
    if (back.some((r) => !r.book)) await saveTaxCenter();
    bankNow().restore(snapshot, back.length && snapshot.link ? String(snapshot.link).split(',') : []);
    return;
  }
  for (const { id, was } of l.rows || []) {
    if (was) reset(costs().find((x) => String(x.id) === String(id)), was);
    else TAX_CENTER.businessExpenses = costs().filter((x) => String(x.id) !== String(id));
  }
  for (const { id, was } of l.plans || []) reset(plans().find((x) => String(x.id) === String(id)), was);
  if (l.rows?.length) await saveTaxCenter();
  returnReviewedReceipt(l.receipt, l.files);
}
