// What the buttons about to-dos, customers, BookNet and the open call do. Each is that page's own step.
import { bookNetScreen, openCallScreen } from '../../core/lazy-screens.js';
import { OC_STAGES } from '../../lib/opencall.js';
import { screens } from '../../core/screens.js';
import { recallDismissedSignal, rememberDismissedSignal } from '../../features/attention.js';
import { _custEmailKey, _isCustomerSuppressed, addAllBuyersToMailingList, addBuyerToMailingList, addSubscribers, buildCustomerList, customerPullStripe, removeFromMailingList, switchCustomersSubTab, toggleCustomerSuppress } from '../../features/customers.js';
import { restoreDismissedTodoSignals } from '../../features/todo-actions.js';
import { bookNetAgain } from './booknet.js';
import { quietly } from './frame.js';
import { back, closeSheet, go, hashOf, top } from './nav.js';
import { copy } from './press-money.js';
import { once } from './press-tax.js';
import { redraw, saved, say } from './shell.js';

const hush = () => document.getElementById('toast')?.classList.remove('show');
const call = (/** @type {string} */ name, /** @type {any[]} */ ...args) => Promise.resolve(openCallScreen.call(name, ...args)).then(redraw, (e) => { console.error(e); redraw(); });
/** The open call's own page, then a part of it. @param {(m: any) => void} then */
function callPage(then) {
  go(hashOf('page', 'opencall'));
  once(() => { const m = openCallScreen.module(); if (!m || !document.getElementById('oc-list')?.children.length) return false; quietly(() => then(m)); return true; });
}

/** @type {Record<string, (...args: any[]) => void>} */
export const MORE_TOOLS = {
  'todo-back': () => { restoreDismissedTodoSignals(); hush(); redraw(); },
  'booknet-again': () => { bookNetAgain(); redraw(); },
  'booknet-book': (id, at) => quietly(() => bookNetScreen.module()?.openBookNetEntry(id, at)),
  'booknet-file': () => { void Promise.resolve(bookNetScreen.call('download')).then(redraw); },
  'people-page': (tab) => { go(hashOf('page', 'customers')); setTimeout(() => switchCustomersSubTab(tab), 0); },
  'people-copy': () => { const all = [...new Set(buildCustomerList().filter((p) => !_isCustomerSuppressed(p.email)).map((p) => p.email))]; if (all.length) void copy(all.join(', ')); else say('Nobody to copy yet.', { bad: true }); },
  'people-stripe': () => { say('Looking in Stripe'); void customerPullStripe().then((r) => { redraw(); if (r && 'buyers' in r) say(`${r.buyers} buyers found`); }); },
  'call-do': (name, ...args) => quietly(() => { void call(name, ...args); }),
  'call-scan': () => { void call('ocScanReplies', {}); },
  'call-bulk': () => { void call('openOcBulkModal'); },
  'call-switch': (id) => { void call('ocSwitchProject', id); },
  'call-add': () => callPage((m) => m.ocToggleAddPanel(true)),
  'call-page': (id) => callPage((m) => { m.ocClearFilters(); m.ocSelectArtist(id); }),
  'call-drop': (id) => { void call('ocDelete', id).then(() => { if (top()?.place.screen === 'caller' && !openCallScreen.module()?.ocList().some((/** @type {any} */ c) => c.id === id)) back(); }); },
};

/** @param {string} id */
export function phonePutAside(id) {
  rememberDismissedSignal(id); screens.refreshAttentionSurfaces(); redraw();
  saved('Put aside', () => { recallDismissedSignal(id); screens.refreshAttentionSurfaces(); redraw(); });
}
/** @param {string} id @param {string} field @param {string} use */
export async function phoneBookNetUse(id, field, use) {
  const ok = use === 'isbn' ? await bookNetScreen.call('addIsbnToApp', id) : await bookNetScreen.call('settleDifference', id, field, use);
  redraw();
  if (ok) { hush(); say(use === 'keep' ? 'Both stay as they are' : use === 'isbn' ? 'Added to the book in the app' : 'BookNet follows the app'); }
}
/** @param {string} email @param {boolean} add */
export async function phoneReader(email, add) {
  const key = encodeURIComponent(email), known = buildCustomerList().some((p) => _custEmailKey(p.email) === _custEmailKey(email));
  const put = (/** @type {boolean} */ on) => (on ? known ? addBuyerToMailingList(key) : addSubscribers([{ email, name: '' }]) : removeFromMailingList(key));
  await put(add); hush(); redraw();
  saved(add ? 'On the newsletter' : 'Off the newsletter', () => { void Promise.resolve(put(!add)).then(() => { hush(); redraw(); }); });
}
/** @param {string} email */
export async function phoneNoMail(email) {
  const key = encodeURIComponent(email);
  await toggleCustomerSuppress(key); redraw();
  saved(_isCustomerSuppressed(email) ? 'They won’t be emailed' : 'They can be emailed again', () => { void toggleCustomerSuppress(key).then(redraw); });
}
export function phoneAllReaders() { closeSheet(() => { void addAllBuyersToMailingList().then(redraw); }); }

/** @param {string} id @param {string} key */
export async function phoneCallStep(id, key) {
  await call('ocToggle', id, key); hush();
  const c = openCallScreen.module()?.ocList().find((/** @type {any} */ x) => x.id === id), name = OC_STAGES.find((s) => s.key === key)?.label || 'Step';
  saved(c?.[key] ? `${name}: done` : `${name}: not done`, () => { void call('ocToggle', id, key).then(hush); });
}
/** @param {string} id @param {number} at */
export async function phoneCallPhoto(id, at) { await call('ocTogglePhotoPick', id, at); hush(); }
/** What Gmail found is right, or isn't. @param {string} id @param {boolean} right */
export async function phoneCallAnswer(id, right) { await call(right ? 'ocApproveProposal' : 'ocDismissProposal', id); hush(); say(right ? 'Saved' : 'Left out'); }
