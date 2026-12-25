// The card for one thing that can't be taken back: what it does, the words that can still be changed, and one button that
// says exactly what it does. Pure string builder; intel.js draws it and does the press.

import { doneHtml, sizeOf } from './answer-view.js';

const safe = (url) => /^https?:\/\//i.test(String(url || ''));

function fieldHtml(f, b, esc, off) {
  // The name is what keeps the caret in place when the page around it is drawn again.
  const shared = `name="press-${esc(b.id)}-${esc(f.name)}" data-on-input="intel.words" data-batch="${esc(b.id)}" data-name="${esc(f.name)}" maxlength="${Number(f.max)}"${off ? ' disabled' : ''}`;
  return `<label>${esc(f.label)}${f.lines === 1 ? `<input type="text" ${shared} value="${esc(f.value)}">` : `<textarea ${shared} rows="${Number(f.lines)}">${esc(f.value)}</textarea>`}</label>`;
}

const TAGS = { open: ['Waits for your press', 'wait'], pressing: ['Being done', 'wait'], done: ['Done', 'good'], unsure: ['Check this one', 'wait'], left: ['Left out', 'plain'] };

/**
 * `plan` is planPress's answer (press-rules.js): fresh while the card is open, as it was pressed afterwards. `mark` is a
 * short sign of what is drawn, handed back at the press so a card that has changed since can't be pressed by mistake.
 */
export function pressHtml(b, plan, mark, esc) {
  const now = b.status === 'open' ? 'open' : b.status === 'applied' ? b.how || 'done' : 'left';
  const open = now === 'open';
  const stop = open && plan.stop;
  const [tag, tone] = stop ? ['Not possible now', 'plain'] : TAGS[now];
  const title = plan.title || b.items[0]?.record || b.summary;
  const says = stop ? '' : (plan.says || []).filter((s) => s.text).map((s) => `<div><dt>${esc(s.label)}</dt><dd>${esc(s.text)}</dd></div>`).join('');
  const links = (b.links || []).filter((l) => safe(l.url)).map((l) => `<a class="ag-b" href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)}</a>`).join('');
  const fields = open && !stop ? (plan.edit || []).map((f) => fieldHtml(f, b, esc)).join('') : '';
  const problem = b.problem ? `<p class="ag-problem" role="alert">${esc(b.problem)}</p>` : '';
  if (now === 'done' || now === 'left') {
    return doneHtml({
      id: b.id, cls: 'ag-entries ag-press', title, tag, tone: now === 'done' ? 'mint' : 'plain', moreTitle: now === 'done' ? 'What was done' : 'What it was',
      says: `${b.said ? `<p>${esc(b.said)}</p>` : ''}${problem}${links ? `<div class="ag-answer">${links}</div>` : ''}`,
      more: says ? `<dl>${says}</dl>` : '',
    }, esc);
  }
  return `<section class="ag-entries ag-press${open || now === 'pressing' ? '' : ' is-settled'}" data-look="${stop ? 'plain' : now === 'pressing' ? 'lilac' : now === 'unsure' ? 'apricot' : 'red'}" data-proposal="${esc(b.id)}" aria-label="${esc(title)}">
    <header><h4 data-size="${sizeOf(title)}">${esc(title)}</h4><span class="ag-tag" data-tone="${tone}">${tag}</span></header>
    ${says ? `<dl>${says}</dl>` : ''}
    ${fields ? `<div class="ag-form">${fields}</div>` : ''}
    ${stop ? `<p>${esc(plan.stop)}</p>` : open && plan.warn ? `<p class="ag-press-warn">${esc(plan.warn)}</p>` : ''}
    ${now === 'pressing' ? `<p role="status" data-press-step="${esc(b.id)}">${esc(b.step || 'One moment…')}</p>` : ''}
    ${now === 'unsure' ? '<p class="ag-press-warn">The answer never came back, so this may have happened already. Look before you ask for it again.</p>' : ''}
    ${b.said ? `<p>${esc(b.said)}</p>` : ''}
    ${problem}
    ${open ? `${stop ? '' : `<p class="ag-press-warn ag-press-back">${esc(plan.back || 'There is no Undo after you press.')}</p>`}
    <div class="ag-answer">${stop ? '' : `<button type="button" class="ag-b ag-b-ink" data-action="intel.apply" data-batch="${esc(b.id)}" data-mark="${esc(mark)}">${esc(plan.button)}</button>`}<button type="button" class="ag-b" data-action="intel.dismiss" data-batch="${esc(b.id)}">${stop ? 'Put it away' : 'Leave it'}</button></div>` : links ? `<div class="ag-answer">${links}</div>` : ''}
  </section>`;
}
