// What the owner has given the assistant to read, standing above the box until it is sent: a spreadsheet, a saved
// message or a long paste. Everything is read on this device and people's details are out before it stands here
// (reading.js); only the words shown under "See it" go to the AI.
import { READ_THIS, givenBlock, givenLine, isLongPaste, partOf, readPaste } from './reading.js';
import { ICONS } from './views/note-view.js';

const svg = (d) => `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const SHEET = svg('<path d="M5 3h14v18H5zM5 9h14M5 15h14M11 9v12"/>');
const LETTER = svg('<path d="M4 5h16v12H9l-5 4zM8 9h8M8 13h5"/>');
const pic = (text) => (text.includes('\t') ? SHEET : LETTER);

/** Above the owner's own words in the chat, and in place of them when nothing else was said. */
export const givenSentHtml = (given, esc) => `<span class="ag-given-sent">${pic(given.sheet ? '\t' : '')}<span class="sr-only">With </span>${esc(given.name)}</span>`;
export { READ_THIS, givenBlock };

const LONG = /(<given name="[^"]*">\n)([\s\S]*?)(\n<\/given>)/g;
/** Later questions carry on from the top of what was given: enough to know what it was, without paying for all of it again. */
export const shortGiven = (history) => (history || []).map((turn) => (turn.role === 'user' && turn.parts?.some((p) => p?.text?.includes('</given>'))
  ? { ...turn, parts: turn.parts.map((p) => (p?.text ? { ...p, text: p.text.replace(LONG, (_all, a, words, b) => a + (words.length > 2300 ? `${words.slice(0, 2300)}\n(The rest was read then and is not repeated here.)` : words) + b) } : p)) }
  : turn));

/** `node`: where it is drawn. `changed()` after anything is given or taken away. */
export function createGiven({ node, esc, changed, read = async (file) => (await import('./given-file.js')).readGivenFile(file) }) {
  let held = null;
  let at = 0;
  let open = false;
  let problem = '';
  let newest = 0;
  const part = () => held && partOf(held, at);

  function draw() {
    const now = part();
    node.hidden = !now && !problem;
    if (problem) {
      node.innerHTML = `<p class="ag-given ag-given-bad" role="alert"><span>${esc(problem)}</span><button type="button" class="ag-round" data-agent="given-drop" aria-label="Close">${ICONS.close}</button></p>`;
    } else if (now) {
      const rows = now.text.split('\n').map((r, i) => `<tr${i === 0 && held.head ? ' class="ag-given-head"' : ''}>${r.split('\t').map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`);
      node.innerHTML = `${open ? `<div id="ag-given-text" class="ag-given-text" role="region" tabindex="0" aria-label="What the assistant will read">${held.kind === 'sheet' ? `<table><tbody>${rows.join('')}</tbody></table>` : esc(now.text)}</div>` : ''}
        <div class="ag-given" role="group" aria-label="${esc(`Given to the assistant: ${held.name}`)}"><span class="ag-given-icon">${held.kind === 'sheet' ? SHEET : LETTER}</span>
          <span class="ag-given-words"><strong>${esc(held.name)}</strong><small>${esc(givenLine(held, now))}</small></span>
          <button type="button" class="ag-given-see" data-agent="given-see" aria-expanded="${open}"${open ? ' aria-controls="ag-given-text"' : ''}>${open ? 'Hide' : 'See it'}</button>
          <button type="button" class="ag-round" data-agent="given-drop" aria-label="${esc(`Take ${held.name} away`)}">${ICONS.close}</button></div>`;
    } else node.innerHTML = '';
    changed();
  }
  function take(given) {
    newest += 1;
    held = given;
    at = 0;
    open = false;
    problem = '';
    draw();
  }
  return {
    part,
    clear: () => take(null),
    see() {
      open = !open;
      draw();
      node.querySelector('[data-agent="given-see"]')?.focus();
    },
    async file(file) {
      if (!file) return;
      const mine = ++newest;
      try {
        const given = await read(file);
        if (mine === newest) take(given);
      } catch (e) {
        if (mine !== newest) return;
        held = null;
        problem = e?.name === 'UnreadableFile' ? e.message : "That file couldn't be opened. Check your connection and try again.";
        draw();
      }
    },
    /** True when a paste was long enough to stand above the box instead of filling it. */
    paste(words) {
      if (!isLongPaste(words)) return false;
      const given = readPaste(words);
      if (!given.lines.length) return false;
      take(given);
      return true;
    },
    /** Sent: a long list comes back with its next rows. The answer puts it back as it was, for when nothing went. */
    sent() {
      const was = { held, at };
      const now = part();
      if (now?.more) {
        at = now.to;
        open = false;
        draw();
      } else take(null);
      const mine = newest;
      return () => {
        if (mine !== newest) return;
        ({ held, at } = was);
        draw();
      };
    },
  };
}
