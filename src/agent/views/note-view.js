// The assistant's home: today's note, what waits for a yes, and the owner's rules. Pure string builders.
import { greeting, noteLine, ruleLine } from '../words.js';

export const FACE = (size = 36) =>
  `<svg class="ag-face" aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 64 64"><path class="ag-face-bubble" d="M32 9c15 0 26 9.500 26 23S47 55 32 55c-3.500 0-6.800-.5-9.800-1.500L9 59l3.800-11.500C8.500 43.400 6 38 6 32 6 18.500 17 9 32 9Z"/><ellipse cx="23.500" cy="31" rx="3.600" ry="4.800"/><ellipse cx="40.500" cy="31" rx="3.600" ry="4.800"/><path class="ag-face-smile" d="M26.500 40.500c3 3.600 8 3.600 11 0"/></svg>`;
const icon = (d) => `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
export const ICONS = {
  arrow: icon('<path d="M5 12h14M13 6l6 6-6 6"/>'),
  close: icon('<path d="M6 6l12 12M18 6 6 18"/>'),
  back: icon('<path d="M19 12H5M11 6l-6 6 6 6"/>'),
  find: icon('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.500-3.500"/>'),
  down: icon('<path d="m6 9 6 6 6-6"/>'),
  settings: icon('<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>'),
  send: icon('<path d="M12 19V5M6 11l6-6 6 6"/>'),
  stop: icon('<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor"/>'),
  add: icon('<path d="M12 5v14M5 12h14"/>'),
  jobs: icon('<path d="M11 6h9M11 12h9M11 18h9M4 6l1.500 1.500L8 5M4 12l1.500 1.500L8 11M4 18l1.500 1.500L8 17"/>'),
  mic: icon('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>'),
};
const TRUCK = '<path d="M3 6h11v11H3zM14 10h4l3 3v4h-7"/><circle cx="7.500" cy="18" r="1.800"/><circle cx="17" cy="18" r="1.800"/>';
const BOX = '<path d="m12 3 8 4.500v9L12 21l-8-4.500v-9zM4 7.500l8 4.500 8-4.500M12 12v9"/>';
const SHOP = '<path d="M4 10v10h16V10M3 10l2-6h14l2 6a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0M10 20v-5h4v5"/>';
const DIFFER = '<path d="M5 9h14M5 15h14M17 4 7 20"/>';
const LOOKS = {
  orders: [TRUCK, 'apricot'], low: [BOX, 'sky'], owed: [SHOP, 'lilac'], match: [DIFFER, 'mint'],
  messages: ['<path d="M3 6h18v12H3zM3 7l9 7 9-7"/>', 'well'],
  reviews: ['<path d="m12 4 2.500 5.200 5.500.8-4 4 1 5.500-5-2.700-5 2.700 1-5.500-4-4 5.500-.8z"/>', 'well'],
  goal: ['<path d="m4 6 1.500 1.500L8 5M4 13l1.500 1.500L8 12M12 6h8M12 13h8M12 19h8M4 19h3"/>', 'mint'],
  trouble: ['<path d="M12 4 2.500 20h19zM12 10v4M12 17v.5"/>', 'apricot'],
  other: ['<path d="M5 5h14v14H5zM9 12l2 2 4-4"/>', 'well'],
};

/** Which picture a row of this app's own takes. */
const looksOf = (row) => {
  const key = String(row.key || '');
  if (row.look) return row.look;
  if (['chase', 'invoice', 'make-invoice'].includes(row.action)) return 'owed';
  if (/^stock-/.test(key)) return 'low';
  if (/^(orders|parcels|website-orders)-/.test(key)) return 'orders';
  if (/^money-/.test(key)) return 'owed';
  return 'other';
};

/** A step done in this app is ticked here; something wrong with one of its books opens that book. */
function inThisApp(i, goals) {
  const step = i.action.goal || (i.id.startsWith('goal-') && { id: i.id.slice(5), step: goals.find((g) => `goal-${g.id}` === i.id)?.steps.find((s) => !s.done)?.id });
  if (step?.step) return { action: 'goal-tick', key: JSON.stringify({ id: step.id, step: step.step, done: true }), label: 'Mark done', short: 'Done' };
  const book = String(i.hush || '').split('|')[1];
  return book ? { action: 'book', key: book, label: 'Open the book', short: 'Open' } : { action: 'route', key: 'all-overview', label: 'Open', short: 'Open' };
}

/**
 * Today's list: the note both apps share, then what only this app knows. The late and unbilled shops here can be
 * settled on the spot, so they stand in for the note's own line about them.
 */
export function noteRows({ note = null, goals = [], shop = [], websiteAdmin = '' } = {}) {
  // A line that only opens this app says nothing here, except what is still to do or looks wrong in it.
  const shared = (note?.items || []).filter((i) => !i.action?.app || /^(goal|trouble)-/.test(i.id));
  const has = (kind) => shared.some((i) => i.id.split('-')[0] === kind);
  const mine = shop.filter((r) => {
    const look = looksOf(r);
    if (note && r.group === 'website') return false;
    return !((look === 'low' && has('low')) || (look === 'orders' && has('orders') && /^(website-|orders-)/.test(String(r.key))));
  });
  const money = mine.filter((r) => looksOf(r) === 'owed');
  const rest = mine.filter((r) => looksOf(r) !== 'owed');
  const theirs = (kinds, not = false) => shared
    .filter((i) => kinds.includes(i.id.split('-')[0]) !== not && !(money.length && i.id.startsWith('owed')))
    .map((i) => ({
      look: i.id.split('-')[0], title: i.title, detail: i.sub, label: i.action.label, short: i.action.short,
      ...(i.hush ? { hush: JSON.stringify({ key: i.hush, title: i.title }) } : {}),
      ...(i.action.goal || i.action.app ? inThisApp(i, goals) : i.action.tab ? { href: `${websiteAdmin}#${i.action.tab}` } : i.action.job ? { action: 'job', key: JSON.stringify({ job: i.action.job, words: i.title }) } : { action: 'ask-question', key: i.action.ask }),
    }));
  // Two of the late shops at most before the rest, so one long week of invoices never hides everything else.
  return [...theirs(['orders', 'low']), ...money.slice(0, 2), ...theirs(['orders', 'low'], true), ...rest, ...money.slice(2)];
}

