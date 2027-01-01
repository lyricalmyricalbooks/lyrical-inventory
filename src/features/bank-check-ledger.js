// Filing the answers in the books: each charge once, deposits as income, and shop sales marked paid.
import { readJson, writeJson } from '../data/device.js';
import { depositsToFileIncome, matchedIds } from '../lib/bank-deposits.js';
import { bankCopies, bankRowDoubles } from '../lib/bank-ledger.js';
import { bankSourceName } from '../lib/bank-match.js';
import { monthOfLine, OPEN_DEPOSITS_KEY } from '../lib/bank-month.js';
import { answerOf, chargesToFile, receiptsForFiled, sortCharges, splitChargeEntries } from '../lib/bank-sort.js';
import { askStripe } from '../lib/bank-stripe-payouts.js';
import { computeDeposits, ledgerCosts, sortInput, stripeDeposits } from './bank-check-sorting.js';
import { bank, cannotKeep, lineById, load, memoTextOf, save, setLink, uidOf, withEveryDate } from './bank-check-state.js';
import { render } from './bank-check-view.js';

export function healedText(n) {
  return `${n} bank charge${n === 1 ? ' was' : 's were'} in your expense ledger twice. The extra ${n === 1 ? 'copy is' : 'copies are'} taken out, so each cost is counted once.`;
}

export function labelsText(n) {
  return `${n} card charge${n === 1 ? '' : 's'} for shipping labels ${n === 1 ? 'is' : 'are'} now matched to the label${n === 1 ? '' : 's'} the app already recorded, so the postage is counted once (the card's foreign-transaction fee explains the few cents' difference).`;
}

