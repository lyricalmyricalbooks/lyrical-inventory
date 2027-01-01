// Drawing the page: its numbers, its piles and the list.
import { readJson } from '../data/device.js';
import { BANK_LOCAL_KEY, matchDraftsToBank } from '../lib/bank-match.js';
import { settledLineIds } from '../lib/bank-sort.js';
import { localDayPlus } from '../lib/calendar-day.js';
import { draw } from '../lib/draw.js';
import { escapeHtml as esc } from '../lib/html.js';
import { RECEIPT_STATUSES } from '../lib/receipt-finder.js';
import { spotCheckAccuracy } from '../lib/receipt-signals.js';
import { renderAccuracy, renderLinkOnly, renderSenderLists, renderSetAside, SET_ASIDE_SHOWN, setAsideEmails } from './receipt-finder-aside.js';
import { announce, client, renderConnection, renderDailySweep, renderGate, renderHealth, staleScanNote } from './receipt-finder-connection.js';
import { money, renderDraft } from './receipt-finder-draft.js';
import { failureGroups, renderFailures, renderProgress, renderReport } from './receipt-finder-progress.js';
import {
  active, emailLabel, finder, labelTried, persist, PILES, RENDER_INTERVAL_MS, runPool, SCAN_CONCURRENCY, statusOf,
  tokenLive,
} from './receipt-finder-state.js';

