// The Tax Centre: what the year kept, and the jobs around it. Every figure is the Tax Centre's own (features/taxcentre.js and
// the sums behind it), and every change goes through its own steps. The forms for the return itself stay whole pages.
import { _fxRateCache } from '../../core/exchange-rates.js';
import { BOOKS, states } from '../../core/store.js';
import { TAX_CENTER } from '../../core/tax-book.js';
import { on } from '../../lib/actions.js';
import { today } from '../../lib/calendar-day.js';
import { buildCashFlowBuckets, cashFlowDelta, computeCashFlowMetrics } from '../../lib/cashflow.js';
import { roundCents } from '../../lib/money.js';
import { currentAmount, frequencyLabel, nextRecurringDate, recurringStatus, summarizeRecurring } from '../../lib/recurring.js';
import { dueText, taxYear } from '../../lib/tax-dates.js';
import { checkSteps } from '../../features/ledger-checks.js';
import { moneyLinkHtml } from '../../features/money-links.js';
import { datesFor } from '../../features/tax-dates.js';
import { taxCentre } from '../../features/taxcentre-door.js';
import { S, app, barChart, big, btn, chips, clear, coverOf, dots, esc, figures, finder, ic, item, list, loading, many, mark, money, monthName, note, pageTop, row, sec, sheet, shortDate, sums, to, tool } from './kit.js';

/** Fetched the first time one of these screens opens, then drawn again. */
const centre = () => { const m = taxCentre.module(); if (!m) void taxCentre.get().then(() => dispatchEvent(new Event('website-link-changed')), () => {}); return m; };
const notYet = (/** @type {string} */ name) => ({ hd: pageTop(name), bd: loading('Opening the Tax Centre') });
const cad = (/** @type {number} */ n) => esc(money(roundCents(n), 'CAD'));
const thisYear = () => today().slice(0, 4);
const yearPicked = () => S.pick['tax-year'] || thisYear();
/** The years there is something in, newest first. */
function years() {
  const has = new Set([thisYear()]);
  const add = (/** @type {any[] | undefined} */ rows) => { for (const r of rows || []) if (/^\d{4}/.test(r?.date || '')) has.add(r.date.slice(0, 4)); };
  // Everything the ledger is made of: a year with only a book's costs or an artist's payment counts too.
  for (const s of Object.values(states)) { add(s.hist); add(s.expenses); add(s.artistPayouts); }
  add(TAX_CENTER.businessExpenses);
  return [...has].sort().reverse();
}
const yearChips = () => chips('tax-year', [...years().slice(0, 5).map((y) => /** @type {[string, string]} */ ([y, y])), ['all', 'All years']], thisYear());
const openChecks = () => { try { return checkSteps.open(); } catch (e) { console.warn('The ledger checks failed', e); return []; } };

