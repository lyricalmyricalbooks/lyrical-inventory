// Bookshops: what they owe, what they hold, and the visit itself. A shop is one shop here, whichever books it carries; its
// records stay one to a book, and every one is written by the same steps the desktop forms use (actions/).
import { BOOKS, states } from '../../core/store.js';
import { addShop, recordStoreSale, shipToStore, voidStoreEntry } from '../../actions/consignment-moves.js';
import { changeBook } from '../../actions/change-book.js';
import { oweShopSale, payShopSale } from '../../actions/invoice-paid.js';
import { on } from '../../lib/actions.js';
import { today } from '../../lib/calendar-day.js';
import { consignmentPaymentRecord, consignmentSaleAmounts, expectedConsignmentPayment, storeSaleCurrency } from '../../lib/consignment-fx.js';
import { PICKER_CURRENCIES, roundCents } from '../../lib/money.js';
import { S, btn, counter, coverOf, esc, field, ic, initials, list, many, mark, money, moneys, note, pageTop, big, pile, row, sec, seg, sheet, shortDate, tabTop, to, tool, cover } from './kit.js';
import { codeOf, counts, lately, owedByAll, shopOf, shops, titles, unpaidSales } from './shelf.js';

/** @typedef {import('./shelf.js').Shop} Shop */
const av = (/** @type {Shop} */ s) => `<span class="av">${initials(s.name)}</span>`;
/** @param {Shop} s */
const held = (s) => s.parts.filter((p) => (Number(p.st.outstanding) || 0) > 0);
/** @param {Shop} s */
const dueWords = (s) => (!s.owes ? 'Nothing owed' : s.late ? `Late since ${shortDate(s.due)}` : s.due ? `Due ${shortDate(s.due)}` : 'No invoice sent yet');

/** @returns {import('./kit.js').Screen} */
export function shopsScreen() {
  const all = shops(), owing = all.filter((s) => s.owes).sort((a, b) => Number(b.late) - Number(a.late) || (a.due || '9').localeCompare(b.due || '9')), k = S.pick.shops || (owing.length ? 'owe' : 'all');
  const sum = moneys(owedByAll(all)), late = k === 'owe' ? owing.find((s) => s.late) : null, shown = k === 'owe' ? owing.filter((s) => s !== late) : all;
  return {
    tab: 'shops', hd: tabTop('Shops'),
    bd: `${big(sum ? esc(sum) : all.length ? 'All paid' : 'No shops yet', sum ? 'waiting in bookshops' : all.length ? 'No shop owes you anything' : 'Add the first one and send it a box')}
      ${all.length ? seg('shops', [['owe', 'Owe you', owing.length], ['all', 'All shops', all.length]], owing.length ? 'owe' : 'all') : ''}
      ${late ? `<div class="late"><button type="button" class="top1" ${to('shop', late.key)}><span class="grow"><span class="b6 blk">${esc(late.name)}</span><span class="big blk">${esc(moneys(late.owed))}</span><span class="blk">${dueWords(late)}</span></span>${pile(held(late).map((p) => p.bookId), 'sm')}</button>${btn('Ask for it', sheet('ask', late.key), 'over full')}</div>` : ''}
      ${shown.length ? `<div class="list">${shown.map((s) => `<button type="button" class="row wr" ${to('shop', s.key)}>${av(s)}<span class="m"><span class="t">${esc(s.name)}</span><span class="d">${k === 'all' ? `${s.city ? `${esc(s.city)}, ` : ''}${many(s.copies, 'copy', 'copies')}` : dueWords(s)}</span></span>${k === 'all' ? pile(held(s).map((p) => p.bookId), 'sm') : `<span class="e">${esc(moneys(s.owed))}</span>`}</button>`).join('')}</div>` : k === 'owe' && !late ? note('Every shop is paid up.', 'ok') : ''}
      <div class="acts">${all.some((s) => s.copies) ? btn(`${ic('pin')}Visit a shop`, sheet('visit'), 'w') : ''}${btn(`${ic('plus')}Add a shop`, sheet('new-shop'), 'w')}</div>
      ${list([
    row({ t: 'Invoices', d: 'Sent, paid and late', pic: mark('doc'), act: to('invoices') }),
    row({ t: 'Every book in every shop', d: 'And what sold there', pic: mark('books'), act: to('pick', 'consignment') }),
  ])}`,
  };
}

