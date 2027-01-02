// Sales by channel over every book: the chart on All books, its currency, filter and search.
import { BOOK_LIST, defaultState, states } from '../core/store.js';
import { coverHtml } from './bento.js';
import { on } from '../lib/actions.js';
import { sumMoney } from '../lib/cents.js';
import { chanLabel, channelColor } from '../lib/channel-colors.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { fmt, transferAmount } from '../lib/money.js';
import { isTestBook } from '../lib/test-book.js';
import { screens } from '../core/screens.js';
import { firstHtml } from '../lib/parts.js';

// Combined channel analytics on the "All Books" overview — collects structured
// data grouped by currency so the view can render visually (stacked bars +
// per-currency toggle) instead of one dense, hard-to-scan table.
export function renderCombinedChannelAnalytics(allBooksVisible) {
  const byCur = {}; // currency -> { books:[...], channelTotals:{chan:{txns,units,revenue,books:Set}} }
  allBooksVisible.forEach(book => {
    const s = states[book.id] || defaultState(book);
    const entries = Object.entries(s.chStats || {});
    if (!entries.length) return;
    // Direct-to-artist sales bump a channel's txns/units but not its revenue until
    // forwarded; fold the held gross back in per channel so the channel revenue is
    // recognized consistently with the headline figures.
    const heldByChan = {};
    (s.artistTransfers || []).forEach(t => { heldByChan[t.chan] = (heldByChan[t.chan] || 0) + (transferAmount(t) || 0); });
    const revOf = (chan, cs) => (cs.revenue || 0) + (heldByChan[chan] || 0);

    // ⚡ Bolt Optimization: Imperative loop instead of .reduce() avoids array allocations in rendering functions
    let bookRev = 0;
    for (let i = 0; i < entries.length; i++) {
      bookRev += revOf(entries[i][0], entries[i][1]);
    }
    const cur = book.currency;
    const cd = byCur[cur] = byCur[cur] || { books: [], channelTotals: {} };
    const channels = entries.map(([chan, cs]) => {
      const txns = cs.txns || 0, units = cs.units || 0, rev = revOf(chan, cs);
      const t = cd.channelTotals[chan] = cd.channelTotals[chan] || { txns: 0, units: 0, revenue: 0, books: new Set() };
      t.txns += txns; t.units += units; t.revenue += rev; t.books.add(book.title);
      return {
        chan, txns, units, rev,
        avgTxn: txns ? rev / txns : 0, revUnit: units ? rev / units : 0,
        share: bookRev > 0 ? rev / bookRev * 100 : 0
      };
    }).sort((a, b) => b.rev - a.rev);
    const bestChan = (channels.length > 1 && channels[0].rev > 0) ? channels[0].chan : null;
    cd.books.push({ id: book.id, title: book.title, accent: book.accent || 'var(--os-ink-hover)', cur, total: bookRev, channels, bestChan });
  });
  Object.values(byCur).forEach(cd => cd.books.sort((a, b) => b.total - a.total));
  window._allChData = byCur;
  const curKeys = Object.keys(byCur);
  if (!curKeys.includes(window._allChCur)) window._allChCur = curKeys[0] || null;
  renderChannelAnalytics();
}

export function selectAllChCurrency(c) {
  window._allChCur = c;
  renderChannelAnalytics();
  screens.renderPhoneBooks(BOOK_LIST.filter(b => !isTestBook(b)));
}

export function setChChannelFilter(chan) {
  const k = (chan || '').toLowerCase().trim();
  window._allChFilter = (window._allChFilter === k) ? null : k;
  renderChannelAnalytics();
}

export function clearChChannelFilter() {
  window._allChFilter = null;
  renderChannelAnalytics();
}

export function setChBookSort(sortKey) {
  window._allChSort = sortKey;
  renderChannelAnalytics();
}

export function setChBookSearch(query) {
  window._allChSearch = query || '';
  renderChannelAnalytics();
}

