// Correcting a sale or a consignment line: the Edit pop-up, its save, voiding it, and counting stock again from the history.
import { saveState } from '../core/book-saves.js';
import { renderAll } from '../core/navigation.js';
import { recomputeAfters } from '../core/recompute.js';
import { isAuthor } from '../core/session.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { activeBook, getBook, getState } from '../core/store.js';
import { editStoreEntry, storeSalePrice, voidStoreEntry } from './consignment-moves.js';
import { updateDash } from './dashboard.js';
import { findKeptAllPayout, recordKeptAllAsReceived } from './kept-all.js';
import { editHistEntry, unvoidHistEntry, voidHistEntry } from './sales-ledger.js';
import { syncToSheets } from './sheets-bridge.js';
import { shippingPurchaseRowPayload } from './shipping-orders.js';
import { renderTaxCenter } from './taxcentre-door.js';
import { exposeToPage } from '../lib/actions.js';
import { WEBSITE_TAB_NAME, websiteOrderUrl } from '../lib/app-switch.js';
import { chanLabel } from '../lib/channel-colors.js';
import { hasBackend } from '../lib/cloud-api.js';
import { ledgerSaleIndexForHistMirror } from '../lib/consignment.js';
import { $ } from '../lib/dom.js';
import { deriveOnHand } from '../lib/inventory.js';
import { closeM, confirmDialog, openM } from '../lib/modal.js';
import { cadEquivalentForSale, fmt, getBookCurrencyCode, normalizeCurrencyCode, roundCents, salePayment } from '../lib/money.js';
import { showToast } from '../lib/toast.js';

let editCtx = null; // { kind:'hist'|'ledger', idx, snapshot }

// Reverse an "artist keeps all" settlement after the fact: the artist had kept
// the full gross (publisher cut forgiven), but later forwarded the entire amount.
// This removes the kept-all payout so the publisher holds the cash and the artist
// is owed their normal share — matching the "transfer received" outcome. Revenue
// was already booked at settlement time, so it is left untouched.
export async function convertKeptAllToReceived() {
  if (!editCtx || editCtx.kind !== 'hist') return;
  const h = getState().hist[editCtx.idx];
  if (h && await recordKeptAllAsReceived(activeBook, h)) closeM('edit-entry');
}

// A shop's sale is recorded under that shop, in Consignment, so the order window doesn't offer it as a channel: typed
// in here it had no shop and never came off the copies on hand. A row that already has it keeps the choice, as does one
// with any other channel the list doesn't offer ("Direct" from an import): it showed as an empty box.
function showSavedChannel(chan) {
  const select = $('edit-chan'), saved = chan || '';
  select.querySelector('option[data-saved]')?.remove();
  if (![...select.options].some(o => o.value === saved)) {
    const option = new Option(chanLabel(saved), saved);
    option.dataset.saved = '';
    select.add(option, [...select.options].find(o => o.value === 'Other') || null);
  }
  select.value = saved;
}

