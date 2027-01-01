// Moving copies between the publisher's shelf and the author's.
import { changeBook } from '../actions/change-book.js';
import { updateAllOverview } from '../core/navigation.js';
import { isAuthor } from '../core/session.js';
import { BOOKS, activeBook, states } from '../core/store.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { deriveStockBreakdown, transferAuthorStock } from '../lib/inventory.js';
import { closeM, openM } from '../lib/modal.js';
import { showToast } from '../lib/toast.js';
import { screens } from '../core/screens.js';

let _stDirection = 'to_author';

export function setStockTransferDirection(dir) {
  _stDirection = dir === 'from_author' ? 'from_author' : 'to_author';
  const toBtn = $('st-dir-to-author');
  const fromBtn = $('st-dir-from-author');
  if (toBtn) toBtn.classList.toggle('is-on', _stDirection === 'to_author');
  if (fromBtn) fromBtn.classList.toggle('is-on', _stDirection === 'from_author');
  updateStockTransferPreview();
}

export function openStockTransferModal() {
  if (!activeBook || activeBook === 'all' || isAuthor()) return;
  const book = BOOKS[activeBook];
  const s = states[activeBook];
  if (!book || !s) return;

  const breakdown = deriveStockBreakdown(s, book);
  if ($('st-modal-title')) $('st-modal-title').textContent = `Transfer stock · ${book.title}`;
  if ($('st-cur-publisher')) $('st-cur-publisher').textContent = breakdown.publisherOnHand;
  if ($('st-cur-author')) $('st-cur-author').textContent = breakdown.authorHeld;

  _stDirection = 'to_author';
  const toBtn = $('st-dir-to-author');
  const fromBtn = $('st-dir-from-author');
  if (toBtn) toBtn.classList.add('is-on');
  if (fromBtn) fromBtn.classList.remove('is-on');

  if ($('st-qty')) $('st-qty').value = 1;
  if ($('st-note')) $('st-note').value = '';
  updateStockTransferPreview();
  openM('stock-transfer');
}

export function stepStockTransfer(delta) {
  const input = $('st-qty');
  if (!input) return;
  const cur = parseInt(input.value, 10) || 0;
  const next = Math.max(1, cur + delta);
  input.value = next;
  updateStockTransferPreview();
}

export function onStockTransferQtyChange() {
  updateStockTransferPreview();
}

export function updateStockTransferPreview() {
  if (!activeBook || activeBook === 'all') return;
  const book = BOOKS[activeBook];
  const s = states[activeBook];
  if (!book || !s) return;

  const breakdown = deriveStockBreakdown(s, book);
  const qtyInput = $('st-qty');
  const previewEl = $('st-preview');
  const limitLabel = $('st-qty-limit-label');
  const submitBtn = $('st-submit-btn');

  const maxAllowed = _stDirection === 'to_author' ? breakdown.publisherOnHand : breakdown.authorHeld;
  const qty = parseInt(qtyInput?.value, 10) || 0;

  if (limitLabel) {
    limitLabel.textContent = `(max ${maxAllowed} available)`;
  }

  if (qty <= 0) {
    if (previewEl) previewEl.textContent = 'Please enter a quantity of at least 1 unit.';
    if (submitBtn) submitBtn.disabled = true;
    return;
  }

  if (qty > maxAllowed) {
    if (previewEl) {
      draw(previewEl, `<span style="color:var(--os-text-bad);">Cannot transfer ${qty} copies — only ${maxAllowed} copies currently ${_stDirection === 'to_author' ? 'at publisher warehouse' : 'held by author'}.</span>`);
    }
    if (submitBtn) submitBtn.disabled = true;
    return;
  }

  if (submitBtn) submitBtn.disabled = false;

  const afterPub = _stDirection === 'to_author' ? breakdown.publisherOnHand - qty : breakdown.publisherOnHand + qty;
  const afterAuth = _stDirection === 'to_author' ? breakdown.authorHeld + qty : breakdown.authorHeld - qty;

  if (previewEl) {
    draw(previewEl, `<strong>Result:</strong> Publisher will have <strong>${afterPub}</strong> copies · Author will have <strong>${afterAuth}</strong> copies (${_stDirection === 'to_author' ? 'Handing off ' : 'Returning '}${qty} copies).`);
  }
}

export async function submitStockTransfer() {
  if (!activeBook || activeBook === 'all' || isAuthor()) return;
  const book = BOOKS[activeBook];
  const s = states[activeBook];
  if (!book || !s) return;

  const qtyInput = $('st-qty');
  const qty = parseInt(qtyInput?.value, 10) || 0;
  const note = ($('st-note')?.value || '').trim();

  const breakdown = deriveStockBreakdown(s, book);
  const maxAllowed = _stDirection === 'to_author' ? breakdown.publisherOnHand : breakdown.authorHeld;

  if (qty <= 0 || qty > maxAllowed) {
    showToast(`Invalid transfer quantity (max ${maxAllowed})`, 'warn');
    return;
  }

  const delta = _stDirection === 'to_author' ? qty : -qty;
  await changeBook(activeBook, 'Copies moved between you and the author', () => { transferAuthorStock(s, book, delta, note); }).saved;
  closeM('stock-transfer');
  screens.updateDash();
  updateAllOverview();
  showToast(`✓ Transferred ${qty} ${qty === 1 ? 'copy' : 'copies'} ${_stDirection === 'to_author' ? 'to author' : 'back to publisher'}`);
}

/** Let the page's buttons reach this. */
export function startStockTransfer() {

}
