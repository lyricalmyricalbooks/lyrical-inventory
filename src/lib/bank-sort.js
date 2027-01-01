// Sorting bank charges the way bookkeeping apps do.
//
// Every charge (money out) leaves "To review" in one of four ways: it matches
// a receipt already filed, it is a business cost with no receipt, it is money
// moving between the publisher's own accounts, or it is personal. The first two
// land in "Done", the last two in "Set aside". Nothing is ever deleted, and any
// charge can be moved back.
//
// Who decides, strongest first:
//   1. the publisher's own answer on that charge
//   2. a receipt that matches it (bank-match.js)
//   3. what the publisher said about that e-transfer recipient before
//   4. the publisher's bank rules that are set to file by themselves
//   5. money that left one connected account and arrived in another
//   6. the bank's own label ("transfer", "credit card payment")
// A bank rule that only suggests, or a Sorting rule's category, pre-selects an
// answer in "To review" but files nothing.
//
// Answers, remembered recipients and rules carry the time they were made, so
// two devices that each made changes keep both (mergeBankData). Pure.

import { matchBankLines, mergeLines, shopWords } from './bank-match.js';
import { textSimilarity } from './receipt-match.js';
import { normalizeRuleText, ruleMatches, RULE_MIN_LENGTH } from './expense-rules.js';
import { bankSubscriptionMatch } from './bank-recurring.js';
import { bankCopies, nearReceipt, mergeGone, appCostFor, costsWorthALook } from './bank-ledger.js';
import { findMatchingBankRule, isEnterpriseBankRule, computeRuleSplit } from './bank-rules.js';

export const BANK_ANSWERS = ['business', 'personal', 'transfer'];

const cents = value => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 100) : null);
const time = entry => (entry && Number.isFinite(Number(entry.at)) ? Number(entry.at) : 0);
const textOf = line => [line?.description, line?.bankText].filter(Boolean).join(' ');

