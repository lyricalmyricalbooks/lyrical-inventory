// The overview of one book: its stock, its sales by channel and its costs. What an author is owed and paid is in the dashboard-*.js files.
//
// The per-book dashboard: the headline numbers and channel mix (updateDash),
// the stock drift banner and allocation bar, the expenses and break-even
// blocks, the author's profit tiers, and the author money card that sits on
// it — what is owed from sales, settle up, payout requests, the payout
// history and the payout form.
import { screens } from '../core/screens.js';
import { isAuthor } from '../core/session.js';
import { notifyUrl, sheetsUrl } from '../core/sheet-address.js';
import { activeBook, BOOK_LIST, getBook, getState } from '../core/store.js';
import { channelMixRows } from '../lib/channel-mix.js';
import { $, setFigure as animateCountValue } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { deriveStockBreakdown, inventoryBreakdown } from '../lib/inventory.js';
import { moneyTotalText, storesOwedTotals } from '../lib/money-totals.js';
import { fmt, fmtWhole, isDirectToArtistSale, transferAmount } from '../lib/money.js';
import { coverHtml, renderDashBento } from './bento.js';
import { renderBreakEvenBlock, renderExpensesSummaryBlock } from './dashboard-costs.js';
import { channelMixEmptyHtml, channelMixFootHtml, channelMixRowHtml, chStatsWithHeld, heldGrossOf, recognizedRevenueOf } from './dashboard-sales.js';
import { calculateArtistEarnings } from './profit-settings.js';
import { firstHtml } from '../lib/parts.js';

export { chStatsWithHeld, recognizedRevenueOf, _revMemo, heldGrossOf } from './dashboard-sales.js';
export {
  undoRecordedArtistSettlement, shareArtistSettlement, toggleArtistSettlementForm, copyArtistSettlement,
  recordArtistSettlement, syncArtistSettlementSales, keepArtistSettlement,
} from './dashboard-settle.js';
export { settlePayoutRequests, getPayoutHistoryHtml } from './dashboard-payout-list.js';
export {
  editArtistPayout, findArtistPayout, toggleArtistPayoutForm, fillArtistPayoutFull, previewArtistPayout,
  onArtistPayoutNetChange, onArtistPayoutCurrencyChange,
} from './dashboard-payout-form.js';
export { saveArtistPayout, requestArtistPayout, deleteArtistPayout, keepArtistPayout, dropArtistPayout } from './dashboard-payouts.js';
export {
  getArtistHeldHtml, getOwedCardDetails, getProfitTiersHtml, getRevenueProgressHtml, renderProfitSharingBreakdown,
} from './dashboard-share.js';

