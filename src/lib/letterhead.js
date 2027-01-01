// The letterhead: what it prints, cleaned of anything unsafe.
import { escapeHtml } from './html.js';
import { fmtLongDate } from './dates.js';

const FIELDS = ['name', 'address', 'email', 'website', 'phone', 'recipient', 'date', 'subject', 'body', 'signoff', 'signature'];

export function normalizeLetterhead(saved = {}, invoice = {}, { bodyHtmlSanitized = false } = {}) {
  const result = {};
  for (const field of FIELDS) result[field] = String(saved[field] ?? '').slice(0, field === 'body' ? 30000 : 2000);
  for (const [field, source] of [['name', 'name'], ['address', 'addr'], ['email', 'email'], ['website', 'web']]) {
    if (saved[field] == null) result[field] = String(invoice[source] || (field === 'name' ? 'Lyricalmyrical Books' : ''));
  }
  result.accent = /^#[0-9a-fA-F]{6}$/.test(saved.accent || '') ? saved.accent : '#a87042';
  result.logo = /^data:image\/(?:png|jpeg|webp|gif);base64,[a-zA-Z0-9+/=]+$/.test(saved.logo || '') ? saved.logo : '';
  result.bodyHtml = typeof saved.bodyHtml === 'string'
    ? (bodyHtmlSanitized ? saved.bodyHtml.slice(0, 60000) : sanitizeLetterheadBody(saved.bodyHtml.slice(0, 60000)))
    : '';
  return result;
}

const line = (value) => escapeHtml(value).replace(/\r\n|\n|\r/g, '<br>');

const ALLOWED_TAGS = new Set(['P', 'BR', 'STRONG', 'B', 'EM', 'I', 'U', 'UL', 'OL', 'LI', 'DIV', 'SPAN']);
const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'SVG', 'MATH', 'IMG', 'FORM']);

export function sanitizeLetterheadNode(root) {
  if (!root || !root.childNodes) return '';
  const render = (node) => {
    if (node.nodeType === 3) return escapeHtml(node.textContent);
    if (node.nodeType !== 1 || DROP_TAGS.has(node.tagName)) return '';
    const content = Array.from(node.childNodes, render).join('');
    if (!ALLOWED_TAGS.has(node.tagName)) return content;
    if (node.tagName === 'BR') return '<br>';
    let tag = ({ B: 'strong', I: 'em', DIV: 'p' })[node.tagName] || node.tagName.toLowerCase();
    const align = node.style?.textAlign;
    const alignment = ['left', 'center', 'right'].includes(align) && (tag === 'p' || tag === 'li') ? ` style="text-align:${align}"` : '';
    if (tag === 'span') {
      let result = content;
      if (node.style?.fontWeight === 'bold' || Number(node.style?.fontWeight) >= 600) result = `<strong>${result}</strong>`;
      if (node.style?.fontStyle === 'italic') result = `<em>${result}</em>`;
      if (node.style?.textDecoration?.includes('underline')) result = `<u>${result}</u>`;
      return result;
    }
    return `<${tag}${alignment}>${content}</${tag}>`;
  };
  return Array.from(root.childNodes, render).join('');
}

export function sanitizeLetterheadBody(html) {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  return sanitizeLetterheadNode(doc.body);
}

function displayDate(iso) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return line(iso);
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (date.getFullYear() !== Number(match[1]) || date.getMonth() !== Number(match[2]) - 1 || date.getDate() !== Number(match[3])) return line(iso);
  return escapeHtml(fmtLongDate(date, 'en-CA'));
}

function appendMultilineText(el, value) {
  const parts = String(value ?? '').split(/\r\n|\n|\r/);
  parts.forEach((part, idx) => {
    if (idx > 0) el.appendChild(document.createElement('br'));
    if (part) el.appendChild(document.createTextNode(part));
  });
}

function appendSanitizedBodyDom(target, bodyHtml) {
  const doc = new DOMParser().parseFromString(String(bodyHtml || ''), 'text/html');
  const buildNode = (node) => {
    if (node.nodeType === 3) return document.createTextNode(node.textContent || '');
    if (node.nodeType !== 1 || DROP_TAGS.has(node.tagName)) return null;
    if (node.tagName === 'BR') return document.createElement('br');
    if (!ALLOWED_TAGS.has(node.tagName)) {
      const frag = document.createDocumentFragment();
      for (const child of node.childNodes) {
        const built = buildNode(child);
        if (built) frag.appendChild(built);
      }
      return frag;
    }
    const tag = ({ B: 'strong', I: 'em', DIV: 'p' })[node.tagName] || node.tagName.toLowerCase();
    if (tag === 'span') {
      const frag = document.createDocumentFragment();
      for (const child of node.childNodes) {
        const built = buildNode(child);
        if (built) frag.appendChild(built);
      }
      let out = frag;
      const wrap = (wrapperTag) => {
        const w = document.createElement(wrapperTag);
        w.appendChild(out);
        out = w;
      };
      if (node.style?.fontWeight === 'bold' || Number(node.style?.fontWeight) >= 600) wrap('strong');
      if (node.style?.fontStyle === 'italic') wrap('em');
      if (node.style?.textDecoration?.includes('underline')) wrap('u');
      return out;
    }
    const el = document.createElement(tag);
    const align = node.style?.textAlign;
    if (['left', 'center', 'right'].includes(align) && (tag === 'p' || tag === 'li')) {
      el.style.textAlign = align;
    }
    for (const child of node.childNodes) {
      const built = buildNode(child);
      if (built) el.appendChild(built);
    }
    return el;
  };
  for (const child of (doc.body?.childNodes || [])) {
    const built = buildNode(child);
    if (built) target.appendChild(built);
  }
}

