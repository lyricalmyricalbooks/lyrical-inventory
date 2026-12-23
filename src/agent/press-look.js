// What a named button can be about, for lookUpRecords: a newsletter, a postage label, something an author sent in and an
// order still to be posted. The AI is shown what each one is and never a reader's name, email or address. Pure.
import { parseSubmissionData } from '../lib/submissions.js';
import { isReceiptAddition } from '../lib/expense-receipts.js';
import { refundCarrier, refundState } from '../lib/carriers/label-refunds.js';
import { postageExpenseKey } from '../lib/postage-matching.js';
import { words } from './change-words.js';
import { STEP_KINDS } from './steps/index.js';

export const PRESS_FIELDS = {
  newsletter: ['subject', 'body', 'segment', 'status'],
  label: ['ref', 'amount', 'currency', 'date', 'shippingOrderNumber'],
  author_entry: ['data'],
  order_to_ship: ['orderNumber'],
  ...Object.fromEntries(Object.entries(STEP_KINDS).map(([kind, k]) => [kind, k.fields])),
};
/** Who a newsletter can go to, by the name the AI uses, the app's own and the card's words. */
export const GROUPS = {
  mailing_list: ['all-curated', 'Your mailing list'], repeat_buyers: ['repeat', 'Readers who bought twice or more'],
  big_spenders: ['high-spend', 'Your biggest buyers'], all_buyers: ['all-discovered', 'Everyone who has bought from you'],
};
export const groupOf = (segment) => Object.keys(GROUPS).find((g) => GROUPS[g][0] === segment) || '';
export const CARRIERS = { shippo: 'Shippo', canadapost: 'Canada Post', chitchats: 'Chit Chats' };
const REFUNDS = { none: 'not asked for', requested: 'asked for, not back yet', refunded: 'back' };

export function pressRecords(kind, ctx) {
  if (STEP_KINDS[kind]) { const facts = ctx.steps?.[STEP_KINDS[kind].area]; return facts ? STEP_KINDS[kind].records(facts, ctx) : []; }
  const now = ctx.press || {};
  if (kind === 'newsletter') return (now.newsletters || []).filter(Boolean).map((rec) => ({ id: `newsletter::${rec.id}`, bookId: '', rec }));
  if (kind === 'label') return (ctx.taxCenter?.businessExpenses || []).filter((e) => e && refundCarrier(e) && Number(e.amount) > 0).map((rec) => ({ id: `label::${postageExpenseKey(rec)}`, bookId: '', rec }));
  if (kind === 'order_to_ship') return (now.toShip || []).map((r) => ({ id: `order_to_ship:${r.bookId}:${r.orderNumber}`, bookId: r.bookId, rec: { orderNumber: r.orderNumber, date: String(r.entry?.date || '').slice(0, 10), copies: r.entry?.qty, website: !!r.website } }));
  if (kind !== 'author_entry') return [];
  return Object.entries(now.submissions || {}).flatMap(([bookId, sent]) => ['sales', 'expenses'].flatMap((type) => Object.entries(sent?.[type] || {}).flatMap(([key, sub]) => {
    const row = parseSubmissionData(sub?.data);
    return row && ctx.books?.[bookId] ? [{ id: `author_entry:${bookId}:${type}:${key}`, bookId, rec: { ...row, data: sub.data, type, key, date: String(row.date || '').slice(0, 10) } }] : [];
  })));
}
export const sentIn = (rec) => (rec.type === 'sales' ? 'a sale' : isReceiptAddition(rec) ? 'a receipt for a cost' : 'a cost');

export function pressSeen(kind, id, rec, ctx, bookId) {
  if (STEP_KINDS[kind]) return STEP_KINDS[kind].seen(id, rec, ctx, bookId);
  const book = ctx.books?.[bookId]?.title;
  if (kind === 'newsletter') return { id, subject: words(rec.subject, 120), stands: rec.status === 'sent' ? 'sent' : 'a draft', date: rec.sentAt || rec.createdAt, group: groupOf(rec.segment) || 'one reader', ...(rec.stats ? { sentTo: rec.stats.success } : {}), starts: words(rec.body, 160) };
  if (kind === 'label') return { id, date: rec.date, carrier: CARRIERS[refundCarrier(rec)], order: rec.shippingOrderNumber || 'not known', amount: rec.amount, currency: rec.currency || 'CAD', refund: REFUNDS[refundState(rec, ctx.taxCenter.businessExpenses)] };
  if (kind === 'order_to_ship') return { id, order: rec.orderNumber, book, date: rec.date, copies: rec.copies, ...(rec.website ? { sentFrom: 'the website' } : {}) };
  return { id, book, author: ctx.books?.[bookId]?.author, what: sentIn(rec), date: rec.date, ...(rec.type === 'sales' ? { copies: rec.qty, each: rec.price } : { for: words(rec.desc, 90), amount: rec.origAmount ?? rec.amount, currency: rec.origCurrency || rec.currency }) };
}
