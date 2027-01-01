// Settings › Cloud costs: what the screen shows, from the summary the website writes each morning
// (websiteLink/cloudCosts, "Cloud costs" in docs/website-link.md). Pure, so it is tested without the page.

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Whole cents → "CA$10.32" (or US$… for a USD account). */
export function costMoney(cents, currency = 'CAD') {
  const n = Math.round(Number(cents) || 0);
  const sign = currency === 'USD' ? 'US$' : currency === 'CAD' ? 'CA$' : `${currency} `;
  return `${n < 0 ? '−' : ''}${sign}${(Math.abs(n) / 100).toFixed(2)}`;
}

/** "2026-11" → "November 2026" (short: "Nov 2026"). */
export function monthName(key, /** @type {{ short?: boolean }} */ { short = false } = {}) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(key || ''));
  if (!m) return '';
  return `${(short ? SHORT : MONTHS)[Number(m[2]) - 1]} ${m[1]}`;
}

/** "Mostly: running code", from a project's biggest charge. */
function mostly(project) {
  if (project.subCent) return 'Less than one cent after credits';
  if (project.billed < 0) return 'Net credit';
  if (!project.billed) return project.note || 'Inside Google\'s free allowance';
  const top = (project.items || [])[0];
  if (project.note) return project.note;
  return top ? `Mostly: ${top.label.charAt(0).toLowerCase()}${top.label.slice(1)}` : '';
}

function share(part, whole) {
  if (!whole || !part) return '';
  const pct = Math.round((part / whole) * 100);
  return pct < 1 ? 'under 1%' : `${pct}%`;
}

/** "6:10 this morning" / "Dec 4, 6:10", in the device's time zone. */
export function updatedWords(iso, now = new Date()) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const time = d.toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' });
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return d.getHours() < 12 ? `${time} this morning` : `${time} today`;
  return `${d.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' })}, ${time}`;
}

/**
 * Everything the tab draws for one month. `summary` is the stored document or null; `month` is the chosen "YYYY-MM"
 * (default: the newest finished month, else the newest). Returns `{ state }` with state "empty" (no document yet),
 * "waiting" (export switched on, no numbers yet), or "ready" with tiles, rows and the footnote. A stale or failed
 * morning keeps the last numbers and adds `problem`.
 */
export function costsView(summary, { month = '', now = new Date() } = {}) {
  if (!summary) return { state: 'empty' };
  const months = Array.isArray(summary.months) ? summary.months : [];
  if (!months.length) return { state: summary.status === 'error' ? 'error' : 'waiting' };
  const currency = summary.currency || 'CAD';
  const money = (c) => costMoney(c, currency);
  const pick = months.find((m) => m.month === month) || months.find((m) => !m.current) || months[0];
  const current = months.find((m) => m.current);
  const positive = pick.projects.reduce((sum, p) => sum + Math.max(0, p.billed), 0);
  const max = Math.max(1, ...pick.projects.map((p) => p.billed || 0));
  /** @type {Record<string, any>[]} */
  const tiles = [{
    key: 'billed', mint: true,
    label: pick.current ? `${monthName(pick.month, { short: false }).split(' ')[0]} so far` : `Billed for ${monthName(pick.month).split(' ')[0]}`,
    value: money(pick.billed),
    note: pick.credits ? `Google applied ${money(pick.credits)} in credits.` : 'No credits reported.',
  }];
  if (current && current !== pick) {
    tiles.push({
      key: 'current', label: `${monthName(current.month).split(' ')[0]} so far`, value: money(current.billed),
      note: current.forecast != null ? `Expected for the month: about ${money(current.forecast)}` : 'Too early in the month to say where it will end.',
    });
  } else if (pick.current) {
    tiles.push({
      key: 'forecast', label: 'Expected for the month', value: pick.forecast != null ? `about ${money(pick.forecast)}` : '—',
      note: pick.forecast != null ? 'If the rest of the month goes like the start.' : 'Too early in the month to say.',
    });
  }
  if (summary.budget && summary.budget.amount) {
    tiles.push({ key: 'budget', label: 'Budget alert', value: money(summary.budget.amount), unit: '/ month', note: 'You get an email at half, most and all of it.' });
  }
  const rows = pick.projects.map((p, i) => ({
    id: p.id,
    name: p.name,
    sub: mostly(p),
    amount: p.subCent ? `< ${money(1)}` : money(p.billed),
    share: p.subCent || p.billed < 0 ? '' : p.billed ? share(p.billed, positive) : 'free',
    width: p.billed > 0 ? Math.max(1, Math.round((p.billed / max) * 100)) : 0,
    tone: Math.min(i, 4),
    items: (p.items || []).map((it) => ({ label: it.label, amount: money(it.amount) })),
  }));
  // BigQuery REST timestamps can arrive as Unix seconds.
  const raw = summary.exportedAt;
  const exported = raw && Number.isFinite(Number(raw)) ? Number(raw) * 1000 : raw;
  const recent = (stamp) => {
    const age = now.getTime() - new Date(stamp).getTime();
    return age >= 0 && age <= 30 * 3600000;
  };
  const fresh = summary.status === 'ok' && recent(summary.updatedAt) && recent(exported);
  return {
    state: 'ready',
    month: pick.month,
    monthLabel: monthName(pick.month),
    options: months.map((m) => ({ value: m.month, label: monthName(m.month) + (m.current ? ' (so far)' : '') })),
    tiles,
    total: pick.billed,
    stack: rows.filter((r) => r.width > 0).map((r) => ({ tone: r.tone, part: positive ? (pick.projects.find((p) => p.id === r.id).billed / positive) : 0 })),
    rows,
    rowLabel: pick.current ? `${monthName(pick.month)} so far, before tax` : `${monthName(pick.month)}, before tax`,
    foot: `Google billing export: ${exported && updatedWords(exported, now) || 'time unavailable'}. ${currency} before tax. Totals and individual charges are rounded separately.`,
    problem: summary.status === 'error' ? 'This morning\'s update didn\'t come through. These are the last numbers Google sent; the app tries again tomorrow morning.' : fresh ? '' : 'These are the last available figures. A recent Google billing export could not be confirmed.',
    upToDate: fresh,
  };
}

/** The chip on Settings › All settings: last finished month's total, or a plain word. */
export function costsRowStatus(summary) {
  const months = summary && Array.isArray(summary.months) ? summary.months : [];
  const done = months.find((m) => !m.current) || months[0];
  if (!done) return { status: summary ? 'Waiting for Google' : 'Open', tone: 'plain' };
  return { status: `${costMoney(done.billed, summary.currency)} in ${monthName(done.month, { short: true }).split(' ')[0]}`, tone: 'plain' };
}
