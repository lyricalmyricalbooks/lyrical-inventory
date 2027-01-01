// ── WHAT NEEDS THE PUBLISHER'S ATTENTION ───────────────────────────────────
//
// One engine, two screens. The notifications rail on the landing page shows the
// urgent slice of what this returns; the To-do tab shows all of it, grouped.
// They are deliberately not two separate scans: built twice they would drift,
// and a shop owner reading "2 things need you" beside a to-do list holding four
// would stop trusting either.
//
// Everything here is DERIVED. Nothing is stored, nothing is dismissed, nothing
// is marked read. A signal exists exactly as long as the thing it describes is
// true, so restocking a book is what clears its low-stock warning — there is no
// second state to get out of step with the first, and nothing new to sync. That
// is also why this can run on every render without touching Firestore.
//
// The module is pure and takes everything it needs as arguments. Conditions the
// app already computes elsewhere against live connections (sync health,
// integration health, the deployed Apps Script version, pending author
// submissions) are passed IN as plain data rather than recomputed here, so this
// file never reaches for a global and stays trivially testable.
//
// One rule worth stating because it is easy to get backwards: only flag a gap
// that is genuinely detectable. `listPrice` and `threshold` silently default to
// 40 and 10 when left blank, so a never-entered value is indistinguishable from
// a deliberate one — flagging those would nag about books that are perfectly
// fine, which is how a to-do list teaches people to ignore it.

import { leftInMonth, monthTitle } from './bank-month.js';
import { localDay } from './calendar-day.js';
import { calcArtistEarnings } from './earnings.js';
import { expenseMissingReceipt } from './receipt-storage.js';
import { fmt, getBookCurrencyCode } from './money.js';
import { authorExpensesOwed, storesOwedTotals, moneyTotalText } from './money-totals.js';
import { findDeductionGaps } from './deduction-gaps.js';
import { recurringStatus } from './recurring.js';
import { unshippedOrders } from './order-followups.js';
import { plural } from './plural.js';
import { websiteOrderUrl } from './app-switch.js';
import { isWebsiteInvoice, paidHereOnly } from './website-invoice.js';

/** The four buckets the To-do tab groups by, in display order. */
export const SIGNAL_GROUPS = ['orders', 'website', 'stock', 'money', 'catalogue', 'setup'];

export const GROUP_LABELS = {
  orders: 'Orders & payments to sort',
  website: 'Waiting on your website',
  stock: 'Stock & reordering',
  money: 'Money to chase',
  catalogue: 'Missing book details',
  setup: 'Setup & connections',
};

export const GROUP_ICONS = {
  orders: '📬',
  website: '🌐',
  stock: '📚',
  money: '💰',
  catalogue: '✍',
  setup: '⚙️',
};

/** Severity, most urgent first. `info` is a to-do; the other two also notify. */
const STATUS_RANK = { blocked: 0, warn: 1, info: 2 };

/** A signal at `blocked` or `warn` is urgent enough for the notifications rail. */
export function isUrgent(signal) {
  return signal.status === 'blocked' || signal.status === 'warn';
}

const num = (v) => Number(v) || 0;
const intOf = (v) => parseInt(v, 10) || 0;
// This device's calendar day: the UTC day had an invoice due today read as
// overdue from the evening on, west of UTC.
const isoToday = () => localDay();

// ── Where a signal gets fixed ──────────────────────────────────────────────
//
// Expressed as DATA — `{kind, bookId, tab}` — never as a snippet of JavaScript.
//
// The first version of this built strings like `switchBook('hound')` and the
// renderer dropped them straight into the markup as code. That is unsafe in a way that
// is easy to miss: escapeHtml() keeps a value from breaking out of the
// ATTRIBUTE, but the browser decodes those entities before the JS engine ever
// sees the code, so a book id containing a quote would break out of the JS
// STRING and run. Book ids are free text typed into the Add-book form, so that
// is reachable. Describing the destination instead means nothing a publisher
// types can ever become executable.

/**
 * Open a book, optionally landing on one of its tabs, and on one section of
 * that tab (`invoices` on Consignment), so a link lands on the thing itself.
 */
function openBook(bookId, tab, section) {
  return { kind: 'book', bookId, tab: tab || '', ...(section ? { section } : {}) };
}

/** Open the book's settings with one field ready to fill in (see EDIT_BOOK_FIELDS in main.js). */
function editBookField(bookId, field) {
  return { kind: 'edit-book', bookId, tab: field };
}

/** Open a top-level tab that isn't tied to a book. */
function openTab(tab) {
  return { kind: 'tab', tab };
}

/** Open one invoice itself, by its id. */
function openInvoice(inv) {
  return { label: inv.num ? `Open ${inv.num}` : 'Open the invoice', kind: 'invoice', num: String(inv.id) };
}

/** Open a money page by its money-links destination ("bank", "stripeFees"). */
function openMoney(to, year = '') {
  return year ? { kind: 'money', tab: to, num: String(year) } : { kind: 'money', tab: to };
}

/** Open the Stripe payments list at the payments waiting for a book. */
function openPayments() {
  return { kind: 'payments' };
}

/** Open the Tax Centre, optionally landing on one of its own sub-tabs. */
function openTaxCenter(subTab) {
  return { kind: 'taxcenter', tab: subTab || '' };
}

// ── Producers ──────────────────────────────────────────────────────────────
// Each takes (book, state, ctx) and pushes zero or more signals. Split up so a
// new condition is a new function rather than another branch in a long one.

