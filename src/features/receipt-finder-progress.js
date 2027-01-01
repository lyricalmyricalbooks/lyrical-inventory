// What a scan is doing and how it went: the bar, the report and the emails that could not be read.
import { draw } from '../lib/draw.js';
import { escapeHtml as esc } from '../lib/html.js';
import { finder, gmailLink, reading, SCAN_CONCURRENCY, tokenLive } from './receipt-finder-state.js';

// Each row of the last scan's report, in the order the publisher cares about:
// what needs them, what was found, then what was passed over and why.
const REPORT_WORDS = {
  failed: ['Couldn’t be read', 'bad'],
  found: ['New receipt found', 'ok'],
  'link-only': ['Receipt only behind a link', 'bad'],
  waiting: ['Already found, waiting in your piles', 'ok'],
  'found-before': ['Already found in an earlier scan', 'ok'],
  filed: ['Already in your expenses', 'ok'],
  dismissed: ['You dismissed this receipt earlier', 'muted'],
  aside: ['Not a receipt', 'muted'],
  'aside-before': ['Not a receipt (checked before)', 'muted'],
};
const REPORT_ORDER = Object.keys(REPORT_WORDS);

export function renderReport() {
  const slot = finder.host.querySelector('[data-finder-report]');
  if (!slot) return;
  const last = finder.state.lastReport;
  const rows = (last?.rows || []).filter(row => row.key?.startsWith(finder.state.account + ':'));
  if (finder.busy || !rows.length) { slot.replaceChildren(); return; }
  const wasOpen = !!slot.querySelector('details[open]');
  const sorted = [...rows].sort((a, b) => REPORT_ORDER.indexOf(a.outcome) - REPORT_ORDER.indexOf(b.outcome));
  const tally = REPORT_ORDER.map(outcome => [outcome, rows.filter(row => row.outcome === outcome).length]).filter(([, n]) => n);
  const when = new Date(last.at);
  const whenText = Number.isFinite(when.getTime()) ? when.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
  draw(slot, `<details class="finder-report"${wasOpen ? ' open' : ''}>
    <summary><span class="finder-report-sum">What this scan did${whenText ? ` <span class="finder-report-when">${esc(whenText)}</span>` : ''}</span>
      <span class="finder-report-tally">${esc(tally.map(([outcome, n]) => `${n} ${REPORT_WORDS[outcome][0].toLowerCase()}`).join(' · '))}</span></summary>
    <ul class="finder-report-list">${sorted.map(row => `
      <li class="finder-report-row is-${REPORT_WORDS[row.outcome]?.[1] || 'muted'}">
        <span class="finder-report-what"><strong>${esc(row.label || 'Email without a subject')}</strong>${row.detail ? `<small>${esc(row.detail)}</small>` : ''}</span>
        <span class="finder-report-outcome">${esc(REPORT_WORDS[row.outcome]?.[0] || row.outcome)}</span>
        <a class="finder-report-open" href="${esc(gmailLink(row.key))}" target="_blank" rel="noopener noreferrer" aria-label="Open in Gmail: ${esc((row.label || 'email').slice(0, 80))}">Open</a>
      </li>`).join('')}</ul>
  </details>`);
}

export function renderProgress() {
  const wrap = finder.host.querySelector('[data-finder-progress]');
  wrap.hidden = !finder.busy || !finder.scanTotal;
  if (wrap.hidden) return;
  const percent = Math.round((finder.scanDone / finder.scanTotal) * 100);
  const fill = finder.host.querySelector('[data-progress-fill]');
  fill.style.width = `${percent}%`;
  wrap.setAttribute('role', 'progressbar');
  wrap.setAttribute('aria-valuemin', '0');
  wrap.setAttribute('aria-valuemax', String(finder.scanTotal));
  wrap.setAttribute('aria-valuenow', String(finder.scanDone));
  finder.host.querySelector('[data-progress-text]').textContent = `${finder.scanDone} of ${finder.scanTotal} emails read`;
}

// One row per REASON, not per email. A scan that trips the same AI-key problem
// 86 times used to print 86 identical retry buttons under the results, which
// buried the single thing the publisher could actually act on.
export function failureGroups() {
  const groups = new Map();
  Object.entries(finder.state.scans).forEach(([key, scan]) => {
    if (!scan.error) return;
    const entry = groups.get(scan.error) || { reason: scan.error, keys: [] };
    entry.keys.push(key);
    groups.set(scan.error, entry);
  });
  return [...groups.values()].sort((a, b) => b.keys.length - a.keys.length);
}

export function renderFailures() {
  const groups = failureGroups();
  if (!groups.length) return '';
  const total = groups.reduce((sum, group) => sum + group.keys.length, 0);
  const canRetry = !finder.busy && tokenLive();
  return `<details class="finder-failures"${groups.length <= 3 ? ' open' : ''}>
    <summary><span class="finder-failures-sum">Why ${total} email${total === 1 ? '' : 's'} couldn’t be read</span>
      <span class="finder-failures-hint">${groups.length === 1 ? 'One reason' : `${groups.length} reasons`}</span></summary>
    <ul class="finder-failures-list">${groups.map(group => `
      <li class="finder-failure">
        <span class="pill amber mono-num">${group.keys.length}</span>
        <p>${esc(group.reason)}</p>
        <button type="button" class="btn sm" data-retry-reason="${esc(group.reason)}" ${canRetry ? '' : 'disabled'}>Try ${group.keys.length === 1 ? 'it' : 'these'} again</button>
      </li>`).join('')}</ul>
    <p class="finder-failures-foot">${tokenLive() ? '' : 'Reconnect Gmail above to try these again. '}Emails that can’t be read are never filed, and never charged twice — trying again only re-reads the ones listed here.</p>
  </details>`;
}

export function stage(key, text, label) {
  const entry = reading.get(key) || { label: '', since: Date.now() };
  if (label !== undefined) entry.label = label;
  entry.text = text; entry.since = Date.now();
  reading.set(key, entry);
  paintReading();
}

export function paintReading() {
  const node = finder.host?.querySelector('[data-progress-now]');
  if (!node) return;
  const now = Date.now();
  node.textContent = [...reading.values()].slice(0, SCAN_CONCURRENCY).map(entry => {
    const secs = Math.floor((now - entry.since) / 1000);
    const name = entry.label ? `“${entry.label.slice(0, 60)}”` : 'An email';
    return `${name}: ${entry.text}${secs >= 3 ? ` (${secs} s)` : ''}`;
  }).join('\n');
}

export function startReadingTicker() {
  reading.clear();
  clearInterval(finder.readingTicker);
  finder.readingTicker = setInterval(paintReading, 1000);
}

export function stopReadingTicker() {
  clearInterval(finder.readingTicker); finder.readingTicker = 0; reading.clear(); paintReading();
}