/** @returns {import('./kit.js').Screen} */
export function taxScreen() {
  const m = centre();
  if (!m) return notYet('Tax Centre');
  const year = yearPicked(), from = { books: BOOKS, states, taxCenter: TAX_CENTER, fxRateCache: _fxRateCache }, now = computeCashFlowMetrics(from, year), kept = now.grossSales - now.operatingExpenses;
  const was = year === 'all' ? null : computeCashFlowMetrics(from, String(Number(year) - 1)), by = was && cashFlowDelta(kept, was.grossSales - was.operatingExpenses);
  const after = kept - now.artistPayouts + (now.artistDebtRecovered || 0) + (now.artistSettlementCashAdjustment || 0), part = now.grossSales > 0 ? Math.max(0, Math.min(100, kept / now.grossSales * 100)) : 0;
  const bars = buildCashFlowBuckets(m._tcBuildLedger(year).allLedger, year).filter((b) => year !== thisYear() || b.key <= today().slice(0, 7));
  const wrong = openChecks().length, soon = m._tcPendingList().length, due = datesFor(taxYear(today())).filter((d) => !d.done).length;
  return {
    hd: pageTop('Tax Centre', dots(sheet('tax'))),
    bd: `${yearChips()}
      <div class="card"><p class="sm">${kept >= 0 ? 'Kept' : 'More went out than came in'}${year === 'all' ? '' : ` in ${esc(year)}`}</p><div class="big mid1">${cad(Math.abs(kept))}</div>${by?.kind === 'pct' ? `<p class="sm"><span class="b6">${Math.abs(Math.round(by.pct))}% ${by.dir === 'down' ? 'less' : 'more'}</span> than ${Number(year) - 1}</p>` : ''}
        <div class="inout in1"><div><span>In</span><b>${cad(now.grossSales)}</b></div><div class="split" aria-hidden="true"><i class="a" style="width:${part.toFixed(1)}%"></i><i class="c" style="width:${(100 - part).toFixed(1)}%"></i></div><div><span>Out</span><b>${cad(now.operatingExpenses)}</b></div></div></div>
      <div class="in1"></div>${bars.length > 1 ? barChart(`tax-bars-${year}`, bars.map((b) => ({ name: year === 'all' ? b.key : monthName(b.key), short: year === 'all' ? b.key : b.label, n: b.income, said: cad(b.income) })), 'sales') : ''}
      ${figures([[now.grossSales > 0 ? `${Math.round(part)}%` : '0%', 'kept of what came in'], [cad(now.txnCount ? now.grossSales / now.txnCount : 0), 'average sale'], [cad(now.artistPayouts), 'paid to artists', to('artists')], [cad(after), 'left after artists']])}
      ${sec('What to do')}<div class="apps">${app('Checks', 'alert', to('checks'), wrong)}${app('Year end', 'cal', to('yearend'), due)}${app('Ledger', 'doc', to('ledger'))}${app('Costs to come', 'clock', to('coming'), soon)}${app('Repeating', 'back2', to('repeating'))}${app('Trips', 'car', to('trips'))}${app('Categories', 'tag', to('categories'))}${app('Stock value', 'box', to('page', 'taxcenter'))}${app('Bank lines', 'bank', to('bank'))}</div>`,
    ft: btn(`${ic('camera')}Snap a receipt`, to('snap'), 'w') + btn('Add a cost', to('page', 'taxcenter'), 'k w'),
  };
}
/** @returns {import('./kit.js').Sheet} */
export const taxSheet = () => ({
  t: 'Tax Centre',
  b: list([
    item('Several receipts at once', 'layers', tool('receipts-many')),
    item('Get ready for tax time', 'file', tool('tax-ready')),
    item('The ledger as a spreadsheet', 'send', tool('tax-csv')),
    item('The full page', 'layers', to('page', 'taxcenter'), 'With the form for a cost, and settings'),
  ]),
});

// ── Checks ─────────────────────────────────────────────

const SURE = { high: 'Very likely a mistake', check: 'Worth a look', note: 'Just so you know' };
/** @param {any} f */
function checkButton(f) {
  const a = checkSteps.main(f);
  if (!a) return '';
  if (a.ref) return moneyLinkHtml(a.ref, a.label, 'b w over');
  if (a.row) return btn(esc(a.label), tool('change-cost', a.row.scope, a.row.bookId || '', String(a.row.id)), 'w over');
  return btn(esc(a.label), on.click('phoneCheck', a.step, f.id), 'w over');
}
/** The reasons as one sentence. @param {string[]} reasons */
const why = (reasons) => { const t = reasons.slice(0, 3).join(', ').replace(/\bCAD (?=\d)/g, 'CA$'); return `${t.charAt(0).toUpperCase()}${t.slice(1)}.`; };
/** @param {any} r */
const line = (r) => row({ t: r.desc || (r.scope === 'sale' ? r.num ? `Order ${r.num}` : 'A sale' : 'A cost'), d: [r.date && shortDate(r.date), r.scope === 'business' ? 'business cost' : BOOKS[r.bookId]?.title].filter(Boolean).join(', '), end: esc(money(Number(r.amount || 0), r.currency || 'CAD')), lo: true });

