// The register at a book fair: opening today's sales, the fair's name, and the summary to share.
import { voidSale } from '../actions/sales-ledger.js';
import { syncCatalog } from '../core/catalogue-refresh.js';
import { posExtraBooks, saveCatalogWithDeletions } from '../core/catalogue.js';
import { updateHeader } from '../core/navigation.js';
import { screens } from '../core/screens.js';
import { BOOKS, states } from '../core/store.js';
import { today } from '../lib/calendar-day.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { fairDaySummary, removeRegisterSale, saveCurrentFair } from '../lib/fair-mode.js';
import { escapeHtml } from '../lib/html.js';
import { closeM, confirmDialog, openM, promptDialog } from '../lib/modal.js';
import { showToast } from '../lib/toast.js';
import { posOnHandFor } from './pos-cart.js';
import { fairTodaySales, fairTotalsText, renderFairToday } from './pos-fair.js';
import { renderPOS } from './pos-page.js';
import { fairHere, isPosOnlyBook, posResolveBook, till } from './pos-state.js';
import { registerSyncView } from './sync-status.js';
import { noneHtml } from '../lib/parts.js';

export function fairOpenToday() {
  openM('fair-today');
  renderFairToday();
}

export async function fairVoidSale(saleNum) {
  const sale = fairTodaySales().sales.find((x) => x.num === saleNum);
  if (!sale) return;
  const what = sale.lines.map((l) => `${l.title}${l.qty > 1 ? ` ×${l.qty}` : ''}`).join(', ');
  const ok = await confirmDialog(`Void this sale? ${what} goes back into stock and ${fairTotalsText(sale.totals)} comes out of your takings. Do this if it was refunded or rung up by mistake.`, { okLabel: 'Void sale', cancelLabel: 'Keep it', danger: true, title: 'Void sale' });
  if (!ok) return;
  if (till.lastSale?.saleNum === saleNum) { till.lastSale = null; const bar = $('fm-undo'); if (bar) bar.hidden = true; }
  const ids = [...new Set(sale.lines.map((l) => l.bookId))];
  let undone = voidRegisterSale(saleNum, ids.filter((id) => !isPosOnlyBook(id)), 'Voided at the register');
  const guestIds = ids.filter((id) => isPosOnlyBook(id));
  if (guestIds.length) {
    // Fetch the shared copy first (as a sale does), so another device's count isn't overwritten.
    try { await Promise.race([syncCatalog(), new Promise(resolve => setTimeout(resolve, 6000))]); } catch (_) { /* offline */ }
    let took = 0;
    for (const id of guestIds) took += removeRegisterSale(posExtraBooks[id], saleNum);
    if (took) {
      undone += took;
      try { await saveCatalogWithDeletions(); } catch (e) { console.warn('POS-only void save failed', e); }
    }
  }
  renderPOS();
  screens.renderHist();
  screens.updateDash();
  if (typeof window.renderAllOverview === 'function') window.renderAllOverview();
  updateHeader();
  renderFairToday();
  showToast(undone ? '↩ Sale voided — books back in stock' : 'That sale was already voided', undone ? 'ok' : 'warn');
}

export async function fairSetName() {
  const fair = fairHere();
  const name = await promptDialog("Which fair are you at today? Each sale will be labelled with it. Leave it empty to stop labelling.", fair?.name || '', { title: "Today's fair", okLabel: 'Save', placeholder: 'e.g. Toronto Art Book Fair' });
  if (name === null) return;
  const saved = saveCurrentFair(name, today());
  renderPOS();
  showToast(saved ? `📍 Sales today are labelled “${saved}”` : 'Sales are no longer labelled with a fair', 'ok');
}

export async function fairTileNoneLeft(bookId) {
  const book = posResolveBook(bookId);
  const ok = await confirmDialog(`Your records show no copies of “${book?.title || 'this book'}” left. Add one anyway? Only do this if you really have a copy in hand, then check its stock count later.`, { okLabel: 'Add anyway', cancelLabel: 'Cancel', title: 'None left' });
  if (ok) window.posUpdateQty(bookId, 1);
}

