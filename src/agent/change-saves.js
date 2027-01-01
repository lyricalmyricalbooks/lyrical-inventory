// Saves what a change card says (change-rules.js) once the owner has said yes, and takes it back. Every job goes through
// the same function its own screen uses. What each one hands back is plain data for the journal: what Undo needs, and what
// the record looked like once saved, so an Undo never writes over something done since.
import { BOOKS, states } from '../core/store.js';
import { changeBook, sendRow } from '../actions/change-book.js';
import { correctSale, unvoidSale, voidSale } from '../actions/sales-ledger.js';
import { correctStoreEntry, storeSalePrice, voidStoreEntry } from '../actions/consignment-moves.js';
import { settlePayoutRequests, syncArtistSettlementSales } from '../features/dashboard.js';
import { processRecurringExpenses } from '../features/tax-records.js';
import { makeEventId } from '../core/sheet-queue.js';
import { createInvoice, createShopInvoice, madeInvoiceBlock, payInvoice, previewShopInvoice, removeMadeInvoice, reviseInvoice, undoPayment } from './invoice-actions.js';
import { applyArtistSettlement, undoArtistSettlement } from '../lib/artist-settlement.js';
import { consignmentPaymentRecord } from '../lib/consignment-fx.js';
import { consignmentSyncPayload, histMirrorForLedger } from '../lib/consignment.js';
import { deriveStockBreakdown, transferAuthorStock } from '../lib/inventory.js';
import { hasBackend } from '../lib/cloud-api.js';
import { paymentUndoBlock } from '../lib/invoice-actions.js';
import { getBookCurrencyCode, roundCents } from '../lib/money.js';
import { newRecurringId, normalizeRecurring, resumedLastInjected } from '../lib/recurring.js';
import { BANK_SAVES, takeBankBack, whyBankStays } from './change-bank-saves.js';
import { SETTING_SAVES, takeSettingBack, whyRuleStays } from './change-settings-saves.js';
import { findRecord, invoiceAfter, invoiceItems, invoiceTotals, lookChange, mark } from './change-rules.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { settleLedgerSalePaid } from '../core/store-ledger.js';

const plain = (v) => JSON.parse(JSON.stringify(v ?? null));
const at = (l) => ({ s: states[l.bookId], book: BOOKS[l.bookId] });
const GONE = 'Not all of this is on this device, so nothing was undone. Let the app sync and try again.';
const SINCE = 'It has been changed since, so nothing was undone.';
/** Old values back on a record: what it never had is taken off again. */
const putBack = (rec, before) => { for (const [k, v] of Object.entries(plain(before))) if (v === null) delete rec[k]; else rec[k] = v; };
const insert = (list, row, index) => { if (!list.some((x) => String(x.id) === String(row.id))) list.splice(Math.min(index, list.length), 0, row); };
const sheetRow = (book, e) => {
  if (hasBackend('sheets', sheetsUrl) && e.sheetsId) sendRow(() => consignmentSyncPayload(book, e));
};

/** Cancel an entry, or make it count again. */
async function flip(e, rec, cancel) {
  const marks = { voidedReason: 'Cancelled with the assistant' };
  await changeBook(e.bookId, cancel ? 'Entry cancelled with the assistant' : 'Entry brought back with the assistant', () => {
    if (e.on === 'shop_entry') voidStoreEntry(e.bookId, rec, cancel ? { marks } : { undo: true });
    else if (cancel) voidSale(e.bookId, rec, marks);
    else unvoidSale(e.bookId, rec);
    if (!cancel) delete rec.voidedReason;
  }).saved;
}

