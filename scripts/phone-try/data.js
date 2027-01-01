// The made-up shop behind the practice copy of the phone app (docs/phone-app.md) and its pictures. The titles, prices and
// covers are the press's own books. Every shop, buyer, address, amount, receipt and bank line is invented, every email ends in
// example.com, and the days move with the calendar so "today" always has something in it.
import { today, localDayPlus } from '../../src/lib/calendar-day.js';
import { defaultChecks, newPlan, plansToDoc } from '../../src/lib/fair-plan.js';

const ago = (n) => localDayPlus(-n), r2 = (n) => Math.round(n * 100) / 100;
const iso = (days) => new Date(Date.now() - days * 86400000).toISOString();

// id: title, maker, price, on the shelf, sold, made for, currency, artist's share
const SHELF = {
  hound: ['The Hound', 'Ian Willms', 70, 105, 73, 24, 'CA$', 20],
  coll: ['Lyricalmyrical Collections #1', 'Collective photobook', 65, 44, 220, 17, 'CA$', 15],
  altrove: ['Un Fantastico Altrove', 'Silvia Clo Di Gregorio', 64, 69, 100, 21, 'CA$', 15],
  sistema: ['Sistema_non_autorizzato', 'Maria Luna Tucci', 50, 48, 88, 14, 'CA$', 15],
  presence: ['Archaeology of Presence', 'Ilaria De Benedetto', 43, 47, 64, 12, 'CA$', 15],
  injured: ['INJURED? Zine', 'With Subverso Magazines', 20, 11, 72, 4, 'CA$', 15],
  oltre: ['Oltre il Tempo', 'Isabella Tortola', 42, 0, 147, 11, '€', 15],
  cream: ['Cream Show', 'Anthea Lasis', 30, 0, 146, 9, 'CA$', 15],
};
/** The ones printed on the books, so the BookNet page finds them. The zine has none yet: a to-do says so. */
const ISBN = { hound: '978-1-0691011-5-0', coll: '978-1-0691011-7-4', altrove: '978-1-0691011-3-6', sistema: '978-1-0691011-6-7', presence: '978-1-0691011-4-3', oltre: '978-1-0691011-2-9' };
// id: name, town, what is there, days until it is due (less than 0 is late), what it sold and hasn't paid
const SHOPS = {
  1: ['Corner Shelf Café', 'Truro', { hound: 3, coll: 6, injured: 5 }, -18, { coll: 2 }, 'Bea Lund'],
  2: ['Blue Heron Gifts', 'Lunenburg', { altrove: 9, coll: 12, sistema: 4, oltre: 3 }, 15, { altrove: 4, coll: 2 }, 'Tomas Reed'],
  3: ['North Quay Books', 'Halifax', { hound: 11, altrove: 14, coll: 10, cream: 4 }, 15, { hound: 2, altrove: 2 }, 'Ines Roy'],
  4: ['Driftwood Books', 'Halifax', { hound: 8, sistema: 10, presence: 9 }, 31, {}, 'Sol Park'],
};
const PEOPLE = [
  ['Omar Kerr', 'Brooklyn', 'NY', 'US', '11221', '88 Linden St, Apt 4'], ['Nell Grant', 'Vancouver', 'BC', 'CA', 'V6K 2B1', '1420 Maple Crescent'], ['Priya Nair', 'Montréal', 'QC', 'CA', 'H2T 2T8', '5060 Rue Clark'],
  ['Jon Takeda', 'Toronto', 'ON', 'CA', 'M6J 2T3', '31 Beatrice Lane'], ['Rosa Blum', 'London', '', 'GB', 'E8 3QN', '7 Calvert Mews'], ['Mara Ellison', 'Toronto', 'ON', 'CA', 'M6R 1J2', '209 Garden Ave'],
  ['Noor Aziz', 'Leeds', '', 'GB', 'LS6 2AB', '4 Cedar Row'], ['Theo Marsh', 'Halifax', 'NS', 'CA', 'B3K 1T5', '18 Fern Lane'], ['Cleo Tran', 'Ottawa', 'ON', 'CA', 'K1N 6P4', '77 Poplar St'],
  ['Ada Moreau', 'Québec', 'QC', 'CA', 'G1R 2L9', '9 Rue des Lilas'], ['Sam Oyelaran', 'Calgary', 'AB', 'CA', 'T2N 1K7', '640 Birch Rd'], ['Lin Ferro', 'Chicago', 'IL', 'US', '60614', '2210 Orchard Ct'],
];
const mail = (name) => `${name.toLowerCase().normalize('NFD').replace(/[^a-z ]/g, '').replace(' ', '.')}@example.com`;
const buyer = (i, more = {}) => { const [n, city, prov, country, postal, a] = PEOPLE[i % PEOPLE.length]; return { shipName: n, shipEmail: mail(n), shipAddr1: a, shipCity: city, shipProvince: prov, shipCountry: country, shipPostal: postal, ...more }; };

