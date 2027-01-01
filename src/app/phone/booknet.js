// BookNet: which books are in the file, what is missing, where BookNet and the app differ, and the file itself. The reading, the
// file and the form with a book's details are features/booknet.js.
import { on } from '../../lib/actions.js';
import { bookNetScreen } from '../../core/lazy-screens.js';
import { big, btn, cover, esc, ic, list, loading, many, note, pageTop, row, sec, tool } from './kit.js';

let asked = false, failed = false;
/** What BookNet has and what the app has, read once each time the screen is opened afresh. */
function ready() {
  const m = bookNetScreen.module(), now = m?.bookNetNow();
  if (!now && !asked) {
    asked = true; failed = false;
    void bookNetScreen.get().then((x) => x.openBookNetDetails()).catch(() => { failed = true; }).finally(() => { asked = false; dispatchEvent(new Event('website-link-changed')); });
  }
  return now && m ? { m, now } : null;
}
export const bookNetAgain = () => { failed = false; };
const shelfBook = (/** @type {any} */ e, /** @type {any} */ m) => e.book || { id: '', title: m.nameOf(e) };
/** @param {string} iso */
const day = (iso) => new Date(iso).toLocaleDateString('en-CA', { month: 'long', day: 'numeric' });

/** @returns {import('./kit.js').Screen} */
export function bookNetHome() {
  const got = failed ? null : ready();
  if (!got) return { hd: pageTop('BookNet'), bd: failed ? `${note('Your BookNet details couldn’t be loaded. Check your connection.', 'hot')}<div class="acts">${btn('Try again', tool('booknet-again'), 'k w')}</div>` : loading('Opening BookNet') };
  const { m, now } = got, inFile = now.entries.filter((/** @type {any} */ e) => e.included), out = now.entries.filter((/** @type {any} */ e) => !e.included);
  const checks = inFile.flatMap((/** @type {any} */ e) => e.diffs.filter((/** @type {any} */ d) => !d.kept).map((/** @type {any} */ d) => ({ e, d, w: m.checkWords(e, d) })));
  const under = now.last ? `${now.changed ? `${many(now.changed, 'book has', 'books have')} changed since` : 'Nothing has changed since'} your last file, ${day(now.last.at)}` : 'No file made in the app yet';
  return {
    hd: pageTop('BookNet'),
    bd: `${big(`${many(inFile.length, 'book')} ready`, esc(under))}
      ${checks.length ? sec('BookNet and the app differ') + checks.map(({ e, d, w }) => `<div class="card"><p class="b6">${esc(m.nameOf(e))}</p><p class="in1">${esc(w.say)}</p><div class="acts">${btn(esc(w.fix), w.act === 'booknet.edit' ? tool('booknet-book', e.id, w.at) : on.click('phoneBookNetUse', e.id, d.field, w.act === 'booknet.isbnToApp' ? 'isbn' : 'app'), 'k w s')}${btn('Keep both', on.click('phoneBookNetUse', e.id, d.field, 'keep'), 'i s')}</div></div>`).join('') : ''}
      ${out.length ? sec('Left out') + list(out.map((/** @type {any} */ e) => row({ t: m.nameOf(e), d: e.record.leaveOut ? 'You chose to leave it out' : e.blocks.map((/** @type {any} */ b) => b.text).join(' '), warn: !e.record.leaveOut, pic: cover(shelfBook(e, m), 'th'), act: tool('booknet-book', e.id) }))) : ''}
      ${sec('In the file')}${list(inFile.map((/** @type {any} */ e) => row({ t: m.nameOf(e), d: [`CA$${e.title.price_cad}`, e.title.availability.label].join(', '), pic: cover(shelfBook(e, m), 'th'), end: now.touched.includes(e.id) ? '<span class="pill a">Changed</span>' : '', act: tool('booknet-book', e.id) })), 'No book is ready yet.')}
      ${sec('How to send it')}<div class="card"><ol class="steps"><li>Save the file. Leave its name as it is.</li><li>On a computer, open FileZilla and connect to BookNet.</li><li>Drag the file into the <b>onix</b> folder.</li><li>For a new book, drag its cover into the <b>image</b> folder too, named with the ISBN.</li></ol></div>`,
    ft: btn(`${ic('down')}Save the BookNet file`, tool('booknet-file'), 'k w', !inFile.length),
  };
}