export function openEditHist(idx) {
  const s = getState(), book = getBook(), h = s.hist[idx];
  if (!h) return;
  if (h.artistSettlementId) { showToast('Undo the author settlement before changing this sale.', 'warn'); return; }
  // A consignment sale shown here is a mirror of its ledger row, and the ledger
  // row is the record that reaches the Google Sheet and gets re-derived on every
  // recompute. Editing the mirror directly would be overwritten, so send the
  // publisher to the editor that actually owns the numbers — the same redirect
  // the Tax Center's edit button already performs.
  if (h.consignmentLink) {
    const lIdx = ledgerSaleIndexForHistMirror(s, h);
    if (lIdx !== -1) { openEditLedger(lIdx); return; }
  }
  editCtx = { kind: 'hist', idx, snapshot: JSON.parse(JSON.stringify(h)) };
  $('edit-modal-title').textContent = 'Edit order entry';
  $('edit-modal-type-badge').textContent = chanLabel(h.chan) + ' order';
  $('edit-order-fields').style.display = '';
  $('edit-ledger-fields').style.display = 'none';
  $('edit-sym').textContent = book.currency;
  $('edit-num').value = h.num;
  $('edit-date').value = h.date;
  $('edit-qty').value = h.qty;
  $('edit-price').value = Number(h.price).toFixed(2);
  showSavedChannel(h.chan);
  $('edit-notes').value = h.notes || '';
  $('edit-diff-preview').style.display = 'none';
  // Direct-to-artist "kept all" entries can be reconciled later if the artist
  // ends up forwarding the full amount after their cut was forgiven.
  const settleZone = $('edit-settle-zone');
  if (settleZone) {
    const pIdx = findKeptAllPayout(s, h.num);
    if (h.directToArtist && !h.artistPending && pIdx !== -1) {
      const kept = s.artistPayouts[pIdx];
      const amt = roundCents((Number(kept.amount) || 0) + (Number(kept.forgivenCut) || 0));
      settleZone.style.display = '';
      $('edit-settle-body').innerHTML =
        `This sale was settled as <strong>artist keeps all</strong> — the artist kept ${fmt(amt, book.currency)} and your cut was forgiven. ` +
        `If they later forwarded the full amount, record it to reverse that payout so the publisher holds the cash and the artist is owed their normal share.`;
    } else {
      settleZone.style.display = 'none';
    }
  }
  if (h.voided) {
    $('edit-void-btn').textContent = 'Unvoid this entry';
    $('edit-void-body').textContent = 'This entry is currently voided. Unvoiding will re-apply its stock and revenue effects.';
  } else {
    $('edit-void-btn').textContent = 'Void this entry';
    $('edit-void-body').textContent = 'Voiding reverses all stock and revenue effects. The entry stays visible as struck-through for your records.';
  }
  setEditWebsiteLock(!!h.webOrderId, String(h.webOrderId || ''));
  openM('edit-entry');
}

// What the owner is told when they try to void or delete a website sale.
export const WEBSITE_SALE_LOCKED = 'This sale follows your website — refund it there and it updates here by itself.';

// A sale that came from the website: its copies, channel, order number and
// void follow the website, which refunds and restocks it there. Changing them
// here would put this ledger out of step with the order it mirrors.
function setEditWebsiteLock(locked, webOrderId = '') {
  ['edit-qty', 'edit-chan', 'edit-num'].forEach(id => {
    const el = $(id);
    if (!el) return;
    el.disabled = locked;
    if (locked) el.setAttribute('aria-describedby', 'edit-web-note');
    else el.removeAttribute('aria-describedby');
  });
  const note = $('edit-web-note');
  if (note) note.hidden = !locked;
  // "Open on the website ↗": the publisher's way to the order this sale follows.
  const open = $('edit-web-open');
  if (open) {
    const show = locked && !!webOrderId && window.IS_PUBLISHER && !isAuthor();
    open.hidden = !show;
    open.href = show ? websiteOrderUrl(webOrderId) : websiteOrderUrl('');
    open.target = WEBSITE_TAB_NAME;
    if (show) open.dataset.openWebsite = String(webOrderId);
    else delete open.dataset.openWebsite;
  }
  const voidZone = $('edit-void-zone');
  if (voidZone) voidZone.style.display = locked ? 'none' : '';
}

