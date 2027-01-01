// The Help page: two guides (artist and publisher) on one page, plus a word
// search. A section or a single question can belong to one guide
// (data-audience) or both.
import { isAuthor } from '../core/session.js';
import { exposeToPage } from '../lib/actions.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { helpMatches, helpQueryWords, helpTabOpenFor } from '../lib/help-guide.js';
import { escapeHtml } from '../lib/html.js';
import { _prefersReducedMotion } from '../lib/modal.js';

/** Opens a tab by name; handed over at start-up. */
let goToTab = (_name) => {};
export function startHelpPage({ openTab }) {
  goToTab = openTab;
  exposeToPage({ setHelpAudience, filterHelp, toggleAllHelp });
}

const helpAudienceOf = (el) => el.dataset.audience || 'both';
const helpInAudience = (el, aud) => { const a = helpAudienceOf(el); return a === 'both' || a === aud; };
const helpPage = () => document.querySelector('#tab-help .help-page');

// Only a signed-in publisher (not in Author view) may see the publisher guide.
const canSeePublisherHelp = () => !!window.IS_PUBLISHER && !isAuthor();

// What a question is searched on: its title and answer, not its "Open …" button,
// so typing "open" doesn't match every answer that has one.
const helpQuestionText = (q) => [...q.querySelectorAll('summary, .help-a > :not(.help-go-row)')].map((n) => n.textContent).join(' ');

export function setHelpAudience(aud) {
  const page = helpPage();
  if (!page || (aud !== 'artist' && aud !== 'publisher')) return;
  if (aud === 'publisher' && !canSeePublisherHelp()) aud = 'artist';
  page.dataset.audience = aud;
  page.querySelectorAll('.help-aud-btn').forEach((btn) => btn.setAttribute('aria-pressed', String(btn.dataset.aud === aud)));
  filterHelp($('help-search')?.value || '');
}

// "Open Manual entry →" in an answer goes straight there; a topic button
// scrolls to its section and puts focus on its first question.
function onHelpClick(e) {
  const go = e.target.closest('[data-go]');
  if (go) { goToTab(go.dataset.go); return; }
  const jump = e.target.closest('[data-jump]');
  const sec = jump && $(jump.dataset.jump);
  if (!sec) return;
  sec.scrollIntoView({ behavior: _prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
  sec.querySelector('.help-q:not([hidden]) summary')?.focus({ preventScroll: true });
}

// Runs every time Help opens: artists get only their guide (no switch at all);
// a publisher starts on the publisher guide the first time.
export function openHelpPage() {
  const page = helpPage();
  if (!page) return;
  const pub = canSeePublisherHelp();
  const sw = page.querySelector('.help-aud');
  if (sw) sw.hidden = !pub;
  // A "take me there" button only shows when this viewer can open that tab
  // (the publisher reading the artist guide has no My QR Code tab, for one).
  page.querySelectorAll('[data-go]').forEach((btn) => {
    btn.closest('.help-go-row').hidden = !helpTabOpenFor(btn.dataset.go, { author: isAuthor() });
  });
  if (!page.dataset.audienceChosen) {
    page.dataset.audienceChosen = '1';
    // Opening one question by hand keeps the Open all / Close all label honest.
    page.addEventListener('toggle', syncHelpToggleLabel, true);
    page.addEventListener('click', onHelpClick);
    setHelpAudience(pub ? 'publisher' : 'artist');
  } else if (!pub && page.dataset.audience !== 'artist') {
    setHelpAudience('artist');
  }
}

export function filterHelp(text) {
  const page = helpPage();
  if (!page) return;
  const pub = canSeePublisherHelp();
  const aud = pub ? (page.dataset.audience || 'artist') : 'artist';
  const otherAud = aud === 'artist' ? 'publisher' : 'artist';
  const words = helpQueryWords(text);
  let shown = 0;
  let otherHits = 0;
  page.querySelectorAll('.help-sec').forEach((sec) => {
    let secShown = 0;
    sec.querySelectorAll('.help-q').forEach((q) => {
      const match = helpMatches(helpQuestionText(q), words);
      if (!helpInAudience(sec, aud) || !helpInAudience(q, aud)) {
        if (pub && words.length && match && helpInAudience(sec, otherAud) && helpInAudience(q, otherAud)) otherHits++;
        q.hidden = true;
        q.open = false;
        return;
      }
      q.hidden = !match;
      // Clearing the search folds back the questions it opened.
      q.open = words.length ? match : false;
      if (match) secShown++;
    });
    sec.hidden = secShown === 0;
    shown += secShown;
  });
  page.querySelectorAll('.help-foot').forEach((f) => { f.hidden = !helpInAudience(f, aud); });
  const empty = $('help-empty');
  if (empty) empty.hidden = shown > 0;
  const other = $('help-other-aud');
  if (other) {
    other.hidden = shown > 0 || otherHits === 0;
    other.dataset.aud = otherAud;
    other.textContent = `See ${otherHits} answer${otherHits === 1 ? '' : 's'} in the ${otherAud} guide`;
  }
  const count = $('help-count');
  if (count) count.textContent = words.length ? (shown ? `${shown} answer${shown === 1 ? '' : 's'} found` : '') : `${shown} questions`;
  renderHelpTopics(page, words.length > 0);
  syncHelpToggleLabel();
}

// A row of topic buttons under the search, one per section in this guide.
// Hidden while searching (the results are already short) and on a short guide.
function renderHelpTopics(page, searching) {
  const nav = $('help-topics');
  if (!nav) return;
  const secs = [...page.querySelectorAll('.help-sec[id]:not([hidden])')];
  nav.hidden = searching || secs.length < 3;
  if (nav.hidden) return;
  draw(nav, secs.map((sec) => `<button type="button" class="help-tool-btn" data-jump="${escapeHtml(sec.id)}">${sec.querySelector('.help-sec-title')?.innerHTML || ''}</button>`).join(''));
}

function visibleHelpQuestions() {
  return [...document.querySelectorAll('#tab-help .help-sec:not([hidden]) .help-q:not([hidden])')];
}

function syncHelpToggleLabel() {
  const btn = $('help-toggle-all');
  if (!btn) return;
  const qs = visibleHelpQuestions();
  btn.hidden = qs.length < 2;
  btn.textContent = qs.length && qs.every((q) => q.open) ? 'Close all' : 'Open all';
}

export function toggleAllHelp() {
  const qs = visibleHelpQuestions();
  const open = !qs.every((q) => q.open);
  qs.forEach((q) => { q.open = open; });
  syncHelpToggleLabel();
}
