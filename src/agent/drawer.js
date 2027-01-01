// The assistant's side panel, and what it can tell about the record open behind it.
import { escapeHtml } from '../lib/html.js';
import { sanitizeImportedMessage } from './reconcile.js';
import { MIC } from './views/home-view.js';

const defaultEsc = (v) => escapeHtml(String(v ?? ''));
const defaultBtn = (esc) => (action, label, id = '', primary = false) =>
  `<button type="button" class="btn sys-target ${primary ? 'gold' : 'ghost'}" data-agent="${esc(action)}" data-key="${esc(id)}">${esc(label)}</button>`;

function cleanLabel(raw) {
  const { safeText } = sanitizeImportedMessage(raw);
  return safeText.replace(/\s+/g, ' ').trim().slice(0, 80);
}

function isVisibleNode(node, doc) {
  if (!node || typeof node !== 'object') return false;
  const getComputed = doc?.defaultView?.getComputedStyle;
  let cur = node;
  while (cur && cur !== doc) {
    if (cur.hasAttribute?.('hidden') || cur.hidden === true) return false;
    if (cur.getAttribute?.('aria-hidden') === 'true') return false;
    if (cur.tagName === 'DIALOG' && !cur.hasAttribute?.('open') && !cur.open) return false;
    if (cur.style?.display === 'none' || cur.style?.visibility === 'hidden') return false;
    if (typeof getComputed === 'function') {
      try {
        const cs = getComputed.call(doc.defaultView, cur);
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
      } catch {
        // Ignore nodes that cannot be measured in partial test DOMs.
      }
    }
    cur = cur.parentElement;
  }
  return true;
}

function inferKindFromText(label, fallbackKind) {
  if (/invoice/i.test(label)) return 'invoice';
  if (/order/i.test(label)) return 'order';
  if (/store|shop|consign/i.test(label)) return 'store';
  return fallbackKind;
}

function readRecordFromContainer(container, doc, fallbackKind) {
  const attrPriority = [
    ['data-invoice-num', 'invoice'],
    ['data-order-num', 'order'],
    ['data-store-name', 'store'],
  ];

  for (const [attr, kind] of attrPriority) {
    const direct = container.getAttribute?.(attr);
    if (direct && isVisibleNode(container, doc)) {
      const cleaned = cleanLabel(direct);
      if (cleaned) return { recordKind: kind, recordLabel: cleaned };
    }
    const found = [...(container.querySelectorAll?.(`[${attr}]`) || [])].find((n) => isVisibleNode(n, doc));
    if (found) {
      const cleaned = cleanLabel(found.getAttribute(attr));
      if (cleaned) return { recordKind: kind, recordLabel: cleaned };
    }
  }

  const heading = [...(container.querySelectorAll?.('h1, h2, h3, [data-modal-title], .modal-title') || [])].find((n) =>
    isVisibleNode(n, doc),
  );
  if (heading) {
    const cleaned = cleanLabel(heading.textContent);
    if (cleaned) {
      return { recordKind: inferKindFromText(cleaned, fallbackKind), recordLabel: cleaned };
    }
  }
  return null;
}

