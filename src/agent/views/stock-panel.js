// The stock plan: how long the copies last, and the print runs being followed.
import { escapeHtml } from '../../lib/html.js';
import { emptyStateHtml, statusBadge } from '../ui-primitives.js';

const CASE_STATUS_MAP = {
  closed: 'done',
  delivery_slipped: 'postponed',
  pickup_promised: 'waiting',
};

const CASE_WORDS = {
  open: 'Open',
  closed: 'Closed',
  delivery_slipped: 'Delivery slipped',
  pickup_promised: 'Pickup promised',
};
const caseWords = (status) => CASE_WORDS[String(status || 'open').toLowerCase()] || 'Open';
/** "Dec 5, 2026" for a saved time; whatever was written when it isn't one. */
const caseDay = (at) => {
  const d = new Date(at || NaN);
  return Number.isNaN(d.getTime()) ? String(at || '') : d.toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' });
};

const SCENARIO_LABELS = {
  typical: 'Typical',
  seasonal: 'Seasonal',
  event: 'Event',
};

const SOURCE_GROUP_LABELS = {
  publisherOnHand: 'Publisher on hand',
  authorHeld: 'Author-held',
  ordinarySales: 'Ordinary sales',
  fairSales: 'Fair sales',
  commitments: 'Commitments',
  incoming: 'Confirmed incoming',
  stores: 'Store ledger',
};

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

function statRow(safeEsc, label, value) {
  return `<div class="ag-stat"><span>${safeEsc(label)}</span><strong>${safeEsc(value)}</strong></div>`;
}

function renderCurrencyCosts(costMap, safeEsc, suggestedQty = 0) {
  const entries = Object.entries(costMap || {})
    .filter(([, amount]) => Number.isFinite(Number(amount)) && Number(amount) > 0)
    .sort(([a], [b]) => a.localeCompare(b));
  if (!entries.length) {
    return statRow(
      safeEsc,
      'Estimated landed cost',
      Number(suggestedQty) > 0 ? 'Add unit print cost to estimate' : 'No reprint needed',
    );
  }
  return entries
    .map(([cur, amount]) => statRow(safeEsc, cur, `${cur} ${formatMoney(amount)}`))
    .join('');
}

function renderSources(sources, safeEsc) {
  const groups = Object.entries(sources || {}).filter(([, list]) => Array.isArray(list) && list.length > 0);
  if (!groups.length) return '';
  const totalCount = groups.reduce((n, [, list]) => n + list.length, 0);
  const rows = groups
    .map(([group, list]) => {
      const ids = list
        .map((item) => {
          if (item && typeof item === 'object') {
            const label = item.id || item.date || item.kind || '';
            return item.kind && item.id ? `${item.kind}:${item.id}` : String(label);
          }
          return String(item ?? '');
        })
        .filter(Boolean);
      const label = SOURCE_GROUP_LABELS[group] || group;
      return `<div class="ag-ledger-row"><span class="ag-ledger-name">${safeEsc(label)}</span><span class="ag-ledger-dur">${list.length}</span>${ids.length ? `<span class="ag-ledger-note">${safeEsc(ids.join(', '))}</span>` : ''}</div>`;
    })
    .join('');
  return `<details class="ag-ledger" data-fold="stock-sources"><summary>Source references (${totalCount})</summary>${rows}</details>`;
}