/** One at a time, the surest first. @returns {import('./kit.js').Screen} */
export function checksScreen() {
  const m = centre();
  if (!m) return notYet('Checks');
  const all = openChecks(), last = Number(S.pick['check-at'] || 0), at = all.length ? last % all.length : 0, f = all[at], hidden = checkSteps.hidden();
  return {
    hd: pageTop('Checks', all.length || hidden ? dots(sheet('checks')) : ''),
    bd: `${big(all.length ? many(all.length, 'thing') : 'All clear', all.length ? 'that may be mistakes' : 'Your costs, sales and bank lines look right')}
      ${f ? `<div class="deck one"><div class="c front${f.level === 'high' ? '' : ' plain'}"><div class="h"><span>${SURE[f.level] || ''}</span><span class="pips" aria-hidden="true">${all.slice(0, 8).map((_, i) => `<i${i === Math.min(at, 7) ? ' class="y"' : ''}></i>`).join('')}</span></div>
        <h2>${esc(f.title)}</h2><p>${esc(f.reasons?.length && f.lead ? f.lead : f.detail || '')}</p>${f.reasons?.length ? `<p class="sm">${esc(why(f.reasons))}</p>` : ''}
        <div class="a">${checkButton(f)}${btn(esc(checkSteps.no(f)), f.shop ? sheet('check-no', f.id) : on.click('phoneCheck', 'leave', f.id), 'on2 w')}</div></div></div>
      ${f.rows?.length ? list(f.rows.map(line)) : ''}
      <div class="acts">${btn('Later', on.click('phoneCheck', 'later', f.id), 'w s')}${all.length > 1 ? btn('Next one', on.click('showPhoneChoice', 'check-at', String(at + 1)), 'w s') : ''}</div>` : clear('Nothing to fix', 'This looks again every time you open it.')}
      ${all.length > 1 ? sec('The others') + list(all.map((x, i) => (i === at ? '' : row({ t: x.title, d: x.lead || x.detail || '', warn: x.level === 'high', pic: mark(x.level === 'high' ? 'alert' : 'help'), act: on.click('showPhoneChoice', 'check-at', String(i)) })))) : ''}`,
  };
}
/** @param {string} id @returns {import('./kit.js').Sheet} */
export function checkNoSheet(id) {
  const f = openChecks().find((x) => x.id === id);
  if (!f) return { t: 'This check', b: note('This one is done.', 'ok') };
  return { t: 'Leave it as it is', b: list([item('Only this one', 'check', on.click('phoneCheck', 'leave', id)), item(`Never for ${f.shop.name}`, 'flag', on.click('phoneCheck', 'never', id), `Stop looking for ${checkSteps.words(f.kind)}`), item('Ask me again in a while', 'clock', on.click('phoneCheck', 'later', id))]) };
}
/** @returns {import('./kit.js').Sheet} */
export function checksSheet() {
  const quiet = checkSteps.quiet();
  return {
    t: 'Checks',
    b: list([checkSteps.hidden() > 0 && item(`Show the ${checkSteps.hidden()} you put away`, 'eye', on.click('phoneCheck', 'all', '')), ...quiet.map((/** @type {any} */ q) => item(`Look at ${q.name || 'this shop'} again`, 'back2', on.click('phoneCheck', 'again', q.key), `Left out for ${q.what}`))], 'Nothing is put away.'),
  };
}

// ── The ledger ─────────────────────────────────────────

