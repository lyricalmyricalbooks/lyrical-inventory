// The fair page, for the helper: which books go in the boxes and what they cost at the door, the checklist, and which
// sheets to print. Part of the money area (money.js), because the till charges what is set here. A set-up moves no stock
// and no money. Pure: the rules of a fair are in lib/fair-plan.js.
import { CHECK_GROUPS, FAIR_SHEETS, copyPlan, fairDates, newId, newPlan, normalizePlan, packTotals, packWarnings, suggestCopies } from '../../lib/fair-plan.js';
import { cash, day, text } from '../change-words.js';
import { BACK, S, STOP, list, plural, sign, some } from './frame.js';

const SHEET = { packing: 'packing list', prices: 'price sign', codes: 'pay by phone codes', tally: 'tally sheet' };
const count = (v) => Math.min(9999, Math.max(0, Math.floor(Number(v) || 0)));
const same = (a, b) => a.trim().toLowerCase() === String(b).trim().toLowerCase();
const strings = (v) => (Array.isArray(v) ? v : []).map((x) => text(x, 120)).filter(Boolean);
const named = (p) => p.name || 'Fair without a name';
const onWhichFair = 'Which fair is it?';

export const fairKinds = {
  fair_setup: {
    fields: ['name', 'start'], about: 'fair_setup (a fair being packed for: its books, copies, door prices, checklist and sheets)', records: (f) => f.fairs,
    seen: (id, p, ctx) => ({
      id, name: named(p), start: p.start, end: p.end, currency: p.currency, cashFloat: p.float, copies: packTotals(p).copies,
      books: Object.entries(p.books).filter(([b]) => ctx.books[b]).map(([b, row]) => ({ bookId: b, title: ctx.books[b].title, copies: row.qty, ...(row.price ? { doorPrice: row.price } : {}) })),
      notInCatalogue: p.extras.map((x) => ({ title: x.title, copies: x.qty })), checklist: p.checks.map((c) => ({ item: c.label, ready: c.done })), sheets: FAIR_SHEETS.filter((s) => !p.sheets.off.includes(s)),
    }),
  },
};

const BOOKS = { type: 'ARRAY', items: { type: 'OBJECT', required: ['bookId'], properties: { bookId: S, copies: { type: 'INTEGER' }, price: { type: 'NUMBER' } } } };
export const fairFields = {
  books: BOOKS, start: S, end: S, sameAs: { ...S, description: 'A fair_setup id to copy' }, suggest: { type: 'BOOLEAN' },
  extras: { type: 'ARRAY', items: { type: 'OBJECT', required: ['title'], properties: { title: S, author: S, copies: { type: 'INTEGER' }, price: { type: 'NUMBER' } } } },
  ready: { type: 'ARRAY', items: S }, notReady: { type: 'ARRAY', items: S }, add: { type: 'ARRAY', items: S }, remove: { type: 'ARRAY', items: S }, group: { type: 'STRING', enum: CHECK_GROUPS },
  sheets: { type: 'ARRAY', items: { type: 'STRING', enum: FAIR_SHEETS } }, tallyBoxes: { type: 'INTEGER' }, codesAcross: { type: 'INTEGER' },
};
export const FAIR_WORDS = 'The fair page (fair_setup): pack_fair (when the owner says which books or copies go to a fair, or their door prices: name or its id, start, end, currency, amount as the cash float, books with bookId, copies and door price, extras for titles outside the catalogue, remove for extras to leave out, suggest true to fill the copies in from the last fair, sameAs to copy an earlier one; planJob fair is for working out a whole fair), fair_checklist (id, with ready, notReady, add and its group, or remove, in the words on the list), fair_sheets (id, sheets to print, tallyBoxes, codesAcross), delete_fair_setup (id).';