function goHtml(r, { esc, fixHtml }) {
  const name = `aria-label="${esc(`${r.label}: ${r.title}`)}"`;
  const said = r.short && r.short !== r.label ? `<span class="ag-long">${esc(r.label)}</span><span class="ag-short">${esc(r.short)}</span>` : esc(r.label);
  if (r.href) return `<a class="ag-b ag-b-sm" data-open-website ${name} href="${esc(r.href)}" target="lm-website-admin">${said}</a>`;
  if (r.fix && fixHtml) return fixHtml(r.fix, 'ag-b ag-b-sm');
  return `<button type="button" class="ag-b ag-b-sm" data-agent="${esc(r.action)}" data-key="${esc(r.key)}" ${name}>${said}</button>`;
}

const SHOWN = 6;
/** vm: { rows, both, ready, waiting, problem, missing, resting, last, now, esc, fixHtml } */
export function renderNote(vm) {
  const { rows, esc } = vm;
  const line = !vm.ready || vm.waiting ? (vm.both ? 'Looking at both apps…' : 'Opening your records…') : noteLine(rows.length, { both: vm.both, now: vm.now, shown: Math.min(rows.length, SHOWN) });
  const list = vm.ready && rows.length
    ? `<ul class="ag-note-list">${rows.slice(0, SHOWN).map((r) => {
      const [pic, tint] = LOOKS[looksOf(r)] || LOOKS.other;
      return `<li><span class="ag-note-icon" data-tint="${tint}">${icon(pic)}</span><div><strong>${esc(r.title)}</strong>${r.detail ? `<small>${esc(r.detail)}</small>` : ''}</div><span class="ag-note-acts">${goHtml(r, vm)}${
        r.also ? `<button type="button" class="ag-b ag-b-sm ag-b-quiet" data-agent="${esc(r.also.action)}" data-key="${esc(r.also.key)}" aria-label="${esc(`${r.also.label}: ${r.title}`)}">${esc(r.also.label)}</button>` : ''
      }${r.hush ? `<button type="button" class="ag-round ag-hush" data-agent="hush" data-key="${esc(r.hush)}" aria-label="${esc(`Stop mentioning: ${r.title}`)}" title="Stop mentioning this">${ICONS.close}</button>` : ''}</span></li>`;
    }).join('')}</ul>`
    : !vm.ready || vm.waiting ? '<div class="ag-note-wait" aria-hidden="true"><span></span><span></span><span></span></div>' : '';
  const small = [
    vm.problem && `<p class="ag-small">${esc(vm.problem)} Only this app's list is shown. <button type="button" class="ag-link" data-agent="note-retry">Try again</button></p>`,
    vm.missing && '<p class="ag-small">The website could not read this app just now, so some lines may be missing.</p>',
    vm.resting && '<p class="ag-small">It answers questions, and prepares changes once it passes its practice. <button type="button" class="ag-link" data-agent="page" data-key="settings">See its practice</button></p>',
  ].filter(Boolean).join('');
  const links = [
    rows.length > SHOWN && '<button type="button" class="ag-link" data-agent="route" data-key="todo">See your whole to-do list</button>',
    vm.last && '<button type="button" class="ag-link" data-agent="talk">Back to your last chat</button>',
  ].filter(Boolean).join('');
  return `<div class="ag-note-top">${FACE(58)}<div><h2>${esc(greeting(vm.now))}</h2><p role="status">${esc(line)}</p></div></div>${vm.quiet ? '<div class="ag-gone" role="status"><span>It won\'t mention this again.</span><button type="button" class="ag-b ag-b-sm" data-agent="hush-back">Put it back</button></div>' : ''}${vm.wrong ? `<p class="ag-problem" role="alert">${esc(vm.wrong)}</p>` : ''}${list}${small}${links ? `<div class="ag-note-links">${links}</div>` : ''}`;
}

