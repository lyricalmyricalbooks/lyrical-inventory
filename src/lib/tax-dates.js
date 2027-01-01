// The dates for a year's taxes: only the ones that apply, when each is worth a
// reminder, and what counts as done. Pure, with no DOM and no saving. The
// screens are src/features/tax-dates.js (Today, To-do) and the Year end Overview.
// Checked against canada.ca, December 2026 (2027 deadlines for businesses).
import { lastDay } from './author-slips.js';
import { fmtD } from './dates.js';
import { periodsFor } from './gst-return.js';

const DAY = 86400000;
const at = (day) => Date.parse(`${day}T00:00:00Z`);
/** Whole days from `a` to `b`. */
export const daysTo = (a, b) => Math.round((at(b) - at(a)) / DAY);
/** A due date on a weekend moves to Monday. */
const workday = (day) => new Date(at(day) + ({ 6: 2, 0: 1 }[new Date(at(day)).getUTCDay()] || 0) * DAY).toISOString().slice(0, 10);
const people = (n) => (n === 1 ? '1 author' : `${n} authors`);

/** The year being filed: the one just finished, from December on. */
export const taxYear = (today) => Number(today.slice(0, 4)) - (today.slice(5, 7) === '12' ? 0 : 1);

/**
 * The dates for `year`, soonest first: { id, date, name, small, done, doneOn, page, own, soft }.
 * `own` is one the app ticks off by itself; `soft` is one with no penalty for being late.
 */
export function taxDates(/** @type {{ year?: any, today?: string, stockSaved?: any, gst?: Record<string, any>, type?: string, slips?: Record<string, any>, done?: Record<string, any> }} */ { year, today, stockSaved, gst = {}, type = '', slips = { t5: 0, nr4: 0, ask: 0 }, done = {} }) {
  const out = [];
  const next = year + 1;
  const add = (id, date, name, small, page, more = {}) => out.push({ id, date, name, small, page, done: !!done[id], doneOn: done[id] || '', own: false, soft: false, ...more });
  add(`stock:${year}`, `${year}-12-31`, 'Count your stock', 'What’s on the shelf at the end of the year lowers your costs for it.', 'stock', { own: true, soft: true, done: !!stockSaved });

  const asks = [['gst', !gst.registered], ['income', !type], ['authors', slips.ask > 0]].filter(([, open]) => open);
  if (asks.length) add(`ask:${year}`, `${next}-01-15`, `Answer ${asks.length === 1 ? 'a question' : `${asks.length} questions`} about your taxes`, 'Which dates and slips apply to you depends on it.', String(asks[0][0]), { own: true, soft: true });

  if (slips.t5) add(`t5:${year}`, lastDay(next, 2), `Send T5 slips to ${people(slips.t5)}`, 'One copy to each author, and one to the CRA.', 'authors');
  if (slips.nr4) add(`nr4:${year}`, lastDay(next, 3), `Send NR4 slips to ${people(slips.nr4)} outside Canada`, 'One copy to each author, and one to the CRA.', 'authors');

  const registered = gst.registered === 'yes' && !(gst.since && gst.since > `${year}-12-31`);
  const yearly = registered && (gst.often || 'year') === 'year';
  const together = yearly && type === 'sole';
  if (yearly && type && !together) add(`gst:${year}`, lastDay(next, 3), 'File and pay your GST/HST', `For ${year}.`, 'gst');
  if (type === 'corp') {
    add(`pay:${year}`, lastDay(next, 2), 'Pay your corporation’s income tax', 'Many small Canadian-owned corporations have until 31 March.', 'income');
    add(`file:${year}`, workday(`${next}-06-30`), 'File your T2 return', `For ${year}.`, 'income');
  } else if (type) {
    add(`pay:${year}`, workday(`${next}-04-30`), together ? 'Pay your income tax and GST/HST' : 'Pay your income tax', 'Paying later costs interest, even though the return is due in June.', 'income');
    add(`file:${year}`, workday(`${next}-06-15`), together ? 'File your income tax and GST/HST returns' : 'File your income tax return', `For ${year}.`, 'income');
  }
  if (registered && !yearly && year === taxYear(today)) returnsDue(gst, today).forEach(([p, date]) => add(`gst:${p.from}`, date, `File and pay your GST/HST for ${p.label}`, 'It’s due a month after the period ends.', 'gst'));
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** Monthly, quarterly or the owner's own periods: the returns due about now. */
function returnsDue(gst, today) {
  const own = gst.often === 'other';
  const list = own ? (gst.from && gst.to ? [{ from: gst.from, to: gst.to, label: `${fmtD(gst.from)} to ${fmtD(gst.to)}` }] : []) : periodsFor(gst.often, today);
  return list.filter((p) => p.to < today && !(gst.since && p.to < gst.since)).map((p) => {
    const [y, m] = p.to.split('-').map(Number);
    return /** @type {[{ from: string, to: string, label: string }, string]} */ ([p, lastDay(y, m + (own && daysTo(p.from, p.to) > 300 ? 3 : 1))]);
  }).filter(([, date]) => daysTo(date, today) <= 30);
}

/** "Due today", "Due 1 Mar 2027, in 9 days", "It was due 1 Mar 2027". */
export function dueText(item, today) {
  const left = daysTo(today, item.date);
  if (left < 0) return `${item.soft ? 'Best done by' : 'It was due'} ${fmtD(item.date)}`;
  const when = left === 0 ? 'today' : `${fmtD(item.date)}, ${left === 1 ? 'tomorrow' : `in ${left} days`}`;
  return `${item.soft ? (left ? 'Best done by' : 'Best done') : 'Due'} ${when}`;
}

/** The dates worth a reminder today, with how loudly to say it. */
export function taxReminders(dates, today) {
  return dates.filter((d) => !d.done).map((d) => ({ ...d, left: daysTo(today, d.date) }))
    .filter((d) => d.left <= (d.id.startsWith('stock:') ? 14 : 30) && d.left >= -90)
    .map((d) => ({ ...d, due: dueText(d, today), status: d.left < 0 && !d.soft ? 'blocked' : d.left <= (d.soft ? 0 : 7) ? 'warn' : 'info' }));
}
