// The list of contributors: its filters, its rows, and choosing some of them.
import { screens } from '../core/screens.js';
import { now, on } from '../lib/actions.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { confirmDialog } from '../lib/modal.js';
import {
  OC_NUDGE_AFTER_DAYS, OC_STAGES, ocCurrentStage, ocFilterCounts, ocMatchesFilter, ocMatchesSearch, ocNudgeDue,
  ocProblems, ocSortContributors, ocStageStates, ocWaitingDays,
} from '../lib/opencall.js';
import { showToast } from '../lib/toast.js';
import { _isCustomerSuppressed } from './customers.js';
import { openOcBulkModal } from './opencall-bulk.js';
import { ocLoadLatestEmails_, ocPanelHtml_ } from './opencall-panel.js';
import { _ocSelected, _persistOpenCalls, call, ocActiveProject_, ocBlockedForAuthor_, ocList } from './opencall-state.js';
import { OC_PROBLEM_LABELS, OC_TAB_DEFS, ocPlural_, ocRowStatus_ } from './opencall-words.js';

export function ocSetSort(val) {
  call.sortBy = val;
  renderOcList();
}

// ── The contributor list ──────────────────────────────────────────────────
function ocVisibleContributors_() {
  const opts = { isSuppressed: _isCustomerSuppressed };
  const filtered = ocList().filter(c =>
    ocMatchesFilter(c, call.filterStage, opts) && ocMatchesSearch(c, call.search));
  return ocSortContributors(filtered, call.sortBy);
}

export function renderOcList() {
  const listEl = $('oc-list');
  if (!listEl) return;
  const all = ocList();
  const panelEl = $('oc-panel');

  // Drop ticks for contributors that no longer exist.
  const ids = new Set(all.map(c => c.id));
  [..._ocSelected].forEach(id => { if (!ids.has(id)) _ocSelected.delete(id); });
  if (call.activeId && !ids.has(call.activeId)) call.activeId = null;

  ocRenderTabs_(all);
  const stageSel = $('oc-stage-filter');
  if (stageSel) stageSel.value = OC_TAB_DEFS.some(t => t.key === call.filterStage) ? call.filterStage : '';
  const list = ocVisibleContributors_();
  ocRenderListHead_(list, all.length);

  if (!list.length) {
    const filtered = call.search.trim() || call.filterStage;
    draw(listEl, `
      <div class="oc-empty-state">
        <div class="oc-empty-icon">${filtered ? '🔍' : '🎨'}</div>
        <div class="oc-empty-title">${filtered ? 'Nobody matches' : 'No contributors yet'}</div>
        <div class="oc-empty-body">${filtered
          ? 'Try another search, or clear the filters to see everyone.'
          : 'Add artists one at a time, drop in a spreadsheet, or pull their submission emails straight from Gmail.'}</div>
        <div class="oc-inline-actions" style="justify-content:center;">
          ${filtered
            ? `<button type="button" class="btn" ${on.click('ocClearFilters')}>Clear filters</button>`
            : `<button type="button" class="btn gold" ${on.click('ocToggleAddPanel', true)}>＋ Add contributors</button>
               <button type="button" class="btn" ${on.click('openOcImportGmailModal')}>📨 Import from Gmail</button>`}
        </div>
      </div>`);
    if (panelEl) { panelEl.hidden = true; panelEl.innerHTML = ''; }
    return;
  }

  // The panel follows the artist you picked; if a filter hides them, it
  // shows the first row instead (without forgetting your pick).
  const active = list.find(c => c.id === call.activeId) || list[0];
  const withReply = new Set((ocActiveProject_()?.inbox || []).map(p => p.contributorId));
  const head = OC_STAGES.map((st, i) => {
    const isOn = call.filterStage === st.key;
    const def = OC_TAB_DEFS.find(t => t.key === st.key);
    const tip = isOn ? 'Show everyone' : `Show only who is at this step: ${def ? def.label : st.label}`;
    return `<th scope="col" class="oc-col-stage"><button type="button" class="oc-stage-head ${isOn ? 'is-on' : ''}" aria-pressed="${isOn}" ${on.click('ocFilterByStage', String(isOn ? '' : st.key))} title="${escapeHtml(tip)}"><span class="oc-stage-num">${i + 1}</span>${escapeHtml(st.label)}</button></th>`;
  }).join('');

  draw(listEl, `
    <div class="tbl-wrap oc-ledger-scroll">
      <table class="tbl oc-ledger-tbl">
        <caption class="sr-only">Contributors and where each one is in the five steps</caption>
        <thead><tr>
          <th scope="col" class="oc-col-check"><span class="sr-only">Tick</span></th>
          <th scope="col" class="oc-col-who">Artist</th>
          ${head}
          <th scope="col" class="oc-col-wait">Waiting</th>
        </tr></thead>
        <tbody>${list.map(c => ocRowHtml_(c, c.id === active.id, withReply.has(c.id))).join('')}</tbody>
      </table>
    </div>`);

  if (panelEl) {
    // A background reply check can redraw the panel mid-sentence: put the
    // cursor back where it was in the reply box.
    const typing = document.activeElement?.id === `oc-reply-${active.id}` ? document.activeElement : null;
    const caret = typing ? [typing.selectionStart, typing.selectionEnd] : null;
    draw(panelEl, ocPanelHtml_(active));
    panelEl.hidden = false;
    if (caret) {
      const box = $(`oc-reply-${active.id}`);
      box?.focus({ preventScroll: true });
      box?.setSelectionRange(caret[0], caret[1]);
    }
    ocLoadLatestEmails_(active);
  }
}

