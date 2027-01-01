// What the AI helper may ask of the Bank check.
import { accountOf } from '../lib/bank-combine.js';
import { isMoneyInLine } from '../lib/bank-deposits.js';
import { bankCopies, manualMatchCandidates } from '../lib/bank-ledger.js';
import { reconciledLineMap } from '../lib/bank-reconcile.js';
import { answerOf, isEtransferOut } from '../lib/bank-sort.js';
import { onBankDataWritten } from '../lib/bank-store.js';
import { commit, restoreSnapshots, snapshotsOf } from './bank-check-answers.js';
import { computeDeposits, depositPool, ledgerCosts, sorted } from './bank-check-sorting.js';
import { audit, bank, cannotKeep, enterpriseContext, lineById, load, money, setLink, shortDay, uidOf } from './bank-check-state.js';
import { onExternalBankData } from './bank-check-view.js';

// ── FOR THE ASSISTANT ────────────────────────────────────────────────────────

/** Every line with where it stands, over every date and not only the ones on the screen. */
function deskLines() {
  bank.everyDate = true;
  try {
    const charges = sorted();
    const deposits = computeDeposits();
    const locked = reconciledLineMap(bank.data.reconciliations);
    const base = (line, out) => ({ id: String(line.id), out, date: line.date, amount: Math.abs(Number(line.amount) || 0), currency: line.currency || 'CAD', name: line.description || 'Bank line', account: accountOf(line).name, person: out && isEtransferOut(line), locked: locked.has(String(line.id)) });
    const costText = e => (e ? `${e.vendor || e.desc || 'Cost'} · ${money(Number(e.amount), e.currency)} · ${shortDay(e.date)}` : '');
    const from = (place, item) => ({
      ...base(item.line, true), place, as: item.as || '', cat: (item.as === 'business' && item.category) || '', guess: item.suggest?.as || '', guessCat: item.suggest?.category || '',
      bill: item.bill ? { id: String(item.bill.sub.id), name: item.bill.sub.desc || '' } : null, maybe: place === 'maybe' ? { id: String(item.expense.id), label: costText(item.expense) } : null, with: ['receipt', 'subscription'].includes(item.as) ? costText(item.expense) || item.sub?.desc || '' : '',
    });
    const inFrom = place => row => ({ ...base(row.line, false), place, as: row.ans || (place === 'waiting' ? '' : row.refundChargeId ? 'refund' : row.transferOutId ? 'transfer_in' : 'payout'), cat: row.ans === 'other_income' ? bank.data.depositCats[row.line.id]?.value || '' : '', guess: '', guessCat: '', bill: null, maybe: row.bestMatch ? { id: String(row.bestMatch.id), label: row.bestMatch.label || '' } : null, with: row.linkedLabel || '' });
    return [
      ...charges.review.map(x => from('waiting', x)), ...charges.confirm.map(x => from('maybe', x)), ...charges.done.map(x => from('done', x)), ...charges.aside.map(x => from('aside', x)),
      ...deposits.review.map(inFrom('waiting')), ...deposits.ready.map(row => inFrom(row.ans ? 'done' : 'waiting')(row)), ...[...deposits.matched, ...deposits.filedIncome, ...deposits.transferIn].map(inFrom('done')), ...[...deposits.ownerContrib, ...deposits.skipped].map(inFrom('aside')),
    ];
  } finally {
    bank.everyDate = false;
  }
}

/** What one line could be matched to: recorded sales and invoices for money in, costs for money out. */
/** A record's name without anyone's name in it, for the AI: a sale's notes and who an invoice is to stay out. */
function safeLabel(x) {
  if (x.kind === 'sale') return [x.bookTitle, x.channel || 'Sale'].filter(Boolean).join(' · ');
  if (x.kind === 'invoice') return [`Invoice ${x.invoiceNum || ''}`.trim(), x.bookTitle].filter(Boolean).join(' · ');
  return x.kind && !['consignment_payment', 'refund_src'].includes(x.kind) ? x.bookTitle || 'A record' : x.label || x.vendor || x.desc || 'Cost';
}

function deskMatches(id, query = '', limit = 12) {
  const line = lineById(id);
  if (!line) return [];
  const pool = isMoneyInLine(line) ? depositPool().map(x => ({ ...x, desc: x.label })) : ledgerCosts();
  return manualMatchCandidates(line, pool, { query, limit }).map(x => ({ id: String(x.id), label: x.label || x.vendor || x.desc || 'Cost', safe: safeLabel(x), answer: x.answer || '', amount: Number(x.amount) || 0, currency: x.currency || line.currency || 'CAD', date: x.date || '' }));
}

const ledgerRowsOf = id => [
  ...(bank.deps.expenses() || []).map((row, index) => ({ list: 'costs', index, row })),
  ...Object.entries(enterpriseContext().states).flatMap(([bookId, s]) => (s?.expenses || []).map((row, index) => ({ list: bookId, book: true, index, row }))),
  ...(enterpriseContext().businessIncome || []).map((row, index) => ({ list: 'income', index, row })),
].filter(x => x.row?.bankLine === id && !x.row.recurringId);

