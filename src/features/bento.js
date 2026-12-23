// The pictures inside the bento tiles: a stock ring, small bar charts, book
// covers and line icons. Everything here only draws figures other screens have
// already worked out; it never changes a record.
import { BOOKS } from '../core/store.js';
import { localDayPlus } from '../lib/calendar-day.js';
import { folioIconFor } from '../lib/folio-icons.js';
import { escapeHtml } from '../lib/html.js';
import { moreIconHtml } from '../lib/more-icons.js';
import { salesInPeriod, unitsByStep } from '../lib/today-summary.js';

const $ = id => document.getElementById(id);
const COVER_TONES = ['mint', 'apricot', 'sky', 'lilac'];

/** A ring filled to `pct`, with the figure in the middle. */
function ringHtml(pct, label) {
  const p = Math.max(0, Math.min(100, Number(pct) || 0));
  return `<span class="bn-ring" role="img" aria-label="${escapeHtml(label)}"><svg viewBox="0 0 36 36" aria-hidden="true"><circle class="bn-ring-bg" cx="18" cy="18" r="15.5" pathLength="100"/>${p > 0 ? `<circle class="bn-ring-fg" cx="18" cy="18" r="15.5" pathLength="100" stroke-dasharray="${p.toFixed(1)} 100"/>` : ''}</svg><b>${Math.round(p)}%</b></span>`;
}

/** Bars scaled to the tallest one. `labels` name each bar for the tooltip. */
function barsHtml(values, labels, said) {
  const top = Math.max(1, ...values);
  return `<span class="bn-bars" role="img" aria-label="${escapeHtml(said)}">${values.map((v, i) => `<i${v ? '' : ' class="is-none"'} style="--h:${Math.round(v / top * 100)}%" title="${escapeHtml(labels[i])}: ${v} ${v === 1 ? 'copy' : 'copies'}"></i>`).join('')}</span>`;
}

/** A small printed cover in one of the four pastel inks, with the book's title. */
function coverHtml(book, i = 0) {
  return `<span class="bn-cover is-${COVER_TONES[i % COVER_TONES.length]}" aria-hidden="true"><b>${escapeHtml(book?.title || '')}</b><small>${escapeHtml(book?.author || '')}</small></span>`;
}

/** A person as a round initial, always the same colour for the same name. */
function personHtml(name) {
  const text = String(name || '').trim();
  const sum = [...text].reduce((n, c) => n + c.codePointAt(0), 0);
  return `<span class="bn-person is-${COVER_TONES[sum % COVER_TONES.length]}" aria-hidden="true">${escapeHtml(([...text][0] || '?').toUpperCase())}</span>`;
}

/** A calendar leaf: the day over its month. Empty for a date that can't be read. */
function dayLeafHtml(date) {
  const d = new Date(`${String(date || '').slice(0, 10)}T12:00:00`);
  if (Number.isNaN(d.getTime())) return '<span class="bn-leaf" aria-hidden="true"></span>';
  return `<span class="bn-leaf" aria-hidden="true"><b>${d.getDate()}</b><small>${escapeHtml(d.toLocaleDateString(undefined, { month: 'short' }))}</small></span>`;
}

const dayName = d => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

const monthOf = h => String(h.date || '').slice(0, 7);

