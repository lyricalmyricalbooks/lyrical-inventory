// The record on screen: the list by day, and one entry from start to end. Pure string builders.
import { didTag, entryTag, entryTitle, entryWho } from '../record.js';
import { clock, costWords, dayGroup, sayHtml, whenText } from '../words.js';
import { ICONS } from './note-view.js';
import { noneHtml } from '../../lib/parts.js';

const KINDS = [['', 'Everything'], ['question', 'What I asked'], ['request', 'Requests between the apps'], ['reply', 'Drafted replies'], ['practice', 'Practice'], ['wrong', 'Marked wrong']];
const tagHtml = ([text, tone], esc) => `<span class="ag-tag" data-tone="${tone}">${esc(text)}</span>`;

/** Drawn once, so typing in the search box is never interrupted. */
export const renderFind = ({ esc }) => `<div class="ag-find">
  <label class="ag-find-box">${ICONS.find}<span class="sr-only">Search the record</span><input type="search" id="ag-find" maxlength="100" placeholder="Search" autocomplete="off"></label>
  <label class="ag-find-kind"><span class="sr-only">Show</span><select id="ag-find-kind">${KINDS.map(([id, label]) => `<option value="${id}">${esc(label)}</option>`).join('')}</select>${ICONS.down}</label>
</div>`;

/** vm: { entries, open, more, loading, problem, searching, now, esc } */
export function renderRecordList(vm) {
  const { entries, esc } = vm;
  const note = vm.problem ? `<div class="ag-record-note"><p role="status">${esc(vm.problem)}</p><button type="button" class="ag-b ag-b-sm" data-agent="record-retry">Try again</button></div>` : '';
  if (!entries.length) {
    if (vm.loading) return `${note}<p class="ag-empty" role="status">Opening the record…</p>`;
    return `${note}${noneHtml(vm.searching ? { title: 'Nothing like that in the record', line: 'Try fewer words, or show everything.' } : { title: 'Nothing here yet', line: 'Everything you ask, and everything it prepares, is kept here.' })}`;
  }
  const days = [];
  for (const e of entries) {
    const day = dayGroup(e.at, vm.now);
    if (days.at(-1)?.[0] === day) days.at(-1)[1].push(e);
    else days.push([day, [e]]);
  }
  return note + days.map(([day, list]) => `<h3 class="ag-day">${esc(day)}</h3><ul>${list.map((e) => `<li><button type="button" class="ag-entry" data-agent="entry" data-key="${esc(e.key)}"${e.key === vm.open ? ' aria-current="true"' : ''}><time datetime="${esc(e.at)}">${clock(e.at)}</time><span><strong>${esc(entryTitle(e))}</strong><small>${esc(entryWho(e))}</small></span>${tagHtml(entryTag(e), esc)}</button></li>`).join('')}</ul>`).join('')
    + (vm.more ? `<button type="button" class="ag-b ag-b-wide" data-agent="record-more"${vm.loading ? ' disabled' : ''}>${vm.loading ? 'One moment…' : 'Show older'}</button>` : '');
}

/** What a change was and what it becomes, one line each. */
export const rowsHtml = (rows, esc) => (rows.length
  ? `<dl class="ag-was">${rows.map((r) => {
    const long = `${r.from}${r.to}`.length > 40;
    return `<div${long ? ' data-long' : ''}><dt>${esc(r.label)}</dt><dd>${r.from ? `<span class="ag-from">${esc(r.from)}</span>${long ? '' : ICONS.arrow}` : ''}<strong>${esc(r.to)}</strong></dd></div>`;
  }).join('')}</dl>`
  : '');
const step = (title, html) => `<li><span>${title}</span><div>${html}</div></li>`;

function answered(d, now) {
  if (d.status === 'no') return [['You said no', 'Nothing was changed.']];
  if (d.status === 'waiting') return [[d.tag || 'Waiting for your yes', 'Nothing has changed yet.']];
  const out = [['You said yes', d.answeredAt ? `${whenText(d.answeredAt, now)}.` : 'It was done.']];
  if (d.status === 'undone') out.push(['You undid it', `${d.undoneAt ? `${whenText(d.undoneAt, now)}. ` : ''}It is back as it was.`]);
  return out;
}