function stockSignals(book, s, out) {
  // The stored count is kept equal to what the records add up to on every
  // load and save (syncStoredStock), so it is the one number to read.
  const onHand = intOf(s.stock);
  const threshold = intOf(book.threshold);
  const printed = intOf(book.maxPrint);

  // A level set to 0 on purpose means "tell me when it's gone", as the book's
  // own dashboard reads it; a blank level asks for no alert at all.
  const setToZero = threshold === 0 && book.threshold !== '' && book.threshold != null && Number(book.threshold) === 0;
  if ((threshold > 0 || setToZero) && onHand <= threshold) {
    out.push({
      id: `stock-low:${book.id}`,
      group: 'stock',
      status: 'blocked',
      icon: '⚠',
      label: 'Stock running low',
      detail: `${book.title} is down to ${onHand} ${onHand === 1 ? 'copy' : 'copies'}${printed ? ` of ${printed} printed` : ''} — at or below the level you set for reordering.`,
      bookId: book.id,
      fix: { label: 'Open book', ...openBook(book.id) },
    });
  } else if (threshold > 0 && onHand <= threshold * 2) {
    out.push({
      id: `stock-getting-low:${book.id}`,
      group: 'stock',
      status: 'warn',
      icon: '📉',
      label: 'Stock getting low',
      detail: `${book.title} has ${onHand} copies left. Worth thinking about the next print run.`,
      bookId: book.id,
      fix: { label: 'Open book', ...openBook(book.id) },
    });
  }
}

function moneySignals(book, s, out, ctx) {
  const cur = getBookCurrencyCode(book);

  // Stores holding stock that owe money. One signal per book rather than per
  // store: a publisher with eight partners does not want eight rows saying the
  // same thing, and amountOwed is already in the book's own currency so this
  // never adds two currencies together.
  const storesNow = storesOwedTotals([{ stores: s.stores, currency: cur }], cur);
  const owingStores = storesNow.count;
  if (owingStores > 0) {
    out.push({
      id: `money-consignment:${book.id}`,
      group: 'money',
      status: 'warn',
      icon: '🏪',
      label: 'A store owes you money',
      detail: `${owingStores} ${owingStores === 1 ? 'store owes' : 'stores owe'} you ${moneyTotalText(storesNow.byCurrency)} for copies of ${book.title} they've sold.`,
      bookId: book.id,
      fix: { label: 'Open consignment', ...openBook(book.id, 'consignment') },
    });
  }

  // Overdue invoices, unsent drafts, and invoices sent with nothing telling
  // the app when to expect payment. A due date is optional on the invoice
  // form, so "sent, no due date" is a real and fairly common state — and
  // previously an invisible one: it is neither a draft nor ever "overdue" by
  // the comparison below (that needs a dueDate to compare against), so an
  // invoice sent and sitting unpaid indefinitely, with no due date set,
  // never produced a signal at all.
  const today = ctx.today;
  let overdue = 0;
  let noDueDate = 0;
  let drafts = 0;
  const fromWebsite = [];
  // The last invoice of each kind: when there is only one, the button opens
  // that invoice rather than the list.
  const one = { overdue: null, noDueDate: null, drafts: null };
  for (const inv of (s.invoices || [])) {
    if (!inv) continue;
    const status = inv.status || 'draft';
    if (status === 'sent') {
      if (inv.dueDate) { if (inv.dueDate < today) { overdue++; one.overdue = inv; } }
      else { noDueDate++; one.noDueDate = inv; }
    } else if (status === 'draft' && isWebsiteInvoice(inv)) {
      fromWebsite.push(inv);
    } else if (status === 'draft') {
      drafts++; one.drafts = inv;
    }
  }
  const invoiceFix = (count, inv) => (count === 1 && inv?.id != null
    ? openInvoice(inv)
    : { label: 'Open invoices', ...openBook(book.id, 'consignment', 'invoices') });
  // A bookshop ordered on the website and is waiting for its bill.
  for (const inv of fromWebsite) {
    out.push({
      id: `money-web-invoice:${inv.id}`,
      group: 'money',
      status: 'warn',
      icon: '📄',
      label: `${inv.storeName || 'A bookshop'}: invoice ready to send`,
      detail: `They ordered on your website for ${fmt(inv.total || 0, inv.currency)}. Check the invoice, then send it.`,
      bookId: book.id,
      fix: { ...openInvoice(inv), label: 'Check and send' },
    });
  }
  // Paid here, still owed there: the website decides, so it has to be told.
  for (const inv of (s.invoices || [])) {
    if (!paidHereOnly(inv, s.hist)) continue;
    out.push({
      id: `money-web-invoice-paid:${inv.id}`,
      group: 'money',
      status: 'warn',
      icon: '🌐',
      label: `${inv.storeName || 'A bookshop'}: mark the order paid on your website`,
      detail: `Invoice ${inv.num} is paid here, but the website still counts the order as owed. Open the order there and mark it paid.`,
      bookId: book.id,
      fix: { label: 'Open on the website', kind: 'website', href: websiteOrderUrl(inv.webOrderId) },
    });
  }
  if (overdue > 0) {
    out.push({
      id: `money-invoice-overdue:${book.id}`,
      group: 'money',
      status: 'blocked',
      icon: '📄',
      label: 'Invoice past its due date',
      detail: `${overdue} ${overdue === 1 ? 'invoice' : 'invoices'} for ${book.title} ${overdue === 1 ? 'is' : 'are'} past the date you asked to be paid by.`,
      bookId: book.id,
      fix: invoiceFix(overdue, one.overdue),
    });
  }
  if (noDueDate > 0) {
    out.push({
      id: `money-invoice-no-due-date:${book.id}`,
      group: 'money',
      status: 'warn',
      icon: '📤',
      label: 'Invoice sent, no due date set',
      detail: `${noDueDate} ${noDueDate === 1 ? 'invoice was' : 'invoices were'} sent for ${book.title} with no due date, so nothing here can say when it is overdue — only that it hasn't been marked paid yet.`,
      bookId: book.id,
      fix: invoiceFix(noDueDate, one.noDueDate),
    });
  }
  if (drafts > 0) {
    out.push({
      id: `money-invoice-draft:${book.id}`,
      group: 'money',
      status: 'info',
      icon: '✉',
      label: 'Invoice never sent',
      detail: `${drafts} ${drafts === 1 ? 'invoice is' : 'invoices are'} still a draft for ${book.title} — nobody has been asked to pay ${drafts === 1 ? 'it' : 'them'} yet.`,
      bookId: book.id,
      fix: invoiceFix(drafts, one.drafts),
    });
  }

  // Expenses the artist paid for and hasn't been paid back.
  // The same rows the dashboard and Settle up count (lib/money-totals.js).
  const expensesNow = authorExpensesOwed(s, cur);
  const owedCount = expensesNow.count;
  if (owedCount > 0) {
    out.push({
      id: `money-expenses:${book.id}`,
      group: 'money',
      status: 'warn',
      icon: '🧾',
      label: 'Expenses waiting to be paid back',
      detail: `${owedCount} ${owedCount === 1 ? 'expense' : 'expenses'} on ${book.title} totalling ${moneyTotalText(expensesNow.byCurrency)} ${owedCount === 1 ? 'has' : 'have'} not been reimbursed.`,
      bookId: book.id,
      fix: { label: 'Open expenses', ...openBook(book.id, 'expenses') },
    });
  }

  // The artist has asked to be paid.
  const requests = (s.payoutRequests || []).filter(r => r && !r.settled);
  if (requests.length) {
    const latest = requests[requests.length - 1];
    out.push({
      id: `money-payout-request:${book.id}`,
      group: 'money',
      status: 'blocked',
      icon: '🙋',
      label: 'Artist has asked to be paid',
      detail: `${book.author || 'The artist'} requested ${fmt(num(latest.amount), latest.currency || cur)} for ${book.title}.`,
      bookId: book.id,
      fix: { label: 'Open book', ...openBook(book.id) },
    });
  }
}