export function updateDash() {
  if (!activeBook || activeBook === 'all') return;
  const s = getState(), book = getBook();
  const cur = book.currency;
  updateContextBanners();
  $('d-book-title').textContent = book.title;
  if ($('d-book-cover')) draw($('d-book-cover'), coverHtml(book, BOOK_LIST.findIndex(b => b.id === book.id)));
  // "Email artist for payment" button: publisher-only, needs an artist email on
  // file and a connected Sheet/Web App to actually send through.
  const emailArtistBtn = $('d-email-artist-btn');
  if (emailArtistBtn) {
    const canEmail = !isAuthor() && !!(book.authorEmail || '').trim() && !!sheetsUrl;
    emailArtistBtn.style.display = canEmail ? '' : 'none';
  }
  // Approval-emails status: publisher-only at-a-glance check that artist
  // submissions can actually reach you. "On" needs a shared notify endpoint
  // (set when the Sheet was connected); "off" means submissions sync silently.
  const notifyStatus = $('d-notify-status');
  if (notifyStatus) {
    if (isAuthor()) {
      notifyStatus.style.display = 'none';
    } else {
      const on = !!(sheetsUrl || notifyUrl);
      notifyStatus.style.display = '';
      notifyStatus.textContent = on ? '✓ Approval emails on' : '⚠ Approval emails off';
      notifyStatus.className = 'pill ' + (on ? 'green' : 'amber');
    }
  }
  $('d-book-author').textContent = (book.author || '—') + ' · List price ' + cur + book.listPrice;
  $('d-book-isbn').textContent = book.isbn || '—';
  const cost = book.productionCost || 0;
  const printed = book.maxPrint || 0;
  const breakdown = deriveStockBreakdown(s, book);
  const inventory = inventoryBreakdown(s, book);
  let stockSubText = 'of ' + printed + ' printed';
  if (!isAuthor() && cost > 0 && printed > 0) {
    stockSubText += ' · ' + fmt(cost / printed, cur) + '/book';
  }
  if (!isAuthor() && breakdown.authorHeld > 0) {
    stockSubText += ` · ${breakdown.publisherOnHand} with you · ${breakdown.authorHeld} with author`;
  }
  $('d-stock-sub').textContent = stockSubText;
  $('d-thresh-sub').textContent = 'threshold: ' + book.threshold + ' units';
  $('d-thresh-label').textContent = 'Alert at ' + book.threshold + ' units';
  animateCountValue('d-stock', s.stock); animateCountValue('h-stock', s.stock);
  renderStockActions();
  animateCountValue('d-sold', s.sold + inventory.gratuities);
  const soldSplit = $('d-sold-split');
  if (soldSplit) soldSplit.textContent = `${s.sold} sold · ${inventory.gratuities} gifted`;
  animateCountValue('d-gratuities', inventory.gratuities);
  const heldGross = heldGrossOf(s);
  const recognizedRev = recognizedRevenueOf(s);
  animateCountValue('d-revenue', fmtWhole(recognizedRev, cur)); animateCountValue('h-revenue', fmtWhole(recognizedRev, cur));
  const revSub = $('d-revenue-sub');
  if (revSub) revSub.textContent = heldGross > 0.01
    ? `${fmtWhole(s.revenue, cur)} collected · ${fmtWhole(heldGross, cur)} held by artist`
    : 'total collected';
  $('d-avg-sub').textContent = 'avg sale ' + (s.sold > 0 ? fmt(recognizedRev / s.sold, cur) : '—');
  // ⚡ Bolt Optimization: Calculate consigned and owed in a single loop
  let consigned = 0;
  for (let i = 0; i < s.stores.length; i++) consigned += s.stores[i].outstanding || 0;
  // The same rule as the Today ledger and the To-do list: stores in credit
  // don't cancel what the others owe.
  const owedNow = storesOwedTotals([{ stores: s.stores, currency: cur }], cur);
  animateCountValue('d-consigned', consigned); animateCountValue('h-consigned', consigned);
  $('d-stores').textContent = s.stores.length;
  animateCountValue('d-owed', moneyTotalText(owedNow.byCurrency, fmtWhole(0, cur), { whole: true })); $('d-owed').className = 'kpi-value' + (owedNow.count ? ' warn' : '');
  const pendingTransfers = [...(s.artistTransfers || [])];

  // Merge pending sales where they collected payment
  const pbSales2 = window.authorSubmissions[activeBook]?.sales || {};
  Object.keys(pbSales2).forEach(k => {
    const raw = (typeof pbSales2[k].data === 'string') ? JSON.parse(pbSales2[k].data) : pbSales2[k].data;
    if (isDirectToArtistSale(raw)) {
      pendingTransfers.push({
        ...raw,
        total: (raw.qty || 0) * (raw.price || 0)
      });
    }
  });

  const pendingTotal = pendingTransfers.reduce((a, t) => a + (transferAmount(t) || 0), 0);
  animateCountValue('d-artist-pending', pendingTransfers.length > 0 ? fmtWhole(pendingTotal, cur) : '—');
  $('d-artist-pending').className = 'kpi-value' + (pendingTransfers.length > 0 ? ' warn' : '');
  $('d-artist-pending-sub').textContent = pendingTransfers.length > 0 ? `${pendingTransfers.length} order${pendingTransfers.length > 1 ? 's' : ''} (incl. pending) awaiting forwarding` : 'no pending transfers';
  screens.renderArtistTransfers();
  $('d-low').textContent = s.stock <= book.threshold ? '⚠ Low' : 'OK';
  $('d-low').className = 'kpi-value' + (s.stock <= book.threshold ? ' danger' : '');
  
  renderStockAllocationBar(s, book, breakdown);

  const al = $('d-alert');
  if (s.stock <= book.threshold) { al.className = 'stock-alert danger'; al.textContent = '⚠ Below threshold (' + book.threshold + ') — reorder now.'; }
  else if (s.stock <= book.threshold * 2) { al.className = 'stock-alert warn'; al.textContent = 'Getting low — ' + s.stock + ' units remaining.'; }
  else { al.className = 'stock-alert ok'; al.textContent = 'Stock is healthy.'; }
  const chMix = channelMixRows(chStatsWithHeld(s));
  const chFoot = $('ch-foot');
  draw($('ch-body'), chMix.rows.length
    ? chMix.rows.map(r => channelMixRowHtml(r, cur)).join('')
    : `<tr class="sys-empty-row"><td colspan="5">${channelMixEmptyHtml()}</td></tr>`);
  if (chFoot) draw(chFoot, chMix.rows.length ? channelMixFootHtml(chMix.totals, cur) : '');
  draw($('dash-con-body'), s.stores.length ? s.stores.map(st => `<tr><td style="font-weight:600;">${escapeHtml(st.name)}</td><td class="r">${st.sent}</td><td class="r">${st.sold}</td><td class="r">${st.returned}</td><td class="r">${st.outstanding}</td><td>${st.outstanding > 0 ? (Number(st.amountOwed) > 0 ? '<span class="pill amber">Payment due</span>' : '<span class="pill green">Active</span>') : '<span class="pill gray">Settled</span>'}</td></tr>`).join('') : '<tr class="sys-empty-row"><td colspan="6">' + firstHtml({ small: true, tint: 'sky', art: 'store', title: 'No shop carries this yet', line: 'Send copies to a bookshop and follow what it sells and owes you.', main: { label: 'Send copies to a shop', press: ['switchTab', 'consignment'] } }) + '</td></tr>');
  // Show danger zone only for publisher — explicitly hide for authors so it
  // doesn't linger when switching from publisher into an author view.
  if (!isAuthor()) {
    $('danger-zone-sect').style.display = '';
    $('danger-zone-block').style.display = 'flex';
  } else {
    $('danger-zone-sect').style.display = 'none';
    $('danger-zone-block').style.display = 'none';
  }
  // ── EXPENSES SUMMARY (publisher only)
  if (!isAuthor()) {
    renderExpensesSummaryBlock(s, cur);
  } else {
    // The same reimbursement has an artist-facing banner. Hide publisher
    // totals when switching views so it is not shown twice on the dashboard.
    const expSect = $('d-expenses-sect');
    const expKpi = $('d-expenses-kpi');
    if (expSect) expSect.style.display = 'none';
    if (expKpi) expKpi.style.display = 'none';
  }

  // ── BREAK-EVEN (publisher only)
  renderBreakEvenBlock(s, book, cur, cost, recognizedRev);

  // ── NET TO PUBLISHER KPI (only shown when profit sharing is configured)
  if (book.profitTiers && book.profitTiers.length > 0) {
    const earningsStats = calculateArtistEarnings(activeBook);
    if (earningsStats && $('d-net-publisher-kpi')) {
      $('d-net-publisher-kpi').style.display = '';
      animateCountValue('d-net-publisher', fmtWhole(earningsStats.netPublisher, cur));
    }
  } else if ($('d-net-publisher-kpi')) {
    $('d-net-publisher-kpi').style.display = 'none';
  }

  // ── PROFIT SHARING BREAKDOWN
  screens.renderProfitSharingBreakdown(activeBook);
  renderDashBento({ id: activeBook, book, state: s });
  screens.renderBookChecklist();
}