/** Correct an entry. Returns the old values of what moved, in the words correct itself takes. */
async function correct(e, rec) {
  const { s, book } = at(e);
  const old = {};
  if (e.day) old.day = rec.date || '';
  if (e.notes !== undefined) old.notes = rec.notes || '';
  if (e.qty) old.qty = rec.qty;
  const inv = rec.invoiceId && (s.invoices || []).find((i) => i.id === rec.invoiceId);
  if (inv) old.diverged = inv.ledgerDivergedAt || 0;
  await changeBook(e.bookId, 'Entry corrected with the assistant', () => {
    if (e.on === 'sale') {
      if (e.price) old.price = rec.price;
      if (e.channel) old.channel = rec.chan;
      correctSale(e.bookId, rec, { qty: e.qty, price: e.price, chan: e.channel, date: e.day, notes: e.notes });
    } else {
      if (e.rate !== undefined) old.rate = rec.rate;
      // The exact price goes back too: worked out again from a rounded share it could land a cent away.
      if (rec.type === 'Sale' && (e.qty || e.price || e.rate !== undefined)) old.price = storeSalePrice(rec, book);
      correctStoreEntry(e.bookId, rec, { date: e.day, notes: e.notes, qty: e.qty, rate: e.rate, price: e.price });
    }
    if (inv && e.diverged !== undefined) {
      if (e.diverged) inv.ledgerDivergedAt = e.diverged;
      else delete inv.ledgerDivergedAt;
    }
  }).saved;
  return old;
}

const costs = () => (TAX_CENTER.businessExpenses ||= []);
const plans = () => (TAX_CENTER.recurring ||= []);
/** Post what a subscription owes up to today, and say which lines that added. */
async function postCharges(sub) {
  const before = new Set(costs().map((x) => String(x.id)));
  processRecurringExpenses();
  await saveTaxCenter();
  return { posted: costs().filter((x) => !before.has(String(x.id)) && x.recurringId === sub.id).map((x) => x.id), until: sub.lastInjected || '' };
}
const dropCharges = (ids) => { const gone = new Set(ids.map(String)); TAX_CENTER.businessExpenses = costs().filter((x) => !gone.has(String(x.id))); };

/** A fair's new name follows its costs and its budget. */
function renameFair(from, to) {
  for (const x of costs()) if ((x.trip || '').trim() === from) x.trip = to;
  const budgets = TAX_CENTER.tripBudgets || {};
  if (budgets[from] != null) { budgets[to] = budgets[from]; delete budgets[from]; }
}

