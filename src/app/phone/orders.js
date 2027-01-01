// Website orders: what came in by itself, older ones found in the email, and the check that every book's records are where they
// belong. The link, the email and the check are features/website-link.js and website-orders.js, the same as on the desktop page.
import { BOOKS } from '../../core/store.js';
import { on } from '../../lib/actions.js';
import { websiteAdmin } from '../../lib/app-switch.js';
import { websiteLinkView } from '../../features/website-link.js';
import { emailOrders } from '../../features/website-orders.js';
import { big, btn, clock, cover, coverOf, esc, ic, list, longDate, many, mark, money, note, pageTop, row, sec, sheet, shortDate, to, tool } from './kit.js';
import { salesWhere, saleRow } from './history.js';
import { codeOf, titles } from './shelf.js';

const MOST = 6;
/** @param {string} iso */
const when = (iso) => { const t = Date.parse(iso); return Number.isNaN(t) ? '' : `${shortDate(new Date(t).toLocaleDateString('en-CA'))}, ${clock(t)}`; };

/** @param {ReturnType<typeof websiteLinkView>} link */
function storage(link) {
  const check = link.storage, again = btn(link.checking ? 'Checking…' : check ? 'Check again' : 'Check now', tool('storage-check'), 'i w s', link.checking);
  const all = check?.books || [], good = all.filter((b) => b.status === 'ok'), odd = all.filter((b) => b.status !== 'ok'), missing = odd.filter((b) => b.status === 'missing');
  const head = !check ? 'Not checked yet on this phone.' : odd.length ? `${good.length} of ${all.length} books have every record in the new storage.` : `All ${all.length} books have every record. Checked ${when(check.at)}.`;
  return `<div class="card"><h2>${check && !odd.length ? 'All there' : check ? 'Needs a look' : 'Storage check'}</h2><p class="sm in1">${esc(head)}</p>${missing.map((b) => `<p class="in1"><span class="b6">${esc(b.title)}</span> has ${many(b.missing.length, 'record')} only in the old storage.</p>`).join('')}
    ${odd.filter((b) => b.status !== 'missing').map((b) => `<p class="in1"><span class="b6">${esc(b.title)}</span>: ${b.status === 'old-storage' ? 'moves by itself the next time the app opens online' : b.status === 'unreadable' ? 'couldn’t be read just now' : 'didn’t load'}.</p>`).join('')}
    <div class="acts">${missing.length ? btn('Look at them', to('page', `website/${missing[0].id}`), 'k w s') : ''}${again}</div></div>`;
}

/** @returns {import('./kit.js').Screen} */
export function ordersScreen() {
  const link = websiteLinkView(), mail = emailOrders(), first = titles()[0]?.id || '', came = salesWhere((h) => h.chan === 'Website').slice(0, MOST), todo = link.needYou + mail.found.length;
  return {
    hd: pageTop('Website orders', `<a class="rb" href="${esc(websiteAdmin())}" target="lm-website-admin" rel="noopener" aria-label="Open the website admin">${ic('link')}</a>`),
    bd: `${big(todo ? `${todo} to look at` : link.on ? esc(link.status.word) : 'Website orders', link.on ? esc(link.status.text) : 'The website link starts once your books are open')}
      ${link.needYou ? `<div class="late"><p class="b6">${many(link.needYou, 'order needs', 'orders need')} you</p><p class="in1">The website couldn’t match ${link.needYou === 1 ? 'it' : 'them'} by itself.</p><div class="acts">${btn('Look at it', to('page', `website/${first}`), 'over full')}</div></div>` : ''}
      ${came.length ? sec('Came in', `<button type="button" ${on.click('showPhoneWebsiteSales')}>All of them</button>`) + `<div class="list">${came.map((s) => saleRow(s, [s.who, shortDate(s.date)].filter(Boolean).join(', '))).join('')}</div>` : ''}
      ${sec('Older ones, in your email')}${mail.found.length ? list(mail.found.map((o) => row({ t: [o.orderNum, o.shipName || o.customer].filter(Boolean).join(', '), d: `${o.qty > 1 ? `${o.qty} × ` : ''}${BOOKS[o.bookId]?.title || 'A book'}`, pic: coverOf(o.bookId, 'th'), end: esc(money(Number(o.price) * o.qty, codeOf(o.bookId))), act: sheet('email-order', String(o.id)) }))) : `<div class="card"><p>${mail.looking ? 'Looking through your email…' : mail.last ? `Nothing new. Last looked ${esc(when(mail.last))}.` : 'Orders from before the website was linked can be found in their confirmation emails.'}</p></div>`}
      <div class="acts">${btn(`${ic('mail')}${mail.looking ? 'Looking…' : 'Look in my email'}`, sheet('email-book'), 'w', mail.looking)}</div>
      ${sec('Your records')}${storage(link)}
      ${list([row({ t: 'One book’s orders', d: 'With parcels, addresses and what was hidden', pic: mark('books'), act: to('pick', 'website') })])}`,
  };
}
/** @returns {import('./kit.js').Sheet} */
export const emailBookSheet = () => ({
  t: 'Orders of which book?',
  b: `<p class="under1">Each email is matched to the book it names. One that names none counts for the book you pick here.</p>${list(titles().map((b) => row({ t: b.title, d: b.author || '', pic: cover(b, 'th'), act: tool('look-in-email', b.id) })))}`,
});
/** @param {string} id @returns {import('./kit.js').Sheet} */
export function emailOrderSheet(id) {
  const o = emailOrders().found.find((x) => String(x.id) === id), b = o && BOOKS[o.bookId];
  if (!o || !b) return { t: 'Order', b: note('This one is already in the books.', 'ok') };
  const where = [o.shipCity, o.shipCountry].filter(Boolean).join(', ');
  return {
    t: esc(o.orderNum || 'An order'),
    b: `${list([
      row({ t: b.title, d: many(o.qty, 'copy', 'copies'), pic: cover(b, 'th'), end: esc(money(Number(o.price) * o.qty, codeOf(o.bookId))) }),
      row({ t: o.shipName || o.customer || 'No name in the email', d: where, lo: true }),
      o.date && o.date !== '—' ? row({ t: longDate(o.date), lo: true }) : '',
    ])}<p class="sm in1">Putting it in takes ${many(o.qty, 'copy', 'copies')} off your shelf and adds the sale. Is it the right book? If not, hide it here and add the sale by hand.</p>`,
    f: btn('Hide it', on.click('phoneHideOrder', String(o.orderNum)), 'i w') + btn('Put it in', on.click('phoneEmailOrder', String(o.id))),
  };
}