/** What waits for a yes, beside the chat; one bar on a phone. */
export function renderYes({ rows, esc }) {
  if (!rows.length) return '';
  return `<div class="ag-tile-head"><h2>Needs your yes</h2><p>${rows.length} waiting</p></div>
    <ul class="ag-yes-list">${rows.slice(0, 3).map((r) => `<li><button type="button" data-agent="${esc(r.action)}" data-key="${esc(r.key)}"><span><strong>${esc(r.title)}</strong>${r.detail ? `<small>${esc(r.detail)}</small>` : ''}</span>${ICONS.arrow}</button></li>`).join('')}</ul>
    ${rows.length > 3 ? '<button type="button" class="ag-b ag-b-wide" data-agent="page" data-key="approvals">See them all</button>' : ''}`;
}
export const renderYesBar = (rows) => (rows.length
  ? `<button type="button" class="ag-b ag-yes-bar" data-agent="page" data-key="${rows.length === 1 ? rows[0].key : 'approvals'}">${rows.length} ${rows.length === 1 ? 'thing needs' : 'things need'} your yes</button>`
  : '');

/** vm: { rules, used, off, offline, adding, busy, problem, gone, now, esc } */
export function renderRules(vm) {
  const { rules, esc } = vm;
  const head = `<div class="ag-tile-head"><h2>Your rules</h2><p>${vm.off ? 'These are kept by the website\'s Assistant, which is off' : rules.length ? 'It follows these every time' : 'Tell it once, and it follows it every time'}</p></div>`;
  if (vm.off) return head;
  const list = rules.length
    ? `<ul class="ag-rule-list">${rules.map((r) => `<li><div><strong>${esc(r.text)}</strong><small>${esc(ruleLine(r, vm.used, vm.now))}</small></div><button type="button" class="ag-round" data-agent="rule-drop" data-key="${esc(r.id)}" aria-label="${esc(`Remove the rule: ${r.text}`)}" title="Remove">${ICONS.close}</button></li>`).join('')}</ul>`
    : '';
  const gone = vm.gone ? '<div class="ag-gone" role="status"><span>Rule removed.</span><button type="button" class="ag-b ag-b-sm" data-agent="rule-back">Put it back</button></div>' : '';
  const form = vm.adding
    ? `<form class="ag-form" id="ag-rule-form"><label for="ag-rule">The rule, in your own words</label><textarea id="ag-rule" name="rule" rows="2" maxlength="200" placeholder="Reorder a book when it drops under 10 copies"></textarea>
        <div class="ag-answer"><button type="submit" class="ag-b ag-b-ink"${vm.busy ? ' disabled' : ''}>${vm.busy ? 'Saving…' : 'Follow it'}</button><button type="button" class="ag-b" data-agent="rule-cancel">Cancel</button></div></form>`
    : '<button type="button" class="ag-b ag-b-wide" data-agent="rule-new">Add a rule</button>';
  return head + list + gone + form + (vm.problem ? `<p class="ag-problem" role="alert">${esc(vm.problem)}</p>` : '');
}