export function renderLetterheadElement(letter) {
  const d = normalizeLetterhead(letter);
  const article = document.createElement('article');
  article.className = 'letterhead-page';
  article.style.setProperty('--letter-accent', d.accent);

  const header = document.createElement('header');
  header.className = 'letterhead-paper-header';

  const brand = document.createElement('div');
  brand.className = 'letterhead-brand';
  if (d.logo) {
    const img = document.createElement('img');
    img.className = 'letterhead-logo';
    img.src = d.logo;
    img.alt = '';
    brand.appendChild(img);
  }
  const nameDiv = document.createElement('div');
  nameDiv.className = 'letterhead-name';
  appendMultilineText(nameDiv, d.name);
  brand.appendChild(nameDiv);

  const contactDiv = document.createElement('div');
  contactDiv.className = 'letterhead-contact';
  const contactItems = [d.address, d.phone, d.email, d.website].filter(Boolean);
  contactItems.forEach((item, idx) => {
    if (idx > 0) contactDiv.appendChild(document.createElement('br'));
    appendMultilineText(contactDiv, item);
  });
  header.append(brand, contactDiv);
  article.appendChild(header);

  const meta = document.createElement('div');
  meta.className = 'letterhead-meta';
  const recipientDiv = document.createElement('div');
  appendMultilineText(recipientDiv, d.recipient);
  const dateDiv = document.createElement('div');
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d.date);
  if (match) {
    const dt = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    if (dt.getFullYear() === Number(match[1]) && dt.getMonth() === Number(match[2]) - 1 && dt.getDate() === Number(match[3])) {
      dateDiv.textContent = fmtLongDate(dt, 'en-CA');
    } else {
      appendMultilineText(dateDiv, d.date);
    }
  } else {
    appendMultilineText(dateDiv, d.date);
  }
  meta.append(recipientDiv, dateDiv);
  article.appendChild(meta);

  if (d.subject) {
    const h2 = document.createElement('h2');
    h2.className = 'letterhead-subject';
    appendMultilineText(h2, d.subject);
    article.appendChild(h2);
  }

  const bodyDiv = document.createElement('div');
  bodyDiv.className = 'letterhead-body';
  if (d.bodyHtml) {
    appendSanitizedBodyDom(bodyDiv, d.bodyHtml);
  } else {
    appendMultilineText(bodyDiv, d.body);
  }
  article.appendChild(bodyDiv);

  const signoffDiv = document.createElement('div');
  signoffDiv.className = 'letterhead-signoff';
  appendMultilineText(signoffDiv, d.signoff);
  if (d.signature) {
    signoffDiv.appendChild(document.createElement('br'));
    signoffDiv.appendChild(document.createElement('br'));
    appendMultilineText(signoffDiv, d.signature);
  }
  article.appendChild(signoffDiv);

  const footer = document.createElement('footer');
  footer.className = 'letterhead-paper-footer';
  appendMultilineText(footer, d.name);
  if (d.website) {
    footer.appendChild(document.createTextNode(' · '));
    appendMultilineText(footer, d.website);
  }
  article.appendChild(footer);

  return article;
}

export function renderLetterhead(letter) {
  const d = normalizeLetterhead(letter);
  const contact = [d.address, d.phone, d.email, d.website].filter(Boolean).map(line).join('<br>');
  return `<article class="letterhead-page" style="--letter-accent:${d.accent}">
    <header class="letterhead-paper-header">
      <div class="letterhead-brand">${d.logo ? `<img class="letterhead-logo" src="${d.logo}" alt="">` : ''}<div class="letterhead-name">${line(d.name)}</div></div>
      <div class="letterhead-contact">${contact}</div>
    </header>
    <div class="letterhead-meta"><div>${line(d.recipient)}</div><div>${displayDate(d.date)}</div></div>
    ${d.subject ? `<h2 class="letterhead-subject">${line(d.subject)}</h2>` : ''}
    <div class="letterhead-body">${d.bodyHtml || line(d.body)}</div>
    <div class="letterhead-signoff">${line(d.signoff)}${d.signature ? `<br><br>${line(d.signature)}` : ''}</div>
    <footer class="letterhead-paper-footer">${line(d.name)}${d.website ? ` · ${line(d.website)}` : ''}</footer>
  </article>`;
}
