// The income tax return: a year's sales, cost of books and expenses, placed on
// the CRA's own lines. Pure sums over the app's records, with no DOM and no
// saving. The screen is src/features/income-tax.js.
//
// `sole` follows Form T2125 (someone filing for themselves). `corp` follows
// Schedule 125 of the T2, whose lines share most of the same numbers.
//
// Two things the CRA asks for that a plain total of costs gets wrong:
//   the books still on the shelf on 31 December aren't a cost yet, so the print
//   bill counts through the opening and closing stock (8300, 8320, 8500, 8518)
//   GST/HST that a registered business gets back isn't income or a cost
import { canonicalExpenseCategory } from './expense-categories.js';
import { deductibleAmount } from './deductibility.js';
import { payoutNetted } from './earnings.js';
import { costTax, taxOnSale } from './gst-return.js';
import { getBookCurrencyCode, roundCents } from './money.js';
import { datedCadRate } from './sale-fx.js';

/** Lines a kind of spending can go on: number, name, and which form has it when only one does. */
export const LINES = [
  ['8320', 'Printing and other book costs'],
  ['8360', 'Paid to others to make the books'],
  ['8521', 'Advertising'],
  ['8524', 'Fairs and promotion', 'corp'],
  ['8523', 'Meals and entertainment'],
  ['8690', 'Insurance'],
  ['8710', 'Interest and bank charges'],
  ['8760', 'Business taxes, licences and memberships'],
  ['8810', 'Office expenses'],
  ['8811', 'Office stationery and supplies'],
  ['8860', 'Professional fees'],
  ['8910', 'Rent'],
  ['8960', 'Repairs and maintenance'],
  ['9060', 'Salaries and wages'],
  ['9150', 'Computer and software', 'corp'],
  ['9200', 'Travel'],
  ['9220', 'Utilities'],
  ['9275', 'Delivery, freight and express'],
  ['9277', 'Royalties', 'corp'],
  ['9281', 'Car expenses'],
  ['9936', 'Equipment, this year’s share', 'sole'],
  ['8670', 'Equipment, this year’s share', 'corp'],
  ['9945', 'Home office', 'sole'],
  ['9270', 'Other expenses'],
];
/** A category the owner keeps off the return, such as something personal. */
export const LEAVE_OUT = 'none';
const BOOK_COSTS = new Set(['8320', '8360']);
export const linesFor = (type) => LINES.filter(([, , only]) => !only || only === type);

const USUAL = {
  'Printing & Production': '8320',
  'Editorial & Proofreading': '8360',
  'Illustration & Photography': '8360',
  'Marketing & Advertising': '8521',
  'Events & Exhibitions': ['8521', '8524'],
  'Meals & Entertainment': '8523',
  'Sales Processing Fees': '8710',
  'Office Supplies': '8810',
  'Packaging Materials': '8811',
  'Professional Services': '8860',
  'Home Office': ['9945', '8910'],
  Travel: '9200',
  'Shipping & Postage': '9275',
  'Software & Subscriptions': ['9270', '9150'],
  'Artist Royalties': ['9270', '9277'],
};

/** The line a category goes on: the owner's choice, else the usual one, else Other expenses. */
export function lineOf(cat, type, map = {}) {
  const own = map[cat];
  if (own === LEAVE_OUT || linesFor(type).some(([no]) => no === own)) return own;
  const usual = USUAL[cat] || '9270';
  return Array.isArray(usual) ? usual[type === 'corp' ? 1 : 0] : usual;
}

/** What an expense cost in CAD on its day, the way the Tax Centre counts it. */
export function expenseCad(e, rates) {
  if (e.baseAmount != null) return { cad: Number(e.baseAmount) || 0, missing: false };
  const fx = datedCadRate(e.currency || 'CAD', e.date, rates);
  if (fx.missing || (e.fxMissing && fx.estimated)) return { cad: 0, missing: true };
  return { cad: roundCents((Number(e.amount) || 0) * fx.rate), missing: false };
}

/**
 * Every author payment, in CAD: what was paid, what was settled by keeping
 * money the author owed, and a cut of the shop's own that was let go.
 */