export async function syncLedger() {
  if (bank.filing || !bank.deps?.fileBankExpense || !bank.deps.saveLedger || (bank.deps.ledgerReady && !bank.deps.ledgerReady())) return null;
  bank.filing = true;
  try {
    let result = sortCharges(sortInput());
    let filed = 0, removed = 0, swapped = 0, kept = 0, healed = 0;
    if ((chargesToFile(result).length || result.done.some(item => item.as === 'subscription' && !item.expense)) && bank.deps.refreshLedger) {
      try {
        const fresh = await bank.deps.refreshLedger();
        if (fresh === false && bank.deps.ledgerReady && !bank.deps.ledgerReady()) return null;
        bank.loadedFor = '';
        await load();
        result = sortCharges(sortInput());
      } catch (error) { console.warn('[bank-check] could not read the latest books', error); }
    }
    for (const { lineId, keep, drop } of bankRowDoubles(ledgerCosts(), bank.data.links)) {
      for (const row of drop) if (bank.deps.removeBankExpense?.(lineId, row.id)) healed++;
      const link = bank.data.links[lineId];
      if (keep.bankLine === lineId && String(link) !== String(keep.id)) setLink(lineId, String(keep.id));
    }
    if (healed) result = sortCharges(sortInput());
    let labels = 0;
    for (const swap of receiptsForFiled({ sorted: result, expenses: ledgerCosts(), links: bank.data.links })) {
      if (!swap.bankExpense) { setLink(swap.line.id, String(swap.receipt.id)); labels++; continue; }
      if (bank.deps.removeBankExpense?.(swap.line.id, swap.bankExpense.id)) {
        setLink(swap.line.id, String(swap.receipt.id));
        if (swap.app) labels++; else swapped++;
      }
    }
    if (swapped || labels) result = sortCharges(sortInput());
    const held = new Set(bank.data.lines.map(l => l && l.id));
    const judged = id => held.has(id) || id in bank.data.gone;
    const business = new Set(result.done.filter(item => item.as === 'business').map(item => item.line.id));
    const bills = result.done.filter(item => item.as === 'subscription');
    const billIds = new Set(bills.map(item => item.line.id));
    for (const [id, link] of Object.entries(bank.data.links)) {
      if (!judged(id) || billIds.has(id) || !link || link === 'none' || link === 'nomatch') continue;
      const row = bank.deps.expenses().find(e => e && String(e.id) === String(link) && e.bankLine === id && e.recurringId);
      const shouldRelease = (id in bank.data.gone) || Boolean(bank.data.refunds?.[id]?.by) || answerOf(bank.data.answers, id) !== 'subscription';
      if (row && shouldRelease && bank.deps.releaseBankFromSubscription?.(id, row.id)) { setLink(id, undefined); removed++; }
    }
    if (bank.deps.keepBankWithSubscription) {
      for (const item of bills) {
        if (item.expense || !item.sub) continue;
        const line = item.line;
        const link = bank.data.links[line.id];
        const filedRow = link && link !== 'none' && link !== 'nomatch' ? bank.deps.expenses().find(e => e && String(e.id) === String(link) && e.bankLine === line.id && !e.recurringId) : null;
        const entry = await bank.deps.keepBankWithSubscription({ line, subId: item.subId });
        if (!entry) { cannotKeep.add(line.id); continue; }
        cannotKeep.delete(line.id);
        if (filedRow && bank.deps.removeBankExpense?.(line.id, filedRow.id)) removed++;
        setLink(line.id, String(entry.id));
        kept++;
      }
    }
    filed = await fileCharges(result, filed);

    const expenses = bank.deps.expenses();
    const copyIds = new Set(result.aside.filter(item => item.as === 'copy').map(item => item.line.id));
    for (const [id, link] of Object.entries(bank.data.links)) {
      if (!judged(id)) continue;
      if (business.has(id) || billIds.has(id) || !link || link === 'none' || link === 'nomatch') continue;
      // A cost filed on a book is found by its row: the answer that named the book is gone once the charge is moved back.
      const isSplitOrBook = String(link).includes(',') || Boolean(bank.data.splits?.[id]?.rows?.length) || Boolean(bank.data.answers?.[id]?.bookId) || ledgerCosts().some(e => e.bookCost && e.bankLine === id);
      if (isSplitOrBook && bank.deps.removeBankSplitExpenses) {
        await bank.deps.removeBankSplitExpenses(id);
        setLink(id, undefined);
        if (copyIds.has(id)) healed++; else removed++;
        continue;
      }
      const row = expenses.find(e => e && String(e.id) === String(link) && e.bankLine === id && !e.recurringId);
      if (row && bank.deps.removeBankExpense?.(id, row.id)) { setLink(id, undefined); if (copyIds.has(id)) healed++; else removed++; }
    }

    // Sync Money-In Other Business Income into TAX_CENTER.businessIncome
    ({ filed, removed } = fileDepositIncome(filed, removed, judged));

    if (filed || removed || swapped || kept || healed || labels) {
      const ledgerOk = await bank.deps.saveLedger();
      const bankOk = await save();
      if (ledgerOk === false) {
        bank.message = [bank.message, 'Expense ledger save failed — your changes stay on this device and will retry on the next save.'].filter(Boolean).join(' ');
      } else if (bankOk === false && !bank.message) {
        bank.message = 'Saved on this device, but cloud sync failed — your changes will retry on the next save.';
      }
      render();
    }
    return { filed, removed, swapped, kept, healed, labels };
  } finally {
    bank.filing = false;
  }
}

