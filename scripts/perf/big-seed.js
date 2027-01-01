// A busy shop's worth of data for speed checks (npm run perf): two years of
// sales on three books, a long consignment ledger, a full expense ledger and a
// year of bank charges. The demo books (scripts/phone-shots/seed.js) are a
// handful of rows each, so they hide anything that only gets slow with volume.
//
// Deterministic: the same rows every run, so before/after numbers compare.

const r2 = n => Math.round(n * 100) / 100;
let seed = 7;
const rand = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
const pick = list => list[Math.floor(rand() * list.length)];
const isoDay = t => new Date(t).toISOString().slice(0, 10);
const DAY = 86400000;
const END = Date.parse('2026-12-08T12:00:00Z');

const CHANNELS = ['Direct', 'Fair', 'Website', 'In person', 'Stripe'];
const VENDORS = ['Canva', 'Canada Post', 'Shippo', 'Staples', 'Adobe', 'Esso', 'Tim Hortons', 'Amazon', 'Google Workspace', 'Printful', 'Chit Chats', 'Uber', 'VistaPrint', 'Etsy Ads', 'Squarespace'];
const CATS = ['Software & Subscriptions', 'Shipping & Postage', 'Office Supplies', 'Travel & Transit', 'Printing', 'Marketing', 'Meals'];

/** Adds sales, ledger rows and expenses to the demo states, in place. */
export function inflateStates(states, { years = 2, sales = 1250 * years, ledger = 150 * years, expenses = 200 * years } = {}) {
  const ids = Object.keys(states).filter(id => (states[id].hist || []).length);
  ids.forEach((id, b) => {
    const st = states[id];
    const stores = st.stores || [];
    const hist = [];
    for (let i = 0; i < sales; i++) {
      const date = isoDay(END - Math.floor(rand() * 365 * years) * DAY);
      const qty = 1 + Math.floor(rand() * 3);
      hist.push({ recordedAt: `${date}T12:00:00.000Z`, num: `B${b}-${10000 + i}`, chan: pick(CHANNELS), qty, price: pick([15, 18, 20, 24]), after: 0, notes: rand() < 0.2 ? 'Signed copy' : '', date, payment: null, enteredBy: 'Publisher', sheetsId: `big-${b}-${i}`, cur: 'CAD' });
    }
    const rows = [];
    for (let i = 0; i < ledger && stores.length; i++) {
      const store = pick(stores);
      const date = isoDay(END - Math.floor(rand() * 365 * years) * DAY);
      const type = rand() < 0.35 ? 'Shipment' : 'Sale';
      const qty = 1 + Math.floor(rand() * 4);
      const amountDue = type === 'Sale' ? r2(qty * 20 * (1 - store.rate / 100)) : 0;
      const paid = type === 'Sale' ? (rand() < 0.7 ? 'paid' : 'pending') : 'n/a';
      rows.push({ id: 900000 + b * 10000 + i, storeId: store.id, storeName: store.name, type, date, qty, rate: store.rate, amountDue, paid, notes: '', status: type === 'Sale' ? paid : 'sent', sheetsId: `bigl-${b}-${i}`, cur: 'CAD' });
    }
    const exps = [];
    for (let i = 0; i < expenses; i++) {
      const amount = r2(5 + rand() * 180);
      exps.push({ id: 800000 + b * 10000 + i, desc: `${pick(VENDORS)} order`, cat: pick(CATS), amount, currency: 'CAD', origAmount: amount, origCurrency: 'CAD', baseAmount: amount, fxRate: null, date: isoDay(END - Math.floor(rand() * 365 * years) * DAY), ref: rand() < 0.6 ? `R-${i}` : '', received: rand() < 0.5, gratuity: false });
    }
    const byDesc = (a, b2) => (a.date < b2.date ? 1 : a.date > b2.date ? -1 : 0);
    st.hist = [...st.hist, ...hist].sort(byDesc);
    st.ledger = [...(st.ledger || []), ...rows].sort((a, b2) => byDesc(b2, a));
    st.expenses = [...(st.expenses || []), ...exps].sort(byDesc);
    let sold = 0, revenue = 0;
    for (const h of st.hist) if (!h.voided && !h.gratuity) { sold += h.qty; if (!h.artistPending) revenue = r2(revenue + h.qty * h.price); }
    st.sold = sold; st.revenue = revenue;
  });
  return states;
}

/** Tax Centre: a year and a half of business expenses. */
export function inflateTaxCenter(taxCenter, count = 1500) {
  const extra = [];
  for (let i = 0; i < count; i++) {
    const amount = r2(4 + rand() * 220);
    extra.push({ id: 700000 + i, desc: `${pick(VENDORS)} ${pick(['charge', 'order', 'renewal', 'receipt'])}`, cat: pick(CATS), currency: 'CAD', amount, fxRate: 1, baseAmount: amount, date: isoDay(END - Math.floor(rand() * 540) * DAY), ref: rand() < 0.5 ? `RCPT-${i}` : 'Bank', receipt: '' });
  }
  return { ...taxCenter, businessExpenses: [...(taxCenter.businessExpenses || []), ...extra] };
}

/** A year of card and bank lines, as Plaid brings them. */
export function bankLines(count = 3000) {
  const lines = [];
  for (let i = 0; i < count; i++) {
    lines.push({ id: `plaid:big${i}`, date: isoDay(END - Math.floor(rand() * 365) * DAY), description: `${pick(VENDORS).toUpperCase()} ${pick(['TORONTO ON', 'SAN FRANCISCO CA', 'ONLINE', '#4412'])}`, amount: r2((rand() < 0.08 ? -1 : 1) * (3 + rand() * 200)), currency: 'CAD', source: 'plaid', account: 'acc-visa' });
  }
  return lines;
}