// The count tiles above the ledger double as its filter; each number is
// exactly what that tile shows. Per-step filters live on the column heads.
const OC_VIEW_DEFS = [
  { key: '', label: 'Everyone', tip: 'Show everyone' },
  { key: 'you', label: 'Your move', tip: 'An email from you is the next step' },
  { key: 'waiting', label: 'Waiting on artists', tip: 'Waiting for the artist to reply with a credit name or files' },
  { key: 'nudge', label: 'Reminders due', tone: 'warn', tip: `No reply to a request in ${OC_NUDGE_AFTER_DAYS}+ days` },
  { key: 'problems', label: 'Problems', tone: 'alert', tip: 'Bounced or missing addresses, unsubscribes, no linked Gmail conversation' },
  { key: 'complete', label: 'Finished', tip: 'Every step done' },
];

function ocRenderTabs_(all) {
  const tabsEl = $('oc-tabs');
  if (!tabsEl) return;
  if (!all.length) { tabsEl.innerHTML = ''; return; }
  const counts = ocFilterCounts(all, { isSuppressed: _isCustomerSuppressed });
  draw(tabsEl, OC_VIEW_DEFS.map(t => {
    const n = counts[t.key] || 0;
    const isOn = call.filterStage === t.key;
    return `<button type="button" class="oc-view ${isOn ? 'is-on' : ''} ${n && t.tone ? `is-${t.tone}` : ''}" aria-pressed="${isOn}"
      ${on.click('ocFilterByStage', String(isOn && t.key ? '' : t.key))} title="${escapeHtml(t.tip)}"><span class="oc-view-label">${t.label}</span><span class="oc-view-num">${n}</span></button>`;
  }).join(''));
}

// What the current filter means, for the line above the rows.
function ocFilterLabel_(key) {
  if (!key) return '';
  const view = OC_VIEW_DEFS.find(t => t.key === key);
  if (view) return view.label;
  const tab = OC_TAB_DEFS.find(t => t.key === key);
  return tab ? `Next step: ${tab.label}` : '';
}

