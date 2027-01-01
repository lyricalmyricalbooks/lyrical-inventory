// The Tax Centre's own records: business expenses, subscriptions and settings. Read at start-up, saved as one document.
//
// Until the cloud's copy has been read, TAX_CENTER carries a `_preview` mark and refuses to be saved (saveSettings), so an
// empty or old copy can never replace the real one.
import { _fxRateCache } from './exchange-rates.js';
import { renderCurrent } from './navigation.js';
import { isAuthor } from './session.js';
import { noteAiOff } from '../lib/ai-switch.js';
import { today } from '../lib/calendar-day.js';
import { keepPreviewEdits } from '../lib/tax-center-preview.js';
import { cloud } from '../data/cloud.js';

/** @type {import('../types/ledger').TaxCentre} */
export let TAX_CENTER = { businessExpenses: [], recurring: [], settings: { baseCurrency: 'CAD', geminiKey: '' } };

// The device's Tax Centre as first shown at startup (JSON), kept so what was
// added while it showed can be told apart from what the cloud copy changed.
let _taxCenterPreviewBase = null;

/** Take the Tax Centre from a copy. The caller saves it. */
export function putBackTaxCenter(value) { TAX_CENTER = value; }

/** Show the device's own copy until the cloud's arrives. @param {Record<string, any>} copy */
export function showTaxCenterCopy(copy) {
  TAX_CENTER = { businessExpenses: [], recurring: [], settings: { baseCurrency: 'CAD', geminiKey: '' }, ...copy };
  if (TAX_CENTER.settings?.rates) Object.assign(_fxRateCache, TAX_CENTER.settings.rates);
  holdAsPreview();
}

// The cloud's copy hasn't been read: saves wait, and what is added meanwhile is folded in once it has (keepPreviewEdits).
function holdAsPreview() {
  Object.defineProperty(TAX_CENTER, '_preview', { value: true, enumerable: false, configurable: true });
  _taxCenterPreviewBase = JSON.stringify(TAX_CENTER);
}

/**
 * What else happens around a load: posting the subscription charges that are due, and the "updating rates" note.
 * @type {{ postRecurring: () => void, ratesUpdating: (on: boolean) => void }}
 */
let around = { postRecurring: () => {}, ratesUpdating: () => {} };

/** @param {typeof around} hooks */
export function startTaxBook(hooks) { around = hooks; }

/** Save the Tax Centre's records. False when it couldn't be. @param {{ rethrow?: boolean }} [options] */
export async function saveTaxCenter({ rethrow = false } = {}) {
  if (isAuthor()) return;
  try {
    const ok = await cloud.saveSettings('taxCenter', TAX_CENTER);
    return ok !== false;
  } catch (e) {
    console.error(e);
    if (rethrow) throw e;
    return false;
  }
}