/** "This was wrong", on this app's own questions. mark: { open, busy, problem }. */
function wrongHtml(e, mark, esc) {
  if (!e.local || e.kind !== 'question' || !e.ai) return '';
  const problem = mark.problem ? `<p class="ag-problem" role="alert">${esc(mark.problem)}</p>` : '';
  if (e.wrong) return `<div class="ag-learnt" role="status"><span>It keeps this in mind from now on.</span><button type="button" class="ag-b ag-b-sm" data-agent="wrong-back"${mark.busy ? ' disabled' : ''}>${mark.busy ? 'One moment…' : 'Take that back'}</button></div>${problem}`;
  if (!mark.open) return '';
  return `<form class="ag-form" id="ag-wrong-form"><label for="ag-wrong">What should it have said or done?</label>
    <textarea id="ag-wrong" name="wanted" rows="2" maxlength="500" placeholder="Count the fairs too, not only the website"></textarea>${problem}
    <div class="ag-answer"><button type="submit" class="ag-b ag-b-ink"${mark.busy ? ' disabled' : ''}>${mark.busy ? 'Saving…' : 'Teach it'}</button><button type="button" class="ag-b" data-agent="wrong-cancel">Cancel</button></div></form>`;
}
const canMark = (e, mark) => e.local && e.kind === 'question' && e.ai && !e.wrong && !mark.open;

/** vm: { entry, websiteAdmin, mark, now, esc } */
export function renderEntry(/** @type {{ entry?: any, websiteAdmin?: string, mark?: Record<string, any>, now?: any, esc?: any }} */ { entry: e, websiteAdmin = '', mark = {}, now, esc }) {
  const many = e.did.length > 1;
  const here = e.from === 'inventory';
  const asked = e.kind === 'question' || e.kind === 'reply' ? 'You asked' : e.kind === 'practice' ? 'It practised' : here ? 'This app asked' : 'The website asked';
  const said = e.say || e.did.some((d) => d.rows.length)
    ? step(e.kind === 'practice' ? 'How it went' : e.did.length ? 'It prepared, and why' : 'It answered',
      sayHtml(e.say, esc) + e.did.map((d) => (many ? `<h3>${esc(d.summary)}</h3>` : '') + rowsHtml(d.rows, esc)).join(''))
    : '';
  const acts = e.did.map((d) => {
    const about = many ? `: ${d.summary}` : '';
    if (d.undo) return `<button type="button" class="ag-b ag-b-ink" data-agent="${esc(d.undo.action)}" data-key="${esc(d.undo.key)}">Undo it${esc(about)}</button>`;
    if (d.status === 'waiting' && e.local) return `<button type="button" class="ag-b ag-b-ink" data-agent="page" data-key="approvals">Open in Approvals</button>`;
    return '';
  });
  const onWebsite = e.did.some((d) => d.onWebsite);
  return `<div class="ag-detail-head"><button type="button" class="ag-round ag-detail-back" data-agent="entry-close" aria-label="Back to the record">${ICONS.back}</button><div><h2 tabindex="-1">${esc(entryTitle(e))}</h2><p>${esc(`${dayGroup(e.at, now)}, ${clock(e.at)}, ${here ? 'in this app' : 'on the website'}`)}</p></div>${tagHtml(e.did.length === 1 && !e.wrong ? didTag(e.did[0]) : entryTag(e), esc)}</div>
    <ol class="ag-steps">${step(asked, `<p>${esc(e.words)}</p>`)}${e.looked?.length ? step('It looked at', `<p>${esc(e.looked.join(', '))}</p>`) : ''}${said}${
      e.did.flatMap((d) => answered(d, now).map(([title, words]) => step(esc(many ? `${title}: ${d.summary}` : title), `<p>${esc(words)}</p>`))).join('')
    }${e.wrong ? step('You marked it wrong', `<p>${esc(e.wrong.wanted)}</p>`) : ''}</ol>
    <div class="ag-detail-foot"><div class="ag-answer">${[...new Set(acts)].join('')}${onWebsite ? `<a class="ag-b" data-open-website href="${esc(websiteAdmin)}#assistant" target="lm-website-admin">Open it on the website</a>` : ''}${canMark(e, mark) ? '<button type="button" class="ag-b" data-agent="wrong">This was wrong</button>' : ''}</div>${wrongHtml(e, mark, esc)}
    <p class="ag-small">${esc([e.ai && `${e.ai}, ${costWords(e.costMicros)}.`, 'Customer details are never kept here.'].filter(Boolean).join(' '))}</p></div>`;
}
