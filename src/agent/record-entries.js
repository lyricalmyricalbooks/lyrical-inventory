// Saves what the assistant's card said happened, once the owner has said yes, and takes it back again. A sale, gift,
// cost or shop movement goes through Quick log's own save (quick-log.js), so a told entry and a typed one land the
// same. Only what Quick log can't do is saved here: a cost on one book, a reprint, a new shop, book or fair. A change to
// what is already there is change-saves.js.
import { addBookRecord, applyBookDetailFromWebsite, dropBookRecord } from '../features/book-catalogue.js';
import { BOOKS, activeBook, states } from '../core/store.js';
import { missingRows, repaint, saveEntry, takeBack } from '../features/quick-log.js';
import { TC_CATEGORIES, _tcGuessCategory } from '../features/tax-entries.js';
import { renderInvoices } from '../features/invoices.js';
import { renderTaxCenter } from '../features/taxcentre-door.js';
import { bankNow, bankRulesNow, readyBank, receiptsNow, settleBank } from './change-bank-saves.js';
import { settingsNow } from './change-settings-saves.js';
import { pressFacts } from './press-saves.js';
import { readySteps, stepFacts } from './steps/index-saves.js';
import { saveChange, takeChangeBack, whyChangeStays } from './change-saves.js';
import { cardOf, checkEntries, fairNames, shopElsewhere } from './entries.js';
import { BANK_LOCAL_KEY } from '../lib/bank-match.js';
import { findExpenseRule } from '../lib/expense-rules.js';
import { getBookCurrencyCode, getSym, roundCents } from '../lib/money.js';
import { deriveOnHandRaw } from '../lib/inventory.js';
import { today } from '../lib/calendar-day.js';
import { resolveExpenseRate } from '../core/exchange-rates.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { isAuthor } from '../core/session.js';
import { changeBook } from '../actions/change-book.js';
import { cloud } from '../data/cloud.js';

/** The bank lines and finished months this device keeps for whoever is signed in, or null. */
export function currentBankData() {
  try {
    const kept = JSON.parse(localStorage.getItem(`${BANK_LOCAL_KEY}:${cloud.auth?.currentUser?.uid || ''}`) || 'null');
    return kept && typeof kept === 'object' ? kept : null;
  } catch {
    return null;
  }
}

/** Something read once and kept, for as long as one check lasts. */
const once = (read) => { let kept; return () => (kept ||= { v: read() }).v; };
/** What the checks read: the records as they are now. Bank lines, receipts and settings are read only when asked for. */
export function entriesContext() {
  const [lines, rules, receipts, settings, press] = [() => bankNow()?.lines() || null, bankRulesNow, receiptsNow, settingsNow, pressFacts].map(once);
  return {
    get bank() { return lines(); }, get bankRules() { return rules(); }, get receipts() { return receipts(); }, get settings() { return settings(); }, get press() { return press(); }, steps: stepFacts(),
    bankMatches: (id, query, limit) => bankNow()?.matches(id, query, limit) || [],
    books: BOOKS, states, taxCenter: TAX_CENTER, today: today(), categories: TC_CATEGORIES,
    get bankData() { return currentBankData(); },
    baseCurrency: String(TAX_CENTER.settings?.baseCurrency || 'CAD').toUpperCase(),
    categorize: (what) => findExpenseRule(TAX_CENTER.expenseRules, { description: what }, { allowed: TC_CATEGORIES })?.category || _tcGuessCategory(what) || '',
  };
}
export const readCard = (batch) => cardOf(batch, entriesContext());

/** Whether an entry or a saved change is about the bank, whose lines are opened only when they are needed. */
const onBank = (x) => x?.on === 'bank_line' || x?.list === 'bank' || x?.rule?.list === 'bank' || String(x?.id || '').startsWith('sorting_rule::bank');
/** Open the bank lines if any of these entries (or saved changes) needs them. */
export const needsBank = (list = []) => list.some(onBank) && !bankNow();
export const bankFor = async (list = []) => { if (needsBank(list)) await readyBank(); };
export { readyBank, readySteps };

let last = 0;
/** A number no other row made here has: they are named by the moment they are saved. */
const freshId = () => (last = Math.max(Date.now(), last + 1));

async function saveBookCost(e) {
  const native = getBookCurrencyCode(BOOKS[e.bookId]);
  const rate = e.currency === native ? 1 : await resolveExpenseRate(e.currency, e.date, native).catch(() => 0);
  if (!rate) throw Error(`No ${e.currency} rate is known right now, so this cost was not saved. Try again online.`);
  const amount = roundCents(e.amount * rate);
  const cad = native === 'CAD' ? 1 : await resolveExpenseRate(native, e.date, 'CAD').catch(() => null);
  const row = {
    id: freshId(), desc: e.description, cat: e.category, amount, currency: native, origAmount: e.amount, origCurrency: e.currency, date: e.date, ref: '',
    fxRate: e.currency === native ? null : rate, baseAmount: cad ? roundCents(amount * cad) : null, ...(cad ? {} : { fxMissing: true }),
  };
  await changeBook(e.bookId, 'Expense added', (s) => { (s.expenses ||= []).unshift(row); }).saved;
  return { kind: 'bookcost', bookId: e.bookId, id: row.id };
}