function renderReplay(replay, safeEsc) {
  if (!replay || !replay.projection || !replay.legacyThreshold) return '';
  const proj = replay.projection;
  const legacy = replay.legacyThreshold;
  const avgText = (val) => (val == null || !Number.isFinite(Number(val)) ? '—' : `${val} d`);
  const results = Array.isArray(replay.results) ? replay.results : [];
  const detailRows = results.length
    ? `<details class="ag-ledger" data-fold="stock-replay-details"><summary>Fair-by-fair replay (${results.length})</summary>${results
        .map(
          (r) =>
            `<div class="ag-ledger-row"><span class="ag-ledger-name">${safeEsc(r.fairId || 'Fair')}</span><span class="ag-ledger-dur">${safeEsc(r.decisionDate || '')} → ${safeEsc(r.eventDate || '')}</span><span class="ag-ledger-note">${r.actualShortage ? 'Actual shortage' : 'Enough stock'} · Projection ${r.projWarned ? 'warned' : 'clear'} · Threshold ${r.legacyWarned ? 'warned' : 'clear'}</span></div>`,
        )
        .join('')}</details>`
    : '';

  return `<div class="ag-card">
    <h3>Past fair replay</h3>
    <div class="ag-table-scroll">
    <table class="ag-replay-table">
      <thead>
        <tr><th scope="col">Metric</th><th scope="col">Projection</th><th scope="col">Legacy threshold</th></tr>
      </thead>
      <tbody>
        <tr><th scope="row">Missed shortages</th><td>${safeEsc(proj.missedShortages ?? 0)}</td><td>${safeEsc(legacy.missedShortages ?? 0)}</td></tr>
        <tr><th scope="row">False warnings</th><td>${safeEsc(proj.falseWarnings ?? 0)}</td><td>${safeEsc(legacy.falseWarnings ?? 0)}</td></tr>
        <tr><th scope="row">Avg advance warning</th><td>${safeEsc(avgText(proj.avgAdvanceWarningDays))}</td><td>${safeEsc(avgText(legacy.avgAdvanceWarningDays))}</td></tr>
      </tbody>
    </table>
    </div>
    ${detailRows}
  </div>`;
}

