// One answer as a card: the answer itself on top, what it rests on below, and at most one next step. The words are the
// helper's own; agent/answer-shape.js reads how they are laid out. Pure string builders, every word escaped.
import { plainWords, shapeAnswer, sourceLine } from '../answer-shape.js';
import { ICONS } from './note-view.js';

const svg = (d, size = 17) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const COPY = svg('<rect x="9" y="9" width="11" height="11" rx="2.500"/><path d="M5 15a2 2 0 0 1-1-2V6a2 2 0 0 1 2-2h7a2 2 0 0 1 2 1"/>');
export const TICK = svg('<path d="m5 12.500 4.500 4.500L19 7.500"/>', 22);

/** Bold, italics and code are the only marks it can make, and only from text that is already escaped. */
export const wordsHtml = (text, esc) => esc(text)
  .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
  .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
  .replace(/`([^`]+)`/g, '<code>$1</code>');

export const sizeOf = (text) => (text.length <= 52 ? 'l' : text.length <= 96 ? 'm' : 's');

function rowHtml(r, mark, esc) {
  const end = r.pill ? `<span class="hc-pill"${r.pill.urgent ? ' data-urgent' : ''}>${esc(r.pill.text)}</span>` : r.value ? `<b>${esc(r.value)}</b>` : '';
  return `<li>${mark}<div><strong>${esc(r.name)}</strong>${r.detail ? `<span>${wordsHtml(r.detail, esc)}</span>` : ''}</div>${end}</li>`;
}

function tableHtml({ head, rows, number, best }, esc) {
  const num = (i) => (number[i] ? ' data-number' : '');
  return `<div class="hc-table" role="region" tabindex="0" aria-label="${esc(plainWords(head.join(', ')))}"><table>
    <thead><tr>${head.map((h, i) => `<th scope="col"${num(i)}>${wordsHtml(h, esc)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r, n) => `<tr${n === best ? ' data-best' : ''}>${r.map((c, i) => (i ? `<td${num(i)}>${wordsHtml(c, esc)}</td>` : `<th scope="row">${wordsHtml(c, esc)}</th>`)).join('')}</tr>`).join('')}</tbody></table></div>`;
}

function partHtml(part, { esc, cover }) {
  if (part.kind === 'table') return tableHtml(part, esc);
  if (part.kind === 'text') return `<p>${wordsHtml(part.text, esc)}</p>`;
  if (part.kind === 'list') return `<ul class="hc-list">${part.items.map((i) => `<li>${wordsHtml(i, esc)}</li>`).join('')}</ul>`;
  if (part.kind === 'steps') return `<ol class="hc-steps">${part.items.map((i) => `<li><div>${wordsHtml(i, esc)}</div></li>`).join('')}</ol>`;
  if (part.kind === 'split') {
    return `<div class="hc-split"><div aria-hidden="true">${part.rows.map((r) => `<i style="flex-grow:${Number(r.share).toFixed(4)}"></i>`).join('')}</div>
      <ul class="hc-rows">${part.rows.map((r) => rowHtml(r, '<i aria-hidden="true"></i>', esc)).join('')}</ul></div>`;
  }
  // Covers only when the list is of books: one the catalogue doesn't know keeps its place.
  const covers = part.rows.map((r) => cover(r.name));
  const books = covers.some(Boolean);
  return `<ul class="hc-rows">${part.rows.map((r, i) => rowHtml(r, books ? covers[i] || '<span class="hc-nocover" aria-hidden="true"></span>' : '', esc)).join('')}</ul>`;
}

/**
 * `cover(title)` is a book's drawn cover, or ''. `last`: it is the newest answer, so its next step can still be pressed.
 * `busy`: another answer is on its way.
 */
export function answerHtml(text, { esc, cover = () => '', last = false, busy = false, now = new Date() }) {
  const { tone, label, figure, lead, note, parts, restock, choices } = shapeAnswer(text, now);
  const next = restock && last;
  const off = busy ? ' disabled' : '';
  const top = [
    label ? `<p class="hc-label">${wordsHtml(label, esc)}</p>` : '',
    figure ? `<p class="hc-figure">${esc(figure)}</p>` : '',
    lead ? `<p class="hc-lead" data-size="${sizeOf(plainWords(lead))}"${parts.length || next ? '' : ' data-short'}>${wordsHtml(lead, esc)}</p>` : '',
    note ? `<p class="hc-note"${lead || figure ? '' : ' data-only'}>${wordsHtml(note, esc)}</p>` : '',
  ].join('');
  const asks = choices.length && last
    ? `<div class="hc-choices">${choices.map((c) => `<button type="button" data-action="intel.retry" data-question="${esc(c)}"${off}><span>${esc(c)}</span>${ICONS.arrow}</button>`).join('')}</div>`
    : '';
  const body = asks || parts.map((p) => partHtml(p, { esc, cover })).join('');
  const button = next
    ? `<div class="ag-answer"><button type="button" class="ag-b ag-b-ink" data-agent="job" data-key="${esc(JSON.stringify({ job: { job: 'restock' }, words: 'Restock list' }))}"${off}>Make the restock list</button></div>`
    : '';
  return `<section class="hc" data-tone="${tone}">${top ? `<div class="hc-top">${top}</div>` : ''}${body || button ? `<div class="hc-body">${body}${button}</div>` : ''}</section>`;
}

/** Under an answer: where it looked, a way to say it isn't right, and copy. `at` is its place in the conversation. */
export function footHtml({ sources, who = '', task = '', at, copies = true }, esc) {
  const from = [sourceLine(sources), who].filter(Boolean).join('. ');
  if (!from && !copies && !task) return '';
  return `<div class="hc-foot"><p>${esc(from)}</p>${task ? `<button type="button" class="hc-wrong" data-agent="not-right" data-key="${esc(task)}">Not right?</button>` : ''}${
    copies ? `<button type="button" class="hc-copy" data-action="intel.copy" data-at="${Number(at)}" aria-label="Copy this answer" title="Copy this answer">${COPY}</button>` : ''}</div>`;
}

/** It couldn't answer: why, that nothing happened, and one way on. */
export function oopsHtml(msg, esc) {
  const why = String(msg.text || '').replace(/^I could not answer that — /, '');
  return `<section class="hc-oops" role="alert"><div><h3>${wordsHtml(why.charAt(0).toUpperCase() + why.slice(1), esc)}</h3><p>Nothing was changed.</p></div>
    ${msg.question ? `<button type="button" class="ag-b ag-b-ink" data-question="${esc(msg.question)}" data-action="intel.retry">Try again</button>` : ''}</section>`;
}

export const lookingHtml = () => '<section class="hc" data-tone="lilac"><div class="hc-top hc-looking"><i></i><p>Looking it up…</p></div><div class="hc-body hc-faint"><i></i><i></i><i></i></div></section>';

/** Something it prepared, once it is answered: one line, with its Undo, and what was in it a press away. */
export const doneHtml = ({ id, cls = '', title, tag, tone, says = '', undo = '', more = '', moreTitle = 'What changed' }, esc) => `<section class="hc-done is-settled ${cls}" data-proposal="${esc(id)}" data-tone="${tone}" aria-label="${esc(title)}">
    <div class="hc-done-line">${tone === 'mint' ? TICK : ''}<h4>${esc(title)}</h4><span class="ag-tag">${esc(tag)}</span>${undo}</div>${says}
    ${more ? `<details><summary>${moreTitle}</summary>${more}</details>` : ''}</section>`;
