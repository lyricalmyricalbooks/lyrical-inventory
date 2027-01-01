// Website orders: turning each paid order from the website into ordinary sale rows.
import { changeBook } from '../actions/change-book.js';
import { syncHistRowToSheets, unvoidSale, voidSale, writeOrderToLedger } from '../actions/sales-ledger.js';
import { whenSaved } from '../core/book-saves.js';
import { _fxRateCache, fetchHistoricalRate } from '../core/exchange-rates.js';
import { scheduleRender } from '../core/navigation.js';
import { screens } from '../core/screens.js';
import { BOOKS, states } from '../core/store.js';
import { readJson } from '../data/device.js';
import { bookCurrencyCode } from '../lib/currency-migration.js';
import { normalizeCurrencyCode } from '../lib/money.js';
import { datedRateKey } from '../lib/sale-fx.js';
import { showToast } from '../lib/toast.js';
import { planWebsiteOrder, rowKey, STRIPE_CHARGE_PI_KEY, WEBSITE_IMPORT_BATCH } from '../lib/website-link.js';
import { addWebsiteInvoice, updateWebsiteInvoice } from './invoices.js';
import { markLinkSwitchedOn, publishWebsiteLinkNow } from './website-link-publish.js';
import { bookLoaded, canWriteBook, online, site } from './website-link-state.js';

const RETRY_MS = 30000;
const RATE_LOOKUPS_PER_RUN = 10;

/**
 * Stripe charge → PaymentIntent, from this session's Stripe pull and the
 * device's memory, read once per planning pass rather than once per row.
 */
function chargeIntentLookup() {
  const map = { ...readJson(STRIPE_CHARGE_PI_KEY, {}) };
  (window._reconPayments || []).forEach(p => { if (p && p.id && p.piId) map[p.id] = p.piId; });
  return (chargeId) => map[chargeId] || '';
}

function cadRateFor(cur, day) {
  const rate = Number(_fxRateCache[datedRateKey(normalizeCurrencyCode(cur, ''), 'CAD', day)]);
  return rate > 0 ? rate : null;
}

function planContext() {
  const histByBook = {};
  Object.keys(BOOKS).forEach(id => { histByBook[id] = (states[id] && states[id].hist) || []; });
  return {
    histByBook,
    knowsBook: id => !!BOOKS[id],
    canWrite: canWriteBook,
    // The same code writeOrderToLedger stamps on the row, so a re-run never
    // "corrects" a currency it just wrote.
    bookCurrencyOf: id => bookCurrencyCode(BOOKS[id]),
    cadRateFor,
    piOfCharge: chargeIntentLookup(),
    consentAt: (site.link.app && site.link.app.importConsentAt) || '',
  };
}

export function scheduleImport(delay = 300) {
  if (!site.started) return;
  clearTimeout(site.importTimer);
  site.importTimer = setTimeout(() => { runWebsiteImport(); }, delay);
}

// ── Import ─────────────────────────────────────────────────────────────────

export async function runWebsiteImport() {
  if (!site.started) return;
  if (site.running) { site.again = true; return; }
  if (!online() || !Object.keys(BOOKS).every(id => states[id])) { screens.renderWebsiteLinkCard(); return; }
  site.running = true;
  screens.renderWebsiteLinkCard();
  try {
    do {
      site.again = false;
      await importOnce();
    } while (site.again && online());
    site.importError = '';
  } catch (e) {
    console.error('[website link] import failed', e);
    site.importError = 'Something went wrong bringing in website orders. It tries again by itself; reload if it keeps happening.';
  } finally {
    site.running = false;
    screens.renderWebsiteLinkCard();
  }
}

async function prefetchRates(docs) {
  const wanted = new Map();
  docs.forEach(d => {
    const web = d.web || {};
    const day = String(web.paidDay || '').slice(0, 10);
    Object.keys(web.books || {}).forEach(id => {
      if (!BOOKS[id]) return;
      const cur = bookCurrencyCode(BOOKS[id]);
      if (cur !== 'CAD' && day && !cadRateFor(cur, day)) wanted.set(`${cur}@${day}`, { cur, day });
    });
  });
  for (const { cur, day } of [...wanted.values()].slice(0, RATE_LOOKUPS_PER_RUN)) {
    try { await fetchHistoricalRate(cur, 'CAD', day); } catch (_) { /* reported as "needs a rate" */ }
  }
}

function byPaidAt(a, b) {
  const x = String((a.web && (a.web.paidAt || a.web.paidDay)) || '');
  const y = String((b.web && (b.web.paidAt || b.web.paidDay)) || '');
  return x < y ? -1 : x > y ? 1 : 0;
}