export function authorPayments(/** @type {{ books?: Record<string, any>, states?: Record<string, import('../types/ledger').BookState>, rates?: Record<string, any>, skip?: (...args: any[]) => any }} */ { books, states, rates = {}, skip = () => false }) {
  const out = [];
  for (const [bookId, book] of Object.entries(books)) {
    if (!book || skip(bookId, book)) continue;
    const cur = getBookCurrencyCode(book);
    for (const p of states[bookId]?.artistPayouts || []) {
      if (!p || p.voided) continue;
      const fx = datedCadRate(cur, p.date, rates);
      const kept = payoutNetted(p);
      const total = roundCents((Number(p.amount) || 0) + kept + (Number(p.forgivenCut) || 0));
      out.push({ id: `pay:${bookId}:${p.id}`, bookId, date: String(p.date || '').slice(0, 10), desc: `${book.author ? `${book.author}, ` : ''}${book.title}`, cad: fx.missing ? 0 : roundCents(total * fx.rate), kept: fx.missing ? 0 : roundCents(kept * fx.rate), missing: fx.missing });
    }
  }
  return out;
}

// Costs that are only bookkeeping: a book given away already shows as one copy
// fewer in the closing stock, and so does stock written down.
export const onlyOnPaper = (e) => !!(e.simulated || e.comp || e.gratuity || e.inventoryAdjustment || e.affectsCashFlow === false || e.deleted || e.amountUnknown);

/**
 * The whole return for `year`.
 * `stock` is { open, close } in CAD, null for one that isn't known.
 * `gst` is TAX_CENTER.gst, `map` the owner's category choices, `own` the
 * numbers only the owner knows: { home, car, equipment }.
 */
export function buildIncomeReturn(/** @type {{ year?: any, type?: string, sales?: any, expenses?: import('../types/ledger').ExpenseRow[], payments?: any[], stock?: Record<string, any>, gst?: Record<string, any>, map?: Record<string, any>, own?: Record<string, any>, rates?: Record<string, any> }} */ { year, type = 'sole', sales, expenses, payments = [], stock = {}, gst = {}, map = {}, own = {}, rates = {} }) {
  const inYear = (row) => String(row.date || '').slice(0, 4) === String(year);
  const registeredOn = (day) => gst.registered === 'yes' && (!gst.since || String(day || '').slice(0, 10) >= gst.since);
  const sum = (rows, key = 'cad') => roundCents(rows.reduce((n, r) => n + r[key], 0));
  let waiting = 0;

  // Sales, without the tax a registered shop passes on.
  const sold = [], other = [];
  for (const s of sales) {
    if (!inYear(s)) continue;
    if (s.noRate) waiting += 1;
    const cad = registeredOn(s.date) ? taxOnSale(s, gst.how?.[s.group] || 'in').net : s.value;
    (s.group === 'income' ? other : sold).push({ id: s.key, date: s.date, desc: s.titles.join(', '), num: s.num, cad });
  }
  // Tax the owner typed for a whole group comes out of its sales too.
  const often = { year: '-12', quarter: '-3', month: '-1' }[gst.often];
  for (const [key, n] of Object.entries(gst.registered === 'yes' ? gst.own || {} : {})) {
    const [period, group] = key.split('|');
    const counts = gst.how?.[group] === 'own' && period.startsWith(`${year}-`) && (often ? period.endsWith(often) && !period.includes(':') : period.includes(':'));
    if (counts && Number(n)) sold.push({ id: `own:${key}`, date: '', desc: 'Tax you typed in for GST/HST', num: '', cad: -Number(n) });
  }

  // Costs, by category and then by line.
  const cats = new Map();
  const put = (cat, row) => {
    if (!cats.has(cat)) cats.set(cat, { cat, line: lineOf(cat, type, map), spent: 0, cad: 0, rows: [] });
    const c = cats.get(cat);
    c.spent = roundCents(c.spent + row.spent);
    c.cad = roundCents(c.cad + row.cad);
    c.rows.push(row);
  };
  for (const e of expenses) {
    if (!inYear(e) || onlyOnPaper(e)) continue;
    const { cad, missing } = expenseCad(e, rates);
    if (missing) waiting += 1;
    const cat = e._cat || canonicalExpenseCategory(e.cat);
    const back = registeredOn(e.date) ? costTax({ ...e, _cat: cat, baseAmount: cad }).claim : 0;
    const spent = roundCents(cad - back);
    // The T2 shows meals in full and takes half off on another schedule.
    put(cat, { id: `${e._scope || ''}:${e._bookId || ''}:${e.id}`, e, date: String(e.date).slice(0, 10), desc: e.desc || 'Expense', spent, cad: type === 'corp' ? spent : deductibleAmount(cat, spent) });
  }
  for (const p of payments) {
    if (!inYear(p)) continue;
    if (p.missing) waiting += 1;
    put('Artist Royalties', { id: p.id, date: p.date, desc: p.desc, spent: p.cad, cad: p.cad });
  }
  for (const c of cats.values()) c.rows.sort((a, b) => b.date.localeCompare(a.date));

  const typed = { [type === 'corp' ? '8910' : '9945']: own.home, 9281: own.car, [type === 'corp' ? '8670' : '9936']: own.equipment };
  const lines = linesFor(type).map(([no, name]) => {
    const list = [...cats.values()].filter((c) => c.line === no).sort((a, b) => b.cad - a.cad);
    const extra = Number(typed[no]) || 0;
    return { no, name, cats: list, extra, cad: roundCents(sum(list) + extra) };
  }).filter((l) => l.cats.length || l.extra);
  const line = (no) => lines.find((l) => l.no === no)?.cad || 0;

  const l8000 = sum(sold), l8230 = sum(other), l8299 = roundCents(l8000 + l8230);
  const open = Number(stock.open) || 0, close = Number(stock.close) || 0;
  const l8518 = roundCents(open + line('8320') + line('8360') - close);
  const l8519 = roundCents(l8299 - l8518);
  const costs = lines.filter((l) => !BOOK_COSTS.has(l.no) && l.no !== '9945');
  const l9368 = sum(costs);
  const l9369 = roundCents(l8519 - l9368);
  // A home office can bring profit down to nothing, never to a loss. The rest waits for next year.
  const home = line('9945');
  const l9945 = Math.min(home, Math.max(0, l9369));
  const meals = cats.get('Meals & Entertainment');
  return {
    year, type, sold, other, lines, costs, waiting,
    bookCosts: lines.filter((l) => BOOK_COSTS.has(l.no)),
    home: lines.find((l) => l.no === '9945') || null,
    leftOut: [...cats.values()].filter((c) => c.line === LEAVE_OUT),
    stock: { open: stock.open ?? null, close: stock.close ?? null },
    l8000, l8230, l8299, l8518, l8519, l9368, l9369, l9945, homeLater: roundCents(home - l9945),
    profit: roundCents(l9369 - l9945),
    mealsBack: type === 'corp' && meals && meals.line !== LEAVE_OUT ? roundCents(meals.spent - deductibleAmount(meals.cat, meals.spent)) : 0,
  };
}

