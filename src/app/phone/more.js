// Everything else: every tool the desktop has, by name; what runs out; and the fairs.
import { BOOKS, states } from '../../core/store.js';
import { buildStockProjection } from '../../agent/stock-plan.js';
import { on } from '../../lib/actions.js';
import { websiteAdmin } from '../../lib/app-switch.js';
import { today } from '../../lib/calendar-day.js';
import { fairDates, fairPhase, normalizePlan, packTotals } from '../../lib/fair-plan.js';
import { fairPlans, saveFairPlan } from '../../lib/fair-plan-store.js';
import { registerSyncView } from '../../features/sync-status.js';
import { S, app, big, btn, cover, coverOf, esc, ic, list, many, mark, note, pageTop, row, sec, seg, shortDate, to, tool } from './kit.js';
import { counts, titles } from './shelf.js';
import { waiting } from './today.js';

/** @returns {import('./kit.js').Screen} */
export function moreScreen() {
  const page = (/** @type {string} */ name, /** @type {string} */ icon, /** @type {string} */ tab) => app(name, icon, to('page', tab));
  const up = registerSyncView(), dark = document.documentElement.getAttribute('data-theme') === 'dark';
  return {
    hd: pageTop('Everything'),
    bd: `<button type="button" class="find fullw" ${tool('search')}>${ic('search')}<span>Find a book, a shop, an order</span></button>
      ${sec('Every day')}<div class="apps">${app('To-do', 'tally', to('todo'), waiting().length)}${app('Notifications', 'bell', tool('notifications'))}${app('History', 'history', to('history'))}${app('Add a sale', 'pencil', to('add'))}${app('Pay codes', 'qr', to('page', 'qrcodes'))}${app('Fairs', 'bag', to('fairs'))}</div>
      ${sec('Books and shops')}<div class="apps">${app('What to reprint', 'box', to('reorder'))}${app('Invoices', 'doc', to('invoices'))}${app('Artists', 'person', to('artists'))}${app('Open call', 'flag', to('call'))}${page('All books', 'layers', 'all-overview')}</div>
      ${sec('Online')}<div class="apps">${app('Website orders', 'globe', to('orders'))}${app('Shipping', 'truck', to('shipping'))}${app('Customers', 'people', to('people'))}${page('Web numbers', 'chart', 'webanalytics')}${app('Assistant', 'spark', to('ask'))}</div>
      ${sec('Money')}<div class="apps">${app('Tax Centre', 'tax', to('tax'))}${page('Card payments', 'card', 'reconcile')}${app('Receipts', 'slip', to('receipts'))}${app('Bank', 'bank', to('bank'))}</div>
      ${sec('The app')}${list([
    `<a class="row wr" href="${esc(websiteAdmin())}" target="lm-website-admin" rel="noopener">${mark('globe')}<span class="m"><span class="t">Website admin</span><span class="d">Orders, pages and customers</span></span>${ic('link', 'g')}</a>`,
    row({ t: 'Settings', d: 'Google Sheet, prices, the assistant', pic: mark('sliders'), act: to('page', 'sheets') }),
    row({ t: 'BookNet', d: 'What bookshops and libraries see', pic: mark('barn'), act: to('booknet') }),
    row({ t: 'Backups', d: 'Copies of every book', pic: mark('archive'), act: to('page', 'backups') }),
    row({ t: 'Help', pic: mark('help'), act: to('page', 'help') }),
    row({ t: dark ? 'Light' : 'Dark', d: dark ? 'It’s dark now' : 'Easier on the eyes at night', pic: mark('moon'), act: on.click('openPhoneTool', 'theme') }),
    row({ t: 'Check for changes', d: up.text, pic: mark('cloudoff'), act: on.click('openPhoneTool', 'refresh') }),
  ])}
      ${sec('This phone')}${list([
    row({ t: 'Use the old layout', d: 'The way the app looked before. You can come back.', pic: mark('phone'), act: on.click('openPhoneTool', 'old-layout') }),
    row({ t: 'Log out', pic: mark('key'), act: on.click('openPhoneTool', 'logout') }),
  ])}`,
  };
}