/** "3 sales · 10 copies", in words rather than "txn" and "u". */
function channelVolume(x) {
  const sales = Number(x.txns) || 0, copies = Number(x.units) || 0;
  return `${sales} ${sales === 1 ? 'sale' : 'sales'} · ${copies} ${copies === 1 ? 'copy' : 'copies'}`;
}

export function renderChannelAnalytics() {
  const host = $('all-ch-analytics');
  if (!host) return;
  const byCur = window._allChData || {};
  const curKeys = Object.keys(byCur);
  if (!curKeys.length) {
    draw(host, firstHtml({ small: true, tint: 'mint', art: 'coins', title: 'No sales yet', line: 'Once copies sell, this shows where: online, in person or through shops.' }));
    return;
  }
  let cur = window._allChCur;
  if (!curKeys.includes(cur)) cur = window._allChCur = curKeys[0];
  const cd = byCur[cur];

  // Currency toggle — only when more than one currency is in play
  let toggle = '';
  if (curKeys.length > 1) {
    toggle = `<div class="ch-cur-toggle" role="tablist" aria-label="Currency selection">` + curKeys.map(c => {
      const tot = sumMoney(byCur[c].books || [], b => b.total);
      const isAct = c === cur;
      return `<button type="button" role="tab" aria-selected="${isAct}" class="ch-cur-btn${isAct ? ' active' : ''}" ${on.click('selectAllChCurrency', c)}>
        <span class="ch-cur-code">${escapeHtml(c)}</span>
        <span class="ch-cur-amt">${fmt(tot, c)}</span>
      </button>`;
    }).join('') + `</div>`;
  }

  // Channel performance. The bar width IS the share of combined revenue, so the
  // bar and the percentage beside it are the same number. The previous version
  // scaled every bar against the LEADER while labelling it with share of TOTAL,
  // which put two different scales in one row: the top channel's bar always ran
  // full width whatever its actual share.
  const chans = Object.entries(cd.channelTotals).map(([chan, t]) => ({ chan, ...t })).sort((a, b) => b.revenue - a.revenue);
  // ⚡ Bolt Optimization: Combine multiple channel aggregate passes into a single loop instead of 4 separate reduces
  let grandRev = 0, grandTxn = 0, grandU = 0;
  for (let i = 0; i < chans.length; i++) {
    const x = chans[i];
    grandRev += x.revenue || 0;
    // Free copies keep their own row but are not sales: counting them here
    // halved "Per transaction" and "Per unit" for a shop that gives books away.
    if (x.chan === 'Gratuity') continue;
    grandTxn += x.txns || 0;
    grandU += x.units || 0;
  }
  const top = chans[0];
  const avgOrder = grandTxn ? grandRev / grandTxn : 0;
  const avgUnit = grandU ? grandRev / grandU : 0;
  const topShare = top && grandRev > 0 ? top.revenue / grandRev * 100 : 0;
  const curCode = escapeHtml(cur);

  const chartRows = chans.map((x) => {
    const share = grandRev > 0 ? x.revenue / grandRev * 100 : 0;
    const col = channelColor(x.chan);
    const name = escapeHtml(chanLabel(x.chan));
    const volume = channelVolume(x);
    return `<div class="ch-row">
      <div class="ch-row-name"><span class="ch-dot" style="background:${escapeHtml(col)}"></span><span>${name}</span></div>
      <div class="ch-row-track" role="img" aria-label="${name} generated ${share.toFixed(0)}% of ${curCode} revenue"><div class="ch-row-fill" style="width:${share.toFixed(2)}%;background:${escapeHtml(col)};"></div></div>
      <div class="ch-row-pct mono-num">${share.toFixed(0)}%</div>
      <div class="ch-row-rev mono-num">${fmt(x.revenue, cur)}</div>
      <div class="ch-row-vol mono-num">${escapeHtml(volume)}</div>
    </div>`;
  }).join('');

  const chart = `<div class="ch-panel">
    <div class="ch-summary">
      <div>
        <div class="ch-summary-label">Money in</div>
        <div class="ch-summary-total mono-num">${fmt(grandRev, cur)}</div>
      </div>
      <div class="ch-summary-stats">
        <div class="ch-stat"><span>Sales</span><strong class="mono-num">${grandTxn}</strong></div>
        <div class="ch-stat"><span>Copies</span><strong class="mono-num">${grandU}</strong></div>
        <div class="ch-stat"><span>Each sale</span><strong class="mono-num">${fmt(avgOrder, cur)}</strong></div>
        <div class="ch-stat"><span>Each copy</span><strong class="mono-num">${fmt(avgUnit, cur)}</strong></div>
      </div>
    </div>
    <div class="ch-insight">
      <span class="ch-insight-lead">${top ? `${escapeHtml(chanLabel(top.chan))} leads at ${topShare.toFixed(0)}%` : 'No leading channel yet'}</span>
      <span class="ch-insight-sub">of the money in</span>
    </div>
    <div class="ch-table">
      <div class="ch-row ch-row-head">
        <div>Where</div>
        <div>Share</div>
        <div class="ch-row-pct">%</div>
        <div class="ch-row-rev">Money in</div>
        <div class="ch-row-vol">What sold</div>
      </div>
      ${chartRows}
      <div class="ch-row ch-row-total">
        <div class="ch-row-name">All channels</div>
        <div></div>
        <div class="ch-row-pct mono-num">100%</div>
        <div class="ch-row-rev mono-num">${fmt(grandRev, cur)}</div>
        <div class="ch-row-vol mono-num">${channelVolume({ txns: grandTxn, units: grandU })}</div>
      </div>
    </div>
  </div>`;

  // Per-book cards — one stacked channel-mix bar per book + colour-keyed legend
  const cards = cd.books.map(b => {
    const segs = b.channels.filter(c => c.rev > 0).map(c =>
      `<div class="ch-seg" style="width:${b.total > 0 ? c.rev / b.total * 100 : 0}%;background:${escapeHtml(channelColor(c.chan))}" title="${escapeHtml(chanLabel(c.chan))}: ${fmt(c.rev, b.cur)}"></div>`
    ).join('') || `<div class="ch-seg" style="width:100%;background:var(--os-inset)"></div>`;
    const legend = b.channels.map(c => {
      // Rows with real transactions drill into that book + channel's order history.
      const clickable = c.txns > 0;
      // A clickable row that is not a <button> needs role/tabindex/keydown, or
      // the :focus-visible ring styled for it can never be reached — see the
      // pre-flight list in .agents/UX_PATTERNS.md and .con-row-progress-link.
      const tap = clickable
        ? ` class="ch-leg-row ch-leg-tap" role="button" tabindex="0" title="View ${escapeHtml(chanLabel(c.chan))} orders" ${on.click('drillToChannel', String(b.id), c.chan || '')} data-keys`
        : ` class="ch-leg-row"`;
      return `<div${tap}>
        <span class="ch-dot" style="background:${escapeHtml(channelColor(c.chan))}"></span>
        <span class="ch-leg-name">${escapeHtml(chanLabel(c.chan))}</span>
        <span class="ch-leg-pct mono-num">${c.share.toFixed(0)}%</span>
        <span class="ch-leg-val mono-num">${fmt(c.rev, b.cur)}</span>
        <span class="ch-leg-meta mono-num">${channelVolume(c)}${clickable ? ' <span class="ch-leg-go">›</span>' : ''}</span>
      </div>`;
    }).join('');
    return `<div class="ch-book-card">
      <div class="ch-book-head">${coverHtml(b, BOOK_LIST.findIndex(x => x.id === b.id))}<span class="ch-book-title">${escapeHtml(b.title)}</span><span class="ch-book-total mono-num">${fmt(b.total, b.cur)}</span></div>
      <div class="ch-stack">${segs}</div>
      <div class="ch-legend">${legend}</div>
    </div>`;
  }).join('');

  draw(host, toggle + chart + `<div class="ch-book-grid">${cards}</div>`);
}

/** Let the page's buttons reach this. */
export function startChannelChart() {

}