/** The page before anything is found. */
export function finderPage() {
  return `
    <div class="rf" data-rf data-rf-view="${finder.view}">
    <header class="rf-head">
      <div class="rf-head-text">
        <p class="rf-crumb" data-rf-crumb><button type="button" class="rf-crumb-link" data-rf-view-btn="inbox">Receipts</button> <span aria-hidden="true">›</span> Settings</p>
        <h3 class="rf-title" data-rf-title tabindex="-1">Found in Gmail</h3>
        <p class="rf-statusline"><span class="finder-dot is-ok" data-rf-dot aria-hidden="true"></span><span data-rf-statusline></span></p>
      </div>
      <div class="rf-head-actions">
        <label class="rf-search"><span class="sr-only">Search found receipts</span>
          <svg class="rf-search-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="M20 20l-3.5-3.5"></path></svg>
          <input type="search" class="ledger-filter-input" data-result-search placeholder="Search shop, invoice number or note"></label>
        <button type="button" class="btn rf-settings-btn" data-rf-view-btn="settings" aria-label="Receipt finder settings">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"></path></svg>
          <span class="rf-settings-word">Settings</span></button>
        <button type="button" class="btn finder-stop-btn" data-action="cancel" hidden>Stop</button>
        <button type="button" class="btn gold finder-day-btn" data-action="scan-day">Check yesterday’s mail</button>
      </div>
    </header>
    <div class="finder-conn-bar" data-conn-bar>
      <span class="finder-conn-dot" aria-hidden="true"></span>
      <div class="finder-conn-text">
        <strong class="finder-conn-title" data-conn-title>Gmail</strong>
        <span class="finder-conn-note" data-conn-note></span>
      </div>
      <button type="button" class="btn sm gold finder-conn-btn" data-action="connect">Connect Gmail</button>
    </div>
    <div class="finder-gate finder-next" data-finder-gate hidden></div>
    <div data-finder-alert></div>
    <div class="rf-progress-wrap">
      <div class="finder-progress" data-finder-progress hidden>
        <div class="finder-progress-track"><div class="finder-progress-fill" data-progress-fill style="width:0%"></div></div>
        <span class="finder-progress-text" data-progress-text></span>
      </div>
      <p class="finder-progress-now" data-progress-now aria-live="off"></p>
      <p class="finder-status" data-finder-status role="status" aria-live="polite">${finder.state.lastScan ? esc(staleScanNote()) : 'Check yesterday’s mail, or search a longer period in Settings. Nothing is filed until you approve it.'}</p>
      <div data-finder-report></div>
    </div>
    <div class="rf-inbox" data-rf-inbox>
      <div class="rf-tiles" data-rf-tiles></div>
      <div class="finder-results-head" data-finder-results-head>
        <div class="finder-tabs finder-piles rf-tabs" data-finder-tabs role="group" aria-label="Show receipts by pile"></div>
        <div data-finder-errors></div>
        <div class="finder-listbar" data-finder-listbar>
          <label class="finder-select"><input type="checkbox" data-select-all> Select all ready</label>
          <button type="button" class="btn sm" data-action="retry">Retry pending imports</button>
        </div>
      </div>
      <div class="rf-work" data-rf-work>
        <div class="rf-colhead" aria-hidden="true"><span></span><span>Shop</span><span>Date</span><span class="rf-num">Total</span><span>Why it waits</span><span></span></div>
        <div class="finder-list" data-finder-list></div>
        <div class="rf-pane-empty" data-rf-pane-empty><p>Pick a receipt to see it here.</p></div>
      </div>
      <div class="finder-actionbar" data-finder-actionbar>
        <button type="button" class="btn" data-action="next" hidden>Check the next 25 emails</button>
        <span data-selected-count class="finder-count"></span>
        <button type="button" class="btn gold" data-action="import">File selected</button>
      </div>
    </div>
    <div class="rf-settings" data-rf-settings>
      <p class="rf-settings-lede">Everything that runs on its own, in one place. Nothing here needs looking at day to day.</p>
      <div class="rf-cards">
        <section class="rf-card" aria-labelledby="rf-s-gmail">
          <h4 id="rf-s-gmail">Gmail</h4>
          <div class="rf-line finder-auto"><p>Check Gmail every hour, even with the app closed<br><span class="rf-muted finder-auto-note" data-daily-note>Checking…</span></p>
            <label class="rf-switch"><input type="checkbox" role="switch" data-daily-toggle><span class="sr-only">Check Gmail every hour</span><span class="rf-switch-ui" aria-hidden="true"></span></label></div>
          <div class="rf-line"><p>Receipts behind a “view your receipt” link<br><span class="rf-muted">Downloaded for you. Sign-in pages are left for you below.</span></p></div>
          <div data-finder-links></div>
        </section>
        <section class="rf-card finder-search" aria-labelledby="rf-s-scan">
          <h4 id="rf-s-scan">Search old mail</h4>
          <p class="rf-muted">Pick a period. Mail already read is skipped, so a long period costs nothing extra.</p>
          <div class="finder-period" role="group" aria-label="Search a longer period">
            <button type="button" class="finder-period-btn" data-preset="0" aria-pressed="false">Today</button>
            <button type="button" class="finder-period-btn" data-preset="7" aria-pressed="false">7 days</button>
            <button type="button" class="finder-period-btn" data-preset="30" aria-pressed="true">30 days</button>
            <button type="button" class="finder-period-btn" data-preset="90" aria-pressed="false">3 months</button>
            <button type="button" class="finder-period-btn" data-preset="custom" aria-pressed="false">Pick dates…</button>
          </div>
          <details class="finder-more" data-more-filters>
            <summary>Narrow it down: keyword, sender, exact dates, PDFs only</summary>
            <div class="finder-narrow">
              <label class="finder-query-wrap" for="finder-query">
                <span class="sr-only">Shop, supplier or keyword</span>
                <input type="search" id="finder-query" autocomplete="off" placeholder="Shop, supplier or keyword (blank for every receipt)">
              </label>
              <div class="finder-presets" role="group" aria-label="Only look for">
                <button type="button" class="filter-chip" data-toggle="attachments" aria-pressed="false">Has a PDF or photo</button>
                <button type="button" class="filter-chip" data-toggle="invoices" aria-pressed="false">Invoices and bills</button>
                <button type="button" class="filter-chip" data-toggle="shipping" aria-pressed="false">Shipping costs</button>
              </div>
              <div class="finder-filters">
                <div class="form-group finder-sender"><label for="finder-sender">Only from this sender</label>
                  <input type="text" id="finder-sender" inputmode="email" autocomplete="off" placeholder="supplier@example.com"></div>
                <div class="form-group finder-date-from"><label for="finder-from">From</label>
                  <input type="date" id="finder-from" value="${localDayPlus(-30)}"></div>
                <div class="form-group finder-date-to"><label for="finder-to">Through</label>
                  <input type="date" id="finder-to"></div>
              </div>
              <button type="button" class="btn gold finder-scan-btn" data-action="scan">Find receipts</button>
            </div>
          </details>
        </section>
        <section class="rf-card" aria-labelledby="rf-s-senders">
          <h4 id="rf-s-senders">Senders</h4>
          <p class="rf-muted">The hourly check and your own searches follow these lists.</p>
          <div data-rf-senders></div>
        </section>
        <section class="rf-card finder-health" data-finder-health aria-labelledby="rf-s-health">
          <h4 id="rf-s-health">How well it reads</h4>
          <div class="rf-line"><p class="finder-health-item" data-health-reader></p>
            <button type="button" class="btn sm finder-test-btn" data-action="test-reader">Test the reader</button></div>
          <p class="rf-muted finder-health-item finder-accuracy" data-health-accuracy hidden></p>
        </section>
      </div>
    </div>
    </div>`;
}

