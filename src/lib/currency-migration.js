// Restating a book's money into a different currency.
//
// THE BUG THIS EXISTS TO FIX
// Every monetary number on a book — h.price, e.amountDue, s.revenue,
// book.listPrice, … — is stored as a bare Number. Nothing on the record says
// what currency it is in; the app infers it at render time from the book's
// CURRENT `currency` field. That works right up until someone edits that field:
// the instant a book flips €→CA$, a €32 sale recorded last year starts
// rendering as CA$32 and summing into CAD totals. No number moved, but every
// figure downstream is now wrong, silently and retroactively.
//
// THE FIX
// 1. Stamp records with the currency they are actually denominated in (`cur`),
//    so the inference stops being a guess.
// 2. When the book currency changes, RESTATE the stored numbers into the new
//    currency at a real FX rate instead of relabelling them.
// 3. Keep the pre-conversion value and rate on each record (`_fx`) so the move
//    is auditable and — critically — so re-running can never double-convert.
//
// Kept DOM- and Firestore-free so the money math can be unit-tested without a
// browser. features/book-currency.js owns the dialog, the rate fetching and the persistence.

import { localDay } from './calendar-day.js';
import { roundCents, normalizeCurrencyCode, CODE_TO_SYMBOL } from './money.js';
import { keyRows, rowsByKey } from './merge-state.js';

// Amounts that are NOT the book's native currency and must never be swept up in
// a restatement:
//   • hist[].shippingPaid  — customer-paid shipping is natively CAD (see
//     the old design guide "Shipping Fees Currency Invariant"); FX-converting it is a bug.
//   • hist[].payment.{currency,amount,rate} — the foreign cash actually handed
//     over. Self-describing and historically true; restating it would rewrite
//     what the customer paid.
//   • expenses[] / invoices[] — already carry their own `currency` field.
// Only `payment.convertedTotal` moves, because that one IS denominated in the
// book's native currency.

// Money-bearing paths on the BOOK record itself.
const BOOK_FIELDS = [
  { key: 'listPrice', label: 'List price' },
  { key: 'productionCost', label: 'Production cost' },
];

// ── Currency stamping ────────────────────────────────────────────────────────

// The currency an entry's own amounts are denominated in. Prefers the explicit
// stamp; falls back to the book's current currency for legacy records written
// before stamping existed (which is exactly the assumption that breaks on a
// currency change — hence `stampNativeCurrency` below).
export function entryCurrencyCode(entry, book) {
  if (entry && entry.cur) return normalizeCurrencyCode(entry.cur, 'CAD');
  return bookCurrencyCode(book);
}

// The book's currency as an ISO code. `book.currency` is stored as a display
// symbol ('€', 'CA$'), so it always needs normalizing before use in math.
export function bookCurrencyCode(book) {
  return normalizeCurrencyCode((book && book.currency) || 'EUR', 'EUR');
}

// The symbol form, for writing back to `book.currency`.
export function codeToBookSymbol(code) {
  const c = normalizeCurrencyCode(code, 'CAD');
  return CODE_TO_SYMBOL[c] || c;
}

// The property a field's stamp lives under. Almost everything uses `cur`, the
// generic stamp this lib introduces — but expenses already had their own
// self-describing `currency` field before this lib existed (see `e.currency ||
// cur` throughout the app), so a legacy expense missing THAT field is stamped
// on `currency` too, to match what the rest of the app already reads.
const curKeyOf = (f) => (f && f.curKey) || 'cur';
const curOf = (f) => f.record[curKeyOf(f)];

// True when every native-denominated record already declares its currency.
// Until this is true, a currency change is silently destructive.
export function isFullyStamped(state, book) {
  return collectNativeAmounts(state, book).every(f => !!curOf(f));
}

// Write the currency stamp onto every native-denominated record without
// touching a single number. Two uses:
//   • Right before a conversion, to pin down what the numbers mean.
//   • As the "relabel only" repair, when the stored numbers were always in the
//     new currency and only the label was wrong.
// Returns the number of records stamped.
export function stampNativeCurrency(state, book, code) {
  const cur = normalizeCurrencyCode(code, 'CAD');
  let stamped = 0;
  for (const f of collectNativeAmounts(state, book)) {
    if (curOf(f) !== cur) { f.record[curKeyOf(f)] = cur; stamped++; }
  }
  return stamped;
}

// ── Field collection ─────────────────────────────────────────────────────────

