import { escapeHtml } from '../../lib/html.js';
import { emptyStateHtml, statusBadge } from '../ui-primitives.js';

const SECTION_LABELS = {
  sales: 'Sales',
  pos: 'In-person POS',
  fairs: 'Fairs',
  stripe: 'Stripe',
  website: 'Website',
  bigCartel: 'Big Cartel',
  subscriptions: 'Subscriptions',
  customers: 'Customers',
  authors: 'Authors',
  stores: 'Stores & invoices',
  tax: 'Tax & receipts',
  submissions: 'Submissions',
  openCall: 'Open Call',
  backups: 'Backups',
  sync: 'Sync health',
};

const TRACE_FIELDS = [
  ['grossSales', 'Gross sales'],
  ['discounts', 'Discounts'],
  ['returns', 'Returns'],
  ['netSales', 'Net sales'],
  ['printCosts', 'Print costs'],
  ['fees', 'Fees'],
  ['postage', 'Postage'],
  ['otherExpenses', 'Other expenses'],
  ['royalties', 'Royalties'],
  ['netProfit', 'Net profit'],
  ['taxCollected', 'Tax collected'],
  ['taxPaid', 'Tax paid'],
  ['netTax', 'Net tax'],
  ['outstandingReceivables', 'Outstanding receivables'],
  ['outstandingPayables', 'Outstanding payables'],
  ['authorHeldPublisherCut', 'Author-held publisher cut'],
];

function makeEsc(esc) {
  const fn = typeof esc === 'function' ? esc : escapeHtml;
  return (value) => fn(String(value ?? ''));
}