export function visibleDrafts() {
  // Sorted so results read newest-first and stay in a stable order however the
  // scan's parallel readers happen to finish.
  const pile = currentPile();
  const statuses = PILES[pile]?.statuses || [pile];
  return finder.state.drafts
    .filter(draft => (pile === 'all' || statuses.includes(statusOf(draft)))
      && `${draft.vendor} ${draft.reference} ${draft.description}`.toLowerCase().includes(finder.resultQuery))
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.id.localeCompare(b.id));
}

export function scheduleRender() {
  if (finder.renderTimer) return;
  finder.renderTimer = setTimeout(() => { finder.renderTimer = 0; render(); }, RENDER_INTERVAL_MS);
}

// Which pile is showing. Until the publisher picks one, open on whatever needs
// them: problems first, then receipts ready to file.
function currentPile(counts = pileCounts()) {
  if (finder.filter !== 'auto') return finder.filter;
  if (counts.needs) return 'needs';
  if (counts.ready) return 'ready';
  return counts.aside ? 'aside' : 'ready';
}

function pileCounts() {
  const counts = { ready: 0, needs: failureGroups().reduce((sum, group) => sum + group.keys.length, 0), aside: setAsideEmails().length, filed: 0 };
  finder.state.drafts.forEach(draft => {
    const status = statusOf(draft);
    const pile = Object.keys(PILES).find(key => PILES[key].statuses.includes(status));
    if (pile) counts[pile]++;
  });
  return counts;
}

function renderPiles(counts, pile) {
  const hints = {
    ready: 'Approve and file them',
    needs: 'Couldn’t be read, or need a check',
    aside: 'Missing a receipt? It will be here',
    filed: 'Already in your expenses',
  };
  return ['needs', 'ready', 'filed', 'aside'].filter(key => key !== 'filed' || counts.filed).map(key => `<button type="button" class="finder-pile tone-${key}${pile === key ? ' active' : ''}${counts[key] ? '' : ' is-zero'}" data-status="${key}" aria-pressed="${pile === key}">
      <span class="finder-pile-top"><span class="finder-pile-name">${PILES[key].label}</span><span class="finder-pile-count">${counts[key]}</span></span>
      <span class="finder-pile-hint">${hints[key]}</span></button>`).join('');
}