// Every amount on a book + its state that is denominated in the book's native
// currency, as addressable get/set descriptors. This list IS the definition of
// "what a currency change has to move" — anything missing from it silently
// keeps its old value and corrupts the books, so new money fields belong here.
//
// Each descriptor: { scope, label, date, record, curKey, get(), set(v) }
//   record — the object carrying the currency stamp (grouped so one sale's
//            price and its convertedTotal share a single stamp).
//   curKey — property name the stamp lives under. Defaults to 'cur'; see
//            curKeyOf() above for why expenses use 'currency' instead.
//   date   — YYYY-MM-DD used to pick a historical rate; '' when undated.
export function collectNativeAmounts(state, book) {
  const out = [];
  const s = state || {};

  const push = (scope, label, record, key, date, holder, curKey) => {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') return;
    const target = holder || record;
    const v = Number(target[key]);
    if (!Number.isFinite(v) || v === 0) return;
    out.push({
      scope, label, record, date: date || '', curKey: curKey || 'cur',
      get: () => Number(target[key]) || 0,
      set: (n) => { target[key] = n; },
    });
  };

  if (book) {
    for (const f of BOOK_FIELDS) push('book', f.label, book, f.key, '');
    for (const [i, tier] of (book.profitTiers || []).entries()) {
      if (Number.isFinite(tier.revenueUpTo) && tier.revenueUpTo > 0) {
        push('book', `Profit tier ${i + 1} cap`, book, 'revenueUpTo', '', tier);
      }
    }
  }

  for (const h of (s.hist || [])) {
    push('hist', `Sale ${h.num || ''} unit price`, h, 'price', h.date);
    // The native-currency side of a foreign payment. `payment.amount` and
    // `payment.currency` stay untouched — that's the cash the customer handed
    // over and it did not change.
    if (h.payment && Number(h.payment.convertedTotal)) {
      push('hist', `Sale ${h.num || ''} converted total`, h, 'convertedTotal', h.date, h.payment);
    }
    // h.shippingPaid deliberately omitted — CAD invariant.
  }

  for (const t of (s.artistTransfers || [])) {
    push('transfer', `Transfer ${t.num || ''} unit price`, t, 'price', t.date);
    push('transfer', `Transfer ${t.num || ''} total`, t, 'total', t.date);
    if (t.payment && Number(t.payment.convertedTotal)) {
      push('transfer', `Transfer ${t.num || ''} converted total`, t, 'convertedTotal', t.date, t.payment);
    }
  }

  for (const e of (s.ledger || [])) {
    push('ledger', `${e.type || 'Ledger'} · ${e.storeName || ''} amount due`, e, 'amountDue', e.date);
    // A consignment payment that arrived in another currency (or short): the
    // cash side (`payment.amount/currency`) stays, the book-currency side moves.
    // The shop's own price (`e.sale`) is foreign cash and is left alone too.
    if (e.payment && Number(e.payment.convertedTotal)) {
      push('ledger', `${e.type || 'Ledger'} · ${e.storeName || ''} payment received`, e, 'convertedTotal', e.payment.date || e.date, e.payment);
    }
    if (e.payment && Number(e.payment.difference)) {
      push('ledger', `${e.type || 'Ledger'} · ${e.storeName || ''} payment difference`, e, 'difference', e.payment.date || e.date, e.payment);
    }
  }

  for (const st of (s.stores || [])) {
    push('store', `${st.name || 'Store'} owed`, st, 'amountOwed', '');
  }

  for (const p of (s.artistPayouts || [])) {
    push('payout', `Artist payout ${p.date || ''}`, p, 'amount', p.date);
    // Same split as a sale: `payment.currency/amount/rate` is the cash that
    // actually changed hands and is left alone, while convertedTotal is
    // denominated in the book's currency and has to move with it.
    if (p.payment && Number(p.payment.convertedTotal)) {
      push('payout', `Artist payout ${p.date || ''} converted total`, p, 'convertedTotal', p.date, p.payment);
    }
  }

  // What the artist owes the shop, and the slices of it already netted against
  // payouts, move together. Each slice is restated at its DEBT's date (not the
  // payout's) so debt and offsets use one rate and the open balance can't drift.
  const debtDate = new Map();
  for (const r of (s.artistReceivables || [])) {
    debtDate.set(String(r.id), r.date || '');
    push('receivable', `Artist debt ${r.date || ''}`, r, 'amount', r.date);
  }
  for (const p of (s.artistPayouts || [])) {
    for (const o of (p.offsets || [])) {
      push('receivable', `Artist debt netted ${p.date || ''}`, o, 'amount', debtDate.get(String(o.id)) || p.date);
    }
    for (const payment of (p.receivablePayments || [])) {
      push('receivable', `Artist debt collected ${p.date || ''}`, payment, 'amount', debtDate.get(String(payment.id)) || p.date);
    }
  }

  // Outstanding payout requests are quoted in the book's currency too. Missing
  // them left a pending request showing its old number under the new symbol.
  // They stamp on `currency` (their own pre-existing field), not `cur` — the
  // same reason legacy expenses do.
  for (const r of (s.payoutRequests || [])) {
    if (r.settled) continue;
    const rDate = r.requestedAt ? localDay(r.requestedAt) : '';
    push('request', `Payout request ${rDate}`, r, 'amount', rDate, null, 'currency');
    // The paid-to-date baseline this request is measured against. Restated with
    // it, or "paid since the request" would subtract the old currency's total
    // from the new one's and never settle.
    push('request', `Payout request ${rDate} baseline`, r, 'paidAtRequest', rDate, null, 'currency');
  }

  // Expenses are normally self-describing (their own `currency` field, set at
  // entry time) and deliberately excluded above — restating them would rewrite
  // a cost that was genuinely paid in another currency. But rows created
  // before that field existed (e.g. backfillGratuityExpenses on a legacy book)
  // have none, and the rest of the app falls back to `e.currency || book
  // currency` when reading them — the exact bare-number-plus-inferred-currency
  // pattern this whole file exists to fix. Only THOSE rows are native amounts;
  // anything with a `currency` already is left alone as foreign/self-describing.
  for (const e of (s.expenses || [])) {
    if (e.currency) continue;
    push('expense', `Expense · ${e.desc || 'untitled'}`, e, 'amount', e.date, null, 'currency');
  }

  // Rollups. Recomputed from history on the next recomputeAfters(), but
  // converting them keeps every screen correct in the interim.
  push('totals', 'Lifetime revenue', s, 'revenue', '');
  for (const [chan, st] of Object.entries(s.chStats || {})) {
    push('totals', `${chan} revenue`, st, 'revenue', '');
  }

  return out;
}

