// Everyone who bought a book, and the newsletter list. Who counts, what they spent and who has left the list is worked out by
// features/customers.js; writing and sending a newsletter is its own page.
import { now as value, on } from '../../lib/actions.js';
import { foldText } from '../../lib/app-search.js';
import { _isCustomerSuppressed, buildCustomerList, campaignsNow, mailingListHas, mailingSubsArray } from '../../features/customers.js';
import { S, app, big, btn, chips, choose, coverOf, dots, esc, figures, ic, initials, item, list, many, moneys, note, pageTop, row, sec, sheet, shortDate, to, tool } from './kit.js';

const MOST = 120;
const spent = (/** @type {any} */ p) => Object.values(p.spend || {}).reduce((/** @type {number} */ a, b) => a + Number(b || 0), 0);
const left = (/** @type {any} */ p) => _isCustomerSuppressed(p.email);
/** Buyers, and readers who never bought. */
function everyone() {
  const buyers = buildCustomerList(), known = new Set(buyers.map((p) => p.email.toLowerCase()));
  return { buyers, readers: mailingSubsArray().filter((p) => !known.has(String(p.email).toLowerCase())) };
}
const KEEP = { back: (/** @type {any} */ p) => p.orders > 1, news: (/** @type {any} */ p) => mailingListHas(p.email) && !left(p), left };
/** @param {any} p */
const line = (p) => row({ t: p.name || p.email, d: [p.orders ? many(p.orders, 'order') : 'Reader, no order yet', p.last ? shortDate(p.last) : '', left(p) ? 'left the list' : ''].filter(Boolean).join(', '), pic: `<span class="av">${initials(p.name || p.email)}</span>`, end: esc(moneys(p.spend || {})), act: to('person', p.email) });
/** The rows that fit what is typed and picked. */
export function peopleList() {
  const { buyers, readers } = everyone(), k = S.pick.people || '', q = foldText(S.typed.people || ''), sort = S.pick.peoplesort || 'new';
  const all = (k === 'news' || k === 'left' || q ? [...buyers, ...readers] : buyers).filter((p) => !KEEP[k] || KEEP[k](p)).filter((p) => !q || foldText(p.name || '').includes(q) || foldText(p.email).includes(q));
  const shown = sort === 'most' ? [...all].sort((a, b) => spent(b) - spent(a)) : sort === 'name' ? [...all].sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email)) : all;
  return `${list(shown.slice(0, MOST).map(line), q ? 'Nobody matches that.' : 'Nobody here yet.')}${shown.length > MOST ? `<p class="sm pad">The first ${MOST} of ${shown.length}. Type a name to find someone.</p>` : ''}`;
}
/** @returns {import('./kit.js').Screen} */
export function peopleScreen() {
  const { buyers, readers } = everyone(), news = [...buyers, ...readers].filter(KEEP.news).length, again = buyers.filter(KEEP.back).length, gone = [...buyers, ...readers].filter(left).length;
  const lost = Number(/** @type {any} */ (buyers)._noEmail || 0), drafts = campaignsNow().filter((c) => c.status !== 'sent').length;
  return {
    hd: pageTop('Customers', dots(sheet('people'))),
    bd: `${big(buyers.length === 1 ? '1 person' : `${buyers.length.toLocaleString('en-CA')} people`, [again ? `${again} came back` : '', `${news} on the newsletter`].filter(Boolean).join(', '))}
      <label class="find fullw">${ic('search')}<span class="vh">Name or email</span><input id="ph-people-find" value="${esc(S.typed.people || '')}" ${on.input('showPhoneFound', 'people', value('value'))} placeholder="Name or email" autocomplete="off" enterkeyhint="search"></label><div class="in1"></div>
      ${chips('people', [['', 'Buyers', buyers.length], ['back', 'Came back', again], ['news', 'Newsletter', news], ...(gone ? [/** @type {[string, string, number]} */ (['left', 'Left the list', gone])] : [])], '')}
      <div data-found>${peopleList()}</div>
      ${lost ? `<p class="sm pad">${many(lost, 'sale')} had no email, so ${lost === 1 ? 'it isn’t' : 'they aren’t'} here.</p>` : ''}
      ${sec('Newsletter')}<div class="apps">${app('Newsletters', 'mail', tool('people-page', 'campaign'), drafts)}${app('The list', 'people', tool('people-page', 'mailing'))}${app('From Stripe', 'card', tool('people-stripe'))}</div>`,
  };
}
/** @returns {import('./kit.js').Sheet} */
export const peopleMore = () => ({
  t: 'Customers',
  b: `${choose('First in the list', 'peoplesort', [['new', 'Newest'], ['most', 'Spent most'], ['name', 'Name']], 'new')}
    ${list([item('Copy every buyer’s email', 'copy', tool('people-copy'), 'Without the ones who left the list'), item('Add every buyer to the newsletter', 'plus', on.click('phoneAllReaders'), 'Without the ones who left the list'), item('The full page', 'layers', to('page', 'customers'), 'More filters, and a spreadsheet')])}`,
});
/** @param {string} email @returns {import('./kit.js').Screen} */
export function personScreen(email) {
  const { buyers, readers } = everyone(), p = [...buyers, ...readers].find((x) => x.email === email);
  if (!p) return { hd: pageTop('Customer'), bd: note('They aren’t in the list any more.') };
  const off = left(p), on_ = mailingListHas(email), ids = [...(p.bookIds || [])];
  return {
    hd: pageTop('Customer'),
    bd: `${big(esc(p.name || p.email), p.name ? esc(p.email) : '')}
      ${figures([[String(p.orders || 0), p.orders === 1 ? 'order' : 'orders'], [esc(moneys(p.spend || {}, '0')), 'spent'], [p.last ? shortDate(p.last) : 'Never', 'last one']])}
      ${ids.length ? sec('What they bought') + list(ids.map((id) => { const t = [...(p.books || [])][ids.indexOf(id)] || ''; return row({ t, pic: coverOf(id, 'th'), act: tool('history', id, p.name || p.email) }); })) : ''}
      ${sec('Newsletter')}<button type="button" class="pick" ${on.click('phoneReader', email, !on_)} aria-pressed="${on_ && !off}"${off ? ' disabled' : ''}><span class="box">${ic('check')}</span><span class="m"><span class="b6 blk">On the newsletter</span><span class="sm blk">${off ? 'They left the list' : on_ ? 'They get what you send' : 'They don’t get it'}</span></span></button>
      <button type="button" class="pick" ${on.click('phoneNoMail', email)} aria-pressed="${off}"><span class="box">${ic('check')}</span><span class="m"><span class="b6 blk">Don’t email them</span><span class="sm blk">For someone who asked to be left out</span></span></button>`,
    ft: `${btn('Copy email', tool('copy-text', email), 'w')}<a class="b k w" href="mailto:${esc(encodeURI(email).replace(/[?#&]/g, encodeURIComponent))}">${ic('mail')}Write</a>`,
  };
}