function catalogueSignals(book, s, out) {
  if (num(book.productionCost) <= 0) {
    out.push({
      id: `catalogue-cost:${book.id}`,
      group: 'catalogue',
      status: 'warn',
      icon: '💷',
      label: 'Production cost not entered',
      detail: `${book.title} has no printing cost recorded, so the app can't work out when it has paid for itself or what the artist is owed.`,
      bookId: book.id,
      fix: { label: 'Add cost', ...editBookField(book.id, 'cost') },
    });
  }

  const isbn = String(book.isbn || '').trim();
  if (!isbn || isbn === '—') {
    out.push({
      id: `catalogue-isbn:${book.id}`,
      group: 'catalogue',
      status: 'info',
      icon: '🔖',
      label: 'No ISBN recorded',
      detail: `${book.title} has no ISBN saved. Shops and distributors usually ask for one.`,
      bookId: book.id,
      fix: { label: 'Add ISBN', ...editBookField(book.id, 'isbn') },
    });
  }

  if (!String(book.stripeLink || '').trim()) {
    out.push({
      id: `catalogue-paylink:${book.id}`,
      group: 'catalogue',
      status: 'info',
      icon: '💳',
      label: 'No payment link',
      detail: `${book.title} has no payment link, so it can't be sold by QR code at an event.`,
      bookId: book.id,
      fix: { label: 'Add payment link', ...editBookField(book.id, 'paylink') },
    });
  }

  // calcArtistEarnings returns null exactly when no tiers are configured — the
  // canonical "the split was never set up" signal.
  if (calcArtistEarnings(book, s) === null) {
    out.push({
      id: `catalogue-split:${book.id}`,
      group: 'catalogue',
      status: 'info',
      icon: '🤝',
      label: "Artist's share not set up",
      detail: `Nobody has said how ${book.title}'s takings are split, so the app can't tell you what ${book.author || 'the artist'} has earned.`,
      bookId: book.id,
      fix: { label: 'Set it up', ...openBook(book.id) },
    });
  }

  let missing = 0;
  for (const e of (s.expenses || [])) {
    if (expenseMissingReceipt(e)) missing++;
  }
  if (missing > 0) {
    out.push({
      id: `catalogue-receipts:${book.id}`,
      group: 'money',
      status: 'warn',
      icon: '📎',
      label: 'Expenses with no receipt',
      detail: `${missing} ${missing === 1 ? 'expense' : 'expenses'} on ${book.title} ${missing === 1 ? 'has' : 'have'} nothing attached to back ${missing === 1 ? 'it' : 'them'} up at tax time.`,
      bookId: book.id,
      fix: { label: 'Open expenses', ...openBook(book.id, 'expenses') },
    });
  }
}

/**
 * Conditions that belong to the shop rather than to any one book. These arrive
 * already computed — the live checks that produce them talk to Google, Stripe
 * and the sync queue, none of which belongs behind a pure function.
 */
/**
 * Register sales taken on the printed Fair Kit QR with no signal. Nothing ties
 * them to a Stripe payment, so each stays here until the owner has seen the
 * money arrive and taps Paid. One signal for all of them, one line per sale.
 */
