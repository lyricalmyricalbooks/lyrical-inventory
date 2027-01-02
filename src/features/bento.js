// The pictures inside the bento tiles: a stock ring, small bar charts, book
// covers and line icons. Everything here only draws figures other screens have
// already worked out; it never changes a record.
import { BOOKS, BOOK_LIST } from '../core/store.js';
import { on } from '../lib/actions.js';
import { localDayPlus } from '../lib/calendar-day.js';
import { draw } from '../lib/draw.js';
import { folioIconFor } from '../lib/folio-icons.js';
import { escapeHtml } from '../lib/html.js';
import { moreIconHtml } from '../lib/more-icons.js';
import { salesInPeriod, unitsByStep } from '../lib/today-summary.js';
import { coverPhotoHtml } from './website-link-photos.js';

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

/** A small printed cover with the book's title, under the website's photo of the book where it has sent one. A book in the catalogue is always in its own colour (bookTone),
 *  whatever list it is in; `i` picks the colour of one that isn't. */
function coverHtml(book, i = 0) {
  const at = BOOK_LIST.findIndex(b => b === book || (book?.id ? b.id === book.id : b.title === book?.title));
  if (at >= 0) i = at;
  // A photo goes only on a book known for certain: two editions can share a title.
  const known = at >= 0 && (book === BOOK_LIST[at] || !!book?.id || BOOK_LIST.filter(b => b.title === book?.title).length === 1) ? BOOK_LIST[at] : null;
  return `<span class="bn-cover is-${COVER_TONES[Math.max(0, i) % COVER_TONES.length]}" aria-hidden="true"${known ? ` data-cover-of="${escapeHtml(known.id)}"` : ''}><b>${escapeHtml(book?.title || '')}</b><small>${escapeHtml(book?.author || '')}</small>${known ? coverPhotoHtml(known) : ''}</span>`;
}

/** The two colours of a book's dot: the one picked for it (phones) and its cover's (computers). shell.css chooses. */
function bookDotStyle(id) {
  return `--own: ${BOOKS[id]?.accent || 'transparent'}; --tone: var(--viz-${bookTone(id)})`;
}

/** A book's own colour, the same on every page: where it stands in the catalogue. */
function bookTone(id) {
  return COVER_TONES[Math.max(0, BOOK_LIST.findIndex(b => b.id === id)) % COVER_TONES.length];
}

/** The cover of a book in the catalogue, in its own colour. '' when the book isn't there any more.
 *  @param {string} id @param {'chip'|'small'|'mid'|'large'} size a chip and a small one carry no lettering */
function bookCoverHtml(id, size = 'chip') {
  const at = BOOK_LIST.findIndex(b => b.id === id);
  return at < 0 ? '' : coverHtml(BOOK_LIST[at], at).replace('bn-cover ', `bn-cover is-${size} `);
}

/** Covers laid over each other, for a list of books: four at most. @param {string[]} ids */
function coverStackHtml(ids) {
  return `<span class="bn-cover-stack">${ids.slice(0, 4).map(id => bookCoverHtml(id)).join('')}</span>`;
}

/** Pick a book by its cover: buttons that set the dropdown `selectId` (features/phone-forms.js). Eight at most, the ones in
 *  `first` before the others; with a longer catalogue the dropdown stays in view for the rest. `large` shows the whole cover. 
 *  @param {string} selectId @param {string} [chosen] @param {string[]} [first] @param {'small' | 'large'} [size] */
function bookPickHtml(selectId, chosen = '', first = [], size = 'small') {
  const ids = [...new Set([chosen, ...first, ...BOOK_LIST.map(b => b.id)])].filter(id => BOOKS[id]).slice(0, 8);
  const large = size === 'large';
  return `<div class="bn-pick${large ? ' mp-covers' : ''}" role="group" aria-label="Pick the book">${ids.map(id =>
    `<button type="button" aria-pressed="${id === chosen}" data-pick-book="${escapeHtml(id)}"${large ? ` aria-label="${escapeHtml(BOOKS[id].title)}"` : ''} ${on.click('pickBook', selectId, id)}>${bookCoverHtml(id, size)}${large ? '' : `<span>${escapeHtml(BOOKS[id].title)}</span>`}</button>`).join('')}</div>`;
}