function lastTwelveMonths() {
  const now = new Date();
  return Array.from({ length: 12 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - 11 + i, 1);
    return { key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`, name: d.toLocaleDateString(undefined, { month: 'short' }) };
  });
}

/**
 * Today: the last 30 days as bars, how much of the print runs is left, what the
 * stores owe, and the catalogue's covers on the Sell tile.
 */
function renderTodayBento({ books, stock, titles, owed, storesOwing, owingBooks, totalsText }) {
  const host = $('today-figures');
  if (!host) return;
  const days = Array.from({ length: 30 }, (_, i) => localDayPlus(i - 29));
  const recent = salesInPeriod(books, h => h.date >= days[0] && h.date <= days[29]);
  // A quiet month would be an empty chart, so the tile then shows the last year.
  const span = recent.sales ? {
    label: 'Last 30 days, all books', said: 'day for the last 30 days', sales: recent, names: days.map(dayName), end: 'Today',
    units: unitsByStep(books, days, h => h.date),
  } : (() => {
    const months = lastTwelveMonths();
    const keys = months.map(m => m.key);
    return {
      label: 'Last 12 months, all books', said: 'month for the last twelve months', names: months.map(m => m.name), end: months[11].name,
      sales: salesInPeriod(books, h => keys.includes(monthOf(h))), units: unitsByStep(books, keys, monthOf),
    };
  })();
  const printed = books.reduce((n, b) => n + (Number(BOOKS[b.id]?.maxPrint) || 0), 0);
  const pct = printed ? stock / printed * 100 : 0;
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  // One book owed: straight to its stores. Several: the all-books list.
  const owedAttrs = owingBooks.length === 1 ? `data-action="nav.book" data-book="${escapeHtml(String(owingBooks[0]))}" data-go="consignment"`
    : owingBooks.length ? 'data-action="nav.book" data-book="all"' : 'data-action="nav.tab" data-go="consignment"';
  host.innerHTML = `<button type="button" class="bn-tile bn-wide" data-action="nav.tab" data-go="history">
      <span class="bn-tile-head"><span class="bn-label">${span.label}</span><span class="bn-go">History ›</span></span>
      <strong class="bn-big">${span.sales.sales ? escapeHtml(totalsText(span.sales.totals)) : 'No sales yet'}</strong>
      <span class="bn-sub">${plural(span.sales.sales, 'sale', 'sales')} · ${plural(span.sales.units, 'copy', 'copies')}</span>
      ${barsHtml(span.units, span.names, `Copies sold each ${span.said}, ${span.sales.units} in all`)}
      <span class="bn-axis" aria-hidden="true"><span>${span.names[0]}</span><span>${span.end}</span></span>
    </button>
    <button type="button" class="bn-tile bn-stock" data-action="nav.book" data-book="all">
      <span class="bn-label">Copies on hand</span>
      ${ringHtml(pct, `${Math.round(pct)}% of every print run is still on hand`)}
      <strong class="bn-mid">${stock}</strong><span class="bn-sub">of ${printed} printed, ${plural(titles, 'title', 'titles')}</span>
    </button>
    <button type="button" class="bn-tile bn-owe" ${owedAttrs}>
      <span class="bn-tile-ic" aria-hidden="true">${moreIconHtml('consignment')}</span>
      <span class="bn-label">Stores owe you</span>
      <strong class="bn-mid">${escapeHtml(owed || 'Nothing')}</strong><span class="bn-sub">${storesOwing ? `From ${plural(storesOwing, 'store', 'stores')}` : 'Every store is settled'}</span>
    </button>`;
  const shelf = $('today-covers');
  if (shelf) shelf.innerHTML = books.slice(0, 4).map((b, i) => coverHtml(BOOKS[b.id], i)).join('');
}

/** Dashboard: the stock ring, the revenue tile's twelve months, and the book's cover. */
function renderDashBento({ id, book, state }) {
  const put = (sel, cls, html) => {
    const tile = document.querySelector(sel);
    if (!tile) return;
    let slot = tile.querySelector(`.${cls}`);
    if (!slot) { slot = document.createElement('div'); slot.className = cls; tile.append(slot); }
    slot.innerHTML = html;
  };
  const pct = book.maxPrint ? state.stock / book.maxPrint * 100 : 0;
  put('#tab-dashboard .kpi.is-lead', 'bn-ring-slot', ringHtml(pct, `${Math.round(pct)}% of the print run is still on hand`));
  const months = lastTwelveMonths();
  const units = unitsByStep([{ hist: state.hist }], months.map(m => m.key), monthOf);
  put('#d-revenue-kpi', 'bn-bars-slot', `${barsHtml(units, months.map(m => m.name), 'Copies sold each month for the last twelve months')}<span class="bn-axis" aria-hidden="true"><span>${months[0].name}</span><span>Copies sold each month</span><span>${months[11].name}</span></span>`);
  const cover = $('bc-cover-dash');
  if (cover) cover.innerHTML = coverHtml(book, Math.max(0, Object.keys(BOOKS).indexOf(id)));
  // The extra figures are open on a wide screen, where there is room for them.
  const more = document.querySelector('#tab-dashboard .kpi-more');
  if (more && !more.dataset.placed) { more.dataset.placed = '1'; more.open = window.matchMedia('(min-width: 1024px)').matches; }
}

const GROUP_ICON = { orders: 'orders', website: 'globe', stock: 'books', money: 'payments', catalogue: 'pencil', setup: 'settings' };
let todoOnly = '';

/**
 * The To-do page: one tile per kind of job (press one to see only those), then
 * the jobs themselves, with the same job on several books gathered in one card.
 */
function todoBoardHtml(result, groups, labels, rowHtml) {
  const live = groups.filter(g => (result.byGroup[g] || []).length);
  if (!live.includes(todoOnly)) todoOnly = '';
  const tiles = live.map(g => {
    const items = result.byGroup[g];
    const soon = items.filter(s => s.status === 'blocked').length;
    return `<button type="button" class="todo-tile is-${g}" data-action="todo.only" data-todo-only="${g}" aria-pressed="${todoOnly === g}"><span class="bn-tile-ic" aria-hidden="true">${moreIconHtml(GROUP_ICON[g] || 'todo')}</span><strong>${items.length}</strong><span>${escapeHtml(labels[g] || g)}</span>${soon ? `<small>${soon} urgent</small>` : ''}</button>`;
  }).join('');
  const sections = live.map(g => {
    const kinds = new Map();
    for (const s of result.byGroup[g]) { const k = s.label || ''; kinds.set(k, [...(kinds.get(k) || []), s]); }
    const cards = [...kinds].map(([label, items]) => {
      const tone = items.some(s => s.status === 'blocked') ? 'red' : items.some(s => s.status === 'warn') ? 'amber' : 'gray';
      const icon = folioIconFor(items[0].icon) || GROUP_ICON[g] || 'todo';
      return `<div class="todo-kind tone-${tone}"><div class="todo-kind-head"><span class="todo-kind-ic" aria-hidden="true">${moreIconHtml(icon)}</span><h3>${escapeHtml(label)}</h3>${items.length > 1 ? `<span class="todo-kind-n">${items.length}</span>` : ''}</div>${items.map(rowHtml).join('')}</div>`;
    }).join('');
    return `<section class="todo-group" data-group="${g}"${todoOnly && todoOnly !== g ? ' hidden' : ''}><h2 class="todo-group-title">${escapeHtml(labels[g] || g)}</h2><div class="todo-list">${cards}</div></section>`;
  }).join('');
  return `<div class="todo-tiles" role="group" aria-label="Show one kind of job">${tiles}</div>${sections}`;
}

/** Pressing a tile shows only that kind of job; pressing it again shows them all. */
function showOnlyTodo(tile) {
  todoOnly = todoOnly === tile.dataset.todoOnly ? '' : tile.dataset.todoOnly;
  document.querySelectorAll('[data-todo-only]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.todoOnly === todoOnly)));
  document.querySelectorAll('#todo-groups .todo-group').forEach(s => { s.hidden = !!todoOnly && s.dataset.group !== todoOnly; });
}

/** A store's copies as one bar: sold, still on the shelf, sent back. */
function storeBarHtml(st) {
  const sent = Number(st.sent) || 0;
  if (!sent) return '<div class="store-bar is-empty"><span>No books sent yet</span></div>';
  const w = n => `${Math.max(0, Math.min(100, (Number(n) || 0) / sent * 100)).toFixed(1)}%`;
  const pct = Math.round((Number(st.sold) || 0) / sent * 100);
  return `<div class="store-bar"><span class="store-bar-track" role="img" aria-label="${pct}% of the copies sent have sold"><i class="is-sold" style="width:${w(st.sold)}"></i><i class="is-shelf" style="width:${w(st.outstanding)}"></i></span><span>${pct}% sold</span></div>`;
}

/** A row of figure tiles: `[{ label, value, sub, tone, icon }]`, tones being the four pastels. */
function statTilesHtml(tiles) {
  return tiles.map(t => `<div class="bn-stat${t.tone ? ` is-${t.tone}` : ''}"><span class="bn-tile-ic" aria-hidden="true">${moreIconHtml(t.icon)}</span><span class="bn-label">${escapeHtml(t.label)}</span><strong class="bn-mid">${escapeHtml(String(t.value))}</strong><span class="bn-sub">${escapeHtml(t.sub || '')}</span></div>`).join('');
}

/** Expenses: what the book has cost, split by kind, and what is waiting to be paid back. */
function renderExpenseTiles({ expenses, currency, codeOf, owed, owedCount, money }) {
  const host = $('exp-tiles');
  if (!host) return;
  host.hidden = !expenses.length;
  if (!expenses.length) { host.innerHTML = ''; return; }
  const totals = new Map();
  const kinds = new Map();
  for (const e of expenses) {
    const code = codeOf(e.currency || currency);
    const amount = Number(e.amount) || 0;
    totals.set(code, (totals.get(code) || 0) + amount);
    // Shares only compare inside one currency, so the bar follows the book's own.
    if (code === codeOf(currency)) kinds.set(e.cat || 'Other', (kinds.get(e.cat || 'Other') || 0) + amount);
  }
  const ranked = [...kinds].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const shown = ranked.length > 5 ? [...ranked.slice(0, 4), ['Everything else', ranked.slice(4).reduce((n, [, v]) => n + v, 0)]] : ranked;
  const all = shown.reduce((n, [, v]) => n + v, 0) || 1;
  host.innerHTML = `<div class="bn-stat bn-split"><span class="bn-label">Spent on this book</span><strong class="bn-big">${escapeHtml([...totals].filter(([, v]) => v > 0).map(([c, v]) => money(v, c)).join(' + ') || '—')}</strong>
      <span class="bn-split-track" aria-hidden="true">${shown.map(([, v], i) => `<i class="is-s${i}" style="width:${(v / all * 100).toFixed(1)}%"></i>`).join('')}</span>
      <ul class="bn-legend">${shown.map(([k, v], i) => `<li><i class="is-s${i}" aria-hidden="true"></i>${escapeHtml(k)} <b>${Math.round(v / all * 100)}%</b></li>`).join('')}</ul></div>
    ${statTilesHtml([
    { label: 'Waiting to be paid back', value: owed || 'Nothing', sub: owedCount ? `${owedCount} ${owedCount === 1 ? 'expense' : 'expenses'} the author covered` : 'The author is square', tone: 'apricot', icon: 'payments' },
    { label: 'Logged so far', value: expenses.length, sub: expenses.length === 1 ? 'expense on this book' : 'expenses on this book', tone: 'sky', icon: 'receipt-doc' },
  ])}`;
}

/** Customers: how many buyers, how many came back, how many hear from you. */
function renderCustomerTiles(buyers, onList) {
  const host = $('cust-tiles');
  if (!host) return;
  const n = buyers.length;
  const again = buyers.filter(b => b.orders > 1).length;
  const list = buyers.filter(b => onList(b.email)).length;
  host.hidden = !n;
  host.innerHTML = n ? statTilesHtml([
    { label: 'Buyers', value: n, sub: 'with an email address', tone: 'mint', icon: 'customers' },
    { label: 'Came back', value: again, sub: `${Math.round(again / n * 100)}% bought more than once`, tone: 'lilac', icon: 'rotate' },
    { label: 'On your mailing list', value: list, sub: list < n ? `${n - list} not added yet` : 'Everyone is on it', tone: 'sky', icon: 'mail' },
  ]) : '';
}

export {
  personHtml,
  dayLeafHtml,
  ringHtml,
  barsHtml,
  coverHtml,
  renderTodayBento,
  renderDashBento,
  todoBoardHtml,
  storeBarHtml,
  statTilesHtml,
  renderExpenseTiles,
  renderCustomerTiles,
  showOnlyTodo,
};
