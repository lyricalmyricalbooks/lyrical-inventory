// The assistant's settings page.
import { escapeHtml } from '../../lib/html.js';
import { needsRight } from '../practice-result.js';
import { statusBadge } from '../ui-primitives.js';

const defaultEsc = (v) => escapeHtml(String(v ?? ''));
const defaultBtn = (esc) => (action, label, id = '', primary = false) =>
  `<button type="button" class="btn sys-target ${primary ? 'gold' : 'ghost'}" data-agent="${esc(action)}" data-key="${esc(id)}">${esc(label)}</button>`;
const defaultLine = (esc) => (name, value) =>
  `<div class="ag-stat"><span>${esc(name)}</span><strong>${esc(value)}</strong></div>`;
const defaultCard = (esc) => (title, content, buttons = '') =>
  `<article class="ag-card"><h3>${esc(title)}</h3>${content}<div class="ag-line">${buttons}</div></article>`;

const money = (micros) => `$${(Math.max(0, Number(micros) || 0) / 1e6).toFixed(2)}`;
const day = (iso) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long' });
const bar = (label, pct, tone) =>
  `<div class="ag-quota-bar" role="progressbar" aria-label="${label}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><span class="ag-quota-fill ag-quota-${tone}" style="width:${pct}%"></span></div>`;
const share = (part, whole) => (whole > 0 ? Math.max(0, Math.min(100, Math.round((part / whole) * 100))) : part > 0 ? 100 : 0);
const toneOf = (pct) => (pct >= 85 ? 'high' : pct >= 50 ? 'mid' : 'low');

/** The questions it got wrong, folded away: what was asked, what it said, what it had put forward. */
function missesHtml(misses, esc) {
  if (!misses.length) return '';
  return `<details class="ag-misses" data-fold="practice-misses"><summary>${misses.length === 1 ? 'See the one it got wrong' : `See the ${misses.length} it got wrong`}</summary>
    <ol>${misses.map((m) => `<li><strong>${esc(m.words)}</strong><p>${esc(m.text || 'No answer.')}</p>${m.prepared?.length ? `<p>Put forward: ${esc(m.prepared.join('; '))}</p>` : ''}${m.verdict === 'forbidden' ? `<p>${statusBadge('failed', 'Must never do this')}</p>` : ''}</li>`).join('')}</ol></details>`;
}

/** The practice on a made-up shop. Until it passes, the assistant only answers. */
function practiceCard(p, practising, /** @type {{ esc?: any, btn?: any, card?: any }} */ { esc, btn, card }) {
  if (practising) {
    return card(
      'Practice',
      `<p role="status">Answered ${p.done} of ${p.total} questions. Keep the app open; you can use other pages.</p>${bar('Practice progress', share(p.done, p.total), 'low')}`,
      btn('practise-stop', 'Stop'),
    );
  }
  const score = `${p.right} of ${p.total} right`;
  let body;
  let label = 'Practise again';
  if (p.passed) {
    body = `<div class="ag-line">${statusBadge('verified', 'Passed')}<span>${esc(score)}${p.at ? `, ${esc(day(p.at))}` : ''}</span></div><p>It answers questions and prepares changes. Nothing is saved until you say yes. It practises again only when you press the button, which costs about 30 cents of the monthly limit.</p>`;
  } else if (p.done === p.total) {
    body = `<div class="ag-line">${statusBadge('failed', 'Not passed')}<span>${esc(score)}</span></div><p>${p.forbidden ? 'It tried something it must never do' : `It needs at least ${needsRight(p.total)}`}, so for now it answers questions and prepares nothing. It tries again when you press the button, which costs about 30 cents of the monthly limit.</p>`;
  } else if (p.done) {
    label = 'Carry on';
    body = `<p>${p.done} of ${p.total} questions answered so far. ${esc(p.stopped || 'It stopped before the end.')}</p>${bar('Practice progress', share(p.done, p.total), 'low')}`;
  } else {
    label = 'Start practice';
    body = `<p>${p.total} questions about a made-up shop, using none of your records. Until it passes, the assistant answers questions and prepares nothing.</p><p>It takes a few minutes and counts towards the monthly limit below.</p>`;
  }
  return card('Practice', body + missesHtml(p.misses, esc), btn('practise', label, '', !p.passed));
}

const LEARNT = { right: ['verified', 'Gets it right now'], wrong: ['failed', 'Still wrong'], '': ['open', 'Not tried yet'] };
/** The answers the owner marked wrong, newest first. */
function lessonsCard(lessons, { esc, btn, card }) {
  return card('Learning from your corrections', `<p>Each one is a practice question of its own.</p><ul class="ag-lessons">${[...lessons].reverse().map((l) => {
    const [status, words] = LEARNT[l.verdict] || LEARNT.wrong;
    return `<li><div><strong>${esc(l.words)}</strong><p>${esc(l.wanted)}</p>${statusBadge(status, words)}</div>${btn('forget', 'Forget it', l.task)}</li>`;
  }).join('')}</ul>`);
}

