// Author slips: what each author was paid in a year, across all their books,
// and which CRA slip it goes on. Pure sums, with no DOM and no saving. The
// screen is src/features/author-slips.js.
//
// The rules, from the CRA's guides T4015 (T5) and T4061 (NR4):
//   an author living in Canada gets a T5 with the royalties in box 17
//   an author living abroad gets an NR4, income code 05 for copyright royalties
//   and exemption code G, even though no tax is held back
//   either one is needed from $50 in the year, over everything paid to the person
//   T5s are due on the last day of February, NR4s on the last day of March
import { expenseCad, onlyOnPaper } from './income-tax.js';
import { roundCents } from './money.js';

export const SLIP_FROM = 50;
/** More than this many of one kind can't go in on paper. */
export const PAPER_LIMIT = 5;

/** One key per author, however their name is typed on each book. */
export const personKey = (name) => String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[.\s]+/g, ' ').trim();
const severalPeople = (name) => /\s(&|\+|and|with)\s|[/,;]/i.test(name);

/** The last day of a month, moved to Monday when it falls on a weekend. */
export function lastDay(year, month) {
  const d = new Date(Date.UTC(year, month, 0));
  d.setUTCDate(d.getUTCDate() + ({ 6: 2, 0: 1 }[d.getUTCDay()] || 0));
  return d.toISOString().slice(0, 10);
}

/** Where a cost is remembered by, in `who`. */
export const costKey = (e) => `${e._scope || ''}:${e._bookId || ''}:${e.id}`;

/** Every author in the catalogue, by name: { id, name, emails }. */
export function authorsOf(books, skip = (/** @type {string} */ _bookId, /** @type {any} */ _book) => false) {
  const people = new Map();
  for (const [bookId, book] of Object.entries(books)) {
    if (!book || skip(bookId, book)) continue;
    const name = String(book.author || '').trim() || `The author of ${book.title}`;
    const id = personKey(name);
    if (!people.has(id)) people.set(id, { id, name, emails: new Set(), books: [] });
    const p = people.get(id);
    p.books.push(bookId);
    const email = String(book.authorEmail || '').trim().toLowerCase();
    if (email) p.emails.add(email);
  }
  return [...people.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The slips for `year`.
 * `payments` come from authorPayments(), `expenses` from allCanonicalExpenses().
 * `home` says where each author lives: 'ca', 'abroad' or 'none' for no slip.
 * `who` says which author a royalty typed in as an expense went to, or 'none'.
 */
export function buildSlips({ year, books, payments, expenses = [], home = {}, who = {}, rates = {}, skip }) {
  const inYear = (row) => String(row.date || '').slice(0, 4) === String(year);
  const authors = authorsOf(books, skip);
  const byBook = new Map(authors.flatMap((a) => a.books.map((b) => [b, a.id])));
  const rows = new Map(authors.map((a) => [a.id, []]));
  const unplaced = [], aside = [];
  let waiting = 0;

  for (const p of payments) {
    if (!inYear(p)) continue;
    if (p.missing) waiting += 1;
    rows.get(byBook.get(p.bookId))?.push({ date: p.date, desc: books[p.bookId].title, cad: p.cad, kept: p.kept || 0, missing: p.missing });
  }
  for (const e of expenses) {
    if (!inYear(e) || e._cat !== 'Artist Royalties' || onlyOnPaper(e)) continue;
    const { cad, missing } = expenseCad(e, rates);
    if (missing) waiting += 1;
    const key = costKey(e);
    const row = { e, key, date: String(e.date).slice(0, 10), desc: e.desc || 'Expense', cad, kept: 0, missing };
    if (who[key] === 'none') aside.push(row);
    else (rows.get(who[key]) || unplaced).push(row);
  }

  const people = authors.filter((a) => rows.get(a.id).length).map((a) => {
    const list = rows.get(a.id).sort((x, y) => y.date.localeCompare(x.date));
    const cad = roundCents(list.reduce((n, r) => n + r.cad, 0));
    const lives = ['ca', 'abroad', 'none'].includes(home[a.id]) ? home[a.id] : '';
    // An amount still waiting for its exchange rate could take the total past $50.
    const small = cad < SLIP_FROM && !list.some((r) => r.missing);
    return {
      id: a.id, name: a.name, cad, rows: list, home: lives, small,
      kept: roundCents(list.reduce((n, r) => n + r.kept, 0)),
      slip: small || lives === 'none' ? 'none' : { ca: 't5', abroad: 'nr4' }[lives] || 'ask',
      several: severalPeople(a.name),
      sameEmail: authors.filter((b) => b !== a && rows.get(b.id).length && [...b.emails].some((m) => a.emails.has(m))).map((b) => b.name),
    };
  }).sort((a, b) => b.cad - a.cad);
  const of = (slip) => people.filter((p) => p.slip === slip);
  return {
    year, people, authors, unplaced, aside, waiting,
    ask: of('ask'), t5: of('t5'), nr4: of('nr4'), none: of('none'),
    total: roundCents(people.reduce((n, p) => n + p.cad, 0)),
    due: { t5: lastDay(year + 1, 2), nr4: lastDay(year + 1, 3) },
  };
}

/** What to type in each box: [box, name, value]. `money` formats an amount. */
export function slipBoxes(person, money = (n) => n.toFixed(2)) {
  return person.slip === 'nr4' ? [
    ['11', 'Recipient code, for one person', '1'], ['12', 'Their country, in three letters', 'Such as USA'], ['14', 'Income code', '05'],
    ['16', 'Gross income', money(person.cad)], ['17', 'Tax held back', money(0)], ['18', 'Exemption code', 'G'],
  ] : [
    ['17', 'Royalties from Canadian sources', money(person.cad)], ['21', 'Report code, for a new slip', 'O'], ['23', 'Recipient type, for one person', '1'],
  ];
}

const SLIP_NAME = { t5: 'T5', nr4: 'NR4', none: 'No slip', ask: 'Where they live is missing' };
/** Rows of the spreadsheet: one line per author, then every payment. */
export function slipCsvRows(r) {
  return [
    ['Author slips', String(r.year)], ['T5 slips due', r.due.t5], ['NR4 slips due', r.due.nr4], [],
    ['Author', 'Slip', 'Paid in the year (CAD)', 'Of that, kept against what they owed (CAD)', 'Boxes'],
    ...r.people.map((p) => [p.name, SLIP_NAME[p.slip], p.cad.toFixed(2), p.kept.toFixed(2), ['t5', 'nr4'].includes(p.slip) ? slipBoxes(p).filter(([no]) => no !== '12').map(([no, , v]) => `${no}: ${v}`).join(', ') : '']), [],
    ['Author', 'Date', 'For', 'Amount (CAD)'],
    ...r.people.flatMap((p) => p.rows.map((x) => [p.name, x.date, x.desc, x.missing ? 'waiting for an exchange rate' : x.cad.toFixed(2)])),
    ...r.unplaced.map((x) => ['Which author is missing', x.date, x.desc, x.missing ? 'waiting for an exchange rate' : x.cad.toFixed(2)]),
  ];
}