function renderAlert(counts) {
  const failed = Object.values(finder.state.scans).filter(scan => scan.error);
  const failures = failed.length;
  const alert = finder.host.querySelector('[data-finder-alert]');
  if (failures) {
    // Naming the reason here is the whole point. Saying only "could not be
    // read" and putting the cause in a collapsed list below the results left
    // the publisher staring at a count with no way to know what to do — and
    // the most common cause, a rejected AI key, is something only they can fix.
    const groups = failureGroups();
    alert.className = 'finder-alert finder-next is-warn';
    // Retrying needs Gmail. Offering the button while disconnected used to
    // answer one click with one "Reconnect Gmail" toast per failed email.
    const canRetry = !finder.busy && tokenLive();
    const subject = failures === 1 ? Object.values(finder.state.scans).find(scan => scan.error)?.subject : '';
    draw(alert, `<span class="finder-next-num" aria-hidden="true">${failures}</span>
      <div class="finder-next-body"><h4>${failures === 1 ? 'One email couldn’t be read.' : `${failures} emails couldn’t be read.`} ${tokenLive() ? 'Try again.' : 'Reconnect Gmail above, then try again.'}</h4>
      <p>${subject ? `“${esc(subject)}” — ` : ''}${groups.length > 1 ? `${groups.length} different reasons, listed under “Needs you” below.` : esc(groups[0].reason)}</p>
      ${finder.state.lastHalt && !finder.busy ? `<p class="finder-alert-note">The last scan also stopped early: ${esc(finder.state.lastHalt)}</p>` : ''}</div>
      <div class="finder-next-actions"><button type="button" class="btn gold sm" data-action="retry-failed" ${canRetry ? '' : 'disabled'} title="${canRetry ? 'Read these emails again' : 'Reconnect Gmail first'}">Try all again</button>
      <button type="button" class="btn sm" data-action="clear-failures" ${finder.busy ? 'disabled' : ''}>Clear these</button></div>`);
  } else if (finder.state.lastHalt && !finder.busy) {
    // Why the last scan stopped early. The status line said it once and was
    // overwritten by the next message; this stays until a scan gets through.
    alert.className = 'finder-alert finder-next is-warn';
    draw(alert, `<span class="finder-next-num" aria-hidden="true">!</span>
      <div class="finder-next-body"><h4>The last scan stopped early.</h4>
      <p>${esc(finder.state.lastHalt)} Nothing was marked as unreadable — the next scan picks up where this one stopped.</p></div>`);
  } else if (counts.queued) {
    // "They finish on their own once you are back online" is only true of a
    // receipt that is waiting for a connection. One that failed for a reason —
    // a missing exchange rate, an upload or storage refusal — never will, and
    // saying otherwise left it sitting in the queue with nobody told why.
    const stuck = finder.state.drafts.filter(draft => draft.status === 'queued' && draft.error);
    alert.className = `finder-alert ${stuck.length ? 'is-warn' : 'is-info'}`;
    draw(alert, stuck.length
      ? `<span class="pill amber">● ${counts.queued} not filed yet</span>
        <p>${stuck.length === 1 ? 'One receipt' : `${stuck.length} receipts`} could not be filed. ${esc(stuck[0].error)}</p>
        <button type="button" class="btn sm" data-action="retry" ${finder.busy || finder.flushing ? 'disabled' : ''}>Try filing again</button>`
      : `<span class="pill amber">● ${counts.queued} waiting</span>
        <p>${counts.queued === 1 ? 'One receipt is' : `${counts.queued} receipts are`} waiting to be filed. They finish on their own once you are back online.</p>`);
  } else {
    alert.className = ''; alert.replaceChildren();
  }
}

// The receipt panel sits beside the list only when there is room for both.
const wide = () => (finder.host?.clientWidth || 0) >= 900;

// The bank check keeps a copy of its charges on this device. Matching the
// waiting receipts against it shows what each was paid with, and how many
// charges still have no receipt at all. Nothing here reaches the network.
function loadBankMatches() {
  let saved = null;
  saved = readJson(`${BANK_LOCAL_KEY}:${finder.uid}`, null);
  const lines = Array.isArray(saved?.lines) ? saved.lines : [];
  if (!lines.length) return null;
  const from = localDayPlus(-90);
  // Transfers, personal charges and business costs already answered on the
  // bank screen need no receipt, so they are not counted as missing one.
  const settled = settledLineIds(saved, lines);
  const result = matchDraftsToBank(lines.filter(line => !settled.has(line.id)), [...(finder.cachedExpenses || finder.deps.expenses()), ...(finder.deps.bookCosts?.() || [])], finder.state.drafts, { links: saved.links || {}, from });
  return { ...result, lines: lines.length };
}

export function setView(next) {
  finder.view = next === 'settings' ? 'settings' : 'inbox';
  const root = finder.host?.querySelector('[data-rf]');
  if (root) root.dataset.rfView = finder.view;
}

function statusLine() {
  if (finder.busy) return 'Reading your mail now…';
  const parts = [];
  if (finder.dailySweep?.enabled) parts.push('Gmail checked every hour');
  else if (tokenLive()) parts.push('Gmail connected');
  else parts.push(finder.state.account ? 'Gmail needs a reconnect' : 'Gmail not connected');
  const when = new Date(finder.state.lastScan);
  if (finder.state.lastScan && Number.isFinite(when.getTime())) parts.push(`last ${when.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`);
  return parts.join(' · ');
}

