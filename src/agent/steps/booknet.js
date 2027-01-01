// What bookshops and libraries read about the books: the BookNet file and the details in it, for the helper. The rules are
// the page's own (lib/onix.js). Pure; booknet-saves.js does what was pressed.
import { FORM_CHOICES, LANGUAGE_CHOICES, RETURN_CHOICES, ROLE_CHOICES, STATUS_CHOICES, TIDY, checkTitle, parsePeople, resolveTitle, showDate, showIsbn } from '../../lib/onix.js';
import { text, words } from '../change-words.js';
import { BACK, S, STOP, letter, plural, sign, some } from './frame.js';

/** Every detail the page can change, as it is called there. `people` is given as people. */
export const DETAILS = {
  status: 'Availability', product_form: 'Format', publication_date: 'Publication date', price_cad: 'Price in CA$', isbn13: 'ISBN', leaveOut: 'Leave this book out of the BookNet file',
  title: 'Title', subtitle: 'Subtitle', title_prefix: 'Opening article', people: 'People', contributor_statement: 'Credit line',
  height_mm: 'Height in mm', width_mm: 'Width in mm', thickness_mm: 'Thickness in mm', weight_gr: 'Weight in grams', pages: 'Pages', country_of_manufacture: 'Printed in',
  edition_number: 'Edition number', edition_statement: 'Edition note', languages: 'Languages',
  short_description: 'Short description', long_description: 'Full description', keywords: 'Search words',
  bisac_main: 'Main BISAC', bisac_other: 'Other BISAC', thema_main: 'Main Thema', thema_other: 'Other Thema',
  cover_image_url: 'Cover picture link', book_url: 'Page on your website', sample_image_urls: 'Inside picture links',
  wholesale_discount_pct: 'Shop discount, %', returnable: 'Returns', price_usd: 'Price in US$', price_eur: 'Price in €', pack_quantity: 'Pack quantity', sales_rights_countries: 'Sold in',
};
const CHOICES = { status: STATUS_CHOICES, product_form: FORM_CHOICES, returnable: RETURN_CHOICES };
const FROM_APP = ['title', 'price_cad', 'isbn13'];
const ASK = 'Which book is it?';
const named = (e) => words(e.title.title, 90) || 'Untitled book';
const pick = (choices, v) => choices.find(([code, label]) => [code, label].some((x) => x.toLowerCase() === String(v).trim().toLowerCase()))?.[0];
const people = (list) => some(parsePeople(list).map((p) => `${p.first} ${p.last}`.trim()), 6);

/** A detail as the owner reads it. */
function told(field, v) {
  if (field === 'leaveOut') return v ? 'yes' : 'no';
  if (field === 'people') return people(v) || 'nobody';
  if (!v) return FROM_APP.includes(field) ? 'the same as the app' : field === 'returnable' ? 'your usual' : 'nothing';
  if (field === 'publication_date') return showDate(v);
  if (field === 'isbn13') return showIsbn(v);
  if (field === 'languages') return some(String(v).split(';').map((c) => LANGUAGE_CHOICES.find(([code]) => code === c)?.[1] || c));
  return text(CHOICES[field]?.find(([code]) => code === v)?.[1] || v, 160);
}

/** One detail from the AI the way the page keeps it: `{ value }`, or why not. */
function tidied(field, raw) {
  const v = letter(raw);
  if (field === 'leaveOut') return /^(yes|true)$/i.test(v) ? { value: true } : /^(no|false)$/i.test(v) ? { value: false } : { why: 'leaveOut is yes or no.' };
  if (!v) return field === 'status' ? { why: 'How is it sold?' } : { value: '' };
  if (CHOICES[field]) { const code = pick(CHOICES[field], v); return code ? { value: code } : { why: `${DETAILS[field]} is one of: ${CHOICES[field].map(([, label]) => label).join(', ')}.` }; }
  if (field === 'languages') return { value: v.split(/[;,]+/).map((l) => l.trim()).filter(Boolean).map((l) => pick(LANGUAGE_CHOICES, l) || l.toLowerCase()).join(';') };
  return { value: TIDY[field]?.(v) || v };
}

/** Everyone credited, keeping what was already known about somebody who stays. */
function credited(list, was) {
  const before = new Map(parsePeople(was).map((p) => [`${p.first} ${p.last}`.trim().toLowerCase(), p]));
  return list.slice(0, 20).map((p) => {
    const one = { first: text(p?.first, 80), last: text(p?.last, 80) };
    const old = before.get(`${one.first} ${one.last}`.trim().toLowerCase());
    return { role: (p?.role && pick(ROLE_CHOICES, p.role)) || old?.role || 'A08', ...one, website: text(p?.website, 300) || old?.website || '', country: old?.country || '' };
  });
}

