// What Stripe itself says is inside a payout, so a deposit doesn't have to be
// worked out from amounts. Stripe lists the payments, refunds and fees of every
// automatic payout (docs.stripe.com/payouts/reconciliation). Reads only.

import { toCents, fromCents } from './cents.js';

const API = 'https://api.stripe.com/v1/';
const DAY = 86400000;
const DAYS_LATE = 5;
const MOST_AT_ONCE = 24;
const PAYMENT = new Set(['charge', 'payment']);
const REFUND = new Set(['refund', 'payment_refund']);

const at = iso => Date.parse(`${String(iso || '').slice(0, 10)}T00:00:00Z`);
const idOf = v => (typeof v === 'string' ? v : v?.id || '');

/** One payout with its transactions, in the few fields kept, or null when they don't add up to it. */
export function readPayout(payout, transactions) {
  const items = (transactions || []).filter(t => t && t.type !== 'payout').map(t => {
    const source = t.source && typeof t.source === 'object' ? t.source : {};
    const pays = PAYMENT.has(t.type);
    return {
      type: pays ? 'payment' : REFUND.has(t.type) ? 'refund' : 'other',
      charge: pays ? idOf(t.source) : idOf(source.charge),
      order: pays ? String(source.metadata?.order_id || '') : '',
      amount: Number(t.amount) || 0, fee: Number(t.fee) || 0, net: Number(t.net) || 0,
    };
  });
  const amount = Number(payout?.amount) || 0;
  if (!payout?.id || !items.length || items.reduce((s, i) => s + i.net, 0) !== amount) return null;
  return { id: payout.id, amount, currency: String(payout.currency || '').toUpperCase(), arrival: new Date(payout.arrival_date * 1000).toISOString().slice(0, 10), items };
}

/** Which payout each deposit is: the same money to the cent, on its arrival day or a few days after. */
export function assignPayouts(lines, payouts) {
  const out = new Map(), taken = new Set();
  for (const line of [...(lines || [])].sort((a, b) => String(a.date).localeCompare(String(b.date)))) {
    const cents = Math.abs(toCents(line.amount));
    const currency = String(line.currency || 'CAD').toUpperCase();
    const fits = (payouts || []).filter(p => !taken.has(p.id) && p.amount === cents && p.currency === currency)
      .map(p => ({ p, late: (at(line.date) - at(p.arrival)) / DAY })).filter(x => x.late >= -1 && x.late <= DAYS_LATE)
      .sort((a, b) => Math.abs(a.late) - Math.abs(b.late));
    if (!fits.length) continue;
    out.set(line.id, fits[0].p);
    taken.add(fits[0].p.id);
  }
  return out;
}

const money = cents => `$${fromCents(cents).toFixed(2)}`;
const n = (count, one, many) => `${count} ${count === 1 ? one : many}`;