const noReceipt = (/** @type {any} */ r) => !r.isIncome && /expense/i.test(r.sourceType) && !r.receiptExempt && !r.receipt && !r.receiptFiles?.length && !/^https?:|local:\/\//.test(String(r.ref || ''));
/** What a line is opened with. @param {any} r */
function opens(r) {
  if (r.sourceType === 'businessExpense') return tool('change-cost', 'business', '', String(r.itemId));
  if (r.sourceType === 'bookExpense') return tool('change-cost', 'book', r.sourceId, String(r.itemId));
  if (r.sourceType === 'artistPayout') return to('artist', r.sourceId);
  if (r.sourceType === 'sale' || r.sourceType === 'shippingIncome') return tool('history', r.sourceId, r.ref || '');
  return '';
}
const MOST = 60;
/** The year's lines, newest first; on the Ledger, only the ones that fit what is picked and typed. @param {any} m @param {boolean} fit */
export function ledgerRows(m, fit) {
  const kind = (fit && S.pick.ledger) || 'all', words = fit ? (S.typed.ledger || '').trim().toLowerCase() : '';
  return m._tcBuildLedger(yearPicked()).allLedger.filter((/** @type {any} */ r) => (kind === 'in' ? r.isIncome : kind === 'out' ? !r.isIncome : kind === 'none' ? noReceipt(r) : true) && (!words || `${r.date} ${r.type} ${r.desc} ${r.cat} ${r.ref} ${r.origAmount}`.toLowerCase().includes(words)))
    .sort((/** @type {any} */ a, /** @type {any} */ b) => String(b.date || '').localeCompare(String(a.date || '')));
}
/** The lines on the Ledger, and what they come to. */
export function ledgerList() {
  const m = centre();
  if (!m) return '';
  const rows = ledgerRows(m, true);
  const sum = (/** @type {(r: any) => boolean} */ of) => rows.filter(of).reduce((/** @type {number} */ n, /** @type {any} */ r) => n + (r.baseAmount || 0), 0), inn = sum((r) => r.isIncome), out = sum((r) => !r.isIncome);
  const some = Number(S.pick['ledger-more'] || MOST);
  return `<div class="card">${sums([['In', cad(inn)], ['Out', cad(out)], ['Left', `${inn < out ? '−' : ''}${cad(Math.abs(inn - out))}`, true]])}</div><div class="in1"></div>
      ${list(rows.slice(0, some).map((/** @type {any} */ r) => row({ t: r.desc || r.type, d: [r.date && shortDate(r.date), r.cat || r.type, noReceipt(r) && 'no receipt'].filter(Boolean).join(', '), warn: noReceipt(r), end: `${r.isIncome ? '+' : '−'}${cad(Math.abs(r.baseAmount || 0))}`, small: r.hasRateError ? 'no rate yet' : r.origCurrency && r.origCurrency !== 'CAD' ? money(r.origAmount, r.origCurrency) : '', act: opens(r) })), 'No line has that in it.')}
      ${rows.length > some ? `<div class="acts">${btn(`Show more, ${rows.length - some} left`, on.click('showPhoneChoice', 'ledger-more', String(some + MOST)), 'w s')}</div>` : ''}`;
}
/** @returns {import('./kit.js').Screen} */
export function ledgerScreen() {
  const m = centre();
  if (!m) return notYet('Ledger');
  const missing = m._tcBuildLedger(yearPicked()).allLedger.filter(noReceipt).length;
  return {
    hd: pageTop('Ledger', dots(sheet('tax'))),
    bd: `${finder('Find a line', 'ledger', 'What, number or category')}${yearChips()}${chips('ledger', [['all', 'All'], ['in', 'Sales'], ['out', 'Costs'], ['none', 'No receipt', missing]], 'all')}
      <div data-found>${ledgerList()}</div>`,
  };
}

// ── Costs to come, and the ones that repeat ────────────

