// Being paid, for the helper: payment links, what an author owes from a sale they were paid for, holding off on a late
// payer, books only sold at the table, and fairs kept to use again. Making a link never charges anyone. Pure;
// money-saves.js does what was pressed.
import { heldSaleShare } from '../../lib/earnings.js';
import { getBookCurrencyCode, heldSaleForTransfer, normalizeCurrencyCode, roundCents, transferAmount } from '../../lib/money.js';
import { cash, day, shortDay, text } from '../change-words.js';
import { BACK, EMAIL, N, NO_MAIL, S, STOP, plural, sign, some } from './frame.js';

const NO_STRIPE = STOP('Stripe is not connected in this app yet. Its key is added under Payments.');
const price = (v) => (v !== null && v !== '' && v !== undefined && Number.isFinite(Number(v)) && Number(v) >= 0 ? roundCents(Number(v)) : null);
const code = (v) => { const c = text(v, 3).toUpperCase(); return c && normalizeCurrencyCode(c, '') === c ? c : ''; };
const web = (v) => { try { const u = new URL(String(v).trim()); return u.protocol === 'https:' && !u.username ? u.href : ''; } catch { return ''; } };
const TRANSFER = 'Which sale is it?';
const bookOf = (ctx, id) => ctx.books[id];
const CHARGED = 'Making a link charges nobody. It is paid only when someone opens it and pays.';

const kinds = {
  author_transfer: {
    fields: ['num', 'total', 'price', 'qty', 'payUrl', 'payAmount'], about: 'author_transfer (a sale the author was paid for directly, whose money has not reached the owner)',
    records: (f) => f.transfers,
    seen: (id, r, ctx, bookId) => ({ id, book: bookOf(ctx, bookId)?.title, author: bookOf(ctx, bookId)?.author, order: r.num, date: r.date, copies: r.qty, amount: transferAmount(r) ?? 'not saved', currency: getBookCurrencyCode(bookOf(ctx, bookId)), hasPaymentLink: !!r.payUrl }),
  },
  table_book: {
    fields: ['title', 'author', 'listPrice', 'currency', 'stripeLink', 'accent'], about: 'table_book (something sold only at the till, not in the catalogue)', records: (f) => f.tableBooks,
    seen: (id, r) => ({ id, title: r.title, author: r.author, price: r.listPrice, currency: getBookCurrencyCode(r), sold: r.sold || 0, hasPaymentLink: !!r.stripeLink }),
  },
  saved_fair: {
    fields: ['name', 'st', 'qr'], about: 'saved_fair (a fair’s printed sheets kept to use again: which books, how many packed, door prices)', records: (f) => f.savedFairs,
    seen: (id, r, ctx) => ({ id, name: r.name, currency: r.st?.currencyCode || r.qr?.baseCur, books: (r.st || r.qr).bookIds.filter((b) => ctx.books[b]).map((b) => ({ bookId: b, title: ctx.books[b].title, packed: r.st?.qtyBrought[b] || 0, ...(r.qr?.overrides[b] ? { doorPrice: r.qr.overrides[b] } : {}) })) }),
  },
};

/** What one held sale is worth, and to whom. `{ stop }` when it can not be worked out. */
function held(h, ctx) {
  const book = bookOf(ctx, h.bookId); const s = ctx.states[h.bookId];
  const total = transferAmount(h.rec);
  if (total === null) return STOP('That sale has no amount saved. Put it right on the order first.');
  const sale = heldSaleForTransfer(s?.hist, h.rec);
  if (!sale) return STOP('The sale itself is not in the history, so its share can not be worked out. Look at the order first.');
  const share = heldSaleShare(book, s, sale, total);
  return { book, cur: getBookCurrencyCode(book), total, share, cut: roundCents(Math.max(0, total - share)) };
}
const saleSays = (h, w) => [{ label: 'Book', text: w.book.title }, { label: 'Order', text: [h.rec.num, shortDay(h.rec.date)].filter(Boolean).join(', ') }, { label: 'The customer paid', text: cash(w.total, w.cur) }];
/** Closing one held sale: who keeps what. There is no button that opens it again, so it says so. */
const settle = (more) => ({
  about: 'author_transfer', ask: TRANSFER,
  plan(_r, ctx, _f, [h]) {
    const w = held(h, ctx);
    return w.stop ? w : { state: sign([w.total, w.share]), warn: '', ...more(w, h) };
  },
});