/** The print run (and what the book cost to make) moves, and the copies on hand with it. */
async function movePrintRun(bookId, copies, cost) {
  const book = BOOKS[bookId];
  const patch = { maxPrint: (Number(book.maxPrint) || 0) + copies };
  if (cost) patch.productionCost = roundCents((Number(book.productionCost) || 0) + cost);
  const out = await applyBookDetailFromWebsite(bookId, patch, (now) => now.maxPrint === book.maxPrint && (now.productionCost || 0) === (book.productionCost || 0));
  if (!out.ok) throw Error(`The print run of ${book.title} was not changed. Check your connection and try again.`);
  // The records stay as they are; the copies on hand are worked out again from the new print run.
  await changeBook(bookId, 'Print run changed', () => {}).saved;
}

const SAVES = {
  change: (e) => saveChange(e, entriesContext),
  async reprint(e) {
    await movePrintRun(e.bookId, e.qty, e.amount || 0);
    return { kind: 'print', bookId: e.bookId, copies: e.qty, cost: e.amount || 0 };
  },
  async newshop(e) {
    const known = shopElsewhere(states, e.shopName) || {};
    const copy = (k) => known[k] || '';
    const store = {
      id: freshId(), name: e.shopName, contact: copy('contact'), email: copy('email'), phone: copy('phone'), address: copy('address'), city: e.city || copy('city'), region: copy('region'),
      postal: copy('postal'), country: copy('country'), website: copy('website'), terms: copy('terms'), rate: e.rate, notes: '', sent: 0, sold: 0, returned: 0, outstanding: 0, amountOwed: 0,
    };
    await changeBook(e.bookId, 'Shop added', (s) => { (s.stores ||= []).push(store); }).saved;
    return { kind: 'shop', bookId: e.bookId, id: store.id, shops: true };
  },
  async newbook(e) {
    const out = await addBookRecord({ id: e.bookId, title: e.title, author: e.author, isbn: e.isbn || '—', maxPrint: e.qty, listPrice: e.price, currency: getSym(e.currency), productionCost: e.amount || 0 });
    if (!out.ok) throw Error(out.reason === 'taken' ? `${e.title} is already in your books.` : `${e.title} was not added. Check your connection and try again.`);
    return { kind: 'book', bookId: e.bookId };
  },
  async newfair(e) {
    const rec = { id: freshId(), name: e.name, destination: e.place, startDate: e.date, endDate: e.end, purpose: '', notes: '', created: today() };
    if (!Array.isArray(TAX_CENTER.trips)) TAX_CENTER.trips = [];
    TAX_CENTER.trips.push(rec);
    if (e.amount) (TAX_CENTER.tripBudgets ||= {})[e.name] = e.amount;
    await saveTaxCenter();
    return { kind: 'fair', id: rec.id, name: e.name, tax: true };
  },
};

function redraw(logged) {
  repaint({
    expenses: true, tax: logged.some((l) => l.kind === 'expense'),
    shops: logged.some((l) => l.shops) && Object.hasOwn(states, activeBook ?? ''),
  });
  if (logged.some((l) => l.tax)) renderTaxCenter();
  if (logged.some((l) => l.bills)) renderInvoices();
}

/**
 * Save each entry in order, checking it against the records as they stand at its turn. One that can't be saved stops
 * the ones after it, as they may lean on it. `{ logged: [{ …undo, at, line }], problem }`
 */
export async function saveEntries(items) {
  if (isAuthor()) return { logged: [], problem: 'Only the publisher can record this.' };
  const logged = [];
  let problem = '';
  const reprints = new Set();
  await bankFor(items.map((i) => i.entry));
  for (const [at, item] of items.entries()) {
    try {
      // A second reprint of one book counts on from the first, which this card saved itself.
      const e = { ...item.entry, include: true, ...(item.entry.type === 'reprint' && reprints.has(item.entry.bookId) ? { moved: true } : {}) };
      const [{ result }] = checkEntries([e], entriesContext());
      if (result.blocking.length) throw Error(result.blocking.join(' '));
      if (result.store) e.storeId = result.store.id;
      const done = SAVES[e.type] ? await SAVES[e.type](e) : e.type === 'expense' && e.bookId ? await saveBookCost(e) : await saveEntry(e, at);
      if (e.type === 'reprint') reprints.add(e.bookId);
      logged.push({ ...done, at, ref: item.ref });
    } catch (err) {
      console.error('Assistant: an entry was not saved', err);
      problem = err?.message || 'That could not be saved.';
      break;
    }
  }
  const loose = await settleBank(logged).catch((err) => { console.error('Assistant: the bank answers were not saved', err); return 'The bank answers could not all be saved. Check them in Bank check.'; });
  if (logged.length) redraw(logged);
  return { logged, problem: problem || loose };
}

