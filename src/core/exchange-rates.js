// Exchange rates: today's, and the one published for a given day. Kept for the visit, and the dated ones on the device.
//
// Never a silent 1:1: a caller that can't get a rate is told so, and records the amount as still needing one.
import { today } from '../lib/calendar-day.js';
import { DATED_RATE_SOURCES, frankfurterUrl } from '../lib/fx-sources.js';
import { datedRateKey, loadFxHistory, saveFxHistory } from '../lib/sale-fx.js';
import { getLocalStorage } from '../lib/sync-queue-store.js';

export let _fxRateCache = { 'CAD_CAD': 1 };

// Rates for a given date never change once published, so the ones already
// fetched are kept on the device and a past sale keeps its value offline.
Object.assign(_fxRateCache, loadFxHistory(getLocalStorage()));
const _fxHistoricalDates = {};
const _fxHistoricalSources = {};

// A rate lookup on a weak connection could hang a screen indefinitely, and a
// boot with no signal sent the same failing request over and over. Each lookup
// now gives up after a few seconds, and a pair that just failed isn't asked for
// again for a minute.
const FX_FETCH_TIMEOUT_MS = 8000;
const FX_FAILURE_PAUSE_MS = 60_000;
const _fxFailedUntil = {};

async function fetchFx(url) {
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), FX_FETCH_TIMEOUT_MS) : null;
  try {
    return await fetch(url, ctrl ? { signal: ctrl.signal } : undefined);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function fetchLiveRate(from, to) {
  if (from === to) return { rate: 1 };
  if (from === 'OTHER' || to === 'OTHER' || !from || !to) return { error: 'manual' };

  const key = `${from}_${to}`;
  if (_fxRateCache[key]) return { rate: _fxRateCache[key] };
  if (_fxFailedUntil[key] > Date.now()) return { error: 'recently-failed', context: `${from}->${to}` };

  const result = await fetchLiveRateUncached(from, to, key);
  if (!result.rate) _fxFailedUntil[key] = Date.now() + FX_FAILURE_PAUSE_MS;
  return result;
}

async function fetchLiveRateUncached(from, to, key) {
  // Primary API: open.er-api.com (v6) — very reliable
  try {
    const res = await fetchFx(`https://open.er-api.com/v6/latest/${from}`);
    if (res.ok) {
      const json = await res.json();
      const rate = json?.rates?.[to];
      if (rate) {
        _fxRateCache[key] = rate;
        return { rate };
      }
    }
  } catch (e) {
    console.warn('Primary FX API failed, trying fallback...', e);
  }

  // Fallback API: Frankfurter
  try {
    const res = await fetchFx(frankfurterUrl('latest', from, to));
    if (res.ok) {
      const json = await res.json();
      const rate = json?.rates?.[to];
      if (rate) {
        _fxRateCache[key] = rate;
        return { rate };
      }
    }
    return { error: `API ${res.status}`, context: `${from}->${to}` };
  } catch (e) {
    return { error: 'network', details: e.message || String(e), context: `${from}->${to}` };
  }
}

// Exchange rate as of a specific date (YYYY-MM-DD), for accurate bookkeeping on
// historical expenses. Frankfurter returns the nearest prior business day for
// weekends/holidays; a second dated service answers when it can't. Cached per
// pair+date. `retry` is someone pressing Retry: they want another try now,
// not the minute's pause that follows a failure.
export async function fetchHistoricalRate(from, to, date, { retry = false } = {}) {
  if (from === to) return { rate: 1 };
  if (!from || !to || from === 'OTHER' || to === 'OTHER') return { error: 'manual' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return { error: 'bad-date' };
  const key = datedRateKey(from, to, date);
  if (_fxRateCache[key]) {
    return { rate: _fxRateCache[key], date: _fxHistoricalDates[key] || '', source: _fxHistoricalSources[key] || 'Frankfurter' };
  }
  if (!retry && _fxFailedUntil[key] > Date.now()) return { error: 'recently-failed', context: `${from}->${to}@${date}` };
  for (const source of DATED_RATE_SOURCES) {
    try {
      const res = await fetchFx(source.url(from, to, date));
      const found = res.ok ? source.read(await res.json(), from, to) : null;
      if (found) {
        _fxRateCache[key] = found.rate;
        _fxHistoricalDates[key] = found.date;
        _fxHistoricalSources[key] = source.name;
        delete _fxFailedUntil[key];
        saveFxHistory(getLocalStorage(), _fxRateCache);
        return { rate: found.rate, date: found.date, source: source.name };
      }
    } catch (e) { /* ask the next source */ }
  }
  _fxFailedUntil[key] = Date.now() + FX_FAILURE_PAUSE_MS;
  return { error: 'historical-unavailable', context: `${from}->${to}@${date}` };
}

// Published daily rates for a date range, as { 'YYYY-MM-DD': rate }. One
// request covers every sale of a currency, instead of one per sale date.
export async function fetchHistoricalRateSeries(from, to, start, end) {
  const res = await fetchFx(frankfurterUrl(`${start}..${end}`, from, to));
  if (!res.ok) throw new Error(`FX series ${res.status}`);
  const json = await res.json();
  const out = {};
  for (const [day, rates] of Object.entries(json?.rates || {})) {
    const rate = Number(rates && rates[to]);
    if (rate > 0) out[day] = rate;
  }
  return out;
}

/**
 * The rate to convert an expense into `target` (CAD unless the books say
 * otherwise): the rate published for its date, else 0 when none can be found —
 * never a silent 1:1. Today's rate stands in only for an expense dated today
 * (or undated): a back-dated one valued at today's rate would be wrong for
 * good, since the healer only revisits expenses flagged as missing a rate. A
 * caller getting 0 records the expense with `fxMissing` so the Tax Centre says
 * so and fills it in at the right date's rate once online.
 */
export async function resolveExpenseRate(currency, date, target = 'CAD') {
  const cur = String(currency || target).toUpperCase();
  const to = String(target || 'CAD').toUpperCase();
  if (cur === to) return 1;
  try {
    const h = await fetchHistoricalRate(cur, to, date);
    if (h && h.rate) return h.rate;
  } catch (_) { /* try today's */ }
  if (/^\d{4}-\d{2}-\d{2}$/.test(date || '') && date < today()) return 0;
  try {
    const l = await fetchLiveRate(cur, to);
    if (l && l.rate) return l.rate;
  } catch (_) { /* fall through */ }
  return _fxRateCache[`${cur}_${to}`] || 0;
}
