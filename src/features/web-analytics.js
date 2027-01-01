// The Web Analytics page: the shop's visitor figures, shown from the analytics
// service's own shared page (Umami or Plausible), with five figures on top when
// the service answers.
import { exposeToPage } from '../lib/actions.js';
import { $ } from '../lib/dom.js';
import { safeHttpUrl } from '../lib/html.js';
import { storageRead } from '../lib/safe-storage.js';
import { showToast } from '../lib/toast.js';
import { cloud } from '../data/cloud.js';

const URL_KEY = 'lm-analytics-url';
const savedUrl = () => storageRead(URL_KEY) || '';

export function parseUmamiShareUrl(url) {
  if (!url || typeof url !== 'string') return null;
  try {
    const parsed = new URL(url);
    const match = parsed.pathname.match(/\/share\/([a-zA-Z0-9\-_]+)/);
    return match ? { origin: parsed.origin, shareId: match[1] } : null;
  } catch (_) {
    return null;
  }
}

export function formatUmamiDuration(seconds) {
  const sec = Math.max(0, Math.round(Number(seconds) || 0));
  if (sec === 0) return '0s';
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  const remSec = sec % 60;
  if (mins < 60) return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
}

/** The last `hours`, and the same length of time before it. */
export function calculateUmamiTimeframe(hours = 24) {
  const endAt = Date.now();
  const durationMs = hours * 60 * 60 * 1000;
  const startAt = endAt - durationMs;
  return { startAt, endAt, prevStartAt: startAt - durationMs, prevEndAt: startAt };
}

export function computeMetricChange(currentVal, prevVal) {
  const cur = Number(currentVal) || 0;
  const prev = Number(prevVal) || 0;
  if (prev === 0) {
    if (cur === 0) return { percent: 0, formatted: '0%', isIncrease: false };
    return { percent: 100, formatted: '↑ 100%', isIncrease: true };
  }
  const percent = Math.round(((cur - prev) / prev) * 100);
  if (percent === 0) return { percent: 0, formatted: '0%', isIncrease: false };
  const isIncrease = percent > 0;
  return { percent, formatted: `${isIncrease ? '↑' : '↓'} ${Math.abs(percent)}%`, isIncrease };
}

/** A figure, whether the service sends it bare or as { value }. */
function figure(stats, key) {
  const v = stats?.[key];
  if (typeof v?.value === 'number') return v.value;
  return typeof v === 'number' ? v : 0;
}

/** The five figures on the page, worked out from one period's raw counts. */
function figuresOf(stats) {
  const visits = figure(stats, 'visits');
  const perVisit = (n) => (visits > 0 ? Math.round(n / visits) : 0);
  return {
    visitors: figure(stats, 'visitors'),
    visits,
    views: figure(stats, 'pageviews'),
    bounceRate: visits > 0 ? Math.round((figure(stats, 'bounces') / visits) * 100) : 0,
    avgDuration: perVisit(figure(stats, 'totaltime')),
  };
}

async function fetchUmamiApiStats(shareUrl) {
  const parsed = parseUmamiShareUrl(shareUrl);
  if (!parsed) return null;
  const { origin, shareId } = parsed;
  const { startAt, endAt, prevStartAt, prevEndAt } = calculateUmamiTimeframe(24);

  const shareRes = await fetch(`${origin}/api/share/${shareId}`, { headers: { Accept: 'application/json' } });
  if (!shareRes.ok) throw new Error(`Share API returned HTTP ${shareRes.status}`);
  const shareData = await shareRes.json();
  const websiteId = shareData.websiteId || shareData.id || shareData.website?.id;
  if (!websiteId) throw new Error('Could not resolve websiteId from Umami share API');

  const headers = { Accept: 'application/json', 'x-umami-share-token': shareData.token || shareId };
  const stats = (from, to) => fetch(`${origin}/api/websites/${websiteId}/stats?startAt=${from}&endAt=${to}`, { headers });
  const [curRes, prevRes] = await Promise.all([stats(startAt, endAt), stats(prevStartAt, prevEndAt)]);
  if (!curRes.ok) throw new Error(`Stats API returned HTTP ${curRes.status}`);

  const now = figuresOf(await curRes.json());
  const before = figuresOf(prevRes.ok ? await prevRes.json() : {});
  const withChange = (key, value) => ({ value, change: computeMetricChange(now[key], before[key]) });
  return {
    visitors: withChange('visitors', now.visitors),
    visits: withChange('visits', now.visits),
    views: withChange('views', now.views),
    bounceRate: withChange('bounceRate', `${now.bounceRate}%`),
    avgDuration: withChange('avgDuration', formatUmamiDuration(now.avgDuration)),
  };
}

