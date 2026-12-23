// Which recorded sales a deposit is made of. Pure and tested.
//
// A Stripe payout is several card sales, in the order they were taken, less
// Stripe's fee on each. So a payout is matched to a run of card sales next to
// each other in time whose money after fees adds up to the cent. A shop that
// pays for a few months at once is matched the same way, on the shop's own sales.
//
// Nothing here guesses at an amount that nearly fits: a payout with no run that
// adds up is left without a match, because a wrong link is worse than none.

import { toCents, fromCents } from './cents.js';
import { normalizeCurrencyCode } from './money.js';
import { stripeChargeOfRow } from './money-trail.js';

/** Stripe's Canadian card fee, used only for a sale whose real fee isn't known yet. */
const FEE_RATE = 0.029;
const FEE_FIXED = 30;
/** What Stripe adds for a card from abroad, for changing currency, and for both. */
const FEE_EXTRAS = [0.008, 0.02, 0.028];

const RUN_DAYS = 14;
const STORE_DAYS = 190;
const LONGEST_RUN = 60;

const day = iso => {
  const t = Date.parse(`${String(iso || '').slice(0, 10)}T12:00:00Z`);
  return Number.isFinite(t) ? Math.round(t / 86400000) : NaN;
};
const upper = v => String(v || '').toUpperCase();
const unique = list => [...new Set(list.filter(Boolean))];
const localDay = ms => {
  const d = new Date(ms);
  return Number.isFinite(d.getTime()) ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : '';
};

/** What a card sale brings to the bank, from its rows: the fee is known, worked out, or can't be told (`net` null). */
function cardMoney(rows, currency) {
  const charged = rows.filter(r => r.charge);
  if (charged.length === rows.length) {
    const pays = rows.map(r => r.h.payment);
    if (pays.every(p => p && upper(p.currency) === currency && Number(p.amount) > 0)) {
      const gross = pays.reduce((s, p) => s + toCents(p.amount), 0);
      if (pays.every(p => upper(p.feeCurrency) === currency && Number(p.fee) >= 0)) {
        const fee = pays.reduce((s, p) => s + toCents(p.fee), 0);
        return { gross, fee, net: gross - fee, known: true };
      }
      return workedOut(gross);
    }
    return { gross: 0, fee: 0, net: null, known: false };
  }
  // A website order: the order's total sits on one of its rows. Part paid by
  // gift card or partly refunded, the card's share can't be told from here.
  const gross = rows.reduce((s, r) => s + toCents(r.h.totalPaid), 0);
  const unclear = rows.some(r => Number(r.h.giftCardPaid) > 0 || Number(r.h.webRefundCAD) > 0);
  return currency === 'CAD' && gross > 0 && !unclear ? workedOut(gross) : { gross, fee: 0, net: null, known: false };
}

function workedOut(gross) {
  const fee = Math.round(gross * FEE_RATE) + FEE_FIXED;
  return { gross, fee, net: gross - fee, known: false };
}

/**
 * Every payment taken through Stripe, one entry per charge or website order,
 * however many books it was for. `members` lists the ledger rows it stands for.
 * @param {Record<string, any>} states
 * @param {Record<string, any>} books
 * @param {{ currency?: string, rowId: (bookId: string, h: any) => string }} opts
 */
