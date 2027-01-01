// The steps with being paid (money.js), through the same functions as the buttons on their own pages.
import { BOOKS, states } from '../../core/store.js';
import { mintArtistTransferPayLink, transferPayUrl } from '../../features/author-links.js';
import { markArtistTransferReceived, settleArtistTransferKeepAll, settleArtistTransferKeepShare } from '../../features/author-settling.js';
import { _isCustomerSuppressed } from '../../features/customers.js';
import { bookRows } from '../../features/fair-setup.js';
import { holdInvoiceReminders } from '../../features/payment-reminders.js';
import { createStripePaymentLinkForAmount, createStripePaymentLinkForBook } from '../../features/stripe-links.js';
import { renewInvoiceStripeLink } from '../../features/invoices.js';
import { _posSlugId, keepPosBook, removePosBook } from '../../features/pos-books.js';
import { _getPosDefaultCurrency, posConfigureRates } from '../../features/pos.js';
import { hasBackend } from '../../lib/cloud-api.js';
import { fairPlans, loadFairPlans, removeFairPlan, saveFairPlan } from '../../lib/fair-plan-store.js';
import { getSym } from '../../lib/money.js';
import { payLinkLetter } from '../../lib/pay-link-letter.js';
import { findRecord } from '../change-rules.js';
import { keyOf } from './frame.js';
import { TAX_CENTER } from '../../core/tax-book.js';
import { posExtraBooks, saveCatalogWithDeletions } from '../../core/catalogue.js';
import { sheetsUrl } from '../../core/sheet-address.js';
import { keepArtistPaymentLink } from '../../features/author-owed.js';
import { findKeptAllPayout, recordKeptAllAsReceived } from '../../features/kept-all.js';
import { syncCatalog } from '../../core/catalogue-refresh.js';
import { getReconStripeKey } from '../../core/stripe-memory.js';
import { getInvoiceSettings } from '../../core/invoice-records.js';
import { sendSingleEmailViaBackend } from '../../features/send-email.js';

const isKey = (k) => /^(rk|sk)_/.test(String(k || '').trim());
const facts = () => ({
  stripe: isKey(getReconStripeKey()), invoiceStripe: isKey(getInvoiceSettings().stripeKey), canMail: hasBackend('mail', sheetsUrl), isSuppressed: _isCustomerSuppressed, linkLetter: payLinkLetter, payUrl: transferPayUrl,
  get transfers() { return Object.entries(states).flatMap(([bookId, s]) => (BOOKS[bookId] ? s?.artistTransfers || [] : []).map((rec) => ({ id: `author_transfer:${bookId}:${rec.id}`, bookId, rec }))); },
  get tableBooks() { return Object.values(posExtraBooks).filter(Boolean).map((rec) => ({ id: `table_book::${rec.id}`, bookId: '', rec })); },
  get fairs() { return fairPlans().map((rec) => ({ id: `fair_setup::${rec.id}`, bookId: '', rec })); },
  get tillCurrency() { return _getPosDefaultCurrency(); },
  get trips() { return TAX_CENTER.trips || []; },
  fairBooks: bookRows,
  authorLink: (bookId) => states[bookId]?.artistPaymentLink || BOOKS[bookId]?.artistPaymentLink || '',
  keptAll: (bookId, num) => { const s = states[bookId]; const at = findKeptAllPayout(s || {}, num); return at < 0 ? null : s.artistPayouts[at]; },
});

const done = (said = '', url = '') => ({ ok: true, said, ...(url ? { links: [{ label: 'Open the payment link', url }] } : {}) });
const NO = (problem = 'It could not be saved. Nothing was changed.') => ({ ok: false, unsure: false, problem });
const kept = (ok) => (ok ? done() : NO());
const at = (id) => ({ bookId: String(id).split(':')[1], key: keyOf(id) });
/** The transfer behind a card, by its own id (kept as it was typed, a number or words). */
const transferOf = (id) => { const { bookId, key } = at(id); return { bookId, t: states[bookId]?.artistTransfers?.find((x) => String(x.id) === key) }; };
const invoiceOf = (id) => { const { bookId, key } = at(id); return { bookId, inv: states[bookId]?.invoices?.find((i) => String(i.id) === key) }; };
/** Ask Stripe for a link. A refusal is said plainly; the reason stays in the console. */
async function link(make) {
  try { const url = await make(); if (url) return { url }; } catch (e) { console.error('Assistant: Stripe made no link', e); }
  return NO('Stripe did not make the link. Its key may not be allowed to make payment links: look under Payments.');
}