/** What the page would refuse about these details, and what is still missing after them. */
function checked(e, patch, facts) {
  const usedIsbns = new Map(facts.entries.filter((x) => x.included && x.id !== e.id).map((x) => [x.title.isbn13, x.title.title]));
  const { blocks } = checkTitle(resolveTitle({ ...e.record, ...patch }, e.book, e.count), { book: e.book, usedIsbns });
  return { wrong: blocks.find((b) => Object.hasOwn(patch, b.field) && patch[b.field]?.length), missing: blocks };
}
/** @type {(e: Record<string, any>, f: string) => any} */
const valueNow = (e, f) => (f === 'people' ? parsePeople(e.record.people) : f === 'leaveOut' ? !!e.record.leaveOut : String(e.record[f] ?? '').trim());
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const open = (e) => e.diffs.filter((d) => !d.kept);
const WHAT = { title: 'the title', price_cad: 'the price', isbn13: 'the ISBN', people: 'the names', status: 'whether it is still sold' };
const side = (d, v) => (d.field === 'price_cad' ? `CA$ ${v}` : d.field === 'isbn13' ? showIsbn(v) || 'none' : words(v, 120));

const kinds = {
  booknet_title: {
    fields: ['title'], about: 'booknet_title (what BookNet, which bookshops and libraries read, is told about a book: its details, what is missing and where it and the app disagree)',
    records: (f) => f.entries.map((e) => ({ id: `booknet_title::${e.id}`, bookId: e.book?.id || '', rec: { title: named(e), e } })),
    seen: (id, { title, e }) => ({
      id, title, inTheFile: e.included, ...(e.record.leaveOut ? { leftOut: 'the owner chose to' } : e.blocks.length ? { leftOut: e.blocks.map((b) => b.text).join(' ') } : {}),
      ...(e.tips.length ? { couldAdd: e.tips.map((t) => t.text) } : {}), ...(open(e).length ? { disagree: open(e).map((d) => ({ field: d.field, booknet: side(d, d.booknet), app: side(d, d.app) })) } : {}),
      details: Object.fromEntries(Object.keys(DETAILS).filter((f) => f !== 'leaveOut' && valueNow(e, f).length).map((f) => [f, text(told(f, valueNow(e, f)), 90)])),
    }),
  },
};

