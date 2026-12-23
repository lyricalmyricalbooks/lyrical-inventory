// How the assistant's note, rules and record read on screen: times, costs and tags. The website's Assistant words them
// the same way (its assistantView.ts), so both apps say one thing. Pure.

const OWNER = 'Julian';
const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const daysAgo = (at, now) => Math.round((midnight(now) - midnight(at)) / 86400000);
const longDay = (d) =>
  `${d.toLocaleDateString('en-CA', { weekday: 'long' })} ${d.getDate()} ${d.toLocaleDateString('en-CA', { month: 'long' })}`;

export function greeting(now = new Date()) {
  const h = now.getHours();
  return `Good ${h < 12 ? 'morning' : h < 18 ? 'afternoon' : 'evening'}, ${OWNER}`;
}

/** "Wednesday 23 December. 5 things for today, from both apps." `both`: the website's half is in the list. */
export function noteLine(items, { both = true, now = new Date(), shown = items } = {}) {
  const said = items === 0
    ? both ? 'Nothing needs you in either app.' : 'Nothing needs you here.'
    : `${items} ${items === 1 ? 'thing' : 'things'} for today${both ? ', from both apps' : ''}.`;
  if (shown < items) return `${longDay(now)}. ${shown} things to start with, of ${items}${both ? ' in both apps' : ''}.`;
  return `${longDay(now)}. ${said}`;
}

/** A step's day beside it: "Today", "Tomorrow", "8 January", "3 days late". */
export function stepDay(by, now = new Date()) {
  const at = Date.parse(`${by}T12:00:00Z`);
  if (!Number.isFinite(at)) return null;
  const days = Math.round((at - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), 12)) / 86400000);
  if (days < 0) return { text: `${-days} ${days === -1 ? 'day' : 'days'} late`, late: true };
  const day = new Date(at);
  const month = day.toLocaleDateString('en-CA', { month: 'long', timeZone: 'UTC' });
  const year = day.getUTCFullYear() === now.getFullYear() ? '' : ` ${day.getUTCFullYear()}`;
  return { text: days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : `${day.getUTCDate()} ${month}${year}`, late: false };
}

/** Under an open job's name: what comes next, and how far along it is. */
export function goalLine(goal, now = new Date()) {
  if (goal.status !== 'open') return goal.status === 'done' ? 'Done' : 'Stopped';
  const next = goal.steps.find((s) => !s.done);
  const day = next && stepDay(next.by, now);
  const when = day && (/^[A-Z]/.test(day.text) ? day.text.toLowerCase() : day.late ? day.text : `by ${day.text}`);
  const what = next ? `Next: ${next.title.charAt(0).toLowerCase()}${next.title.slice(1)}${when ? `, ${when}` : ''}. ` : '';
  return `${what}${goal.steps.filter((s) => s.done).length}\u00a0of\u00a0${goal.steps.length}\u00a0done`;
}

/** Under a rule: whether today's note went by it, or since when it is followed. */
export function ruleLine(rule, used = [], now = new Date()) {
  if (used.includes(rule.id)) return now.getHours() < 12 ? 'Used this morning' : 'Used today';
  const at = new Date(rule.at);
  if (Number.isNaN(at.getTime())) return '';
  if (at.toDateString() === now.toDateString()) return 'Told today';
  return `Told on ${at.getDate()} ${at.toLocaleDateString('en-CA', { month: 'long' })}`;
}

export function clock(iso) {
  const at = new Date(iso);
  return `${at.getHours() % 12 || 12}:${String(at.getMinutes()).padStart(2, '0')} ${at.getHours() < 12 ? 'am' : 'pm'}`;
}

/** "Today", "Yesterday", "Sunday 20 December" */
export function dayGroup(iso, now = new Date()) {
  const at = new Date(iso);
  const days = daysAgo(at, now);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return `${longDay(at)}${at.getFullYear() === now.getFullYear() ? '' : ` ${at.getFullYear()}`}`;
}

/** "Just now", "10:20 am", "Yesterday, 4:10 pm", "Sunday, 11:02 am", "3 December". */
export function whenText(iso, now = new Date()) {
  const at = new Date(iso);
  if (!iso || Number.isNaN(at.getTime())) return '';
  if (now.getTime() - at.getTime() < 90000) return 'Just now';
  const days = daysAgo(at, now);
  if (days <= 0) return clock(iso);
  if (days === 1) return `Yesterday, ${clock(iso)}`;
  if (days < 7) return `${at.toLocaleDateString('en-CA', { weekday: 'long' })}, ${clock(iso)}`;
  return `${at.getDate()} ${at.toLocaleDateString('en-CA', { month: 'long' })}${at.getFullYear() === now.getFullYear() ? '' : ` ${at.getFullYear()}`}`;
}

/** "less than 1 cent", "6 cents", "$1.20" */
export function costWords(micros) {
  if (!micros) return 'no cost';
  const cents = Math.round(micros / 1e4);
  if (cents < 1) return 'less than 1 cent';
  if (cents === 1) return '1 cent';
  return cents < 100 ? `${cents} cents` : `$${(micros / 1e6).toFixed(2)}`;
}

/** An answer's paragraphs and lists, as safe HTML. `esc` escapes. */
export function sayHtml(say, esc) {
  const bold = (text) => esc(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  let html = '';
  let listing = false;
  for (const raw of String(say || '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const item = /^(?:[-*•]|\d+[.)])\s+(.+)$/.exec(line);
    if (item && !listing) html += '<ul>';
    if (!item && listing) html += '</ul>';
    listing = Boolean(item);
    html += item ? `<li>${bold(item[1])}</li>` : `<p>${bold(line)}</p>`;
  }
  return html + (listing ? '</ul>' : '');
}