export const tryBooks = [];
export const tryStates = {};
let ids = 1000, order = 1100;
for (const [id, [title, author, listPrice, here, sold, each, currency, share]] of Object.entries(SHELF)) {
  const code = currency === '€' ? 'EUR' : 'CAD', stores = [], ledger = [], invoices = [];
  let out = 0, inShops = 0;
  for (const [sid, [name, city, has, due, sales, contact]] of Object.entries(SHOPS)) {
    const there = has[id] || 0, gone = sales[id] || 0;
    if (!there && !gone) continue;
    const owed = r2(gone * listPrice * 0.6), send = ++ids;
    stores.push({ id: +sid, name, contact, city, region: 'NS', country: 'Canada', email: `${name.split(' ')[0].toLowerCase()}@example.com`, phone: '902 555 0100', address: `${12 + +sid * 7} Harbour St`, postal: 'B0J 1A0', rate: 40, sent: there + gone, sold: gone, returned: 0, outstanding: there, amountOwed: owed });
    ledger.push({ id: send, type: 'Shipment', storeId: +sid, storeName: name, qty: there + gone, date: ago(60), amountDue: 0 });
    if (gone) {
      const sale = ++ids, inv = `inv-${id}-${sid}`, num = `${id.slice(0, 3).toUpperCase()}-00${sid}`;
      ledger.push({ id: sale, type: 'Sale', storeId: +sid, storeName: name, qty: gone, date: ago(20), amountDue: owed, rate: 40, status: 'pending', paid: 'pending', invoiceId: inv, invoiceNum: num, cur: code });
      invoices.push({ id: inv, num, storeId: +sid, storeName: name, bookId: id, subtotal: owed, total: owed, currency: code, status: 'sent', date: ago(19), dueDate: localDayPlus(due), billToName: name, billToEmail: `${name.split(' ')[0].toLowerCase()}@example.com`, items: [{ description: title, qty: gone, unitPrice: r2(listPrice * 0.6), _ledgerId: sale, bookId: id }] });
    }
    out += there; inShops += gone;
  }
  const hist = [], row = (chan, qty, date, more = {}) => hist.push({ num: `#LM-${++order}`, chan, qty, price: listPrice, date, notes: '', cur: code, sheetsId: `try-${order}`, ...more });
  if (id === 'hound') row('Book Fair', 1, today(), { num: 'POS-31', notes: 'Cash', sheetsId: `evt_${Date.now() - 3600e3}_a` });
  if (id === 'injured') row('Book Fair', 2, today(), { num: 'POS-32', notes: 'Card', sheetsId: `evt_${Date.now() - 1800e3}_b` });
  if (id === 'sistema') row('Website', 1, today(), { num: '#LM-1268', ...buyer(5), sheetsId: `evt_${Date.now() - 900e3}_c` });
  // What still has to be posted.
  if (id === 'sistema') row('Website', 1, ago(10), { num: '#LM-1256', ...buyer(0) });
  if (id === 'altrove') row('Website', 1, ago(6), { num: '#LM-1259', ...buyer(1) });
  if (id === 'presence') row('Website', 1, ago(4), { num: '#LM-1261', ...buyer(2) });
  if (id === 'hound') row('Website', 1, ago(2), { num: '#LM-1264', ...buyer(3) });
  for (let i = 0; i < 12; i++) row(i % 4 === 3 ? 'Book Fair' : 'Website', id === 'injured' ? 2 : 1, ago(3 + i * 6), i % 4 === 3 ? { notes: i % 8 === 3 ? 'Cash' : 'Card' } : { ...buyer(i + title.length), shipped: true, shippedAt: ago(2 + i * 6) });
  const left = sold - inShops - hist.reduce((n, h) => n + h.qty, 0);
  for (let m = 1, rest = left; rest > 0; m++) { const q = m > 8 ? rest : Math.min(rest, Math.ceil(left / 9)); row(m % 2 ? 'Book Fair' : 'In Person', q, ago(80 + m * 28), { notes: 'Card' }); rest -= q; }
  const own = sold - inShops, made = here + out + sold;
  tryBooks.push({ id, title, author, isbn: ISBN[id] || '—', stripeLink: id === 'injured' ? '' : `https://buy.example.com/${id}`, maxPrint: made, listPrice, currency, threshold: id === 'injured' ? 12 : 15, productionCost: each * made, accent: '#3a7cc8', accentBg: 'rgba(58,124,200,.1)', urlParam: id, profitTiers: [{ label: 'Always', artistPct: share }] });
  tryStates[id] = {
    hist, stores, ledger, invoices,
    artistPayouts: [{ id: `p-${id}`, amount: r2(own * listPrice * share / 100 * 0.9), date: ago(100), method: 'E-transfer' }],
    expenses: id === 'hound' ? [{ id: 'e1', desc: 'Hill Street Print', cat: 'Printing & Production', category: 'Printing & Production', amount: 184.2, currency: 'CAD', baseAmount: 184.2, fxRate: 1, ref: 'try-e1', date: today() }] : [],
  };
}
// An artist sold one herself and still has the money.
tryStates.altrove.hist.push({ num: 'ART-7', chan: 'Direct', qty: 1, price: 64, date: ago(9), notes: 'At a talk', artistPending: true, cur: 'CAD', sheetsId: 'try-art7' });
tryStates.altrove.artistTransfers = [{ id: 'held-1', num: 'ART-7', date: ago(9), qty: 1, price: 64, total: 64 }];