/** Whether every book fits on the buttons, so the dropdown has nothing to add. */
const everyBookPicked = () => BOOK_LIST.length <= 8;

/** The book a form is about: its cover, title, author and price, and how many are left.
 *  @param {{ id: string, title?: string, author?: string }} book @param {{ sub?: string, stock?: number, low?: boolean }} [more] */
function bookLineHtml(book, { sub = '', stock, low = false } = {}) {
  return `${bookCoverHtml(book.id, 'mid')}<div class="bn-book-txt"><strong>${escapeHtml(book.title)}</strong><span>${escapeHtml([book.author, sub].filter(Boolean).join(' · '))}</span></div>${
    stock == null ? '' : `<span class="bn-waiting${low ? '' : ' is-calm'}">${stock} on hand</span>`}`;
}

/** A pop-up that works on the chosen book shows its cover and title at the top, on a computer.
 *  @param {HTMLElement} popup @param {string} id */
function nameBookInPopup(popup, id) {
  const head = popup.querySelector('.modal-title-left');
  if (!head) return;
  head.querySelectorAll(':scope > :is(.bn-cover, .modal-title-book)').forEach(n => n.remove());
  const cover = bookCoverHtml(id, 'mid');
  head.classList.toggle('has-book', !!cover);
  // The top of the pop-up takes the cover's colour.
  const tone = /\bis-(mint|sky|lilac|apricot)\b/.exec(cover)?.[1];
  const box = /** @type {HTMLElement | null} */ (head.closest('.modal'));
  if (tone) box?.style.setProperty('--pop-book', `var(--os-${tone})`);
  else box?.style.removeProperty('--pop-book');
  if (cover) head.insertAdjacentHTML('beforeend', `${cover}<span class="modal-title-book">${escapeHtml(BOOKS[id]?.title || '')}</span>`);
}

/** The one book a question names, or '' when it names none or several. @param {string} words */
function bookSpokenOf(words) {
  const said = BOOK_LIST.filter(b => b.title && words.includes(b.title));
  const most = said.filter(b => !said.some(o => o !== b && o.title.includes(b.title)));
  return most.length === 1 ? most[0].id : '';
}

/** An icon square in the top corner of a figure's tile, on a computer. @param {string} icon @param {string} tone */
const cornerIconHtml = (icon, tone) => `<span class="bn-tile-ic bn-corner is-${tone}" aria-hidden="true">${moreIconHtml(icon)}</span>`;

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
 * Today: the last 30 days as bars, how many copies of each book are left (the lowest first), what the
 * stores owe, and the catalogue's covers on the Sell tile.
 */
