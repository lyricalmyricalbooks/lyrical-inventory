// Jobs the assistant keeps open until every step is done. They live with the website's Assistant, so both apps show the
// same ones (docs/website-link.md). Pure string builders.
import { goalLine, stepDay } from '../words.js';
import { ICONS } from './note-view.js';

const TICK = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.500" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.500 4.500 4.500L19 7.500"/></svg>';

function steps(goal, { busy, now, esc }) {
  const next = goal.steps.find((s) => !s.done)?.id;
  return `<ul>${goal.steps.map((s) => {
    const day = s.done ? null : stepDay(s.by, now);
    return `<li><button type="button" role="checkbox" aria-checked="${Boolean(s.done)}" aria-label="${esc(s.title)}" class="ag-step" data-agent="goal-tick" data-key="${esc(JSON.stringify({ id: goal.id, step: s.id, done: !s.done }))}"${s.id === next ? ' data-next' : ''}${busy ? ' disabled' : ''}><span class="ag-tick" aria-hidden="true">${s.done ? TICK : ''}</span><span>${esc(s.title)}</span>${day ? `<small${day.late ? ' data-late' : ''}>${esc(day.text)}</small>` : ''}</button></li>`;
  }).join('')}</ul>`;
}

/** vm: { goals, open (its id), busy, problem, now, esc } */
export function renderOpenJobs(vm) {
  const { goals, open, busy, problem, now, esc } = vm;
  if (!goals.length) return '';
  return `<div class="ag-tile-head"><h2>Open jobs</h2></div><ul class="ag-open-list">${goals.map((g) => {
    const on = open === g.id;
    const stopped = g.status === 'stopped';
    return `<li><button type="button" class="ag-open-top" data-agent="goal-open" data-key="${esc(g.id)}" aria-expanded="${on}"><span><strong>${esc(g.title)}</strong><small>${esc(goalLine(g, now))}</small></span>${on ? ICONS.down : ICONS.arrow}</button>${
      on ? `<div class="ag-open-body">${stopped ? '' : steps(g, vm)}${problem ? `<p class="ag-problem" role="alert">${esc(problem)}</p>` : ''}${g.status === 'done' ? '' : `<button type="button" class="ag-link" data-agent="goal-stop" data-key="${esc(JSON.stringify({ id: g.id, stop: !stopped }))}"${busy ? ' disabled' : ''}>${stopped ? 'Open it again' : 'Stop this job'}</button>`}</div>` : ''
    }</li>`;
  }).join('')}</ul>`;
}
