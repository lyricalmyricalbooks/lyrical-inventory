// What a yes to one bank line writes down, whether the owner pressed it or the app did it by itself.
import { matchedIds } from '../lib/bank-deposits.js';
import { bank } from './bank-check-state.js';

/** What a yes to this line means, written down. */
export function writeYes(y, now) {
  const { id } = y;
  if (y.kind === 'author') bank.data.answers[id] = { as: 'author', books: y.books, at: now };
  else if (y.kind === 'refund') bank.data.refunds[y.charge.id] = { by: id, at: now };
  else if (y.kind === 'charge') {
    const { as, category } = y.item.suggest;
    bank.data.answers[id] = as === 'business' && category ? { as, cat: category, at: now } : { as, at: now };
  } else if (y.kind === 'match') {
    const m = y.row.bestMatch;
    bank.data.depositAnswers[id] = { value: m.answer || 'payout', at: now };
    bank.data.depositLinks[id] = { id: m.id, ids: matchedIds(m), label: m.label, pay: true, inv: true, at: now };
  } else {
    const { answer: value, cat, chargeId } = y.row.hint;
    bank.data.depositAnswers[id] = { value, at: now };
    if (value === 'other_income') bank.data.depositCats[id] = { value: cat || 'Other Business Income', at: now };
    if (chargeId) bank.data.refunds[chargeId] = { by: id, at: now };
  }
}