function formatMoney(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 'Unknown';
  const abs = Math.abs(num).toLocaleString('en-CA', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${num < 0 ? '-' : ''}${abs}`;
}

function humanizeSection(key) {
  if (SECTION_LABELS[key]) return SECTION_LABELS[key];
  const spaced = String(key ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : 'Section';
}

function formatEvidenceItem(item) {
  if (typeof item === 'string') return item;
  if (!item || typeof item !== 'object') return '';
  const text = item.reason || item.message || item.summary || item.detail || item.id || '';
  return item.sourceId && text && !text.includes(item.sourceId) ? `${text} (${item.sourceId})` : String(text);
}

function renderSourceFold(sources, safeEsc, foldKey, label = 'Sources') {
  const list = Array.isArray(sources) ? sources.filter((s) => s != null && String(s).trim() !== '') : [];
  if (!list.length) return '';
  return `<details class="ag-ledger" data-fold="${safeEsc(foldKey)}"><summary>${safeEsc(label)} (${list.length})</summary><div class="ag-ledger-row"><span class="ag-ledger-note">${safeEsc(list.join(', '))}</span></div></details>`;
}

function renderMissingEvidenceList(items, safeEsc) {
  const list = (Array.isArray(items) ? items : []).map(formatEvidenceItem).filter(Boolean);
  if (!list.length) return '';
  return `<ul>${list.map((text) => `<li>${statusBadge('unknown', 'Missing evidence')} ${safeEsc(text)}</li>`).join('')}</ul>`;
}

export function renderMonthEndPanel(review, { esc = escapeHtml, btn } = {}) {
  if (!review || typeof review !== 'object') {
    return emptyStateHtml(
      'Month-end review unavailable',
      'Run the review after current shop records finish loading.',
    );
  }
  const safeEsc = makeEsc(esc);
  const safeBtn =
    typeof btn === 'function'
      ? btn
      : (action, label, id = '', primary = false) =>
          `<button type="button" class="btn sys-target ${primary ? 'gold' : 'ghost'}" data-agent="${safeEsc(action)}" data-key="${safeEsc(id)}">${safeEsc(label)}</button>`;
  const conflicts = Array.isArray(review.conflicts) ? review.conflicts : [];
  const fx = review.fx || {};
  const unconverted = Array.isArray(fx.unconverted) ? fx.unconverted : [];
  const unconvertedCurrencies = new Set(
    unconverted.map((item) => String(item?.from || item?.currency || '').trim()).filter(Boolean),
  );

  let headlineBadge;
  if (conflicts.length > 0) {
    headlineBadge = statusBadge('blocked', `${conflicts.length} conflict${conflicts.length === 1 ? '' : 's'}`);
  } else if (fx.status === 'incomplete-missing-rates') {
    headlineBadge = statusBadge('unknown', 'Incomplete FX rates');
  } else if (fx.status === 'complete') {
    headlineBadge = statusBadge('verified', 'Complete');
  } else {
    headlineBadge = statusBadge('unknown', 'Needs review');
  }

  const conflictsHtml = conflicts.length
    ? `<div class="ag-card">
        <div class="ag-line"><h3>Conflicts to resolve</h3>${statusBadge('blocked', `${conflicts.length} conflict${conflicts.length === 1 ? '' : 's'}`)}</div>
        <ul>${conflicts
          .map((item) => {
            if (typeof item === 'string') return `<li>${safeEsc(item)}</li>`;
            const text = item?.reason || item?.message || item?.summary || item?.detail || item?.id || 'Conflict detected';
            const srcList = Array.isArray(item?.sources)
              ? item.sources.filter((s) => s != null && String(s).trim() !== '')
              : [];
            const src = item?.sourceId ? ` (${item.sourceId})` : srcList.length ? ` (${srcList.join(', ')})` : '';
            return `<li>${safeEsc(text + src)}</li>`;
          })
          .join('')}</ul>
      </div>`
    : '';

  const fxNoticeHtml =
    unconverted.length > 0 || fx.status === 'incomplete-missing-rates'
      ? `<div class="ag-card">
          <div class="ag-line"><h3>FX separation</h3>${statusBadge('unknown', 'Missing historical FX rate')}</div>
          <p>Currencies kept separate — no combined total shown until historical FX rates are supplied for every foreign-currency record.</p>
          ${unconverted.length ? `<ul>${unconverted.map((item) => `<li>${safeEsc(item?.from || item?.currency || 'Foreign')} ${safeEsc(item?.sourceId || '')}${item?.date ? ` · ${safeEsc(item.date)}` : ''}</li>`).join('')}</ul>` : ''}
        </div>`
      : fx.status === 'complete' &&
          fx.consolidatedBaseTotal !== null &&
          fx.consolidatedBaseTotal !== undefined &&
          fx.consolidatedBaseTotal !== '' &&
          Number.isFinite(Number(fx.consolidatedBaseTotal))
        ? `<div class="ag-stat"><span>Consolidated ${safeEsc(fx.baseCurrency || review.baseCurrency || 'CAD')} total (gross sales)</span><strong>${safeEsc(fx.baseCurrency || review.baseCurrency || 'CAD')} ${safeEsc(formatMoney(fx.consolidatedBaseTotal))}</strong></div>`
        : '';

  const traceEntries = Object.entries(review.profitTrace || {}).filter(([, t]) => t && typeof t === 'object');
  const tracesHtml = traceEntries.length
    ? traceEntries
        .map(([cur, trace]) => {
          const isUnconverted = unconvertedCurrencies.has(cur);
          const traceBadge =
            trace.status === 'complete'
              ? statusBadge('verified', 'Complete')
              : statusBadge('unknown', 'Unknown values');
          const fxBadge = isUnconverted ? statusBadge('unknown', 'Missing historical FX rate') : '';
          const rows = TRACE_FIELDS.filter(([key]) => Object.prototype.hasOwnProperty.call(trace, key) && trace[key] !== undefined)
            .map(([key, label]) => {
              const val = trace[key];
              const display = val === null ? 'Unknown' : `${cur} ${formatMoney(val)}`;
              return `<div class="ag-stat"><span>${safeEsc(label)}</span><strong>${safeEsc(display)}</strong></div>`;
            })
            .join('');
          return `<article class="ag-card" data-me-currency="${safeEsc(cur)}">
            <div class="ag-line"><h3>${safeEsc(cur)} profit trace</h3>${traceBadge}${fxBadge}</div>
            ${rows}
            ${renderMissingEvidenceList(trace.missingEvidence, safeEsc)}
            ${renderSourceFold(trace.sources, safeEsc, `me-src-${cur}`, 'Source records')}
          </article>`;
        })
        .join('')
    : emptyStateHtml('No currency activity', 'No dated sales, expenses, or invoices were recorded for this month.');

  const sectionEntries = Object.entries(review.sections || {}).filter(([, sec]) => sec && typeof sec === 'object');
  const renderedAreas = new Set(sectionEntries.map(([key]) => key));
  const renderedMissingIds = new Set();
  for (const [, sec] of sectionEntries) {
    for (const item of Array.isArray(sec.missingEvidence) ? sec.missingEvidence : []) {
      if (item && typeof item === 'object') {
        if (item.id) renderedMissingIds.add(String(item.id));
        if (item.area) renderedAreas.add(String(item.area));
      }
    }
  }
  const unsectionedMissing = (Array.isArray(review.missingEvidence) ? review.missingEvidence : []).filter((item) => {
    if (!item) return false;
    if (typeof item === 'object') {
      if (item.id && renderedMissingIds.has(String(item.id))) return false;
      if (item.area && renderedAreas.has(String(item.area))) return false;
    }
    return true;
  });
  const unresolvedGapsHtml = unsectionedMissing.length
    ? `<div class="ag-card" data-me-unresolved-gaps>
        <div class="ag-line"><h3>Unresolved data gaps</h3>${statusBadge('unknown', `${unsectionedMissing.length} gap${unsectionedMissing.length === 1 ? '' : 's'}`)}</div>
        ${renderMissingEvidenceList(unsectionedMissing, safeEsc)}
      </div>`
    : '';
  const sectionsHtml = sectionEntries.length
    ? `<div class="ag-fields">${sectionEntries
        .map(([key, sec]) => {
          const missing = Array.isArray(sec.missingEvidence) ? sec.missingEvidence : [];
          const missingBadge = missing.length
            ? statusBadge('unknown', `${missing.length} evidence gap${missing.length === 1 ? '' : 's'}`)
            : '';
          return `<article class="ag-card" data-me-section="${safeEsc(key)}">
            <div class="ag-line"><h3>${safeEsc(humanizeSection(key))}</h3>${missingBadge}</div>
            ${sec.conclusion ? `<p>${safeEsc(sec.conclusion)}</p>` : ''}
            ${renderMissingEvidenceList(missing, safeEsc)}
            ${renderSourceFold(sec.sources, safeEsc, `me-sec-${key}`, 'Sources')}
          </article>`;
        })
        .join('')}</div>`
    : '';

  const title = review.month ? `Month-end review · ${review.month}` : 'Month-end review';
  const totalSources = Array.isArray(review.sources) ? review.sources.length : 0;

  return `<section class="ag-card" aria-label="${safeEsc(title)}" data-ag-panel="month-end">
    <div class="ag-line"><h3>${safeEsc(title)}</h3>${headlineBadge}${safeBtn('close-month-end', 'Dismiss')}</div>
    ${review.conclusion ? `<p>${safeEsc(review.conclusion)}</p>` : ''}
    ${fxNoticeHtml}
    ${conflictsHtml}
    ${unresolvedGapsHtml}
    <h3>Profit trace by currency</h3>
    ${tracesHtml}
    ${sectionsHtml ? `<h3>Section summaries</h3>${sectionsHtml}` : ''}
    ${renderSourceFold(review.sources, safeEsc, 'me-all-sources', `All review sources (${totalSources})`)}
  </section>`;
}

export async function loadAndRenderMonthEndPanel({
  context = {},
  runReviewFn = null,
  month = '',
  session = undefined,
  expectedPublisherUid = '',
  esc = escapeHtml,
} = {}) {
  const ctx = context || {};
  const input = ctx.input || {};
  const reviewMonth = month || (typeof ctx.today === 'string' ? ctx.today.slice(0, 7) : '');
  const openCall = Array.isArray(input.openCall)
    ? input.openCall.map((c) => ({
        id: c?.bookId || c?.id || '',
        title: c?.bookTitle || c?.title || '',
        waiting: Number(c?.waiting) || 0,
      }))
    : null;
  const syncInput = input.sync;
  const sync = syncInput
    ? {
        online: Boolean(syncInput.online),
        sheetsConnected: Boolean(input.sheets?.connected ?? syncInput.sheetsConnected),
        pendingCount: Number(syncInput.pending ?? syncInput.pendingCount) || 0,
        failedCount:
          typeof syncInput.failed === 'boolean'
            ? syncInput.failed
              ? 1
              : 0
            : Number(syncInput.failed ?? syncInput.failedCount) || 0,
        conflictCount: Number(syncInput.conflictCount) || 0,
        lastSuccessAt: syncInput.lastSuccessAt || null,
      }
    : null;

  const args = {
    month: reviewMonth,
    books: ctx.books || {},
    states: ctx.states || {},
    taxCenter: input.taxCenter || {},
    stripe: null,
    website: null,
    bigCartel: null,
    subscriptions: null,
    customers: null,
    submissions: null,
    openCall,
    sync,
    backups: null,
    fxRates: [],
    baseCurrency: ctx.baseCurrency || 'CAD',
    ...(session !== undefined ? { session } : {}),
    ...(expectedPublisherUid ? { expectedPublisherUid } : {}),
  };

  const runner =
    typeof runReviewFn === 'function'
      ? runReviewFn
      : (await import('../month-end-review.js')).runMonthEndReview;
  const review = await runner(args);
  return renderMonthEndPanel(review, { esc });
}
