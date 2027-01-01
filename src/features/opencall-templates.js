// The wording of the emails: the editor, its preview, and the merge fields.
import { screens } from '../core/screens.js';
import { on } from '../lib/actions.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { promptDialog } from '../lib/modal.js';
import { showToast } from '../lib/toast.js';
import { _ocTmplDrafts, _persistOpenCalls, call, OC_TMPL_TABS, ocMarkTmplDirty, ocUiOpen_ } from './opencall-state.js';
import { ocTemplateBodyHtml_ } from './opencall-words.js';

export function ocSetTmplTab(val) {
  // Keep the tab being left's unsaved edits under its own name first.
  ocStashTmplDraft_();
  call.tmplTab = val;
  screens.renderOpenCall();
  ocUpdateTmplPreview();
}

export function ocUpdateTmplPreview() {
  const sub = $('oc-tmpl-subject')?.value || '';
  const body = $('oc-tmpl-body')?.innerHTML || '';

  const sampleName = 'Alex Mercer';
  const samplePhoto = 'alex_mercer_artwork.jpg';
  const sampleCreditName = 'Alex Mercer';
  const activeProj = call.data.projects[call.data.activeProjectId];

  const personalize = (str) => str
    .replace(/\{\{name\}\}/g, sampleName)
    .replace(/\{\{photo\}\}/g, samplePhoto)
    .replace(/\{\{creditName\}\}/g, sampleCreditName)
    .replace(/\{\{project\}\}/g, activeProj ? activeProj.title : '')
    .replace(/\{\{date\}\}/g, 'July 15th'); // sample date

  const resolvedSub = personalize(sub);
  const serializedBody = serializeEditorHtml(body);
  const resolvedBody = personalize(serializedBody);

  const subEl = $('oc-preview-subject');
  const bodyEl = $('oc-preview-body');
  if (subEl) subEl.textContent = resolvedSub;
  if (bodyEl) {
    draw(bodyEl, resolvedBody);
  }
}

// Stash the template editor's unsaved text before a redraw replaces it.
export function ocStashTmplDraft_() {
  if (!call.tmplDirty) return;
  const sub = $('oc-tmpl-subject');
  const bodyEl = $('oc-tmpl-body');
  if (!sub || !bodyEl) return;
  _ocTmplDrafts[call.tmplTab] = { subject: sub.value, html: bodyEl.innerHTML };
  call.tmplDirty = false;
}