// ── Planning ─────────────────────────────────────────────────────────────────

// Build (but do not apply) a restatement of every native amount from `from` to
// `to`. `rateFor(date)` returns the rate to use for a record dated `date` —
// pass a constant function for a single flat rate, or a date→rate lookup for
// per-entry historical rates.
//
// Records already stamped `to` are SKIPPED, not re-converted. That is what
// makes this safe to re-run after a half-finished migration (offline tab, lost
// connection mid-apply) without doubling anyone's revenue.
export function planCurrencyChange(/** @type {{ state?: import('../types/ledger').BookState, book?: import('../types/ledger').Book, from?: any, to?: any, rateFor?: any, skip?: any }} */ { state, book, from, to, rateFor, skip }) {
  const fromCode = normalizeCurrencyCode(from, 'CAD');
  const toCode = normalizeCurrencyCode(to, 'CAD');
  const getRate = typeof rateFor === 'function' ? rateFor : () => Number(rateFor) || 0;
  const shouldSkip = typeof skip === 'function' ? skip : () => false;

  const changes = [];
  const skipped = [];
  let missingRate = 0;

  for (const f of collectNativeAmounts(state, book)) {
    if (shouldSkip(f)) continue;
    if (curOf(f) && normalizeCurrencyCode(curOf(f), '') === toCode) {
      skipped.push(f);
      continue;
    }
    if (curOf(f) && normalizeCurrencyCode(curOf(f), '') !== fromCode) continue;
    const rate = Number(getRate(f.date)) || 0;
    if (rate <= 0) { missingRate++; continue; }
    const before = f.get();
    changes.push({ field: f, rate, before, after: roundCents(before * rate) });
  }

  const byKey = rowsByKey('hist', state?.hist || []);
  const settlementLinks = (state?.artistPayouts || []).flatMap(p =>
    !p.voided && p.settlement ? p.settlement.heldSales.map(link => ({ link, row: byKey.get(link.key) })) : []);

  // ⚡ Bolt Optimization: Replace .reduce() with imperative loop to avoid function allocation
  let sumBefore = 0;
  let sumAfter = 0;
  for (let i = 0; i < changes.length; i++) {
    sumBefore += changes[i].before;
    sumAfter += changes[i].after;
  }

  return {
    state, settlementLinks,
    from: fromCode,
    to: toCode,
    changes,
    skipped,
    missingRate,
    // Sums are indicative (they mix scopes) but give the dialog a headline the
    // publisher can sanity-check against what they expect to see.
    totalBefore: roundCents(sumBefore),
    totalAfter: roundCents(sumAfter),
  };
}

// ── Applying ─────────────────────────────────────────────────────────────────