function tile(label, value, sub, tone = '', action = '') {
  return `<div class="rf-tile${tone ? ` is-${tone}` : ''}"><span class="rf-tile-label">${esc(label)}</span>
    <strong class="rf-tile-value">${esc(String(value))}</strong><span class="rf-tile-sub">${action || esc(sub)}</span></div>`;
}

function sumText(drafts) {
  const byCurrency = new Map();
  drafts.forEach(draft => { if (typeof draft.amount === 'number') byCurrency.set(draft.currency || 'CAD', (byCurrency.get(draft.currency || 'CAD') || 0) + draft.amount); });
  if (!byCurrency.size) return 'nothing yet';
  const [first] = [...byCurrency.entries()].sort((a, b) => b[1] - a[1]);
  return `${money(Math.round(first[1] * 100) / 100, first[0])}${byCurrency.size > 1 ? ` + ${byCurrency.size - 1} more currenc${byCurrency.size === 2 ? 'y' : 'ies'}` : ''}`;
}

function renderView(piles) {
  setView(finder.view);
  const settings = finder.view === 'settings';
  finder.host.querySelector('[data-rf-title]').textContent = settings ? 'Where receipts come from' : 'Found in Gmail';
  finder.host.querySelector('[data-rf-crumb]').hidden = !settings;
  finder.host.querySelector('[data-rf-statusline]').textContent = statusLine();
  finder.host.querySelector('[data-rf-dot]').className = `finder-dot is-${tokenLive() ? 'ok' : finder.state.account ? 'warn' : 'off'}`;
  const settingsButton = finder.host.querySelector('.rf-settings-btn');
  settingsButton.setAttribute('aria-pressed', String(settings));
  settingsButton.querySelector('.rf-settings-word').textContent = settings ? 'Done' : 'Settings';
  settingsButton.setAttribute('aria-label', settings ? 'Done with settings, back to receipts' : 'Receipt finder settings');
  const senders = finder.host.querySelector('[data-rf-senders]');
  draw(senders, renderSenderLists() || '<p class="rf-muted">No senders on either list yet. When you dismiss the same shop a few times, it is offered here.</p>');
  const ready = finder.state.drafts.filter(draft => PILES.ready.statuses.includes(statusOf(draft)));
  const needs = finder.state.drafts.filter(draft => PILES.needs.statuses.includes(statusOf(draft)));
  const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
  const filedNow = finder.state.drafts.filter(draft => statusOf(draft) === 'imported' && (draft.updatedAt || 0) >= monthStart.getTime()).length;
  const score = spotCheckAccuracy(finder.state.drafts);
  const bankTile = finder.bankMatches
    ? tile('No receipt yet', finder.bankMatches.missing.length, '', finder.bankMatches.missing.length ? 'red' : '',
      `<button type="button" class="rf-tile-link" data-rf-bank>${finder.bankMatches.missing.length ? 'See the bank charges' : 'Every charge has one'}</button>`)
    : tile('No receipt yet', '—', '', '', '<button type="button" class="rf-tile-link" data-rf-bank>Add a bank statement</button>');
  draw(finder.host.querySelector('[data-rf-tiles]'), [
    tile('Ready to file', ready.length, sumText(ready)),
    tile('Needs you', piles.needs, needs.length ? sumText(needs) : piles.needs ? 'emails to read again' : 'all clear', piles.needs ? 'amber' : ''),
    bankTile,
    tile('Filed this month', filedNow, score.checked ? `${score.percent}% read right on spot checks` : 'by the finder'),
  ].join(''));
}