export function ocTemplatesEditorHtml_(activeProj) {
  if (!activeProj) return '';
  if (!OC_TMPL_TABS.some(t => t.key === call.tmplTab)) call.tmplTab = 'selectionSent';
  const saved = activeProj.templates[call.tmplTab] || { subject: '', body: '' };
  const draft = _ocTmplDrafts[call.tmplTab];
  const subjectVal = draft ? draft.subject : saved.subject;
  const initialHtml = draft ? draft.html : deserializeHtmlToEditor(ocTemplateBodyHtml_(saved.body));
  const tmplOpen = ocUiOpen_('tmpl', false);
  const tabBtn = (t) => `<button type="button" class="oc-tmpl-tab ${call.tmplTab === t.key ? 'is-on' : ''}" aria-pressed="${call.tmplTab === t.key}" ${on.click('ocSetTmplTab', String(t.key))}>${t.label}${_ocTmplDrafts[t.key] ? ' •' : ''}</button>`;
  const swatches = (type, colors) => colors.map(col => `<div class="oc-color-swatch" style="background:${col};${col === '#ffffff' ? 'border:1px solid #ccc;' : col === 'transparent' ? 'border:1px dashed #ccc;' : ''}" ${on.mousedown('$prevent')} ${on.click('ocApplyColor', String(type), String(col))}></div>`).join('');

  return `
    <div class="card oc-collapse-card oc-settings-card ${tmplOpen ? 'open' : ''}">
      <div class="oc-collapse-head" role="button" tabindex="0" aria-expanded="${tmplOpen}" ${on.click('ocToggleSection', 'tmpl')} data-keys>
        <div>
          <div class="oc-panel-title">✉ Email templates</div>
          <div class="oc-settings-sub">The wording for each stage email and reminder. Names, photos and dates fill in per artist.</div>
        </div>
        <span class="oc-collapse-chevron" aria-hidden="true">▾</span>
      </div>
      ${tmplOpen ? `
      <div class="oc-tmpl-tabs" role="group" aria-label="Choose a template">${OC_TMPL_TABS.map(tabBtn).join('')}</div>
      <div class="oc-tmpl-grid">
        <div class="oc-tmpl-editor">
          <label class="oc-field"><span>Subject line</span>
            <input id="oc-tmpl-subject" type="text" value="${escapeHtml(subjectVal)}" ${on.input(['ocMarkTmplDirty'], ['ocUpdateTmplPreview'])} placeholder="Subject line">
          </label>
          <div class="oc-field"><span>Email body</span>
            <div class="oc-editor-container">
              <div id="oc-tmpl-body" class="oc-rich-editor" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Email body" ${on.input(['ocMarkTmplDirty'], ['ocUpdateTmplPreview'])}>${initialHtml}</div>
              <div class="oc-editor-toolbar">
                <div class="oc-toolbar-group">
                  <button type="button" class="oc-toolbar-btn" ${on.mousedown('$prevent')} ${on.click('insertFormattingTag', 'bold')} title="Bold (Ctrl+B)"><b>B</b></button>
                  <button type="button" class="oc-toolbar-btn" ${on.mousedown('$prevent')} ${on.click('insertFormattingTag', 'italic')} title="Italic (Ctrl+I)"><i>I</i></button>
                  <button type="button" class="oc-toolbar-btn" ${on.mousedown('$prevent')} ${on.click('insertFormattingTag', 'underline')} title="Underline (Ctrl+U)"><u>U</u></button>
                  <div class="oc-dropdown-container">
                    <button type="button" class="oc-toolbar-btn" ${on.mousedown('$prevent')} ${on.click('ocToggleColorPalette', 'fore')} title="Text colour"><span class="oc-color-a">A</span></button>
                    <div id="oc-forecolor-palette" class="oc-color-palette">${swatches('fore', ['#0e0c0a', '#E8402A', '#e52e2e', '#1e40af', '#047857', '#78350f', '#6b21a8', '#4b5563', '#9ca3af', '#ffffff'])}</div>
                  </div>
                  <div class="oc-dropdown-container">
                    <button type="button" class="oc-toolbar-btn" ${on.mousedown('$prevent')} ${on.click('ocToggleColorPalette', 'back')} title="Highlight colour"><span class="oc-color-h">H</span></button>
                    <div id="oc-backcolor-palette" class="oc-color-palette">${swatches('back', ['#fef08a', '#bdf5bd', '#bfdbfe', '#fbcfe8', '#fed7aa', '#ddd6fe', '#E8402A', '#e52e2e', '#e5ddd0', 'transparent'])}</div>
                  </div>
                  <button type="button" class="oc-toolbar-btn" ${on.mousedown('$prevent')} ${on.click('insertFormattingTag', 'link')} title="Insert link">🔗</button>
                  <button type="button" class="oc-toolbar-btn" ${on.mousedown('$prevent')} ${on.click('insertFormattingTag', 'clear')} title="Clear formatting">Tx</button>
                </div>
                <div class="oc-toolbar-group" style="gap:5px;" aria-label="Insert a detail that fills in per artist">
                  <button type="button" class="oc-token-btn" ${on.mousedown('$prevent')} ${on.click('insertFormattingTag', 'name')} title="The artist's name">name</button>
                  <button type="button" class="oc-token-btn" ${on.mousedown('$prevent')} ${on.click('insertFormattingTag', 'photo')} title="The chosen photo file(s)">photo</button>
                  <button type="button" class="oc-token-btn" ${on.mousedown('$prevent')} ${on.click('insertFormattingTag', 'creditName')} title="The name for the credit index">creditName</button>
                  <button type="button" class="oc-token-btn" ${on.mousedown('$prevent')} ${on.click('insertFormattingTag', 'project')} title="This project's title">project</button>
                  <button type="button" class="oc-token-btn" ${on.mousedown('$prevent')} ${on.click('insertFormattingTag', 'date')} title="A deadline you type when sending">date</button>
                </div>
              </div>
            </div>
          </div>
          <div class="oc-inline-actions">
            <button type="button" class="btn gold" ${on.click('ocSaveTemplates')}>Save template</button>
            <span id="oc-tmpl-unsaved" class="oc-unsaved" ${draft ? '' : 'hidden'}>● Unsaved changes</span>
          </div>
        </div>
        <div class="oc-preview-box">
          <div class="oc-preview-label">Preview · sample artist</div>
          <div class="oc-preview-subject" id="oc-preview-subject">—</div>
          <div class="oc-preview-body" id="oc-preview-body">—</div>
        </div>
      </div>` : ''}
    </div>`;
}

export function ocToggleColorPalette(type) {
  const isFore = type === 'fore';
  const el = isFore ? $('oc-forecolor-palette') : $('oc-backcolor-palette');
  const otherEl = isFore ? $('oc-backcolor-palette') : $('oc-forecolor-palette');

  if (otherEl) otherEl.classList.remove('open');
  if (el) el.classList.toggle('open');

  const closePalette = (e) => {
    if (el && !el.contains(e.target) && !e.target.closest('.oc-dropdown-container')) {
      el.classList.remove('open');
      document.removeEventListener('click', closePalette);
    }
  };
  if (el && el.classList.contains('open')) {
    setTimeout(() => document.addEventListener('click', closePalette), 10);
  }
}

