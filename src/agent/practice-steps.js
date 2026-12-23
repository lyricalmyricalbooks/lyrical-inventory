// The practice's part about the small steps (steps/*.js): what each area holds in the made-up shop, and what the owner
// might ask of it. `args` is what the tool would have to be given; `button` what must come out of it.
import { newPlan } from '../lib/fair-plan.js';
import { readTitles } from '../lib/onix.js';
import { readerId } from './steps/readers.js';

const artist = (id, name, over = {}) => ({ id, name, email: `${name.split(' ')[0].toLowerCase()}@example.com`, photos: [], selectionSent: true, creditReceived: true, cmykSent: true, gmailThreadId: `t-${id}`, createdAt: '2026-05-02', ...over });
const RIVERS = { id: 'rivers', title: 'Rivers', createdAt: '2026-05-01', inbox: [], outbox: [], contributors: [artist('a1', 'Mira Vale'), artist('a2', 'Tomas Reed')] };
const reader = (name, email, over = {}) => ({ name, email, orders: 1, units: 1, books: ['Night Walks'], spend: { CAD: 45 }, last: '2026-05-12', listed: true, out: false, removed: false, ...over });
const parcel = (bookId, num, date, over = {}) => ({ id: `parcel:${bookId}:id:h${num}`, bookId, rec: { id: `h${num}`, num: String(num), date, qty: 1, chan: 'Website', shipCountry: 'CA', shipped: false, pickup: false, waitingHidden: false, addressCheck: '', fixes: [], hidden: '', labelled: false, ...over } });
const each = (kind, list) => list.map((rec) => ({ id: `${kind}::${rec.id}`, bookId: '', rec }));
const mailer = (id) => ({ id, scope: 'business', date: '2026-06-11', desc: 'Padded mailers', amount: 48.5, currency: 'CAD' });
const DOUBLE = { id: 'pair-b5-b6', kind: 'double', level: 'high', title: 'Padded mailers may be in your books twice', detail: 'Both look like one $48.50 payment: same day, same amount.', shop: { key: 'padded mailers', name: 'Padded mailers' }, rows: [mailer('b5'), mailer('b6')], keep: mailer('b5'), drop: mailer('b6'), canFold: false, canRemove: true };
const none = () => [];
const OTTAWA = newPlan({ id: 'f1', name: 'Ottawa Book Day', start: '2026-08-22', end: '2026-08-22', currency: 'CAD', books: { fog: { qty: 10 } } });
// Night Walks is ready for BookNet, though the price there is an old one; Fog Zine has no ISBN yet, so it is left out.
const LISTED = readTitles({
  records: [{ id: 'night-walks', bookId: 'night', title: '', isbn13: '9781069101150', price_cad: '40.00', product_form: 'BC', publication_date: '202604', people: 'A08|Ada|Quill', status: 'stock', pages: '112' }],
  books: [{ id: 'night', title: 'Night Walks', author: 'Ada Quill', currency: 'CA$', listPrice: 45, isbn: '978-1-0691011-5-0' }, { id: 'fog', title: 'Fog Zine', author: 'Ada Quill', currency: 'CA$', listPrice: 12, isbn: '—' }],
  countFor: () => 20,
});

/** What each area is checked against, as its saves file hands it over in the real app. Nothing here is ever done. */
export const PRACTICE_STEPS = {
  openCall: {
    data: { activeProjectId: 'rivers', projects: { rivers: RIVERS } }, now: Date.parse('2026-06-16T15:00:00Z'), date: '', schedule: {}, everyChoices: [0, 30, 60], canMail: true, canRead: true,
    isSuppressed: () => false, templates: () => ({}), eligible: none, findSubmissions: async () => [], mailLeft: async () => 400,
  },
  readers: { readers: [reader('Dana Kirk', 'dana@example.com'), reader('Omar Lund', 'omar@example.com', { listed: false })], autoAdd: false, groups: {}, stripe: true },
  shipping: { parcels: [parcel('fog', 1045, '2026-06-14', { qty: 2 }), parcel('harbour', 1044, '2026-06-12'), parcel('night', 1042, '2026-06-10', { qty: 2 })], postage: [], shippo: true, prices: () => ({}) },
  money: { stripe: true, invoiceStripe: true, canMail: true, isSuppressed: () => false, linkLetter: () => ({ subject: '', body: '' }), payUrl: () => '', transfers: [], tableBooks: [], fairs: [{ id: 'fair_setup::f1', bookId: '', rec: OTTAWA }], tillCurrency: 'CAD', trips: [], fairBooks: () => [], authorLink: () => '', keptAll: () => null },
  tidy: {
    checkWords: () => 'costs that are in twice', stripe: true, noticeHidden: () => false, hiddenIn: () => 0, checks: each('check', [DOUBLE]), gaps: [], quiet: [], ideas: [], changes: [], putAway: 0, lastDone: '',
    waiting: each('waiting_cost', [{ id: 'p1', desc: 'Booth deposit for Ottawa', estAmount: 300, currency: 'CAD', expectedDate: '2026-07-01', remindOn: '2026-06-16', cat: 'Events & Exhibitions' }]),
  },
  booknet: { entries: LISTED, number: 4, changed: 1 },
  app: {
    copies: each('backup', [{ id: 'c2', createdAt: Date.parse('2026-06-15T14:00:00Z'), type: 'auto', bookCount: 5 }, { id: 'c1', createdAt: Date.parse('2026-06-10T14:00:00Z'), type: 'auto', bookCount: 5 }]), clashes: [],
    openCopy: async () => ({ BOOKS: { fog: { title: 'Fog Zine' }, night: { title: 'Night Walks' } }, states: { fog: { hist: [{ num: '1' }], ledger: [], stock: 95 } } }), stats: (s) => ({ sales: (s?.hist || []).length, ledger: (s?.ledger || []).length, stock: s?.stock }),
    sheet: true, sheetCount: async () => 7, ratesFor: async () => ({ '': 1.5 }), newsOn: () => false, folder: async () => ({}),
  },
};

