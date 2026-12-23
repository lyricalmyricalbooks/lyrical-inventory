// What a deposit most likely is, when no sale or invoice matches it. Pure.
// A hint is only ever offered: nothing is filed until the owner says yes.

import { bankSaysTransfer } from './bank-sort.js';

const GRANT = /\b(canada council|arts council|conseil des (?:arts|lettres)|sodec|ontario creates|creative bc|canada book fund|canadian heritage|patrimoine canadien)\b/i;
const GRANT_WORD = /\bgrants?\b/i;
const INTEREST = /\b(interest (?:paid|payment|credit|earned|received)|(?:credit|deposit|savings) interest|int(?:erest)? pd|cash ?back|rebate)\b|^\s*interest\s*$/i;
const CARD_PAYMENT = /\bPAYMENT\s*[-–]?\s*(?:RECEIVED\s*[-–]?\s*)?THANK\s*YOU\b/i;
/** Words in a shop's name that don't tell it from another shop. */
const COMMON = new Set(['the', 'and', 'book', 'books', 'bookshop', 'bookstore', 'bookseller', 'booksellers', 'store', 'shop', 'gallery', 'art', 'arts', 'inc', 'ltd', 'llc', 'co', 'company', 'press', 'studio', 'cafe', 'museum', 'of', 'at', 'la', 'le', 'les']);

const textOf = line => [line?.description, line?.bankText, line?.shop].filter(Boolean).join(' ');
const words = text => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/['’]/g, '').split(/[^a-z0-9]+/).filter(Boolean);

/** The card's side of paying off a credit card: never income. */
export function isCardPaymentIn(line) {
  return line?.kindDetail === 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT' || CARD_PAYMENT.test(textOf(line));
}

/** The shops the owner's books are in, by name. */
export function storeNames(states) {
  const names = new Set();
  for (const s of Object.values(states || {})) {
    for (const st of s?.stores || []) if (st?.name) names.add(String(st.name));
  }
  return [...names];
}

/** The one shop whose name is on the deposit, or '' when none or more than one fits. */
export function storeOnDeposit(line, stores) {
  const said = new Set(words(textOf(line)));
  const hits = (stores || []).filter(name => {
    const own = words(name).filter(w => w.length > 1 && !COMMON.has(w));
    // A name made only of common words ("The Book Shop") has to be there whole.
    const need = own.some(w => w.length >= 3) ? own : words(name);
    return need.length > (need === own ? 0 : 1) && need.every(w => said.has(w));
  });
  return hits.length === 1 ? hits[0] : '';
}

const RULE_ANSWER = { business: 'other_income', personal: 'skip', transfer: 'transfer_in' };

/**
 * `sure` marks the ones that can be said yes to together with everything else.
 * @param {any} line
 * @param {{ proc?: any, rule?: any, store?: string, refundOf?: { charge: any, name: string, personal: boolean } | null, answers?: Set<string>, categories?: string[] }} known
 * @returns {{ answer: string, label: string, why: string, cat?: string, chargeId?: string, sure?: boolean } | null}
 */
export function depositHint(line, { proc = null, rule = null, store = '', refundOf = null, answers = new Set(), categories = [] } = {}) {
  const text = textOf(line);
  if (rule) {
    const answer = RULE_ANSWER[rule.as] || rule.as;
    if (answers.has(answer)) {
      const cat = answer === 'other_income' && categories.includes(rule.cat) ? rule.cat : '';
      return { answer, label: HINT_WORDS[answer] || 'Your rule', why: 'From a rule you made', sure: true, ...(cat ? { cat } : {}) };
    }
  }
  if (refundOf) {
    return refundOf.personal
      ? { answer: 'skip', label: 'Refund of something personal', why: `${refundOf.name} gave back the same amount`, sure: true }
      : { answer: 'refund', chargeId: refundOf.charge.id, label: `Refund from ${refundOf.name}`, why: 'You paid them the same amount before. Saying yes clears both', sure: true };
  }
  if (proc?.processor === 'stripe') return { answer: 'payout', label: 'Stripe payout', why: 'Your card sales are in your books already, so this isn’t counted twice' };
  if (proc && proc.processor !== 'interac') return { answer: 'payout', label: proc.label, why: 'Money from sales, not counted twice' };
  if (store) return { answer: 'consignment', label: `Payment from ${store}`, why: 'One of the shops that sells your books' };
  if (GRANT.test(text) || (!proc && GRANT_WORD.test(text))) return { answer: 'other_income', cat: 'Grant / Funding', label: 'Grant', why: 'Goes to your Tax Centre as Grant / Funding' };
  if (!proc && INTEREST.test(text)) return { answer: 'other_income', cat: 'Interest & Bank Rebates', label: 'Interest or cash back', why: 'Goes to your Tax Centre as other income', sure: true };
  if (!proc && /\bTRANSFER FROM\b|\bTFR[- ]?(?:FROM|FR)\b/i.test(text) && bankSaysTransfer(line)) return { answer: 'transfer_in', label: 'Transfer between your accounts', why: 'Not counted as income', sure: true };
  return null;
}

const HINT_WORDS = {
  payout: 'Sales payout', consignment: 'Consignment payment', debt_repayment: 'Author repaid you',
  other_income: 'Other income', refund: 'Refund', transfer_in: 'Transfer between your accounts',
  owner_contrib: 'Your own money put in', skip: 'Personal',
};