// The strip above the rows: a count line normally, the bulk-action bar while
// anything is ticked.
function ocRenderListHead_(list = ocVisibleContributors_(), total = ocList().length) {
  const headEl = $('oc-list-head');
  if (!headEl) return;
  if (!total) { headEl.innerHTML = ''; return; }
  const selectedVisible = list.filter(c => _ocSelected.has(c.id)).length;
  const allVisibleSelected = list.length > 0 && selectedVisible === list.length;
  const q = call.search.trim();
  const filterLabel = ocFilterLabel_(call.filterStage);
  draw(headEl, _ocSelected.size ? `
    <div class="oc-selbar" role="region" aria-label="Ticked contributors">
      <label class="oc-check"><input type="checkbox" ${allVisibleSelected ? 'checked' : ''} ${on.change('ocSelectAllVisible', now('checked'))} aria-label="Tick everyone shown"></label>
      <strong>${_ocSelected.size} ticked</strong>
      <div class="oc-selbar-actions">
        <button type="button" class="btn sm gold" ${on.click('ocEmailSelected')}>✉ Email ticked</button>
        <button type="button" class="btn sm" ${on.click('ocCopyEmails', true)}>⧉ Copy emails</button>
        <button type="button" class="btn sm danger-btn" ${on.click('ocRemoveSelected')}>✕ Remove</button>
        <button type="button" class="btn sm" ${on.click('ocClearSelection')}>Clear</button>
      </div>
    </div>` : `
    <div class="oc-list-meta">
      <label class="oc-check"><input type="checkbox" ${on.change('ocSelectAllVisible', now('checked'))} ${list.length ? '' : 'disabled'} aria-label="Tick everyone shown"></label>
      <span>${list.length === total ? `Showing all ${total}` : `Showing ${list.length} of ${total}`}${filterLabel ? ` · ${escapeHtml(filterLabel)}` : ''}${q ? ` matching “${escapeHtml(q)}”` : ''}</span>
      ${(call.filterStage || q) ? `<button type="button" class="oc-text-link" ${on.click('ocClearFilters')}>Clear filters</button>` : ''}
    </div>`);
}

const OC_STAMP_MARK = { done: '✓', you: '●', artist: '…', todo: '—' };
const OC_STAMP_WORD = { done: 'done', you: 'your move', artist: 'waiting on the artist', todo: 'not yet' };

// One ledger row: who, a stamp per step, and how long they've been waiting.
function ocRowHtml_(c, isActive, hasReply = false) {
  const selected = _ocSelected.has(c.id);
  const status = ocRowStatus_(c);
  const states = ocStageStates(c);
  const name = c.name || c.email || 'Unnamed';
  const stamps = OC_STAGES.map((st, i) => `
      <td class="oc-col-stage"><span class="oc-stamp is-${states[i]}" aria-hidden="true" title="${escapeHtml(st.label)}: ${OC_STAMP_WORD[states[i]]}">${OC_STAMP_MARK[states[i]]}</span><span class="sr-only">${escapeHtml(st.label)}: ${OC_STAMP_WORD[states[i]]}</span></td>`).join('');
  // The same steps as a thin bar — shown instead of the stamps on a phone.
  const track = states.map((s, i) => `<span class="oc-track-seg ${s === 'done' ? 'is-done' : (s === 'you' || s === 'artist') ? 'is-next' : ''}" title="${escapeHtml(OC_STAGES[i].label)}"></span>`).join('');
  const doneCount = states.filter(s => s === 'done').length;
  const problems = ocProblems(c, _isCustomerSuppressed)
    // The status line already says it for these two.
    .filter(p => !(p === 'noEmail' || p === 'bounced'))
    .map(p => `<span class="oc-flag" title="${escapeHtml(OC_PROBLEM_LABELS[p].tip)}">${OC_PROBLEM_LABELS[p].text}</span>`).join('');
  const flags = (hasReply ? '<span class="oc-flag is-found" title="Gmail found a reply from them — approve it in their panel or under “Replies to confirm”">✉ Reply found</span>' : '') + problems;
  const complete = ocCurrentStage(c) === 'complete';
  const waited = complete ? null : ocWaitingDays(c);
  const due = ocNudgeDue(c);

  return `
    <tr class="oc-lrow tone-${status.tone} ${isActive ? 'is-active' : ''} ${selected ? 'is-selected' : ''}" id="oc-card-${c.id}">
      <td class="oc-col-check"><label class="oc-check"><input type="checkbox" ${selected ? 'checked' : ''} ${on.change('ocToggleSelect', String(c.id), now('checked'))} aria-label="Tick ${escapeHtml(name)}"></label></td>
      <td class="oc-col-who">
        <button type="button" class="oc-lrow-who" id="oc-row-toggle-${c.id}" aria-pressed="${isActive}" aria-controls="oc-panel" ${on.click('ocSelectArtist', String(c.id))}>
          <span class="oc-lrow-name">${escapeHtml(name)}${c.creditName && c.creditName !== c.name ? `<span class="oc-row-credit">as “${escapeHtml(c.creditName)}”</span>` : ''}</span>
          <span class="oc-lrow-note">${escapeHtml(status.text)}</span>
          <span class="oc-track" role="img" aria-label="${doneCount} of ${OC_STAGES.length} steps done">${track}</span>
        </button>
        ${flags ? `<span class="oc-row-flags">${flags}</span>` : ''}
      </td>${stamps}
      <td class="oc-col-wait ${due ? 'is-due' : ''}">${waited === null ? '—' : `${waited} d`}</td>
    </tr>`;
}