export const PRINTED_QR_NOTE = 'Stripe QR (printed code';
function printedQrSignals({ states, booksById }, out) {
  const sales = new Map();
  for (const [bookId, s] of Object.entries(states || {})) {
    const book = booksById[bookId];
    if (!book) continue;
    for (const h of (s?.hist || [])) {
      if (!h || h.voided || h.qrConfirmed || !String(h.notes || '').startsWith(PRINTED_QR_NOTE)) continue;
      const sale = sales.get(h.num) || { num: h.num, date: h.date, bookId, parts: [], totals: {} };
      const cur = getBookCurrencyCode(book);
      sale.parts.push(`${book.title}${num(h.qty) > 1 ? ` ×${num(h.qty)}` : ''}`);
      sale.totals[cur] = (sale.totals[cur] || 0) + num(h.qty) * num(h.price);
      sales.set(h.num, sale);
    }
  }
  if (!sales.size) return;
  // ⚡ Bolt Optimization: Replaced localeCompare with native string comparison operators for a significant speedup in ISO date sorting.
  const list = [...sales.values()].sort((a, b) => b.date < a.date ? -1 : (b.date > a.date ? 1 : 0));
  const n = list.length;
  out.push({
    id: 'orders-printed-qr',
    group: 'orders',
    status: 'warn',
    icon: '▦',
    label: `Check ${n === 1 ? 'a QR payment' : `${n} QR payments`} arrived in Stripe`,
    detail: `${n === 1 ? 'This sale was' : 'These sales were'} paid with your printed QR code while there was no signal. Look for ${n === 1 ? 'the payment' : 'each payment'} in Stripe, then tap Paid.`,
    fix: { label: 'Open Stripe payments', ...openTab('reconcile') },
    items: list.map((sale) => ({
      label: `${sale.date} · ${sale.parts.join(', ')} · ${Object.entries(sale.totals).map(([c, v]) => fmt(v, c)).join(' + ')}`,
      quick: { label: 'Paid ✓', kind: 'action', tab: 'qr-arrived', bookId: sale.bookId, num: sale.num },
    })),
  });
}

/** "A sale of Harbour Lights by the artist is waiting for your yes" */
function submissionLabel(sub, count) {
  const title = sub.bookTitle || 'a book';
  if (count === 1) return `${intOf(sub.sales) ? 'A sale of' : 'A cost for'} ${title} by the artist is waiting for your yes`;
  const what = !intOf(sub.expenses) ? 'sales' : !intOf(sub.sales) ? 'costs' : 'entries';
  return `${count} ${what} for ${title} by the artist are waiting for your yes`;
}

function setupSignals(ctx, out) {
  const sheets = ctx.sheets || {};
  if (sheets.connected && sheets.deployedVersion && sheets.expectedVersion
      && sheets.deployedVersion !== sheets.expectedVersion) {
    out.push({
      id: 'setup-sheets-version',
      group: 'setup',
      status: 'blocked',
      icon: '⟲',
      label: 'Google Sheet script is out of date',
      detail: `Your spreadsheet is running an older copy of the connection script (${sheets.deployedVersion} instead of ${sheets.expectedVersion}). Sales may not reach it correctly until it's updated.`,
      fix: { label: 'Open settings', ...openTab('sheets') },
    });
  } else if (!sheets.connected) {
    out.push({
      id: 'setup-sheets-missing',
      group: 'setup',
      status: 'info',
      icon: '📊',
      label: 'Google Sheet not connected',
      detail: 'Connecting a spreadsheet gives you a running copy of every sale outside the app.',
      fix: { label: 'Connect', ...openTab('sheets') },
    });
  }

  const sync = ctx.sync || {};
  const queued = intOf(sync.pending);
  if (sync.failed) {
    out.push({
      id: 'setup-sync-failed',
      group: 'setup',
      status: 'blocked',
      icon: '⚠',
      label: "Changes haven't saved",
      detail: `${queued || 'Some'} ${queued === 1 ? 'change is' : 'changes are'} stuck and haven't reached the cloud. They're safe on this device in the meantime.`,
      fix: { label: 'Try again', kind: 'retry-sync' },
    });
  } else if (sync.online === false && queued > 0) {
    out.push({
      id: 'setup-sync-offline',
      group: 'setup',
      status: 'warn',
      icon: '📡',
      label: 'Working offline',
      detail: `${queued} ${queued === 1 ? 'change is' : 'changes are'} waiting to upload. They'll go up on their own once you're back online.`,
    });
  }

  // The start-of-year check-up: through January, one item for the few things
  // that keep last year's books right and this year's running. Keyed by the
  // year, so setting it aside lasts until next January and no longer.
  const [yearText, monthText] = String(ctx.today || '').split('-');
  if (monthText === '01' && /^\d{4}$/.test(yearText)) {
    const last = Number(yearText) - 1;
    out.push({
      id: `setup-new-year:${yearText}`,
      group: 'setup',
      status: 'info',
      icon: '🗓',
      label: `Start-of-year check-up for ${yearText}`,
      detail: `A few minutes now keeps ${last}’s books right for tax time and this year’s running smoothly. Tap ✕ when you’re done, and it comes back next January.`,
      fix: { label: 'Open the Tax Centre', ...openTaxCenter() },
      items: [
        { label: 'Download a backup of everything (Backups)' },
        { label: `Check ${last}’s sales, costs and Stripe fees look complete (Tax Centre)` },
        { label: 'Look over Connections in Settings: each should say Working' },
        { label: 'Renew any bank whose permission is running out (Expenses › Bank check)' },
      ],
    });
  }

  for (const integration of (ctx.integrations || [])) {
    if (!integration || !integration.failing) continue;
    out.push({
      id: `setup-integration:${integration.id}`,
      group: 'setup',
      status: 'warn',
      icon: '🔌',
      label: `${integration.label || integration.id} isn't answering`,
      detail: integration.detail || `The app couldn't reach ${integration.label || integration.id} on its last try.`,
    });
  }

  for (const sub of (ctx.submissions || [])) {
    if (!sub) continue;
    const count = intOf(sub.sales) + intOf(sub.expenses);
    if (count <= 0) continue;
    out.push({
      id: `setup-submissions:${sub.bookId}`,
      group: 'setup',
      status: 'blocked',
      icon: '📥',
      label: submissionLabel(sub, count),
      detail: `${count} ${count === 1 ? 'entry' : 'entries'} from ${sub.bookTitle || 'an author'} ${count === 1 ? 'is' : 'are'} waiting to be approved before ${count === 1 ? 'it counts' : 'they count'} towards your figures.`,
      bookId: sub.bookId,
      fix: { label: 'Review', ...openBook(sub.bookId, intOf(sub.sales) > 0 ? 'history' : 'expenses') },
    });
  }

  for (const call of (ctx.openCall || [])) {
    if (!call) continue;
    const waiting = intOf(call.waiting);
    if (waiting <= 0) continue;
    out.push({
      id: `setup-opencall:${call.bookId}`,
      group: 'setup',
      status: 'warn',
      icon: '📣',
      label: 'Contributors waiting on their next step',
      detail: `${waiting} ${waiting === 1 ? 'contributor' : 'contributors'} on ${call.bookTitle || 'an open call'} ${waiting === 1 ? 'is' : 'are'} waiting for you to move ${waiting === 1 ? 'them' : 'them'} along.`,
      bookId: call.bookId,
      fix: { label: 'Review', ...openBook(call.bookId, 'opencall') },
    });
  }
}