async function importOnce() {
  // Website orders come in by themselves. The first time, record when the link
  // was switched on: rowPatch keeps tracking already on a hand-entered sale from
  // before that day as the sale's own, never sent to the website as a label.
  if (site.linkKnown && !(site.link.app && site.link.app.importConsentAt)) await markLinkSwitchedOn();
  const all = [...site.docs.values()].filter(d => d && d.web);
  const ctx0 = planContext();
  site.tests = all.filter(d => d.web.test === true).map(doc => planWebsiteOrder(doc, ctx0));

  const real = all.filter(d => d.web.test !== true).sort(byPaidAt);
  // A book that failed to load is not its real data: leave its orders waiting.
  // ⚡ Bolt Optimization: Replace multiple .filter passes with a single imperative loop to eliminate intermediate array allocations
  const waiting = [];
  const candidates = [];
  for (const d of real) {
    if (Object.keys(d.web.books || {}).some(id => BOOKS[id] && !bookLoaded(id))) {
      waiting.push(d);
    } else {
      candidates.push(d);
    }
  }
  site.waitingOnLoad = waiting.length;

  await prefetchRates(candidates);
  // Plan and apply in the same tick from here on: no await may sit between
  // reading the books and writing them. Every pending order is planned, so
  // orders waiting for a decision never hold back new ones; at most
  // WEBSITE_IMPORT_BATCH ready ones are applied per run.
  const ctx = planContext();
  // Choices made before (kept on the order as imported.decisions) still hold
  // when the website pushes the order again — a refund, a dispatch — so the
  // owner is never asked the same question twice.
  const plans = candidates.map(doc => planWebsiteOrder(doc, {
    ...ctx,
    decisions: { ...((doc.imported && doc.imported.decisions) || {}), ...(site.decisions[doc.id] || {}) },
  }));
  site.review = plans.filter(p => p.status === 'review');
  site.blockedBooks = new Set([...plans.filter(p => p.status === 'blocked').flatMap(p => p.blocked)]);
  const ready = plans.filter(p => p.status === 'ready');
  const go = ready.slice(0, WEBSITE_IMPORT_BATCH);
  site.moreWaiting = ready.length - go.length;

  screens.noteWebsiteTodo();
  if (!site.linkKnown) return; // wait for the link's own status (it holds the day the link was switched on)
  // A cached snapshot can be behind this device's own saved rows: wait for the server's.
  if (site.docsFromCache || !go.length) return;

  const touched = new Set();
  const counts = { added: 0, linked: 0, updated: 0 };
  const marks = [];
  go.forEach(plan => {
    try {
      const done = applyPlan(plan);
      done.books.forEach(id => touched.add(id));
      done.results.forEach(result => { counts[result]++; });
    } catch (e) {
      // Nothing of it is left half done in a book, and it is not marked as brought in: it is tried again, and the
      // other orders still come in. Thrown again on its own so the error log gets it.
      setTimeout(() => { throw e; }, 0);
      return;
    }
    marks.push({ orderId: plan.orderId, hash: plan.hash, effect: plan.effect, decisions: plan.decisions || {}, replyAt: plan.replyAt });
  });
  go.forEach(plan => { delete site.decisions[plan.orderId]; });

  if (touched.size) {
    scheduleRender();
    await Promise.all([...touched].map(whenSaved));
  }
  const res = await publishWebsiteLinkNow({ marks, books: [...touched] });
  if (counts.added || counts.linked || counts.updated) {
    site.lastRun = { at: new Date().toISOString(), ...counts };
    const parts = [];
    if (counts.added) parts.push(`${counts.added} website sale${counts.added === 1 ? '' : 's'} added`);
    if (counts.linked) parts.push(`${counts.linked} you’d already entered now linked`);
    if (counts.updated) parts.push(`${counts.updated} updated from the website`);
    showToast(`🛍 ${parts.join(' · ')}`, 'ok', 4500);
  }
  site.refusedMarks = res && Array.isArray(res.refused) ? res.refused.filter(r => r.reason !== 'changed').length : 0;
  if (res && Array.isArray(res.refused) && res.refused.some(r => r.reason === 'not-saved' || r.reason === 'book-unavailable')) {
    scheduleImport(RETRY_MS);
  }
  // The rest come in on the next run: marking these done changes the inbox,
  // and that snapshot starts it.
}

/**
 * Bring one order into its books, one change for each book. A bookshop's order
 * on invoice gets its invoice drafted in the same change as its sale (so one
 * the owner deletes never comes back); otherwise its invoice follows what the
 * website says about the money. Returns the books changed and what each step counted as.
 */