const SAVES = {
  ...BANK_SAVES, ...SETTING_SAVES,
  async cancel(e, { rec }) { await flip(e, rec, true); return { shops: e.on === 'shop_entry' }; },
  async bring_back(e, { rec }) { await flip(e, rec, false); return { shops: e.on === 'shop_entry' }; },
  async correct(e, { rec }) { return { old: await correct(e, rec), shops: e.on === 'shop_entry' }; },
  async shop_paid(e, { rec, line }) {
    const { s, book } = at(e);
    const code = getBookCurrencyCode(book);
    const paid = consignmentPaymentRecord({ amountDue: rec.amountDue, bookCur: code, payCur: code, payAmount: line.money, fxRate: 1, date: e.date });
    const store = (s.stores || []).find((x) => x.id === rec.storeId);
    const owed = Number(store?.amountOwed) || 0;
    await changeBook(e.bookId, 'Shop sale marked paid', () => {
      settleLedgerSalePaid(s, rec);
      // Only a payment that says something the row doesn't is kept on it, as the form does.
      if (Math.abs(paid.difference) >= 0.01) rec.payment = paid;
      sheetRow(book, rec);
    }).saved;
    return { owed: roundCents(owed - (Number(store?.amountOwed) || 0)), shops: true };
  },
  async invoice_paid(e, { rec, line }) {
    const code = getBookCurrencyCode(BOOKS[e.bookId]);
    return { pay: plain(payInvoice(rec.id, { amount: line.money, currency: code, date: e.date, rate: 1, method: e.method || '' })), shops: true, bills: true };
  },
  async bill_shop(e) { return made(e, createShopInvoice(previewShopInvoice(e.bookId, e.storeId), { dueDate: e.due })); },
  async new_invoice(e) {
    return made(e, createInvoice(e.bookId, { storeId: e.storeId, billTo: e.recipient, items: invoiceItems(e, e.bookId), totals: invoiceTotals(e), dueDate: e.due, notes: e.notes || '' }));
  },
  async change_invoice(e, { rec }) {
    const after = invoiceAfter(rec, e);
    const before = plain(Object.fromEntries(Object.keys(after).map((k) => [k, rec[k] ?? null])));
    reviseInvoice(e.bookId, rec.id, { ...after, items: after.items.map((i) => ({ ...i, bookId: i.bookId || e.bookId })) });
    return { before, bills: true };
  },
  async write_off(e) {
    const { writeOffCopies } = await import('../features/inventory-valuation.js');
    return { row: await writeOffCopies(e.bookId, { quantity: e.qty, date: e.date, reason: e.reason, evidence: e.evidence, notes: e.notes || '' }), tax: true };
  },
  to_author: (e) => handOver(e, e.qty),
  from_author: (e) => handOver(e, -e.qty),
  async author_paid(e) {
    const row = { id: makeEventId(), date: e.date, amount: e.amount, method: e.method || '', notes: e.notes || '', cur: getBookCurrencyCode(at(e).book) };
    await changeBook(e.bookId, 'Author paid', (s) => {
      (s.artistPayouts ||= []).push(row);
      settlePayoutRequests(e.bookId);
    }).saved;
    return { row: row.id, after: mark('author_payment', row) };
  },
  async settle_author(e, { plan }) {
    const { result: record, saved } = changeBook(e.bookId, 'Settled with the author', (s, book) => {
      const out = applyArtistSettlement(book, s, plan, { date: e.date, method: e.method || '', notes: '' });
      if (!out.ok) throw Error('Something between you and the author changed just now. Ask again for a fresh card.');
      settlePayoutRequests(e.bookId);
      syncArtistSettlementSales(e.bookId, out.record);
      return out.record;
    });
    await saved;
    return { row: record.id };
  },
  async undo_author_payment(e, { rec }) {
    const index = at(e).s.artistPayouts.indexOf(rec);
    await changeBook(e.bookId, 'Author payment undone', (s) => {
      s.artistPayouts.splice(index, 1);
      settlePayoutRequests(e.bookId);
    }).saved;
    return { row: plain(rec), index };
  },
  async remove_cost(e, { rec }) {
    const list = e.bookId ? states[e.bookId].expenses : costs();
    const index = list.indexOf(rec);
    if (e.bookId) await changeBook(e.bookId, 'Expense removed', () => { list.splice(index, 1); }).saved;
    else { list.splice(index, 1); await saveTaxCenter(); }
    return { row: plain(rec), index, tax: !e.bookId };
  },
  async new_subscription(e) {
    const sub = { ...normalizeRecurring({ desc: e.what, cat: e.category, currency: e.currency, amount: e.amount, startDate: e.date, endDate: e.end || '', frequency: e.every }), id: newRecurringId(), lastInjected: '' };
    plans().push(sub);
    const charged = await postCharges(sub);
    return { row: sub.id, ...charged, after: mark('subscription', sub), tax: true };
  },
  async change_subscription(e, { rec }) {
    const next = {
      ...(e.what ? { desc: e.what } : {}), ...(e.category ? { cat: e.category } : {}), ...(e.every ? { frequency: e.every } : {}), ...(e.end ? { endDate: e.end } : {}),
      ...(e.amount ? { rateChanges: normalizeRecurring({ rateChanges: [...(rec.rateChanges || []), { effectiveFrom: e.date, amount: e.amount }] }).rateChanges } : {}),
    };
    const before = plain(Object.fromEntries(Object.keys(next).map((k) => [k, rec[k] ?? null])));
    const from = rec.lastInjected || '';
    Object.assign(rec, next);
    return { before, from, ...await postCharges(rec), tax: true };
  },
  async pause_subscription(_e, { rec }) { rec.paused = true; await saveTaxCenter(); return { before: { paused: false }, tax: true }; },
  async resume_subscription(_e, { rec }) {
    const from = rec.lastInjected || '';
    // What fell due while it was paused stays skipped.
    rec.lastInjected = resumedLastInjected(rec);
    rec.paused = false;
    return { before: { paused: true }, from, ...await postCharges(rec), tax: true };
  },
  async stop_subscription(_e, { rec }) {
    const index = plans().indexOf(rec);
    plans().splice(index, 1);
    await saveTaxCenter();
    return { row: plain(rec), index, tax: true };
  },
  async change_fair(e, { rec, dates }) {
    const before = { name: rec.name, destination: rec.destination || '', startDate: rec.startDate || '', endDate: rec.endDate || '' };
    if (e.name && e.name !== rec.name) renameFair(String(rec.name).trim(), e.name);
    Object.assign(rec, { name: e.name || rec.name, destination: e.place || rec.destination || '', startDate: dates.start, endDate: dates.end });
    await saveTaxCenter();
    return { before, tax: true };
  },
  async remove_fair(_e, { rec }) {
    const name = String(rec.name || '').trim();
    const index = TAX_CENTER.trips.indexOf(rec);
    const filed = costs().filter((x) => (x.trip || '').trim() === name);
    const budget = TAX_CENTER.tripBudgets?.[name] ?? null;
    TAX_CENTER.trips.splice(index, 1);
    for (const x of filed) x.trip = '';
    if (budget !== null) delete TAX_CENTER.tripBudgets[name];
    await saveTaxCenter();
    return { row: plain(rec), index, filed: filed.map((x) => x.id), budget, tax: true };
  },
  async remove_shop(e) {
    const { stores } = at(e).s;
    const index = stores.findIndex((x) => x.id === e.storeId);
    const row = stores[index];
    await changeBook(e.bookId, 'Shop removed', () => { stores.splice(index, 1); }).saved;
    return { row: plain(row), index, shops: true };
  },
};
const made = (e, { invoice }) => ({ made: { bookId: e.bookId, invoiceId: invoice.id, num: invoice.num, updatedAt: invoice.updatedAt }, shops: true, bills: true });
async function handOver(e, delta) {
  const { result, saved } = changeBook(e.bookId, 'Copies moved to or from the author', (s, book) => transferAuthorStock(s, book, delta, e.notes || '', e.date));
  await saved;
  return { row: result.transfer.id };
}