/** The form's own lines in order: [number, name, amount]. */
export function formLines(r) {
  const corp = r.type === 'corp';
  return [
    ['8000', 'Sales', r.l8000], ['8230', 'Other income', r.l8230], ['8299', 'All income', r.l8299],
    ['8300', 'Stock on 1 January', r.stock.open], ...r.bookCosts.map((l) => [l.no, l.name, l.cad]), ['8500', 'Stock on 31 December', r.stock.close],
    ['8518', 'Cost of the books you sold', r.l8518], ['8519', 'Left after the cost of books', r.l8519],
    ...r.costs.map((l) => [l.no, l.name, l.cad]),
    ...(corp ? [['9367', 'All expenses', r.l9368], ['9368', 'All expenses and the cost of books', roundCents(r.l9368 + r.l8518)], ['9369', r.l9369 < 0 ? 'Loss' : 'Profit', r.l9369]]
      : [['9368', 'All expenses', r.l9368], ['9369', 'Before home office', r.l9369], ['9945', 'Home office', r.l9945], ['9946', r.profit < 0 ? 'Your loss' : 'Your profit', r.profit]]),
  ];
}

/** Rows of the spreadsheet: the lines first, then everything behind them. */
export function incomeCsvRows(r) {
  const n = (v) => (v == null ? 'missing' : v.toFixed(2));
  return [
    ['Income tax return', String(r.year)], ['Form', r.type === 'corp' ? 'T2, Schedule 125' : 'T2125'], [],
    ['Line', 'What it is', 'Amount (CAD)'], ...formLines(r).map(([no, name, v]) => [no, name, n(v)]),
    ...(r.mealsBack ? [['', 'Half of meals, added back on Schedule 1', n(r.mealsBack)]] : []),
    ...(r.homeLater ? [['', 'Home office kept for next year', n(r.homeLater)]] : []), [],
    ['Line', 'Date', 'Category', 'What', 'Amount (CAD)'],
    ...r.sold.map((s) => ['8000', s.date, 'Sales', [s.desc, s.num].filter(Boolean).join(' · '), n(s.cad)]),
    ...r.other.map((s) => ['8230', s.date, 'Other income', s.desc, n(s.cad)]),
    ...r.lines.flatMap((l) => [...l.cats.flatMap((c) => c.rows.map((x) => [l.no, x.date, c.cat, x.desc, n(x.cad)])), ...(l.extra ? [[l.no, '', 'Typed by you', l.name, n(l.extra)]] : [])]),
    ...r.leftOut.flatMap((c) => c.rows.map((x) => ['Left out', x.date, c.cat, x.desc, n(x.cad)])),
  ];
}
