// Copies of everything, one book put back or emptied, records two devices changed at once, and this device's own
// switches, for the helper. Whatever replaces records says what is there now and what comes instead, and only goes on
// once a fresh copy of everything is safely online (app-saves.js). Pure.
import { bookCurrencyCode, collectNativeAmounts, detectCurrencyMismatch, planCurrencyChange } from '../../lib/currency-migration.js';
import { changedFields, conflictLocation, describeRecord, fieldLabel, locateConflictTarget } from '../../lib/sync-conflicts.js';
import { normalizeCurrencyCode } from '../../lib/money.js';
import { cash, text, words } from '../change-words.js';
import { S, STOP, plural, sign, some } from './frame.js';

const COPY = 'Which copy is it?';
const CLASH = 'Which record is it?';
const FIRST = 'A copy of everything as it is now is made first. If that fails, nothing is changed.';
const UNDO = 'The copy made first can put it all back.';
const when = (at) => new Date(at).toLocaleString('en-CA', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const what = (s) => `${plural(s.sales, 'sale')}, ${plural(s.ledger, 'shop record')}, ${s.stock ?? 'no'} in stock`;
const NEWS = { orders: 'new orders', payments: 'new card payments' };
/** The rate a day has, or the one for days that have none. */
export const rateOn = (rates) => (day) => (day && rates[day]) || rates[''] || 0;
/** What putting a book's old amounts in its own currency would change. */
export const currencyPlan = (press, ctx) => planCurrencyChange({ state: ctx.states[press.bookId], book: ctx.books[press.bookId], from: press.from, to: press.to, rateFor: rateOn(press.rates || {}) });

const kinds = {
  backup: { fields: ['createdAt', 'bookCount'], about: 'backup (a copy of everything kept online)', records: (f) => f.copies, seen: (id, r) => ({ id, made: when(r.createdAt), by: r.type === 'manual' ? 'by hand, or before something was put back' : 'by the app, once a day', books: r.bookCount }) },
  clash: {
    fields: ['at'], about: 'clash (one record changed on two devices at once; the app kept the first and set the other aside)', records: (f) => f.clashes,
    seen: (id, r) => ({ id, record: words(describeRecord(r), 160), book: words(r.bookTitle, 90), differs: changedFields(conflictLocation(r).list || '', r.kept, r.other).map(fieldLabel).slice(0, 8) }),
  },
};

/** Both ways of settling a record two devices changed. */
const settle = ({ button, title, said, other }) => ({
  about: 'clash', ask: CLASH,
  plan(_r, ctx, _f, [h]) {
    const e = h.rec; const state = ctx.states?.[e.bookId];
    if (other && !Object.hasOwn(ctx.books || {}, e.bookId)) return STOP('Its book is not in your list any more. Keep this device’s version to clear it.');
    if (other && (!state || state._loadFailed)) return STOP('Its book has not opened on this device yet. Open it, then ask me again.');
    const now = other ? locateConflictTarget(state, e).status : '';
    const fields = changedFields(conflictLocation(e).list || '', e.kept, e.other).map(fieldLabel);
    return {
      button, title, summary: `${said}: ${words(describeRecord(e), 150)}`,
      says: [{ label: 'Record', text: words(describeRecord(e), 200) }, { label: 'Book', text: words(e.bookTitle, 100) || 'not known' }, ...(fields.length ? [{ label: 'What differs', text: some(fields, 6) }] : [])],
      warn: now === 'missing' ? 'It was deleted here since. This adds it back.' : now === 'changed' ? 'It was changed here again since. Those newer changes go too.' : other ? 'What this device has for it is replaced.' : 'The other version is not kept anywhere else.',
      state: sign([e.id, now]),
    };
  },
});

const steps = {
  save_copy: { plan: (_r, _ctx, f) => ({ button: 'Save a copy now', title: 'A copy of everything, kept online', summary: 'A copy of everything saved online', says: [{ label: 'Copies there now', text: String(f.copies.length) }], warn: '', state: '', back: 'The app also saves one by itself every day, and lets the oldest go.' }) },
  restore_everything: {
    about: 'backup', ask: COPY,
    plan: (_r, ctx, f, [h]) => ({
      button: `Put everything back to ${when(h.rec.createdAt)}`, title: 'The whole app, as it was', summary: `Everything put back to the copy of ${when(h.rec.createdAt)}`,
      says: [{ label: 'The copy has', text: plural(h.rec.bookCount ?? 0, 'book') }, { label: 'You have now', text: plural(Object.keys(ctx.books || {}).length, 'book') }],
      warn: `Everything entered since then goes: sales, costs, invoices and settings, on every device. ${FIRST} The app opens again afterwards.`, state: sign(h.rec.createdAt), back: UNDO,
    }),
  },
  restore_book: {
    about: 'backup', ask: COPY,
    async read(press, args, ctx, facts) {
      const asked = text(args.book || args.bookId).toLowerCase();
      if (!asked) return 'Which book should come back?';
      const copy = await facts.openCopy(press.id).catch(() => null);
      if (!copy?.BOOKS) return 'That copy could not be opened. Check the connection, or try another one.';
      const key = Object.keys(copy.BOOKS).find((k) => k.toLowerCase() === asked) || Object.keys(copy.BOOKS).find((k) => text(copy.BOOKS[k]?.title).toLowerCase() === asked);
      if (!key) return `That book is not in this copy. It has: ${some(Object.values(copy.BOOKS).map((b) => text(b?.title, 80)), 20)}.`;
      Object.assign(press, { book: key, title: text(copy.BOOKS[key].title || key), then: facts.stats(copy.states?.[key]) });
      return '';
    },
    plan(r, ctx, f, [h]) {
      const here = Object.hasOwn(ctx.books || {}, r.book); const state = ctx.states?.[r.book];
      if (here && (!state || state._loadFailed)) return STOP('That book has not opened on this device yet. Open it, then ask me again.');
      const now = here ? f.stats(state) : null;
      return {
        button: `Put ${r.title} back`, title: 'One book, as it was', summary: `“${r.title}” put back to the copy of ${when(h.rec.createdAt)}`,
        says: [{ label: 'In the copy', text: what(r.then) }, { label: 'Now', text: now ? what(now) : 'Not in your list, it was deleted' }, { label: 'Copy made', text: when(h.rec.createdAt) }],
        warn: `${now ? 'Everything entered on this book since then goes. ' : ''}Every other book and your settings stay as they are. ${FIRST} The app opens again afterwards.`, state: sign([h.rec.createdAt, now]), back: UNDO,
      };
    },
  },
  empty_book: {
    about: 'book',
    plan(r, ctx, f) {
      const title = words(ctx.books[r.bookId].title, 90); const state = ctx.states?.[r.bookId];
      if (!state || state._loadFailed) return STOP('That book has not opened on this device yet. Open it, then ask me again.');
      const now = f.stats(state);
      return {
        button: `Empty ${title}`, title: 'Start this book again', summary: `Every record of “${title}” cleared`,
        says: [{ label: 'It has now', text: what(now) }], warn: `Its sales, shops, costs, invoices and author payments all go. The book itself stays, with its full print run in stock. Your Google Sheet is left as it is. ${FIRST}`, state: sign([now, (state.expenses || []).length, (state.invoices || []).length, (state.artistPayouts || []).length]), back: 'The copy made first can put this book back.',
      };
    },
  },
  book_from_sheet: {
    about: 'book',
    async read(press, _args, _ctx, facts) {
      if (!facts.sheet) return 'Your Google Sheet is not connected. It is set up under Settings.';
      const n = await facts.sheetCount(press.bookId).catch(() => -1);
      if (n < 0) return 'The Google Sheet could not be read just now.';
      if (!n) return 'There is nothing on the Google Sheet for that book.';
      press.rows = n;
      return '';
    },
    plan(r, ctx, f) {
      const title = words(ctx.books[r.bookId].title, 90); const state = ctx.states?.[r.bookId];
      if (!state || state._loadFailed) return STOP('That book has not opened on this device yet. Open it, then ask me again.');
      const now = f.stats(state);
      return {
        button: `Rebuild ${title} from the Sheet`, title: 'One book, from your Google Sheet', summary: `“${title}” rebuilt from the Google Sheet`,
        says: [{ label: 'On the Sheet', text: plural(r.rows, 'sale or shop record', 'sales and shop records') }, { label: 'Now', text: what(now) }],
        warn: `Its sales and shop records become what the Sheet says, so anything that is not on the Sheet goes. Costs and author payments stay. ${FIRST}`, state: sign(now), back: 'The copy made first can put this book back.',
      };
    },
  },
  keep_my_version: settle({ button: 'Keep this device’s version', title: 'Changed on two devices', said: 'This device’s version kept', other: false }),
  use_other_version: settle({ button: 'Use the other version', title: 'Changed on two devices', said: 'The other device’s version used', other: true }),
  restate_currency: {
    about: 'book',
    async read(press, args, ctx, facts) {
      const book = ctx.books[press.bookId]; const state = ctx.states?.[press.bookId];
      if (!state || state._loadFailed) return 'That book has not opened on this device yet.';
      press.to = bookCurrencyCode(book);
      const asked = args.from ? normalizeCurrencyCode(args.from, '') : detectCurrencyMismatch(state, book).code;
      if (!asked) return `Every amount on that book looks like it is in ${press.to} already. If the owner says some were typed in another currency, give it as from.`;
      if (asked === press.to) return `That book is in ${press.to} already.`;
      if (!['convert', 'relabel'].includes(args.how)) return 'Should the amounts be converted at the exchange rate (convert), or were they always right and only the currency was wrong (relabel)?';
      Object.assign(press, { from: asked, how: args.how });
      if (args.how === 'relabel') return '';
      if (args.rate !== undefined && args.rate !== null && args.rate !== '') {
        if (!(Number(args.rate) > 0 && Number(args.rate) < 10000)) return 'What is the exchange rate?';
        press.rates = { '': Number(args.rate) }; press.flat = true;
        return '';
      }
      const days = [...new Set(collectNativeAmounts(state, book).map((f) => f.date).filter(Boolean))].sort();
      press.rates = await facts.ratesFor(press.from, press.to, days).catch(() => ({}));
      return Object.keys(press.rates).length ? '' : 'No exchange rate could be found just now. Try again online, or tell me the rate.';
    },
    plan(r, ctx) {
      const book = ctx.books[r.bookId]; const title = words(book.title, 90);
      if (bookCurrencyCode(book) !== r.to) return STOP('The book’s currency has changed since. Ask me again.');
      if (r.how === 'relabel') {
        const n = collectNativeAmounts(ctx.states[r.bookId], book).length;
        return n ? { button: `Mark ${plural(n, 'amount')} as ${r.to}`, title, summary: `Amounts on “${title}” marked as ${r.to}`, says: [{ label: 'The figures', text: 'Stay exactly as they are' }], warn: `Only for amounts that were always in ${r.to}. ${FIRST}`, state: sign(n), back: 'The copy made first can put this book back.' } : STOP('There is no amount on that book.');
      }
      const p = currencyPlan(r, ctx);
      const moves = p.changes.filter((c) => c.field.scope !== 'totals'); // the totals are worked out again from the rest
      if (!moves.length) return STOP(`Every amount on that book is in ${r.to} already.`);
      if (p.missingRate) return STOP('Some days have no exchange rate. Try again later, or tell me one rate for all of them.');
      return {
        button: `Convert ${plural(moves.length, 'amount')} to ${r.to}`, title, summary: `${plural(moves.length, 'amount')} on “${title}” converted from ${r.from} to ${r.to}`,
        says: [{ label: 'Rate', text: r.flat ? `1 ${r.from} is ${r.rates['']} ${r.to}, for all of them` : 'The rate of each entry’s own day' }, ...moves.slice(0, 4).map((c) => ({ label: words(c.field.label, 70), text: `${cash(c.before, p.from)} becomes ${cash(c.after, p.to)}` }))],
        warn: `Prices, sales, shop records and author payments all move together. The Google Sheet keeps the old amounts until you send everything to it again. ${FIRST}`, state: sign(moves.map((c) => [c.before, c.after])), back: 'The copy made first can put this book back.',
      };
    },
  },
  device_news: {
    read(press, args) { press.about = Object.hasOwn(NEWS, args.news) ? args.news : ''; press.on = args.on !== false; return press.about ? '' : 'News about orders or payments?'; },
    plan(r, _ctx, f) {
      if (f.newsOn(r.about) === r.on) return STOP(`This device ${r.on ? 'already tells you' : 'does not tell you'} about ${NEWS[r.about]}.`);
      return { button: r.on ? 'Tell me on this device' : 'Stop telling me here', title: `News about ${NEWS[r.about]}`, summary: `News about ${NEWS[r.about]} ${r.on ? 'on' : 'off'} on this device`, says: [], warn: r.on ? 'Your browser may ask if this site can send notifications. It works while the app is open.' : '', state: '', back: 'You can change it back afterwards. Only this device is changed.' };
    },
  },
  receipts_to_folder: {
    async read(_press, _args, _ctx, facts) { return (await facts.folder().catch(() => null)) ? '' : 'No folder on this computer is connected for receipts yet. The owner connects it on the Receipts page.'; },
    plan: () => ({ button: 'Move receipts to my folder', title: 'Receipts waiting online', summary: 'Receipts moved to the folder on this computer', says: [{ label: 'Where', text: 'The receipts folder you connected on this computer' }], warn: 'Your browser may ask if the app can use that folder.', state: '', back: 'Each receipt stays linked to its cost.' }),
  },
};

export const app = {
  name: 'app', opening: 'Your copies are still opening. Try again in a moment.', kinds, steps,
  tool: {
    name: 'appStep',
    description: 'One step with the copies of the shop’s records or this device, on a card with one button only the owner presses. do: save_copy (a copy of everything now), restore_everything (a backup id: the whole app goes back), restore_book (a backup id and book, its title: only that book goes back, also one that was deleted), empty_book (bookId: clear every record of a book), book_from_sheet (bookId: rebuild its sales from the Google Sheet). A record changed on two devices (clash id): keep_my_version, use_other_version. restate_currency (bookId, how convert or relabel, from, rate only if the owner gave one: old amounts typed in another currency). device_news (news orders or payments, on), receipts_to_folder. Prefer restore_book over restore_everything when one book is wrong. Never offer empty_book or restore_everything unless the owner asked for exactly that.',
    parameters: { type: 'OBJECT', required: ['do'], properties: { do: { type: 'STRING', enum: Object.keys(steps) }, id: S, bookId: S, book: S, how: { type: 'STRING', enum: ['convert', 'relabel'] }, from: S, rate: { type: 'NUMBER' }, news: { type: 'STRING', enum: Object.keys(NEWS) }, on: { type: 'BOOLEAN' } } },
  },
};
