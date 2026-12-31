// The readers' steps (readers.js), through the same functions as the Customers page.
import { getReconStripeKey } from '../../features/stripe-payments.js';
import {
  MAILING_LIST, _customerSuppress, _custEmailKey, _isCustomerSuppressed, addSubscribers, buildCustomerList, campaignsNow, customerPullDeeper, customerPullStripe, keepCampaignDraft, mailingListHas, mailingSubsArray,
  removeFromMailingList, toggleCustomerSuppress, toggleMailingAutoAdd,
} from '../../features/customers.js';
import { GROUPS } from '../press-look.js';
import { keyOf, plural } from './frame.js';
import { readerId } from './readers.js';

function facts() {
  const seen = new Map();
  const put = (r) => { const k = _custEmailKey(r.email); if (k && !seen.has(k)) seen.set(k, { orders: 0, units: 0, books: [], spend: {}, ...r, listed: mailingListHas(k), out: _isCustomerSuppressed(k), removed: !!MAILING_LIST.removed?.[k] }); };
  for (const r of buildCustomerList()) put({ email: r.email, name: r.name, orders: r.orders, units: r.units, books: [...r.books], spend: r.spend, last: r.last });
  for (const s of mailingSubsArray()) put({ email: s.email, name: s.name, added: s.added });
  for (const email of _customerSuppress) put({ email });
  return { readers: [...seen.values()], autoAdd: !!MAILING_LIST.autoAdd, groups: GROUPS, stripe: !!getReconStripeKey() };
}
const done = (said = '') => ({ ok: true, said });
const emails = (ids) => { const by = new Map(facts().readers.map((r) => [readerId(r.email), r.email])); return ids.map((id) => encodeURIComponent(by.get(id))); };
const eachOf = async (ids, want, act) => { for (const e of emails(ids)) if (want(decodeURIComponent(e))) await act(e); return done(); };

const does = {
  async add_readers(p, _w, { plan }) { await addSubscribers(plan.people, p.all || p.ids ? 'Buyer' : 'Manual'); return done(); },
  take_off_list: (p) => eachOf(p.ids, mailingListHas, removeFromMailingList),
  unsubscribe_reader: (p) => eachOf(p.ids, (e) => !_isCustomerSuppressed(e), toggleCustomerSuppress),
  subscribe_again: (p) => eachOf(p.ids, _isCustomerSuppressed, toggleCustomerSuppress),
  async new_buyers_join(p) { await toggleMailingAutoAdd({ checked: p.on }); return done(); },
  async save_newsletter(p, w, { plan }) { const was = p.id ? campaignsNow().find((c) => String(c.id) === keyOf(p.id)) : null; await keepCampaignDraft({ ...(was ? { id: was.id, replyTo: was.replyTo } : {}), subject: w.subject, body: w.words, segment: plan.segment }); return done('It waits under Customers, Newsletters.'); },
  async find_buyers(p) {
    const out = await (p.older ? customerPullDeeper() : customerPullStripe());
    return out.problem ? { ok: false, unsure: false, problem: out.problem } : done(`${plural(out.buyers, 'buyer')} with an email address in ${plural(out.payments, 'payment')}.${out.more ? ' There are older ones too.' : ''}`);
  },
};

export const readersSaves = { facts, does };