// ── What runs out ──────────────────────────────────────

/** @returns {import('./kit.js').Screen} */
export function reorderScreen() {
  const day = today();
  const rows = titles().map((b) => {
    const p = buildStockProjection(b, states[b.id], day, {}), c = counts(b.id), t = p.unavailable ? null : p.scenarios.typical;
    return { b, c, when: t?.likelyDepletionDate || '', qty: t?.suggestedQty || 0, rate: t?.dailyRate || 0, unsure: !t || p.uncertain };
  });
  const out = rows.filter((r) => !r.c.here), soon = rows.filter((r) => r.c.here && (r.c.low || (r.when && r.qty > 0))).sort((a, b) => (a.when || '9').localeCompare(b.when || '9')), fine = rows.filter((r) => !out.includes(r) && !soon.includes(r));
  const words = (/** @type {(typeof rows)[number]} */ r) => (!r.c.here ? (r.c.inShops ? `None here, ${r.c.inShops} in shops` : 'None left anywhere') : r.when ? `Runs out around ${shortDate(r.when)}` : r.unsure ? 'Not enough sales yet to say' : 'Nothing sold lately');
  const line = (/** @type {(typeof rows)[number]} */ r) => row({ t: r.b.title, d: words(r), warn: !!r.when && soon.includes(r), pic: cover(r.b, 'th'), end: String(r.c.here), small: r.qty ? `print ${r.qty} or more` : 'here', act: to('book', r.b.id) });
  return {
    hd: pageTop('What to reprint'),
    bd: `${big(soon.length ? many(soon.length, 'book') : 'Nothing soon', soon.length ? 'running low at the rate they sell' : 'No book is about to run out')}
      ${soon.length ? list(soon.map(line)) : ''}${out.length ? sec('None here') + list(out.map(line)) : ''}${fine.length ? sec('Plenty') + list(fine.map(line)) : ''}
      <p class="sm pad">Worked out from the last 90 days of sales, leaving out what fairs and shops sold, and allowing 30 days for a printer. The assistant can plan one print run with its costs.</p>`,
  };
}

// ── Fairs ──────────────────────────────────────────────

const fairOf = (/** @type {string} */ id) => fairPlans().find((p) => p.id === id);
/** The plan as it is now, changed a little. @param {string} id @param {(p: any) => void} change */
function editFair(id, change) {
  const now = fairOf(id);
  if (!now) return;
  const next = structuredClone(now);
  change(next);
  const plan = normalizePlan(next);
  if (plan) saveFairPlan(plan);
}
/** @param {string} id @param {string} bookId @param {number} by */
export const packMore = (id, bookId, by) => editFair(id, (p) => { const b = p.books[bookId] ||= { qty: 0, price: null }; b.qty = Math.max(0, (Number(b.qty) || 0) + by); });
/** @param {string} id @param {string} checkId */
export const tickOff = (id, checkId) => editFair(id, (p) => { const c = p.checks.find((/** @type {any} */ x) => x.id === checkId); if (c) c.done = !c.done; });

