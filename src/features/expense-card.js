// The book page's card of expenses an author is waiting to be paid back.
import { changeBook } from '../actions/change-book.js';
import { costTagHtml } from './bento.js';
import { isAuthor } from '../core/session.js';
import { activeBook, getBook, getState } from '../core/store.js';
import { exposeToPage, on, registerActions } from '../lib/actions.js';
import { expensesInSettleUp } from '../lib/artist-settlement.js';
import { today } from '../lib/calendar-day.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml, safeHttpUrl } from '../lib/html.js';
import { authorExpensesOwed } from '../lib/money-totals.js';
import { fmt, fmtD } from '../lib/money.js';
import { showToast } from '../lib/toast.js';
import { screens } from '../core/screens.js';

export function markExpenseReceived(id) {
  const s = getState(), book = getBook(), cur = book.currency;
  const e = s.expenses.find(x => x.id === id);
  if (!e) return;
  changeBook(activeBook, 'Expense paid back', () => { e.received = true; e.receivedDate = today(); });
  renderPendingExpenses(); screens.renderExpenses(); screens.updateDash();
  showToast(`✓ Expense marked as received — ${fmt(e.amount, cur)}`);
}

// A long list of these made the whole dashboard slow to open: the first few
// show, and the rest open on a tap.
const PENDING_PREVIEW = 10;
let _allPendingFor = ''; // the book whose full list is open

export function renderPendingExpenses() {
  const s = getState(), book = getBook(), cur = book.currency;
  const pending = authorExpensesOwed(s, cur).rows.slice();
  const sect = $('d-pending-expenses-sect'), list = $('d-pending-expenses-list');
  if (!sect) return;
  // In the Settle up, one net payment covers these.
  const settle = expensesInSettleUp(book, s);
  // On a profit-sharing book the money card lists these receipts with their
  // own Mark received button, and carries the payment-link ask, so they
  // aren't listed twice.
  if (book.profitTiers?.length) {
    for (let i = pending.length - 1; i >= 0; i--) if (settle.ids.has(String(pending[i].id))) pending.splice(i, 1);
  }
  if (!pending.length) { sect.style.display = 'none'; return; }
  sect.style.display = '';
  const settleHtml = `<span class="pill gray" title="Counted in Settle up — one payment covers both sides">In Settle up</span>`;
  const fullLink = safeHttpUrl(s.artistPaymentLink);
  const payHtml = fullLink
    ? `<a href="${escapeHtml(fullLink)}" target="_blank" rel="noopener" class="btn sm" style="text-decoration:none;background:var(--os-mint);color:var(--os-text-good);border-color:rgba(42,99,72,.2);">↗ Payment link</a>`
    : isAuthor()
      ? `<button type="button" class="btn sm gold" ${on.click('goToPayLinkSetup')} title="Add the link your publisher pays you back through">Set up your payment link</button>`
      : `<button type="button" class="btn sm outline" ${on.click('askAuthorForPayLink')} title="Send the author simple steps to add the link you'll pay them back through">✉ Ask author to add payment link</button>`;
  const open = _allPendingFor === activeBook;
  const foldable = pending.length > PENDING_PREVIEW + 2; // never a tap for one or two more
  const more = foldable ? `<button type="button" class="btn sm" style="place-self:center;margin-block:var(--space-2) var(--space-4);" data-action="pending.all" aria-expanded="${open}">${open ? 'Show fewer' : `Show all ${pending.length}`}</button>` : '';
  draw(list, (foldable && !open ? pending.slice(0, PENDING_PREVIEW) : pending).map(e => `
    <div class="pending-card">
      <div>
        <div class="pending-card-head">
          <span class="pill amber">⏳ Awaiting payment</span>
          <span class="pending-card-num">${fmt(e.amount, cur)}</span>
        </div>
        <div class="pending-card-meta"><span class="pending-card-when">${fmtD(e.date)}</span><span class="pending-card-sep" aria-hidden="true"> · </span>${costTagHtml(e.cat)}<span class="pending-card-sep" aria-hidden="true"> · </span><strong class="pending-card-desc">${escapeHtml(e.desc)}</strong></div>
        <div class="pending-card-note">${escapeHtml(e.ref) || ''}</div>
      </div>
      <div class="pending-card-actions">
        ${settle.ids.has(String(e.id)) ? settleHtml + (settle.publisherPays ? payHtml : '') : payHtml}
        <button class="btn gold" ${on.click('markExpenseReceived', e.id)}>✓ Mark received</button>
      </div>
    </div>`).join('') + more);
}

/** Let the page's buttons reach this. */
export function startExpenseCard() {
  exposeToPage({ markExpenseReceived });
  registerActions({
    'pending.all': () => { _allPendingFor = _allPendingFor === activeBook ? '' : activeBook; renderPendingExpenses(); },
  });
}