// ── Tax Centre ─────────────────────────────────────────
const cost = (id, desc, cat, amount, days, more = {}) => ({ id, desc, cat, amount, currency: 'CAD', origAmount: amount, origCurrency: 'CAD', fxRate: 1, baseAmount: amount, date: ago(days), ref: `try-${id}`, ...more });
const TRIP = 'Winter Book Market';
const taxCenter = {
  settings: { baseCurrency: 'CAD', geminiKey: '', claudeOn: true },
  gst: { registered: 'yes', often: 'year' }, incomeTax: { type: 'sole' },
  trips: [{ name: TRIP, destination: 'Halifax, NS', startDate: ago(26), endDate: ago(23), purpose: 'A table and two shop visits', notes: '' }],
  tripBudgets: { [TRIP]: 600 },
  businessExpenses: [
    cost(7001, 'Hill Street Print, reprint deposit', 'Printing & Production', 1240, 48), cost(7002, 'Train to Halifax', 'Travel', 118.4, 26, { trip: TRIP }), cost(7003, 'Three nights, Quay Inn', 'Travel', 384, 23, { trip: TRIP }),
    cost(7004, 'Supper with two shops', 'Meals & Entertainment', 62.5, 24, { trip: TRIP }), cost(7005, 'Table at the market', 'Events & Exhibitions', 150, 40, { trip: TRIP }), cost(7006, 'Mailers and tape', 'Packaging Materials', 46.15, 15),
    cost(7007, 'Canada Post, parcel to Leeds', 'Shipping & Postage', 24.9, 13, { ref: '' }), cost(7008, 'Canada Post, parcel to Ottawa', 'Shipping & Postage', 14.2, 9), cost(7009, 'Website, monthly', 'Software & Subscriptions', 39, 12, { recurringId: 'rec-web' }),
    cost(7010, 'Website, monthly', 'Software & Subscriptions', 39, 43, { recurringId: 'rec-web' }), cost(7011, 'Studio share', 'Rent & Utilities', 320, 33), cost(7012, 'Newsletter design', 'Marketing & Advertising', 180, 64), cost(7013, 'Scanner lamp', 'Office Supplies', 74.3, 71), cost(7014, 'Scanner lamp', 'Office Supplies', 74.3, 71),
  ],
  recurring: [
    { id: 'rec-web', desc: 'Website', cat: 'Software & Subscriptions', amount: 39, currency: 'CAD', frequency: 'monthly', startDate: ago(200), endDate: '', paused: false, lastInjected: today().slice(0, 7) },
    { id: 'rec-studio', desc: 'Studio share', cat: 'Rent & Utilities', amount: 320, currency: 'CAD', frequency: 'monthly', startDate: ago(200), endDate: '', paused: false, lastInjected: today().slice(0, 7) },
  ],
  pendingExpenses: [
    { id: 'pe1', desc: 'Hill Street Print, the rest of the reprint', cat: 'Printing & Production', estAmount: 1240, currency: 'CAD', expectedDate: localDayPlus(20), remindOn: localDayPlus(14), note: 'Due when the books arrive' },
    { id: 'pe2', desc: 'Spring fair table', cat: 'Events & Exhibitions', estAmount: 210, currency: 'CAD', expectedDate: localDayPlus(6), remindOn: today(), note: '' },
  ],
};