export function fairSummaryData() {
  const day = fairTodaySales();
  const left = {};
  for (const id of Object.keys(BOOKS)) left[id] = posOnHandFor(id);
  return fairDaySummary(day, left);
}

function fairSummaryText(sum, fair) {
  const out = [`${fair ? fair.name + ' · ' : ''}${today()}`, `${sum.units} books in ${sum.sales} sales · ${fairTotalsText(sum.totals) || '0'}`, ''];
  out.push('By payment:');
  for (const m of sum.methods) out.push(`  ${m.label}: ${fairTotalsText(m.totals)} (${m.sales} ${m.sales === 1 ? 'sale' : 'sales'})`);
  out.push('', 'By book:');
  for (const t of sum.titles) out.push(`  ${t.title}: ${t.units} sold · ${fairTotalsText(t.totals)}${t.left === null ? '' : ` · ${t.left} left`}`);
  return out.join('\n');
}

export function fairOpenSummary() {
  closeM('fair-today');
  const sum = fairSummaryData();
  const fair = fairHere();
  $('fm-summary-title').textContent = fair ? `End of day · ${fair.name}` : 'End of day';
  const pill = registerSyncView();
  const synced = pill.tone === 'ok';
  const methodRows = sum.methods.map((m) => `<li class="fm-sum-row"><span>${escapeHtml(m.label)}<small>${m.sales} ${m.sales === 1 ? 'sale' : 'sales'}</small></span><strong class="tnum">${escapeHtml(fairTotalsText(m.totals))}</strong></li>`).join('');
  const titleRows = sum.titles.map((t) => `<li class="fm-sum-row"><span>${escapeHtml(t.title)}<small>${t.units} sold${t.left === null ? '' : ` · ${t.left} left`}</small></span><strong class="tnum">${escapeHtml(fairTotalsText(t.totals))}</strong></li>`).join('');
  draw($('fm-summary-body'), sum.sales ? `
    <div class="fm-sum-hero"><span class="fm-sum-big tnum">${escapeHtml(fairTotalsText(sum.totals))}</span><span>${sum.units} ${sum.units === 1 ? 'book' : 'books'} in ${sum.sales} ${sum.sales === 1 ? 'sale' : 'sales'}</span></div>
    <div class="fm-sum-sync ${synced ? 'is-ok' : 'is-wait'}" role="status">${synced ? '✓ Everything is uploaded. Safe to close the app.' : `⚠ ${escapeHtml(pill.text)}. Keep the app open until this says everything is uploaded.`}</div>
    <h3 class="fm-sum-h">By way of paying</h3>
    <p class="fm-sum-note">Check the card reader line against your card reader's own total for today.</p>
    <ul class="fm-sum-list">${methodRows}</ul>
    <h3 class="fm-sum-h">By book</h3>
    <ul class="fm-sum-list">${titleRows}</ul>`
    : noneHtml({ title: 'No sales at the table yet today' }));
  openM('fair-summary');
}

export async function fairShareSummary() {
  const text = fairSummaryText(fairSummaryData(), fairHere());
  try {
    if (navigator.share) { await navigator.share({ title: 'Fair summary', text }); return; }
    await navigator.clipboard.writeText(text);
    showToast('✓ Summary copied — paste it into a message or note', 'ok');
  } catch (e) {
    if (e?.name !== 'AbortError') showToast('Could not share — take a screenshot instead', 'warn');
  }
}

// Reverses the last register sale exactly the way the History Void button
// does (stock back, revenue and channel totals out, Sheets row deleted), and
// only inside the undo window so it can never reach an older sale.
// Reverses one register checkout exactly the way the History Void button
// does (stock back, revenue and channel totals out, Sheets row deleted).
// Returns how many book rows were reversed.
export function voidRegisterSale(saleNum, bookIds, reason) {
  let undone = 0;
  for (const bookId of bookIds) {
    const h = states[bookId]?.hist?.find((x) => x.num === saleNum && x.chan === 'Book Fair' && !x.voided);
    if (!h) continue;
    if (h.artistSettlementId) { showToast('Undo the author settlement before voiding this sale.', 'warn'); continue; }
    voidSale(bookId, h, { voidedReason: reason });
    undone++;
  }
  return undone;
}