/**
 * Money spent that never made it into the books — the same scan behind the
 * Missing Costs tab, reused rather than duplicated so the two cannot
 * disagree about what is missing. One summary signal, not one per gap: the
 * detail panel is where somebody works through a list like that, not a
 * to-do row they skim past.
 */
function missingCostsSignals(ctx, out) {
  let scan;
  try {
    scan = findDeductionGaps({
      books: ctx.booksById || {},
      states: ctx.states || {},
      taxCenter: ctx.taxCenter,
      tripsSummary: ctx.tripsSummary || {},
      today: ctx.today,
    });
  } catch (_) {
    return; // a malformed shape here must not cost every other signal
  }
  if (!scan || !scan.gaps || !scan.gaps.length) return;

  const n = scan.gaps.length;
  const cur = ctx.taxCenter?.settings?.baseCurrency || 'CAD';
  const amountNote = scan.totalEstimate > 0 ? ` — worth about ${fmt(scan.totalEstimate, cur)} of what you have spent on similar things before` : '';
  out.push({
    id: 'money-missing-costs',
    group: 'money',
    status: 'info',
    icon: '🔎',
    label: n === 1 ? 'A cost may be missing from your records' : `${n} costs may be missing from your records`,
    detail: `${scan.gaps[0].title}${n > 1 ? `, and ${n - 1} more` : ''}${amountNote}. Not tax advice — just gaps between what you did and what you logged.`,
    fix: { label: 'Review', ...openTaxCenter('deductions') },
  });
}

/** A recurring cost with no usable start date — a legacy row nothing can schedule. */
function recurringSignals(ctx, out) {
  let invalid = 0;
  for (const sub of (ctx.taxCenter?.recurring || [])) {
    if (sub && recurringStatus(sub) === 'invalid') invalid++;
  }
  if (invalid > 0) {
    out.push({
      id: 'setup-recurring-invalid',
      group: 'setup',
      status: 'warn',
      icon: '🔁',
      label: invalid === 1 ? 'A recurring cost needs a start date' : `${invalid} recurring costs need a start date`,
      detail: `${invalid} ${invalid === 1 ? 'subscription is' : 'subscriptions are'} missing a usable start date, so nothing can say when it should next post to the ledger.`,
      fix: { label: 'Review', ...openTaxCenter('ledger') },
    });
  }
}

// ── What the automations left for the publisher ──────────────────────────
//
// The app now records orders, card payments and receipts on its own, and each
// of those automations sets aside what it would not do unattended. Until now
// that only ever surfaced as a pop-up, gone on dismiss or reload — so the one
// list meant to answer "what needs me?" did not know about any of it.
//
// Parcels and unsent orders are read straight from the ledger here, so they
// clear themselves the moment the row changes. The rest live in the features
// that raised them and arrive as counts on `ctx.automation`.

/** Open a screen, or run one of a fixed set of named actions. Data, never code. */
function openAction(name, label) {
  return { label, kind: 'action', tab: name };
}

function automationSignals(ctx, out) {
  const a = ctx.automation || {};
  const rows = [];
  for (const [bookId, s] of Object.entries(ctx.states || {})) {
    for (const entry of (s?.hist || [])) {
      rows.push({ bookId, entry, bookTitle: ctx.booksById?.[bookId]?.title || '' });
    }
  }

  const review = Number(a.websiteOrdersToReview) || 0;
  if (review) {
    out.push({
      id: 'orders-review', group: 'orders', status: 'blocked', icon: '🛒',
      label: `${review} website ${plural(review, 'order needs', 'orders need')} you`,
      detail: 'The app could not record these on its own — usually because the book wasn’t clear, or the order held more than one title. Stock hasn’t been taken off for them yet.',
      fix: { label: 'Sort them out', ...openTab('bigcartel') },
    });
  }

  // Orders from the shop's own website (Website orders tab) come in by
  // themselves; the ones the app couldn't match for certain wait for a person.
  websiteSignals(out, a);

  const labelled = new Set(a.labelledOrderNums || []);
  const waiting = unshippedOrders(rows, { now: Date.parse(`${ctx.today}T12:00:00`) || Date.now(), labelled });
  if (waiting.length) {
    const oldest = waiting[0];
    out.push({
      id: 'orders-unshipped', group: 'orders', status: oldest.days >= 5 ? 'blocked' : 'warn', icon: '📦',
      label: `${waiting.length} paid ${plural(waiting.length, 'order hasn’t', 'orders haven’t')} been sent`,
      detail: `Oldest: ${oldest.customer}${oldest.num ? ` (${oldest.num})` : ''}, waiting ${oldest.days} days. If one went out by hand, mark it as sent below.`,
      fix: { label: 'Open Shipping', ...openTab('shipping') },
      // Each order can be ticked off right here, without opening it.
      items: waiting.slice(0, 3).filter(o => o.num).map(o => ({
        label: `${o.customer} · ${o.num} · ${o.days} days`,
        quick: { label: 'Mark as sent', kind: 'action', tab: 'mark-shipped', bookId: o.bookId, num: o.num },
      })),
    });
  }

  const parcels = { pickup: [], returning: [], stuck: [] };
  rows.forEach(({ entry }) => {
    if (!entry || entry.voided || entry.deliveredDate || !parcels[entry.deliveryState]) return;
    parcels[entry.deliveryState].push(entry);
  });
  const parcelText = {
    pickup: ['is waiting at a post office', 'are waiting at a post office', 'The customer may not know — a quick email usually sorts it.'],
    returning: ['is on its way back to you', 'are on their way back to you', 'Decide whether to resend or refund when it arrives.'],
    stuck: ['hasn’t moved in over a week', 'haven’t moved in over a week', 'Worth checking with the carrier before the customer asks.'],
  };
  Object.entries(parcels).forEach(([state, list]) => {
    if (!list.length) return;
    const [one, many, hint] = parcelText[state];
    const who = list.slice(0, 2).map(e => e.shipName || e.num).filter(Boolean).join(', ');
    out.push({
      id: `parcels-${state}`, group: 'orders', status: state === 'stuck' ? 'warn' : 'blocked', icon: '📮',
      label: `${list.length} ${plural(list.length, 'parcel', 'parcels')} ${plural(list.length, one, many)}`,
      detail: `${who ? `${who}. ` : ''}${hint}`,
      fix: { label: 'Open Shipping', ...openTab('shipping') },
    });
  });

  const cards = Number(a.cardPaymentsToMatch) || 0;
  if (cards) {
    out.push({
      id: 'orders-card-match', group: 'orders', status: 'warn', icon: '💳',
      label: `${cards} card ${plural(cards, 'payment needs', 'payments need')} a book picked`,
      detail: 'A card payment came in that the app couldn’t match to a book on its own. Until it’s matched, the sale isn’t in your stock or earnings.',
      fix: { label: 'Match them', ...openPayments() },
    });
  }

  bankSignals(out, a);

  paperworkSignals(ctx, out, a);
}