/** The fair as its card showed it. The page keeps it here at once and sends it to the other devices by itself. */
async function keepFair(_p, _w, { plan }) { saveFairPlan(plan.next); return kept(fairPlans().some((x) => x.id === plan.next.id)); }

const does = {
  async book_pay_link(p) {
    const made = await link(() => createStripePaymentLinkForBook(BOOKS[p.bookId]));
    if (!made.url) return made;
    await syncCatalog();
    BOOKS[p.bookId].stripeLink = made.url;
    return (await saveCatalogWithDeletions()) === false ? { ...done('The link works, but it could not be kept on the book. Copy it from here.', made.url) } : done('It is on the book now, and in its QR code.', made.url);
  },
  async amount_pay_link(p) {
    const b = BOOKS[p.bookId];
    const made = await link(() => createStripePaymentLinkForAmount({ amountMajor: p.amount, currencyCode: p.currency, description: `${b.title} (${p.currency} ${p.amount.toFixed(2)})`, metadata: { book_id: b.id, sku: b.id, override: 'true' } }));
    return made.url ? done('Send it to whoever is paying. It can be used more than once.', made.url) : made;
  },
  async invoice_pay_link(p) { const { bookId, inv } = invoiceOf(p.id); const made = await link(() => renewInvoiceStripeLink(inv, bookId)); return made.url ? done('It is on the invoice now.', made.url) : made; },
  async author_pays_link(p) { const { bookId, t } = transferOf(p.id); const made = await link(() => mintArtistTransferPayLink(bookId, t.id, { quiet: true })); return made.url ? done('', made.url) : made; },
  async ask_author_for_link(p) {
    const b = BOOKS[p.bookId]; const mail = payLinkLetter(b);
    await sendSingleEmailViaBackend(b.authorEmail.trim(), mail.subject, mail.body);
    return done();
  },
  async author_link(p) { await keepArtistPaymentLink(p.bookId, p.link); return done(); },
  async promised_to_pay(p) { const { bookId, inv } = invoiceOf(p.id); await holdInvoiceReminders(inv, bookId, p.day); return done(); },
  async author_sent_it_all(p) { const { bookId, t } = transferOf(p.id); return kept(markArtistTransferReceived(t.id, bookId)); },
  async author_kept_share(p) { const { bookId, t } = transferOf(p.id); return kept(await settleArtistTransferKeepShare(t.id, { bookId, asked: true })); },
  async author_kept_all(p) { const { bookId, t } = transferOf(p.id); return kept(await settleArtistTransferKeepAll(t.id, { bookId, asked: true })); },
  async author_sent_it_after_all(p) { const h = findRecord(p.id, { states }); return kept(await recordKeptAllAsReceived(h.bookId, h.rec, { asked: true })); },
  async table_book(p, _w, { plan }) {
    const now = p.id ? posExtraBooks[keyOf(p.id)] : null;
    const id = now?.id || _posSlugId(p.title); const currency = getSym(p.currency);
    const book = { title: p.title, author: p.author, listPrice: p.price, currency, accent: now?.accent || '#E8402A' };
    const made = p.pay ? await link(() => createStripePaymentLinkForBook({ ...book, id, isbn: '' })) : null;
    if (made && !made.url) return made;
    if (!(await keepPosBook(id, { ...book, stripeLink: made?.url || (plan.stale ? '' : now?.stripeLink || '') }))) return NO('It is at the till on this device, but it could not be saved for your others yet.');
    return done('', made?.url);
  },
  async remove_table_book(p) { await removePosBook(keyOf(p.id), { asked: true }); return done(); },
  pack_fair: keepFair, fair_checklist: keepFair, fair_sheets: keepFair,
  async delete_fair_setup(p) { removeFairPlan(keyOf(p.id)); return done(); },
  async till_rates() { const out = await posConfigureRates({ silent: true }); return out.fetched ? done(out.failed.length ? `Not found: ${out.failed.join(', ')}. Those keep the rate they had.` : '') : NO('The rates could not be reached. The till keeps the ones it has.'); },
};

export const moneySaves = { ready: () => loadFairPlans(), facts, does };
