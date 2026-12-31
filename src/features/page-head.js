// The top of every page: its name, then one line under it saying what the page
// is for. A page keeps its own line in index.html, marked data-page-line; the
// copy inside the page stays hidden, so the line always sits under the name.

/** Today has no line of its own: the date is what it says. */
function todayLine() {
  return new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
}

/**
 * @param {string} tab the page being opened
 * @param {string} [title] its name, as the menu says it
 */
function setPageHead(tab, title = '') {
  const name = document.getElementById('shell-page-title');
  if (name) name.textContent = title;
  const line = document.getElementById('shell-page-line');
  if (!line) return;
  const own = document.querySelector(`#tab-${tab} [data-page-line]`)?.textContent.replace(/\s+/g, ' ').trim();
  line.textContent = tab === 'today' ? todayLine() : own || '';
  line.hidden = !line.textContent;
}

export { setPageHead };