/** @returns {import('./kit.js').Screen} */
export function comingScreen() {
  const m = centre();
  if (!m) return notYet('Costs to come');
  const day = today(), all = [...m._tcPendingList()].sort((a, b) => String(a.remindOn || a.expectedDate || '9').localeCompare(String(b.remindOn || b.expectedDate || '9')));
  /** @type {Record<string, number>} */
  const sum = {};
  for (const p of all) if (Number(p.estAmount) > 0) sum[p.currency || 'CAD'] = roundCents((sum[p.currency || 'CAD'] || 0) + Number(p.estAmount));
  const about = Object.entries(sum).map(([code, n]) => money(n, code)).join(' + ');
  return {
    hd: pageTop('Costs to come'),
    bd: `${big(all.length ? about ? `About ${esc(about)}` : many(all.length, 'cost') : 'Nothing noted', all.length ? 'not in the ledger yet' : 'Note a cost you know is coming, and the app reminds you')}
      ${all.length ? list(all.map((p) => { const late = !!p.remindOn && p.remindOn <= day; return row({ t: p.desc, d: [p.expectedDate && `expected ${shortDate(p.expectedDate)}`, p.remindOn && (late ? 'remind you today' : `remind you ${shortDate(p.remindOn)}`)].filter(Boolean).join(', ') || 'No day yet', warn: late, pic: mark('clock'), end: Number(p.estAmount) > 0 ? esc(money(Number(p.estAmount), p.currency || 'CAD')) : '', act: sheet('coming', String(p.id)) }); })) : ''}`,
    ft: btn('Note a cost to come', tool('coming-new'), 'k w'),
  };
}
/** @param {string} id @returns {import('./kit.js').Sheet} */
export function comingSheet(id) {
  const p = (centre()?._tcPendingList() || []).find((/** @type {any} */ x) => String(x.id) === id);
  if (!p) return { t: 'A cost to come', b: note('This one is gone from the list.', 'ok') };
  return {
    t: esc(p.desc || 'A cost to come'),
    b: `${p.note ? `<p class="under1">${esc(p.note)}</p>` : ''}${list([
      item('It happened, log it', 'check', tool('coming-log', id)),
      item('Remind me in a week', 'clock', on.click('phoneCostLater', id)),
      item('Change it', 'pencil', tool('coming-change', id)),
      item('Delete it', 'bin', on.click('phoneDropComing', id)),
    ])}`,
  };
}
const HOW = { active: '', scheduled: 'Starts later', paused: 'Paused', ended: 'Ended', invalid: 'Needs a day' };
/** @returns {import('./kit.js').Screen} */
export function repeatingScreen() {
  const m = centre();
  if (!m) return notYet('Repeating costs');
  const now = new Date(), subs = TAX_CENTER.recurring || [], sum = summarizeRecurring(subs, _fxRateCache, 'CAD', now), kind = S.pick.repeating || 'on';
  const rows = subs.map((/** @type {any} */ s) => ({ s, how: recurringStatus(s, now), next: nextRecurringDate(s, now) })).filter((/** @type {any} */ r) => (kind === 'on' ? !['paused', 'ended'].includes(r.how) : kind === 'all' || r.how === kind)).sort((/** @type {any} */ a, /** @type {any} */ b) => String(a.next || '9').localeCompare(String(b.next || '9')));
  const monthly = sum.monthlyBase, next = rows.find((/** @type {any} */ r) => r.next);
  return {
    hd: pageTop('Repeating costs', dots(sheet('repeating-all'))),
    bd: `${big(subs.length ? cad(monthly) : 'None yet', subs.length ? `a month, ${cad(sum.annualBase)} a year${next ? `. Next on ${shortDate(next.next)}` : ''}` : 'Add hosting, software or rent once, and it goes in the ledger by itself')}
      ${subs.length ? chips('repeating', [['on', 'Running'], ['paused', 'Paused', sum.pausedCount], ['ended', 'Ended', sum.endedCount], ['all', 'All']], 'on') : ''}
      ${subs.length ? list(rows.map((/** @type {any} */ r) => row({ t: r.s.desc || 'A cost', d: [frequencyLabel(r.s.frequency), r.next && r.how !== 'paused' ? `next ${shortDate(r.next)}` : HOW[r.how]].filter(Boolean).join(', '), pic: mark('back2'), end: esc(money(Number(currentAmount(r.s, now)) || 0, r.s.currency || 'CAD')), act: sheet('repeating', String(r.s.id)) })), 'None of these.') : ''}`,
    ft: btn('Add one', tool('repeat-new'), 'k w'),
  };
}
/** @param {string} id @returns {import('./kit.js').Sheet} */
export function repeatingSheet(id) {
  const s = (TAX_CENTER.recurring || []).find((/** @type {any} */ x) => String(x.id) === id);
  if (!s) return { t: 'A repeating cost', b: note('This one is gone.', 'ok') };
  const now = new Date(), next = nextRecurringDate(s, now);
  return {
    t: esc(s.desc || 'A repeating cost'),
    b: `<div class="card">${sums([['How much', esc(money(Number(currentAmount(s, now)) || 0, s.currency || 'CAD'))], ['How often', esc(frequencyLabel(s.frequency))], s.cat && ['Goes under', esc(s.cat)], !s.paused && next && ['Next', shortDate(next)]])}</div>
      ${list([item('Change it', 'pencil', tool('repeat-change', id), 'Price, day, or how long it runs'), item(s.paused ? 'Carry on' : 'Pause it', s.paused ? 'play' : 'stop', on.click('phonePauseCost', id)), item('Remove it', 'bin', on.click('phoneDropRepeating', id), 'What it already posted stays')])}`,
  };
}
/** @returns {import('./kit.js').Sheet} */
export const repeatingAllSheet = () => ({ t: 'Repeating costs', b: list([item('Price changes it noticed', 'spark', tool('repeat-page'), 'And what the app changed by itself'), item('Look for costs counted twice', 'alert', to('checks'))]) });

