// The one line at the top of every page that says what is waiting for the
// owner, in place of the old banners. It reads the same list as the To-do page
// (visibleAttentionResult in attention.js), so the count here, the badge in the menu
// and the To-do page always agree. "See all" opens the list in place; when only
// one thing waits, its own button sits on the line instead.
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { isUrgent } from '../lib/attention-signals.js';
import { registerActions } from '../lib/actions.js';

// These pages are the list already.
const OWN_LIST = new Set(['todo']);
let open = false;

// The same thing waiting on several books is said once, with its number.
const TOGETHER = {
  'Invoice past its due date': 'invoices past due',
  'Stock running low': 'books running low',
  'A store owes you money': 'stores owe you money',
  'Invoice sent, no due date set': 'sent invoices with no due date',
  'Invoice never sent': 'invoices never sent',
  'Expenses waiting to be paid back': 'books with expenses to pay back',
  'Artist has asked to be paid': 'artists have asked to be paid',
  'Production cost not entered': 'books with no production cost',
  'No payment link': 'books with no payment link',
};

/** "3 invoices past due, 2 books running low, and 4 more" */
function foldedSummary(rows) {
  const counts = new Map();
  for (const r of rows) counts.set(r.label, (counts.get(r.label) || 0) + 1);
  const said = [...counts].map(([label, n]) => (n === 1 ? label : TOGETHER[label] ? `${n} ${TOGETHER[label]}` : `${label} (${n})`));
  const shown = said.slice(0, 3);
  const covered = [...counts.values()].slice(0, 3).reduce((a, n) => a + n, 0);
  if (rows.length > covered) shown.push(`and ${rows.length - covered} more`);
  return shown.join(', ');
}

/** What the line says, or null when nothing waits. */
function needsYouLine(signals = []) {
  const rows = signals.filter(isUrgent);
  if (!rows.length) return null;
  const one = rows.length === 1;
  return {
    rows,
    count: `${rows.length} thing${one ? ' needs' : 's need'} you`,
    summary: foldedSummary(rows),
    fix: one ? rows[0].fix || null : null,
  };
}

/**
 * Draws the line.
 * @param {{signals?: any[]} | null} result what the To-do list holds
 * @param {{tab?: string, hidden?: boolean, rowHtml: (s: any) => string, fixHtml: (fix: any, cls: string) => string}} how
 */
function renderNeedsYou(result, { tab = '', hidden = false, rowHtml, fixHtml }) {
  const host = document.getElementById('needs-you');
  if (!host) return;
  const line = hidden || OWN_LIST.has(tab) ? null : needsYouLine(result?.signals);
  host.hidden = !line;
  if (!line) { host.innerHTML = ''; return; }
  const single = !!line.fix;
  if (single) open = false;
  const button = single
    ? fixHtml({ ...line.fix, label: 'Look at it' }, 'btn needs-you-btn')
    : `<button type="button" class="btn needs-you-btn" data-action="needsYou.toggle" aria-expanded="${open}" aria-controls="needs-you-list">${open ? 'Close' : 'See all'}</button>`;
  draw(host, `<div class="needs-you-line">
      <span class="needs-you-dot" aria-hidden="true"></span>
      <strong class="needs-you-count">${escapeHtml(line.count)}</strong>
      <span class="needs-you-sum">${escapeHtml(line.summary)}</span>
      ${button}
    </div>
    <div class="needs-you-list" id="needs-you-list"${open && !single ? '' : ' hidden'}>${open && !single ? line.rows.map(rowHtml).join('') : ''}</div>`);
}

/** Wired once by main.js, which knows how to draw the line again. */
function initNeedsYou(redraw) {
  registerActions({
    'needsYou.toggle': () => {
      open = !open;
      redraw();
      /** @type {HTMLElement | null} */ (document.querySelector('#needs-you [data-action="needsYou.toggle"]'))?.focus();
    },
  });
}

export { initNeedsYou, needsYouLine, renderNeedsYou };
