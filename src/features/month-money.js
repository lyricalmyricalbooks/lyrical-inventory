// "This month's money" on the all-books screen (publisher only): what came in,
// what was spent, and what is still owed either way, each line opening the
// records behind it. The figures are worked out in src/lib/month-money.js
// from the same rules their own screens use. Nothing here runs at import time
// (tests/features-boundary.test.js).
import { escapeHtml } from '../lib/html.js';
import { moneyTotalText } from '../lib/money-totals.js';
import { monthMoney } from '../lib/month-money.js';
import { registerActions } from '../lib/actions.js';
import { encodeMoneyRef, decodeMoneyRef } from '../lib/money-trail.js';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// Where a line leads, as data attributes for the one "monthMoney.go" action:
// a money record, a book's tab, a tab, or a part of this screen.
const toTab = (tab) => ({ tab });
const toBook = (id, tab) => ({ book: String(id), tab });
const toRecord = (ref) => ({ ref: encodeMoneyRef(ref) });
const toPart = (id) => ({ scroll: id });

function goAttrs(where) {
  return `data-action="monthMoney.go"${Object.entries(where).map(([k, v]) => ` data-${k}="${escapeHtml(String(v))}"`).join('')}`;
}

let _actionsReady = false;
function readyActions() {
  if (_actionsReady) return;
  _actionsReady = true;
  registerActions({
    'monthMoney.go': (el) => {
      const d = el.dataset;
      if (d.ref) { const ref = decodeMoneyRef(d.ref); if (ref) void window.openMoneyRecord?.(ref); return; }
      if (d.scroll) { document.getElementById(d.scroll)?.scrollIntoView({ block: 'start', behavior: 'smooth' }); return; }
      if (d.book) window.switchBook?.(d.book);
      if (d.tab) window.switchTab?.(d.tab);
    },
  });
}

function figHtml({ label, value, sub, where, tone = '' }) {
  return `<button type="button" class="mm-fig${tone ? ` is-${tone}` : ''}" ${goAttrs(where)}>
    <span class="mm-label">${escapeHtml(label)}</span>
    <span class="mm-value tnum">${escapeHtml(value)}</span>
    <span class="mm-sub">${escapeHtml(sub)}</span>
  </button>`;
}

function owedHtml({ label, value, sub, where }) {
  return `<li><button type="button" class="mm-owed-row" ${goAttrs(where)}>
    <span class="mm-owed-copy"><span class="mm-owed-label">${escapeHtml(label)}</span><span class="mm-sub">${escapeHtml(sub)}</span></span>
    <span class="mm-owed-value tnum">${escapeHtml(value)}</span><span class="mm-go" aria-hidden="true">→</span>
  </button></li>`;
}

/**
 * Draw the summary into `host`.
 * @param {HTMLElement|null} host
 * @param {{ show: boolean, books: object[], businessExpenses: object[], today: string, home?: string }} input
 *   today is "YYYY-MM-DD"; books are [{ id, title, currency, state }], test books already left out.
 */
function renderMonthMoney(host, { show, books, businessExpenses, today, home = 'CAD' }) {
  if (!host) return;
  if (!show) { host.hidden = true; host.innerHTML = ''; return; }
  const month = String(today || '').slice(0, 7);
  const r = monthMoney({ books, businessExpenses, month, home });
  const monthName = MONTHS[Number(month.slice(5, 7)) - 1] || '';
  const none = '—';

  readyActions();
  const ledger = toTab('taxcenter');
  const figs = [
    figHtml({
      label: 'Came in', value: moneyTotalText(r.sold.byCurrency, none),
      sub: r.sold.sales ? `${plural(r.sold.sales, 'sale', 'sales')} · ${plural(r.sold.units, 'copy', 'copies')}` : 'No sales yet this month',
      where: ledger, tone: r.sold.sales ? 'in' : '',
    }),
    figHtml({
      label: 'Spent', value: moneyTotalText(r.spent.byCurrency, none),
      sub: r.spent.count ? `${plural(r.spent.count, 'cost', 'costs')} logged` : 'Nothing logged yet',
      where: ledger,
    }),
  ];

  const owed = [];
  if (r.stores.count) {
    owed.push(owedHtml({
      label: 'Stores owe you', value: moneyTotalText(r.stores.byCurrency),
      sub: plural(r.stores.count, 'store', 'stores'),
      where: r.stores.books.length === 1 ? toBook(r.stores.books[0], 'consignment') : toPart('all-consignment-summary-panel'),
    }));
  }
  if (r.invoices.count) {
    const one = r.invoices.items[0];
    owed.push(owedHtml({
      label: 'Invoices not paid yet', value: moneyTotalText(r.invoices.byCurrency),
      sub: r.invoices.count === 1 ? 'Open the invoice' : plural(r.invoices.count, 'invoice', 'invoices'),
      where: r.invoices.count === 1 ? toRecord({ to: 'invoice', id: one.id }) : toBook(one.bookId, 'consignment'),
    }));
  }
  if (r.authors.count) {
    owed.push(owedHtml({
      label: 'You owe authors for receipts', value: moneyTotalText(r.authors.byCurrency),
      sub: plural(r.authors.count, 'receipt', 'receipts'),
      where: toBook(r.authors.books[0], 'expenses'),
    }));
  }

  host.hidden = false;
  host.innerHTML = `<section class="month-money" aria-labelledby="mm-title">
    <div class="mm-head">
      <p class="mm-kicker">${escapeHtml(`${monthName} ${month.slice(0, 4)}`.trim())} · every book</p>
      <h2 class="mm-title" id="mm-title">This month’s money</h2>
    </div>
    <div class="mm-figs">${figs.join('')}</div>
    <div class="mm-owed-wrap">
      <p class="mm-owed-head">Still owed</p>
      ${owed.length ? `<ul class="mm-owed">${owed.join('')}</ul>` : '<p class="mm-sub mm-none">Nothing is owed either way.</p>'}
    </div>
  </section>`;
}

export { renderMonthMoney };
