// A bigger job laid out in the chat: what was found, the parts that wait for a yes, and drafts to send yourself. Pure.
import { didTag } from '../record.js';
import { rowsHtml } from './record-view.js';

const SHORT = 8;

/** The packing list a fair carries, by book name. */
export const packRows = (step, books = {}) => (step?.pack || []).filter((p) => p.copies > 0).map((p) => ({ title: books[p.id]?.title || 'A book', copies: p.copies }));

export const PART_OPENS = { stock: 'Open the print run', fair: 'Open the packing list', book: 'See website books', close: 'Open the month end' };

/** A draft to copy. The text is read back from the card, so nothing long travels in the button. */
export const draftHtml = (/** @type {{ title?: string, text?: string, open?: boolean }} */ { title, text, open }, esc) => `<details class="ag-plan-draft"${open ? ' open' : ''}><summary>${esc(title)}</summary>
    <p data-copy-text>${esc(text)}</p><button type="button" class="ag-b ag-b-sm" data-copy-draft aria-label="${esc(`Copy: ${title}`)}">Copy</button></details>`;

function rowHtml(r, plan, { esc, locked, typed }) {
  const number = !plan.edit ? ''
    : locked ? `<b>${r.copies ?? 0}</b>`
      : `<input type="text" inputmode="numeric" maxlength="6" autocomplete="off" data-plan-row="${esc(r.id)}" aria-label="${esc(`${plan.edit}: ${r.title}`)}" placeholder="0" value="${esc(typed?.[r.id] ?? r.copies ?? '')}">`;
  return `<li><div><strong>${esc(r.title)}</strong>${r.sub ? `<small>${esc(r.sub)}</small>` : ''}</div>${number}</li>`;
}

const tagHtml = (did, esc) => {
  const [words, tone] = didTag(did);
  return `<span class="ag-tag" data-tone="${tone}">${esc(words)}</span>`;
};
const PART = { open: 'waiting', postponed: 'waiting', reviewed: 'done', rejected: 'no', cancelled: 'no' };

/**
 * vm: { plan, parts (this app's, as journal records), site (the website's, { id, summary, status }), edits: how many
 * changes to this app's books wait under the card, typed, busy, problem, websiteAdmin, esc }
 */
export function renderPlan(vm) {
  const { plan, parts = [], site = [], typed, busy, esc } = vm;
  const key = esc(plan.key);
  // Once a part has been answered, new numbers would only make a second one.
  const locked = vm.old || parts.some((x) => !['open', 'postponed'].includes(x.status)) || site.some((s) => s.status !== 'waiting') || vm.answered;
  const rows = plan.rows.map((r) => rowHtml(r, plan, { esc, locked, typed }));
  const more = rows.length > SHORT ? `<details class="ag-plan-more"><summary>Show ${rows.length - SHORT} more</summary><ul class="ag-plan-rows">${rows.slice(SHORT).join('')}</ul></details>` : '';
  const off = busy || vm.old ? ' disabled' : '';
  const choice = plan.choice && !locked && (parts.length || site.length || vm.edits)
    ? `<div class="ag-seg ag-plan-choice" role="group" aria-label="Which is right">${plan.choice.options.map(([value, label]) => `<button type="button" data-agent="plan-side" data-key="${esc(JSON.stringify([plan.key, value]))}" aria-pressed="${plan.choice.value === value}"${off}>${esc(label)}</button>`).join('')}</div>`
    : '';
  const again = plan.edit && !locked
    ? `<div class="ag-answer ag-plan-again"><button type="button" class="ag-b ag-b-ink ag-b-sm" data-agent="plan-numbers" data-key="${key}"${off}>${busy ? 'Working it out…' : 'Use these numbers'}</button><button type="button" class="ag-b ag-b-sm" data-agent="plan-back" data-key="${key}"${off}>Put them back</button></div>`
    : '';
  const mine = parts.map((x) => {
    const status = PART[x.status] || 'waiting';
    const open = PART_OPENS[x.step?.area];
    const pack = packRows(x.step, vm.books);
    return `<li class="ag-plan-part"><div class="ag-plan-part-head"><h4>${esc(x.name)}</h4>${tagHtml({ status }, esc)}</div>
      ${pack.length ? `<small>${pack.reduce((n, p) => n + p.copies, 0)} copies of ${pack.length} ${pack.length === 1 ? 'book' : 'books'}</small>` : ''}
      ${status === 'waiting' && !vm.old ? `<div class="ag-answer">${open && x.status === 'open' ? `<button type="button" class="ag-b ag-b-ink ag-b-sm" data-agent="work" data-key="${esc(x.id)}">${open}</button>` : ''}<button type="button" class="ag-b ag-b-sm" data-agent="done" data-key="${esc(x.id)}" aria-label="${esc(`Mark done: ${x.name}`)}">Mark done</button><button type="button" class="ag-b ag-b-sm" data-agent="reject" data-key="${esc(x.id)}" aria-label="${esc(`No: ${x.name}`)}">No</button></div>` : ''}</li>`;
  });
  const theirs = site.map((s) => `<li class="ag-plan-part"><div class="ag-plan-part-head"><h4>${esc(s.summary)}</h4>${tagHtml(s.status === 'waiting' ? { ...s, tag: 'Waits on the website' } : s, esc)}</div>${rowsHtml(s.rows || [], esc)}</li>`);
  const waiting = site.filter((s) => s.status === 'waiting').length;
  const links = [
    waiting && !vm.old ? `<a class="ag-b ag-b-sm${parts.length || vm.edits ? '' : ' ag-b-ink'}" data-open-website href="${esc(vm.websiteAdmin)}#assistant" target="lm-website-admin">${waiting === 1 ? 'Answer it on the website' : `Answer all ${waiting} on the website`}</a>` : '',
    ...plan.links.map((l) => `<a class="ag-b ag-b-sm" data-open-website href="${esc(`${vm.websiteAdmin}#${l.tab}`)}" target="lm-website-admin">${esc(l.label)}</a>`),
  ].filter(Boolean).join('');
  return `<section class="ag-plan" data-plan="${key}" aria-label="${esc(plan.title)}"${busy ? ' aria-busy="true"' : ''}${Object.keys(typed || {}).length || busy ? ' data-typing="on"' : ''}>
    <div class="ag-plan-head"><h3>${esc(plan.title)}</h3><p>${esc(plan.basis)}</p></div>
    ${choice}
    ${rows.length ? `<div>${plan.edit ? `<p class="ag-plan-edit" aria-hidden="true">${esc(plan.edit)}</p>` : ''}<ul class="ag-plan-rows">${rows.slice(0, SHORT).join('')}</ul>${more}</div>` : ''}
    ${again}
    <p class="ag-problem" role="alert"${vm.problem ? '' : ' hidden'}>${esc(vm.problem || '')}</p>
    ${plan.notes.map((n) => `<p class="ag-small">${esc(n)}</p>`).join('')}
    ${vm.old ? '<p class="ag-small">A newer version of this plan is further down.</p>' : ''}
    ${!vm.old && (mine.length || theirs.length) ? `<ul class="ag-plan-parts">${[...mine, ...theirs].join('')}</ul>` : ''}
    ${!vm.old && plan.texts.length ? `<div class="ag-plan-drafts"><h4>${plan.texts.length === 1 ? 'A draft to send yourself' : 'Drafts to send yourself'}</h4>${plan.texts.map((t) => draftHtml({ ...t, open: plan.texts.length === 1 }, esc)).join('')}</div>` : ''}
    ${links && !vm.old ? `<div class="ag-answer">${links}</div>` : ''}
  </section>`;
}