const steps = {
  booknet_file: {
    plan(_r, _ctx, f) {
      const ready = f.entries.filter((e) => e.included);
      const out = f.entries.filter((e) => !e.included && !e.record.leaveOut);
      const checks = f.entries.filter((e) => e.included && open(e).length);
      if (!ready.length) return STOP('No book has everything BookNet needs yet.');
      return {
        button: 'Download BookNet file', title: 'The file for bookshops and libraries', summary: `BookNet file no. ${f.number} made with ${plural(ready.length, 'book')}`,
        says: [
          { label: 'In the file', text: plural(ready.length, 'book') },
          { label: 'Since the last one', text: f.changed === null ? 'This is the first from the app' : f.changed ? `${plural(f.changed, 'book')} changed` : 'Nothing has changed' },
          ...(out.length ? [{ label: 'Left out, to fix', text: some(out.map((e) => `${named(e)} (${DETAILS[e.blocks[0].field]})`), 5) }] : []),
          ...(checks.length ? [{ label: 'Still to check', text: some(checks.map(named), 5) }] : []),
        ],
        warn: checks.length ? 'Where BookNet and the app disagree, the file keeps what BookNet has.' : '', state: sign([f.number, ready.map((e) => e.id)]), back: 'It is saved on this device. You send it to BookNet yourself, in FileZilla.',
      };
    },
  },
  booknet_details: {
    about: 'booknet_title', ask: ASK, fromGiven: true,
    read(press, args, _ctx, f) {
      const e = f.entries.find((x) => `booknet_title::${x.id}` === press.id);
      const set = {};
      for (const d of Array.isArray(args.details) ? args.details.slice(0, 40) : []) {
        if (!Object.hasOwn(DETAILS, d?.field) || d.field === 'people') return d?.field === 'people' ? 'Give the names in people, everyone who should be credited.' : 'There is no such detail.';
        const { value, why } = tidied(d.field, d.value);
        if (why) return why;
        set[d.field] = value;
      }
      if (Array.isArray(args.people) && args.people.length) set.people = credited(args.people, e.record.people);
      press.set = Object.fromEntries(Object.entries(set).filter(([k, v]) => !same(v, valueNow(e, k))));
      if (!Object.keys(press.set).length) return Object.keys(set).length ? 'BookNet is told that already.' : 'What should change?';
      return checked(e, press.set, f).wrong?.text || '';
    },
    plan(r, _ctx, f, [{ rec: { e } }]) {
      const fields = Object.keys(r.set);
      const { wrong, missing } = checked(e, r.set, f);
      if (wrong) return STOP(wrong.text);
      const leaves = r.set.leaveOut ?? !!e.record.leaveOut;
      return {
        button: `Change ${fields.length === 1 && fields[0] !== 'leaveOut' ? DETAILS[fields[0]].replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase()) : plural(fields.length, 'detail')} for ${named(e)}`, title: 'What BookNet is told about a book', summary: `BookNet details changed for “${named(e)}”`,
        says: fields.map((k) => ({ label: DETAILS[k], text: `${told(k, valueNow(e, k))} becomes ${told(k, r.set[k])}` })),
        warn: leaves ? (r.set.leaveOut ? 'BookNet stops hearing about this book from your next file.' : 'You chose to leave this book out of the file.') : missing.length ? `It stays out of the file for now. ${missing.map((b) => b.text).join(' ')}` : '',
        state: sign(fields.map((k) => valueNow(e, k))), back: `It goes into your next BookNet file. The book in the app stays as it is. ${BACK}`,
      };
    },
  },
  booknet_settle: {
    about: 'booknet_title', ask: ASK,
    read(press, args, _ctx, f) {
      const e = f.entries.find((x) => `booknet_title::${x.id}` === press.id);
      const d = open(e).find((x) => x.field === args.field) || (!args.field && open(e).length === 1 ? open(e)[0] : null);
      if (!d) return open(e).length ? `They disagree about ${some(open(e).map((x) => WHAT[x.field]))}. Which one? Give it as field: ${open(e).map((x) => x.field).join(', ')}.` : 'BookNet and the app agree about that book.';
      if (!['app', 'booknet', 'keep'].includes(args.use)) return 'Which one is right: the app, BookNet, or keep both as they are?';
      if (args.use === 'app' && !(FROM_APP.includes(d.field) && d.app)) return `The app can’t settle ${WHAT[d.field]} by itself. Ask the owner what it should be, and change it with booknet_details.`;
      Object.assign(press, { field: d.field, use: args.use === 'booknet' && d.field === 'isbn13' && !d.app ? 'toApp' : args.use === 'booknet' ? 'keep' : args.use });
      return '';
    },
    plan(r, _ctx, _f, [{ rec: { e } }]) {
      const d = open(e).find((x) => x.field === r.field);
      if (!d) return STOP('BookNet and the app agree about that now.');
      const [button, warn] = {
        app: [`Use the app’s ${WHAT[d.field].slice(4)}`, 'From your next file BookNet follows the app for this.'],
        keep: ['Keep both as they are', 'You are not asked again unless one of them changes.'],
        toApp: [`Add the ISBN to ${named(e)}`, 'The book in the app gets this ISBN.'],
      }[r.use];
      return { button, title: named(e), summary: `“${named(e)}”: ${r.use === 'app' ? `BookNet now follows the app for ${WHAT[d.field]}` : r.use === 'toApp' ? 'its ISBN added to the app' : `${WHAT[d.field]} kept as it is in both`}`, says: [{ label: 'BookNet has', text: side(d, d.booknet) }, { label: 'The app has', text: side(d, d.app) }], warn, state: sign(d.sig), back: BACK };
    },
  },
};

export const booknet = {
  name: 'booknet', opening: 'Your BookNet details could not be opened yet. Check your connection and try again in a moment.', kinds, steps,
  tool: {
    name: 'booknetStep',
    description: `One step with BookNet, the list bookshops and libraries order from, on a card with one button only the owner presses. do: booknet_file (makes the file to upload; needs nothing else). For the other two, find the book first with lookUpRecords (kind booknet_title) and use its id. booknet_details (id; details: each a field and its new value, empty to follow the app or clear it; people: everyone who should be credited, not only the new one) changes what BookNet is told, never the book in the app. booknet_settle (id, field, use: app, booknet or keep both) when they disagree and the owner said which is right. Never make up a subject code, a size, a date or an ISBN: ask. status is one of ${STATUS_CHOICES.map(([, l]) => l).join('; ')}. product_form is one of ${FORM_CHOICES.map(([, l]) => l).join('; ')}. leaveOut is yes or no.`,
    parameters: {
      type: 'OBJECT', required: ['do'],
      properties: {
        do: { type: 'STRING', enum: Object.keys(steps) }, id: S,
        details: { type: 'ARRAY', items: { type: 'OBJECT', required: ['field', 'value'], properties: { field: { type: 'STRING', enum: Object.keys(DETAILS).filter((f) => f !== 'people') }, value: S } } },
        people: { type: 'ARRAY', items: { type: 'OBJECT', properties: { role: { ...S, description: ROLE_CHOICES.map(([, l]) => l).join(', ') }, first: S, last: S, website: S } } },
        field: { type: 'STRING', enum: Object.keys(WHAT) }, use: { type: 'STRING', enum: ['app', 'booknet', 'keep'] },
      },
    },
  },
};