function renderTodayBento({ books, stock, stockOf, titles, owed, storesOwing, owingBooks, totalsText }) {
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
  const shelf = books.map(b => ({ id: b.id, left: Number(stockOf(b.id)) || 0, of: Number(BOOKS[b.id]?.maxPrint) || 0 })).sort((a, b) => a.left - b.left);
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  // One book owed: straight to its stores. Several: the all-books list.
  const owedAttrs = owingBooks.length === 1 ? `data-action="nav.book" data-book="${escapeHtml(String(owingBooks[0]))}" data-go="consignment"`
    : owingBooks.length ? 'data-action="nav.book" data-book="all"' : 'data-action="nav.tab" data-go="consignment"';
  draw(host, `<button type="button" class="bn-tile bn-wide" data-action="nav.tab" data-go="history">
      <span class="bn-tile-head"><span class="bn-label">${span.label}</span><span class="bn-go">History ›</span></span>
      <strong class="bn-big">${span.sales.sales ? escapeHtml(totalsText(span.sales.totals)) : 'No sales yet'}</strong>
      <span class="bn-sub">${plural(span.sales.sales, 'sale', 'sales')} · ${plural(span.sales.units, 'copy', 'copies')}</span>
      ${barsHtml(span.units, span.names, `Copies sold each ${span.said}, ${span.sales.units} in all`)}
      <span class="bn-axis" aria-hidden="true"><span>${span.names[0]}</span><span>${span.end}</span></span>
    </button>
    <button type="button" class="bn-tile bn-stock" data-action="nav.book" data-book="all">
      <span class="bn-label">Copies on hand</span>
      <span class="bn-count"><strong class="bn-mid">${stock}</strong><span class="bn-sub">of ${printed} printed, ${plural(titles, 'title', 'titles')}</span></span>
      <span class="bn-shelf">${shelf.slice(0, 4).map(b => `<span title="${escapeHtml(BOOKS[b.id].title)}">${bookCoverHtml(b.id)}<span class="bn-shelf-name"><span>${escapeHtml(BOOKS[b.id].title)}</span><i class="is-${bookTone(b.id)}" style="--w:${b.of ? Math.min(100, b.left / b.of * 100).toFixed(1) : 0}%"></i></span><b>${b.left}</b></span>`).join('')}</span>
      ${shelf.length > 4 ? `<span class="bn-sub">and ${shelf.length - 4} more</span>` : ''}
    </button>
    <button type="button" class="bn-tile bn-owe${storesOwing ? ' needs' : ''}" ${owedAttrs}>
      <span class="bn-tile-ic" aria-hidden="true">${moreIconHtml('consignment')}</span>
      <span class="bn-label">Stores owe you</span>
      <strong class="bn-mid">${escapeHtml(owed || 'Nothing')}</strong><span class="bn-sub">${storesOwing ? `From ${plural(storesOwing, 'store', 'stores')}` : 'Every store is settled'}</span>
    </button>`);
  const covers = $('today-covers');
  if (covers) draw(covers, books.slice(0, 4).map(b => coverHtml(BOOKS[b.id], BOOK_LIST.indexOf(BOOKS[b.id]))).join(''));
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
  const units = unitsByStep([{ id: book.id, hist: state.hist }], months.map(m => m.key), monthOf);
  put('#d-revenue-kpi', 'bn-bars-slot', `${barsHtml(units, months.map(m => m.name), 'Copies sold each month for the last twelve months')}<span class="bn-axis" aria-hidden="true"><span>${months[0].name}</span><span>Copies sold each month</span><span>${months[11].name}</span></span>`);
  const cover = $('bc-cover-dash');
  if (cover) draw(cover, bookCoverHtml(id, 'large'));
  // The top of a book's page is in the book's own colour.
  const top = $('book-context-dash');
  if (top) top.dataset.tone = bookTone(id);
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
  const kindsOf = g => {
    const kinds = new Map();
    for (const s of result.byGroup[g]) { const k = s.label || ''; kinds.set(k, [...(kinds.get(k) || []), s]); }
    return kinds;
  };
  // Two headings in a row with one card each share a line.
  const half = new Set();
  live.forEach((g, i) => { const next = live[i + 1]; if (next && !half.has(g) && kindsOf(g).size === 1 && kindsOf(next).size === 1) { half.add(g); half.add(next); } });
  const sections = live.map(g => {
    const kinds = kindsOf(g);
    const cards = [...kinds].map(([label, items]) => {
      const tone = items.some(s => s.status === 'blocked') ? 'red' : items.some(s => s.status === 'warn') ? 'amber' : 'gray';
      const icon = folioIconFor(items[0].icon) || GROUP_ICON[g] || 'todo';
      return `<div class="todo-kind tone-${tone}"><div class="todo-kind-head"><span class="todo-kind-ic" aria-hidden="true">${moreIconHtml(icon)}</span><h3>${escapeHtml(label)}</h3>${items.length > 1 ? `<span class="todo-kind-n">${items.length}</span>` : ''}</div>${items.map(rowHtml).join('')}</div>`;
    }).join('');
    return `<section class="todo-group${half.has(g) ? ' is-half' : ''}${kinds.size === 1 ? ' is-solo' : ''}${todoOnly === g ? ' is-alone' : ''}" data-group="${g}"${todoOnly && todoOnly !== g ? ' hidden' : ''}><h2 class="todo-group-title">${escapeHtml(labels[g] || g)}</h2><div class="todo-list">${cards}</div></section>`;
  }).join('');
  return `<div class="todo-tiles" role="group" aria-label="Show one kind of job">${tiles}</div>${sections}`;
}