const steps = {
  book_pay_link: {
    about: 'book', ask: 'Which book is it?',
    plan(r, ctx, f) {
      const b = bookOf(ctx, r.bookId); const cur = getBookCurrencyCode(b);
      if (!f.stripe) return NO_STRIPE;
      if (!(b.listPrice > 0)) return STOP(`${b.title} has no price yet.`);
      return { button: `Make a link for ${cash(b.listPrice, cur)}`, title: 'A payment link for one book', summary: `Payment link made for “${b.title}”, ${cash(b.listPrice, cur)}`, says: [{ label: 'Book', text: b.title }, { label: 'Price', text: cash(b.listPrice, cur) }, ...(b.stripeLink ? [{ label: 'It has one now', text: 'The new one takes its place in this app. The old one keeps working for whoever has it.' }] : [])], warn: '', state: sign([b.listPrice, b.stripeLink]), back: CHARGED };
    },
  },
  amount_pay_link: {
    about: 'book', ask: 'Which book is it?',
    read(press, args, ctx) { press.amount = price(args.amount); press.currency = args.currency ? code(args.currency) : getBookCurrencyCode(bookOf(ctx, press.bookId)); return !(press.amount > 0) ? 'How much should it be for?' : press.currency ? '' : 'Which currency? Give its three letters.'; },
    plan(r, ctx, f) {
      if (!f.stripe) return NO_STRIPE;
      const b = bookOf(ctx, r.bookId);
      return { button: `Make a link for ${cash(r.amount, r.currency)}`, title: 'A payment link for one amount', summary: `Payment link made for ${cash(r.amount, r.currency)}, “${b.title}”`, says: [{ label: 'Book', text: b.title }, { label: 'Amount', text: `${cash(r.amount, r.currency)} (${r.currency})` }], warn: '', state: '', back: CHARGED };
    },
  },
  invoice_pay_link: {
    about: 'invoice', ask: 'Which invoice is it?',
    plan(_r, _ctx, f, [h]) {
      const i = h.rec; const cur = i.currencyCode || normalizeCurrencyCode(i.currency);
      if (!f.invoiceStripe) return NO_STRIPE;
      if (i.voided || ['void', 'cancelled'].includes(i.status)) return STOP(`${i.num} is cancelled.`);
      if (i.status === 'paid') return STOP(`${i.num} is paid already.`);
      if (!(Number(i.total) > 0)) return STOP(`${i.num} is for nothing, so there is nothing to pay.`);
      return { button: `Make a link for ${cash(i.total, cur)}`, title: 'A card payment link for an invoice', summary: `Payment link made for invoice ${i.num}, ${cash(i.total, cur)}`, says: [{ label: 'Invoice', text: i.num }, { label: 'To pay', text: cash(i.total, cur) }, ...(i.stripe?.paymentLinkId ? [{ label: 'The link it has now', text: 'It is switched off. Send the new one to whoever has the old one.' }] : [])], warn: '', state: sign([i.total, cur, i.stripe?.paymentLinkId]), back: CHARGED };
    },
  },
  author_pays_link: {
    about: 'author_transfer', ask: TRANSFER,
    plan(_r, ctx, f, [h]) {
      if (!f.stripe) return NO_STRIPE;
      const b = bookOf(ctx, h.bookId); const cur = getBookCurrencyCode(b); const owed = transferAmount(h.rec);
      if (!(owed > 0)) return STOP('That sale has no amount saved. Put it right on the order first.');
      if (f.payUrl(h.rec)) return STOP('It has a link for that amount already. The author finds it behind their Send button.');
      return { button: `Make a link for ${cash(owed, cur)}`, title: `So ${b.author || 'the author'} can pay you by card`, summary: `Payment link made for order ${h.rec.num}, ${cash(owed, cur)}`, says: [{ label: 'Book', text: b.title }, { label: 'Order', text: h.rec.num }, { label: 'Amount', text: cash(owed, cur) }], warn: '', state: sign(owed), back: `${b.author || 'The author'} sees it when they sign in. ${CHARGED}` };
    },
  },
  ask_author_for_link: {
    about: 'book', ask: 'Which book is it?',
    plan(r, ctx, f) {
      const b = bookOf(ctx, r.bookId); const to = String(b.authorEmail || '').trim();
      if (!EMAIL.test(to)) return STOP(`There is no email address for ${b.author || 'the author'} on ${b.title} yet.`);
      if (!f.canMail) return NO_MAIL;
      if (f.isSuppressed(to)) return STOP(`${b.author} is on your list of people never to email.`);
      const mail = f.linkLetter(b);
      return { button: `Email ${b.author || 'the author'}`, title: 'Ask an author where to pay them', summary: `${b.author || 'The author'} asked for a payment link`, says: [{ label: 'To', text: [b.author, to].filter(Boolean).join(', ') }, { label: 'Subject', text: mail.subject }, { label: 'It says', text: text(mail.body.replace(/\s+/g, ' '), 500) }], warn: f.authorLink(r.bookId) ? 'They gave you a link already.' : '', state: '' };
    },
  },
  author_link: {
    about: 'book', ask: 'Which book is it?',
    read(press, args) { press.link = args.clear ? '' : EMAIL.test(text(args.link, 200)) ? text(args.link, 200) : web(args.link); return args.clear || press.link ? '' : 'What is the author’s payment link? It starts with https, or it is their Interac email.'; },
    plan(r, ctx, f) {
      const b = bookOf(ctx, r.bookId); const now = f.authorLink(r.bookId);
      if (now === r.link) return STOP(r.link ? 'That is their link already.' : 'There is no link to take off.');
      return { button: r.link ? 'Keep this link' : 'Take the link off', title: `Where to pay ${b.author || 'the author'}`, summary: `Payment link of ${b.author || 'the author'} ${r.link ? 'kept' : 'taken off'}`, says: [{ label: 'Book', text: b.title }, ...(now ? [{ label: 'It says now', text: now }] : []), ...(r.link ? [{ label: 'Becomes', text: r.link }] : [])], warn: r.link ? 'Your next payments to them go there. Be sure it came from the author.' : '', state: '', back: BACK };
    },
  },
  promised_to_pay: {
    about: 'invoice', ask: 'Which invoice is it?',
    read(press, args) { press.day = args.clear ? '' : day(args.date); return args.clear || press.day ? '' : 'Which day did they say they would pay?'; },
    plan(r, ctx, _f, [h]) {
      const i = h.rec;
      if (i.voided || i.status === 'paid') return STOP(`${i.num} is ${i.voided ? 'cancelled' : 'paid already'}.`);
      if ((i.remindAfter || '') === r.day) return STOP(r.day ? 'It waits until then already.' : 'It is not waiting for a day.');
      if (r.day && r.day <= ctx.today) return STOP('That day has gone by.');
      return { button: r.day ? `No reminders until ${shortDay(r.day)}` : 'Remind them again', title: r.day ? 'They promised to pay' : 'No longer waiting', summary: `Invoice ${i.num}: ${r.day ? `no reminder before ${shortDay(r.day)}` : 'reminders go out again'}`, says: [{ label: 'Invoice', text: i.num }, ...(i.remindAfter ? [{ label: 'It waits until', text: shortDay(i.remindAfter) }] : [])], warn: '', state: '', back: BACK };
    },
  },
  author_sent_it_all: settle((w, h) => ({ button: `${cash(w.total, w.cur)} arrived`, title: `${w.book.author || 'The author'} sent you the whole amount`, summary: `${cash(w.total, w.cur)} from ${w.book.author || 'the author'} for order ${h.rec.num} came in`, says: [...saleSays(h, w), { label: 'You will owe them', text: cash(w.share, w.cur) }], warn: 'Press it once the money is really with you. A payment through the app’s own link is noticed by itself.' })),
  author_kept_share: settle((w, h) => ({ button: `${cash(w.cut, w.cur)} arrived`, title: `${w.book.author || 'The author'} kept their share`, summary: `Order ${h.rec.num} settled: ${w.book.author || 'the author'} kept ${cash(w.share, w.cur)}, ${cash(w.cut, w.cur)} is yours`, says: [...saleSays(h, w), { label: 'They keep', text: cash(w.share, w.cur) }, { label: 'They sent you', text: cash(w.cut, w.cur) }], warn: 'Press it once your part is really with you.' })),
  author_kept_all: settle((w, h) => ({ button: `Let them keep ${cash(w.total, w.cur)}`, title: `${w.book.author || 'The author'} keeps everything`, summary: `Order ${h.rec.num} settled: ${w.book.author || 'the author'} keeps ${cash(w.total, w.cur)}`, says: [...saleSays(h, w), { label: 'You give up', text: cash(w.cut, w.cur) }], warn: 'You give up your part of this sale.', back: 'If they send it after all, ask me to write that down.' })),
  author_sent_it_after_all: {
    about: 'sale', ask: TRANSFER,
    plan(_r, ctx, f, [h]) {
      const p = f.keptAll(h.bookId, h.rec.num); const b = bookOf(ctx, h.bookId); const cur = getBookCurrencyCode(b);
      if (!p) return STOP('That sale was not settled as one the author kept in full.');
      const all = roundCents((Number(p.amount) || 0) + (Number(p.forgivenCut) || 0));
      return { button: `${cash(all, cur)} arrived`, title: `${b.author || 'The author'} sent it after all`, summary: `${cash(all, cur)} for order ${h.rec.num} came in after all`, says: [{ label: 'Book', text: b.title }, { label: 'Order', text: h.rec.num }, { label: 'You will owe them', text: `${cash(p.amount, cur)}, their share` }], warn: 'Press it once the money is really with you.', state: sign([p.id, p.amount]) };
    },
  },
  table_book: {
    about: 'table_book', maybe: true, ask: 'Which one is it?',
    read(press, args, _ctx, f) {
      const now = f.tableBooks.find((x) => x.id === press.id)?.rec;
      const cost = args.price === undefined ? now?.listPrice : price(args.price);
      const currency = args.currency ? code(args.currency) : now ? getBookCurrencyCode(now) : 'CAD';
      Object.assign(press, { title: text(args.title, 160) || now?.title || '', author: args.author === undefined ? now?.author || '' : text(args.author, 120), price: cost, currency, pay: args.link === true || args.payLink === true });
      if (!press.title) return 'What is it called?';
      if (!(cost > 0)) return 'What does it cost?';
      return currency ? '' : 'Which currency? Give its three letters.';
    },
    plan(r, _ctx, f, [h]) {
      if (r.pay && !f.stripe) return NO_STRIPE;
      const dear = cash(r.price, r.currency); const now = h?.rec;
      if (!h && f.tableBooks.some((x) => x.rec.title.toLowerCase() === r.title.toLowerCase())) return STOP(`${r.title} is at the till already. Say what should change about it.`);
      if (now && !r.pay && now.title === r.title && (now.author || '') === r.author && now.listPrice === r.price && getBookCurrencyCode(now) === r.currency) return STOP('It says that already.');
      const stale = !!now?.stripeLink && !r.pay && (now.listPrice !== r.price || getBookCurrencyCode(now) !== r.currency);
      return { button: now ? 'Save it' : 'Add it to the till', title: now ? `Change ${now.title}` : 'Something to sell at the table', summary: `“${r.title}” ${now ? 'changed' : 'added'} at the till, ${dear}`, says: [{ label: 'Title', text: r.title }, { label: 'By', text: r.author }, { label: 'Price', text: now && now.listPrice !== r.price ? `${cash(now.listPrice, getBookCurrencyCode(now))} becomes ${dear}` : dear }, ...(r.pay ? [{ label: 'Card payments', text: `A Stripe link for ${dear} is made for its QR code` }] : []), ...(stale ? [{ label: 'Its payment link', text: 'Taken off, because it is for the old price' }] : [])], warn: now ? '' : 'It shows only at the till, never in your catalogue or stock.', state: '', back: BACK, stale };
    },
  },
  remove_table_book: {
    about: 'table_book', ask: 'Which one is it?',
    plan: (_r, _ctx, _f, [h]) => ({ button: `Remove ${text(h.rec.title, 60)}`, title: 'Take something off the till', summary: `“${h.rec.title}” removed from the till`, says: [{ label: 'Price', text: cash(h.rec.listPrice, getBookCurrencyCode(h.rec)) }, { label: 'Sold so far', text: plural(h.rec.sold || 0, 'copy', 'copies') }], warn: h.rec.sold ? 'The count of what it sold goes with it.' : '', state: sign(h.rec.sold || 0) }),
  },
  keep_fair: {
    read(press, args, ctx) {
      press.name = text(args.name, 60);
      if (!/[a-z0-9]/i.test(press.name)) return 'What is the fair called?';
      const books = Array.isArray(args.books) ? args.books : [];
      if (!books.length) return 'Which books go, and how many of each?';
      if (books.some((b) => !Object.hasOwn(ctx.books || {}, String(b?.bookId ?? '')))) return 'One of those books is not in your list.';
      press.books = [...new Map(books.map((b) => [String(b.bookId), { id: String(b.bookId), copies: Math.max(0, Math.floor(Number(b.copies) || 0)), price: price(b.price) || 0 }])).values()];
      press.currency = args.currency ? code(args.currency) : '';
      return args.currency && !press.currency ? 'Which currency? Give its three letters.' : press.books.some((b) => b.price) && !press.currency ? 'Which currency are the door prices in?' : '';
    },
    plan(r, ctx, f) {
      const was = f.fairNamed(r.name);
      const line = (b) => `${bookOf(ctx, b.id)?.title || 'A book'}${b.copies ? `, ${b.copies}` : ''}${b.price ? ` at ${cash(b.price, r.currency)}` : ''}`;
      if (r.books.some((b) => !bookOf(ctx, b.id))) return STOP('One of those books is not in your list any more.');
      return { button: was ? 'Replace the saved fair' : 'Save this fair', title: r.name, summary: `Fair “${r.name}” saved: ${plural(r.books.length, 'book')}`, says: [{ label: 'Books', text: some(r.books.map(line), 15) }, ...(r.currency ? [{ label: 'Currency', text: r.currency }] : [])], warn: was ? `It takes the place of the ${was.name} you saved before.` : '', state: sign(was || ''), back: 'It is kept on this device, under Fair, Print sheets.' };
    },
  },
  delete_saved_fair: {
    about: 'saved_fair', ask: 'Which saved fair is it?',
    plan: (_r, _ctx, _f, [h]) => ({ button: `Delete ${h.rec.name}`, title: 'Delete a saved fair', summary: `Saved fair “${h.rec.name}” deleted`, says: [{ label: 'Books', text: String((h.rec.st || h.rec.qr).bookIds.length) }], warn: 'Its list of books, copies and door prices goes. Sales made there stay.', state: '' }),
  },
  till_rates: { plan: () => ({ button: 'Get today’s rates', title: 'Exchange rates at the till', summary: 'Exchange rates at the till brought up to date', says: [], warn: '', state: '', back: 'Prices in other currencies follow. Sales already made keep their own rate.' }) },
};