/** Puts each charge that should be a cost in the books. */
async function fileCharges(result, filed) {
  for (const item of chargesToFile(result)) {
    const line = item.line;
    const customPayee = item.rule?.payee || '';
    const baseDesc = customPayee || line.description || 'Bank charge';
    const memo = memoTextOf(line.id) || item.rule?.memo || '';
    const ansObj = bank.data.answers?.[line.id] || {};
    const bookId = ansObj.bookId || item.rule?.bookId || '';
    const trip = ansObj.trip || '';

    if (item.multiSplit && item.splitRows?.length && bank.deps.fileBankSplitExpense) {
      const segments = splitChargeEntries(line, item.splitRows, item.category);
      const ids = [];
      for (const seg of segments) {
        const rowDesc = seg.memo ? `${baseDesc} — ${seg.memo}` : (memo ? `${baseDesc} — ${memo}` : baseDesc);
        const entry = await bank.deps.fileBankSplitExpense({
          bankLine: line.id,
          splitId: seg.splitId,
          desc: rowDesc,
          cat: seg.category || 'Other',
          currency: line.currency || 'CAD',
          amount: seg.amount,
          date: line.date,
          paidWith: line.account || bankSourceName(line.source),
          bookId: seg.bookId || '',
          trip: seg.tripId || '',
        });
        if (entry?.id != null) ids.push(String(entry.id));
      }
      if (ids.length) {
        setLink(line.id, ids.join(','));
        filed++;
      }
      continue;
    }

    if ((bookId || trip || memo || customPayee) && bank.deps.fileBankSplitExpense) {
      const descText = memo ? `${baseDesc} — ${memo}` : baseDesc;
      const entry = await bank.deps.fileBankSplitExpense({
        bankLine: line.id,
        desc: item.split ? `${descText} (business part)` : descText,
        cat: item.category || 'Other',
        currency: line.currency || 'CAD',
        amount: item.split ? item.amount : line.amount,
        date: line.date,
        paidWith: line.account || bankSourceName(line.source),
        bookId,
        trip,
      });
      if (entry) { setLink(line.id, String(entry.id)); filed++; }
      continue;
    }

    const desc = line.description || 'Bank charge';
    const entry = await bank.deps.fileBankExpense({
      bankLine: line.id,
      desc: item.split ? `${desc} (business part)` : desc,
      cat: item.category || 'Other',
      currency: line.currency || 'CAD',
      amount: item.split ? item.amount : line.amount,
      date: line.date,
      paidWith: line.account || bankSourceName(line.source),
    });
    if (entry) { setLink(line.id, String(entry.id)); filed++; }
  }
  return filed;
}

/** Keeps the other income found in the deposits in step with the Tax Centre. */
function fileDepositIncome(filed, removed, judged) {
  if (bank.deps.fileBankIncome && bank.deps.bankEnterpriseData) {
    const ent = bank.deps.bankEnterpriseData();
    const filedIncomeList = ent.businessIncome || [];
    const filedIncomeMap = new Map(filedIncomeList.filter(r => r && !r.voided && r.bankLine).map(r => [r.bankLine, r]));
    const allCopyIds = new Set(bankCopies(bank.data.lines, { answers: bank.data.answers, links: bank.data.links }).keys());
    const incomeRows = depositsToFileIncome(bank.data.lines, bank.data.depositAnswers, {
      memos: bank.data.memos,
      categories: bank.data.depositCats,
      filedIds: new Set(filedIncomeMap.keys()),
      copyIds: allCopyIds,
    });
    for (const inc of incomeRows) {
      const entry = bank.deps.fileBankIncome(inc);
      if (entry) filed++;
    }
    for (const [bankLine, incRow] of filedIncomeMap.entries()) {
      if (!judged(bankLine)) continue;
      const ansObj = bank.data.depositAnswers?.[bankLine];
      const ansVal = typeof ansObj === 'string' ? ansObj : (ansObj?.value || ansObj?.as || '');
      if (ansVal !== 'other_income') {
        bank.deps.removeBankIncome?.(bankLine, incRow.id);
        removed++;
      }
    }
  }
  return { filed, removed };
}

/** How many deposits each month still has open, kept for the To-do list. */
export function noteOpenDeposits() {
  try {
    const { ready, review } = withEveryDate(() => computeDeposits());
    const open = {};
    for (const { line } of [...ready.filter(r => !r.ans), ...review]) open[monthOfLine(line)] = (open[monthOfLine(line)] || 0) + 1;
    writeJson(`${OPEN_DEPOSITS_KEY}:${uidOf()}`, open);
  } catch (error) { console.warn('[bank-check] open deposits', error); }
}

// ── WHAT STRIPE SAYS IS IN EACH PAYOUT ───────────────────────────────────────

const PAYOUT_KEY = 'lyrical-bank-payouts-v1';

export function readPayouts() {
  return readJson(`${PAYOUT_KEY}:${uidOf()}`, []);
}

