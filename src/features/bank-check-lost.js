// Charges that say they are filed while the cost they point at is no longer in the books. The bank check leaves such a charge alone
// on purpose, because a cost may have been deleted on purpose, so nothing else ever shows it. Here it is only found; what happens
// to it is the owner's answer, asked on the Money page.
import { fromCents, toCents } from '../lib/cents.js';
import { daysBetween } from '../lib/fair-plan.js';
import { bankDesk } from './bank-check-helper.js';
import { checkPeriodLock } from './bank-check-answers.js';
import { paidFor } from './bank-check-paid.js';
import { ledgerCosts, sorted } from './bank-check-sorting.js';
import { bank, enterpriseContext, setLink, withEveryDate } from './bank-check-state.js';

const NEAR_DAYS = 10;

/** Every cost row there is, the deleted, voided and gifted ones too: those were put aside by hand and are not lost. */
const everyRow = (/** @type {Record<string, any>} */ states) => [...(bank.deps.expenses() || []), ...Object.values(states).flatMap((s) => s?.expenses || [])].filter(Boolean);
const numberOf = (/** @type {string} */ link) => String(link).replace(/^book:[^:]*:/, '');

/**
 * @returns {{ id: string, date: string, amount: number, category: string, books: string[], missing: number, of: number, kept: { name: string, amount: number } | null, like: any }[]}
 *   `missing` of `of` costs are gone; `kept` is what is still there of a shared one; `like` is a cost of the same amount that no charge has paid for, which may be this one
 */
export function lostCosts() {
  const { books, states } = enterpriseContext();
  // Until every book has been read, a cost that isn't here may only not have arrived.
  if (bank.deps.ledgerReady?.() === false || Object.keys(books).some((id) => !states[id])) return [];
  const rows = everyRow(states), ids = new Set(rows.map((r) => String(r.id))), onLine = new Set(rows.map((r) => r.bankLine).filter(Boolean));
  const out = [];
  for (const x of withEveryDate(() => sorted()).done) {
    const link = bank.data.links[x.line.id];
    if (x.as !== 'business' || !x.filed || x.expense || bank.data.answers[x.line.id]?.noCost) continue;
    const costs = String(link).split(','), gone = costs.filter((id) => !ids.has(numberOf(id)));
    if (!gone.length || (costs.length === 1 && onLine.has(x.line.id))) continue;
    const amount = x.split ? x.amount : Number(x.line.amount);
    const stay = costs.filter((id) => !gone.includes(id)).map((id) => rows.find((r) => String(r.id) === numberOf(id)));
    out.push({
      id: String(x.line.id), date: x.line.date, amount, category: x.multiSplit ? '' : x.category || '', missing: gone.length, of: costs.length,
      books: x.multiSplit ? x.splitRows.map((/** @type {any} */ r) => r.bookId || '') : [bank.data.answers[x.line.id]?.bookId || x.rule?.bookId || ''],
      kept: stay.length ? { name: stay.length === 1 ? stay[0].vendor || stay[0].desc || 'A cost' : `${stay.length} costs`, amount: fromCents(stay.reduce((sum, r) => sum + toCents(r.amount), 0)) } : null,
      like: null,
    });
  }
  if (!out.length) return out;
  const paid = paidFor();
  const free = ledgerCosts().filter((c) => c && !c.deleted && !c.voided && !c.bankLine && !paid.has(String(c.id)));
  for (const x of out) {
    const line = bank.data.lines.find((l) => String(l.id) === x.id);
    x.like = free.find((c) => toCents(c.amount) === toCents(x.amount) && String(c.currency || 'CAD').toUpperCase() === String(line?.currency || 'CAD').toUpperCase() && Math.abs(daysBetween(c.date, x.date)) <= NEAR_DAYS) || null;
  }
  return out;
}

const still = (/** @type {string} */ id) => lostCosts().find((x) => x.id === id);
const MOVED = 'That one changed since. Have another look.';

/**
 * File the cost again, as the charge was answered. @param {string} id
 * @returns {Promise<{ why: string, undo?: () => Promise<string> }>} why it couldn't be, or how to take it out again
 */
export async function putCostBack(id) {
  if (checkPeriodLock(id)) return { why: bank.message };
  const x = still(id);
  if (!x || x.missing !== x.of) return { why: MOVED };
  const link = bank.data.links[id], answer = bank.data.answers[id];
  const asItWas = () => { bank.data.answers[id] = { ...(answer || { as: '' }), at: Date.now() }; setLink(id, link); };
  setLink(id, undefined);
  await bankDesk.commit();
  if (!everyRow(enterpriseContext().states).some((r) => r.bankLine === id)) {
    asItWas();
    await bankDesk.commit();
    return { why: 'The cost couldn’t be put back. Nothing was changed.' };
  }
  return {
    why: '',
    async undo() {
      if (checkPeriodLock(id)) return bank.message;
      // Moved back to a question, its cost comes out of the books; then it stands as it did.
      bank.data.answers[id] = { as: 'review', at: Date.now() };
      await bankDesk.commit();
      asItWas();
      await bankDesk.commit();
      return '';
    },
  };
}

/** It was deleted on purpose: remembered with the charge, and not asked again. @param {string} id @returns {Promise<() => Promise<string>>} how to take that back */
export async function leaveCostOut(id) {
  const was = bank.data.answers[id], x = still(id);
  bank.data.answers[id] = { ...(was?.as ? was : { as: 'business', ...(x?.category ? { cat: x.category } : {}) }), noCost: true, at: Date.now() };
  await bankDesk.commit();
  return async () => {
    bank.data.answers[id] = { ...(was || { as: '' }), at: Date.now() };
    await bankDesk.commit();
    return '';
  };
}

/** It is this other cost in the books: the charge stands for that one from now on. @param {string} id @param {string} costId @returns {Promise<{ why: string, undo?: () => Promise<string> }>} */
export async function lostIsThisCost(id, costId) {
  if (checkPeriodLock(id)) return { why: bank.message };
  if (String(still(id)?.like?.id) !== String(costId)) return { why: MOVED };
  const link = bank.data.links[id];
  setLink(id, String(costId));
  await bankDesk.commit();
  return {
    why: '',
    async undo() {
      if (checkPeriodLock(id)) return bank.message;
      setLink(id, link);
      await bankDesk.commit();
      return '';
    },
  };
}