/** Save one change. `fresh` reads the records as they are at that moment. Returns what Undo needs. */
export async function saveChange(e, fresh) {
  const ctx = fresh();
  const seen = lookChange(e, ctx);
  if (seen.stop) throw Error(seen.stop);
  const done = await SAVES[e.do](e, seen);
  // A bank line is saved with the others at the end of the card (settleBank), which marks how it was left. The context is
  // read again, as a setting is kept once it has been looked at.
  const now = e.id && e.on !== 'bank_line' && findRecord(e.id, fresh());
  return { kind: 'change', do: e.do, ...(e.bookId ? { bookId: e.bookId } : {}), ...(e.id ? { on: e.on, id: e.id } : {}), ...(now ? { after: mark(now.kind, now.rec) } : {}), ...done };
}

// ── TAKING IT BACK ───────────────────────────────────────────────────────────

/** The change that puts an entry back, for the three that are each other's opposite. */
function opposite(l) {
  const base = { type: 'change', on: l.on, id: l.id, bookId: l.bookId, mark: l.after };
  if (l.do === 'correct') return { ...base, do: 'correct', ...l.old };
  return { ...base, do: l.do === 'cancel' ? 'bring_back' : 'cancel' };
}
const subOf = (l) => plans().find((x) => String(x.id) === String(l.do === 'new_subscription' ? l.row : l.id.split(':').slice(2).join(':')));