export function render() {
  if (!finder.host?.querySelector('[data-finder-list]') || !active()) return;
  if (finder.renderTimer) { clearTimeout(finder.renderTimer); finder.renderTimer = 0; }
  finder.statusCache = new Map(); finder.cachedExpenses = finder.deps.expenses();
  try {
    renderConnection();
    renderGate();
    renderDailySweep();
    renderHealth();
    renderProgress();
    renderReport();
    renderLinkOnly();
    renderAccuracy();
    const counts = Object.fromEntries(RECEIPT_STATUSES.map(status => [status, 0]));
    finder.state.drafts.forEach(draft => { counts.all++; counts[statusOf(draft)]++; });
    renderAlert(counts);
    // One row of status tabs replaces the three big count tiles that used to
    // sit above a second row of chips doing the same filtering. Ready and
    // Needs review are the two piles the publisher works through, so they are
    // always offered; the rest appear only once something is in them.
    const piles = pileCounts();
    const pile = currentPile(piles);
    finder.host.querySelector('[data-finder-results-head]').hidden = !counts.all && !piles.needs && !piles.aside;
    finder.host.querySelector('.finder-listbar [data-action="retry"]').hidden = !counts.queued;
    finder.host.querySelector('[data-finder-listbar]').hidden = pile !== 'ready' && pile !== 'all';
    draw(finder.host.querySelector('[data-finder-tabs]'), renderPiles(piles, pile));
    const drafts = visibleDrafts();
    finder.bankMatches = loadBankMatches();
    renderView(piles);
    const openIds = new Set(Array.from(finder.host.querySelectorAll('details[data-draft][open]'), el => el.dataset.draft));
    // On a wide screen the panel beside the list is never left blank while
    // there is something to look at: it opens the first receipt in the pile.
    if (finder.autoPick && wide() && (pile === 'needs' || pile === 'ready') && drafts.length && !drafts.some(draft => openIds.has(draft.id))) openIds.add(drafts[0].id);
    draw(finder.host.querySelector('[data-finder-list]'), drafts.length
      ? drafts.map(draft => renderDraft(draft, openIds.has(draft.id))).join('')
      : renderEmpty());
    finder.host.querySelector('[data-rf-pane-empty]').hidden = !drafts.length || drafts.some(draft => openIds.has(draft.id));
    finder.host.querySelectorAll('details[data-draft][open]').forEach(syncSheet);
    finder.host.querySelector('[data-rf-work]').classList.toggle('is-empty', !drafts.length);
    draw(finder.host.querySelector('[data-finder-errors]'), pile === 'needs' ? renderFailures() : pile === 'aside' ? renderSetAside() : '');
    if (pile === 'aside') queueMicrotask(() => labelSetAside().catch(() => {}));
    const ready = drafts.filter(draft => statusOf(draft) === 'ready');
    const all = finder.host.querySelector('[data-select-all]');
    all.checked = ready.length > 0 && ready.every(draft => draft.selected);
    all.indeterminate = ready.some(draft => draft.selected) && !all.checked;
    all.disabled = ready.length === 0;
    const selected = finder.state.drafts.filter(draft => draft.selected && statusOf(draft) === 'ready').length;
    finder.host.querySelector('[data-selected-count]').textContent = selected
      ? `${selected} ready to file`
      : counts.ready ? 'Tick the receipts you want to file' : 'Nothing is ready to file yet';
    // The bar only earns its place when there is something to file or more
    // mail to check; with neither it was a disabled button under an empty list.
    finder.host.querySelector('[data-finder-actionbar]').hidden = !counts.ready && !counts.queued && !finder.state.pageToken;
    finder.host.querySelector('[data-action="import"]').disabled = !selected || finder.busy;
    finder.host.querySelector('[data-action="scan"]').disabled = finder.busy;
    finder.host.querySelector('[data-action="test-reader"]').disabled = finder.busy;
    finder.host.querySelectorAll('[data-action="scan-day"]').forEach(button => { button.disabled = finder.busy; });
    finder.host.querySelectorAll('.finder-period [data-preset]').forEach(button => { button.disabled = finder.busy; });
    finder.host.querySelector('[data-action="cancel"]').hidden = !finder.busy;
    finder.host.querySelector('[data-action="next"]').hidden = !finder.state.pageToken;
    finder.host.querySelector('[data-action="next"]').disabled = finder.busy;
  } finally { finder.statusCache = null; finder.cachedExpenses = null; }
}

