// Following money from one page to the record behind it: each kind of link, and the page it opens.
import { switchBook, switchTab } from '../core/navigation.js';
import { isAuthor } from '../core/session.js';
import { BOOKS, activeBook, states } from '../core/store.js';
import { focusExpenseRow } from './book-expenses.js';
import { searchOpenHistory, showWholeHistory } from './history-page.js';
import { openLedgerChecks } from './ledger-checks.js';
import { findByData, initMoneyLinks, registerMoneyOpener, setMoneyLinkNotifier, spotlight, whenDrawn } from './money-links.js';
import { reconClearFilters, switchStripeSubTab } from './payments-list.js';
import { receipts } from './receipts-door.js';
import { openInvoiceFromAlert } from './stripe-watch.js';
import { taxCentre } from './taxcentre-door.js';
import { $ } from '../lib/dom.js';
import { _prefersReducedMotion } from '../lib/modal.js';
import { findSaleForCharge } from '../lib/money-trail.js';
import { showToast } from '../lib/toast.js';

/** History on one sale: its book, no search or channel filter, every row shown, the row picked out. */
async function openSaleRecord(ref) {
  let bookId = ref.book || '';
  let row = null;
  if (ref.charge) {
    const hit = findSaleForCharge(states, ref.charge, bookId);
    if (hit) { bookId = hit.bookId; row = hit.row; }
  } else {
    const want = String(ref.id);
    row = (states[bookId]?.hist || []).find(h => h && (String(h.id || h.num) === want || String(h.num) === want));
  }
  if (!row || !BOOKS[bookId]) return false;
  if (activeBook !== bookId) switchBook(bookId);
  switchTab('history');
  showWholeHistory(bookId);
  const key = String(row.id || row.num || '');
  const find = () => findByData($('hist-body'), 'tr[data-sale-key]', 'saleKey', key);
  let el = await whenDrawn(find, 10);
  if (!el && row.num) {
    // An old voided sale is folded out of the default view; a search shows it.
    searchOpenHistory(String(row.num));
    el = await whenDrawn(find, 10);
  }
  if (!el) return false;
  spotlight(el);
  return true;
}

/** The Stripe payments list on one payment: Needs you, Ready or Done. */
async function openPaymentRecord(ref) {
  switchTab('reconcile');
  switchStripeSubTab('payments');
  if (!(window._reconPayments || []).some(p => p.id === ref.id)) return false;
  reconClearFilters();
  const idSafe = String(ref.id).replace(/[^A-Za-z0-9_]/g, '');
  const el = await whenDrawn(() => findByData($('tab-reconcile'), '[data-recon-id]', 'reconId', idSafe));
  if (!el) return false;
  spotlight(el);
  return true;
}

/** Say how each kind of money link is opened. */
export function startMoneyOpeners() {
  registerMoneyOpener('sale', openSaleRecord);
  registerMoneyOpener('payment', openPaymentRecord);
  registerMoneyOpener('payments', async () => {
    switchTab('reconcile');
    switchStripeSubTab('payments');
    const el = await whenDrawn(() => $('recon-sec-need')?.closest('section') || null, 6);
    if (el) el.scrollIntoView({ block: 'start', behavior: _prefersReducedMotion() ? 'auto' : 'smooth' });
    return true;
  });
  registerMoneyOpener('stripeFees', async () => {
    switchTab('reconcile');
    switchStripeSubTab('fees');
    return true;
  });
  registerMoneyOpener('invoice', async (ref) => { openInvoiceFromAlert(ref.id); return true; });
  registerMoneyOpener('ledger', ref => taxCentre.call('tcOpenLedgerEntry', ref));
  registerMoneyOpener('bookExpense', async (ref) => {
    if (!BOOKS[ref.book] || !(states[ref.book]?.expenses || []).some(e => e && String(e.id) === String(ref.id))) return false;
    if (activeBook !== ref.book) switchBook(ref.book);
    switchTab('expenses');
    return focusExpenseRow(ref.id);
  });
  registerMoneyOpener('bank', async (ref) => receipts.call('openBankCheckAt', ref.id, ref.year));
  registerMoneyOpener('checks', openLedgerChecks);
  setMoneyLinkNotifier(text => showToast(text, 'warn'));
  initMoneyLinks();
  registerMoneyOpener('payout', async (ref) => {
    if (!BOOKS[ref.book]) return false;
    if (window.IS_PUBLISHER && !isAuthor() && (states[ref.book]?.artistPayouts || []).some(p => p && String(p.id) === String(ref.id))) {
      await taxCentre.call('openEditArtistPayout', ref.book, ref.id);
      return true;
    }
    // An author sees the settlement on their own dashboard.
    if (activeBook !== ref.book) switchBook(ref.book);
    switchTab('dashboard');
    return true;
  });
}
