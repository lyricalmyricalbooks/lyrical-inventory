// The BookNet file: ONIX 3.0, the book trade's format for telling shops and
// libraries what is for sale (BookNet Canada's BiblioShare reads it).
//
// Pure rules, tested in tests/onix.test.js against the file onix/onix_tool.py
// writes. The page is src/features/booknet.js.
//
// One record per title. A record holds only what the app's own book doesn't:
// the people, sizes, subjects, descriptions. Title, ISBN and CA$ price are
// EMPTY in a record when BookNet should follow the app's book; a value there
// means BookNet is told something different on purpose.

import { fromCents, toCents } from './cents.js';
import { isCanadian } from './link-details.js';

const NAMESPACE = 'http://ns.editeur.org/onix/3.0/reference';

const s = (v) => String(v ?? '').trim();
const fold = (v) => s(v).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const list = (v, sep = ';') => s(v).split(sep).map(s).filter(Boolean);

// ── Choices the editor offers ──────────────────────────────────────────────

/** How a title is sold. [PublishingStatus, ProductAvailability] is what BookNet is told. */
export const STATUS_CHOICES = Object.freeze([
  ['stock', 'Follow my stock count'],
  ['in-stock', 'Always in stock'],
  ['no-stock', 'Out of stock for now'],
  ['out-of-print', 'Out of print, no reprint'],
  ['forthcoming', 'Not published yet'],
]);
export const FORM_CHOICES = Object.freeze([['BC', 'Paperback'], ['BB', 'Hardcover'], ['BE', 'Spiral bound'], ['BF', 'Pamphlet or zine'], ['BZ', 'Other printed book']]);
export const ROLE_CHOICES = Object.freeze([
  ['A08', 'Photographer'], ['A01', 'Author'], ['B01', 'Editor'], ['B06', 'Translator'], ['A12', 'Illustrator'],
  ['A23', 'Foreword by'], ['A24', 'Introduction by'], ['A19', 'Afterword by'], ['A36', 'Cover designer'], ['C01', 'Compiled by'],
]);
export const LANGUAGE_CHOICES = Object.freeze([
  ['eng', 'English'], ['ita', 'Italian'], ['fre', 'French'], ['spa', 'Spanish'], ['ger', 'German'], ['por', 'Portuguese'],
]);
export const RETURN_CHOICES = Object.freeze([['N', 'No returns'], ['Y', 'Returns accepted'], ['C', 'Returns on conditions']]);