/**
 * The same answers, matches and filing as this screen, for the assistant (agent/change-saves.js), with nothing drawn.
 * file, match and back only write the answer down; commit() saves it and brings the ledger into step.
 */
export const bankDesk = {
  async open(dependencies) {
    bank.deps ||= dependencies;
    onBankDataWritten(onExternalBankData);
    if (!bank.deps.publisher?.() || !uidOf()) return false;
    await load();
    return true;
  },
  lines: deskLines,
  matches: deskMatches,
  /** How a line stands, with a copy of what it put in the ledger. */
  keep: id => ({ snapshot: structuredClone(snapshotsOf([id])[0] || null), rows: structuredClone(ledgerRowsOf(id)) }),
  file(id, { as, cat = '', bookId = '', trip = '', amount = 0, subId = '' }) {
    const at = Date.now();
    if (isMoneyInLine(lineById(id))) {
      bank.data.depositAnswers[id] = { value: as, at };
      if (as === 'other_income') bank.data.depositCats[id] = { value: cat || 'Other Business Income', at };
    } else {
      bank.data.answers[id] = { as, ...(as === 'business' || as === 'split' ? { ...(cat ? { cat } : {}), ...(bookId ? { bookId } : {}), ...(trip ? { trip } : {}) } : {}), ...(as === 'split' ? { amount } : {}), ...(as === 'subscription' ? { subId } : {}), at };
      if (bank.data.splits[id]?.rows?.length) bank.data.splits[id] = { rows: [], at };
      if (bank.data.links[id] === 'none' || bank.data.links[id] === 'nomatch') setLink(id, undefined);
    }
    audit('assistant_file', `The assistant filed ${lineById(id).description || id} as ${as.replace('_', ' ')}`, { lineId: id });
  },
  match(id, ids, { answer: kind = 'payout', label = '' } = {}) {
    const at = Date.now();
    if (isMoneyInLine(lineById(id))) {
      bank.data.depositAnswers[id] = { value: kind, at };
      bank.data.depositLinks[id] = { ids, id: ids[0], label, at };
    } else {
      // A line moved back before is waiting by hand, which would keep the match from holding.
      if (answerOf(bank.data.answers, id)) bank.data.answers[id] = { as: '', at };
      if (ids.length === 1) { setLink(id, ids[0]); bank.data.combos[id] = { at }; } else bank.data.combos[id] = { ids, at };
    }
    audit('assistant_match', `The assistant matched ${lineById(id).description || id} to ${ids.length} record(s)`, { lineId: id });
  },
  /** One line back to To review. Other payments to the same person or shop stay as they are. */
  back(id) {
    const at = Date.now();
    const line = lineById(id);
    if (isMoneyInLine(line)) {
      bank.data.depositAnswers[id] = { value: '', at };
      bank.data.depositLinks[id] = { id: '', at };
    } else {
      const matched = deskLines().find(x => x.id === id)?.as === 'receipt';
      const copy = bankCopies(bank.data.lines, { answers: bank.data.answers, links: bank.data.links }).has(id);
      if (bank.data.splits[id]?.rows?.length) bank.data.splits[id] = { rows: [], at };
      if (bank.data.refunds[id]?.by) bank.data.refunds[id] = { no: bank.data.refunds[id].by, at };
      if (bank.data.combos[id]?.ids) bank.data.combos[id] = { at };
      if (bank.data.parts[id]?.of != null) bank.data.parts[id] = { at };
      if (matched) setLink(id, 'nomatch');
      else if (bank.data.links[id] === 'none') setLink(id, undefined);
      bank.data.answers[id] = { as: 'review', at, ...(copy ? { notCopy: true } : {}) };
      cannotKeep.delete(id);
    }
    audit('assistant_back', `The assistant put ${line.description || id} back in To review`, { lineId: id });
  },
  /** Back to how keep() found it. `relink`: the ids of the ledger rows that were put back by hand. */
  restore(snapshot, relink = []) {
    // What is remembered about the person paid is the owner's own standing answer, never this one line's.
    restoreSnapshots([{ ...snapshot, recipient: '' }]);
    const link = bank.data.links[snapshot.id];
    // A match only pointed at a cost that was there already. What was filed keeps its link, so commit() takes it out.
    const filed = !link || String(link).includes(',') || ledgerRowsOf(snapshot.id).length || (bank.deps.expenses() || []).some(e => e?.recurringId && e.bankLine === snapshot.id);
    if (!snapshot.hasLink && !filed) setLink(snapshot.id, undefined);
    if (relink.length) setLink(snapshot.id, relink.join(','));
    else if (snapshot.link && !['none', 'nomatch'].includes(snapshot.link) && !ledgerCosts().some(e => String(e.id) === String(snapshot.link))) setLink(snapshot.id, undefined);
  },
  /** As they are kept: a removed one is still there, marked so. */
  rules: () => bank.data.rules || [],
  setRules(rules) { bank.data.rules = rules; },
  async commit() {
    bank.message = ''; bank.offer = null;
    await commit();
  },
};