// The on-hand count is always worked out from the records now (syncStoredStock),
// so there is no stored-versus-records gap to warn about. The Recalculate
// button stays for publishers as a manual check; authors don't see it.
function renderStockActions() {
  const recalcWrap = $('d-recalc-onhand-wrap');
  if (recalcWrap) recalcWrap.style.display = isAuthor() ? 'none' : '';
}

// The dashboard stock bar: a single bar for publisher-only stock, or a split
// publisher/author bar (plus location pills) once some stock is out with the
// author. Author view always shows the plain unclassified total.
function renderStockAllocationBar(s, book, breakdown) {
  const pct = Math.max(0, (s.stock / (book.maxPrint || 1)) * 100);
  const barAuthor = $('d-bar-author');
  const pillsEl = $('d-stock-breakdown-pills');
  const transferBtn = $('d-transfer-stock-btn');

  if (!isAuthor()) {
    if (transferBtn) transferBtn.style.display = '';
    if (breakdown.authorHeld > 0) {
      const pubPct = Math.max(0, (breakdown.publisherOnHand / (book.maxPrint || 1)) * 100);
      const authPct = Math.max(0, (breakdown.authorHeld / (book.maxPrint || 1)) * 100);
      $('d-bar').style.width = pubPct + '%';
      $('d-bar').style.background = s.stock <= book.threshold ? '#f87171' : (book.accent || 'var(--os-ink-hover)');
      if (barAuthor) {
        barAuthor.style.display = '';
        barAuthor.style.width = authPct + '%';
      }
      $('d-bar-label').textContent = `${s.stock} / ${book.maxPrint} on hand (${breakdown.publisherOnHand} pub · ${breakdown.authorHeld} author)`;
      if (pillsEl) {
        pillsEl.style.display = 'flex';
        draw(pillsEl, `<span class="stock-loc-pill publisher" title="Stock at publisher warehouse">🏢 Publisher: ${breakdown.publisherOnHand}</span><span class="stock-loc-pill author" title="Stock held by author">👤 Author: ${breakdown.authorHeld}</span>`);
      }
    } else {
      $('d-bar').style.width = pct + '%';
      $('d-bar').style.background = s.stock <= book.threshold ? '#f87171' : (book.accent || 'var(--os-ink-hover)');
      if (barAuthor) { barAuthor.style.display = 'none'; barAuthor.style.width = '0%'; }
      $('d-bar-label').textContent = s.stock + ' / ' + book.maxPrint + ' units on hand';
      if (pillsEl) { pillsEl.style.display = 'none'; pillsEl.innerHTML = ''; }
    }
  } else {
    // Author mode: strictly unclassified total
    if (transferBtn) transferBtn.style.display = 'none';
    if (barAuthor) { barAuthor.style.display = 'none'; barAuthor.style.width = '0%'; }
    if (pillsEl) { pillsEl.style.display = 'none'; pillsEl.innerHTML = ''; }
    $('d-bar').style.width = pct + '%';
    $('d-bar').style.background = s.stock <= book.threshold ? '#f87171' : (book.accent || 'var(--os-ink-hover)');
    $('d-bar-label').textContent = s.stock + ' / ' + book.maxPrint + ' units on hand';
  }
}

// ── BOOK CONTEXT BANNERS
export function updateContextBanners() {
  if (!activeBook || activeBook === 'all') return;
  const book = getBook();
  ['dash', 'web', 'man', 'con', 'hist', 'exp'].forEach(sfx => {
    const t = $('bc-title-' + sfx);
    if (t) t.textContent = book.title;
  });
  const dashMeta = $('bc-meta-dash');
  if (dashMeta) draw(dashMeta, `${escapeHtml(book.author || '—')}<span class="dash-price"> · ${fmt(book.listPrice, book.currency)}</span>`);
}
