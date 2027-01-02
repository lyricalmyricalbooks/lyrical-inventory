// What the app does on its own: a switch for each job, one offer at a time for a job nobody has said yes or no to, and
// everything it did with an Undo beside it. The jobs are in bank-check-jobs.js, receipt-jobs.js and stripe-auto-sales.js.
import { BOOKS, states } from '../core/store.js';
import { JOBS, didInMonth, jobToOffer } from '../lib/money-jobs.js';
import { M, bankReady, say } from './money-state.js';
import { act, btn, esc, many, money, shortDate, square, switchHtml } from './money-parts.js';
import { on } from '../lib/actions.js';
import { localDay } from '../lib/calendar-day.js';
import { receipts } from './receipts-door.js';
import { placedBeforeReady, placedBeforeState, recordReadyStripeSales, setPlacedBefore, setStripeSaleAuto, stripeSaleAutoEnabled } from './stripe-auto-sales.js';

const ICON = { everyday: ['bank', 'sky'], links: ['qr', 'mint'], receipts: ['receipt-doc', 'lilac'], file: ['folder', 'lilac'], aside: ['inbox', 'sky'], sales: ['payments', 'mint'] };
const pic = (/** @type {string} */ id) => { const [icon, tone] = ICON[/** @type {'file'} */ (id)] || ['check', 'mint']; return square(icon, tone); };
const stateOf = (/** @type {any} */ id) => (id === 'sales' ? placedBeforeState() : M.hand?.jobs.state(id) || 'new');

/** Everything done without asking, newest first. */
const done = () => (M.hand ? M.hand.jobs.done() : []);
export function autoDoneLine() {
  const n = done().length;
  return n ? `${n} done for you` : 'What it does alone';
}

/** How many things each job could do now. Worked out again only when the list changed. */
let counted = { of: '', could: {} };
function couldNow(/** @type {any[]} */ list) {
  const jobs = M.hand?.jobs, of = `${list.map((x) => x.id).join()}|${JOBS.map((j) => stateOf(j.id)).join()}`;
  if (counted.of === of) return counted.could;
  const files = jobs ? receipts.module()?.receiptsThatFile(jobs).length || 0 : 0;
  const sales = placedBeforeReady(list.filter((x) => x.kind === 'payment').map((x) => x.pay.p)).length;
  counted = { of, could: { ...(jobs ? jobs.could() : {}), file: files, sales } };
  return counted.could;
}

/** One job the app could take over, asked once. @param {any[]} list */
export function offerHtml(list) {
  if (!M.hand) return '';
  const could = /** @type {any} */ (couldNow(list));
  const job = jobToOffer(Object.fromEntries(JOBS.map((j) => [`jobs_${j.id}`, { choice: stateOf(j.id) }])), could);
  if (!job) return '';
  return `<section class="mp-tile is-sky mp-offer"><div><h3>Want me to do this from now on?</h3><p>${esc(job.offer(could[job.id]))} ${esc(job.does)} You can undo each one.</p></div><div class="mp-acts">${btn('Yes, from now on', act('job', job.id, 'on'), 'gold', M.busy ? 'disabled' : '')}${btn('No thanks', act('job', job.id, 'off'), 'mp-white')}</div></section>`;
}

/** How many things each job did this month. Card sales are counted together, beside whichever of their two switches is on. */
function doneThisMonth() {
  const month = localDay().slice(0, 7), inMonth = (/** @type {number} */ at) => localDay(new Date(at)).startsWith(month);
  const sales = Object.entries(states).reduce((n, [id, s]) => n + (BOOKS[id] ? (s?.hist || []).filter((h) => h?.autoRecorded && !h.voided && String(h.date).startsWith(month)).length : 0), 0);
  return { ...didInMonth(M.hand?.jobs.log() || {}, inMonth), everyday: done().filter((/** @type {any} */ d) => d.job === 'everyday' && inMonth(d.at)).length, [stripeSaleAutoEnabled() ? 'links' : 'sales']: sales };
}

/** @param {{ id: string, name: string, does: string, isOn: boolean, did?: number }} j */
const jobRow = (j) => `<li class="mp-row">${pic(j.id)}<span class="mp-row-txt"><b>${esc(j.name)}</b><small>${esc(j.does)}</small></span>${j.did ? `<span class="mp-did"><b>${j.did}</b> this month</span>` : ''}${switchHtml(j.isOn, j.name, act('job', j.id, j.isOn ? 'off' : 'on'))}</li>`;