/** What the website link needs. */
function websiteSignals(out, a) {
  const site = a.websiteLink || {};
  const siteReview = Number(site.needYou) || 0;
  if (siteReview) {
    out.push({
      id: 'orders-website-link-review', group: 'orders', status: 'blocked', icon: '🛍',
      label: `${siteReview} ${plural(siteReview, 'order', 'orders')} from your website ${plural(siteReview, 'needs', 'need')} you`,
      detail: 'The app couldn’t tell for certain whether these are sales you already entered by hand, so it hasn’t added them yet. Stock hasn’t been taken off for them here.',
      fix: { label: 'Open Website orders', ...openTab('website') },
    });
  }
  // The link itself stopped: nothing moves either way until it's fixed.
  if (site.problem) {
    out.push({
      id: 'setup-website-link-problem', group: 'setup', status: 'blocked', icon: '🔌',
      label: 'The link to your website needs a look',
      detail: String(site.problem),
      fix: { label: 'Open Website orders', ...openTab('website') },
    });
  } else if (site.quietSince) {
    out.push({
      id: 'setup-website-link-quiet', group: 'setup', status: 'warn', icon: '🔇',
      label: 'Your website has stopped checking in',
      detail: 'It normally checks in every five minutes. Until it does again, new website orders don’t reach this app and the website’s stock isn’t updated. Open the website’s admin › Inventory › Inventory app link to see why.',
      fix: { label: 'Open Website orders', ...openTab('website') },
    });
  }
  // What waits on the website (its own to-do list, sent here as it is), the
  // website orders not sent yet, and the website's books not in this app.
  for (const item of (site.websiteItems || [])) {
    if (!item || !item.id || !item.title || !item.href) continue;
    out.push({
      id: `website-todo-${item.id}`, group: 'website', status: 'warn', icon: '🌐',
      label: String(item.title),
      detail: 'Waiting for you in the website’s admin. It goes away by itself once it’s done there.',
      fix: { label: 'Open on the website', kind: 'website', href: item.href },
    });
  }
  const notSent = Number(site.notSent) || 0;
  if (notSent > 0 && site.notSentHref) {
    out.push({
      // An info item: the Website switch in the menu already counts these.
      id: 'website-orders-not-sent', group: 'website', status: 'info', icon: '📦',
      label: `${notSent} website ${plural(notSent, 'order', 'orders')} not sent yet`,
      detail: 'Paid on the website and not marked as sent there yet. The website’s Orders page has them.',
      fix: { label: 'Open on the website', kind: 'website', href: site.notSentHref },
    });
  }
  const shopBooks = Number(site.shopBooks) || 0;
  if (shopBooks > 0) {
    out.push({
      id: 'website-shop-books', group: 'website', status: 'info', icon: '📚',
      label: `${shopBooks} ${plural(shopBooks, 'book', 'books')} on your website ${plural(shopBooks, 'isn’t', 'aren’t')} in this app yet`,
      detail: 'Add each one here with its details filled in from the website, or say it isn’t a book for the app. Nothing is added until you save it.',
      fix: openAction('website-shop-books', 'See them'),
    });
  }
  const detailDiffs = Number(site.detailDiffs) || 0;
  if (detailDiffs > 0) {
    out.push({
      id: 'website-detail-diffs', group: 'website', status: 'info', icon: '✎',
      label: `${detailDiffs} book ${plural(detailDiffs, 'detail differs', 'details differ')} from the website`,
      detail: 'A title, author, ISBN or price says something different on your website. Copy the website’s into this app, or leave yours as it is.',
      fix: openAction('website-detail-diffs', 'See them'),
    });
  }
  for (const book of (site.storageMissing || [])) {
    const n = Number(book && book.count) || 0;
    if (!n) continue;
    out.push({
      id: `setup-storage-missing-${String(book.title || '').toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      group: 'setup', status: 'warn', icon: '🗄',
      label: `${book.title} has ${n} ${plural(n, 'record', 'records')} only in the old storage`,
      detail: 'The storage check found records the book’s old copy has and the one the app uses now doesn’t. Look at them, and copy them over if they belong.',
      fix: { label: 'Open Website orders', ...openTab('website') },
    });
  }
}

/** Payouts, the bank, the month end and tax dates. */
function bankSignals(out, a) {
  // Shops running out, with the next box worked out: one line for all of them.
  const boxes = Array.isArray(a.shopBoxes) ? a.shopBoxes : [];
  if (boxes.length) {
    out.push({
      id: `orders-shop-boxes:${boxes.map(b => `${b.store}-${b.copies}`).join('|')}`, group: 'orders', status: 'info', icon: '📦',
      label: boxes.length === 1 ? `A box is ready for ${boxes[0].store}` : `Boxes are ready for ${boxes.length} shops`,
      detail: `${boxes.slice(0, 3).map(b => `${b.store}: ${b.copies} ${plural(b.copies, 'copy', 'copies')}`).join('. ')}${boxes.length > 3 ? `. And ${boxes.length - 3} more` : ''}. ${boxes.length === 1 ? 'It is' : 'They are'} nearly out. Nothing leaves your count until you send it.`,
      fix: openAction('shop-boxes', boxes.length === 1 ? 'See the box' : 'See the boxes'),
    });
  }

  // Months of the bank check that ended with something left: one line on the
  // list, opening the newest. Their charges aren't counted again below.
  const months = Array.isArray(a.bankMonths) ? a.bankMonths : [];
  if (months.length) {
    const name = m => monthTitle(m.month);
    const [newest] = months;
    const more = months.length - 3;
    out.push({
      id: `money-bank-months:${newest.month}`, group: 'money', status: 'info', icon: '🗓️',
      label: months.length === 1 ? `${name(newest)} isn’t closed on the bank check` : `${months.length} months aren’t closed on the bank check`,
      detail: `${months.slice(0, 3).map(m => `${name(m)}: ${leftInMonth(m)}.`).join(' ')}${more > 0 ? ` And ${more} more.` : ''} Closing each month now means nothing to hunt for at tax time.`,
      fix: { label: `Finish ${name(newest)}`, ...openMoney('bank', newest.month) },
    });
  }

  // Bank charges from the last 90 days with no answer, less the ones in the months above.
  const bank = (Number(a.bankChargesToSort) || 0) - months.reduce((sum, m) => sum + (m.recent || 0), 0);
  if (bank > 0) {
    out.push({
      id: 'money-bank-sort', group: 'money', status: 'info', icon: '🏦',
      label: `${bank} bank ${plural(bank, 'charge needs', 'charges need')} an answer`,
      detail: 'Say whether each one is a business cost, personal, or a transfer. Business costs go into your expense ledger, so your tax figures are complete.',
      fix: { label: 'Sort them', ...openMoney('bank') },
    });
  }

  // Likely mistakes in the books (Tax Centre › Checks): doubles, typing slips,
  // prices the books missed. Only the near-certain ones make it a warning.
  const checks = a.ledgerChecks || {};
  const checkCount = Number(checks.total) || 0;
  if (checkCount) {
    const high = Number(checks.high) || 0;
    out.push({
      id: 'money-ledger-checks', group: 'money', status: high ? 'warn' : 'info', icon: '🔍',
      label: high
        ? `${high} likely ${plural(high, 'mistake', 'mistakes')} in your books`
        : `${checkCount} ${plural(checkCount, 'entry', 'entries')} worth a second look`,
      detail: 'A cost or sale that may be in twice, an amount or date that looks like a typing slip, or a price that changed without the books noticing. Each one says why it was flagged.',
      fix: { label: 'Check them', ...openMoney('checks') },
    });
  }

  // Tax dates coming up (src/lib/tax-dates.js). One the app can't see being done has its own button.
  for (const d of (a.taxDates || [])) {
    out.push({
      id: `tax-date:${d.id}`, group: 'money', status: d.status, icon: '🗓️',
      label: d.name, detail: `${d.due}. ${d.small}`,
      fix: { label: 'Open Year end', ...openTaxCenter('yearend') },
      quick: d.own ? null : { ...openAction('tax-done', 'Mark as done'), num: d.id },
    });
  }
}

/** Yearly fees, receipts, held-back changes and labels. */
function paperworkSignals(ctx, out, a) {
  // Past years whose Stripe card fees aren't in the ledger (or are out of date).
  const feeYears = Array.isArray(a.stripeFeeYearsToFile) ? a.stripeFeeYearsToFile.map(String) : [];
  if (feeYears.length) {
    const newest = feeYears.slice().sort().pop();
    out.push({
      id: 'money-stripe-fees', group: 'money', status: 'warn', icon: '💳',
      label: feeYears.length === 1 ? `Stripe card fees for ${newest} aren’t filed` : `Stripe card fees for ${feeYears.length} years aren’t filed`,
      detail: `What Stripe kept on your card sales is a business cost. Until it’s in your expense ledger, your tax figures for ${feeYears.length === 1 ? newest : feeYears.join(', ')} are missing it.`,
      fix: { label: feeYears.length === 1 ? `File ${newest}` : 'Open Stripe fees', ...openMoney('stripeFees', feeYears.length === 1 ? newest : '') },
    });
  }

  const reverse = (Number(a.refundsToReverse) || 0) + (Number(a.storeReversals) || 0);
  if (reverse) {
    out.push({
      id: 'orders-reverse', group: 'orders', status: 'blocked', icon: '↩️',
      label: `${reverse} refunded ${plural(reverse, 'sale is', 'sales are')} still counted`,
      detail: 'The money went back to the customer, but the sale still counts in your stock and earnings until you reverse it.',
      fix: { label: 'See the payments', ...openTab('reconcile') },
      quick: openAction('reverse-sales', 'Reverse now'),
    });
  }

  const receipts = Number(a.receiptsWaiting) || 0;
  if (receipts) {
    const ready = Number(a.receiptsReady) || 0;
    out.push({
      id: 'orders-receipts', group: 'orders', status: 'info', icon: '🧾',
      label: `${receipts} ${plural(receipts, 'receipt is', 'receipts are')} waiting for your review`,
      detail: ready
        ? `${ready} ${plural(ready, 'looks', 'look')} complete and can be filed with one press; the rest need a quick look. Nothing goes into your books until you say so.`
        : 'Found in your inbox and read for you. They just need a look before going into your books.',
      fix: { ...openAction('review-inbox', 'Review receipts'), num: 'receipt' },
      quick: null,
    });
  }

  // An invoice a store paid only part of by card. Recorded on the invoice
  // but deliberately not marked paid, so the rest is still owed — and until
  // now nothing on the to-do list said so once the pop-up was gone.
  for (const [bookId, s] of Object.entries(ctx.states || {})) {
    for (const inv of (s?.invoices || [])) {
      const parts = Array.isArray(inv?.stripePartPayments) ? inv.stripePartPayments : [];
      if (!parts.length || inv.status === 'paid' || inv.voided) continue;
      const cur = parts[0].currency || inv.currencyCode || '';
      const paid = parts.reduce((sum, p) => sum + (Number(p.amountMinor) || 0), 0) / 100;
      // The invoice's total: each part payment's expectedMinor is the balance
      // left before it, so only the first one equals the total.
      const due = Number(inv.total) > 0 ? Number(inv.total) : (Number(parts[0].expectedMinor) || 0) / 100;
      out.push({
        id: `money-invoice-short:${bookId}:${inv.id || inv.num}`, group: 'orders', status: 'warn', icon: '🧾',
        label: `Invoice ${inv.num || ''} was only partly paid`.replace('  ', ' '),
        detail: `${inv.storeName || 'The store'} paid ${cur} ${paid.toFixed(2)} by card${due ? ` of ${cur} ${due.toFixed(2)}` : ''}. The rest is still owed, so the invoice stays open.`,
        bookId,
        fix: { label: 'Open the invoice', ...openBook(bookId, 'consignment', 'invoices') },
      });
    }
  }

  const conflicts = Number(a.syncConflicts) || 0;
  if (conflicts) {
    out.push({
      id: 'setup-sync-conflicts', group: 'setup', status: 'warn', icon: '🔀',
      label: `${conflicts} ${plural(conflicts, 'change was', 'changes were')} made on two devices at once`,
      detail: 'Both versions were kept safe. Have a quick look to confirm the one the app kept is the right one.',
      fix: openAction('sync-conflicts', 'Review them'),
    });
  }

  const labels = Number(a.labelsToMatch) || 0;
  if (labels) {
    out.push({
      id: 'orders-labels', group: 'orders', status: 'info', icon: '🏷️',
      label: `${labels} shipping ${plural(labels, 'label needs', 'labels need')} your review`,
      detail: 'Matching a label to its order puts the postage cost against the right sale, so your shipping profit is right. A label with no price also needs its amount entered.',
      fix: { ...openAction('review-inbox', 'Review labels'), num: 'label' },
    });
  }
}

/**
 * Everything that wants the publisher's attention right now.
 *
 * @param {Object} [input]
 * @param {Array}  [input.books]        books to scan — the caller filters out test books
 * @param {Object} [input.states]       bookId → state
 * @param {Object} [input.sheets]     `{connected, deployedVersion, expectedVersion}`
 * @param {Object} [input.sync]       `{online, pending, failed}`
 * @param {Array}  [input.integrations] `[{id, label, failing, detail}]`
 * @param {Array}  [input.submissions]  `[{bookId, bookTitle, sales, expenses}]`
 * @param {Object} [input.taxCenter]   the tax centre's own state — business expenses, recurring costs, settings
 * @param {Object} [input.tripsSummary] declared trips/events, keyed by name — same shape the Missing Costs scan already uses
 * @param {string} [input.today]      'YYYY-MM-DD', for invoice due dates
 * @param {Object} [input.openCall]   the open call's own counts
 * @param {Object} [input.automation] what the automatic checks could not finish
 * @returns {{signals: Array, total: number, urgent: number, byGroup: Object}}
 *          `signals` is sorted most urgent first. A shop with nothing to do
 *          gets an empty array — that is what makes the panels self-clearing.
 */
export function buildAttentionSignals(input = {}) {
  const ctx = {
    today: input.today || isoToday(),
    sheets: input.sheets,
    sync: input.sync,
    integrations: input.integrations,
    submissions: input.submissions,
    openCall: input.openCall,
    taxCenter: input.taxCenter,
    tripsSummary: input.tripsSummary,
    automation: input.automation,
  };
  const states = input.states || {};
  const booksById = {};
  const signals = [];

  for (const book of (input.books || [])) {
    if (!book || !book.id) continue;
    booksById[book.id] = book;
    const s = states[book.id] || {};
    // A book whose records haven't arrived yet has no stock count at all, and
    // reading that as zero announced every book as nearly sold out on startup.
    if (states[book.id]) stockSignals(book, s, signals);
    moneySignals(book, s, signals, ctx);
    catalogueSignals(book, s, signals);
  }
  printedQrSignals({ states, booksById }, signals);
  setupSignals(ctx, signals);
  missingCostsSignals({ ...ctx, states, booksById }, signals);
  recurringSignals(ctx, signals);
  automationSignals({ ...ctx, states, booksById }, signals);

  // Most urgent first; within a severity keep collection order, which groups a
  // book's own signals together rather than interleaving the whole catalogue.
  signals.sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status]);

  const byGroup = {};
  for (const group of SIGNAL_GROUPS) byGroup[group] = [];
  for (const signal of signals) {
    if (byGroup[signal.group]) byGroup[signal.group].push(signal);
  }

  return {
    signals,
    byGroup,
    total: signals.length,
    urgent: signals.filter(isUrgent).length,
  };
}