function renderEmpty() {
  const pile = currentPile();
  if (pile === 'needs' && failureGroups().length) return '';
  if (pile === 'aside' && setAsideEmails().length) return '';
  if (finder.state.drafts.length && pile !== 'all') {
    const words = { ready: ['Nothing to file right now', 'Receipts the finder is sure about land here, ready for one click.'],
      needs: ['Nothing needs you', 'Emails that couldn’t be read, and receipts worth a second look, land here.'],
      aside: ['Nothing set aside', 'Emails the finder decided weren’t receipts land here, so you can read one again.'],
      filed: ['Nothing filed yet', 'Receipts you file appear here.'] }[pile];
    if (words) return `<div class="empty-state"><h4>${words[0]}</h4><p>${words[1]}</p></div>`;
  }
  if (finder.state.drafts.length) {
    return `<div class="empty-state"><div class="e-icon" aria-hidden="true">🔍</div><h4>Nothing matches this view</h4>
      <p>Choose All, or clear the search box, to see your other receipts again.</p>
      <button type="button" class="btn" data-action="show-all">Show all receipts</button></div>`;
  }
  // A scan whose emails were all already filed, dismissed or not receipts
  // found plenty, just nothing new. Saying "no receipts in that period" next to
  // a report listing them read as the finder being broken.
  if (finder.state.lastScan && finder.state.lastReport?.rows?.some(row => row.key?.startsWith(finder.state.account + ':'))) {
    return `<div class="empty-state"><h4>Nothing new to file</h4>
      <p>The last scan didn’t turn up any new receipts. “What this scan did” above shows what happened to each email it checked.</p></div>`;
  }
  if (finder.state.lastScan) {
    return `<div class="empty-state"><div class="e-icon" aria-hidden="true">📭</div><h4>No receipts in that period</h4>
      <p>That search found no invoices or receipts. Try a longer period, or clear the keyword box to search more widely.</p>
      <button type="button" class="btn gold" data-preset="90">Widen to 3 months</button></div>`;
  }
  return `<div class="empty-state"><div class="e-icon" aria-hidden="true">🧾</div><h4>Your receipts will appear here</h4>
    <p>Invoices and receipts from your mail, even inside PDFs and photos.</p>
    <button type="button" class="btn gold" data-action="scan-day">Scan yesterday</button></div>`;
}

export function markPeriod(preset) {
  finder.host.querySelectorAll('.finder-period [data-preset]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.preset === preset));
  });
}

// Opening a receipt fills the panel; closing the open one on purpose stops the
// panel from picking another until the pile changes.
// On a phone the open receipt covers the screen. The panel it sits in is a
// size container, which would trap a fixed sheet inside it, so the receipt is
// raised to the top layer as a popover instead, and lowered when it closes.
export function syncSheet(row) {
  const sheet = row.querySelector(':scope > .finder-review');
  if (!sheet?.showPopover) return;
  const raised = sheet.matches(':popover-open');
  if (row.open && !wide() && (finder.host?.clientWidth || 0) < 640) { if (!raised) sheet.showPopover(); }
  else if (raised) sheet.hidePopover();
}

// Takes set-aside emails off the list. The scan record stays, marked cleared,
// so the email still counts as checked and is never paid for again.
export async function clearSetAside(keys) {
  let changed = 0;
  for (const key of keys) {
    const scan = finder.state.scans[key];
    if (scan?.done && !scan.cleared) { finder.state.scans[key] = { ...scan, cleared: true }; changed++; }
  }
  if (!changed) return;
  await persist(); render();
  announce(changed === 1 ? 'Removed from the list.' : `${changed} emails removed from the list.`);
}

async function labelSetAside() {
  if (finder.labelling || finder.busy || !tokenLive() || !active()) return;
  const owner = finder.uid, account = finder.state.account;
  const keys = setAsideEmails().slice(-SET_ASIDE_SHOWN).filter(row => !row.subject && !labelTried.has(row.key)).map(row => row.key);
  if (!keys.length) return;
  finder.labelling = true;
  keys.forEach(key => labelTried.add(key));
  let changed = 0;
  try {
    await runPool(keys, SCAN_CONCURRENCY, async key => {
      if (!tokenLive() || owner !== finder.uid || account !== finder.state.account) return;
      try {
        const email = await client.headers(key.slice(account.length + 1), account);
        const scan = finder.state.scans[key];
        if (scan && !scan.subject && owner === finder.uid) { Object.assign(scan, emailLabel(email)); changed++; }
      } catch { /* a missing or deleted email keeps its plain row */ }
    });
    if (changed && active() && owner === finder.uid) { await persist(); render(); }
  } finally { finder.labelling = false; }
}