// ── Trips and categories ───────────────────────────────

const byDay = (/** @type {any[]} */ l) => [...l].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
/** @param {string} name @returns {import('./kit.js').Screen} */
export function tripsScreen(name) {
  const m = centre();
  if (!m) return notYet('Trips');
  const all = Object.entries(m.tripsOf(name ? 'all' : yearPicked())).map(([trip, t]) => ({ trip, .../** @type {any} */ (t) })), one = name && all.find((t) => t.trip === name);
  const meter = (/** @type {any} */ t) => { const b = Number(TAX_CENTER.tripBudgets?.[t.trip]) || 0, left = b - t.total; return b ? `<span class="prog"><i style="width:${Math.min(100, t.total / b * 100).toFixed(1)}%"></i></span><span class="sm${left < 0 ? ' warn b6' : ''}">${left < 0 ? `${cad(-left)} over the ${cad(b)} set aside` : `${cad(left)} left of ${cad(b)}`}</span>` : ''; };
  const when = (/** @type {any} */ t) => { const a = t.record?.startDate || t.minDate, z = t.record?.endDate || t.maxDate; return a ? `${shortDate(a)}${z && z !== a ? ` to ${shortDate(z)}` : ''}` : 'No days yet'; };
  if (one) {
    return {
      hd: pageTop('Trip', dots(sheet('trip', name))),
      bd: `${big(esc(name), [one.record?.destination, when(one)].filter(Boolean).map((x) => esc(x)).join(', '))}<div class="card"><div class="big mid1">${cad(one.total)}</div>${meter(one) || `<p class="sm">${many(one.count, 'cost')}</p>`}</div>
        ${sec('Costs')}${list(byDay(one.items).map((e) => row({ t: e.desc || 'A cost', d: [e.cat, e.date && shortDate(e.date), noReceipt({ ...e, sourceType: 'businessExpense' }) && 'no receipt'].filter(Boolean).join(', '), warn: noReceipt({ ...e, sourceType: 'businessExpense' }), end: cad(e.baseAmount), act: tool('change-cost', 'business', '', String(e.id)) })), 'None yet.')}`,
      ft: btn('Note one to come', tool('coming-new', name), 'w') + btn('Add a cost', tool('trip-cost', name), 'k w'),
    };
  }
  const total = all.reduce((n, t) => n + t.total, 0);
  return {
    hd: pageTop('Trips'),
    bd: `${big(all.length ? cad(total) : 'No trips', all.length ? `on ${many(all.length, 'trip')}` : 'A fair or a visit: keep its costs together')}${yearChips()}
      ${all.sort((a, b) => b.total - a.total).map((t) => `<button type="button" class="card fullw trip" ${to('trips', t.trip)}><span class="between"><span class="h">${esc(t.trip)}</span><b class="num">${cad(t.total)}</b></span><span class="sm blk">${when(t)}</span>${meter(t)}</button>`).join('')}`,
    ft: btn('New trip', tool('trip-new'), 'k w'),
  };
}
/** @param {string} name @returns {import('./kit.js').Sheet} */
export const tripSheet = (name) => ({ t: esc(name), b: list([item('A report with its receipts', 'doc', tool('trip-report', name), 'A PDF, for your accountant'), item('Change the trip', 'pencil', tool('trip-change', name), 'Days, budget, or delete it')]) });