export function renderStockPlanPanel(/** @type {{ projection?: any, replay?: any, stockCase?: any, bookTitle?: string, currency?: string, bookOptions?: any[], selectedBookId?: string, caseNotice?: string, ready?: boolean, esc?: any }} */ {
  projection,
  replay = null,
  stockCase = null,
  bookTitle = '',
  currency = '',
  bookOptions = [],
  selectedBookId = '',
  caseNotice = '',
  ready = true,
  esc = escapeHtml,
} = {}) {
  const safeEsc = makeEsc(esc);
  const validOptions = Array.isArray(bookOptions)
    ? bookOptions.filter((b) => b && b.id)
    : [];
  const bookSwitcherHtml =
    validOptions.length > 1
      ? `<div class="ag-line"><label>Title<select id="ag-stock-book" name="stockBook">${validOptions
          .map(
            (b) =>
              `<option value="${safeEsc(b.id)}"${String(b.id) === String(selectedBookId) ? ' selected' : ''}>${safeEsc(b.title || b.id)}</option>`,
          )
          .join('')}</select></label></div>`
      : '';
  if (!projection || projection.unavailable) {
    return (
      bookSwitcherHtml +
      emptyStateHtml(
        'Stock plan unavailable',
        'Open a book with current inventory records to compare pack, retrieval, and reprint options.',
      )
    );
  }
  const pub = projection.locations?.publisher || {};
  const stores = Array.isArray(projection.locations?.stores) ? projection.locations.stores : [];
  const incoming = projection.locations?.incoming || {};
  const storeShelfTotal = stores.reduce((sum, st) => sum + (Number(st?.shelf) || 0), 0);
  const discrepancyStores = stores.filter((st) => Number(st?.discrepancy) !== 0);
  const availableToday = pub.availableToPackToday ?? projection.availableToPackToday ?? 0;
  const authorHeld = pub.authorHeld ?? 0;
  const incomingQty = incoming.confirmedArrivingInHorizon ?? 0;
  const incomingLabel = incoming.nextArrivalDate
    ? `${incomingQty} · next ${incoming.nextArrivalDate}`
    : `${incomingQty}`;

  const badges = [];
  if (projection.conflict) {
    badges.push(statusBadge('blocked', 'Conflict — recount before packing'));
  }
  if (projection.uncertain) {
    badges.push(statusBadge('unknown', 'Sparse history'));
  }
  if (stockCase?.caseId) {
    const rawStatus = String(stockCase.status || 'open');
    const kind = CASE_STATUS_MAP[rawStatus.toLowerCase()] || 'open';
    badges.push(statusBadge(kind, `Follow-up: ${caseWords(rawStatus).toLowerCase()}`));
  }

  const displayTitle = bookTitle ? `Stock plan · ${bookTitle}` : 'Stock plan';
  const displayCurrency = currency || projection.currency || '';
  const metaParts = [];
  if (projection.asOf) metaParts.push(`As of ${projection.asOf}`);
  if (displayCurrency) metaParts.push(`Book currency ${displayCurrency}`);

  const questions = Array.isArray(projection.uncertaintyQuestions) ? projection.uncertaintyQuestions : [];
  const { uncertaintyHtml, scenariosHtml, optionsHtml } = scenarioPieces(projection, safeEsc, questions);

  const discrepancyNote = discrepancyStores.length
    ? `<p>Shelf count differs from the ledger at ${safeEsc(discrepancyStores.map((st) => st.name || st.id).join(', '))}. Discrepant stores are excluded from retrieval until recounted.</p>`
    : '';

  const caseBookId = String(selectedBookId || projection.bookId || '');
  const caseHistory = Array.isArray(stockCase?.history) ? stockCase.history.slice(-5) : [];
  const disabledAttr = ready ? '' : ' disabled';
  const caseBtn = (evType, label) =>
    `<button type="button" class="btn sys-target ghost" data-agent="stock-case-event" data-key="${safeEsc(`${evType}:${caseBookId}`)}"${disabledAttr}>${safeEsc(label)}</button>`;
  const caseHtml = caseBookId
    ? `<div class="ag-card" data-stock-case="${safeEsc(stockCase?.caseId || '')}">
        <div class="ag-line"><h3>Stock follow-up</h3>${
          stockCase?.caseId
            ? statusBadge(
                CASE_STATUS_MAP[String(stockCase.status || 'open').toLowerCase()] || 'open',
                caseWords(stockCase.status),
              )
            : statusBadge('open', 'Nothing open')
        }</div>
        ${stockCase?.openedAt ? `<p>Opened ${safeEsc(caseDay(stockCase.openedAt))}${stockCase.closedAt ? ` · Closed ${safeEsc(caseDay(stockCase.closedAt))}` : ''}</p>` : ''}
        ${caseNotice ? `<p role="status">${safeEsc(caseNotice)}</p>` : ''}
        ${
          caseHistory.length
            ? `<details class="ag-ledger" data-fold="stock-case-history"><summary>What happened (${caseHistory.length})</summary>${caseHistory
                .map(
                  (h) =>
                    `<div class="ag-ledger-row"><span class="ag-ledger-name">${safeEsc(CASE_WORDS[h.type] || 'Update')}</span><span class="ag-ledger-note">${safeEsc(h.note || '')}</span><span class="ag-ledger-dur">${safeEsc(caseDay(h.at))}</span></div>`,
                )
                .join('')}</details>`
            : ''
        }
        <div class="ag-line">${caseBtn('pickup_promised', 'Promise pickup')}${caseBtn('delivery_slipped', 'Delivery slipped')}${caseBtn('close', 'Verify count & close')}</div>
      </div>`
    : '';

  return `<section class="ag-card" aria-label="${safeEsc(displayTitle)}" data-ag-panel="stock-plan">
    <div class="ag-line"><h3>${safeEsc(displayTitle)}</h3>${badges.join('')}</div>
    ${bookSwitcherHtml}
    ${metaParts.length ? `<p>${safeEsc(metaParts.join(' · '))}</p>` : ''}
    ${statRow(safeEsc, 'Publisher available to pack today', availableToday)}
    ${statRow(safeEsc, 'Author-held copies (kept separate)', authorHeld)}
    ${statRow(safeEsc, 'Store shelves', `${storeShelfTotal} across ${stores.length} store${stores.length === 1 ? '' : 's'}`)}
    ${statRow(safeEsc, 'Confirmed incoming (expected arrivals — not packable today)', incomingLabel)}
    ${discrepancyNote}
    ${caseHtml}
    ${uncertaintyHtml}
    ${scenariosHtml}
    ${optionsHtml}
    ${renderReplay(replay, safeEsc)}
    ${renderSources(projection.sources, safeEsc)}
  </section>`;
}