const EURO_COUNTRIES = ['AT', 'BE', 'CY', 'DE', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PT', 'SI', 'SK'];
const US_COUNTRIES = ['US', 'PR', 'VI'];
const IMAGE_FORMATS = { jpg: 'D502', jpeg: 'D502', png: 'D503', gif: 'D501', webp: 'D509', jp2: 'D506' };
const THEMA_QUALIFIER = { 1: '94', 2: '95', 3: '96', 4: '97', 5: '98', 6: '99' };

// ── Small readers ──────────────────────────────────────────────────────────

export const bareIsbn13 = (v) => s(v).replace(/[^\dXx]/g, '').toUpperCase();

/** An ISBN as a person writes it: the shop's own ones with their dashes, any other as digits. */
export function showIsbn(v) {
  const d = bareIsbn13(v);
  return /^97810691011\d{2}$/.test(d) ? `978-1-0691011-${d[11]}-${d[12]}` : d;
}

export function isbn13Valid(v) {
  const d = bareIsbn13(v);
  if (!/^97[89]\d{10}$/.test(d)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(d[i]) * (i % 2 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(d[12]);
}

/** A price as BookNet reads it ("43.00"), or '' when it isn't one. */
export function onixPrice(v) {
  const t = s(v).replace(',', '.');
  const n = Number(t);
  return t && Number.isFinite(n) && n > 0 ? fromCents(toCents(n)).toFixed(2) : '';
}

/** "2026-05", "2026-05-14" or "2026" → "202605"…, or null when it isn't a real date. */
export function onixDate(v) {
  const m = /^(\d{4})(?:[-/. ]?(\d{2})(?:[-/. ]?(\d{2}))?)?$/.exec(s(v));
  if (!m) return null;
  const [, y, mo, d] = m;
  if (mo && (Number(mo) < 1 || Number(mo) > 12)) return null;
  if (d && (Number(d) < 1 || Number(d) > new Date(Date.UTC(Number(y), Number(mo), 0)).getUTCDate())) return null;
  return y + (mo || '') + (d || '');
}

/** The stored date as the editor shows it: "202605" → "2026-05". */
export const showDate = (v) => s(v).replace(/^(\d{4})(\d{2})(\d{2})?$/, (_, y, m, d) => [y, m, d].filter(Boolean).join('-'));

/** 'Role|First names|Last name|Website|Country' separated by ';', as catalog.csv writes it. */
export function parsePeople(raw) {
  if (Array.isArray(raw)) return raw.filter((p) => p && (s(p.last) || s(p.first)));
  return list(raw).map((chunk) => {
    const [role, first, last, website, country] = chunk.split('|').map(s);
    return { role: role || 'A08', first: first || '', last: last || '', website: website || '', country: (country || '').toUpperCase() };
  }).filter((p) => p.last || p.first);
}

/** "Maria Luna Tucci" → one person: the last word is the name to sort by. */
export function personFromName(name) {
  const words = s(name).split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const at = words.length > 2 && /^(de|di|da|del|della|van|von|la|le|dos|du)$/i.test(words[words.length - 2]) ? -2 : -1;
  return { role: 'A08', first: words.slice(0, at).join(' '), last: words.slice(at).join(' '), website: '', country: '' };
}

const personName = (p) => `${s(p.first)} ${s(p.last)}`.trim();
const isUrl = (v) => { try { return /^https?:$/.test(new URL(s(v)).protocol); } catch { return false; } };

function imageFormat(url) {
  let path = '';
  try { path = decodeURIComponent(new URL(url).pathname); } catch { return ''; }
  return IMAGE_FORMATS[(/\.([a-z0-9]+)$/i.exec(path) || [])[1]?.toLowerCase()] || '';
}

// ── The starting details: onix/catalog.csv ─────────────────────────────────

const CSV_FIELDS = ['subtitle', 'title_prefix', 'contributor_statement', 'edition_number', 'edition_statement', 'languages', 'pages',
  'height_mm', 'width_mm', 'thickness_mm', 'weight_gr', 'pack_quantity', 'country_of_manufacture', 'bisac_main', 'bisac_other',
  'thema_main', 'thema_other', 'keywords', 'short_description', 'long_description', 'cover_image_url', 'book_url', 'sample_image_urls',
  'publication_date', 'sales_rights_countries', 'price_usd', 'price_eur', 'wholesale_discount_pct', 'returnable', 'product_form'];

// The app's built-in ids for titles whose name on the cover differs from the
// name used in the app. Only a hint: an ISBN or a matching title goes first.
const KNOWN_IDS = {
  'un-fantastico-altrove': 'altrove', 'the-hound': 'hound', 'archaeology-of-presence': 'archaeology',
  'sistema-non-autorizzato': 'sistema', 'lyricalmyrical-collections-1-collective-photobook': 'collective',
};

function startStatus(row) {
  if (s(row.publishing_status) === '07') return 'out-of-print';
  if (s(row.publishing_status) === '02') return 'forthcoming';
  return s(row.product_availability) === '31' ? 'no-stock' : 'stock';
}

/**
 * The first records, from the rows of catalog.csv and the app's own books.
 * A title, ISBN or CA$ price the app agrees with is left to the app (empty
 * here); one it disagrees with keeps BookNet's value, so nothing BookNet
 * already lists changes until the owner says which is right.
 */
export function startRecords(rows, books) {
  const records = rows.map((row) => {
    const id = s(row.record_reference).split('.').pop() || fold(row.title).replace(/ /g, '-');
    const rec = {
      id, bookId: '', record_reference: s(row.record_reference), status: startStatus(row),
      title: s(row.title), isbn13: bareIsbn13(row.isbn13), price_cad: onixPrice(row.price_cad), people: parsePeople(row.contributors),
      note: /TODO/i.test(s(row.notes)) ? '' : s(row.notes),
    };
    for (const f of CSV_FIELDS) if (s(row[f])) rec[f] = s(row[f]);
    if (/^(false|0|no)$/i.test(s(row.include_in_feed)) && rec.isbn13) rec.leaveOut = true;
    return rec;
  });
  const links = linkRecords(records, books);
  const byId = new Map(books.map((b) => [b.id, b]));
  return records.map((rec) => {
    const book = byId.get(links.get(rec.id));
    if (!book) return rec;
    const out = { ...rec, bookId: book.id };
    if (fold(book.title) === fold(rec.title)) out.title = '';
    if (rec.isbn13 && bareIsbn13(book.isbn) === rec.isbn13) out.isbn13 = '';
    if (bookPrice(book) && bookPrice(book) === rec.price_cad) out.price_cad = '';
    return out;
  });
}

/** The app book's list price when it is in Canadian dollars, else ''. */
export const bookPrice = (book) => (book && isCanadian(book.currency) ? onixPrice(book.listPrice) : '');

/**
 * Which app book each record is about: Map(record id → book id). The link the
 * owner's data already holds first, then the ISBN, then the title, then the
 * ids the app was built with. A book is never used twice.
 */
export function linkRecords(records, books) {
  const out = new Map();
  const free = new Map(books.map((b) => [b.id, b]));
  const pass = (find) => {
    for (const rec of records) {
      if (out.has(rec.id)) continue;
      const hit = find(rec, [...free.values()]);
      if (hit) { out.set(rec.id, hit.id); free.delete(hit.id); }
    }
  };
  pass((rec, left) => rec.bookId && left.find((b) => b.id === rec.bookId));
  pass((rec, left) => rec.isbn13 && left.find((b) => bareIsbn13(b.isbn) === rec.isbn13));
  pass((rec, left) => rec.title && left.find((b) => [rec.title, `${rec.title} ${s(rec.subtitle)}`].map(fold).includes(fold(b.title))));
  pass((rec, left) => rec.subtitle && left.find((b) => fold(b.title) === fold(rec.subtitle)));
  pass((rec, left) => KNOWN_IDS[rec.id] && left.find((b) => b.id === KNOWN_IDS[rec.id]));
  return out;
}

/** An empty record for a book BookNet hasn't been told about. */
export function newRecord(book, taken = new Set()) {
  const person = personFromName(book.author);
  return {
    id: taken.has(book.id) ? `book-${book.id}` : book.id, bookId: book.id, status: 'stock', title: '', isbn13: '', price_cad: '',
    people: person ? [person] : [], languages: 'eng', edition_number: '1',
    title_prefix: (/^(the|an?)\s/i.exec(s(book.title)) || [])[1] || '',
  };
}

// ── Reading one title: the record with the live book under it ──────────────

/**
 * What BookNet is told about stock. `count` is the copies on hand, or null
 * when the app can't tell (no print run, book not loaded, not in the app).
 */
export function availability(status, count) {
  if (status === 'out-of-print') return { publishing: '07', code: '51', label: 'Out of print' };
  if (status === 'forthcoming') return { publishing: '02', code: '10', label: 'Not published yet' };
  if (status === 'no-stock') return { publishing: '04', code: '31', label: 'Out of stock' };
  if (status === 'in-stock') return { publishing: '04', code: '21', label: 'In stock' };
  if (count === null) return { publishing: '04', code: '20', label: 'Available' };
  return count > 0 ? { publishing: '04', code: '21', label: 'In stock' } : { publishing: '04', code: '31', label: 'Out of stock' };
}

/** The values the file is built from: the record, with the app's title, ISBN and price wherever it leaves them to the app. */
export function resolveTitle(record, book, count) {
  return {
    ...record,
    title: s(record.title) || s(book?.title),
    isbn13: bareIsbn13(record.isbn13) || bareIsbn13(book?.isbn),
    price_cad: onixPrice(record.price_cad) || bookPrice(book),
    people: parsePeople(record.people),
    availability: availability(record.status || 'stock', count),
  };
}

const POSITIVE = /^\d+(\.\d+)?$/;
const NUMBER_FIELDS = [['height_mm', 'Height'], ['width_mm', 'Width'], ['thickness_mm', 'Thickness'], ['weight_gr', 'Weight']];
const BISAC = /^[A-Z]{3}\d{6}$/;
const THEMA_SUBJECT = /^[A-Z][A-Z0-9]*(-[A-Z0-9]+)*$/;
const THEMA_ANY = /^([A-Z]|[1-6])[A-Z0-9]*(-[A-Z0-9]+)*$/;

/**
 * What is wrong or missing, in plain words: `blocks` keep the title out of the
 * file (BookNet would refuse it or list it wrongly), `tips` don't.
 * Each is { field, text }; the text reads after the title: "It has no ISBN yet."
 */
export function checkTitle(t, { book = null, usedIsbns = new Map() } = {}) {
  const blocks = [];
  const tips = [];
  const block = (field, text) => blocks.push({ field, text });
  const tip = (field, text) => tips.push({ field, text });

  if (!t.title) block('title', 'It has no title.');
  if (!t.isbn13) block('isbn13', 'It has no ISBN yet. You can get one free from Library and Archives Canada.');
  else if (!isbn13Valid(t.isbn13)) block('isbn13', `Its ISBN, ${t.isbn13}, has a typo or a missing digit.`);
  else if (usedIsbns.has(t.isbn13)) block('isbn13', `Its ISBN is already used by ${usedIsbns.get(t.isbn13)}.`);
  if (!FORM_CHOICES.some(([code]) => code === t.product_form)) block('product_form', 'It needs a format: paperback, hardcover or other.');
  if (!onixDate(t.publication_date)) block('publication_date', s(t.publication_date) ? 'Its publication date isn’t a real date.' : 'It needs a publication date.');
  if (!t.price_cad) {
    block('price_cad', book && !isCanadian(book.currency) ? `It needs a price in Canadian dollars, because the app has it in ${s(book.currency)}.` : 'It needs a price in Canadian dollars.');
  }
  if (!t.people.length && !s(t.contributor_statement)) block('people', 'It needs at least one person: the photographer, author or editor.');
  if (t.people.some((p) => !s(p.last))) block('people', 'Someone in its list of people has no last name.');
  if (t.people.some((p) => s(p.website) && !isUrl(p.website))) block('people', 'A person’s website isn’t a full web address.');

  for (const [field, name] of NUMBER_FIELDS) if (s(t[field]) && !(POSITIVE.test(s(t[field])) && Number(t[field]) > 0)) block(field, `${name} should be a number above zero.`);
  for (const [field, name] of [['pages', 'Page count'], ['pack_quantity', 'Pack quantity'], ['edition_number', 'Edition number']]) {
    if (s(t[field]) && !/^[1-9]\d*$/.test(s(t[field]))) block(field, `${name} should be a whole number.`);
  }
  for (const [field, name] of [['price_usd', 'US price'], ['price_eur', 'Euro price']]) if (s(t[field]) && !onixPrice(t[field])) block(field, `${name} should be a number above zero.`);
  if (s(t.wholesale_discount_pct) && !(POSITIVE.test(s(t.wholesale_discount_pct)) && Number(t.wholesale_discount_pct) <= 100)) block('wholesale_discount_pct', 'Trade discount should be between 0 and 100.');
  if (s(t.short_description).length > 350) block('short_description', `The short description is ${s(t.short_description).length} characters; BookNet takes up to 350.`);
  if ([s(t.bisac_main), ...list(t.bisac_other)].filter(Boolean).some((c) => !BISAC.test(c))) block('bisac_main', 'A BISAC subject code should be three letters and six digits, like PHO011030.');
  if ((s(t.thema_main) && !THEMA_SUBJECT.test(s(t.thema_main))) || list(t.thema_other).some((c) => !THEMA_ANY.test(c))) block('thema_main', 'A Thema subject code doesn’t look right.');
  for (const [field, name] of [['cover_image_url', 'cover picture'], ['book_url', 'book page']]) if (s(t[field]) && !isUrl(t[field])) block(field, `The ${name} link isn’t a full web address.`);
  if (list(t.sample_image_urls).some((u) => !isUrl(u))) block('sample_image_urls', 'An inside picture link isn’t a full web address.');
  if (territory(t.sales_rights_countries).some((c) => !/^[A-Z]{2}$/.test(c))) block('sales_rights_countries', 'Where it can be sold should be WORLD or two-letter country codes.');

  const gone = NUMBER_FIELDS.filter(([field]) => !s(t[field])).map(([, name]) => name.toLowerCase());
  if (gone.length) tip(NUMBER_FIELDS.find(([field]) => !s(t[field]))[0], `Missing ${gone.join(', ')}`);
  if (!s(t.pages)) tip('pages', 'Missing page count');
  if (!s(t.long_description)) tip('long_description', 'Missing description');
  if (!s(t.cover_image_url)) tip('cover_image_url', 'Missing cover picture');
  if (!s(t.bisac_main)) tip('bisac_main', 'Missing BISAC subject');
  if (!s(t.thema_main)) tip('thema_main', 'Missing Thema subject');
  return { blocks, tips };
}

/** How a typed value is kept, for the details that have one way of being written. */
export const TIDY = Object.freeze({ isbn13: bareIsbn13, publication_date: onixDate, price_cad: onixPrice, price_usd: onixPrice, price_eur: onixPrice });

/**
 * Where the app and BookNet's details disagree, for the owner to settle.
 * Each: { field, booknet, app, sig, kept }. `kept` is true once the owner said
 * to leave it, until either side changes.
 */
export function titleDifferences(record, book, count, publisherName = '') {
  if (!book) return [];
  const out = [];
  const add = (field, booknet, app) => {
    const sig = JSON.stringify([booknet, app]);
    out.push({ field, booknet, app, sig, kept: record.kept?.[field] === sig });
  };
  if (s(record.title) && s(book.title) && fold(record.title) !== fold(book.title)) add('title', s(record.title), s(book.title));
  const isbn = bareIsbn13(book.isbn);
  if (record.isbn13 && isbn !== record.isbn13) add('isbn13', record.isbn13, isbn);
  if (onixPrice(record.price_cad) && bookPrice(book) && onixPrice(record.price_cad) !== bookPrice(book)) add('price_cad', onixPrice(record.price_cad), bookPrice(book));
  const names = parsePeople(record.people).map(personName);
  if (names.length && s(book.author) && fold(book.author) !== fold(publisherName)
    && !names.some((n) => ` ${fold(book.author)} `.includes(` ${fold(n)} `))) add('people', names[0], s(book.author));
  if (record.status === 'out-of-print' && count > 0) add('status', 'Out of print', String(count));
  return out;
}

/**
 * Every title the file could carry, read against the live books.
 * `countFor(book)` answers the copies on hand, or null when unknown.
 * Entries keep the records' order; books BookNet hasn't been told about follow.
 */
export function readTitles({ records, books, countFor, publisherName = '' }) {
  const links = linkRecords(records, books);
  const byId = new Map(books.map((b) => [b.id, b]));
  const taken = new Set(records.map((r) => r.id));
  const linked = new Set(links.values());
  const all = [
    ...records.map((record) => ({ record, book: byId.get(links.get(record.id)) || null, isNew: false })),
    ...books.filter((b) => !linked.has(b.id)).map((book) => ({ record: newRecord(book, taken), book, isNew: true })),
  ];
  const usedIsbns = new Map();
  return all.map(({ record, book, isNew }) => {
    const count = book ? countFor(book) : null;
    const title = resolveTitle(record, book, count);
    const { blocks, tips } = checkTitle(title, { book, usedIsbns });
    const included = !record.leaveOut && !blocks.length;
    if (included) usedIsbns.set(title.isbn13, title.title);
    return { id: record.id, record, book, isNew, count, title, blocks, tips, included, diffs: titleDifferences(record, book, count, publisherName) };
  });
}

// ── Writing the file ───────────────────────────────────────────────────────

// Characters XML 1.0 can't carry at all (a stray control character pasted from
// a PDF would make BookNet refuse the whole file).
const NOT_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const xmlText = (v) => String(v).replace(NOT_XML, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** An element: el('Tag', 'text'), el('Tag', [children]) or el('Tag') for an empty one. */
const el = (tag, content = null, attrs = '') => ({ tag, content, attrs });

function print(node, depth, out) {
  const pad = '  '.repeat(depth);
  const open = `${pad}<${node.tag}${node.attrs}`;
  if (node.content === null) out.push(`${open} />`);
  else if (Array.isArray(node.content)) {
    out.push(`${open}>`);
    for (const child of node.content) if (child) print(child, depth + 1, out);
    out.push(`${pad}</${node.tag}>`);
  } else out.push(`${open}>${xmlText(node.content)}</${node.tag}>`);
}

const territory = (v) => s(v).toUpperCase().split(/[\s,;]+/).filter((c) => c && c !== 'WORLD');
const website = (role, link) => el('Website', [el('WebsiteRole', role), el('WebsiteLink', link)]);
const measure = (type, value, unit) => el('Measure', [el('MeasureType', type), el('Measurement', value), el('MeasureUnitCode', unit)]);
const subject = (scheme, code, main = false) => el('Subject', [main && el('MainSubject'), el('SubjectSchemeIdentifier', scheme), el('SubjectCode', code)]);

function picture(contentType, url) {
  const format = imageFormat(url);
  return el('SupportingResource', [
    el('ResourceContentType', contentType), el('ContentAudience', '00'), el('ResourceMode', '03'),
    el('ResourceVersion', [
      el('ResourceForm', '02'),
      format && el('ResourceVersionFeature', [el('ResourceVersionFeatureType', '01'), el('FeatureValue', format)]),
      el('ResourceLink', url),
    ]),
  ]);
}

function titleElement(t) {
  const prefix = s(t.title_prefix);
  const split = prefix && t.title.toLowerCase().startsWith(`${prefix.toLowerCase()} `);
  return el('TitleElement', [
    el('TitleElementLevel', '01'),
    split ? el('TitlePrefix', prefix) : el('NoPrefix'),
    el('TitleWithoutPrefix', split ? t.title.slice(prefix.length + 1).trim() : t.title),
    s(t.subtitle) && el('Subtitle', s(t.subtitle)),
  ]);
}

function people(t) {
  const statement = s(t.contributor_statement);
  if (!t.people.length) {
    return [el('Contributor', [el('SequenceNumber', '1'), el('ContributorRole', 'A08'), el('UnnamedPersons', '04')]), el('ContributorStatement', statement)];
  }
  return [
    ...t.people.map((p, i) => el('Contributor', [
      el('SequenceNumber', String(i + 1)), el('ContributorRole', p.role),
      el('PersonName', personName(p)), el('PersonNameInverted', s(p.first) ? `${s(p.last)}, ${s(p.first)}` : s(p.last)),
      s(p.first) && el('NamesBeforeKey', s(p.first)), el('KeyNames', s(p.last)),
      s(p.website) && website('06', s(p.website)),
      s(p.country) && el('ContributorPlace', [el('ContributorPlaceRelator', '08'), el('CountryCode', s(p.country))]),
    ])),
    statement && el('ContributorStatement', statement),
  ];
}

function descriptiveDetail(t) {
  const mm = [['01', t.height_mm], ['02', t.width_mm], ['03', t.thickness_mm]].filter(([, v]) => s(v));
  return el('DescriptiveDetail', [
    el('ProductComposition', '00'), el('ProductForm', t.product_form),
    ...mm.flatMap(([type, v]) => [measure(type, s(v), 'mm'), measure(type, (Number(v) / 25.4).toFixed(2), 'in')]),
    ...(s(t.weight_gr) ? [measure('08', s(t.weight_gr), 'gr'), measure('08', (Number(t.weight_gr) / 28.3495).toFixed(1), 'oz')] : []),
    s(t.country_of_manufacture) && el('CountryOfManufacture', s(t.country_of_manufacture).toUpperCase()),
    el('TitleDetail', [el('TitleType', '01'), titleElement(t)]),
    ...people(t),
    s(t.edition_number) && el('EditionNumber', s(t.edition_number)),
    s(t.edition_statement) && el('EditionStatement', s(t.edition_statement)),
    ...(list(t.languages).length ? list(t.languages) : ['eng']).map((code) => el('Language', [el('LanguageRole', '01'), el('LanguageCode', code.toLowerCase())])),
    s(t.pages) && el('Extent', [el('ExtentType', '11'), el('ExtentValue', s(t.pages)), el('ExtentUnit', '03')]),
    s(t.bisac_main) && subject('10', s(t.bisac_main), true),
    ...list(t.bisac_other).map((code) => subject('10', code)),
    s(t.thema_main) && subject('93', s(t.thema_main), true),
    ...list(t.thema_other).map((code) => subject(THEMA_QUALIFIER[code[0]] || '93', code)),
    s(t.keywords) && el('Subject', [el('SubjectSchemeIdentifier', '20'), el('SubjectHeadingText', s(t.keywords))]),
    el('Audience', [el('AudienceCodeType', '01'), el('AudienceCodeValue', '01')]),
  ]);
}

function collateralDetail(t) {
  const words = (type, v) => s(v) && el('TextContent', [el('TextType', type), el('ContentAudience', '00'), el('Text', s(v))]);
  const parts = [
    words('02', t.short_description), words('03', t.long_description),
    s(t.cover_image_url) && picture('01', s(t.cover_image_url)),
    ...list(t.sample_image_urls).map((url) => picture('15', url)),
  ].filter(Boolean);
  return parts.length ? el('CollateralDetail', parts) : null;
}

function publishingDetail(t, publisher) {
  const only = territory(t.sales_rights_countries).join(' ');
  const date = onixDate(t.publication_date);
  const world = el('RegionsIncluded', 'WORLD');
  return el('PublishingDetail', [
    el('Imprint', [el('ImprintName', publisher.imprint_name)]),
    el('Publisher', [el('PublishingRole', '01'), el('PublisherName', publisher.publisher_name), website('01', publisher.website), s(t.book_url) && website('02', s(t.book_url))]),
    el('CityOfPublication', publisher.city_of_publication), el('CountryOfPublication', publisher.country_of_publication),
    el('PublishingStatus', t.availability.publishing),
    el('PublishingDate', [el('PublishingDateRole', '01'), el('Date', date, ` dateformat="${{ 8: '00', 6: '01', 4: '05' }[date.length]}"`)]),
    el('SalesRights', [el('SalesRightsType', '01'), el('Territory', [only ? el('CountriesIncluded', only) : world])]),
    only && el('SalesRights', [el('SalesRightsType', '03'), el('Territory', [world, el('CountriesExcluded', only)])]),
  ]);
}

function prices(t, publisher) {
  const discount = s(t.wholesale_discount_pct) || s(publisher.default_wholesale_discount_pct);
  const price = (amount, currency, place = null) => el('Price', [
    el('PriceType', publisher.default_price_type), discount && el('Discount', [el('DiscountPercent', discount)]),
    el('PriceStatus', '02'), el('PriceAmount', amount), el('CurrencyCode', currency), place && el('Territory', place),
  ]);
  const usd = onixPrice(t.price_usd);
  const eur = onixPrice(t.price_eur);
  if (!usd && !eur) return [price(t.price_cad, 'CAD')];
  // One clear currency per place, and Canadian dollars everywhere else.
  const elsewhere = ['CA', ...(usd ? US_COUNTRIES : []), ...(eur ? EURO_COUNTRIES : [])].sort().join(' ');
  return [
    price(t.price_cad, 'CAD', [el('CountriesIncluded', 'CA')]),
    usd && price(usd, 'USD', [el('CountriesIncluded', US_COUNTRIES.join(' '))]),
    eur && price(eur, 'EUR', [el('CountriesIncluded', EURO_COUNTRIES.join(' '))]),
    price(t.price_cad, 'CAD', [el('RegionsIncluded', 'WORLD'), el('CountriesExcluded', elsewhere)]),
  ];
}

function productSupply(t, publisher) {
  const only = territory(t.sales_rights_countries).join(' ');
  return el('ProductSupply', [
    el('Market', [el('Territory', [only ? el('CountriesIncluded', only) : el('RegionsIncluded', 'WORLD')])]),
    el('MarketPublishingDetail', [el('MarketPublishingStatus', t.availability.publishing)]),
    el('SupplyDetail', [
      el('Supplier', [el('SupplierRole', publisher.supplier_role), el('SupplierName', publisher.supplier_name), el('EmailAddress', publisher.email), website('01', publisher.website)]),
      el('ReturnsConditions', [el('ReturnsCodeType', publisher.default_returns_code_type), el('ReturnsCode', s(t.returnable) || publisher.default_returns_code)]),
      el('ProductAvailability', t.availability.code),
      el('PackQuantity', s(t.pack_quantity) || '1'),
      ...prices(t, publisher),
    ]),
  ]);
}

/** The name BookNet knows a title by. It must never change once sent, so it comes from the record, never the title. */
export const recordReference = (record, publisher) => s(record.record_reference) || `${publisher.record_reference_prefix}.${record.id}`;

function productXml(t, publisher) {
  const out = [];
  print(el('Product', [
    el('RecordReference', recordReference(t, publisher)), el('NotificationType', '03'), el('RecordSourceType', '01'), el('RecordSourceName', publisher.publisher_name),
    ...['03', '15'].map((type) => el('ProductIdentifier', [el('ProductIDType', type), el('IDValue', t.isbn13)])),
    descriptiveDetail(t), collateralDetail(t), publishingDetail(t, publisher), productSupply(t, publisher),
  ]), 1, out);
  return out.join('\n');
}

/**
 * The whole file. `titles` are readTitles() entries that are `included`.
 * Returns { xml, prints } where prints is { RecordReference: fingerprint },
 * kept after a download so the page can say what has changed since.
 */
export function buildOnix({ titles, publisher, number, sentAt }) {
  const header = [];
  print(el('Header', [
    el('Sender', [el('SenderName', publisher.sender_name), el('ContactName', publisher.contact_name), el('EmailAddress', publisher.email)]),
    el('MessageNumber', String(number)), el('SentDateTime', sentAt.toISOString().replace(/[-:]|\.\d+/g, '')),
    el('DefaultLanguageOfText', 'eng'), el('DefaultPriceType', publisher.default_price_type), el('DefaultCurrencyCode', publisher.default_currency),
  ]), 1, header);
  const products = titles.map((entry) => productXml(entry.title, publisher));
  return {
    xml: [`<?xml version='1.0' encoding='UTF-8'?>`, `<ONIXMessage release="3.0" xmlns="${NAMESPACE}">`, ...header, ...products, '</ONIXMessage>'].join('\n'),
    prints: Object.fromEntries(titles.map((entry, i) => [recordReference(entry.record, publisher), fingerprint(products[i])])),
  };
}

/** A short fingerprint of a text (cyrb53), only ever compared with another one. */
function fingerprint(text) {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** What the next file would change: { added, changed, gone } lists of RecordReferences, or null before any download. */
export function changesSince(lastPrints, prints) {
  if (!lastPrints) return null;
  return {
    added: Object.keys(prints).filter((ref) => !(ref in lastPrints)),
    changed: Object.keys(prints).filter((ref) => ref in lastPrints && lastPrints[ref] !== prints[ref]),
    gone: Object.keys(lastPrints).filter((ref) => !(ref in prints)),
  };
}

/**
 * The file's name, in the pattern BookNet asked for and never used twice:
 * lyricalmyricalbooks_delta_20261222_182648.xml, in the shop's own time.
 */
export function onixFileName(at, previous = '') {
  const name = (when) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(when).map((x) => [x.type, x.value]));
    return `lyricalmyricalbooks_delta_${p.year}${p.month}${p.day}_${p.hour}${p.minute}${p.second}.xml`;
  };
  const first = name(at);
  return first === previous ? name(new Date(at.getTime() + 1000)) : first;
}