export function extractActiveRecordContext({
  activeBook = '',
  books = {},
  activeTab = 'today',
  routes = {},
  doc = null,
} = {}) {
  const hasBook = Boolean(activeBook && activeBook !== 'all');
  const bookTitle = hasBook ? cleanLabel(books?.[activeBook]?.title) : '';
  const routeLabel = cleanLabel(routes?.[activeTab] || activeTab || 'today') || 'today';
  const fallback = {
    subject: bookTitle || 'All books',
    routeLabel,
    recordKind: hasBook ? 'book' : null,
    recordLabel: bookTitle,
  };

  if (!doc || typeof doc.querySelectorAll !== 'function') return fallback;

  const dialogs = [...doc.querySelectorAll('dialog[open], [role="dialog"]')].reverse();
  for (const dlg of dialogs) {
    if (dlg.classList?.contains('ag-drawer')) continue;
    if (!isVisibleNode(dlg, doc)) continue;
    const extracted = readRecordFromContainer(dlg, doc, fallback.recordKind);
    if (extracted) {
      return {
        subject: fallback.subject,
        routeLabel: fallback.routeLabel,
        ...extracted,
      };
    }
  }

  const activeRecords = [...doc.querySelectorAll('.tab-panel.active [data-active-record]')];
  for (const node of activeRecords) {
    if (!isVisibleNode(node, doc)) continue;
    const label = cleanLabel(node.getAttribute('data-active-record') || node.textContent);
    if (!label) continue;
    const explicitKind = String(node.getAttribute('data-record-kind') || '').trim().toLowerCase();
    const recordKind = ['book', 'store', 'invoice', 'order'].includes(explicitKind)
      ? explicitKind
      : inferKindFromText(label, fallback.recordKind);
    return {
      subject: fallback.subject,
      routeLabel: fallback.routeLabel,
      recordKind,
      recordLabel: label,
    };
  }

  for (const panel of doc.querySelectorAll('.tab-panel.active')) {
    if (!isVisibleNode(panel, doc)) continue;
    for (const [attr, kind] of [
      ['data-invoice-num', 'invoice'],
      ['data-order-num', 'order'],
      ['data-store-name', 'store'],
    ]) {
      const direct = panel.getAttribute?.(attr);
      if (direct) {
        const cleaned = cleanLabel(direct);
        if (cleaned) return { subject: fallback.subject, routeLabel: fallback.routeLabel, recordKind: kind, recordLabel: cleaned };
      }
      const found = [...(panel.querySelectorAll?.(`[${attr}]`) || [])].find((n) => isVisibleNode(n, doc));
      if (found) {
        const cleaned = cleanLabel(found.getAttribute(attr));
        if (cleaned) return { subject: fallback.subject, routeLabel: fallback.routeLabel, recordKind: kind, recordLabel: cleaned };
      }
    }
  }

  return fallback;
}

export function starterChipsForContext(ctx = {}) {
  const key = `${ctx.activeTab || ''} ${ctx.routeLabel || ''}`.toLowerCase();
  const focus = cleanLabel(ctx.recordLabel || ctx.subject || 'All books');
  const scope = focus && focus !== 'All books' ? ` for ${focus}` : '';

  if (/shipping|\bship/.test(key)) {
    return [
      { label: 'Unmatched postage', prompt: `Check unmatched shipping orders and postage${scope}.` },
      { label: 'Shipping net', prompt: `Summarize shipping net in CAD this month${scope}.` },
      { label: 'Missing receipts', prompt: `Flag postage charges missing receipts${scope}.` },
      { label: 'Delivery threads', prompt: 'Review any recent delivery or carrier alerts.' },
    ];
  }
  if (/consign|store/.test(key)) {
    return [
      { label: 'Quiet stores', prompt: `List quiet consignment stores with no recent activity${scope}.` },
      { label: 'Unbilled sales', prompt: `Check unbilled pending consignment sales${scope}.` },
      { label: 'Overdue invoices', prompt: `Review overdue store invoices${scope}.` },
      { label: 'Shelf diffs', prompt: `Check shelf counts that differ from the ledger${scope}.` },
    ];
  }
  if (/\bpos\b|register/.test(key)) {
    return [
      { label: 'Today’s register', prompt: `Summarize in-person sales recorded today${scope}.` },
      { label: 'Stock check', prompt: `Check available publisher stock for in-person sales${scope}.` },
      { label: 'Fair copies', prompt: `Compare fair and ordinary sales over the last 30 days${scope}.` },
      { label: 'Quick review', prompt: `Spot any open register or sale issues${scope}.` },
    ];
  }
  if (/reconcil|taxcenter|tax centre|payment/.test(key)) {
    return [
      { label: 'Duplicate costs', prompt: `Find duplicate expenses or double charges${scope}.` },
      { label: 'Missing FX rates', prompt: `Check expenses missing currency rates${scope}.` },
      { label: 'Missing proof', prompt: `List expenses missing receipts${scope}.` },
      { label: 'Subscriptions', prompt: 'Check for duplicate recurring subscription charges.' },
    ];
  }
  if (/receipt/.test(key)) {
    return [
      { label: 'Missing receipts', prompt: `List expenses missing receipts${scope}.` },
      { label: 'Shared proof', prompt: 'Check for receipts shared across book and business expenses.' },
      { label: 'Postage proof', prompt: 'Check postage expenses without attached proof.' },
      { label: 'Duplicate imports', prompt: 'Check for duplicate email or local receipt entries.' },
    ];
  }
  if (/opencall|open call|submission/.test(key)) {
    return [
      { label: 'Waiting items', prompt: `Check Open Call items waiting for review${scope}.` },
      { label: 'Author accounts', prompt: `Summarize author net payables waiting${scope}.` },
      { label: 'Follow-ups', prompt: 'List submissions or author notes due for follow-up.' },
      { label: 'Recent updates', prompt: 'Review any scheduled Open Call email updates.' },
    ];
  }
  if (/website|bigcartel|big cartel/.test(key)) {
    return [
      { label: 'Web orders', prompt: `Summarize recent Website and Big Cartel orders${scope}.` },
      { label: 'Repeat buyers', prompt: `Check repeat buyers in linked orders${scope}.` },
      { label: 'Postage match', prompt: `Check orders unmatched to postage labels${scope}.` },
      { label: 'Order issues', prompt: `Flag any open online order checks${scope}.` },
    ];
  }

  return [
    { label: 'Morning triage', prompt: `Review sales, expenses, and open alerts${scope}.` },
    { label: 'Fair stock', prompt: `Check stock levels and fair shortages${scope}.` },
    { label: 'Stores owing', prompt: `Check stores with unpaid balances or overdue invoices${scope}.` },
    { label: 'Missing receipts', prompt: `List expenses missing receipts${scope}.` },
  ];
}