// ── The open call, readers, newsletters ────────────────
const artist = (id, name, steps, waited, more = {}) => ({ id, name, email: mail(name), photo: '', photos: [`${name.split(' ')[1].toLowerCase()}_01.jpg`, `${name.split(' ')[1].toLowerCase()}_02.jpg`], selectedPhotos: [`${name.split(' ')[1].toLowerCase()}_01.jpg`], creditName: steps > 1 ? name : '', notes: '', createdAt: ago(40), lastStageAt: iso(waited), gmailThreadId: steps ? `try-${id}` : '', ...Object.fromEntries(['selectionSent', 'creditReceived', 'cmykSent', 'filesReceived', 'preorderSent'].map((k, i) => [k, i < steps])), ...more });
const openCalls = {
  activeProjectId: 'two',
  projects: {
    two: {
      id: 'two', title: 'Collections #2', createdAt: ago(60), lastScanned: new Date().toISOString(),
      contributors: [artist('c1', 'Lena Fox', 1, 4), artist('c2', 'Kai Moreno', 3, 9), artist('c3', 'Ruth Adler', 4, 1), artist('c4', 'Dev Anand', 0, 2), artist('c5', 'Mika Sato', 5, 12), artist('c6', 'Iris Cole', 2, 6, { undeliverable: true }), artist('c7', 'Ola Brandt', 5, 20), artist('c8', 'Sam Reyes', 2, 3)],
      inbox: [{ id: 'in1', contributorId: 'c1', type: 'creditReceived', creditName: 'L. Fox', threadId: 'try-c1' }],
      outbox: [{ id: 'out1', contributorId: 'c8', stageKey: 'cmykSent' }, { id: 'out2', contributorId: 'c3', stageKey: 'preorderSent' }],
    },
  },
};
const mailingList = { autoAdd: false, removed: {}, subs: Object.fromEntries([...PEOPLE.slice(3, 10).map((p) => p[0]), 'Gus Bell', 'Wren Ito'].map((n, i) => [mail(n), { email: mail(n), name: n, added: ago(5 + i * 9), source: 'Buyer' }])) };
const campaigns = [{ id: 'c-try', subject: 'New year, new books', body: 'Hi {{name}}, the next Collections is at the printer.', segment: 'mailing', status: 'draft', date: ago(2) }];