/** How sure the forecast is, the three forecasts, and what could be done. */
function scenarioPieces(projection, safeEsc, questions) {
  const uncertaintyHtml =
    projection.uncertain || projection.demandRange || questions.length
      ? `<div class="ag-card">
          <h3>Planning notes</h3>
          ${
            projection.demandRange &&
            Number.isFinite(Number(projection.demandRange.low)) &&
            Number.isFinite(Number(projection.demandRange.high))
              ? statRow(safeEsc, 'Estimated demand range', `${projection.demandRange.low}–${projection.demandRange.high} copies`)
              : ''
          }
          ${questions.length ? `<ul>${questions.map((q) => `<li>${safeEsc(q)}</li>`).join('')}</ul>` : ''}
        </div>`
      : '';

  const scenarioEntries = Object.entries(projection.scenarios || {}).filter(([, sc]) => sc && typeof sc === 'object');
  const scenariosHtml = scenarioEntries.length
    ? `<div class="ag-card">
        <h3>Scenario comparison</h3>
        <div class="ag-table-scroll">
        <table>
          <thead>
            <tr><th scope="col">Scenario</th><th scope="col">Projected demand</th><th scope="col">Shortage</th><th scope="col">Suggested run</th><th scope="col">Depletion</th></tr>
          </thead>
          <tbody>
            ${scenarioEntries
              .map(([key, sc]) => {
                const demandText = sc.projectedDemand == null ? 'Unknown' : String(sc.projectedDemand);
                const depletionText = sc.likelyDepletionDate || '—';
                return `<tr><th scope="row">${safeEsc(SCENARIO_LABELS[key] || key)}</th><td>${safeEsc(demandText)}</td><td>${safeEsc(sc.shortage ?? 0)}</td><td>${safeEsc(sc.suggestedQty ?? 0)}</td><td>${safeEsc(depletionText)}</td></tr>`;
              })
              .join('')}
          </tbody>
        </table>
        </div>
      </div>`
    : '';

  const reduceOpt = projection.options?.reducePack || {};
  const retrieveOpt = projection.options?.retrieveCopies || {};
  const reprintOpt = projection.options?.orderReprint || {};
  const retrieveStores = Array.isArray(retrieveOpt.stores) ? retrieveOpt.stores : [];

  const optionsHtml = `<div class="ag-fields">
    <article class="ag-card">
      <h3>Reduce pack</h3>
      ${statRow(safeEsc, 'Pack today', reduceOpt.packQty ?? 0)}
      ${statRow(safeEsc, 'Shortfall', reduceOpt.shortfall ?? 0)}
      ${reduceOpt.note ? `<p>${safeEsc(reduceOpt.note)}</p>` : ''}
    </article>
    <article class="ag-card">
      <h3>Retrieve copies</h3>
      ${statRow(safeEsc, 'Retrievable copies', retrieveOpt.retrievableCopies ?? 0)}
      ${statRow(safeEsc, 'Remaining shortfall', retrieveOpt.remainingShortfall ?? 0)}
      ${
        retrieveStores.length
          ? `<ul>${retrieveStores.map((st) => `<li>${safeEsc(st.name || st.id)} (${safeEsc(st.qty ?? 0)})</li>`).join('')}</ul>`
          : '<p>No quiet stores eligible for retrieval.</p>'
      }
      ${retrieveOpt.note ? `<p>${safeEsc(retrieveOpt.note)}</p>` : ''}
    </article>
    <article class="ag-card">
      <h3>Order reprint</h3>
      ${statRow(safeEsc, 'Suggested qty', reprintOpt.suggestedQty ?? 0)}
      ${statRow(safeEsc, 'Minimum run', reprintOpt.minimumRun ?? projection.minimumRun ?? 0)}
      ${renderCurrencyCosts(reprintOpt.landedCostByCurrency, safeEsc, reprintOpt.suggestedQty)}
      ${statRow(safeEsc, 'Last order date', reprintOpt.lastOrderDate || projection.lastOrderDate || 'Not set')}
      ${reprintOpt.note ? `<p>${safeEsc(reprintOpt.note)}</p>` : ''}
    </article>
  </div>`;
  return { uncertaintyHtml, scenariosHtml, optionsHtml };
}