export function renderDrawerHtml(/** @type {{ ctx?: Record<string, any>, chips?: any[], recentStepLedgerHtml?: string, areas?: Record<string, any>, needsHtml?: string, btn?: any, esc?: any }} */ {
  ctx = {},
  chips = [],
  recentStepLedgerHtml = '',
  areas = {},
  needsHtml = '',
  btn,
  esc,
} = {}) {
  const safeEsc = typeof esc === 'function' ? esc : defaultEsc;
  const safeBtn = typeof btn === 'function' ? btn : defaultBtn(safeEsc);
  const pillParts = [ctx.subject || 'All books', ctx.routeLabel || 'today'];
  if (ctx.recordLabel && ctx.recordLabel !== ctx.subject) {
    pillParts.push(ctx.recordLabel);
  }
  const safeChips = (Array.isArray(chips) ? chips : []).slice(0, 4);
  const chipHtml = safeChips
    .map(
      (c) =>
        `<button type="button" class="ag-chip sys-target" data-agent="chip" data-key="${safeEsc(c.prompt)}">${safeEsc(c.label)}</button>`,
    )
    .join('');
  const areaButtons = Object.entries(areas || {})
    .map(([k, v]) => safeBtn('inspect', v, k))
    .join('');

  return `<div class="ag-grab" aria-hidden="true"></div>
    <div class="ag-line"><h2>Assistant</h2>${safeBtn('close', 'Close')}</div>
    <div class="ag-line"><span class="ag-badge ag-badge-muted ag-context-pill">${pillParts.map((p) => safeEsc(p)).join(' · ')}</span></div>
    <div class="ag-card ag-ask">
      <form class="ag-ask-row" id="ag-drawer-ask">
        <input id="ag-request" type="text" enterkeyhint="send" autocomplete="off" aria-label="Ask, or tell me what happened" placeholder="Ask, or tell me what happened">
        <button type="button" class="btn ghost sys-target ag-mic" data-agent="voice" data-key="" aria-label="Speak" title="Speak">${MIC}</button>
        ${safeBtn('ask', 'Ask', '', true)}
      </form>
      <div class="ag-filter-bar" role="group" aria-label="Suggested checks">${chipHtml}<button type="button" class="ag-chip sys-target" data-agent="log" data-key="">Log a sale or expense</button></div>
    </div>
    ${needsHtml}
    <div id="ag-drawer-ledger">${recentStepLedgerHtml || ''}</div>
    <details data-fold="drawer-more"><summary>More checks &amp; drafts</summary>
      <label>Attach receipt image, PDF, or CSV draft<input id="ag-file" type="file" accept="image/*,application/pdf,.csv,text/csv"></label>
      <p>Ask uses your configured AI. Files become local review drafts and are never saved automatically.</p>
      <h3>Local checks</h3><div class="ag-line">${areaButtons}</div>
      <h3>Prepare work</h3><div class="ag-line">${safeBtn('new-expense', 'Log book expense')}${safeBtn('new', 'Plan a fair', 'inventory')}${safeBtn('receipts', 'Receipt photo or PDF')}${safeBtn('bank', 'Bank CSV')}${safeBtn('page', 'Approvals', 'approvals')}${safeBtn('page', 'Goals', 'goals')}</div>
    </details>
    <p>Purchases, refunds, sending and other sensitive actions require review in their original screen.</p>`;
}
