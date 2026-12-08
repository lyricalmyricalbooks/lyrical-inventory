// ── MONEY TRAIL ─────────────────────────────────────────────────────────
//
// The money pages (Stripe payments, Expenses, Receipts › Bank check, the Tax
// Centre ledger, History) copy records between each other: a card payment
// becomes a sale, a bank charge answered Business becomes an expense, the
// year's Stripe fees become one expense. Each copy keeps the id of where it
// came from (`stripe-<charge>` on a sale, `bankLine` and `emailMsgId` on an
// expense, `stripe-fees:<year>:<cur>` as a ref, a settlement's payout id).
//
// This module turns those saved ids into two things, and nothing else:
//   • a "money ref": a plain description of one record ({to, book, id, …})
//     that features/money-links.js knows how to open, on the right page and
//     row; data only, so nothing typed into a record can become code;
//   • a "trail": the short list of where a record came from and where it
//     went, each step with the ref that opens it.
//
// Pure: no DOM, no storage, no app state. Callers pass what they hold.

const DESTINATIONS = new Set(['ledger', 'sale', 'bookExpense', 'bank', 'payment', 'payments', 'invoice', 'payout', 'stripeFees', 'checks']);
const REF_FIELDS = ['src', 'book', 'id', 'charge', 'year'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * A money ref as the opener accepts it, or null. Only known destinations and
 * short string fields survive, so a ref read back from the page is safe.
 * @param {any} raw
 * @returns {{to: string, src?: string, book?: string, id?: string, charge?: string, year?: string} | null}
 */
export function cleanMoneyRef(raw) {
  if (!raw || typeof raw !== 'object' || !DESTINATIONS.has(raw.to)) return null;
  /** @type {any} */
  const out = { to: raw.to };
  for (const key of REF_FIELDS) {
    const value = raw[key];
    if (value === undefined || value === null || value === '') continue;
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    const text = String(value);
    if (text.length > 200) return null;
    out[key] = text;
  }
  return out;
}

/** The ref as text for a data attribute (escape it for HTML where it is placed). */
export function encodeMoneyRef(ref) {
  const clean = cleanMoneyRef(ref);
  return clean ? JSON.stringify(clean) : '';
}

/** The ref read back from a data attribute, or null. */
export function decodeMoneyRef(text) {
  try { return cleanMoneyRef(JSON.parse(String(text || ''))); } catch { return null; }
}

/** The Stripe charge a History row was recorded from ("stripe-ch_1-2" → "ch_1"), or ''. */
export function stripeChargeOfRow(h) {
  if (typeof h?.sheetsId !== 'string' || !h.sheetsId.startsWith('stripe-')) return '';
  return h.sheetsId.slice('stripe-'.length).replace(/-r?\d+$/, '');
}

/** The year a Stripe fee expense covers ("stripe-fees:2026:CAD" → "2026"), or ''. */
export function stripeFeeYearOf(ref) {
  const m = /^stripe-(?:fees|billing):(\d{4}):/.exec(String(ref || ''));
  return m ? m[1] : '';
}

/** "2026-11-12" → "Nov 12"; '' when it isn't a date. */
export function trailDay(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  if (!m) return '';
  const month = MONTHS.at(Number(m[2]) - 1);
  return month ? `${month} ${Number(m[3])}` : '';
}

/** Where a bank line came from, the way the bank screen names it. */
function bankWhere(line) {
  if (!line) return '';
  if (line.account) return String(line.account);
  const source = String(line.source || '');
  return source.startsWith('bank:') ? source.slice(5) : '';
}

function bankLineById(bank, id) {
  const lines = Array.isArray(bank?.lines) ? bank.lines : [];
  return lines.find(line => line && line.id === id) || null;
}

/** The bank charge a receipt was matched to on the bank screen (not one it filed itself), or null. */
export function bankLineMatchedTo(bank, expenseId) {
  const links = bank?.links && typeof bank.links === 'object' ? bank.links : {};
  const want = String(expenseId);
  for (const [lineId, link] of Object.entries(links)) {
    if (String(link) === want) return bankLineById(bank, lineId) || { id: lineId };
  }
  return null;
}

function bankStep(prefix, line, fallbackId) {
  const id = line?.id || fallbackId;
  const bits = [trailDay(line?.date), bankWhere(line)].filter(Boolean).join(', ');
  return { text: bits ? `${prefix} · ${bits}` : prefix, ref: { to: 'bank', id } };
}

/**
 * Where a business expense (Tax Centre) came from and what it is tied to.
 * @param {any} e the saved expense
 * @param {{bank?: any, subscriptionName?: (id: string) => string, safeUrl?: (url: string) => string, bankSuggestion?: (expenseId: string) => any}} [ctx]
 */
export function businessExpenseTrail(e, ctx = {}) {
  if (!e) return [];
  const steps = [];
  // A subscription's charge holds the bank charge that paid it as its proof.
  if (e.bankLine) steps.push(bankStep(e.recurringId ? 'Paid' : 'From a bank charge', bankLineById(ctx.bank, e.bankLine), e.bankLine));
  const feeYear = stripeFeeYearOf(e.ref);
  if (feeYear) {
    const billing = String(e.ref).startsWith('stripe-billing:');
    steps.push({ text: billing ? `From your Stripe billing for ${feeYear}` : `From your Stripe card fees for ${feeYear}`, ref: { to: 'stripeFees', year: feeYear } });
  }
  if (e.emailMsgId || e.importedFromEmail) {
    const href = ctx.safeUrl ? ctx.safeUrl(e.emailUrl || '') : '';
    steps.push(href ? { text: 'From an emailed receipt · open the email', href } : { text: 'From an emailed receipt' });
  }
  if (e.recurringId) {
    const name = ctx.subscriptionName ? ctx.subscriptionName(String(e.recurringId)) : '';
    steps.push({ text: name ? `From your subscription “${name}”` : 'From one of your subscriptions' });
  }
  if (!e.bankLine) {
    const matched = bankLineMatchedTo(ctx.bank, e.id);
    if (matched) steps.push(bankStep('Paid', matched.date ? matched : null, matched.id));
    else {
      // Not joined yet, but a bank charge looks like the same purchase: one tap
      // opens it on the Bank check, where "That's it" joins the two.
      const maybe = ctx.bankSuggestion ? ctx.bankSuggestion(String(e.id)) : null;
      if (maybe && maybe.id) {
        const where = [trailDay(maybe.date), bankWhere(maybe)].filter(Boolean).join(', ');
        steps.push({ text: `Looks like your bank charge${where ? ` of ${where}` : ''} · check it`, ref: { to: 'bank', id: String(maybe.id) } });
      }
    }
  }
  return steps;
}

/**
 * A History sale: the card payment it came from, its card fee, and its row in
 * the Tax Centre ledger. Publisher-only steps are left out for authors.
 * @param {any} h the sale row
 * @param {{bookId: string, publisher?: boolean, feeExpenseId?: (year: string, currency: string) => string, inHistory?: boolean, inLedger?: boolean}} ctx
 */
export function saleTrail(h, ctx) {
  if (!h || !ctx?.publisher) return [];
  const steps = [];
  const charge = stripeChargeOfRow(h);
  if (charge) steps.push({ text: 'Paid by card · open the payment', ref: { to: 'payment', id: charge } });
  const fee = Number(h.payment?.fee) || 0;
  const year = String(h.date || '').slice(0, 4);
  if (fee > 0 && h.payment?.feeCurrency && year && !h.voided) {
    const feeId = ctx.feeExpenseId ? ctx.feeExpenseId(year, String(h.payment.feeCurrency).toUpperCase()) : '';
    steps.push(feeId
      ? { text: `Card fee filed in your ${year} Stripe fees`, ref: { to: 'ledger', src: 'businessExpense', id: feeId } }
      : { text: `Card fee not filed for ${year} yet`, ref: { to: 'stripeFees', year } });
  }
  const id = String(h.id || h.num || '');
  if (ctx.inLedger && id && !h.voided && !h.artistPending) steps.push({ text: 'Open in Tax Centre', ref: { to: 'ledger', src: 'sale', book: ctx.bookId, id } });
  if (ctx.inHistory && id) steps.push({ text: 'Open in History', ref: { to: 'sale', book: ctx.bookId, id } });
  return steps;
}

/**
 * A book's own expense (Expenses tab): its row in the Tax Centre ledger, and
 * the settlement that paid it back.
 * @param {any} e the expense as the Expenses tab reads it (with settlement)
 * @param {{bookId: string, publisher?: boolean, inLedger?: boolean, inExpenses?: boolean}} ctx
 */
export function bookExpenseTrail(e, ctx) {
  if (!e || e.pendingAuth) return [];
  const steps = [];
  if (ctx.inExpenses) steps.push({ text: 'Book expense · open in Expenses', ref: { to: 'bookExpense', book: ctx.bookId, id: String(e.id) } });
  if (e.received && e.settlementId) {
    const day = trailDay(e.receivedDate);
    steps.push({ text: day ? `Paid back in the settlement of ${day}` : 'Paid back in a settlement', ref: { to: 'payout', book: ctx.bookId, id: String(e.settlementId) } });
  }
  if (ctx.publisher && ctx.inLedger && e.id != null) steps.push({ text: 'Open in Tax Centre', ref: { to: 'ledger', src: 'bookExpense', book: ctx.bookId, id: String(e.id) } });
  return steps;
}

/**
 * Which of a book's sales a Stripe charge became: the live one first, else a
 * voided one, so "Recorded against" still lands somewhere after an undo.
 * @param {Record<string, any>} states book id → state
 * @param {string} charge
 * @param {string} [preferBook]
 * @returns {{bookId: string, row: any} | null}
 */
export function findSaleForCharge(states, charge, preferBook = '') {
  if (!charge) return null;
  let fallback = null;
  const ids = Object.keys(states || {});
  if (preferBook && ids.includes(preferBook)) ids.unshift(...ids.splice(ids.indexOf(preferBook), 1));
  for (const bookId of ids) {
    for (const row of states[bookId]?.hist || []) {
      if (stripeChargeOfRow(row) !== charge) continue;
      if (!row.voided) return { bookId, row };
      fallback ??= { bookId, row };
    }
  }
  return fallback;
}