export function openEditLedger(idx) {
  const s = getState(), book = getBook(), e = s.ledger[idx];
  if (!e) return;
  editCtx = { kind: 'ledger', idx, snapshot: JSON.parse(JSON.stringify(e)) };
  $('edit-modal-title').textContent = 'Edit consignment entry';
  $('edit-modal-type-badge').textContent = e.storeName + ' · ' + e.type;
  $('edit-order-fields').style.display = 'none';
  $('edit-ledger-fields').style.display = '';
  const settleZoneL = $('edit-settle-zone');
  if (settleZoneL) settleZoneL.style.display = 'none';
  $('edit-l-date').value = e.date;
  $('edit-l-qty').value = e.qty;
  $('edit-l-rate').value = e.rate;
  $('edit-l-notes').value = e.notes || '';
  // Sale price is editable directly for Sale rows (other types carry no price).
  // Back-derive the current per-unit price from amountDue so the field shows
  // what was actually charged, then let the user correct a mistaken price.
  const priceRow = $('edit-l-price-row');
  if (e.type === 'Sale') {
    const derivedPrice = storeSalePrice(e, book);
    $('edit-l-price').value = (derivedPrice || 0).toFixed(2);
    if ($('edit-l-price-sym')) $('edit-l-price-sym').textContent = book.currency;
    if (priceRow) priceRow.style.display = '';
  } else if (priceRow) {
    priceRow.style.display = 'none';
  }
  if (e.voided) {
    $('edit-void-btn').textContent = 'Unvoid this entry';
    $('edit-void-body').textContent = 'This entry is currently voided. Unvoiding will re-apply its effects on consignment stock and payments.';
  } else {
    $('edit-void-btn').textContent = 'Void this entry';
    $('edit-void-body').textContent = 'Voiding reverses the qty and payment effects of this entry. It stays visible as struck-through.';
  }
  setEditWebsiteLock(false);
  openM('edit-entry');
}

function saveHistEntryEdit(s, book) {
  editHistEntry(s, book, s.hist[editCtx.idx], {
    qty: parseInt($('edit-qty').value),
    price: parseFloat($('edit-price').value),
    chan: $('edit-chan').value,
    num: $('edit-num').value.trim(),
    date: $('edit-date').value,
    notes: $('edit-notes').value.trim(),
  });
}

/**
 * Upsert one sale's Google Sheet row (and, with `shipping`, the row for the
 * shipping its customer paid), keyed by the row's own sheetsId. Shared by the
 * edit dialog, un-voiding, and website orders the website changed later.
 * `order: false` sends only the shipping row. Consignment mirrors are skipped:
 * their ledger row is the record that reaches the sheet.
 */