export const trySettings = { taxCenter, openCalls, mailingList, campaigns, customerSuppress: { emails: [mail('Lin Ferro')] } };

// ── What this phone had already ────────────────────────
const line = (id, days, description, amount) => ({ id: `try:${id}`, date: ago(days), description, amount, currency: 'CAD', source: 'plaid', account: 'Everyday Visa', accountId: 'try-visa' });
const found = (id, vendor, subject, amount, days, category) => ({ _inboxId: `try-${id}`, _fromSweep: true, msgId: `try-${id}`, ref: '', vendor, description: subject, amount, currency: 'CAD', date: ago(days), category, emailFrom: `${vendor} <billing@example.com>`, emailSubject: subject });
const plan = newPlan({ name: 'Winter Book Market', start: localDayPlus(12), end: localDayPlus(13), checks: defaultChecks() });
for (const [id, qty] of [['hound', 12], ['coll', 10], ['altrove', 8], ['injured', 15]]) plan.books[id] = { qty, price: null };
plan.checks.slice(0, 5).forEach((c) => { c.done = true; });
trySettings.fairPlans = plansToDoc([plan]);
export const tryKept = {
  'lm-pos-currency': 'CAD',
  'lm-last-backup-ts': String(Date.now()),
  'lm-email-receipt-drafts': JSON.stringify([found('r1', 'Hill Street Print', 'Invoice for 200 postcards', 96.4, 3, 'Printing & Production'), found('r2', 'Parcel Post', 'Your postage receipt', 18.75, 5, 'Shipping & Postage'), found('r3', 'Cloud Attic', 'Receipt for December', 12, 8, 'Software & Subscriptions')]),
  'lyrical-bank-check-v1:publisher': JSON.stringify({ lines: [line('b1', 2, 'HILL STREET PRINT TORONTO ON', 96.4), line('b2', 3, 'PARCEL POST 4412', 18.75), line('b3', 4, 'GREEN GROCER', 41.2), line('b4', 6, 'CLOUD ATTIC', 12), line('b5', 7, 'INK AND PAPER CO', 58.1), line('b6', 9, 'CANADA POST OTTAWA', 14.2), line('b7', 15, 'BOX DEPOT', 46.15)] }),
  lm_intel_disclosure_v1: 'yes', 'lm-agent-enabled': '1', 'lm-agent-owner': 'publisher',
};

/** What the shop's website says about these books, with where each cover is. @param {(id: string) => string} coverAt */
export const tryWebsite = (coverAt) => ({
  website: { at: new Date().toISOString() }, app: { importConsentAt: iso(90) },
  catalog: { at: new Date().toISOString(), books: [], linked: tryBooks.map((b) => ({ inventoryBookId: b.id, websiteBookId: `web-${b.id}`, title: b.title, author: b.author, isbn: b.isbn === '—' ? '' : b.isbn, price: b.listPrice, cover: coverAt(b.id) })) },
});
/** Card payments with no book yet. */
export const tryPayments = [
  { id: 'pi_try_1', amount: 65, currency: 'CAD', created: Date.parse(`${ago(1)}T15:00:00Z`) / 1000, date: ago(1), customer: '', email: '', description: '', cardPresent: true, metadata: {} },
  { id: 'pi_try_2', amount: 40, currency: 'CAD', created: Date.parse(`${ago(2)}T15:00:00Z`) / 1000, date: ago(2), customer: '', email: '', description: 'zine', cardPresent: true, metadata: {} },
];