/** All of them, or one. @param {string} id @returns {import('./kit.js').Screen} */
export function fairsScreen(id) {
  const day = today(), all = fairPlans(), live = all.filter((p) => fairPhase(p, day).phase !== 'after');
  const plan = id ? fairOf(id) : live.length === 1 && all.length === 1 ? live[0] : null;
  if (!plan) {
    const when = (/** @type {any} */ p) => { const at = fairPhase(p, day); return at.phase === 'before' ? `In ${many(at.days, 'day')}` : at.phase === 'during' ? 'On now' : at.phase === 'after' ? fairDates(p.start, p.end, day) : 'No dates yet'; };
    const line = (/** @type {any} */ p) => row({ t: p.name || 'A fair with no name yet', d: when(p), pic: mark('bag'), end: String(packTotals(p).copies || ''), small: packTotals(p).copies ? 'copies' : '', act: to('fairs', p.id) });
    const past = all.filter((p) => !live.includes(p));
    return {
      hd: pageTop('Fairs'),
      bd: `${big(live.length ? many(live.length, 'fair') : 'No fairs ahead', live.length ? 'coming up' : 'Plan one: what to take, what it costs, and the sheets to print')}${live.length ? list(live.map(line)) : ''}
        <div class="acts">${btn(`${ic('plus')}Plan a fair`, tool('fair-kit'), 'w')}</div>${past.length ? sec('Before') + list(past.reverse().slice(0, 20).map(line)) : ''}`,
    };
  }
  const k = S.pick.fair || 'pack', at = fairPhase(plan, day), going = titles().filter((b) => plan.books[b.id]?.qty), rest = titles().filter((b) => !plan.books[b.id]?.qty), sum = packTotals(plan);
  const packRow = (/** @type {any} */ b) => { const q = plan.books[b.id]?.qty || 0, c = counts(b.id); return `<div class="row wr">${coverOf(b.id, 'th')}<span class="m"><span class="t">${esc(b.title)}</span><span class="d${q > c.here ? ' warn b6' : ''}">${q > c.here ? `Only ${c.here} here` : `${c.here} here`}</span></span><span class="ct"><button type="button" ${on.click('phoneFairPack', plan.id, b.id, -1)} aria-label="One fewer ${esc(b.title)}"${q ? '' : ' disabled'}>${ic('minus')}</button><b>${q}</b><button type="button" ${on.click('phoneFairPack', plan.id, b.id, 1)} aria-label="One more ${esc(b.title)}">${ic('plus')}</button></span></div>`; };
  const groups = [...new Set(plan.checks.map((c) => c.group))];
  return {
    hd: pageTop(esc(plan.name || 'Fair'), `<button type="button" class="rb" ${tool('fair-kit')} aria-label="Dates, prices and sheets">${ic('pencil')}</button>`),
    bd: `${big(at.phase === 'before' ? many(at.days, 'day') : at.phase === 'during' ? 'On now' : at.phase === 'after' ? 'It’s over' : 'No dates yet', [fairDates(plan.start, plan.end, day), `${many(sum.copies, 'copy', 'copies')} going`].filter(Boolean).join(', '))}
      ${seg('fair', [['pack', 'Books', going.length], ['bring', 'Bring', plan.checks.filter((c) => !c.done).length], ['rest', 'Print']], 'pack')}
      ${k === 'pack' ? `${going.length ? `<div class="list">${going.map(packRow).join('')}</div>` : note('No books picked yet. Press + on the ones going.')}${rest.length ? `${sec('Not going')}<div class="list">${rest.map(packRow).join('')}</div>` : ''}`
    : k === 'bring' ? groups.map((g) => `${sec(esc(g))}${plan.checks.filter((c) => c.group === g).map((c) => `<button type="button" class="pick" ${on.click('phoneFairTick', plan.id, c.id)} aria-pressed="${c.done}"><span class="box">${ic('check')}</span><span class="m b6">${esc(c.label)}</span></button>`).join('')}`).join('')
      : `${list([row({ t: 'Print the sheets', d: 'Packing list, price sign, pay codes, tally', pic: mark('print'), act: tool('fair-kit') }), row({ t: 'Count what came home', d: 'After the fair, with what sold beside it', pic: mark('tally'), act: tool('fair-kit') }), row({ t: 'Door prices and currency', pic: mark('tag'), act: tool('fair-kit') })])}<p class="sm pad">These open the full fair page.</p>`}`,
    ft: at.phase === 'during' ? btn(`${ic('tag')}Start selling`, to('sell'), 'k w') : '',
  };
}
export const fairNameOf = (/** @type {string} */ id) => fairOf(id)?.name || BOOKS[id]?.title || '';
