// The Money page (Money in the menu): To sort, Money in, Money out, and what the app does on its own. It loads the first time
// it is opened. Each part draws itself in its own file; this one puts it on the screen and sends every press to its answer.
import '../styles/pages/money.css';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { on } from '../lib/actions.js';
import { AUTO_SAVES, autoHtml } from './money-auto.js';
import { IN_LOOKS, IN_SAVES, inHtml, readOwing } from './money-in.js';
import { moneyPart, renderMoneyStrip, setMoneyWaiting } from './money-nav.js';
import { OUT_LOOKS, outHtml } from './money-out.js';
import { SPLIT_LOOKS } from './money-split.js';
import { forgetTwice } from './money-twice.js';
import { listenForKeys, pressKey } from './money-keys.js';
import { SORT_LOOKS, SORT_SAVES, frontOfSorting, sortHtml } from './money-sorting.js';
import { M, clearPicks, say } from './money-state.js';
import { costsWithoutReceipt, sumsOf } from '../lib/money-figures.js';
import { costsNow, esc, moneys } from './money-parts.js';
import { loadPaymentsQuietly } from './payments-piles.js';
import { updateMoneyBadges } from './todo-screens.js';

const DRAW = { sort: sortHtml, in: inHtml, out: outHtml, auto: autoHtml };
const PAGE = { month(/** @type {string} */ v) { M.month = v; }, quiet() { say(''); } };
/** @type {Record<string, (...args: any[]) => any>} */
const SAVES = { ...SORT_SAVES, ...AUTO_SAVES, ...IN_SAVES };
/** @type {Record<string, (...args: any[]) => any>} */
const LOOKS = { ...SORT_LOOKS, ...SPLIT_LOOKS, ...IN_LOOKS, ...OUT_LOOKS, ...PAGE };
let last = '';

const shown = () => !!$('tab-money')?.classList.contains('active');
/** Nothing of the phone's lies over it. */
const pageInView = () => shown() && !$('tab-money').closest('[inert]');

/** Draw the part that is open. Safe to call whenever something changed. */
export function renderMoney() {
  if (!shown()) return;
  const part = /** @type {'sort'} */ (moneyPart());
  if (part !== last) { last = part; M.all = false; M.allSure = false; M.most = 12; clearPicks(); forgetTwice(); }
  listenForKeys();
  const body = $('money-body');
  draw(body, DRAW[part]?.() || '');
  body.dataset.part = part;
  const said = $('money-said');
  draw(said, M.said ? `<span>${esc(M.said.text)}</span>${M.said.undo ? `<button type="button" ${on.click('moneyPress', 'undo')} ${pressKey('U')}>Undo</button>` : ''}<button type="button" class="mp-x" aria-label="Close" ${on.click('moneyPress', 'quiet')}>×</button>` : '');
  said.hidden = !M.said;
  if (part === 'sort') { setMoneyWaiting(M.waiting); updateMoneyBadges(); }
  renderMoneyStrip();
  if (part === 'sort') void loadPaymentsQuietly().then((/** @type {any} */ came) => { if (came) renderMoney(); });
}
const redraw = () => { renderMoney(); M.watch?.(); };
M.redraw = redraw;

/** What the phone's Money tab shows of this page. It asks again each time `changed` is called. @param {(said: typeof M.said) => void} changed */
export function moneyFront(changed) {
  // What was just done is the phone's to say only while its own screen covers the page; the page keeps its Undo when it is in view.
  M.watch = () => { const said = pageInView() ? null : M.said; if (said) say(''); changed(said); };
  const front = frontOfSorting();
  setMoneyWaiting(M.waiting);
  void loadPaymentsQuietly().then((/** @type {any} */ came) => { if (came) redraw(); });
  return { ...front, waiting: M.waiting, busy: M.busy, ready: !!M.hand || M.failed, owed: moneys(sumsOf(readOwing())), noReceipt: costsWithoutReceipt(costsNow()).length };
}

/** Every press on the page. @param {string} what @param {...any} args */
export async function moneyPress(what, ...args) {
  if (LOOKS[what]) { LOOKS[what](...args); redraw(); return; }
  const save = what === 'undo' ? M.said?.undo : SAVES[what];
  if (!save || M.busy) return;
  M.busy = true;
  $('money-body')?.setAttribute('aria-busy', 'true');
  say('');
  try {
    const text = await save(...args);
    if (what === 'undo') say(typeof text === 'string' && text && !text.startsWith('Undid') ? text : 'Taken back.');
    forgetTwice();
    M.front = what === 'wrong' ? M.front : '';
    clearPicks();
  } catch (error) {
    console.error('[money]', what, error);
    say('That couldn’t be saved. Check your connection and try again.');
  } finally {
    M.busy = false;
    $('money-body')?.removeAttribute('aria-busy');
    redraw();
  }
}
