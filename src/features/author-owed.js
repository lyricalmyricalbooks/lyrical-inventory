// The "author is owed" banner on a book, and the payment link an author is paid back with.
import { changeBook } from '../actions/change-book.js';
import { isAuthor } from '../core/session.js';
import { activeBook, getBook, getState } from '../core/store.js';
import { exposeToPage } from '../lib/actions.js';
import { expensesInSettleUp } from '../lib/artist-settlement.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { authorExpensesOwed, moneyTotalText } from '../lib/money-totals.js';
import { fmt, fmtD } from '../lib/money.js';
import { showToast } from '../lib/toast.js';

export function saveArtistPaymentLink() {
  keepArtistPaymentLink(activeBook, ($('artist-pay-link-input').value || '').trim());
  showToast('✓ Payment link saved');
}

export function keepArtistPaymentLink(bookId, link) {
  return changeBook(bookId, 'Author pay link saved', (s, book) => {
    s.artistPaymentLink = link;
    // Also store on book object so publisher can read it
    book.artistPaymentLink = link;
  }).saved;
}

export function renderArtistReimburseBanner() {
  const s = getState(), book = getBook(), cur = book.currency;
  // Show payment link card for authors
  const linkCard = $('artist-payment-link-card');
  if (linkCard) {
    if (isAuthor()) {
      linkCard.style.display = '';
      const inp = $('artist-pay-link-input');
      if (inp && !inp.value) inp.value = s.artistPaymentLink || '';
    } else {
      linkCard.style.display = 'none';
    }
  }
  // Author banner: expenses the publisher still has to pay back. Once the
  // publisher marks one as paid ("Mark received" on their side) it drops off,
  // and the banner disappears when nothing is left to reimburse.
  const banner = $('artist-reimburse-banner');
  if (!banner) return;
  if (!isAuthor()) { banner.style.display = 'none'; return; }
  // The same rows and total the publisher's dashboard and Settle up count.
  const owedNow = authorExpensesOwed(s, cur);
  const owed = owedNow.rows;
  if (!owed.length) { banner.style.display = 'none'; return; }
  // In a Settle up these come off the one net payment instead of being paid
  // to the link on their own.
  const settle = expensesInSettleUp(book, s);
  const inSettle = owed.filter(e => settle.ids.has(String(e.id))).length;
  // Every one of them is a line on the money card, which says the rest.
  if (inSettle === owed.length && book.profitTiers?.length) { banner.style.display = 'none'; return; }
  banner.style.display = '';
  $('arb-amount').textContent = moneyTotalText(owedNow.byCurrency, fmt(0, cur));
  $('arb-detail').textContent = `${owed.length} expense${owed.length !== 1 ? 's' : ''} your publisher will pay you back for`;
  const linkNote = s.artistPaymentLink ? 'Your publisher pays this to your saved payment link' : 'Add your payment link below so your publisher can pay you';
  const settleNote = n => settle.publisherPays
    ? `${n === 1 ? 'is' : 'are'} counted in Settle up, where your publisher pays you one net amount`
    : `come${n === 1 ? 's' : ''} off what you send your publisher in Settle up`;
  $('arb-hint').textContent = !inSettle ? linkNote
    : inSettle === owed.length ? `${owed.length === 1 ? 'This' : 'These'} ${settleNote(owed.length)}`
      : `${inSettle} of these ${settleNote(inSettle)} · ${s.artistPaymentLink ? 'the rest go to your saved payment link' : 'add your payment link below for the rest'}`;
  draw($('arb-items'), owed.map(e => `
    <div class="mbi-row">
      <div class="mbi-desc">${escapeHtml(e.desc)} · ${fmtD(e.date)} · <span class="metric-banner-cat">${escapeHtml(e.cat)}</span></div>
      <div class="mbi-amt">${fmt(e.amount, cur)}</div>
    </div>`).join(''));
}

/** Let the page's buttons reach this. */
export function startAuthorOwed() {
  exposeToPage({ saveArtistPaymentLink });
}