export function cardSales(states, books, { currency = 'CAD', rowId }) {
  const groups = new Map();
  for (const [bookId, state] of Object.entries(states || {})) {
    for (const h of state?.hist || []) {
      if (!h || h.voided || h.consignmentLink || h.gratuity === true) continue;
      const charge = stripeChargeOfRow(h);
      const web = String(h.webOrderId || '');
      if (!charge && !(web && /^website(\s*·\s*(stripe|card).*)?$/i.test(String(h.notes || '').trim()))) continue;
      const key = web ? `web:${web}` : `ch:${charge}`;
      const list = groups.get(key) || [];
      list.push({ bookId, h, charge });
      groups.set(key, list);
    }
  }
  const out = [];
  for (const rows of groups.values()) {
    const money = cardMoney(rows, currency);
    const titles = unique(rows.map(r => books?.[r.bookId]?.title || r.bookId));
    const first = rows[0];
    const members = rows.map(r => rowId(r.bookId, r.h));
    out.push({
      id: members[0], members,
      kind: 'sale', card: true, answer: 'payout',
      bookId: first.bookId, bookTitle: titles.join(', '),
      date: String(first.h.date || '').slice(0, 10),
      order: String(first.h.recordedAt || ''),
      ...money, currency,
      charges: unique(rows.map(r => r.charge)), webOrder: String(first.h.webOrderId || ''),
      channel: String(first.h.chan || ''),
      label: unique([titles.join(', '), first.h.chan || 'Card sale', first.h.num]).join(' · '),
    });
  }
  for (const [bookId, state] of Object.entries(states || {})) {
    for (const inv of state?.invoices || []) {
      if (!inv?.stripeChargeId || inv.voided || inv.status === 'void' || normalizeCurrencyCode(inv.currency, 'CAD') !== currency) continue;
      const gross = toCents(inv.total);
      if (gross <= 0) continue;
      const id = invoiceId(bookId, inv);
      out.push({
        id, members: [id], kind: 'invoice', card: true, answer: 'payout', bookId,
        bookTitle: books?.[bookId]?.title || bookId,
        date: localDay(inv.paidAt) || String(inv.date || '').slice(0, 10), order: '',
        ...workedOut(gross), currency, channel: 'Invoice', charges: [String(inv.stripeChargeId)],
        storeName: String(inv.storeName || ''), invoiceNum: String(inv.num || inv.invoiceNum || ''),
        label: unique([inv.num || inv.invoiceNum || 'Invoice', inv.storeName]).join(' · '),
      });
    }
  }
  return out;
}

/** The pool id of an invoice. */
export function invoiceId(bookId, inv) {
  return `inv:${bookId}:${inv.id || inv.num || inv.invoiceNum || `${inv.storeName}-${inv.date}`}`;
}

/** What shops owe or paid for copies sold, one entry per sale the shop reported. */
export function storeSales(states, books, { bookCurrency }) {
  const out = [];
  for (const [bookId, state] of Object.entries(states || {})) {
    // A sale that is on an invoice is matched through the invoice.
    const invoiced = new Set((state?.invoices || []).filter(i => i && !i.voided && i.status !== 'void')
      .flatMap(i => (i.items || []).map(it => String(it?._ledgerId || ''))).filter(Boolean));
    for (const l of state?.ledger || []) {
      if (!l || l.voided || l.type !== 'Sale' || !(Number(l.amountDue) > 0) || invoiced.has(String(l.id))) continue;
      const cents = toCents(l.amountDue);
      const id = `consale:${bookId}:${l.sheetsId || l.id}`;
      const title = books?.[bookId]?.title || bookId;
      out.push({
        id, members: [id], kind: 'store_sale', answer: 'consignment', bookId, bookTitle: title,
        date: String(l.date || '').slice(0, 10), order: String(l.id || ''),
        gross: cents, fee: 0, net: cents, known: true,
        currency: normalizeCurrencyCode(l.cur, bookCurrency(bookId)), storeName: String(l.storeName || ''),
        label: unique([l.storeName || 'Shop', title]).join(' · '),
        sublabel: l.paid === 'paid' ? 'Copies sold by the shop' : 'Copies sold by the shop, not marked paid yet',
      });
    }
  }
  return out;
}

/** Whether a run whose real fees aren't all known comes to this amount at Stripe's usual rates. */
function fitsAtUsualFees(want, run, net) {
  const off = net - want;
  const slack = 1 + Math.floor(run.length / 2);
  if (Math.abs(off) <= slack) return true;
  if (run.length > 3) return false;
  return run.some(s => !s.known && FEE_EXTRAS.some(x => Math.abs(off - Math.round(s.gross * x)) <= 1));
}