export const moneySteps = {
  name: 'money', opening: 'Your books are still opening. Try again in a moment.', kinds, steps,
  tool: {
    name: 'moneyStep',
    description: 'One step with being paid, on a card with one button only the owner presses. do: book_pay_link (a Stripe link at a book’s own price: bookId), amount_pay_link (for any amount: bookId, amount, currency), invoice_pay_link (an invoice id), author_pays_link (an author_transfer id: so the author can pay by card), ask_author_for_link (emails the author asking where to pay them: bookId), author_link (keeps that payment link or Interac email: bookId and link, or clear; only when the owner typed it), promised_to_pay (no reminders for an invoice until date, or clear: invoice id). When an author was paid by the customer (author_transfer id): author_sent_it_all, author_kept_share (they sent only the owner’s part), author_kept_all (the owner gives up their part); author_sent_it_after_all (a sale id that was settled as kept in full). table_book (something sold only at the till: title, author, price, currency, payLink true for a QR code; with its id to change it), remove_table_book (id), keep_fair (a fair’s sheets to use again: name, books with bookId, copies and door price, currency), delete_saved_fair (id), till_rates (today’s exchange rates).',
    parameters: {
      type: 'OBJECT', required: ['do'],
      properties: {
        do: { type: 'STRING', enum: Object.keys(steps) }, id: S, bookId: S, amount: N, currency: { ...S, description: 'Three letters' }, link: S, clear: { type: 'BOOLEAN' }, date: { ...S, description: 'YYYY-MM-DD' },
        title: S, author: S, price: N, payLink: { type: 'BOOLEAN' }, name: S, books: { type: 'ARRAY', items: { type: 'OBJECT', required: ['bookId'], properties: { bookId: S, copies: { type: 'INTEGER' }, price: N } } },
      },
    },
  },
};