const mine = (logged, kind, bookId) => new Set(logged.filter((l) => l.kind === kind && l.bookId === bookId).map((l) => l.id ?? l.num));

/** Why this can't be taken back now, or "". What came after it would be left hanging. */
export function whyNotBack(logged = []) {
  const plain = logged.filter((l) => ['hist', 'ledger', 'refund', 'expense'].includes(l.kind));
  const gone = 'Not all of this is on this device, so nothing was undone. Let the app sync and try again.';
  if (missingRows(plain)) return gone;
  for (const l of logged) {
    if (l.kind === 'change') {
      const why = whyChangeStays(l, entriesContext());
      if (why) return why;
      continue;
    }
    const s = states[l.bookId];
    if (['bookcost', 'print', 'shop', 'book'].includes(l.kind) && (!s || !Object.hasOwn(BOOKS, l.bookId))) return gone;
    const ledger = mine(logged, 'ledger', l.bookId);
    if (l.kind === 'bookcost' && !s.expenses?.some((e) => e.id === l.id)) return gone;
    if (l.kind === 'shop') {
      const st = s.stores?.find((x) => x.id === l.id);
      if (!st) return gone;
      if ((s.ledger || []).some((r) => r.storeId === l.id && !r.voided && !ledger.has(r.id))) return `${st.name} has had copies of ${BOOKS[l.bookId].title} since, so nothing was undone.`;
    }
    if (l.kind === 'book') {
      const hist = mine(logged, 'hist', l.bookId);
      const costs = mine(logged, 'bookcost', l.bookId);
      const shops = mine(logged, 'shop', l.bookId);
      const used = (s.hist || []).some((h) => !h.voided && !hist.has(h.num) && !h.consignmentLink) || (s.ledger || []).some((r) => !r.voided && !ledger.has(r.id))
        || (s.expenses || []).some((e) => !costs.has(e.id)) || (s.stores || []).some((x) => !shops.has(x.id)) || (s.invoices || []).length;
      if (used) return `${BOOKS[l.bookId].title} has records of its own now, so nothing was undone.`;
    }
    if (l.kind === 'print' && !logged.some((x) => x.kind === 'book' && x.bookId === l.bookId)) {
      const back = logged.filter((x) => x.bookId === l.bookId);
      const printed = back.filter((x) => x.kind === 'print').reduce((n, x) => n + x.copies, 0);
      const freed = back.reduce((n, x) => n + (x.kind === 'hist' ? Number(s.hist.find((h) => h.num === x.num && !h.voided)?.qty) || 0
        : x.kind === 'ledger' ? (s.ledger.find((r) => r.id === x.id && !r.voided && r.type === 'Shipment')?.qty || 0) : 0), 0);
      if (deriveOnHandRaw(s, BOOKS[l.bookId]) + freed < printed) return `Some of the new copies of ${BOOKS[l.bookId].title} are gone already, so nothing was undone.`;
    }
    if (l.kind === 'fair') {
      if (!fairNames(TAX_CENTER).includes(l.name)) return gone;
      const costs = new Set(logged.filter((x) => x.kind === 'expense').map((x) => x.id));
      if ((TAX_CENTER.businessExpenses || []).some((x) => x?.trip === l.name && !costs.has(x.id))) return `${l.name} has costs filed under it now, so nothing was undone.`;
    }
  }
  return '';
}

/** Take back exactly these, newest first. Call whyNotBack first. Returns how many came back. */
export async function takeBackEntries(logged = []) {
  if (isAuthor()) return 0;
  let undone = 0;
  let tax = false;
  let shops = false;
  for (const l of [...logged].reverse()) {
    if (['hist', 'ledger', 'refund', 'expense'].includes(l.kind)) { undone += takeBack([l]); continue; }
    if (l.kind === 'change') {
      await takeChangeBack(l, entriesContext());
      tax ||= !!l.tax;
      shops ||= !!l.shops;
      undone++;
      continue;
    }
    if (l.kind === 'bookcost') await changeBook(l.bookId, 'Expense removed', (s) => { s.expenses = s.expenses.filter((e) => e.id !== l.id); }).saved;
    else if (l.kind === 'print') await movePrintRun(l.bookId, -l.copies, -l.cost);
    else if (l.kind === 'shop') { await changeBook(l.bookId, 'Shop removed', (s) => { s.stores = s.stores.filter((x) => x.id !== l.id); }).saved; shops = true; }
    else if (l.kind === 'book') await dropBookRecord(l.bookId);
    else if (l.kind === 'fair') {
      TAX_CENTER.trips = (TAX_CENTER.trips || []).filter((t) => t.id !== l.id);
      if (TAX_CENTER.tripBudgets) delete TAX_CENTER.tripBudgets[l.name];
      await saveTaxCenter();
      tax = true;
    }
    undone++;
  }
  // Bank answers are put back one by one above, and saved together: one save brings the ledger into step.
  if (logged.some(onBank)) await bankNow()?.commit();
  repaint({ expenses: true, tax, shops: shops && Object.hasOwn(states, activeBook ?? '') });
  return undone;
}