/** @param {string} key @returns {import('./kit.js').Screen} */
export function shopScreen(key) {
  const s = shopOf(key);
  if (!s) return { hd: pageTop(''), bd: note('This shop isn’t here any more.') };
  const on_ = held(s), log = lately(s);
  const q = (/** @type {string} */ icon, /** @type {string} */ text, /** @type {string} */ act, off = false) => `<button type="button" class="q" ${act}${off ? ' disabled' : ''}>${ic(icon)}${text}</button>`;
  const link = (/** @type {string} */ icon, /** @type {string} */ text, /** @type {string} */ href, /** @type {string} */ id) => (href ? `<a class="q" href="${esc(href)}"${href.startsWith('http') ? ' target="_blank" rel="noopener"' : ''}>${ic(icon)}${text}</a>` : q(icon, text, tool('edit-shop', id)));
  const first = `${s.parts[0].bookId}:${s.parts[0].st.id}`;
  return {
    hd: pageTop(esc(s.name), `<button type="button" class="rb" ${sheet('shop', key)} aria-label="More">${ic('dots')}</button>`),
    bd: `<div class="card owes${s.late ? ' hot' : ''}"><p class="b6">${s.owes ? 'They owe you' : 'Nothing owed'}</p><div class="big">${esc(moneys(s.owed, money(0, codeOf(s.parts[0].bookId))))}</div><p>${s.owes ? dueWords(s) : `Keeps ${s.rate}% of each sale`}</p></div>
      <div class="qs">${q('tally', 'Count', to('visit', key), !on_.length)}${q('box', 'Send', to('send', key))}${link('phone', 'Call', s.phone ? `tel:${s.phone.replace(/[^\d+]/g, '')}` : '', first)}${link('pin', 'Map', s.address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(s.address)}` : '', first)}</div>
      ${sec('On their shelf', `<span class="sm">${many(s.copies, 'copy', 'copies')}</span>`)}
      ${on_.length ? list(on_.map((p) => row({ t: BOOKS[p.bookId].title, pic: coverOf(p.bookId, 'th'), end: String(p.st.outstanding), act: to('book', p.bookId) }))) : `<div class="card"><h2>No books there now</h2><p class="sm">Send a box to get started.</p></div>`}
      ${log.length ? sec('Lately') + list(log.map(({ bookId, e }) => row({ t: saidOf(e, bookId), d: shortDate(e.date), pic: coverOf(bookId, 'th sm0'), lo: true }))) : ''}`,
    ft: s.owes ? btn('They paid', sheet('got-paid', key), 'w') + btn('Ask for it', sheet('ask', key)) : btn(`${ic('box')}Send books`, to('send', key)),
  };
}
/** One line of the shop's story. @param {any} e @param {string} bookId */
function saidOf(e, bookId) {
  const n = many(Number(e.qty) || 0, 'copy', 'copies');
  if (e.type === 'Shipment') return `Sent ${n}`;
  if (e.type === 'Return') return `${n} came back`;
  return `Sold ${n}, ${money(Number(e.amountDue) || 0, codeOf(bookId))} ${e.status === 'pending' ? 'owed' : 'paid'}`;
}
/** @param {string} key @returns {import('./kit.js').Sheet} */
export function shopSheet(key) {
  const s = shopOf(key), r = (/** @type {string} */ t, /** @type {string} */ icon, /** @type {string} */ act) => row({ t, pic: ic(icon), act, lo: true });
  if (!s) return { t: 'Shop', b: '' };
  return {
    t: esc(s.name),
    b: list([
      held(s).length && r('Copies came back', 'back2', sheet('which', 'return-shop', key, 'Which book came back?')),
      r('Write an invoice', 'doc', sheet('which', 'invoice-shop', key, 'For which book?')),
      r('Everything that moved', 'history', sheet('which', 'ledger-shop', key, 'For which book?')),
      s.email && `<a class="row wr lo" href="mailto:${esc(s.email)}">${ic('mail')}<span class="m"><span class="t">Write to them</span><span class="d">${esc(s.email)}</span></span></a>`,
      r('Share, terms and address', 'percent', sheet('which', 'edit-shop', key, 'Its details in which book?')),
    ]),
  };
}
/** The app keeps a shop's record in each book, so its older forms ask which. Skipped when there is only one. @param {string} what @param {string} key @param {string} title @returns {import('./kit.js').Sheet} */
export function whichSheet(what, key, title) {
  const s = shopOf(key), parts = (s?.parts || []).filter((p) => what !== 'return-shop' || Number(p.st.outstanding) > 0);
  return { t: title, b: list(parts.map((p) => row({ t: BOOKS[p.bookId].title, d: `${many(Number(p.st.outstanding) || 0, 'copy', 'copies')} there`, pic: coverOf(p.bookId, 'th'), act: tool(what, `${p.bookId}:${p.st.id}`) }))) };
}
/** @returns {import('./kit.js').Sheet} */
export const visitSheet = () => ({ t: 'Where are you?', b: list(shops().filter((s) => s.copies).map((s) => row({ t: s.name, d: [s.city, many(s.copies, 'copy', 'copies')].filter(Boolean).join(', '), pic: av(s), act: to('visit', s.key) }))) });
/** @param {string} bookId @returns {import('./kit.js').Sheet} */
export const sendToSheet = (bookId) => ({
  t: 'Send to which shop?',
  b: list(shops().map((s) => row({ t: s.name, d: `${s.parts.filter((p) => p.bookId === bookId).reduce((n, p) => n + (Number(p.st.outstanding) || 0), 0) || 'None'} there now`, pic: av(s), act: on.click('openPhoneTool', 'box-for', s.key, bookId) })), 'No shops yet. Add one on Shops first.'),
});

// ── At the shop: count what is left, or type what they tell you ────

/** What one copy brings in here, or why the full form is needed. @param {string} bookId @param {any} st */
function saleTerms(bookId, st) {
  const code = codeOf(bookId), unit = Number(BOOKS[bookId].listPrice) || 0;
  if (storeSaleCurrency(st, code, [code, ...PICKER_CURRENCIES]) !== code) return { why: 'Sells in its own currency' };
  return unit > 0 ? { unit, code } : { why: 'This book has no price yet' };
}
/** @param {string} bookId @param {any} st @param {number} qty */
const amounts = (bookId, st, qty) => { const t = saleTerms(bookId, st); return t.unit ? consignmentSaleAmounts({ qty, unitPrice: t.unit, commission: st.rate, bookCur: t.code }) : null; };

/** @param {string} key @returns {import('./kit.js').Screen} */
export function visitScreen(key) {
  const s = shopOf(key);
  if (!s) return { hd: pageTop('', '', 'x'), bd: note('This shop isn’t here any more.') };
  const left = (S.pick.visit || 'left') === 'left', tray = S.tray[`visit:${key}`] || {}, n = Object.values(tray).reduce((a, b) => a + b, 0);
  /** @type {Record<string, number>} */
  const sum = {};
  for (const p of s.parts) { const a = tray[p.bookId] ? amounts(p.bookId, p.st, tray[p.bookId]) : null; if (a) { const c = codeOf(p.bookId); sum[c] = roundCents((sum[c] || 0) + a.due); } }
  return {
    hd: pageTop(esc(s.name), '', 'x'),
    bd: `<h1 class="ask">${left ? 'What’s left on the shelf?' : 'What did they sell?'}</h1>${seg('visit', [['left', 'I’m counting'], ['sold', 'They told me']], 'left')}
      <div class="list">${held(s).map((p) => {
    const q = Number(p.st.outstanding) || 0, c = tray[p.bookId] || 0, t = saleTerms(p.bookId, p.st), name = BOOKS[p.bookId].title;
    const said = t.why || (left ? (c ? `${c} sold` : `${q} last time`) : `${q} there, ${money(t.unit || 0, t.code || 'CAD')} each`);
    const end = t.why ? btn('Open', tool('sale-shop', `${p.bookId}:${p.st.id}`), 'i s') : left
      ? `<span class="ct"><button type="button" ${on.click('showPhoneStep', `visit:${key}`, p.bookId, 1, q)} aria-label="One fewer left of ${esc(name)}"${c >= q ? ' disabled' : ''}>${ic('minus')}</button><b>${q - c}</b><button type="button" ${on.click('showPhoneStep', `visit:${key}`, p.bookId, -1, q)} aria-label="One more left of ${esc(name)}"${c ? '' : ' disabled'}>${ic('plus')}</button></span>`
      : counter(c, `visit:${key}`, p.bookId, q, name);
    return `<div class="row wr">${coverOf(p.bookId, 'th')}<span class="m"><span class="t">${esc(name)}</span><span class="d${left && c ? ' good b6' : ''}">${esc(said)}</span></span>${end}</div>`;
  }).join('') || '<p class="quiet">They have no copies to count.</p>'}</div>
      <p class="sm pad">Each one counts at the book’s full price, less their ${s.rate}%. If they sold it for less, use the full form from the shop’s ${ic('dots', 'in')} menu.</p>`,
    ft: `<button type="button" class="bar" ${on.click('phoneShopSold', key)}${n ? '' : ' disabled'}><span>${many(n, 'copy', 'copies')} sold<small>After their ${s.rate}%</small></span><b>${n ? esc(moneys(sum)) : 'Save'}</b></button>`,
  };
}
/** Each step is its own record, as on the desktop; `undo` takes all of them back. @param {string} key */
export function saveSold(key) {
  const s = shopOf(key), tray = S.tray[`visit:${key}`] || {};
  if (!s) return null;
  /** @type {{ bookId: string, e: any, qty: number }[]} */
  const done = [];
  for (const p of s.parts) {
    const qty = Math.min(tray[p.bookId] || 0, Number(p.st.outstanding) || 0), a = qty > 0 ? amounts(p.bookId, p.st, qty) : null;
    if (a) done.push({ bookId: p.bookId, qty, e: recordStoreSale(p.bookId, p.st.id, { qty, amountDue: a.due, date: today(), notes: '' }).entry });
  }
  delete S.tray[`visit:${key}`];
  const sold = done.map((d) => [d.bookId, Math.min(d.qty, counts(d.bookId).here)]).filter(([, n]) => Number(n) > 0);
  S.tray[`refill:${key}`] = Object.fromEntries(sold);
  return { n: done.reduce((n, d) => n + d.qty, 0), undo: () => done.forEach((d) => voidStoreEntry(d.bookId, d.e)) };
}
/** @param {string} key @returns {import('./kit.js').Sheet} */
export function afterSheet(key) {
  const s = shopOf(key), refill = Object.values(S.tray[`refill:${key}`] || {}).reduce((a, b) => a + b, 0);
  if (!s) return { t: 'Saved', b: '' };
  return {
    t: `They owe ${esc(moneys(s.owed))}`,
    b: `<p class="under1">Saved. While you’re here:</p>${list([
      refill && row({ t: 'Fill the gap', d: `${many(refill, 'copy', 'copies')} to replace what sold`, pic: mark('box'), act: on.click('openPhoneTool', 'refill', key) }),
      row({ t: 'They paid me', d: 'Cash, cheque or transfer', pic: mark('cash'), act: sheet('got-paid', key) }),
      row({ t: 'Write the invoice', d: 'With the sales you just counted', pic: mark('doc'), act: sheet('ask', key) }),
    ])}`,
    f: btn('Done', on.click('closePhoneScreen'), 'k full'),
  };
}

// ── A box for a shop ───────────────────────────────────

/** @param {string} key @returns {import('./kit.js').Screen} */
export function sendScreen(key) {
  const s = shopOf(key);
  if (!s) return { hd: pageTop('', '', 'x'), bd: note('This shop isn’t here any more.') };
  const tray = S.tray[`send:${key}`] || {}, n = Object.values(tray).reduce((a, b) => a + b, 0), can = titles().filter((b) => counts(b.id).here > 0);
  return {
    hd: pageTop('What’s in the box?', '', 'x'),
    bd: `<p class="sm mid pad">For ${esc(s.name)}</p><div class="list">${can.map((b) => { const c = counts(b.id), there = s.parts.filter((p) => p.bookId === b.id).reduce((x, p) => x + (Number(p.st.outstanding) || 0), 0); return `<div class="row wr">${cover(b, 'th')}<span class="m"><span class="t">${esc(b.title)}</span><span class="d">${c.here} here${there ? `, ${there} there` : ''}</span></span>${counter(tray[b.id] || 0, `send:${key}`, b.id, c.here, b.title)}</div>`; }).join('') || '<p class="quiet">There are no copies here to send.</p>'}</div>`,
    ft: `<button type="button" class="bar" ${on.click('phoneSendBooks', key)}${n ? '' : ' disabled'}><span>${many(n, 'copy', 'copies')}<small>They leave your shelf today</small></span><b>Send</b></button>`,
  };
}
/** @param {string} key */
export function saveBox(key) {
  const s = shopOf(key), tray = S.tray[`send:${key}`] || {};
  if (!s) return null;
  /** @type {{ bookId: string, e: any }[]} */
  const done = [];
  let n = 0;
  for (const [bookId, want] of Object.entries(tray)) {
    const qty = Math.min(want, counts(bookId).here);
    if (!(qty > 0)) continue;
    let st = s.parts.find((p) => p.bookId === bookId)?.st;
    const like = s.parts[0].st;
    // A book the shop hasn't carried before: the shop's details go along, so its first box has somewhere to go.
    const e = changeBook(bookId, 'Copies sent to a shop', () => {
      if (!st) {
        st = addShop(bookId, { ...pickFields(like), name: s.name, rate: Number(like.rate) });
        // The money it sells in goes along too, unless that is the book's own.
        if (like.currency && like.currency !== codeOf(bookId)) st.currency = like.currency;
      }
      return shipToStore(bookId, st.id, { qty, rate: Number(st.rate), date: today() });
    }).result;
    done.push({ bookId, e }); n += qty;
  }
  delete S.tray[`send:${key}`]; delete S.tray[`refill:${key}`];
  return { n, undo: () => done.forEach((d) => voidStoreEntry(d.bookId, d.e)) };
}
const pickFields = (/** @type {any} */ st) => Object.fromEntries(['contact', 'email', 'phone', 'address', 'city', 'region', 'postal', 'country', 'website', 'terms', 'notes'].map((f) => [f, st[f] || '']));

// ── Money from a shop ──────────────────────────────────

/** A record's number is only its own within one book. @param {{ bookId: string, e: any }} r */
const rowKey = (r) => `${r.bookId}:${r.e.id}`;
/** @param {string} key @returns {import('./kit.js').Sheet} */
export function paidSheet(key) {
  const s = shopOf(key), rows = s ? unpaidSales(s) : [];
  if (!s || !rows.length) return { t: 'They paid', b: note(s?.owes ? 'The app has a balance for this shop but no unpaid sale to match it with. The full page shows where it comes from.' : 'Nothing is waiting to be paid.'), f: s ? btn('Open the full page', to('page', `consignment/${s.parts[0].bookId}`), 'k full') : '' };
  const off = S.tray[`unpaid:${key}`] || {}, take = rows.filter((r) => !off[rowKey(r)]);
  /** @type {Record<string, number>} */
  const sum = {};
  for (const r of take) { const due = expectedConsignmentPayment(r.e, codeOf(r.bookId)); sum[due.currency] = roundCents((sum[due.currency] || 0) + due.amount); }
  return {
    t: 'What did they pay for?',
    b: `${rows.map(({ bookId, e }) => { const due = expectedConsignmentPayment(e, codeOf(bookId)), k = rowKey({ bookId, e }); return `<button type="button" class="pick" ${on.click('showPhoneStep', `unpaid:${key}`, k, off[k] ? -1 : 1, 1)} aria-pressed="${!off[k]}"><span class="box">${ic('check')}</span><span class="m"><span class="b6 blk">${esc(BOOKS[bookId].title)}</span><span class="sm blk">${esc(`${many(Number(e.qty) || 0, 'copy', 'copies')}, ${shortDate(e.date)}${e.invoiceNum ? `, ${e.invoiceNum}` : ''}`)}</span></span><span class="num b6">${esc(money(due.amount, due.currency))}</span></button>`; }).join('')}
      ${take.length === 1 ? `<button type="button" class="tag" ${tool('paid-other', `${take[0].bookId}:${take[0].e.id}`)}>A different amount came in${ic('next')}</button>` : ''}`,
    f: btn(take.length ? `They paid ${esc(moneys(sum))}` : 'Pick at least one', on.click('phoneShopPaid', key), 'k full', !take.length),
  };
}
/** @param {string} key */
export function savePaid(key) {
  const s = shopOf(key), off = S.tray[`unpaid:${key}`] || {};
  if (!s) return null;
  /** @type {{ bookId: string, e: any, owed: number, inv: any }[]} */
  const done = [];
  for (const { bookId, e } of unpaidSales(s)) {
    if (off[rowKey({ bookId, e })]) continue;
    const code = codeOf(bookId), due = expectedConsignmentPayment(e, code);
    // A sale made in the shop's own currency is paid in it. Its own rate holds only while it still gives what is owed:
    // when a book changes currency the sum owed is restated and the sale's rate is not.
    const owed = Number(e.amountDue) || 0, was = Number(e.sale?.rate), fxRate = roundCents(due.amount * was) === roundCents(owed) ? was : owed / due.amount;
    const rec = due.currency === code && roundCents(due.amount) === roundCents(owed) ? null : consignmentPaymentRecord({ amountDue: owed, bookCur: code, payCur: due.currency, payAmount: due.amount, fxRate, date: today() });
    const inv = invoiceFor(bookId, e), before = inv && { id: inv.id, status: inv.status, link: inv.stripe?.url || '' };
    const out = payShopSale(bookId, e, rec).result;
    // The last sale on an invoice marks the invoice paid too, so taking it back has to open that again.
    if (out.ok) done.push({ bookId, e, owed: out.owed || 0, inv: before && before.status !== 'paid' && inv.status === 'paid' ? { ...before, paidAt: inv.paidAt } : null });
  }
  delete S.tray[`unpaid:${key}`];
  return { n: done.length, undo: () => done.forEach(oweAgain) };
}
const invoiceFor = (/** @type {string} */ bookId, /** @type {any} */ e) => e.invoiceId && (states[bookId]?.invoices || []).find((/** @type {any} */ i) => i.id === e.invoiceId);
/** A payment written down by mistake: the sale is owed again, and so is the invoice it settled. @param {{ bookId: string, e: any, owed: number, inv: any }} d */
function oweAgain({ bookId, e, owed, inv }) {
  changeBook(bookId, 'Shop payment taken back', (s) => {
    oweShopSale(bookId, e, owed);
    delete e.payment;
    const now = inv && s.invoices.find((/** @type {any} */ i) => i.id === inv.id);
    if (!now || now.status !== 'paid' || now.paidAt !== inv.paidAt) return;
    now.status = inv.status; delete now.paidAt; delete now.paidMethod;
    // Paying switched its Stripe link off for good, so a dead one isn't left on it.
    if (inv.link && now.stripe?.url === inv.link) { delete now.stripe; if (now.paymentLink === inv.link) now.paymentLink = ''; }
  });
}
/** Asking never sends anything by itself: it opens the invoice, with its email and reminder buttons. @param {string} key @returns {import('./kit.js').Sheet} */
export function askSheet(key) {
  const s = shopOf(key), parts = (s?.parts || []).filter((p) => (Number(p.st.amountOwed) || 0) > 0.004);
  return {
    t: `Ask ${esc(s?.name || '')}`,
    b: `<p class="under1">Open the invoice to email it or remind them. If there isn’t one yet, it is written from what they sold, for you to check.</p>${list(parts.map((p) => row({ t: BOOKS[p.bookId].title, d: 'Open or write the invoice', pic: coverOf(p.bookId, 'th'), end: esc(money(Number(p.st.amountOwed), codeOf(p.bookId))), act: tool('ask-shop', `${p.bookId}:${p.st.id}`) })))}`,
  };
}

// ── A new shop ─────────────────────────────────────────

/** @returns {import('./kit.js').Sheet} */
export const newShopSheet = () => ({
  t: 'Add a shop',
  b: `${field('Name', 'shop-name', 'placeholder="Shop name"')}${field('City', 'shop-city')}${field('Email', 'shop-email', 'type="email" inputmode="email"')}${field('What they keep of each sale, in %', 'shop-rate', 'inputmode="decimal" placeholder="40"')}<p class="sm">Next you pick what goes in their first box. Their address can wait.</p>`,
  f: btn('Next: their first box', on.click('phoneAddShop'), 'k full'),
});
/** The shop starts with the first book there is a copy of; each book in its first box adds it there too. @returns {string} its key, or why not, after a ! */
export function saveShop() {
  const name = (S.typed['shop-name'] || '').trim(), rate = (S.typed['shop-rate'] || '').trim() === '' ? 40 : Number(S.typed['shop-rate']);
  if (!name) return '!Type the shop’s name first.';
  if (!(rate >= 0 && rate <= 100)) return '!What they keep has to be between 0 and 100.';
  if (shopOf(name.toLowerCase())) return '!You already have a shop with that name.';
  const first = titles().find((b) => counts(b.id).here > 0) || titles()[0];
  if (!first) return '!Add a book first.';
  addShop(first.id, { name, rate, city: S.typed['shop-city'], email: S.typed['shop-email'] });
  for (const k of ['name', 'city', 'email', 'rate']) delete S.typed[`shop-${k}`];
  return name.toLowerCase();
}