/**
 * The run of sales, next to each other in time, that adds up to a deposit, or
 * null when none does or when it can't be told which of several is meant.
 * @param {number} want  the deposit in cents
 * @param {string} date  the day it reached the bank
 * @param {any[]} sales
 * @param {{ used?: Set<string> | null, days?: number }} [opts]
 * @returns {{ items: any[], known: boolean, net: number, fee: number, gross: number } | null}
 */
export function findRun(want, date, sales, { used = null, days = RUN_DAYS } = {}) {
  const at = day(date);
  if (!Number.isFinite(at) || want <= 0) return null;
  const near = (sales || []).filter(s => {
    if (used && s.members.some(m => used.has(m))) return false;
    const gap = at - day(s.date);
    return gap >= 0 && gap <= days;
  }).sort((a, b) => (a.date + a.order < b.date + b.order ? -1 : 1));
  const fits = [];
  for (let i = 0; i < near.length; i++) {
    let net = 0;
    for (let j = i; j < near.length && j - i < LONGEST_RUN; j++) {
      // One sale whose money can't be told makes every run through it a guess.
      if (near[j].net === null) break;
      net += near[j].net;
      const items = near.slice(i, j + 1);
      const known = items.every(s => s.known);
      if (known ? Math.abs(net - want) <= 1 : fitsAtUsualFees(want, items, net)) {
        fits.push({ items, known, net, fee: items.reduce((s, x) => s + x.fee, 0), gross: items.reduce((s, x) => s + x.gross, 0) });
      }
      if (net > want * 1.05 + 100) break;
    }
  }
  const sure = fits.filter(f => f.known);
  const pick = sure.length ? sure : fits;
  if (!pick.length) return null;
  // Several fit: fine when they are the same sum of the same number of sales
  // (two copies sold for the same price), where the oldest was paid first.
  if (pick.some(f => f.items.length !== pick[0].items.length || f.gross !== pick[0].gross)) return null;
  return pick[0];
}

const money = cents => `$${fromCents(cents).toFixed(2)}`;
const shortDay = iso => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** A run as something a deposit can be matched to. */
function runMatch(run, want, { answer, one, many }) {
  const { items } = run;
  const ids = items.flatMap(s => s.members);
  const from = items[0].date;
  const to = items[items.length - 1].date;
  const titles = unique(items.flatMap(s => String(s.bookTitle || '').split(', ')));
  const shown = titles.length > 3 ? `${titles.slice(0, 2).join(', ')} and ${titles.length - 2} more` : titles.join(', ');
  const fees = run.fee > 0 ? `${money(run.gross)} less ${run.known ? '' : 'about '}${money(run.gross - want)} in fees` : '';
  return {
    id: ids.length > 1 ? `batch:${ids.join('+')}` : ids[0],
    ids, items, answer,
    kind: items.length > 1 ? 'payout_batch' : items[0].kind,
    bookId: titles.length === 1 ? items[0].bookId : '',
    amount: fromCents(want), cents: want, diffCents: Math.abs(run.net - want),
    date: to, daysApart: 0,
    label: items.length > 1 ? `${items.length} ${many} · ${shown}` : `${one}${items[0].label}`,
    sublabel: [from === to ? shortDay(to) : `${shortDay(from)} to ${shortDay(to)}`, fees].filter(Boolean).join(' · '),
    score: run.known ? 98 : 90,
  };
}

/** The card sales a Stripe payout is made of. */
export function matchCardPayout(want, date, pool, used) {
  const run = findRun(want, date, (pool || []).filter(s => s.card), { used });
  return run ? runMatch(run, want, { answer: 'payout', one: '', many: 'card sales' }) : null;
}

/** The sales a shop is paying for, when its name is on the deposit. */
export function matchStorePayment(want, date, pool, storeName, used) {
  if (!storeName) return null;
  const run = findRun(want, date, (pool || []).filter(s => s.kind === 'store_sale' && s.storeName === storeName), { used, days: STORE_DAYS });
  return run ? runMatch(run, want, { answer: 'consignment', one: '', many: `sales at ${storeName}` }) : null;
}