function applyPlan(plan) {
  const books = new Set();
  const results = [];
  const web = site.docs.get(plan.orderId)?.web;
  const trade = web && web.trade ? { ...web, orderId: plan.orderId } : null;
  const first = trade && (plan.actions.find(a => a.bookId === web.firstBook) || plan.actions[0]);
  let billed = false;
  for (const bookId of new Set(plan.actions.map(a => a.bookId))) {
    if (!states[bookId] || !BOOKS[bookId]) continue;
    const actions = plan.actions.filter(a => a.bookId === bookId);
    changeBook(bookId, 'Website order brought in', () => {
      actions.forEach(action => {
        const result = applyAction(action, plan);
        if (result) { books.add(bookId); results.push(result); }
      });
      if (actions.includes(first) && (first.kind === 'new' || first.kind === 'adopt') && addWebsiteInvoice(trade, bookId)) {
        billed = true;
        books.add(bookId);
      }
    });
  }
  const followed = trade && !billed ? updateWebsiteInvoice(trade) : '';
  if (followed) books.add(followed);
  return { books, results };
}

/** Why a website sale no longer counts, in the owner's words. */
function voidReason(paymentStatus) {
  return paymentStatus === 'cancelled' ? 'Cancelled on the website' : 'Refunded on the website';
}

/** Apply one planned step, inside the change to its book. Returns what it counted as, or ''. */
function applyAction(action, plan) {
  const s = states[action.bookId];
  const book = BOOKS[action.bookId];
  if (!s || !book || !Array.isArray(s.hist)) return '';
  if (action.kind === 'new') {
    // A second device or a re-run must never add the same order twice.
    if (s.hist.some(h => h && (h.uid === action.row.uid || h.webOrderId === plan.orderId))) return '';
    addWebsiteRow(action.bookId, action.row);
    return 'added';
  }
  if (action.kind === 'replace') {
    const h = s.hist.find(r => rowKey(r) === action.key);
    if (!h || h.voided) return '';
    voidSale(action.bookId, h, {
      webReplacedBy: action.replacedBy,
      voidedReason: 'Same sale as a website order — the website’s copy replaces it',
    });
    return 'linked';
  }
  if (!action.patch) return '';
  const h = action.kind === 'own'
    ? s.hist.find(r => r && (r.uid === action.uid || r.webOrderId === plan.orderId))
    : s.hist.find(r => rowKey(r) === action.key);
  if (!h) return '';
  applyRowPatch(action.bookId, h, action.patch);
  return action.kind === 'adopt' ? 'linked' : 'updated';
}

function addWebsiteRow(bookId, row) {
  const s = states[bookId];
  if (row.voided) {
    // Refunded with every copy back before it was ever brought in: kept as a
    // record, moves nothing, never sent to the sheet.
    s.hist.unshift({ recordedAt: new Date().toISOString(), enteredBy: 'Website', voidedAt: Date.now(), ...row, voidedReason: voidReason(row.webPaymentStatus) });
    return;
  }
  const { num, chan, qty, price, notes, payment, date, sheetsId, ...extra } = row;
  writeOrderToLedger(bookId, { num, chan, qty, price, notes, payment: payment || null, enteredBy: 'Website', date, sheetsId, extra });
  const saved = s.hist.find(h => h && h.uid === row.uid);
  // The order row went to the sheet with the sale; its shipping row too.
  if (saved && (Number(saved.shippingPaid) || 0) > 0) syncHistRowToSheets(saved, BOOKS[bookId], { order: false });
}

function applyRowPatch(bookId, h, patch) {
  const s = states[bookId];
  const { voided, ...rest } = patch;
  if (voided === true && !h.voided) {
    // Void with the copies it had, so the reversal matches what was taken off.
    voidSale(bookId, h, { ...rest, voidedReason: voidReason(rest.webPaymentStatus || h.webPaymentStatus) });
    return;
  }
  if (voided === false && h.voided) {
    // A refund the bank rejected: the sale counts again, at the website's numbers.
    Object.assign(h, rest);
    unvoidSale(bookId, h);
    return;
  }
  if (!h.voided && Object.prototype.hasOwnProperty.call(rest, 'qty')) {
    // Only matters for a book with no print run, whose on-hand is a running count.
    const delta = (Number(rest.qty) || 0) - (Number(h.qty) || 0);
    s.stock = Math.max(0, (Number(s.stock) || 0) - delta);
  }
  Object.assign(h, rest);
  if (!h.voided) syncHistRowToSheets(h, BOOKS[bookId]);
}

// ── Review choices ─────────────────────────────────────────────────────────

export function decide(orderId, bookId, choice, key = '') {
  if (!orderId || !bookId) return;
  site.decisions[orderId] = {
    ...(site.decisions[orderId] || {}),
    [bookId]: choice === 'same' ? { choice: 'same', key } : { choice: 'different' },
  };
  site.later.delete(orderId);
  scheduleImport(0);
  screens.renderWebsiteLinkCard();
}
