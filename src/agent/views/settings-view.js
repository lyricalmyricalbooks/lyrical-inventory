import { escapeHtml } from '../../lib/html.js';
import { statusBadge } from '../ui-primitives.js';

const defaultEsc = (v) => escapeHtml(String(v ?? ''));
const defaultBtn = (esc) => (action, label, id = '', primary = false) =>
  `<button type="button" class="btn sys-target ${primary ? 'gold' : 'ghost'}" data-agent="${esc(action)}" data-key="${esc(id)}">${esc(label)}</button>`;
const defaultLine = (esc) => (name, value) =>
  `<div class="ag-stat"><span>${esc(name)}</span><strong>${esc(value)}</strong></div>`;
const defaultCard = (esc) => (title, content, buttons = '') =>
  `<article class="ag-card"><h3>${esc(title)}</h3>${content}<div class="ag-line">${buttons}</div></article>`;

export function renderSettingsView(vm = {}) {
  const esc = typeof vm.esc === 'function' ? vm.esc : defaultEsc;
  const btn = typeof vm.btn === 'function' ? vm.btn : defaultBtn(esc);
  const line = typeof vm.line === 'function' ? vm.line : defaultLine(esc);
  const card = typeof vm.card === 'function' ? vm.card : defaultCard(esc);

  const usage = Number(vm.usage) || 0;
  const rawLimit = Number(vm.limit);
  const limit = Number.isFinite(rawLimit) && rawLimit >= 0 ? rawLimit : 80;
  const pct =
    limit <= 0 ? (usage > 0 ? 100 : 0) : Math.max(0, Math.min(100, Math.round((usage / limit) * 100)));
  const tone = pct >= 85 ? 'high' : pct >= 50 ? 'mid' : 'low';
  const colorToken = tone === 'high' ? 'var(--red)' : tone === 'mid' ? 'var(--amber)' : 'var(--green)';
  const schedule = vm.schedule || null;

  return (
    card(
      'AI usage',
      line('Requests today on this device', usage) +
        `<div class="ag-quota-bar" role="progressbar" aria-label="Daily AI usage" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><span class="ag-quota-fill ag-quota-${tone}" style="width:${pct}%;background:${colorToken}"></span></div>` +
        `<label>Daily request limit<input name="limit" type="number" inputmode="numeric" min="0" step="1" max="1000" value="${esc(limit)}"></label>` +
        '<p>Local reviews use no AI. Provider choices and consent stay in Assistant.</p>',
      btn('limit', 'Save limit'),
    ) +
    card(
      'Scheduled email checks',
      `<p>Use the connected Google Sheet to count likely receipts and deliveries. Existing scans keep their settings. No customer messages are sent.</p>
      <p>${schedule ? esc(schedule.cadence + ' · Last check ' + (schedule.last || 'never')) : 'Requires the v68 Sheet script. Older scripts still support local checks.'}</p>
      ${schedule?.lastError ? `<div class="ag-line">${statusBadge('failed', 'Last check issue')}<span>${esc(schedule.lastError)}</span></div>` : ''}`,
      btn('schedule', 'Check status', 'status') +
        btn('schedule', 'Hourly', 'hourly') +
        btn('schedule', 'Daily around 8', 'daily') +
        btn('schedule', 'Turn off', 'off') +
        btn('digest', 'Send owner digest'),
    ) +
    card(
      'Private workspace',
      '<p>Disabling this preview hides the workspace on this device. Scheduled checks are controlled separately.</p>',
      btn('disable', 'Disable preview'),
    )
  );
}