// Pick the artist whose details fill the side panel.
export function ocSelectArtist(id) {
  call.activeId = id;
  renderOcList();
  const panel = $('oc-panel');
  const row = $(`oc-row-toggle-${id}`);
  const listEl = $('oc-list');
  // On a phone the panel sits under the list, so take the owner to it;
  // beside the list, focus simply stays on the row they picked.
  const stacked = panel && listEl && panel.getBoundingClientRect().top >= listEl.getBoundingClientRect().bottom - 1;
  if (stacked) {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    panel.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    $('oc-panel-title')?.focus({ preventScroll: true });
  } else {
    row?.focus({ preventScroll: true });
  }
}

export function ocBackToRow(id) {
  const row = $(`oc-row-toggle-${id}`);
  row?.scrollIntoView({ block: 'center' });
  row?.focus({ preventScroll: true });
}

export function ocToggleSelect(id, checked) {
  if (checked) _ocSelected.add(id);
  else _ocSelected.delete(id);
  $(`oc-card-${id}`)?.classList.toggle('is-selected', !!checked);
  // Only the strip above the rows changes — the rows, their open threads and
  // keyboard focus stay put.
  ocRenderListHead_();
}

export function ocSelectAllVisible(checked) {
  ocVisibleContributors_().forEach(c => { if (checked) _ocSelected.add(c.id); else _ocSelected.delete(c.id); });
  renderOcList();
}

export function ocClearSelection() {
  _ocSelected.clear();
  renderOcList();
}

export function ocClearFilters() {
  call.filterStage = '';
  call.search = '';
  const s = $('oc-search');
  if (s) s.value = '';
  renderOcList();
}

export function ocSelectedContributors_() {
  return ocList().filter(c => _ocSelected.has(c.id));
}

export function ocEmailSelected() {
  const ids = ocSelectedContributors_().map(c => c.id);
  if (!ids.length) { showToast('Select some contributors first', 'warn'); return; }
  openOcBulkModal(ids);
}

export async function ocRemoveSelected() {
  if (ocBlockedForAuthor_()) return;
  const sel = ocSelectedContributors_();
  if (!sel.length) return;
  const names = sel.slice(0, 8).map(c => `• ${c.name || c.email || 'Unnamed'}`).join('\n');
  const ok = await confirmDialog(
    `Remove ${ocPlural_(sel.length, 'contributor')} from “${ocActiveProject_()?.title || 'this project'}”?\n\n${names}${sel.length > 8 ? `\n…and ${sel.length - 8} more` : ''}\n\nThis can't be undone.`,
    { title: 'Remove contributors', danger: true, okLabel: `Remove ${sel.length}` });
  if (!ok) return;
  const ids = new Set(sel.map(c => c.id));
  const proj = ocActiveProject_();
  proj.contributors = proj.contributors.filter(c => !ids.has(c.id));
  _ocSelected.clear();
  await _persistOpenCalls();
  screens.renderOpenCall();
  showToast(`Removed ${ocPlural_(sel.length, 'contributor')}`);
}

// Both redraw only the list, so the search box keeps its focus while typing.
export function ocSearch(v) { call.search = v || ''; renderOcList(); }

export function ocFilterByStage(v) { call.filterStage = v || ''; renderOcList(); }
