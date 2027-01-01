// Settings › Cloud costs: what Google charges for each of the owner's projects. The website reads Google's billing
// export each morning and writes one summary (websiteLink/cloudCosts, "Cloud costs" in docs/website-link.md); this screen
// only reads it. The drawing rules are in src/lib/cloud-costs.js.
import '../styles/pages/cloud-costs.css';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { registerActions } from '../lib/actions.js';
import { costsView, costsRowStatus } from '../lib/cloud-costs.js';
import { cloud } from '../data/cloud.js';

let summary = null;
let loaded = false;
let chosenMonth = '';

/** The chip for Settings › All settings (last month's total once known). */
function cloudCostsRow() {
  return loaded ? costsRowStatus(summary) : { status: 'Open', tone: 'plain' };
}

let pending;
let lastRead = 0;
function load() {
  if (window.IS_PUBLISHER && summary?.status === 'ok' && Date.now() - lastRead < 60000) return Promise.resolve(true);
  pending ??= readSummary().finally(() => { pending = null; });
  return pending;
}

async function readSummary() {
  try {
    summary = typeof cloud.readCloudCosts === 'function' ? await cloud.readCloudCosts() : null;
    lastRead = Date.now();
    loaded = true;
    return true;
  } catch {
    if (summary) summary = { ...summary, status: 'offline' };
    return false;
  }
}

function skeleton() {
  return `<div class="cc-tiles" aria-hidden="true">${'<div class="cc-tile cc-sk"><span></span><span></span><span></span></div>'.repeat(3)}</div>
    <div class="card cc-card cc-sk-card" aria-hidden="true"><span></span><span></span><span></span><span></span></div>
    <p class="sr-only">Loading this month's costs…</p>`;
}

function notice({ icon, title, body, tone = '' }) {
  return `<div class="card cc-notice ${tone}"><span class="cc-notice-icon" aria-hidden="true">${icon}</span>
    <div><h3>${escapeHtml(title)}</h3><p>${escapeHtml(body)}</p></div></div>`;
}

function drawPage() {
  const body = document.getElementById('cc-body');
  if (!body) return;
  const wrap = document.getElementById('cc-month-wrap');
  const view = costsView(summary, { month: chosenMonth });
  if (view.state !== 'ready') {
    if (wrap) wrap.hidden = true;
    draw(body, view.state === 'error'
      ? notice({ icon: '!', tone: 'is-warn', title: 'The first update didn\'t come through', body: 'The website couldn\'t read Google\'s costs this morning. It tries again tomorrow morning.' })
      : view.state === 'waiting'
        ? notice({ icon: '☀', title: 'Your first numbers arrive tomorrow', body: 'Google has started sending your costs. They show here after the first morning update, and fill in day by day.' })
        : notice({ icon: '☁', title: 'Nothing from Google yet', body: 'Once Google\'s cost export is switched on, the website sends a summary here every morning.' }));
    return;
  }
  const select = document.getElementById('cc-month');
  if (wrap && select) {
    wrap.hidden = view.options.length < 2;
    draw(select, view.options.map((o) => `<option value="${escapeHtml(o.value)}"${o.value === view.month ? ' selected' : ''}>${escapeHtml(o.label)}</option>`).join(''));
  }
  const tiles = view.tiles.map((t) => `<div class="cc-tile">
      <span class="cc-tile-k">${escapeHtml(t.label)}</span>
      <span class="cc-tile-v">${escapeHtml(t.value)}${t.unit ? `<small>${escapeHtml(t.unit)}</small>` : ''}</span>
      <span class="cc-tile-n">${escapeHtml(t.note)}</span></div>`).join('');
  const stack = view.stack.length
    ? `<div class="cc-stack" aria-hidden="true">${view.stack.map((s) => `<i class="cc-tone-${s.tone}" style="flex:${Math.max(s.part, 0.004).toFixed(4)}"></i>`).join('')}</div>` : '';
  const rows = view.rows.map((r) => {
    const detailId = `cc-detail-${escapeHtml(r.id || r.name)}`;
    const items = r.items.length
      ? `<table class="cc-items">${r.items.map((it) => `<tr><td>${escapeHtml(it.label)}</td><td>${escapeHtml(it.amount)}</td></tr>`).join('')}</table>`
      : '<p class="cc-none">No separate charges of one cent or more.</p>';
    return `<div class="cc-row-wrap">
      <button type="button" class="cc-row" data-action="cloudcosts.toggle" aria-expanded="false" aria-controls="${detailId}">
        <span class="cc-dot cc-tone-${r.tone}" aria-hidden="true"></span>
        <span class="cc-name"><span class="cc-nm">${escapeHtml(r.name)}</span><span class="cc-sb">${escapeHtml(r.sub)}</span></span>
        <span class="cc-bar" aria-hidden="true"><i class="cc-tone-${r.tone}" style="width:${r.width}%"></i></span>
        <span class="cc-amt">${escapeHtml(r.amount)}<small>${escapeHtml(r.share)}</small></span>
        <span class="cc-chev" aria-hidden="true">›</span>
      </button>
      <div class="cc-detail" id="${detailId}" hidden>${items}</div>
    </div>`;
  }).join('');
  draw(body, `${view.problem ? notice({ icon: '!', tone: 'is-warn', title: 'Showing saved costs', body: view.problem }) : ''}
    <div class="cc-tiles cc-n${view.tiles.length}">${tiles}</div>
    <div class="card cc-card">
      <div class="cc-hd"><h3>By project</h3><span>${escapeHtml(view.rowLabel)}</span></div>
      ${stack}
      ${rows}
    </div>
    <div class="cc-foot"><span>${escapeHtml(view.foot)}</span>${view.upToDate ? '<span class="tc-service-status is-ready cc-chip">Up to date</span>' : ''}</div>`);
}

/** Opens the tab: draws what it has at once, then the latest summary. */
async function renderCloudCosts() {
  const body = document.getElementById('cc-body');
  if (!body) return;
  if (!loaded || !window.IS_PUBLISHER) draw(body, skeleton());
  else drawPage();
  const ok = await load();
  if (ok || summary) drawPage();
  else draw(body, notice({ icon: '!', tone: 'is-warn', title: 'Couldn\'t load the costs', body: 'Check the connection, then open this tab again.' }));
}

/** Loads the summary quietly so All settings can show last month's total. */
async function preloadCloudCosts() {
  if (!loaded) await load();
}

/** Wires the tab's row toggles and month picker; main.js calls it once at start-up. */
function startCloudCosts() {
  registerActions({
    'cloudcosts.toggle': (el) => {
      const open = el.getAttribute('aria-expanded') !== 'true';
      el.setAttribute('aria-expanded', String(open));
      el.closest('.cc-row-wrap')?.classList.toggle('is-open', open);
      const detail = document.getElementById(el.getAttribute('aria-controls'));
      if (detail) detail.hidden = !open;
    },
    'cloudcosts.month': (el) => {
      chosenMonth = el.value;
      drawPage();
    },
  });
}

export { cloudCostsRow, renderCloudCosts, preloadCloudCosts, startCloudCosts };
