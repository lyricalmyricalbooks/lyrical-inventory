// Money records for the one search box (src/features/app-search.js): business
// expenses, book expenses, invoices and sales, found by what they say (shop,
// description, reference, invoice number, customer) or by an amount typed as
// "23.50" or "$23.5". Each result carries a money ref that opens the exact row
// through src/features/money-links.js.
//
// Pure and tested (tests/money-search.test.js). Nothing here is stored.
import { foldText } from './app-search.js';
import { trailDay } from './money-trail.js';

export const MONEY_SEARCH_LIMITS = Object.freeze({ expenses: 6, invoices: 5, sales: 5 });

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
};

/** "23.50", "$23.5", "CA$ 1,204.00", "23,50" → 23.5; anything else → null. */
export function typedAmount(text) {
  const t = String(text ?? '').trim().replace(/^[A-Za-z]{0,3}\s*[$€£]?\s*/, '');
  if (!/^\d{1,3}(,\d{3})*(\.\d{1,2})?$|^\d+([.,]\d{1,2})?$/.test(t)) return null;
  const plain = /,\d{3}(\D|$)/.test(t) ? t.replace(/,/g, '') : t.replace(',', '.');
  const n = Number(plain);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// 0 = starts with, 1 = a word starts with, 2 = contains, -1 = no match.
function rank(value, q) {
  const f = foldText(value);
  if (!f || !q) return -1;
  if (f.startsWith(q)) return 0;
  if (f.includes(` ${q}`)) return 1;
  return f.includes(q) ? 2 : -1;
}

function best(fields, q) {
  const r = fields.map(f => rank(f, q)).filter(x => x >= 0);
  return r.length ? Math.min(...r) : -1;
}

const sameAmount = (a, want) => want != null && Number.isFinite(a) && Math.abs(Math.abs(a) - want) < 0.005;

const byRankThenNewest = (a, b) => a.rank - b.rank || String(b.date || '').localeCompare(String(a.date || ''));

const plainMoney = (amount, currency) => `${currency || ''}${Number(amount).toFixed(2)}`;

/**
 * Money records matching `query`.
 *   businessExpenses  TAX_CENTER.businessExpenses
 *   books             [{ id, title, state }] — each book's own expenses, invoices and sales
 *   money(amount, currency) formats an amount for the second line
 * Returns { expenses, invoices, sales }, each [{ key, title, sub, ref }].
 */
export function searchMoneyRecords(query, { businessExpenses = [], books = [], money = plainMoney } = {}) {
  const empty = { expenses: [], invoices: [], sales: [] };
  const text = String(query ?? '').trim();
  const q = foldText(text);
  if (q.length < 2) return empty;
  const want = typedAmount(text);
  const line = (...parts) => parts.filter(Boolean).join(' · ');

  const expenses = [];
  (Array.isArray(businessExpenses) ? businessExpenses : []).forEach((e) => {
    if (!e || e.id == null) return;
    let r = best([e.desc, e.vendor, e.cat, e.ref], q);
    if (r < 0 && (sameAmount(num(e.amount), want) || sameAmount(num(e.baseAmount), want))) r = 0;
    if (r < 0) return;
    expenses.push({
      rank: r, date: e.date, key: `be:${e.id}`,
      title: String(e.desc || e.vendor || 'Business expense'),
      sub: line('Business expense', trailDay(e.date), Number.isFinite(num(e.amount)) ? money(num(e.amount), e.currency) : ''),
      ref: { to: 'ledger', src: 'businessExpense', id: String(e.id) },
    });
  });

  const invoices = [];
  const sales = [];
  (Array.isArray(books) ? books : []).forEach(({ id: bookId, title: bookTitle, state }) => {
    if (!bookId || !state) return;
    (state.expenses || []).forEach((e) => {
      if (!e || e.id == null || e.pendingAuth) return;
      let r = best([e.desc, e.cat, e.ref], q);
      if (r < 0 && sameAmount(num(e.amount), want)) r = 0;
      if (r < 0) return;
      expenses.push({
        rank: r, date: e.date, key: `bk:${bookId}:${e.id}`,
        title: String(e.desc || 'Book expense'),
        sub: line(`Book expense, ${bookTitle || bookId}`, trailDay(e.date), Number.isFinite(num(e.amount)) ? money(num(e.amount), e.currency) : ''),
        ref: { to: 'bookExpense', book: String(bookId), id: String(e.id) },
      });
    });
    (state.invoices || []).forEach((inv) => {
      if (!inv || !inv.id) return;
      let r = best([inv.num, String(inv.num || '').replace(/^#/, ''), inv.storeName, inv.storeContact, inv.notes], q);
      if (r < 0 && sameAmount(num(inv.total), want)) r = 0;
      if (r < 0) return;
      const status = inv.status === 'paid' ? 'Paid' : inv.status === 'cancelled' ? 'Cancelled' : inv.status === 'draft' ? 'Draft' : 'Not paid yet';
      invoices.push({
        rank: r, date: inv.date, key: `inv:${inv.id}`,
        title: line(`Invoice ${inv.num || ''}`.trim(), inv.storeName),
        sub: line(status, trailDay(inv.date), Number.isFinite(num(inv.total)) ? money(num(inv.total), inv.currency) : ''),
        ref: { to: 'invoice', id: String(inv.id) },
      });
    });
    (state.hist || []).forEach((h) => {
      if (!h || h.artistPending || !(h.id || h.num)) return;
      const total = num(h.price) * Math.abs(num(h.qty) || 1);
      // Notes are left out: a word in a note ("sold to Staples staff") would
      // bury the expense someone is looking for under sales.
      let r = best([h.num, h.customer?.name, h.customerName], q);
      if (r < 0 && String(h.sheetsId || '').startsWith('stripe-') && sameAmount(total, want)) r = 0;
      if (r < 0) return;
      sales.push({
        rank: r, date: h.date, key: `sale:${bookId}:${h.id || h.num}`,
        title: line(`Sale ${h.num || ''}`.trim(), bookTitle),
        sub: line(h.voided ? 'Voided' : h.chan, trailDay(h.date), Number.isFinite(total) ? money(total, h.currency || state.currency) : ''),
        ref: { to: 'sale', book: String(bookId), id: String(h.id || h.num) },
      });
    });
  });

  const out = (list, n) => list.sort(byRankThenNewest).slice(0, n).map(({ key, title, sub, ref }) => ({ key, title, sub, ref }));
  return {
    expenses: out(expenses, MONEY_SEARCH_LIMITS.expenses),
    invoices: out(invoices, MONEY_SEARCH_LIMITS.invoices),
    sales: out(sales, MONEY_SEARCH_LIMITS.sales),
  };
}