/** @param {string} name @returns {import('./kit.js').Screen} */
export function categoriesScreen(name) {
  const m = centre();
  if (!m) return notYet('Categories');
  const year = yearPicked(), { catSummary, grandTotal } = m.categoriesOf(m._tcBuildLedger(year).allLedger), all = Object.entries(catSummary).map(([cat, c]) => ({ cat, .../** @type {any} */ (c) })).sort((a, b) => b.total - a.total), one = name && catSummary[name];
  if (one) {
    return {
      hd: pageTop(esc(name)),
      bd: `${big(cad(one.spent), `${many(one.count, 'cost')}${year === 'all' ? '' : ` in ${esc(year)}`}${one.rate < 1 ? `. ${cad(one.total)} of it counts for tax` : ''}`)}${list(byDay(one.items).slice(0, 200).map((r) => row({ t: r.desc || 'A cost', d: [r.date && shortDate(r.date), noReceipt(r) && 'no receipt'].filter(Boolean).join(', '), warn: noReceipt(r), pic: r.sourceType === 'bookExpense' ? coverOf(r.sourceId, 'th') : '', end: cad(r.baseAmount), act: opens(r) })))}`,
    };
  }
  return {
    hd: pageTop('Categories'),
    bd: `${big(cad(grandTotal), `of costs${year === 'all' ? '' : ` in ${esc(year)}`} that count for tax`)}${yearChips()}
      ${all.length ? `<div class="card shares">${all.map((c) => `<button type="button" ${to('categories', c.cat)}><span class="between"><span class="b6">${esc(c.cat)}</span><span class="num b6">${cad(c.total)}</span></span><span class="prog"><i style="width:${Math.max(1.5, grandTotal ? c.total / grandTotal * 100 : 0).toFixed(1)}%"></i></span><span class="sm">${grandTotal ? `${Math.round(c.total / grandTotal * 100)}%` : ''}${c.rate < 1 ? `, half of ${cad(c.spent)} counts` : `, ${many(c.count, 'cost')}`}</span></button>`).join('')}</div>` : note('No costs in this year yet.')}`,
  };
}

// ── Year end ───────────────────────────────────────────

/** @returns {import('./kit.js').Screen} */
export function yearEndScreen() {
  const day = today(), year = taxYear(day), dates = datesFor(year), left = dates.filter((d) => !d.done), m = centre();
  if (!m) return notYet('Year end');
  return {
    hd: pageTop('Year end'),
    bd: `${big(String(year), left.length ? `${many(left.length, 'thing')} left` : 'Everything is ticked off')}
      ${sec('Your dates')}${dates.map((d) => `<div class="pick two"><button type="button" class="tickb" ${on.click('phoneTaxDone', d.id, d.done ? '' : '1')} aria-pressed="${d.done}" aria-label="${d.done ? 'Done' : 'Mark as done'}: ${esc(d.name)}"${d.own ? ' disabled' : ''}><span class="box">${ic('check')}</span></button><button type="button" class="m" ${tool('year-page', d.page)}><span class="b6 blk">${esc(d.name)}</span><span class="sm blk">${d.done ? 'Done' : esc(dueText(d, day))}</span></button>${ic('next', 'g')}</div>`).join('')}
      ${sec('The pages for it')}${list([['pack', 'The tax pack', 'Everything for your accountant', 'archive'], ['stock', 'Stock count', 'What is on the shelf on December 31', 'tally'], ['gst', 'GST/HST', 'Each line of the return', 'percent'], ['income', 'Income tax', 'What goes on which line', 'doc'], ['authors', 'Artist slips', 'T5 and NR4', 'person']].map(([id, t, d, icon]) => row({ t, d, pic: mark(icon), act: tool('year-page', id) })))}
      <p class="sm pad">The app works the figures out. Filing stays with you or your accountant.</p>`,
  };
}