/** Pressing a tile shows only that kind of job; pressing it again shows them all. */
function showOnlyTodo(tile) {
  todoOnly = todoOnly === tile.dataset.todoOnly ? '' : tile.dataset.todoOnly;
  document.querySelectorAll('[data-todo-only]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.todoOnly === todoOnly)));
  document.querySelectorAll('#todo-groups .todo-group').forEach(s => { s.hidden = !!todoOnly && s.dataset.group !== todoOnly; s.classList.toggle('is-alone', s.dataset.group === todoOnly); });
}

const SPINES = [86, 100, 78, 94, 70, 90, 82, 97, 74, 88];

/**
 * A store's copies as a drawn shelf: a coloured spine for each one still there,
 * an empty outline for each one sold. A big stock is drawn to scale.
 */
function storeBarHtml(st) {
  const sent = Number(st.sent) || 0;
  if (!sent) return '<div class="store-bar is-empty"><span>No books sent yet</span></div>';
  const sold = Math.max(0, Number(st.sold) || 0), left = Math.max(0, Number(st.outstanding) || 0);
  const each = Math.max(1, Math.ceil((sold + left) / 28));
  const spines = (n, cls, from) => Array.from({ length: n ? Math.max(1, Math.round(n / each)) : 0 }, (_, i) =>
    `<i class="is-${COVER_TONES[(from + i * 3) % COVER_TONES.length]} ${cls}" style="--h:${SPINES[(from + i * 7) % SPINES.length]}%"></i>`).join('');
  const from = String(st.name || '').length;
  const pct = Math.round(sold / sent * 100);
  return `<div class="store-bar store-shelf"><span class="store-shelf-books${left + sold ? '' : ' is-bare'}" role="img" aria-label="${left} still on the shelf, ${sold} sold, out of ${sent} sent">${spines(left, 'is-shelf', from)}${spines(sold, 'is-sold', from + left)}</span><span class="store-shelf-said"><b>${pct}% sold</b><span>${left ? `${left} still on the shelf` : sold ? 'Nothing left on the shelf' : 'All sent back'}</span></span></div>`;
}

// What a cost was for, as a small coloured icon. Words an owner types count too.
/** @type {Array<[RegExp, string, string]>} */
const COST_ICONS = [
  [/print|production|paper|bind/i, 'printer', 'mint'], [/event|exhibit|fair|travel|meal/i, 'pin', 'apricot'],
  [/market|advert|promo/i, 'send', 'sky'], [/ship|post|freight|courier/i, 'truck', 'lilac'],
  [/software|subscription|web/i, 'cloud', 'sky'], [/fee|bank|stripe/i, 'payments', 'apricot'],
  [/design|edit|art|illustrat|photo/i, 'pencil', 'lilac'], [/office|suppl|equipment/i, 'folder', 'mint'],
];

const costLook = (/** @type {string} */ category) => COST_ICONS.find(([re]) => re.test(String(category || ''))) || [null, 'receipt-doc', 'plain'];

/** What a cost was for, in words on that kind's colour. */
function costTagHtml(category) {
  return `<span class="pile-chip is-${costLook(category)[2]}">${escapeHtml(category || 'Other')}</span>`;
}

function costIconHtml(category) {
  const [, icon, tone] = costLook(category);
  return `<span class="bn-cost is-${tone}" aria-hidden="true">${moreIconHtml(icon)}</span>`;
}

/** A row of figure tiles: `[{ label, value, sub, tone, icon, waiting }]`. `tone` only colours the
 *  icon's square; the tile itself turns apricot when something is `waiting`. */
function statTilesHtml(tiles) {
  return tiles.map(t => `<div class="bn-stat${t.waiting ? ' needs' : ''}"><span class="bn-tile-ic${t.tone ? ` is-${t.tone}` : ''}" aria-hidden="true">${moreIconHtml(t.icon)}</span><span class="bn-label">${escapeHtml(t.label)}</span><strong class="bn-mid${String(t.value).length > 9 ? ' is-long' : ''}">${escapeHtml(String(t.value))}</strong><span class="bn-sub">${escapeHtml(t.sub || '')}</span></div>`).join('');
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
  draw(host, `<div class="bn-stat bn-split"><span class="bn-label">Spent on this book</span><strong class="bn-big">${escapeHtml([...totals].filter(([, v]) => v > 0).map(([c, v]) => money(v, c)).join(' + ') || '—')}</strong>
      <span class="bn-split-track" aria-hidden="true">${shown.map(([, v], i) => `<i class="is-s${i}" style="width:${(v / all * 100).toFixed(1)}%"></i>`).join('')}</span>
      <ul class="bn-legend">${shown.map(([k, v], i) => `<li><i class="is-s${i}" aria-hidden="true"></i>${escapeHtml(k)} <b>${Math.round(v / all * 100)}%</b></li>`).join('')}</ul></div>
    ${statTilesHtml([
    { label: 'Waiting to be paid back', value: owed || 'Nothing', sub: owedCount ? `${owedCount} ${owedCount === 1 ? 'expense' : 'expenses'} the author covered` : 'The author is square', tone: 'apricot', icon: 'payments', waiting: owedCount > 0 },
    { label: 'Logged so far', value: expenses.length, sub: expenses.length === 1 ? 'expense on this book' : 'expenses on this book', tone: 'sky', icon: 'receipt-doc' },
  ])}`);
}

/** Customers: how many buyers, how many came back, how many hear from you. */
function renderCustomerTiles(buyers, onList) {
  const host = $('cust-tiles');
  if (!host) return;
  const n = buyers.length;
  const again = buyers.filter(b => b.orders > 1).length;
  const list = buyers.filter(b => onList(b.email)).length;
  host.hidden = !n;
  draw(host, n ? statTilesHtml([
    { label: 'Buyers', value: n, sub: 'with an email address', tone: 'mint', icon: 'customers' },
    { label: 'Came back', value: again, sub: `${Math.round(again / n * 100)}% bought more than once`, tone: 'lilac', icon: 'rotate' },
    { label: 'On your newsletter list', value: list, sub: list < n ? `${n - list} not added yet` : 'Everyone is on it', tone: 'sky', icon: 'mail' },
  ]) : '');
}

/** What a send, sale or return will move, before it is saved: one tile per shelf (from, to) and one for the money.
 * @param {Array<{ label: string, from?: number, to?: number, text?: string, tone: string }>} tiles */
function moveHtml(tiles) {
  return `<span class="bn-move">${tiles.map(t => `<span class="bn-move-tile is-${t.tone}"><small>${escapeHtml(t.label)}</small><b>${
    t.text ? escapeHtml(t.text) : `<span>${t.from}</span><i aria-hidden="true">→</i><span class="sr-only"> to </span><span>${t.to}</span>`}</b></span>`).join('')}</span>`;
}

export {
  costTagHtml,
  bookCoverHtml,
  bookLineHtml,
  bookPickHtml,
  bookDotStyle, bookTone,
  coverStackHtml,
  everyBookPicked,
  moveHtml,
  personHtml,
  dayLeafHtml,
  ringHtml,
  barsHtml,
  coverHtml,
  renderTodayBento,
  renderDashBento,
  todoBoardHtml,
  storeBarHtml,
  costIconHtml,
  statTilesHtml,
  renderExpenseTiles,
  bookSpokenOf, nameBookInPopup, cornerIconHtml,
  renderCustomerTiles,
  showOnlyTodo,
};