/** The fair as it would become. Only what was asked changes. */
function packed(r, was, ctx, f) {
  let p = was ? structuredClone(was) : newPlan({ name: r.name, currency: r.currency || f.tillCurrency, tripId: f.trips.find((t) => same(t.name || '', r.name))?.id });
  const trip = !was && f.trips.find((t) => same(t.name || '', r.name));
  if (trip) Object.assign(p, { start: trip.startDate, end: trip.endDate || trip.startDate });
  if (r.name) p.name = r.name;
  if (r.start) { p.start = r.start; p.end = r.end || (p.end > r.start ? p.end : r.start); }
  if (r.end) p.end = r.end;
  // Prices typed in one currency are never read as another.
  const cleared = !!r.currency && r.currency !== p.currency && (p.float > 0 || [...Object.values(p.books), ...p.extras].some((x) => x.price));
  if (r.currency && r.currency !== p.currency) {
    p.currency = r.currency; p.float = 0;
    for (const row of [...Object.values(p.books), ...p.extras]) row.price = null;
  }
  const from = r.sameAs && f.fairs.find((x) => x.id === r.sameAs)?.rec;
  if (from) p = copyPlan(p, from);
  if (r.suggest) for (const row of f.fairBooks(p)) (p.books[row.id] ||= { price: null }).qty = suggestCopies(row);
  for (const b of r.books) {
    const row = p.books[b.id] ||= { qty: 0, price: null };
    if (b.copies !== null) row.qty = b.copies;
    if (b.price !== null) row.price = b.price;
  }
  for (const x of r.extras) {
    const at = p.extras.find((e) => same(e.title, x.title));
    if (at) Object.assign(at, { qty: x.copies ?? at.qty, price: x.price ?? at.price, author: x.author || at.author });
    else p.extras.push({ id: newId('x'), title: x.title, author: x.author, qty: x.copies ?? 1, price: x.price });
  }
  p.extras = p.extras.filter((x) => !r.remove.some((t) => same(x.title, t)));
  if (r.float !== null) p.float = r.float;
  return { p: normalizePlan(p), cleared };
}

const about = { about: 'fair_setup', ask: onWhichFair };
const money = (v) => (v === undefined || v === null || v === '' || !(Number(v) >= 0) ? null : Math.round(Number(v) * 100) / 100);

