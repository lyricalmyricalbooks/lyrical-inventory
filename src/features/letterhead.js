// Settings, Letterhead: a letter on the press's own stationery, kept on this device, previewed as it is typed, and printed.
import { escapeHtml } from '../lib/html.js';
import { normalizeLetterhead, renderLetterhead, renderLetterheadElement, sanitizeLetterheadNode } from '../lib/letterhead.js';
import { storageRead } from '../lib/safe-storage.js';
import { $ } from '../lib/dom.js';
import { showToast } from '../lib/toast.js';
import { getInvoiceSettings } from '../core/invoice-records.js';

const LETTERHEAD_KEY = 'lm-letterhead';
const LETTERHEAD_FIELDS = ['name', 'address', 'email', 'website', 'phone', 'recipient', 'date', 'subject', 'signoff', 'signature', 'accent'];
let letterheadLogo = '';
let letterheadLoaded = false;

function readLetterhead() {
  try { return normalizeLetterhead(JSON.parse(storageRead(LETTERHEAD_KEY) || '{}'), getInvoiceSettings()); }
  catch (e) { return normalizeLetterhead({}, getInvoiceSettings()); }
}

function currentLetterhead() {
  const value = { logo: letterheadLogo };
  LETTERHEAD_FIELDS.forEach(field => { value[field] = $('lh-' + field)?.value || ''; });
  value.body = $('lh-body')?.innerText || '';
  value.bodyHtml = sanitizeLetterheadNode($('lh-body'));
  return normalizeLetterhead(value, undefined, { bodyHtmlSanitized: true });
}

function loadLetterhead() {
  if (letterheadLoaded) return;
  const saved = readLetterhead();
  LETTERHEAD_FIELDS.forEach(field => { if ($('lh-' + field)) $('lh-' + field).value = saved[field]; });
  if ($('lh-body')) $('lh-body').innerHTML = saved.bodyHtml || escapeHtml(saved.body).replace(/\r\n|\n|\r/g, '<br>');
  letterheadLogo = saved.logo;
  letterheadLoaded = true;
  previewLetterhead();
}

/** The stored letterhead changed from outside its form: the form reads it again. */
function letterheadChanged() {
  if (!letterheadLoaded) return;
  letterheadLoaded = false;
  loadLetterhead();
}

function previewLetterhead() {
  const host = $('letterhead-preview');
  if (host) host.replaceChildren(renderLetterheadElement(currentLetterhead()));
}

function saveLetterhead() {
  try {
    localStorage.setItem(LETTERHEAD_KEY, JSON.stringify(currentLetterhead()));
    showToast('Letterhead saved in this browser');
  } catch (e) {
    showToast('Could not save letterhead. Try a smaller logo.', 'warn');
  }
}

function loadLetterheadLogo(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type) || file.size > 1024 * 1024) {
    showToast('Choose a PNG, JPEG, WebP or GIF under 1 MB', 'warn');
    event.target.value = '';
    return;
  }
  const reader = new FileReader();
  reader.onload = () => { letterheadLogo = String(reader.result || ''); previewLetterhead(); };
  reader.readAsDataURL(file);
}

function removeLetterheadLogo() {
  letterheadLogo = '';
  if ($('lh-logo')) $('lh-logo').value = '';
  previewLetterhead();
}

const LETTERHEAD_FORMAT_COMMANDS = new Set(['bold', 'italic', 'underline', 'insertUnorderedList', 'insertOrderedList', 'justifyLeft', 'justifyCenter', 'justifyRight', 'removeFormat']);
function formatLetterhead(command) {
  if (!LETTERHEAD_FORMAT_COMMANDS.has(command)) return;
  const editor = $('lh-body');
  if (!editor) return;
  editor.focus();
  document.execCommand('styleWithCSS', false, false);
  document.execCommand(command, false, null);
  previewLetterhead();
}

function pasteLetterheadPlainText(event) {
  event.preventDefault();
  document.execCommand('insertText', false, event.clipboardData?.getData('text/plain') || '');
  previewLetterhead();
}

function printLetterhead() {
  const doc = renderLetterhead(currentLetterhead());
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;opacity:0';
  frame.setAttribute('title', 'Letterhead print view');
  frame.onload = () => {
    const win = frame.contentWindow;
    win.onafterprint = () => frame.remove();
    win.focus();
    win.print();
  };
  frame.srcdoc = `<!doctype html><html><head><title>Letterhead</title><style>
    @page{size:letter;margin:0}*{box-sizing:border-box}body{margin:0;color:#26211e;font:11pt/1.65 Georgia,serif}
    .letterhead-page{width:8.5in;min-height:11in;padding:.7in .75in .6in;display:flex;flex-direction:column;background:#fff}
    .letterhead-paper-header{display:flex;justify-content:space-between;align-items:center;gap:28px;border-bottom:1px solid var(--letter-accent);padding-bottom:22px;margin-bottom:46px}
    .letterhead-brand{display:flex;align-items:center;gap:18px;min-width:0}.letterhead-logo{max-width:76px;max-height:70px;object-fit:contain}
    .letterhead-name{font-size:21pt;line-height:1.12;letter-spacing:-.025em;font-weight:700;overflow-wrap:anywhere}.letterhead-contact{max-width:240px;text-align:right;font:8pt/1.55 Arial,sans-serif;color:#5b5651;overflow-wrap:anywhere}
    .letterhead-meta{display:flex;justify-content:space-between;gap:20px;line-height:1.5;margin-bottom:32px}.letterhead-meta>div:last-child{white-space:nowrap}
    .letterhead-subject{font:700 12pt/1.35 Arial,sans-serif;margin:0 0 25px}.letterhead-body{line-height:1.7;overflow-wrap:anywhere}
    .letterhead-body p{margin:0 0 1em}.letterhead-body ul,.letterhead-body ol{padding-left:1.5em;margin:.5em 0 1em}
    .letterhead-signoff{line-height:1.6;margin-top:28px}.letterhead-signoff:empty{display:none}.letterhead-paper-footer{margin-top:auto;border-top:1px solid #d8d3cd;padding-top:10px;text-align:center;color:#6a655f;font:8pt Arial,sans-serif}
  </style></head><body>${doc}</body></html>`;
  document.body.appendChild(frame);
}

/** Pressing a button in the toolbar leaves the words that are selected in the letter selected. */
function keepLetterheadSelection(event) {
  if (event.target.closest('button')) event.preventDefault();
}

export {
  formatLetterhead,
  keepLetterheadSelection,
  letterheadChanged,
  loadLetterhead,
  loadLetterheadLogo,
  pasteLetterheadPlainText,
  previewLetterhead,
  printLetterhead,
  readLetterhead,
  removeLetterheadLogo,
  saveLetterhead,
};