// `ratesInBackground` (startup only): the first open of each day downloads
// that day's exchange rates from an outside service. Waited for, it held the
// whole dashboard back for as long as that service took — the "sometimes slow"
// start. In the background, the screen shows with the rates saved yesterday,
// then today's rates and any recurring charges due follow, in the same order
// as before, and the screen redraws once they're in.
export async function loadTaxCenter({ ratesInBackground = false } = {}) {
  if (isAuthor()) return;
  try {
    let json;
    try {
      json = await cloud.loadSettings('taxCenter', { strict: true }); // handles FS → RTDB fallback internally
    } catch (readError) {
      // Couldn't read the cloud copy (a new phone on a bad signal). Treating
      // that as "no Tax Centre yet" let the daily rate download, or the next
      // expense, save a near-empty one over every expense and subscription.
      // Hold saves the way the startup preview does, and try again.
      holdUnreadTaxCenter();
      console.warn('Tax Centre not read yet, saves held until it loads', readError);
      return;
    }
    let keptPreviewEdits = false;
    if (json) {
      let loaded = { businessExpenses: [], recurring: [], settings: { baseCurrency: 'CAD', geminiKey: '' }, ...json };
      // Edits made while the device's copy was showing (their save was refused)
      // are merged into the cloud copy rather than replaced by it.
      if (TAX_CENTER._preview) {
        const res = keepPreviewEdits(_taxCenterPreviewBase, loaded, TAX_CENTER);
        loaded = res.value;
        keptPreviewEdits = res.kept;
        if (res.conflicts.length) console.warn('[TaxCenter] changed on two devices while loading, this device\'s version kept', res.conflicts);
      }
      _taxCenterPreviewBase = null;
      TAX_CENTER = loaded;
      if (TAX_CENTER.settings?.claudeKey && !TAX_CENTER.settings?.geminiKey) {
        TAX_CENTER.settings.geminiKey = TAX_CENTER.settings.claudeKey;
      }
    } else if (TAX_CENTER._preview) {
      // Read fine, and the cloud has no Tax Centre yet: what this device holds
      // (its startup copy, or what was logged while the read kept failing) is
      // the only copy, so stop holding it and save it.
      const changed = _taxCenterPreviewBase !== JSON.stringify(TAX_CENTER);
      delete TAX_CENTER._preview;
      _taxCenterPreviewBase = null;
      keptPreviewEdits = changed || (TAX_CENTER.businessExpenses || []).length > 0 || (TAX_CENTER.recurring || []).length > 0;
    }
    if (keptPreviewEdits) saveTaxCenter();
    // Keep Google Cloud Model Garden synced across devices from cloudConfig.
    if (typeof window !== 'undefined' && typeof cloud.readCloudConfig === 'function') {
      const cfg = await cloud.readCloudConfig().catch(() => null);
      if (cfg) noteAiOff(cfg.aiOff);
      if (cfg && (cfg.aiProvider || cfg.vertexModel)) {
        if (!TAX_CENTER.settings) TAX_CENTER.settings = {};
        const provider = cfg.aiProvider || 'vertex';
        if (provider !== 'legacy') {
          TAX_CENTER.settings.aiProvider = 'vertex';
          TAX_CENTER.settings.vertexModel = String(cfg.vertexModel || TAX_CENTER.settings.vertexModel || 'deepseek-ai/deepseek-v4.1-flash-maas').trim();
          TAX_CENTER.settings.vertexLocation = String(cfg.vertexLocation || TAX_CENTER.settings.vertexLocation || 'global').trim();
          TAX_CENTER.settings.vertexPdfFallback = cfg.vertexPdfFallback !== undefined
            ? cfg.vertexPdfFallback !== false
            : TAX_CENTER.settings.vertexPdfFallback !== false;
        } else {
          TAX_CENTER.settings.aiProvider = 'legacy';
        }
      }
    }
    if (TAX_CENTER.settings?.rates) Object.assign(_fxRateCache, TAX_CENTER.settings.rates);
    if (ratesInBackground) {
      const syncedBefore = TAX_CENTER.settings?.lastRateSync;
      // Already fetched today: nothing is pending, so nothing to say.
      around.ratesUpdating(!(syncedBefore === today() && TAX_CENTER.settings?.rates));
      refreshDailyRates()
        .then(() => {
          around.postRecurring();
          if (TAX_CENTER.settings?.lastRateSync !== syncedBefore) renderCurrent();
        })
        .catch(e => console.warn('Failed to refresh daily rates', e))
        .finally(() => around.ratesUpdating(false));
      return;
    }
    await refreshDailyRates();
    around.postRecurring();
  } catch (e) {
    console.warn('Failed to load tax center', e);
  }
}

let _taxCenterRetry = null;

function holdUnreadTaxCenter() {
  if (!TAX_CENTER._preview) {
    holdAsPreview();
  }
  if (_taxCenterRetry || typeof window === 'undefined') return;
  const retry = () => {
    if (!_taxCenterRetry) return;
    clearTimeout(_taxCenterRetry.timer);
    window.removeEventListener('online', retry);
    _taxCenterRetry = null;
    loadTaxCenter({ ratesInBackground: true }).then(() => { if (!TAX_CENTER._preview) renderCurrent(); });
  };
  _taxCenterRetry = { timer: setTimeout(retry, 30000) };
  window.addEventListener('online', retry);
}

export async function refreshDailyRates() {
  if (isAuthor()) return;
  const todayStr = today();
  if (TAX_CENTER.settings && TAX_CENTER.settings.lastRateSync === todayStr && TAX_CENTER.settings.rates) {
    Object.assign(_fxRateCache, TAX_CENTER.settings.rates);
    return;
  }

  try {
    // A stalled connection gives up after 15 s instead of hanging on forever;
    // yesterday's saved rates stay in use until the next try.
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined;
    const res = await fetch(`https://open.er-api.com/v6/latest/CAD`, { signal });
    if (res.ok) {
      const json = await res.json();
      const rates = {};
      if (json.rates) {
        Object.keys(json.rates).forEach(cur => {
          // Convert TO CAD rate (e.g. USD is 1.35 CAD)
          rates[`${cur}_CAD`] = 1 / json.rates[cur];
        });
        rates['CAD_CAD'] = 1;
        Object.assign(_fxRateCache, rates);
        if (!TAX_CENTER.settings) TAX_CENTER.settings = { baseCurrency: 'CAD', geminiKey: '' };
        TAX_CENTER.settings.rates = rates;
        TAX_CENTER.settings.lastRateSync = todayStr;
        saveTaxCenter();
      }
    }
  } catch (e) {
    console.warn("Failed to fetch daily rates", e);
  }
}