/** A payout Stripe explained, as something the deposit can be matched to. */
export function exactPayout(payout, pool, used = null) {
  const payments = payout.items.filter(i => i.type === 'payment');
  const refunds = payout.items.filter(i => i.type === 'refund');
  const found = [];
  let unknown = 0, elsewhere = 0;
  for (const pay of payments) {
    const sale = (pool || []).find(s => s.card && ((pay.charge && s.charges?.includes(pay.charge)) || (pay.order && s.webOrder === pay.order)));
    if (!sale) unknown++;
    else if (used && (sale.members || [sale.id]).some(id => used.has(id))) elsewhere++;
    else if (!found.includes(sale)) found.push(sale);
  }
  const titles = [...new Set(found.flatMap(s => String(s.bookTitle || '').split(', ')).filter(Boolean))];
  const shown = titles.length > 3 ? `${titles.slice(0, 2).join(', ')} and ${titles.length - 2} more` : titles.join(', ');
  const ids = found.flatMap(s => s.members || [s.id]);
  const gross = payments.reduce((s, i) => s + i.amount, 0);
  const back = -refunds.reduce((s, i) => s + i.amount, 0);
  const other = payout.items.filter(i => i.type === 'other').reduce((s, i) => s + i.net, 0);
  const fees = payout.items.filter(i => i.type !== 'other').reduce((s, i) => s + i.fee, 0) + (other < 0 ? -other : 0);
  const sums = [`${money(gross)}${fees > 0 ? ` less ${money(fees)} in fees` : ''}`, back > 0 ? `${money(back)} refunded` : '', other > 0 ? `${money(other)} added by Stripe` : ''].filter(Boolean).join(', ');
  const kinds = [payments.length ? n(payments.length, 'card sale', 'card sales') : '', refunds.length ? n(refunds.length, 'refund', 'refunds') : ''].filter(Boolean).join(' and ');
  return {
    id: ids.length > 1 ? `batch:${ids.join('+')}` : ids[0] || `payout:${payout.id}`,
    ids: ids.length ? ids : [`payout:${payout.id}`], items: found, answer: 'payout',
    kind: payout.items.length > 1 ? 'payout_batch' : 'sale', bookId: titles.length === 1 ? found[0].bookId : '',
    amount: fromCents(payout.amount), cents: payout.amount, diffCents: 0, daysApart: 0, date: payout.arrival,
    label: [kinds || 'Stripe payout', shown].filter(Boolean).join(' · '),
    sublabel: [sums, unknown ? `${n(unknown, 'sale isn’t', 'sales aren’t')} in your books yet` : '', elsewhere ? `${n(elsewhere, 'sale is', 'sales are')} matched to another deposit` : ''].filter(Boolean).join(' · '),
    exact: true, complete: !unknown && !elsewhere, score: unknown || elsewhere ? 89 : 99,
  };
}

async function list(resource, params, { key, get }) {
  const out = [];
  let after = '';
  for (let page = 0; page < 10; page++) {
    const query = new URLSearchParams({ limit: '100', ...params });
    if (after) query.set('starting_after', after);
    const res = await get(`${API}${resource}?${query}`, { headers: { Authorization: `Bearer ${key}` } });
    if (!res.ok) throw Object.assign(new Error(`Stripe said ${res.status}`), { status: res.status });
    const body = await res.json();
    out.push(...(body.data || []));
    if (!body.has_more || !body.data?.length) break;
    after = body.data.at(-1).id;
  }
  return out;
}

/**
 * Asks Stripe about the deposits nobody has explained yet.
 * @param {any[]} lines  Stripe deposits still open
 * @param {{ key: string, known?: any[], get?: typeof fetch }} o
 * @returns {Promise<{ payouts: any[], problem: '' | 'permission' | 'offline' }>}
 */
export async function askStripe(lines, { key, known = [], get = fetch }) {
  const covered = assignPayouts(lines, known);
  const open = (lines || []).filter(l => !covered.has(l.id));
  if (!key || !open.length) return { payouts: known, problem: '' };
  const days = open.map(l => at(l.date)).filter(Number.isFinite);
  const fresh = [];
  try {
    const listed = await list('payouts', { status: 'paid', 'arrival_date[gte]': String((Math.min(...days) - DAYS_LATE * DAY) / 1000), 'arrival_date[lte]': String((Math.max(...days) + 2 * DAY) / 1000) }, { key, get });
    const slim = listed.filter(p => p.automatic !== false && !known.some(k => k.id === p.id))
      .map(p => ({ ...p, currency: String(p.currency || '').toUpperCase(), arrival: new Date(p.arrival_date * 1000).toISOString().slice(0, 10) }));
    const wanted = [...assignPayouts(open, slim).values()].slice(-MOST_AT_ONCE);
    for (const payout of wanted) {
      const read = readPayout(payout, await list('balance_transactions', { payout: payout.id, 'expand[]': 'data.source' }, { key, get }));
      if (read) fresh.push(read);
    }
  } catch (error) {
    return { payouts: [...known, ...fresh], problem: error.status === 401 || error.status === 403 ? 'permission' : 'offline' };
  }
  return { payouts: [...known, ...fresh], problem: '' };
}
