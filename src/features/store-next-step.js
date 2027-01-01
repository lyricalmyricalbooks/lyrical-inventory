// The black button on a shop's card: the one next step for that shop. A shop
// that owes money is asked for it; any other shop is sent books. Asking never
// sends anything by itself: it opens the unpaid invoice the shop already has
// (with its email and reminder buttons), or writes a new one from the sales
// that are not on an invoice yet, for the owner to check.
import { escapeHtml } from '../lib/html.js';
import { fmt } from '../lib/money.js';
import { unbilledSales } from '../lib/invoice-actions.js';
import { invoicesForBook } from '../lib/invoices.js';
import { on, registerActions } from '../lib/actions.js';
import { BOOKS, activeBook, getState, states } from '../core/store.js';
import { invoicesVisibleHere } from '../core/invoice-records.js';
import { screens } from '../core/screens.js';

/** Where "Ask for" leads for one shop: an invoice to open, or a new one to write. */
function askTarget(state, invoices, storeId) {
  if (unbilledSales(state).some(r => String(r.storeId) === String(storeId))) return { to: 'new' };
  const waiting = (invoices || [])
    .filter(i => String(i.storeId) === String(storeId) && !['paid', 'cancelled'].includes(i.status))
    .sort((a, b) => String(a.dueDate || '').localeCompare(String(b.dueDate || '')));
  return waiting.length ? { to: 'invoice', id: waiting[0].id } : { to: 'new' };
}

/** The first buttons on a shop's card, the black one first. */
function storeStepsHtml(st, cur) {
  wire();
  const { id } = st;
  const owes = st.amountOwed > 0 && invoicesVisibleHere();
  return `${owes ? `<button type="button" class="btn sm gold" data-action="store.ask" data-store="${escapeHtml(st.id)}">Ask for ${escapeHtml(fmt(st.amountOwed, cur))}</button>` : ''}`
    + `<button type="button" class="btn sm${owes ? '' : ' gold'}" data-send-to="${escapeHtml(st.id)}" ${on.click('openSend', id)}>Send books</button>`
    + `<button type="button" class="btn sm" ${on.click('openSale', id)} ${st.outstanding ? '' : 'disabled'}>Record sale</button>`;
}

let wired = false;
function wire() {
  if (wired) return;
  wired = true;
  registerActions({
    'store.ask': (el) => {
      const storeId = el.dataset.store;
      const target = askTarget(getState(), invoicesForBook(states, BOOKS, activeBook).map(row => row.inv), storeId);
      if (target.to === 'invoice') screens.viewInvoice(target.id);
      else screens.openCreateInvoice(Number(storeId) || storeId);
    },
  });
}

export { askTarget, storeStepsHtml };