// Apply a plan in place. Each touched record gets:
//   cur  — the currency its numbers are now in
//   _fx  — { from, to, rate, at } audit trail of the move
// Returns { converted, stamped } counts.
export function applyCurrencyChange(plan, /** @type {{ at?: any }} */ { at } = {}) {
  if (!plan || !plan.changes) return { converted: 0, stamped: 0 };
  const when = at || new Date().toISOString();
  const touched = new Set();

  for (const c of plan.changes) {
    c.field.set(c.after);
    const rec = c.field.record;
    if (!touched.has(rec)) {
      touched.add(rec);
      rec[curKeyOf(c.field)] = plan.to;
      rec._fx = { from: plan.from, to: plan.to, rate: c.rate, at: when };
    }
  }
  // Records that were already in the target currency still need the stamp, so a
  // later change can tell them apart from unstamped legacy rows.
  for (const f of plan.skipped) {
    if (!curOf(f)) { f.record[curKeyOf(f)] = plan.to; touched.add(f.record); }
  }

  // Currency restatement changes history's content keys. Refresh only links
  // whose exact source existed before migration; a deleted/edited sale stays
  // an error on Undo. The original receipt's cash currency and wording remain.
  const keys = keyRows('hist', plan.state?.hist || []);
  for (const { link, row } of (plan.settlementLinks || [])) {
    const index = plan.state.hist.indexOf(row);
    if (row && index >= 0) link.key = keys[index];
  }

  return { converted: plan.changes.length, stamped: touched.size };
}

// Append a change to the book's currency audit log. Bounded so a book that gets
// toggled repeatedly can't grow an unbounded array in a Firestore document.
export function appendCurrencyLog(book, entry) {
  if (!book) return;
  if (!Array.isArray(book.currencyLog)) book.currencyLog = [];
  book.currencyLog.push({ at: new Date().toISOString(), ...entry });
  if (book.currencyLog.length > 20) book.currencyLog = book.currencyLog.slice(-20);
}

// ── Detection ────────────────────────────────────────────────────────────────

// The currency a legacy (unstamped) sale was RECORDED in, inferred from its
// payment metadata — or null when the row carries no evidence.
//
// buildPaymentMeta writes `amount === convertedTotal` with `rate: null` for
// exactly one case: the customer paid in the book's own native currency. So a
// row saying "paid EUR 32, converted total 32" is a row that was written while
// this book WAS in euros. That fingerprint survives a currency change untouched
// — which is what lets the app spot history stranded by a change made before
// stamping existed. A foreign payment (rate set, amount ≠ convertedTotal) says
// nothing about the native currency and is ignored.
export function inferRecordedCurrency(entry) {
  if (!entry) return null;
  if (entry.cur) return normalizeCurrencyCode(entry.cur, null);
  const p = entry.payment;
  if (!p || !p.currency) return null;
  if (p.rate) return null;
  const amount = Number(p.amount), converted = Number(p.convertedTotal);
  if (!Number.isFinite(amount) || !Number.isFinite(converted) || amount === 0) return null;
  if (Math.abs(amount - converted) > 0.005) return null;
  return normalizeCurrencyCode(p.currency, null);
}

// Does this book's stored history disagree with its current currency?
//
// Two signals, strongest first:
//   'stamp'   — records explicitly stamped with a different currency.
//   'payment' — unstamped legacy rows whose payment metadata betrays the
//               currency they were written under (see inferRecordedCurrency).
// Either way it means the label was changed but the numbers never were.
// Returns { mismatched, code, source } — `code` is the currency the stranded
// records are actually in.
export function detectCurrencyMismatch(state, book) {
  const bookCode = bookCurrencyCode(book);

  const stamped = new Map();
  for (const f of collectNativeAmounts(state, book)) {
    const c = curOf(f) ? normalizeCurrencyCode(curOf(f), '') : '';
    if (c && c !== bookCode) stamped.set(c, (stamped.get(c) || 0) + 1);
  }
  if (stamped.size) {
    const [code, mismatched] = [...stamped.entries()].sort((a, b) => b[1] - a[1])[0];
    return { mismatched, code, source: 'stamp' };
  }

  const inferred = new Map();
  for (const h of ((state && state.hist) || [])) {
    if (h.voided) continue;
    const c = inferRecordedCurrency(h);
    if (c && c !== bookCode) inferred.set(c, (inferred.get(c) || 0) + 1);
  }
  if (inferred.size) {
    const [code, mismatched] = [...inferred.entries()].sort((a, b) => b[1] - a[1])[0];
    return { mismatched, code, source: 'payment' };
  }

  return { mismatched: 0, code: null, source: null };
}

// A one-line human summary of what a plan will do, for the confirm dialog.
export function describePlan(plan) {
  if (!plan) return '';
  const n = plan.changes.length;
  if (n === 0 && plan.missingRate) return `Nothing converted — ${plan.missingRate} amount${plan.missingRate === 1 ? '' : 's'} skipped, no rate available.`;
  if (n === 0) return `Nothing to convert — every amount is already in ${plan.to}.`;
  const parts = [`${n} amount${n === 1 ? '' : 's'} will be restated from ${plan.from} to ${plan.to}`];
  if (plan.skipped.length) parts.push(`${plan.skipped.length} already in ${plan.to} (left alone)`);
  if (plan.missingRate) parts.push(`${plan.missingRate} skipped — no rate available`);
  return parts.join(' · ');
}