export function syncHistRowToSheets(h, book, { order = true, shipping = true } = {}) {
  if (!h || !book || !hasBackend('sheets', sheetsUrl) || h.consignmentLink) return;
  const nativeCur = normalizeCurrencyCode(getBookCurrencyCode(book), 'CAD');
  if (order) {
    const totalNative = h.qty * h.price;
    const cadEquiv = cadEquivalentForSale({ nativeCurrency: nativeCur, totalNative, payment: salePayment(h) });
    syncToSheets({
      type: 'order',
      book: book.title,
      date: h.date,
      num: h.num,
      chan: h.chan,
      qty: h.qty,
      price: h.price,
      total: totalNative,
      stockAfter: h.after,
      notes: h.notes || '',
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
  if (shipping && (Number(h.shippingPaid || 0) || 0) > 0) {
    syncToSheets(shippingPurchaseRowPayload(book, nativeCur, h));
  }
}

// Ledger entry edit (date, qty, rate, notes). Quantity changes are
// reconciled against on-hand stock and the store's counters so the
// ledger, the store card, and inventory never drift apart.
function saveLedgerEntryEdit(s, book) {
  const e = s.ledger[editCtx.idx];
  // The price field is filled in with the exact one rounded to cents. While it still shows that, the price wasn't
  // touched: leaving it out keeps the exact one, so a notes or copies edit doesn't drift the amount by a cent.
  const typed = parseFloat($('edit-l-price')?.value ?? '');
  const price = typed === Number((storeSalePrice(e, book) || 0).toFixed(2)) ? undefined : typed;
  const { invoiceNum, unlinked } = editStoreEntry(s, book, e, {
    date: $('edit-l-date').value,
    notes: $('edit-l-notes').value.trim(),
    qty: parseInt($('edit-l-qty').value),
    rate: parseFloat($('edit-l-rate').value),
    price,
  });
  if (invoiceNum !== undefined) {
    showToast(`This sale is on invoice ${invoiceNum} — reopen it to re-import the new amount.`, 'warn', 4500);
  }
  if (unlinked && hasBackend('sheets', sheetsUrl)) {
    showToast('Saved here, but this older entry has no link to your Google Sheet — run "Repair legacy rows" on the Sheets tab to update it there.', 'warn', 6000);
  }
}

export function saveEntryEdit() {
  if (!editCtx) return;
  const s = getState(), book = getBook();
  if (editCtx.kind === 'hist' && s.hist[editCtx.idx]?.artistSettlementId) { showToast('Undo the author settlement before changing this sale.', 'warn'); return; }
  if (editCtx.kind === 'hist') {
    saveHistEntryEdit(s, book);
  } else {
    saveLedgerEntryEdit(s, book);
  }

  recomputeAfters(s, book);
  closeM('edit-entry');
  renderAll(); updateDash(); saveState(activeBook);
  if ($('tab-taxcenter') && $('tab-taxcenter').classList.contains('active')) {
    renderTaxCenter();
  }
  showToast('✓ Entry updated');
}

// User-triggered repair for on-hand drift (e.g. a consignment that didn't
// reduce inventory, or an offline-merge hiccup). Shows the before/after and
// the assumption before touching anything, since maxPrint is the baseline.
export async function recalcOnHand() {
  const s = getState(), book = getBook();
  const current = s.stock || 0;
  const derived = deriveOnHand(s, book);
  if (derived === current) { showToast('✓ On-hand already matches your records'); return; }
  const diff = derived - current;
  const ok = await confirmDialog(
    `Recalculate on-hand for "${book.title}" from your records? ` +
    `It will change from ${current} to ${derived} (${diff > 0 ? '+' : ''}${diff}). ` +
    `On-hand = ${book.maxPrint} printed − direct sales − books out on consignment + restocked returns, ` +
    `so confirm ${book.maxPrint} is the total you've ever printed.`,
    { title: 'Recalculate on-hand', okLabel: 'Apply' }
  );
  if (!ok) return;
  s.stock = derived;
  recomputeAfters(s, book);
  renderAll(); updateDash(); saveState(activeBook);
  showToast(`✓ On-hand recalculated: ${current} → ${derived}`);
}

export function voidEntry() {
  if (!editCtx) return;
  const s = getState(), book = getBook();

  if (editCtx.kind === 'hist') {
    const h = s.hist[editCtx.idx];
    if (!h) return;
    if (h.artistSettlementId) { showToast('Undo the author settlement before voiding this sale.', 'warn'); return; }
    if (h.webOrderId) { showToast(WEBSITE_SALE_LOCKED, 'warn', 5000); return; }
    if (!h.voided) {
      voidHistEntry(s, book, h);
      showToast('Entry voided — stock & revenue reversed (Sheets row delete queued)', 'warn');
    } else {
      unvoidHistEntry(s, book, h);
      showToast('Entry unvoided — effects restored (Sheets row restore queued)');
    }
  } else {
    const e = s.ledger[editCtx.idx];
    if (!e) return;
    if (!e.voided) {
      voidStoreEntry(activeBook, e);
      // Decision #4: keep invoiceId/invoiceNum across the void (so unvoid restores
      // the link) and never auto-un-pay the invoice. maybeAutoPayInvoiceForLedger
      // already excludes voided sales from its "all paid?" check.
      if (e.type === 'Sale' && e.invoiceNum) showToast(`Sale was on invoice ${e.invoiceNum}`, 'warn', 4000);
      showToast('Consignment entry voided — effects reversed (Sheets row delete queued)', 'warn');
    } else {
      voidStoreEntry(activeBook, e, { undo: true });
      showToast('Consignment entry unvoided — effects restored (Sheets row restore queued)');
    }
  }

  closeM('edit-entry');
  renderAll(); updateDash(); saveState(activeBook);
}

/** Let the page's buttons reach this. */
export function startEditEntry() {
  exposeToPage({ recalcOnHand, openEditHist, openEditLedger, saveEntryEdit, convertKeptAllToReceived, voidEntry });
}