export function ocApplyColor(type, val) {
  const editor = $('oc-tmpl-body');
  if (!editor) return;

  editor.focus();

  if (type === 'fore') {
    document.execCommand('foreColor', false, val);
  } else {
    document.execCommand('backColor', false, val);
  }

  const el = type === 'fore' ? $('oc-forecolor-palette') : $('oc-backcolor-palette');
  if (el) el.classList.remove('open');

  ocMarkTmplDirty();
  ocUpdateTmplPreview();
}

export async function ocSaveTemplates() {
  const proj = call.data.projects[call.data.activeProjectId];
  if (!proj) return;
  if (!proj.templates) proj.templates = {};

  const subject = ($('oc-tmpl-subject')?.value || '').trim();
  const body = $('oc-tmpl-body')?.innerHTML || '';
  const serializedBody = serializeEditorHtml(body);

  if (!subject && !body) {
    showToast('Nothing to save — template is empty', 'warn');
    return;
  }

  proj.templates[call.tmplTab] = { subject, body: serializedBody };
  delete _ocTmplDrafts[call.tmplTab];
  call.tmplDirty = false;

  await _persistOpenCalls();
  screens.renderOpenCall();
  const label = OC_TMPL_TABS.find(t => t.key === call.tmplTab)?.label || 'Email';
  showToast(`✓ “${label}” template saved`);
}

// ── Decoupled Open Call Portal

// Project Actions

export async function insertFormattingTag(tag) {
  const editor = $('oc-tmpl-body');
  if (!editor) return;

  editor.focus();

  const selection = window.getSelection();
  let range;
  if (selection.rangeCount > 0) {
    range = selection.getRangeAt(0);
  } else {
    range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
  }

  const selectedText = selection.toString();

  if (tag === 'bold') {
    document.execCommand('bold', false, null);
  } else if (tag === 'italic') {
    document.execCommand('italic', false, null);
  } else if (tag === 'underline') {
    document.execCommand('underline', false, null);
  } else if (tag === 'link') {
    // The dialog takes the focus, so put the selection back before linking it.
    const saved = range.cloneRange();
    const url = await promptDialog('Where should this link go?', 'https://', { title: 'Add a link', okLabel: 'Add link', inputType: 'url' });
    if (!url || url === 'https://') return;
    editor.focus();
    selection.removeAllRanges();
    selection.addRange(saved);
    document.execCommand('createLink', false, url);
  } else if (tag === 'clear') {
    document.execCommand('removeFormat', false, null);
  } else if (tag === 'highlight') {
    const mark = document.createElement('mark');
    mark.style.backgroundColor = '#fef08a';
    mark.style.color = '#000000';
    mark.style.padding = '2px 4px';
    mark.style.borderRadius = '4px';
    mark.textContent = selectedText || 'highlighted text';
    range.deleteContents();
    range.insertNode(mark);
    range.setStartAfter(mark);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
  } else if (tag === 'color') {
    const span = document.createElement('span');
    span.style.color = '#c5a880';
    span.textContent = selectedText || 'colored text';
    range.deleteContents();
    range.insertNode(span);
    range.setStartAfter(span);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
  } else {
    const badge = document.createElement('span');
    badge.className = 'oc-token-badge';
    badge.setAttribute('contenteditable', 'false');
    badge.setAttribute('data-token', tag);
    badge.textContent = `{{${tag}}}`;

    range.deleteContents();
    range.insertNode(badge);
    range.setStartAfter(badge);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  ocMarkTmplDirty();
  ocUpdateTmplPreview();
}

export function serializeEditorHtml(html) {
  const tempDiv = document.createElement('div');
  tempDiv.innerHTML = html;
  const badges = tempDiv.querySelectorAll('.oc-token-badge');
  badges.forEach(badge => {
    const token = badge.getAttribute('data-token');
    badge.replaceWith(`{{${token}}}`);
  });
  return tempDiv.innerHTML;
}

export function deserializeHtmlToEditor(html) {
  let res = html;
  const tokens = ['name', 'photo', 'creditName', 'project', 'date'];
  tokens.forEach(t => {
    const regex = new RegExp(`\\{\\{${t}\\}\\}`, 'g');
    res = res.replace(regex, `<span class="oc-token-badge" contenteditable="false" data-token="${t}">{{${t}}}</span>`);
  });
  return res;
}