/** Why one saved change can't be taken back now, or "". */
export function whyChangeStays(l, ctx) {
  const { s, book } = at(l);
  if (l.bookId && (!s || !book)) return GONE;
  if (l.bank || l.receipt) return whyBankStays(l);
  if (l.rule) return whyRuleStays(l);
  if (['cancel', 'bring_back', 'correct'].includes(l.do)) {
    const stop = lookChange(opposite(l), ctx).stop;
    return stop ? `${findRecord(l.id, ctx) ? (mark(l.on, findRecord(l.id, ctx).rec) === l.after ? stop : SINCE) : GONE}` : '';
  }
  if (l.pay) return paymentUndoBlock(s, l.pay);
  if (l.made) return madeInvoiceBlock(l.made);
  // Everything that left a record in place: it has to be there, and as it was left.
  if (['change_setting', 'shop_paid', 'change_invoice', 'change_fair', 'change_subscription', 'pause_subscription', 'resume_subscription'].includes(l.do)) {
    const now = findRecord(l.id, ctx);
    if (!now) return GONE;
    if (mark(now.kind, now.rec) !== l.after) return SINCE;
  }
  if (l.do === 'change_invoice' && ['paid', 'cancelled'].includes(findRecord(l.id, ctx).rec.status)) return SINCE;
  if (l.do === 'write_off') {
    if (!(s.ledger || []).some((r) => r.id === l.row && !r.voided)) return GONE;
  }
  if (l.do === 'to_author' || l.do === 'from_author') {
    const move = (s.stockTransfers || []).find((t) => t.id === l.row);
    if (!move) return GONE;
    const b = deriveStockBreakdown(s, book);
    if (move.delta > 0 ? b.authorHeld < move.delta : b.publisherOnHand < -move.delta) return `Some of those copies of ${book.title} have left since, so nothing was undone.`;
  }
  if (l.do === 'author_paid') {
    const row = (s.artistPayouts || []).find((p) => p.id === l.row);
    if (!row) return GONE;
    if (mark('author_payment', row) !== l.after || (s.artistPayouts || []).some((p) => !p.voided && p.settlement?.priorPayoutIds?.includes(l.row))) return SINCE;
  }
  if (l.do === 'settle_author' && !undoArtistSettlement(structuredClone(s), l.row).ok) return 'One of the sales it settled has changed since, so nothing was undone.';
  if (['new_subscription', 'change_subscription', 'resume_subscription'].includes(l.do)) {
    const sub = subOf(l);
    if (!sub) return GONE;
    if (mark('subscription', sub) !== l.after) return SINCE;
    if (l.posted.length || l.do === 'new_subscription') {
      if ((sub.lastInjected || '') !== l.until) return `${sub.desc} has been charged again since, so nothing was undone.`;
      const lines = costs().filter((x) => l.posted.includes(x.id));
      if (lines.length !== l.posted.length) return GONE;
      if (lines.some((x) => x.bankLine)) return `A charge for ${sub.desc} is matched to your bank now, so nothing was undone.`;
    }
  }
  if (l.do === 'remove_fair' && (TAX_CENTER.trips || []).some((t) => String(t?.name).trim().toLowerCase() === l.row.name.trim().toLowerCase())) return `${l.row.name} is in your fairs again already.`;
  if (l.do === 'change_fair' && l.before.name !== findRecord(l.id, ctx).rec.name && (TAX_CENTER.trips || []).some((t) => t?.name === l.before.name)) return `${l.before.name} is another fair now, so nothing was undone.`;
  if (l.do === 'remove_shop' && (s.stores || []).some((x) => String(x.name).trim().toLowerCase() === l.row.name.trim().toLowerCase())) return `${l.row.name} is on this book’s list again already.`;
  return '';
}