export function autoHtml() {
  const hand = bankReady(), jobs = hand?.jobs, list = done(), did = /** @type {Record<string, number>} */ (doneThisMonth());
  const all = [
    ...(hand ? [{ id: 'everyday', name: 'File everyday bank costs', does: `Costs it is sure of, under ${money(jobs.limit())}, and payments that fit an invoice to the cent.`, isOn: jobs.everyday().mode === 'on' }] : []),
    { id: 'links', name: 'Record sales from your QR codes', does: 'A card payment through a book’s own link goes on that book and takes the copy off stock.', isOn: stripeSaleAutoEnabled() },
    ...JOBS.filter((j) => hand || j.id === 'sales').map((j) => ({ id: j.id, name: j.name, does: j.does, isOn: stateOf(j.id) === 'on' })),
  ];
  const today = localDay(), dayOf = (/** @type {number} */ at) => { const d = localDay(new Date(at)); return d === today ? 'Today' : shortDate(d); };
  return `<div class="mp-from"><button type="button" class="mp-link" ${on.click('openMoney', 'sort')}>Back to To sort</button></div>
    <div class="mp-grid is-auto"><section class="mp-tile"><div class="mp-head"><div><h3>On its own</h3><p class="mp-small">Nothing starts until you switch it on. Nothing here ever sends money.</p></div></div>
      <ul class="mp-list">${all.map((j) => jobRow({ ...j, did: did[j.id] })).join('')}</ul>${hand ? '' : `<p class="mp-small">${M.failed ? 'The bank jobs couldn’t be opened. Check your connection.' : 'Opening the bank jobs.'}</p>`}</section>
    <section class="mp-tile"><div class="mp-head"><div><h3>Done for you</h3><p class="mp-small">${list.length ? `${many(list.length, 'thing')}, newest first. Card sales are under Done in Stripe.` : 'What it does shows here, with an Undo.'}</p></div></div>
      ${list.length ? `<ul class="mp-list">${list.slice(0, M.most * 2).map((/** @type {any} */ d) => `<li class="mp-row">${pic(d.job)}<span class="mp-row-txt"><b>${esc(d.name)}</b><small>${esc([dayOf(d.at), d.what, d.why].filter(Boolean).join(', '))}</small></span><span class="mp-sum">${esc(money(Math.abs(d.sum || 0), d.currency))}</span><button type="button" class="mp-link" ${act('undoJob', d.key)} aria-label="Undo ${esc(d.name)}"${M.busy ? ' disabled' : ''}>Undo</button></li>`).join('')}</ul>` : `<div class="mp-empty">${square('clock', 'sky')}<p>Nothing yet</p></div>`}</section></div>`;
}

/** @type {Record<string, (...args: any[]) => any>} */
export const AUTO_SAVES = {
  async job(id, choice) {
    const isOn = choice === 'on', jobs = M.hand?.jobs;
    counted.of = '';
    if (id === 'links') {
      setStripeSaleAuto(isOn);
      return say(isOn ? 'Sales from your QR codes record themselves.' : 'Those sales wait for you now.');
    }
    if (id === 'everyday') { await jobs.setEveryday(choice); return say(isOn ? 'Everyday costs file themselves.' : 'Everyday costs wait for you now.'); }
    const before = new Set(done().map((/** @type {any} */ d) => d.key)), job = JOBS.find((j) => j.id === id);
    if (id === 'sales') {
      setPlacedBefore(choice);
      const n = isOn ? await recordPlaced() : 0;
      return say(n ? `Yes. ${job?.did(n)}.` : isOn ? 'Yes, from now on.' : 'It won’t do that.');
    }
    await jobs.set(id, choice);
    if (isOn && id === 'file') await receipts.call('fileOnTheirOwn');
    const n = done().filter((/** @type {any} */ d) => !before.has(d.key)).length;
    say(n ? `Yes. ${job?.did(n)}. They are under Done for you.` : isOn ? 'Yes, from now on.' : 'It won’t do that.');
  },
  async undoJob(key) {
    const why = key.startsWith('job:file:') ? await receipts.call('undoFiledReceipt', M.hand.jobs, key) : await M.hand.jobs.undo(key);
    counted.of = '';
    say(why || 'Taken back. It won’t do that one again.');
  },
};

/** The ones waiting now, recorded by the same rules as the background check. */
async function recordPlaced() {
  const list = window._reconPayments;
  if (!list?.length) return 0;
  const did = await recordReadyStripeSales(list);
  return Array.isArray(did) ? did.length : Number(did) || 0;
}
