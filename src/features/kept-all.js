// A sale whose author kept all the money: recording that the publisher's share has since come in.
import { saveState } from '../core/book-saves.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { BOOKS, activeBook, states } from '../core/store.js';
import { renderArtistTransfers } from './author-money.js';
import { updateDash } from './dashboard.js';
import { renderHist } from './history-page.js';
import { syncToSheets } from './sheets-bridge.js';
import { hasBackend } from '../lib/cloud-api.js';
import { escapeHtml } from '../lib/html.js';
import { confirmDialog } from '../lib/modal.js';
import { cadEquivalentForSale, fmt, getBookCurrencyCode, normalizeCurrencyCode, roundCents, salePayment } from '../lib/money.js';
import { showToast } from '../lib/toast.js';

// Locate the payout recorded when a direct-to-artist sale was settled as
// "artist keeps all" (publisher cut forgiven). Returns the index in
// s.artistPayouts, or -1 if none matches this order number.
export function findKeptAllPayout(s, num) {
  if (!s.artistPayouts || !num) return -1;
  const kept = p => !p.voided && p.method === 'Kept from direct sale (full)';
  // The payout names its sale; an older one without that is found by its note,
  // which starts "<num> — ". A plain substring match let sale #1 find #12's.
  const exact = s.artistPayouts.findIndex(p => kept(p) && p.sourceNum !== undefined && String(p.sourceNum) === String(num));
  if (exact !== -1) return exact;
  return s.artistPayouts.findIndex(p => kept(p) && p.sourceNum === undefined &&
    typeof p.notes === 'string' && p.notes.startsWith(`${num} — `));
}

export async function recordKeptAllAsReceived(bookId, h, { asked = false } = {}) {
  const s = states[bookId], book = BOOKS[bookId];
  const pIdx = findKeptAllPayout(s, h.num);
  if (pIdx === -1) { showToast('No "kept all" payout found for this entry'); return; }
  const payout = s.artistPayouts[pIdx];

  if (!asked && !(await confirmDialog(
    `Record ${escapeHtml(h.num)} as fully forwarded?\n\n` +
    `This sale was settled as "artist keeps all" — the artist kept ${fmt(roundCents((Number(payout.amount) || 0) + (Number(payout.forgivenCut) || 0)), book.currency)} ` +
    `and your cut was forgiven. Recording the full transfer removes that ` +
    `${fmt(payout.amount, book.currency)} payout: the publisher now holds all the cash and the artist ` +
    `is owed their normal share again.`,
    { okLabel: 'Record full transfer' }
  ))) return;

  // Remove the kept-all payout — the artist no longer keeps the cash.
  s.artistPayouts.splice(pIdx, 1);
  // Refresh the note to reflect the forwarded transfer.
  h.notes = (h.notes || '').replace(/\s*·?\s*Artist kept full amount \(publisher cut forgiven\)/, '').trim();
  h.notes = (h.notes ? h.notes + ' · ' : '') + 'Full transfer received';
  h.edited = true;

  if (bookId === activeBook) { renderHist(); updateDash(); renderArtistTransfers(); }
  await saveState(bookId);

  if (hasBackend('sheets', sheetsUrl) && !h.consignmentLink) {
    const nativeCur = normalizeCurrencyCode(getBookCurrencyCode(book), 'CAD');
    const totalNative = h.qty * h.price;
    const cadEquiv = cadEquivalentForSale({ nativeCurrency: nativeCur, totalNative, payment: salePayment(h) });
    syncToSheets({
      type: 'order', book: book.title, date: h.date, num: h.num, chan: h.chan,
      qty: h.qty, price: h.price, total: totalNative, stockAfter: h.after,
      notes: (h.notes || '') + ' [FULL TRANSFER RECEIVED AFTER KEEP-ALL]',
      sheetsId: h.sheetsId || '',
      currency: nativeCur,
      paymentCurrency: normalizeCurrencyCode(h.payment?.currency || nativeCur, 'CAD'),
      paymentAmount: salePayment(h)?.amount ?? totalNative,
      paymentRate: h.payment?.rate ?? '',
      convertedTotal: cadEquiv,
      enteredBy: h.enteredBy || '',
      status: 'OK'
    });
  }
  showToast(`✓ Full transfer recorded — ${fmt(payout.amount, book.currency)} payout reversed`);
  return true;
}
