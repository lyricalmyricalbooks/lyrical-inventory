// Settings › Problems this week.
//
// When a screen breaks, the app quietly files a report (clientErrors in the
// cloud: what went wrong, on which screen, on which device). Until now nothing
// ever read them back, so a fault that hit every week was only found when the
// publisher happened to mention it. This turns the last week's reports into a
// short list in plain words: what happened, how often, where and when last.
// The reports themselves are trimmed after 60 days so they never pile up.

import { getLocalStorage } from '../data/device.js';
import { escapeHtml } from './html.js';
import { formatSyncAge } from './sync-status.js';
import { cloud } from '../data/cloud.js';

export const PROBLEM_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const PROBLEM_KEEP_MS = 60 * 24 * 60 * 60 * 1000;
const PRUNE_EVERY_MS = 24 * 60 * 60 * 1000;
const PRUNE_KEY = 'lm-client-errors-pruned';

const KIND_TITLES = {
  error: 'A screen ran into an error',
  unhandledrejection: 'A screen ran into an error',
  render: 'A screen couldn’t be drawn',
  'book-size': 'A book is getting too big to save',
  'submission-unreadable': 'An author’s submission couldn’t be read',
  'watch-unreadable': 'A live update for a book couldn’t be read',
  'load-book-failed': 'A book didn’t load',
  'submit-sale-failed': 'An author’s sale didn’t send',
  'submit-expense-failed': 'An expense didn’t save',
  'batch-expense-log-failed': 'An expense didn’t save',
  'batch-expense-submit-failed': 'An expense didn’t save',
};

const SCREENS = {
  pos: 'Sell', manual: 'Add a sale', dashboard: 'Books', history: 'History',
  consignment: 'Bookshops', todo: 'To-do', website: 'Website orders', shipping: 'Shipping',
  money: 'Money', reconcile: 'Stripe', expenses: 'Expenses', receipts: 'Receipts', taxcenter: 'Tax Centre',
  customers: 'Customers', opencall: 'Open Call', sheets: 'Settings', backups: 'Backups',
  today: 'Today', qrcodes: 'QR codes', booknet: 'BookNet', 'all-overview': 'All books',
};

/** The screen a report came from, by name, or '' when it can't be told. */
export function screenName(tab) {
  const id = String(tab || '').replace(/^tab-/, '');
  return SCREENS[id] || '';
}

/**
 * The week's reports, one row per distinct problem, most frequent first.
 * Each: { title, message, count, lastAt, screens: [names], devices, authors }.
 */
export function summarizeProblems(rows, now = Date.now(), windowMs = PROBLEM_WINDOW_MS) {
  const groups = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue;
    const ts = Number(row.ts) || 0;
    if (ts < now - windowMs || ts > now + 60_000) continue;
    const kind = String(row.kind || 'error');
    const message = String(row.message || '').trim();
    const title = KIND_TITLES[kind] || 'Something went wrong';
    const key = `${title}|${message}`;
    const g = groups.get(key) || { title, message, count: 0, lastAt: 0, screens: new Set(), devices: new Set(), authors: 0 };
    g.count += 1;
    g.lastAt = Math.max(g.lastAt, ts);
    const screen = screenName(row.tab);
    if (screen) g.screens.add(screen);
    if (row.ua) g.devices.add(String(row.ua));
    if (row.role === 'author') g.authors += 1;
    groups.set(key, g);
  }
  return [...groups.values()]
    .map(g => ({ ...g, screens: [...g.screens], devices: g.devices.size }))
    .sort((a, b) => b.count - a.count || b.lastAt - a.lastAt);
}

/** One line under a problem: how often, where, by whom, when last. */
export function problemMeta(p, now = Date.now()) {
  const parts = [p.count === 1 ? 'Once' : `${p.count} times`];
  if (p.screens.length) parts.push(`on ${p.screens.slice(0, 2).join(' and ')}`);
  if (p.authors) parts.push(p.authors === p.count ? 'for an author' : 'some for an author');
  const age = formatSyncAge(p.lastAt, now);
  if (age) parts.push(`last ${age}`);
  return parts.join(' · ');
}

/** The card's inside, for the Settings page. `null` problems means "couldn't load". */
export function problemsHtml(problems, now = Date.now()) {
  if (problems === null) {
    return '<p class="settings-problems-empty">Couldn’t load this week’s problems. They show here once you’re online.</p>';
  }
  if (!problems.length) {
    return '<p class="settings-problems-empty"><span class="conn-dot" aria-hidden="true"></span>Nothing went wrong in the app this week.</p>';
  }
  return `<ul class="settings-problems-list">${problems.slice(0, 8).map(p => `
    <li class="settings-problem-row">
      <span class="conn-text">
        <span class="conn-name">${escapeHtml(p.title)}</span>
        <span class="conn-sub">${escapeHtml(problemMeta(p, now))}</span>
        ${p.message ? `<span class="settings-problem-msg">${escapeHtml(p.message.slice(0, 160))}</span>` : ''}
      </span>
    </li>`).join('')}</ul>`;
}

/** Whether the daily trim of old reports is due on this device. */
export function pruneDue(store = getLocalStorage(), now = Date.now()) {
  try {
    const last = Number(store?.getItem(PRUNE_KEY)) || 0;
    if (now - last < PRUNE_EVERY_MS) return false;
    store?.setItem(PRUNE_KEY, String(now));
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Fill Settings › Problems this week from the cloud, and trim reports older
 * than 60 days once a day. Quiet on every failure: this is a diagnostic.
 */
export async function refreshProblemsCard(doc = typeof document === 'undefined' ? null : document, now = Date.now()) {
  const box = doc?.getElementById('settings-problems');
  const wrap = doc?.getElementById('settings-problems-wrap');
  if (!box || !wrap || typeof window === 'undefined' || typeof cloud.readClientErrors !== 'function') return;
  wrap.hidden = false;
  let rows = null;
  try { rows = await cloud.readClientErrors(now - PROBLEM_WINDOW_MS); } catch (_) { rows = null; }
  box.innerHTML = problemsHtml(rows === null ? null : summarizeProblems(rows, now), now);
  if (pruneDue(undefined, now) && typeof cloud.pruneClientErrors === 'function') {
    cloud.pruneClientErrors(now - PROBLEM_KEEP_MS).catch(() => {});
  }
}