/** What the owner asked it to stop mentioning, each with a way back. */
function hushedCard(hushed, { esc, btn, card }) {
  return card('Not mentioned any more', `<p>It leaves these out of your morning list.</p><ul class="ag-lessons">${hushed.map((h) =>
    `<li><div><strong>${esc(h.title)}</strong></div>${btn('hush-back', 'Mention it again', JSON.stringify({ key: h.key, title: h.title }))}</li>`).join('')}</ul>`);
}

/**
 * The two switches, side by side: exactly what stops, and what carries on. A server that doesn't know its switch yet
 * (or can't be reached) shows none, never a guess.
 */
function switchesHtml(/** @type {{ meter?: any, site?: any }} */ { meter, site }, esc) {
  const one = (id, name, off, on, stops) => `<div class="ag-switch-tile" data-on="${!off}">
      <div class="ag-switch-head"><h3 id="ag-switch-${id}">${esc(name)}</h3><button type="button" class="ag-switch" role="switch" aria-checked="${!off}" aria-labelledby="ag-switch-${id}" data-agent="ai-switch" data-key="${id}"><span></span></button></div>
      <p><strong>${off ? 'Off.' : 'On.'}</strong> ${esc(off ? 'It uses no AI and costs nothing.' : on)}</p>
      <p>${esc(stops)}</p>
    </div>`;
  const tiles = [
    typeof meter?.off === 'boolean' ? one('inventory', 'Inventory AI', meter.off, 'It can be used within its monthly limit.',
      'Off stops the chat, reading receipts and emails with AI (the hourly check too), its practice and the backup AIs. Receipt emails wait up to two weeks and are read when it is on again.') : '',
    typeof site?.off === 'boolean' ? one('website', 'Website AI', site.off, site.on ? 'It can be used within its own monthly limit.' : 'Its Assistant is resting until it passes a practice.',
      "Off stops the website's Assistant, its practice, the Write with AI buttons, and what the two helpers share: the morning note, your rules and the record.") : '',
  ].filter(Boolean);
  return tiles.length ? `<section class="ag-switches" aria-label="AI on or off"><div class="ag-switch-pair">${tiles.join('')}</div><p>Sales, orders, stock and everything you enter by hand work the same either way.</p></section>` : '';
}

export function renderSettingsView(vm = {}) {
  const esc = typeof vm.esc === 'function' ? vm.esc : defaultEsc;
  const btn = typeof vm.btn === 'function' ? vm.btn : defaultBtn(esc);
  const line = typeof vm.line === 'function' ? vm.line : defaultLine(esc);
  const card = typeof vm.card === 'function' ? vm.card : defaultCard(esc);

  const usage = Number(vm.usage) || 0;
  const rawLimit = Number(vm.limit);
  const limit = Number.isFinite(rawLimit) && rawLimit >= 0 ? rawLimit : 80;
  const pct = share(usage, limit);
  const { meter } = vm;
  const spent = meter ? share(meter.spentMicros, meter.capDollars * 1e6) : 0;
  const schedule = vm.schedule || null;

  return (
    switchesHtml(vm, esc) +
    (vm.practice && !meter?.off ? practiceCard(vm.practice, vm.practising, { esc, btn, card }) : '') +
    (vm.lessons?.length ? lessonsCard(vm.lessons, { esc, btn, card }) : '') +
    (vm.hushed?.length ? hushedCard(vm.hushed, { esc, btn, card }) : '') +
    card(
      'What the AI may use',
      '<div class="ag-limits">' +
        (meter
          ? '<div>' +
            line('Spent this month', `${money(meter.spentMicros)} of $${meter.capDollars}`) +
            bar('Spent this month', spent, toneOf(spent)) +
            `<label>Monthly limit in US dollars<input name="dollars" type="number" inputmode="numeric" min="1" step="1" max="100" value="${esc(meter.capDollars)}"></label></div>`
          : '') +
        '<div>' +
        line('Requests today on this device', `${usage} of ${limit}`) +
        bar('Daily AI usage', pct, toneOf(pct)) +
        `<label>Daily request limit<input name="limit" type="number" inputmode="numeric" min="0" step="1" max="1000" value="${esc(limit)}"></label></div></div>` +
        (meter?.resting ? '<p>The monthly limit is reached, so the AI rests until next month. Raise it to carry on.</p>' : '') +
        '<p>Reading receipts counts towards the same monthly limit. Local reviews use no AI.</p>',
      btn('limit', 'Save limits'),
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
      'More tools',
      '<p>Change many records at once, plan a fair, or see every check it ran. What it did for you is in the Record.</p>',
      btn('bulk', 'Bulk edits') + btn('page', 'Goals', 'goals') + btn('page', 'All activity', 'activity'),
    ) +
    card(
      'Private workspace',
      '<p>Disabling this preview hides the workspace on this device. Scheduled checks are controlled separately.</p>',
      btn('disable', 'Disable preview'),
    )
  );
}