/** Take one saved change back. Call whyChangeStays first. */
export async function takeChangeBack(l, ctx) {
  if (l.bank || l.receipt) return takeBankBack(l);
  if (l.group || l.rule) return takeSettingBack(l);
  const now = l.id ? findRecord(l.id, ctx)?.rec : null;
  // What has a step of its own goes back through that.
  switch (l.do) {
    case 'cancel': case 'bring_back': return flip(l, now, l.do === 'bring_back');
    case 'correct': return void await correct(opposite(l), now);
    case 'invoice_paid': return undoPayment(l.pay);
    case 'bill_shop': case 'new_invoice': return removeMadeInvoice(l.made);
    case 'change_invoice': return void reviseInvoice(l.bookId, now.id, l.before);
  }
  if (l.bookId) await changeBook(l.bookId, 'Undone with the assistant', () => putRecordsBack(l, now)).saved;
  else putRecordsBack(l, now);
  if (l.tax) await saveTaxCenter();
}

/** The records as they were before one saved change. */
function putRecordsBack(l, now) {
  const { s, book } = at(l);
  switch (l.do) {
    case 'shop_paid': {
      now.status = 'pending'; now.paid = 'pending';
      delete now.payment;
      const store = (s.stores || []).find((x) => x.id === now.storeId);
      if (store) store.amountOwed = roundCents((Number(store.amountOwed) || 0) + l.owed);
      const twin = histMirrorForLedger(s, now);
      if (twin) twin.paidState = 'pending';
      sheetRow(book, now);
      break;
    }
    case 'write_off':
      voidStoreEntry(l.bookId, s.ledger.find((r) => r.id === l.row));
      TAX_CENTER.businessExpenses = costs().filter((x) => x.id !== l.row);
      break;
    case 'to_author': case 'from_author': {
      const move = s.stockTransfers.find((t) => t.id === l.row);
      s.authorStock = Math.max(0, deriveStockBreakdown(s, book).authorHeld - move.delta);
      s.stockTransfers = s.stockTransfers.filter((t) => t !== move);
      break;
    }
    case 'author_paid': s.artistPayouts = s.artistPayouts.filter((p) => p.id !== l.row); settlePayoutRequests(l.bookId); break;
    case 'settle_author': {
      const record = s.artistPayouts.find((p) => p.id === l.row && !p.voided);
      if (!undoArtistSettlement(s, l.row).ok) throw Error(SINCE);
      settlePayoutRequests(l.bookId);
      syncArtistSettlementSales(l.bookId, record);
      break;
    }
    case 'undo_author_payment': insert(s.artistPayouts ||= [], l.row, l.index); settlePayoutRequests(l.bookId); break;
    case 'remove_cost': insert(l.bookId ? (s.expenses ||= []) : costs(), l.row, l.index); break;
    case 'new_subscription': dropCharges(l.posted); TAX_CENTER.recurring = plans().filter((x) => x.id !== l.row); break;
    case 'change_subscription': case 'resume_subscription':
      dropCharges(l.posted);
      if (l.posted.length) now.lastInjected = l.from;
      putBack(now, l.before);
      break;
    case 'pause_subscription': now.paused = false; break;
    case 'stop_subscription': insert(plans(), l.row, l.index); break;
    case 'change_fair':
      if (l.before.name !== now.name) renameFair(now.name, String(l.before.name).trim());
      Object.assign(now, l.before);
      break;
    case 'remove_fair': {
      insert(TAX_CENTER.trips ||= [], l.row, l.index);
      for (const x of costs()) if (l.filed.includes(x.id) && !x.trip) x.trip = l.row.name;
      if (l.budget !== null) (TAX_CENTER.tripBudgets ||= {})[l.row.name] = l.budget;
      break;
    }
    case 'remove_shop': insert(s.stores ||= [], l.row, l.index); break;
    default: throw Error('That can not be undone here.');
  }
}