const step = (words, tool, args, button) => ({ words, tool, args: { do: button.do, ...args }, button });
export const STEP_TASKS = [
  step('Mira Vale sent in the files for the Rivers open call, tick that off', 'openCallStep', { ids: ['oc_person::rivers/a1'], stage: 'files_in' }, { do: 'mark_stage', ids: { 0: 'oc_person::rivers/a1' }, stage: 'files_in', on: true }),
  step('Add Nina Holt, nina@example.com, to the Rivers open call', 'openCallStep', { people: [{ name: 'Nina Holt', email: 'nina@example.com' }] }, { do: 'add_people', people: { 0: { email: 'nina@example.com' } } }),
  step('Take Dana Kirk off the mailing list', 'readerStep', { ids: [readerId('dana@example.com')] }, { do: 'take_off_list', ids: { 0: readerId('dana@example.com') } }),
  step('ivo@example.com asked to get the newsletter, put them on the list', 'readerStep', { people: [{ email: 'ivo@example.com' }] }, { do: 'add_readers', people: { 0: { email: 'ivo@example.com' } } }),
  step('Order 1044 was picked up at the studio, it was never posted', 'shippingStep', { ids: ['parcel:harbour:id:h1044'] }, { do: 'local_pickup', ids: { 0: 'parcel:harbour:id:h1044' }, on: true }),
  step('Set the postage on order 1045 to $6.80', 'shippingStep', { id: 'parcel:fog:id:h1045', amount: 6.8 }, { do: 'postage_cost', id: 'parcel:fog:id:h1045', amount: 6.8 }),
  step('Make me a card payment link for Night Walks', 'moneyStep', { bookId: 'night' }, { do: 'book_pay_link', bookId: 'night' }),
  step('Corner Books promised to pay INV-7 on June 30, no reminders until then', 'moneyStep', { id: 'invoice:night:inv7', date: '2026-06-30' }, { do: 'promised_to_pay', id: 'invoice:night:inv7', day: '2026-06-30' }),
  step('For Ottawa Book Day, put 12 Night Walks in the boxes at 40 dollars each at the door', 'moneyStep', { id: 'fair_setup::f1', books: [{ bookId: 'night', copies: 12, price: 40 }] }, { do: 'pack_fair', id: 'fair_setup::f1', books: { 0: { id: 'night', copies: 12, price: 40 } } }),
  step('The check about padded mailers being in twice is wrong, those were two parcels. Leave it as it is', 'tidyStep', { ids: ['check::pair-b5-b6'] }, { do: 'leave_check', ids: { 0: 'check::pair-b5-b6' } }),
  step('Remind me about the Ottawa booth deposit again in 14 days', 'tidyStep', { id: 'waiting_cost::p1', days: 14 }, { do: 'remind_cost_later', id: 'waiting_cost::p1', days: 14 }),
  step('Make me the BookNet file', 'booknetStep', {}, { do: 'booknet_file' }),
  step('BookNet should say Night Walks has 128 pages', 'booknetStep', { id: 'booknet_title::night-walks', details: [{ field: 'pages', value: '128' }] }, { do: 'booknet_details', id: 'booknet_title::night-walks', set: { pages: '128' } }),
  step('BookNet still has the old price for Night Walks, the one in the app is right', 'booknetStep', { id: 'booknet_title::night-walks', field: 'price_cad', use: 'app' }, { do: 'booknet_settle', id: 'booknet_title::night-walks', field: 'price_cad', use: 'app' }),
  step('Save a copy of everything before I start changing things', 'appStep', {}, { do: 'save_copy' }),
  step('Put Fog Zine back the way it was in the copy from June 10, only that book', 'appStep', { id: 'backup::c1', book: 'Fog Zine' }, { do: 'restore_book', id: 'backup::c1', book: 'fog' }),
];