export const fairSteps = {
  pack_fair: {
    ...about, maybe: true,
    read(press, args, ctx, f) {
      const books = Array.isArray(args.books) ? args.books : [];
      const code = args.currency ? String(args.currency).trim().toUpperCase() : '';
      if (code && !/^[A-Z]{3}$/.test(code)) return 'Which currency? Give its three letters.';
      if (books.some((b) => !Object.hasOwn(ctx.books || {}, String(b?.bookId ?? '')))) return 'One of those books is not in your list.';
      Object.assign(press, {
        name: text(args.name, 80), start: day(args.start), end: day(args.end), currency: code, float: money(args.amount), suggest: args.suggest === true, sameAs: args.sameAs ? String(args.sameAs) : '', remove: strings(args.remove),
        books: [...new Map(books.map((b) => [String(b.bookId), { id: String(b.bookId), copies: b.copies === undefined ? null : count(b.copies), price: money(b.price) }])).values()],
        extras: (Array.isArray(args.extras) ? args.extras : []).map((x) => ({ title: text(x?.title, 120), author: text(x?.author, 120), copies: x?.copies === undefined ? null : count(x.copies), price: money(x?.price) })).filter((x) => x.title),
      });
      if (press.start && press.end && press.end < press.start) return 'The last day is before the first.';
      if (press.sameAs && !f.fairs.some((x) => x.id === press.sameAs)) return 'Which earlier fair? Look it up with lookUpRecords and give its id.';
      if (!press.id && !press.name) return 'What is the fair called?';
      // The same name is the same fair, unless it is next year's.
      const again = !press.id && f.fairs.find((x) => same(x.rec.name, press.name) && (!press.start || !x.rec.start || x.rec.start.slice(0, 4) === press.start.slice(0, 4)));
      if (again) Object.assign(press, { id: again.id, name: '' });
      return '';
    },
    plan(r, ctx, f, [h]) {
      if (r.books.some((b) => !ctx.books[b.id])) return STOP('One of those books is not in your list any more.');
      const was = h?.rec; const { p, cleared } = packed(r, was, ctx, f);
      if (was && JSON.stringify(p) === JSON.stringify(normalizePlan(was))) return STOP('It is set up that way already.');
      const rows = f.fairBooks(p); const title = (id) => ctx.books[id]?.title || 'A book';
      const line = (name, x) => `${name}${x.qty ? `, ${x.qty}` : ''}${x.price ? ` at ${cash(x.price, p.currency)}` : ''}`;
      const all = packTotals(p); const look = packWarnings(rows.map((b) => ({ ...b, qty: p.books[b.id]?.qty || 0 }))).filter((w) => w.kind === 'over');
      const when = p.start ? fairDates(p.start, p.end, ctx.today) : '';
      return {
        button: was ? 'Change this fair' : 'Set up this fair', title: named(p), summary: `Fair “${named(p)}” ${was ? 'changed' : 'set up'}${all.copies ? `, ${plural(all.copies, 'copy', 'copies')} to pack` : ''}`,
        says: [{ label: 'When', text: when || 'No dates yet' }, { label: 'Prices in', text: p.currency }, ...(p.float ? [{ label: 'Cash float', text: cash(p.float, p.currency) }] : []),
          { label: 'Books', text: some([...Object.entries(p.books).map(([id, x]) => line(title(id), x)), ...p.extras.map((x) => line(x.title, x))], 15) || 'None yet' }, ...(all.copies ? [{ label: 'To pack', text: `${plural(all.copies, 'copy', 'copies')} of ${plural(all.titles, 'title')}` }] : [])],
        warn: [cleared ? 'The door prices and float you had were in another currency, so they are cleared.' : '', look.length ? look.slice(0, 2).map((w) => w.text).join(' ') : ''].filter(Boolean).join(' '),
        state: sign(was || ''), next: p, back: p.start ? 'On those days the till charges these prices. You can change it all under Fair kit.' : BACK,
      };
    },
  },
  fair_checklist: {
    ...about,
    read(press, args) {
      Object.assign(press, { ready: strings(args.ready), notReady: strings(args.notReady), add: strings(args.add), remove: strings(args.remove), group: CHECK_GROUPS.includes(args.group) ? args.group : CHECK_GROUPS[0] });
      return press.ready.length || press.notReady.length || press.add.length || press.remove.length ? '' : 'What should change on the checklist?';
    },
    plan(r, _ctx, _f, [h]) {
      const p = structuredClone(h.rec); const on = (label) => p.checks.find((c) => same(c.label, label));
      const missing = [...r.ready, ...r.notReady, ...r.remove].filter((x) => !on(x) && !r.add.some((a) => same(a, x)));
      if (missing.length) return STOP(`${list(missing.map((x) => `“${x}”`))} ${missing.length === 1 ? 'is' : 'are'} not on that checklist. It has: ${some(p.checks.map((c) => c.label), 20)}.`);
      for (const label of r.add) if (!on(label)) p.checks.push({ id: newId('c'), group: r.group, label, done: false });
      for (const label of r.ready) on(label).done = true;
      for (const label of r.notReady) on(label).done = false;
      p.checks = p.checks.filter((c) => !r.remove.some((x) => same(x, c.label)));
      if (JSON.stringify(p.checks) === JSON.stringify(h.rec.checks)) return STOP('The checklist says that already.');
      const ready = p.checks.filter((c) => c.done).length;
      return { button: 'Change the checklist', title: `Checklist for ${named(p)}`, summary: `Checklist for ${named(p)} changed, ${ready} of ${p.checks.length} ready`, says: [['Add', r.add], ['Ready', r.ready], ['Not ready after all', r.notReady], ['Remove', r.remove]].filter(([, x]) => x.length).map(([label, x]) => ({ label, text: list(x) })), warn: '', state: sign(h.rec), next: p, back: BACK };
    },
  },
  fair_sheets: {
    ...about,
    read(press, args) {
      Object.assign(press, { sheets: Array.isArray(args.sheets) ? FAIR_SHEETS.filter((s) => args.sheets.includes(s)) : null, tally: count(args.tallyBoxes), across: count(args.codesAcross) });
      return press.sheets || press.tally || press.across ? '' : 'Which sheets should be printed?';
    },
    plan(r, _ctx, _f, [h]) {
      const s = { ...h.rec.sheets };
      if (r.sheets) s.off = FAIR_SHEETS.filter((x) => !r.sheets.includes(x));
      if (r.tally) s.tallyCols = r.tally;
      if (r.across) s.codeCols = r.across;
      const p = normalizePlan({ ...h.rec, sheets: s });
      if (JSON.stringify([...p.sheets.off].sort()) === JSON.stringify([...h.rec.sheets.off].sort()) && p.sheets.tallyCols === h.rec.sheets.tallyCols && p.sheets.codeCols === h.rec.sheets.codeCols) return STOP('It prints that way already.');
      const on = FAIR_SHEETS.filter((x) => !p.sheets.off.includes(x)).map((x) => SHEET[x]);
      return { button: 'Keep this', title: `Sheets for ${named(p)}`, summary: `Sheets for ${named(p)}: ${list(on) || 'none'}`, says: [{ label: 'It prints', text: list(on) || 'Nothing' }, ...(r.tally ? [{ label: 'Boxes per book', text: String(p.sheets.tallyCols) }] : []), ...(r.across ? [{ label: 'Codes across the page', text: String(p.sheets.codeCols) }] : [])], warn: '', state: sign(h.rec), next: p, back: 'Print them under Fair kit, Print.' };
    },
  },
  delete_fair_setup: {
    ...about,
    plan(_r, _ctx, _f, [h]) {
      const all = packTotals(h.rec);
      return { button: `Delete ${text(named(h.rec), 60)}`, title: 'Delete a fair’s set-up', summary: `Set-up for “${named(h.rec)}” deleted`, says: [{ label: 'To pack', text: `${plural(all.copies, 'copy', 'copies')} of ${plural(all.titles, 'title')}` }], warn: 'Its copies, door prices and checklist go from every device. Sales made there stay.', state: sign(h.rec) };
    },
  },
};