/** Asks once for each deposit still open. What Stripe said is kept on this device: a paid payout never changes. */
export async function explainPayouts() {
  const open = stripeDeposits().filter(l => !bank.data.depositAnswers[l.id]?.value);
  if (!open.length || !bank.deps?.stripeKey || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
  const uid = uidOf();
  const key = await Promise.resolve(bank.deps.stripeKey()).catch(() => '');
  if (!key) return;
  const got = await askStripe(open, { key, known: bank.payouts });
  if (uid !== uidOf()) return;
  const changed = got.payouts.length !== bank.payouts.length || got.problem !== bank.stripeProblem;
  bank.payouts = got.payouts.slice(-400);
  bank.stripeProblem = got.problem;
  writeJson(`${PAYOUT_KEY}:${uid}`, bank.payouts);
  if (changed && !bank.filing) render();
}

// ── A SHOP'S PAYMENT MARKS ITS SALES PAID ────────────────────────────────────

/** What a yes stands for: the shop's sales or the invoices a deposit pays, or what an author is owed. None once that yes is taken back. */
function salesPaidBy(depositId) {
  if (answerOf(bank.data.answers, depositId) === 'author') return (bank.data.answers[depositId].books || []).map(b => `author:${b.bookId}:${b.cents}`);
  const link = bank.data.depositLinks[depositId];
  if (!link?.pay || answerOfDeposit(depositId) !== 'consignment') return [];
  const ids = matchedIds(link), sales = ids.filter(id => id.startsWith('consale:'));
  // Only a yes given since invoices could be marked from here.
  return sales.length || !link.inv ? sales : ids.filter(id => id.startsWith('inv:'));
}
const answerOfDeposit = id => bank.data.depositAnswers[id]?.value || '';

export function syncShopSales() {
  bank.shopSalesRun = (bank.shopSalesRun || Promise.resolve()).then(markShopSales).catch(error => { console.warn('[bank-check] shop sales', error); return ''; });
  return bank.shopSalesRun;
}

async function markShopSales() {
  if (!bank.deps?.payShopSales) return '';
  const paid = { consale: 0, inv: 0, author: 0 }, owed = { ...paid };
  let stuck = 0, changed = false;
  const count = (into, rows) => { for (const r of rows || []) into[String(r.id).split(':')[0]]++; };
  const authors = Object.keys(bank.data.answers).filter(id => answerOf(bank.data.answers, id) === 'author');
  for (const id of new Set([...Object.keys(bank.data.depositLinks), ...authors, ...Object.keys(bank.data.shopPaid)])) {
    const want = salesPaidBy(id);
    const key = want.join('+');
    const had = bank.data.shopPaid[id];
    if ((had?.key || '') === key) continue;
    if (had?.rows?.length) {
      const back = await bank.deps.oweShopSales(had.rows);
      count(owed, had.rows.slice(0, back));
      stuck += had.rows.length - back;
    }
    const rows = want.length ? await (want[0].startsWith('consale:') ? bank.deps.payShopSales(want) : bank.deps.payShopSales(want, lineById(id))) : [];
    // Not on this device yet: the next save tries again.
    bank.data.shopPaid[id] = { key: rows ? key : '', rows: rows || [], at: Date.now() };
    count(paid, rows);
    changed = true;
  }
  if (changed) await save();
  const many = (n, one, more) => (n ? `${n} ${n === 1 ? one : more}` : '');
  return [
    many(paid.consale, 'consignment sale marked paid by the shop.', 'consignment sales marked paid by the shop.'),
    many(paid.inv, 'invoice marked paid.', 'invoices marked paid.'), many(paid.author, 'author payment recorded.', 'author payments recorded.'),
    many(owed.consale, 'consignment sale is owed by the shop again.', 'consignment sales are owed by the shop again.'),
    many(owed.inv, 'invoice is unpaid again.', 'invoices are unpaid again.'), many(owed.author, 'author payment taken back.', 'author payments taken back.'),
    many(stuck, 'had changed since, so it was left as it is.', 'had changed since, so they were left as they are.'),
  ].filter(Boolean).join(' ');
}