/** @param {string} name @param {{ value: string | number, change: ReturnType<typeof computeMetricChange> }} metric */
function drawFigure(name, metric, { lessIsBetter = false } = {}) {
  const value = $(`umami-kpi-${name}`);
  const change = $(`umami-change-${name}`);
  if (value) value.textContent = metric.value;
  if (!change) return;
  change.textContent = metric.change.formatted;
  const good = lessIsBetter ? !metric.change.isIncrease : metric.change.isIncrease;
  const tone = metric.change.percent === 0 ? 'neutral' : good ? 'up' : 'down';
  change.className = `analytics-kpi-change ${tone}`;
}

async function renderUmamiStats(shareUrl) {
  const kpiBar = $('webanalytics-kpi-bar');
  if (!kpiBar) return;
  if (!parseUmamiShareUrl(shareUrl)) {
    kpiBar.style.display = 'none';
    return;
  }

  const say = (text) => { const label = $('webanalytics-api-status'); if (label) label.textContent = text; };
  kpiBar.style.display = 'block';
  say('Fetching live stats...');
  try {
    const stats = await fetchUmamiApiStats(shareUrl);
    drawFigure('visitors', stats.visitors);
    drawFigure('visits', stats.visits);
    drawFigure('views', stats.views);
    drawFigure('bounces', stats.bounceRate, { lessIsBetter: true });
    drawFigure('duration', stats.avgDuration);
    say(`Updated ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
  } catch (err) {
    console.warn('Umami API fetch failed (falling back to iframe-only):', err.message);
    say('API stats unavailable');
  }
}

export function refreshUmamiStats() {
  const url = savedUrl();
  if (url) renderUmamiStats(url);
}

function hostOf(url) {
  try { return new URL(url).hostname; } catch (_) { return 'External Dashboard'; }
}

export function renderWebAnalytics() {
  const url = savedUrl();
  const statusBadge = $('webanalytics-status-badge');
  const connectedView = $('webanalytics-connected-view');
  const setupView = $('webanalytics-setup-view');
  const iframe = $('webanalytics-iframe');
  const domainLabel = $('webanalytics-domain-label');
  const urlInput = $('webanalytics-url-input');
  const externalLink = $('webanalytics-external-link');

  if (url) {
    if (statusBadge) {
      statusBadge.textContent = 'Connected';
      statusBadge.className = 'sheets-badge';
    }
    if (setupView) setupView.style.display = 'none';
    if (connectedView) connectedView.style.display = 'block';
    if (domainLabel) domainLabel.textContent = hostOf(url);

    // Only an http(s) address is loaded or linked; a pasted javascript: or
    // data: value stays out of the frame and the link.
    const safeUrl = safeHttpUrl(url);
    if (iframe && safeUrl && iframe.src !== safeUrl) iframe.src = safeUrl;
    if (externalLink && safeUrl) externalLink.href = safeUrl;
    renderUmamiStats(url);
  } else {
    if (statusBadge) {
      statusBadge.textContent = 'Not Connected';
      statusBadge.className = 'sheets-badge off';
    }
    if (connectedView) connectedView.style.display = 'none';
    if (setupView) setupView.style.display = 'block';
    if (iframe) iframe.src = '';
    if (urlInput) urlInput.value = '';
    if (externalLink) externalLink.href = '#';
    const kpiBar = $('webanalytics-kpi-bar');
    if (kpiBar) kpiBar.style.display = 'none';
  }
}

export function toggleAnalyticsHeight() {
  const iframe = $('webanalytics-iframe');
  const btn = $('webanalytics-height-btn');
  if (!iframe || !btn) return;
  const tall = iframe.style.height === '1200px';
  iframe.style.height = tall ? '700px' : '1200px';
  btn.textContent = tall ? '↕ Expand' : '↕ Collapse';
}

/** Keep the address on this device and in the shared settings. */
async function keepUrl(url) {
  if (url) localStorage.setItem(URL_KEY, url); else localStorage.removeItem(URL_KEY);
  if (typeof cloud.saveSettings === 'function') await cloud.saveSettings('analyticsConfig', { url });
}

export async function saveAnalyticsUrl() {
  const urlInput = $('webanalytics-url-input');
  if (!urlInput) return;
  const url = urlInput.value.trim();
  if (!url) {
    showToast('Please enter a valid URL', 'warn');
    return;
  }
  if (!/^https?:\/\//i.test(url)) {
    showToast('URL must start with http:// or https://', 'warn');
    return;
  }

  showToast('Connecting...');
  try {
    await keepUrl(url);
    showToast('✓ Web Analytics connected');
    renderWebAnalytics();
  } catch (e) {
    console.error('Failed to save Web Analytics settings', e);
    showToast('Failed to save settings to cloud', 'err');
  }
}

export async function disconnectAnalytics() {
  try {
    await keepUrl('');
    showToast('✓ Web Analytics disconnected');
    renderWebAnalytics();
  } catch (e) {
    console.error('Failed to clear Web Analytics settings', e);
    showToast('Failed to disconnect in cloud', 'err');
  }
}

export function startWebAnalytics() {
  exposeToPage({ renderWebAnalytics, refreshUmamiStats, toggleAnalyticsHeight, saveAnalyticsUrl, disconnectAnalytics });
}