function daysApart(a, b) {
  const x = Date.parse(`${String(a || '').slice(0, 10)}T00:00:00Z`);
  const y = Date.parse(`${String(b || '').slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(x) && Number.isFinite(y) ? Math.abs(Math.round((y - x) / 86400000)) : Infinity;
}

// ── Kinds of charge ─────────────────────────────────────────────────────────
/** Answers a charge can be given by hand. 'cash': money moved to the cash box. 'split': part business. */
export const HAND_ANSWERS = ['business', 'personal', 'transfer', 'cash', 'split'];

/** Cash taken out at a machine or counter. */
export function isCashWithdrawal(line) {
  if (!line || !(line.amount > 0)) return false;
  if (/WITHDRAWAL|ATM/.test(String(line.kindDetail || ''))) return true;
  return /\b(?:ATM|ABM)\b|\bW\/D\b|\bCASH (?:WITHDRAWAL|ADVANCE)\b|\bWITHDRAWAL\b/i.test(textOf(line));
}

const ETRANSFER = /\b(?:e-?tfr|e-?transfer|interac)\b/i;

/** An Interac e-transfer sent to someone: could be personal or paying an author. */
export function isEtransferOut(line) {
  return !!line && line.amount > 0 && ETRANSFER.test(textOf(line));
}

/**
 * Who an e-transfer went to, as a key the app can remember: the bank's masked
 * code ("***dMb" → "etfr:***dMb") or the name it printed. '' when there is none.
 */
export function etransferRecipient(line) {
  if (!isEtransferOut(line)) return '';
  const text = textOf(line);
  const masked = text.match(/\*{2,}\s*([A-Za-z0-9]{2,20})/);
  if (masked) return `etfr:***${masked[1]}`;
  const name = normalizeRuleText(text.replace(ETRANSFER, ' '))
    .replace(/\b(?:send|sent|to|fee|e|tfr|transfer|interac|request|autodeposit)\b/g, ' ')
    .replace(/\b\d+\b/g, ' ').replace(/\s+/g, ' ').trim();
  return name.length >= RULE_MIN_LENGTH ? `etfr:${name.slice(0, 60)}` : '';
}

/** How the screen names a recipient: "***dMb" or "john smith". */
export function recipientLabel(key) {
  return String(key || '').replace(/^etfr:/, '');
}

const TRANSFER_WORDS = [
  /\bTFR[- ]?(?:TO|FR|FROM)\b/i,             // TD: "TFR-TO C/C", "TFR-FR 1234"
  /\bTRANSFER (?:TO|FROM)\b/i,
  /\bPAYMENT\s*[-–]?\s*THANK\s*YOU\b/i,       // the card side of a card payment
  /\bCREDIT CARD PAYMENT\b/i,
  /\bVISA\b.*\b(?:PYMT|PAYMENT)\b|\b(?:PYMT|PAYMENT)\b.*\bVISA\b/i,
  /\bMASTERCARD\b.*\b(?:PYMT|PAYMENT)\b|\b(?:PYMT|PAYMENT)\b.*\bMASTERCARD\b/i,
];

/**
 * Whether the bank itself says this is money moving between accounts: Plaid's
 * label, or the wording banks use. Cash withdrawals and e-transfers to people
 * are not counted: either could be a business cost.
 */
export function bankSaysTransfer(line) {
  if (!line || isEtransferOut(line)) return false;
  const detail = String(line.kindDetail || '');
  if (/WITHDRAWAL|ATM/.test(detail)) return false;
  if (line.kind === 'TRANSFER_OUT' || line.kind === 'TRANSFER_IN') return true;
  if (detail === 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT') return true;
  const text = textOf(line);
  return TRANSFER_WORDS.some(re => re.test(text));
}

/**
 * Charges whose money arrived in another of the publisher's accounts: the same
 * amount out of one account and into a different one within four days. Needs
 * two accounts the app can tell apart (Plaid's account, or two statement files).
 * Returns a Set of the money-out line ids.
 */
export function transferPairMap(lines, maxDays = 4) {
  // The account's own name before the bank it is at: a card and a chequing account
  // at one bank share a source, and money between them is still a transfer.
  const where = line => line.accountId || line.account || line.source || '';
  const ins = (lines || []).filter(l => l && !l.isCopy && l.amount < 0 && where(l));
  const used = new Set();
  const outToIn = new Map();
  const inToOut = new Map();
  const outs = (lines || []).filter(l => l && !l.isCopy && l.amount > 0 && where(l) && !isEtransferOut(l))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  for (const line of outs) {
    const want = cents(line.amount);
    let best = null, bestGap = Infinity;
    for (const other of ins) {
      if (used.has(other.id) || where(other) === where(line) || cents(-other.amount) !== want) continue;
      if ((other.currency || 'CAD') !== (line.currency || 'CAD')) continue;
      const gap = daysApart(line.date, other.date);
      if (gap <= maxDays && gap < bestGap) { best = other; bestGap = gap; }
    }
    if (best) {
      used.add(best.id);
      outToIn.set(line.id, best.id);
      inToOut.set(best.id, line.id);
    }
  }
  return { outToIn, inToOut };
}

export function transferPairs(lines, maxDays = 4) {
  return new Set(transferPairMap(lines, maxDays).outToIn.keys());
}

// ── Bank rules ──────────────────────────────────────────────────────────────
/** Live rules: words of two letters or more, a known answer, not removed. */
export function cleanBankRules(rules) {
  if (!Array.isArray(rules)) return [];
  return rules.filter(r => r && typeof r === 'object' && r.id != null && !r.removed
    && normalizeRuleText(r.match).length >= RULE_MIN_LENGTH && BANK_ANSWERS.includes(r.as));
}

/** The rule for a charge, or null. Enterprise rules run in priority order; legacy rules pick longest words then oldest. */
export function findBankRule(rules, line) {
  const active = (Array.isArray(rules) ? rules : []).filter(r => r && typeof r === 'object' && r.id != null && !r.removed && r.enabled !== false);
  if (active.some(r => isEnterpriseBankRule(r))) {
    return findMatchingBankRule(active, line, { direction: 'out' });
  }
  let best = null, bestLen = 0;
  for (const rule of cleanBankRules(active)) {
    if (!(ruleMatches(rule, line?.description) || ruleMatches(rule, line?.bankText))) continue;
    const len = normalizeRuleText(rule.match).length;
    if (len > bestLen) { best = rule; bestLen = len; }
  }
  return best;
}

/** Add a rule, or re-point the one with the same words. Returns {rules, rule} or {error}. */
export function addBankRule(rules, input, /** @type {{ id?: any, now?: any }} */ { id, now = Date.now() } = {}) {
  const match = String(input?.match ?? '').trim().replace(/\s+/g, ' ').slice(0, 80);
  if (normalizeRuleText(match).length < RULE_MIN_LENGTH) return { error: 'A rule needs a shop name or word of at least two letters.' };
  if (!BANK_ANSWERS.includes(input?.as)) return { error: 'Pick what the rule should file these charges as.' };
  const list = Array.isArray(rules) ? rules.filter(r => r && r.id != null) : [];
  const key = normalizeRuleText(match);
  const existing = list.find(r => normalizeRuleText(r.match) === key);
  // A business rule can also say which category the cost goes under.
  const cat = input.as === 'business' ? String(input.cat || '').trim().slice(0, 60) : '';
  const rule = existing
    ? { ...existing, match, as: input.as, auto: input.auto !== false, removed: false, cat, at: now }
    : { id: id || `bank-rule-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`, match, as: input.as, auto: input.auto !== false, ...(cat ? { cat } : {}), at: now };
  return { rules: existing ? list.map(r => (r === existing ? rule : r)) : [...list, rule], rule };
}

/** Change one rule (removed, auto…), stamping the time so the change syncs. */
export function changeBankRule(rules, id, change, now = Date.now()) {
  return (Array.isArray(rules) ? rules : []).map(r => (r && String(r.id) === String(id) ? { ...r, ...change, at: now } : r));
}

// ── Sorting ─────────────────────────────────────────────────────────────────
/** The answer given on a charge: 'business' | 'personal' | 'transfer' | 'cash' | 'split' | 'subscription' | 'review' | ''. */
export function answerOf(answers, id) {
  const entry = answers?.[id];
  return entry && typeof entry.as === 'string' ? entry.as : '';
}

/**
 * Sort the charges in a period into the three piles.
 *
 * @param {object} input
 * @param {Array} input.lines        every line held (money in too: it pairs transfers)
 * @param {Array} input.expenses     filed receipts
 * @param {object} [input.links]     line id → receipt id | 'none' | 'nomatch'
 * @param {object} [input.answers]   line id → {as, at}
 * @param {object} [input.who]       recipient key → {as, at}
 * @param {Array}  [input.rules]     bank rules
 * @param {Array}  [input.subscriptions]  the Tax Centre's recurring subscriptions
 * @param {string} [input.from] [input.to]  ISO days
 * @param {(line) => string} [input.category]  the Sorting rule's category for a charge
 * @returns {{review, confirm, done, aside, unmatched}}
 *   review:  [{line, suggest?: {as, by, rule?, category?}, recipient?, cash?, bill?}]
 *            bill: the subscription charge this may pay for (bank-recurring.js)
 *   confirm: [{line, expense, why, subscription?, near?}]   receipts that may match, to confirm
 *            near: found by the wider look (bank-ledger.js nearReceipt)
 *   done:    [{line, as: 'receipt'|'business'|'subscription', by, expense?, why?, category?, split?, amount?, subId?, sub?, period?}]
 *   aside:   [{line, as: 'personal'|'transfer'|'cash'|'none'|'copy'|'refunded', by, rule?, recipient?, of?, refund?}]
 *            copy: the same charge as line `of`, held twice (bank-ledger.js)
 *            refunded: the shop gave the money back (`refund` is the money-in line)
 *   A receipt match can also be `combo` (one charge, several receipts in
 *   `expenses`) or `part` (one of the charges that paid one receipt).
 *
 * Optional inputs from the smarter bank check (bank-brain.js, bank-combine.js):
 *   guess(line, rule) → a suggestion {as, category, level, by, why} for a charge in review
 *   combos {lineId: {ids:[expenseId…]}}, parts {lineId: {of: expenseId}},
 *   refunds {chargeId: {by: refundLineId} | {no: refundLineId}}
 *   by: 'you' | 'match' | 'recipient' | 'rule' | 'pair' | 'bank' | 'copy'
 */
export function sortCharges(/** @type {{ lines?: any[], expenses?: any[], links?: Record<string, any>, answers?: Record<string, any>, who?: Record<string, any>, rules?: any[], subscriptions?: any[], splits?: Record<string, any>, from?: string, to?: string, category?: (...args: any[]) => any, guess?: any, combos?: Record<string, any>, parts?: Record<string, any>, refunds?: Record<string, any> }} */ { lines = [], expenses = [], links = {}, answers = {}, who = {}, rules = [], subscriptions = [], splits = {}, from = '', to = '', category = () => '', guess = null, combos = {}, parts = {}, refunds = {} } = {}) {
  const all = Array.isArray(lines) ? lines : [];
  const inRange = all.filter(l => l && l.amount > 0 && (!from || l.date >= from) && (!to || l.date <= to));
  const pairs = transferPairs(all);
  // The same charge held twice (a statement file and the connected bank) counts once.
  const copies = bankCopies(all, { answers, links });
  const pool = (Array.isArray(expenses) ? expenses : []).filter(e => e && !e.deleted && !e.voided);
  const allById = new Map(pool.map(e => [String(e.id), e]));
  const byId = new Map(allById);   // what is still free to match a receipt
  // A business charge filed into the ledger is linked to its expense; the
  // `filed` flag says a link was made, so a row the publisher later deleted
  // from the ledger is not filed again.
  const business = (line, extra) => {
    const link = links[line.id];
    const expense = link && link !== 'none' && link !== 'nomatch' ? allById.get(String(link)) : null;
    // The category: the ledger row's (it may have been changed there), the one
    // picked with the answer, the rule's, else the best guess for the shop.
    const picked = answers?.[line.id] && typeof answers[line.id] === 'object' ? answers[line.id].cat : '';
    return { line, as: 'business', ...extra, category: extra?.category || expense?.cat || picked || extra?.rule?.cat || category(line), expense: expense || undefined, filed: !!expense || !!(link && link !== 'none' && link !== 'nomatch') };
  };
  const subsById = new Map((Array.isArray(subscriptions) ? subscriptions : []).filter(s => s && s.id).map(s => [String(s.id), s]));
  // A charge kept as a subscription's proof: the subscription's own ledger
  // line for that period, once the bank screen has linked it.
  const kept = (line, subId, extra) => {
    const link = links[line.id];
    const row = link && link !== 'none' && link !== 'nomatch' ? allById.get(String(link)) : null;
    const expense = row && row.recurringId && String(row.recurringId) === String(subId) ? row : undefined;
    return { line, as: 'subscription', ...extra, subId: String(subId || ''), sub: subsById.get(String(subId)) || null, expense, period: expense?.recurringPeriod || extra?.period || '' };
  };
  const paidPeriods = new Set();   // 'subId:period' already paid by a charge
  const review = [], done = [], aside = [];
  const matchable = [];
  for (const line of all) {
    const as = answerOf(answers, line.id);
    if (!['business', 'split', 'multi_split', 'subscription'].includes(as)) continue;
    const link = links[line.id];
    if (link && byId.has(String(link))) {
      const row = byId.get(String(link));
      if (as === 'subscription' && row?.recurringId) paidPeriods.add(`${row.recurringId}:${row.recurringPeriod}`);
      byId.delete(String(link));   // not offered to another charge
    }
  }
  // Matches the publisher confirmed past one charge = one receipt.
  const comboFor = id => {
    const ids = Array.isArray(combos?.[id]?.ids) ? combos[id].ids.map(String) : [];
    return ids.length >= 2 && ids.every(x => allById.has(x)) ? ids : null;
  };
  const partOf = id => (parts?.[id]?.of != null && allById.has(String(parts[id].of)) ? String(parts[id].of) : null);
  const linesById = new Map(all.map(l => [l.id, l]));
  for (const line of all) {
    for (const x of comboFor(line.id) || []) byId.delete(x);
    const p = partOf(line.id);
    if (p) byId.delete(p);
  }
  sortAnswered({ links, answers, splits, refunds, inRange, copies, allById, byId, business, subsById, kept, paidPeriods, done, aside, matchable, comboFor, partOf, linesById });
  // A subscription's own ledger lines are matched by billing period below
  // (bankSubscriptionMatch), not as receipts by day: unless a charge was
  // already linked to one by hand.
  const linkedIds = new Set(Object.values(links || {}).map(String));
  const receiptPool = [...byId.values()].filter(e => !(e.recurringId && subsById.has(String(e.recurringId)) && !linkedIds.has(String(e.id))));
  const matched = matchBankLines(matchable, receiptPool, { links });
  const confirm = [];
  for (const m of matched.matched) {
    if (m.sure) done.push({ line: m.line, as: 'receipt', by: 'match', expense: m.expense, why: m.why });
    else confirm.push({ line: m.line, expense: m.expense, why: m.why });
  }
  const placed = new Set([...matched.matched.map(m => m.line.id), ...matched.missing.map(l => l.id)]);
  // Lines the old screen marked "Not needed" (links 'none'): matchBankLines
  // leaves them out of both lists.
  for (const line of matchable) if (!placed.has(line.id)) aside.push({ line, as: 'none', by: 'you' });

  // Expenses still free after matching: a subscription the Tax Centre posted by
  // itself may be the same charge at a slightly different amount.
  const taken = new Set(matched.matched.map(m => String(m.expense.id)));
  for (const [id] of byId) if (taken.has(id)) byId.delete(id);

  const pending = [];
  for (const line of matched.missing) {
    const held = answerOf(answers, line.id) === 'review';
    const recipient = etransferRecipient(line);
    const rule = findBankRule(rules, line);
    let auto = null;
    if (!held) {
      const remembered = recipient && answerOf(who, recipient);
      if (BANK_ANSWERS.includes(remembered)) auto = { as: remembered, by: 'recipient', recipient };
      else if (rule && rule.auto) auto = { as: rule.as, by: 'rule', rule };
      else if (pairs.has(line.id)) auto = { as: 'transfer', by: 'pair' };
      else if (bankSaysTransfer(line)) auto = { as: 'transfer', by: 'bank' };
    }
    pending.push({ line, held, recipient, rule, auto });
  }
  // Subscription bills, oldest charge first so each takes its own period.
  const bills = new Map();
  matchSubscriptions({ links, pool, byId, subsById, paidPeriods, pending, bills });
  // The costs around each charge that no other charge has taken yet.
  const worthALook = costsWorthALook([...byId.values()]);
  const freeAround = line => worthALook(line).filter(e => byId.has(String(e.id)));
  sortPending({ links, category, guess, byId, business, subsById, kept, review, done, aside, confirm, pending, bills, freeAround });
  const newest = (a, b) => (a.line.date < b.line.date ? 1 : a.line.date > b.line.date ? -1 : 0);
  // Subscription charges no bank charge paid still show as "no charge found".
  const billed = new Set([...bills.values()].filter(b => b.line).map(b => String(b.line.id)));
  const unpaid = [...byId.values()].filter(e => e.recurringId && subsById.has(String(e.recurringId)) && !linkedIds.has(String(e.id)) && !billed.has(String(e.id))
    && (!from || String(e.date || '') >= from) && (!to || String(e.date || '') <= to));
  return { review: review.sort(newest), confirm: confirm.sort(newest), done: done.sort(newest), aside: aside.sort(newest), unmatched: [...matched.unmatched, ...unpaid] };
}

/** The charges that already have an answer. */
function sortAnswered({ links, answers, splits, refunds, inRange, copies, allById, byId, business, subsById, kept, paidPeriods, done, aside, matchable, comboFor, partOf, linesById }) {
  for (const line of inRange) {
    const as = answerOf(answers, line.id);
    if (copies.has(line.id)) { aside.push({ line, as: 'copy', by: 'copy', of: copies.get(line.id) }); continue; }
    const refundId = refunds?.[line.id]?.by;
    if (refundId && linesById.has(refundId)) { aside.push({ line, as: 'refunded', by: 'you', refund: linesById.get(refundId) }); continue; }
    const combo = comboFor(line.id);
    if (combo) {
      const list = combo.map(x => allById.get(x));
      done.push({ line, as: 'receipt', by: 'you', combo: true, expense: list[0], expenses: list, why: `${list.length} receipts that add up to this charge` });
      continue;
    }
    const part = partOf(line.id);
    if (part) {
      done.push({ line, as: 'receipt', by: 'you', part: true, expense: allById.get(part), why: 'Part of this receipt, paid in more than one charge' });
      continue;
    }
    if (as === 'personal' || as === 'transfer' || as === 'cash' || as === 'author') { aside.push({ line, as, by: 'you' }); continue; }
    if (as === 'subscription') { done.push(kept(line, answers[line.id]?.subId, { by: 'you' })); continue; }

    const splitRec = splits?.[line.id];
    const validSplitRows = Array.isArray(splitRec?.rows) ? splitRec.rows.filter(r => r && Number(r.amount) > 0) : [];
    if (validSplitRows.length >= 2 && (as === 'business' || as === 'multi_split' || !as)) {
      done.push(business(line, {
        by: 'you',
        multiSplit: true,
        splitRows: validSplitRows,
        category: `${validSplitRows.length} splits`,
      }));
      continue;
    }

    if (as === 'business') done.push(business(line, { by: 'you' }));
    else if (as === 'split') {
      const partAmt = Number(answers[line.id]?.amount);
      if (partAmt > 0 && partAmt < line.amount) done.push(business(line, { by: 'you', split: true, amount: Math.round(partAmt * 100) / 100 }));
      else matchable.push(line);
    } else {
      const hasAnswerEntry = Object.prototype.hasOwnProperty.call(answers || {}, line.id);
      const link = !as && !hasAnswerEntry ? links[line.id] : '';
      const linkedRow = link && link !== 'none' && link !== 'nomatch' ? allById.get(String(link)) : null;
      if (linkedRow && linkedRow.recurringId && subsById.has(String(linkedRow.recurringId)) && linkedRow.bankLine === line.id) {
        if (linkedRow.recurringPeriod) paidPeriods.add(`${linkedRow.recurringId}:${linkedRow.recurringPeriod}`);
        byId.delete(String(linkedRow.id));
        done.push(kept(line, linkedRow.recurringId, { by: 'match' }));
      } else {
        matchable.push(line);
      }
    }
  }
}

/** Charges that look like a subscription that is already tracked. */
function matchSubscriptions({ links, pool, byId, subsById, paidPeriods, pending, bills }) {
  if (subsById.size) {
    for (const p of [...pending].sort((a, b) => (a.line.date < b.line.date ? -1 : a.line.date > b.line.date ? 1 : 0))) {
      // A personal or transfer answer from a rule or a recipient still wins: only
      // a business cost can be a subscription's.
      if (links[p.line.id] === 'nomatch' || (p.auto && p.auto.as !== 'business')) continue;
      const bill = bankSubscriptionMatch(p.line, [...subsById.values()], pool, { taken: paidPeriods });
      if (!bill) continue;
      paidPeriods.add(`${bill.sub.id}:${bill.period}`);
      if (bill.line) byId.delete(String(bill.line.id));
      bills.set(p.line.id, bill);
    }
  }
}

/** What is left: a rule, a likely match, or a question. */
function sortPending({ links, category, guess, byId, business, subsById, kept, review, done, aside, confirm, pending, bills, freeAround }) {
  for (const { line, held, recipient, rule, auto } of pending) {
    const bill = bills.get(line.id);
    if (bill) {
      // The shop this subscription was linked to before, at about its price:
      // kept as proof without asking. Anything else is offered, never filed.
      if (bill.auto && !held) done.push(kept(line, bill.sub.id, { by: 'match', period: bill.period }));
      else review.push({ line, bill });
      continue;
    }
    const mayBeFiled = links[line.id] !== 'nomatch' && (!auto || auto.as === 'business');
    const around = mayBeFiled ? freeAround(line) : [];
    const sub = mayBeFiled ? subscriptionFor(line, around) : null;
    if (sub) { byId.delete(String(sub.id)); confirm.push({ line, expense: sub, why: 'Your subscription in the ledger, at a slightly different amount', subscription: true }); continue; }
    // Before anything is filed as a new cost, look wider for one already in
    // the ledger (a bill entered weeks before it was paid, a tip, another
    // currency): ask, rather than file a second copy.
    if (mayBeFiled) {
      // A label the app bought and recorded itself is the receipt, even when
      // the card added its foreign-transaction fee or billed a few together.
      const own = appCostFor(line, around);
      if (own) {
        for (const row of own.rows) byId.delete(String(row.id));
        done.push({ line, as: 'receipt', by: 'match', expense: own.rows[0], rows: own.rows, why: own.why });
        continue;
      }
      const near = nearReceipt(line, around.filter(e => !(e.recurringId && subsById.has(String(e.recurringId)))));
      if (near) { byId.delete(String(near.expense.id)); confirm.push({ line, expense: near.expense, why: near.why, near: true }); continue; }
    }
    if (auto?.as === 'business') {
      const tpl = Array.isArray(auto.rule?.splitTemplate) && auto.rule.splitTemplate.length
        ? computeRuleSplit(line.amount, auto.rule.splitTemplate).rows
        : null;
      done.push(business(line, {
        by: auto.by,
        rule: auto.rule,
        recipient: auto.recipient,
        ...(tpl?.length ? { multiSplit: true, splitRows: tpl, category: `${tpl.length} splits` } : {}),
      }));
      continue;
    }
    if (auto) { aside.push({ line, ...auto }); continue; }
    const item = { line };
    if (held) item.hold = true;   // moved back by the publisher: asked, never filed in a batch
    if (recipient) item.recipient = recipient;
    if (isCashWithdrawal(line)) item.cash = true;
    const smart = typeof guess === 'function' && !item.cash ? guess(line, rule) : null;
    if (smart) item.suggest = smart;
    else if (rule) item.suggest = { as: rule.as, by: 'rule', rule };
    else if (typeof guess !== 'function') {
      const cat = category(line);
      if (cat) item.suggest = { as: 'business', by: 'sorting', category: cat };
    }
    review.push(item);
  }
}

/**
 * A subscription charge the Tax Centre posted by itself that this bank charge
 * pays: same shop, within a week, the amount within a few dollars or 15% (tax
 * and exchange rates move it). Null when there is none.
 */
export function subscriptionFor(line, free) {
  const words = shopWords(line.description);
  if (!words) return null;
  let best = null, bestScore = 0;
  for (const e of free.values()) {
    if (!e || !e.recurringId) continue;
    const x = Date.parse(`${String(e.date || '').slice(0, 10)}T00:00:00Z`), y = Date.parse(`${line.date}T00:00:00Z`);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const gap = Math.round((y - x) / 86400000);
    if (gap < -3 || gap > 7) continue;
    const name = textSimilarity(words, shopWords(e.vendor || e.desc || ''));
    if (name < 0.5) continue;
    const amount = Number(e.amount);
    const sameCurrency = !e.currency || e.currency === line.currency;
    if (sameCurrency && !(Math.abs(amount - line.amount) <= Math.max(2, line.amount * 0.15))) continue;
    const score = name * 10 - Math.abs(gap);
    if (score > bestScore) { best = e; bestScore = score; }
  }
  return best;
}

/**
 * Review items gathered by shop (or e-transfer recipient), so one answer covers
 * "Chipotle, 9 charges". Groups of one stay single rows. Order follows the
 * newest charge in each group.
 */
export function groupReview(review) {
  const groups = new Map();
  for (const item of review || []) {
    const key = item.recipient || `shop:${normalizeRuleText(shopWords(item.line.description) || item.line.description)}`;
    if (!groups.has(key)) groups.set(key, { key, label: item.recipient ? recipientLabel(item.recipient) : item.line.description, items: [] });
    groups.get(key).items.push(item);
  }
  // "CHIPOTLE 1234" and "CHIPOTLE 5678" are shown as "Chipotle".
  for (const group of groups.values()) {
    const names = new Set(group.items.map(item => item.line.description));
    const words = shopWords(group.items[0].line.description);
    if (!group.items[0].recipient && names.size > 1 && words) group.label = words.replace(/\b\p{L}/gu, c => c.toUpperCase());
  }
  return [...groups.values()];
}

/**
 * Date span, total amount in cents, charge count, and primary account name for
 * a review group — independent of the order items were pushed in.
 */
export function reviewGroupMeta(group) {
  const items = Array.isArray(group?.items) ? group.items : [];
  let minDate = '';
  let maxDate = '';
  let totalCents = 0;
  let account = '';
  for (const item of items) {
    const line = item?.line || item;
    if (!line) continue;
    const d = String(line.date || '');
    if (d && (!minDate || d < minDate)) minDate = d;
    if (d && (!maxDate || d > maxDate)) maxDate = d;
    totalCents += Math.round(Math.abs(Number(line.amount) || 0) * 100);
    if (!account) account = String(line.account || line.source || '').trim();
  }
  return {
    minDate,
    maxDate,
    totalCents,
    count: items.length,
    account,
  };
}

/**
 * Sort grouped review items so date ranges, group totals, shop names, charge
 * counts, and accounts all obey the active sort order.
 */
export function sortReviewGroups(groups, sort = { col: 'date', dir: 'desc' }) {
  const col = sort?.col || 'date';
  const dir = sort?.dir || 'desc';
  const mul = dir === 'asc' ? 1 : -1;
  return (groups || [])
    .map(group => ({ group, meta: reviewGroupMeta(group) }))
    .sort((a, b) => {
      if (col === 'amount') {
        const diff = (a.meta.totalCents - b.meta.totalCents) * mul;
        if (diff !== 0) return diff;
      } else if (col === 'payee') {
        const diff = String(a.group.label || '').toLowerCase().localeCompare(String(b.group.label || '').toLowerCase()) * mul;
        if (diff !== 0) return diff;
      } else if (col === 'count') {
        const diff = (a.meta.count - b.meta.count) * mul;
        if (diff !== 0) return diff;
        const amt = b.meta.totalCents - a.meta.totalCents;
        if (amt !== 0) return amt;
      } else if (col === 'account') {
        const diff = a.meta.account.toLowerCase().localeCompare(b.meta.account.toLowerCase()) * mul;
        if (diff !== 0) return diff;
      } else {
        const da = dir === 'asc' ? a.meta.minDate : a.meta.maxDate;
        const db = dir === 'asc' ? b.meta.minDate : b.meta.maxDate;
        const diff = String(da || '').localeCompare(String(db || '')) * mul;
        if (diff !== 0) return diff;
      }
      return String(b.meta.maxDate || '').localeCompare(String(a.meta.maxDate || ''))
        || String(a.group.key || '').localeCompare(String(b.group.key || ''));
    })
    .map(({ group }) => group);
}

/**
 * Business charges whose ledger row this screen made, where a real receipt for
 * the same charge has since been filed (the Gmail finder, a scan, the form).
 * The receipt should replace the bank row so the cost is counted once. A
 * label the app bought and recorded itself (Shippo, Chit Chats, Canada Post)
 * counts as that receipt even a few percent off (the card's foreign fee), and
 * also stands in for a Business charge not filed yet (`bankExpense: null`).
 */
export function receiptsForFiled({ sorted, expenses = [], links = {} }) {
  const linked = new Set(Object.values(links || {}).map(String));
  const free = (expenses || []).filter(e => e && !e.deleted && !e.voided && !e.bankLine && !linked.has(String(e.id)));
  const worthALook = costsWorthALook(free);
  const taken = new Set();
  const take = rows => { for (const row of rows) taken.add(row); };
  const freeAround = line => worthALook(line).filter(e => !taken.has(e));
  const out = [];
  for (const item of sorted?.done || []) {
    if (item.as !== 'business' || item.split) continue;
    const ours = item.expense && item.expense.bankLine === item.line.id;
    // Not filed yet: only a label the app recorded itself stands in for it.
    if (!ours) {
      if (item.expense || item.filed) continue;
      const own = appCostFor(item.line, freeAround(item.line));
      if (own) { out.push({ line: item.line, bankExpense: null, receipt: own.rows[0], rows: own.rows, why: own.why, app: own.source }); take(own.rows); }
      continue;
    }
    const found = matchBankLines([item.line], freeAround(item.line), {}).matched.find(m => m.sure);
    if (found) { out.push({ line: item.line, bankExpense: item.expense, receipt: found.expense }); take([found.expense]); continue; }
    const own = appCostFor(item.line, freeAround(item.line));
    if (own) { out.push({ line: item.line, bankExpense: item.expense, receipt: own.rows[0], rows: own.rows, why: own.why, app: own.source }); take(own.rows); }
  }
  return out;
}

/** Business charges not yet in the expense ledger: what the bank screen files next. */
export function chargesToFile(sorted) {
  return (sorted?.done || []).filter(item => item.as === 'business' && !item.filed);
}

/** "12 to review, 40 done, 95 set aside." */
export function describeSort({ review, confirm, done, aside }) {
  const open = review.length + confirm.length;
  return `${open} to review, ${done.length} done, ${aside.length} set aside.`;
}

/**
 * Line ids that need no receipt hunt: set aside, or business answered without
 * one. The receipt finder leaves these out of its "charges with no receipt".
 */
export function settledLineIds(saved, lines = saved?.lines) {
  const sorted = sortCharges({ lines, expenses: [], links: saved?.links || {}, answers: saved?.answers || {}, who: saved?.who || {}, rules: saved?.rules || [], refunds: saved?.refunds || {} });
  return new Set([...sorted.aside, ...sorted.done].map(x => x.line.id));
}

// ── Two devices ─────────────────────────────────────────────────────────────
/** Keyed {at}-stamped entries: the later one wins, so both devices' changes stay. */
export function mergeStamped(a, b) {
  const out = { ...(a && typeof a === 'object' ? a : {}) };
  for (const [key, entry] of Object.entries(b && typeof b === 'object' ? b : {})) {
    if (!(key in out) || time(entry) > time(out[key])) out[key] = entry;
  }
  return out;
}

function mergeRules(a, b) {
  const byId = new Map();
  for (const rule of [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]) {
    if (!rule || rule.id == null) continue;
    const held = byId.get(String(rule.id));
    if (!held || time(rule) > time(held)) byId.set(String(rule.id), rule);
  }
  return [...byId.values()];
}

const objMap = value => (value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : {});

/**
 * Canonical normalizer for Bank Check state across every reader/writer
 * so no sync path ever drops Enterprise fields (`splits`, `memos`, `deposit*`,
 * `reconciliations`, `accountMeta`, `auditLog`).
 */
export function cleanBankData(saved, { maxLines = 3000 } = {}) {
  const limit = Number.isFinite(Number(maxLines)) && Number(maxLines) > 0 ? Number(maxLines) : 3000;
  return {
    lines: Array.isArray(saved?.lines) ? saved.lines.slice(0, limit) : [],
    links: objMap(saved?.links),
    linkTimes: objMap(saved?.linkTimes),
    answers: objMap(saved?.answers),
    who: objMap(saved?.who),
    rules: Array.isArray(saved?.rules) ? saved.rules.slice(0, 500) : [],
    cursors: objMap(saved?.cursors),
    gone: objMap(saved?.gone),
    ai: objMap(saved?.ai),
    combos: objMap(saved?.combos),
    parts: objMap(saved?.parts),
    refunds: objMap(saved?.refunds),
    recon: objMap(saved?.recon),
    prefs: objMap(saved?.prefs),
    auto: objMap(saved?.auto),
    splits: objMap(saved?.splits),
    memos: objMap(saved?.memos),
    depositAnswers: objMap(saved?.depositAnswers),
    depositLinks: objMap(saved?.depositLinks),
    depositCats: objMap(saved?.depositCats),
    shopPaid: objMap(saved?.shopPaid),
    noReceipt: objMap(saved?.noReceipt),
    reconciliations: objMap(saved?.reconciliations),
    accountMeta: objMap(saved?.accountMeta),
    auditLog: Array.isArray(saved?.auditLog) ? saved.auditLog.slice(0, 500) : [],
  };
}

/**
 * The saved copy and this device's copy, put together. Answers, remembered
 * recipients, rules and receipt links each keep whichever change was made last;
 * an old link with no time keeps the saved copy's choice, as before.
 */
export function mergeBankData(saved, local) {
  const s = saved || {}, l = local || {};
  const links = {}, linkTimes = { ...(s.linkTimes || {}) };
  const sl = s.links || {}, ll = l.links || {};
  for (const [id, at] of Object.entries(l.linkTimes || {})) if (!(Number(linkTimes[id]) >= Number(at))) linkTimes[id] = at;
  for (const id of new Set([...Object.keys(sl), ...Object.keys(ll), ...Object.keys(linkTimes)])) {
    const localWins = Number(l.linkTimes?.[id] || 0) > Number(s.linkTimes?.[id] || 0);
    const value = localWins ? ll[id] : (id in sl || s.linkTimes?.[id] ? sl[id] : ll[id]);
    if (value !== undefined) links[id] = value;
  }
  // A charge either device saw the bank take back stays gone.
  const gone = mergeGone(s.gone, l.gone);
  return {
    lines: mergeLines(Array.isArray(s.lines) ? s.lines : [], Array.isArray(l.lines) ? l.lines : []).filter(line => !(line && line.id in gone)),
    gone,
    links, linkTimes,
    answers: mergeStamped(s.answers, l.answers),
    // The smarter bank check's own keeps: AI guesses, confirmed combined and
    // part matches, refunds, month checks and the always-ask amount.
    ai: mergeStamped(s.ai, l.ai),
    combos: mergeStamped(s.combos, l.combos),
    parts: mergeStamped(s.parts, l.parts),
    refunds: mergeStamped(s.refunds, l.refunds),
    recon: mergeStamped(s.recon, l.recon),
    prefs: mergeStamped(s.prefs, l.prefs),
    // What the app did by itself, or would have done, line by line (lib/bank-auto.js).
    auto: mergeStamped(s.auto, l.auto),
    who: mergeStamped(s.who, l.who),
    rules: mergeEnterpriseRuleArrays(mergeRules(s.rules, l.rules), s.rules, l.rules),
    cursors: { ...(l.cursors || {}), ...(s.cursors || {}) },
    splits: mergeStamped(s.splits, l.splits),
    memos: mergeStamped(s.memos, l.memos),
    depositAnswers: mergeStamped(s.depositAnswers, l.depositAnswers),
    depositLinks: mergeStamped(s.depositLinks, l.depositLinks),
    depositCats: mergeStamped(s.depositCats, l.depositCats),
    // Consignment sales a shop's payment marked paid, and costs that have no receipt to find.
    shopPaid: mergeStamped(s.shopPaid, l.shopPaid),
    noReceipt: mergeStamped(s.noReceipt, l.noReceipt),
    reconciliations: mergeStamped(s.reconciliations, l.reconciliations),
    accountMeta: mergeStamped(s.accountMeta, l.accountMeta),
    auditLog: mergeAuditArrays(s.auditLog, l.auditLog),
  };
}

function mergeEnterpriseRuleArrays(mergedLegacy, savedRules, localRules) {
  const byId = new Map();
  for (const r of mergedLegacy || []) {
    if (r && r.id != null) byId.set(String(r.id), r);
  }
  const consider = (r) => {
    if (!r || typeof r !== 'object' || r.id == null) return;
    const isEnterprise = (Array.isArray(r.conditions) && r.conditions.length > 0)
      || (Array.isArray(r.splitTemplate) && r.splitTemplate.length > 0)
      || Number.isFinite(Number(r.priority));
    if (!isEnterprise) return;
    const id = String(r.id);
    const prev = byId.get(id);
    if (!prev || (Number(r.at) || 0) >= (Number(prev.at) || 0)) {
      byId.set(id, r);
    }
  };
  for (const r of Array.isArray(localRules) ? localRules : []) consider(r);
  for (const r of Array.isArray(savedRules) ? savedRules : []) consider(r);
  return [...byId.values()];
}

function mergeAuditArrays(a, b) {
  const byId = new Map();
  for (const item of [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]) {
    if (!item || !item.id) continue;
    const prev = byId.get(item.id);
    if (!prev || (Number(item.at) || 0) >= (Number(prev.at) || 0)) {
      byId.set(item.id, item);
    }
  }
  return [...byId.values()]
    .sort((x, y) => (Number(y.at) || 0) - (Number(x.at) || 0))
    .slice(0, 500);
}

/**
 * Expand multi-category / multi-book split rows for a business charge into
 * filing-ready items keyed by bankSplitId ('s0', 's1', ...).
 */
export function splitChargeEntries(line, splitRows = [], fallbackCat = '') {
  if (!line || !Array.isArray(splitRows) || !splitRows.length) return [];
  return splitRows
    .filter(r => r && Number(r.amount) > 0)
    .map((r, idx) => ({
      line,
      splitId: `s${idx}`,
      category: String(r.cat || fallbackCat || 'Other').trim(),
      bookId: String(r.bookId || '').trim(),
      tripId: String(r.tripId || '').trim(),
      memo: String(r.memo || '').trim(),
      amount: Math.round(Number(r.amount) * 100) / 100,
    }));
}

