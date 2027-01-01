// What to charge for shipping: the suggested prices worked out from past
// postage, the price box for each region, and the what-if sliders.
import { activeBook, BOOK_LIST, getState } from '../core/store.js';
import { websiteOrdersForPricing } from './shipping-followups.js';
import { shipmentRegion } from '../lib/countries.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { storageRead, storageSet } from '../data/device.js';
import { REGION_NAMES, shippingPriceCheck } from '../lib/shipping-price-check.js';
import { normalizeShippingOrderNumber } from '../lib/shipping-reconciliation.js';
import { now, on } from '../lib/actions.js';
import { today } from '../lib/calendar-day.js';
import { $ } from '../lib/dom.js';
import { changeBook } from '../actions/change-book.js';
import { showToast } from '../lib/toast.js';
import { getWeightInKg } from '../lib/postage-facts.js';
import { screens } from '../core/screens.js';
import { shipAnalysisBookFilter } from './shipping-filters.js';

function getShipRecoMode() {
  return storageRead(`lm-ship-reco-mode-${shipAnalysisBookFilter}`) || 'blended';
}

function setShipRecoMode(val) {
  storageSet(`lm-ship-reco-mode-${shipAnalysisBookFilter}`, val);
}

function getShipRecoPercentile() {
  const val = storageRead(`lm-ship-reco-pct-${shipAnalysisBookFilter}`);
  return val ? parseInt(val, 10) : 75;
}

function setShipRecoPercentile(val) {
  storageSet(`lm-ship-reco-pct-${shipAnalysisBookFilter}`, val.toString());
}

function getShipWeightOverride() {
  return storageRead(`lm-ship-weight-override-${shipAnalysisBookFilter}`) || 'default';
}

function setShipWeightOverride(val) {
  storageSet(`lm-ship-weight-override-${shipAnalysisBookFilter}`, val);
}

function onShipInsightsToggle(isOpen) {
  storageSet(`lm-ship-insights-open-${shipAnalysisBookFilter}`, isOpen ? 'true' : 'false');
}

function onShipRecoModeChange(val) {
  setShipRecoMode(val);
  screens.renderShippingAnalysisHub();
}

function onShipRecoPercentileChange(val) {
  setShipRecoPercentile(val);
  screens.renderShippingAnalysisHub();
}

function onShipRecoWeightSelectChange(val) {
  if (val === 'custom') {
    setShipWeightOverride('1.0');
  } else {
    setShipWeightOverride(val);
  }
  screens.renderShippingAnalysisHub();
}

function onShipRecoCustomWeightChange(val) {
  const parsed = Math.max(0.01, parseFloat(val) || 0.8);
  setShipWeightOverride(parsed.toString());
  screens.renderShippingAnalysisHub();
}

function getPercentile(arr, pct) {
  if (!arr || arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = Math.ceil((pct / 100) * sorted.length) - 1;
  return sorted[Math.max(0, idx)];
}

function getMean(arr) {
  if (!arr || arr.length === 0) return 0;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

function getFallbackRates(region, w) {
  // Canada Post Solutions for Small Business / Tracked Packet rates
  if (w < 0.5) {
    if (region === 'ON') return { base: 12.50, addon: 3.50 };
    if (region === 'CA') return { base: 17.50, addon: 4.50 };
    if (region === 'US') return { base: 18.00, addon: 5.00 };
    return { base: 26.50, addon: 12.00 };
  } else if (w <= 1) {
    if (region === 'ON') return { base: 14.50, addon: 5.00 };
    if (region === 'CA') return { base: 20.00, addon: 6.50 };
    if (region === 'US') return { base: 22.50, addon: 8.50 };
    return { base: 35.00, addon: 15.00 };
  } else if (w <= 2) {
    if (region === 'ON') return { base: 17.00, addon: 8.00 };
    if (region === 'CA') return { base: 24.50, addon: 10.00 };
    if (region === 'US') return { base: 27.00, addon: 12.00 };
    return { base: 48.00, addon: 18.00 };
  } else {
    // For packages over 2 kg, Canada Post applies per-kg incremental rates above 2 kg
    const extraKg = Math.ceil(w - 2);
    if (region === 'ON') return { base: 21.00 + (extraKg - 1) * 2.50, addon: 10.00 };
    if (region === 'CA') return { base: 29.50 + (extraKg - 1) * 3.50, addon: 12.50 };
    if (region === 'US') return { base: 34.00 + (extraKg - 1) * 4.50, addon: 15.00 };
    return { base: 65.00 + (extraKg - 1) * 8.00, addon: 22.00 };
  }
}

function getSmartShippingRecommendations(allOrders, shippoExpenses, optWeightOverride) {
  const activeBookId = shipAnalysisBookFilter;
  let book = null;
  if (activeBookId !== 'all') {
    book = BOOK_LIST.find(b => b.id === activeBookId);
  }
  const bookWeightKg = getWeightInKg(1, book || BOOK_LIST[0]);

  const weightOverride = optWeightOverride || getShipWeightOverride();
  let weightKg = bookWeightKg;
  if (weightOverride === 'under_0.5') weightKg = 0.3;
  else if (weightOverride === '0.5_1') weightKg = 0.8;
  else if (weightOverride === '1_2') weightKg = 1.5;
  else if (weightOverride === 'over_2') weightKg = 2.5;
  else if (weightOverride !== 'default') {
    weightKg = parseFloat(weightOverride) || bookWeightKg;
  }

  let bandName = 'Under 0.5 kg';
  if (weightKg >= 2) bandName = 'Over 2 kg';
  else if (weightKg > 1) bandName = '1 - 2 kg';
  else if (weightKg >= 0.5) bandName = '0.5 - 1 kg';


  const regions = ['ON', 'CA', 'US', 'intl'];
  const results = {};

  regions.forEach(region => {
    const regOrders = allOrders.filter(o => {
      const bucket = shipmentRegion(o.shipCountry);
      const province = String(o.shipProvince || o.shipState || '').trim().toUpperCase();
      const isON = province === 'ON' || province === 'ONTARIO';

      if (region === 'ON') return bucket === 'CA' && isON;
      if (region === 'CA') return bucket === 'CA' && !isON;
      if (region === 'US') return bucket === 'US';
      return bucket === 'intl';
    });

    const values = [];
    regOrders.forEach(o => {
      const orderNumber = normalizeShippingOrderNumber(o.num);
      const linked = orderNumber ? shippoExpenses.filter(e =>
        e.shippingMatchStatus === 'matched' && normalizeShippingOrderNumber(e.shippingOrderNumber) === orderNumber
      ) : [];
      const hasPostage = linked.length > 0 || !!o.manualPostagePaid;
      if (hasPostage) {
        const cost = o.manualPostagePaid
          ? (Number(o.postagePaid) || 0)
          : linked.reduce((sum, e) => sum + (Number(e.baseAmount) || Number(e.amount) || 0), 0);
        if (cost > 0) {
          values.push({ cost, qty: o.qty || 1 });
        }
      }
    });

    const N = values.length;
    // ⚡ Bolt Optimization: Replace chained .filter().map() with a single imperative loop to eliminate intermediate array allocations
    const singleCosts = [];
    for (const v of values) {
      if (v.qty === 1) {
        singleCosts.push(v.cost);
      }
    }

    const pctFn = typeof getShipRecoPercentile === 'function' ? getShipRecoPercentile : () => 75;
    const pct = pctFn();

    let avgBase = null;
    let targetBase = null;
    let avgInc = null;

    if (singleCosts.length > 0) {
      avgBase = getMean(singleCosts);
      targetBase = getPercentile(singleCosts, pct);
    } else if (values.length > 0) {
      const perUnit = values.map(v => v.cost / v.qty);
      avgBase = getMean(perUnit);
      targetBase = getPercentile(perUnit, pct);
    }

    const multi = values.filter(v => v.qty > 1);
    if (multi.length > 0 && avgBase !== null) {
      const incs = multi.map(v => (v.cost - avgBase) / (v.qty - 1));
      avgInc = getMean(incs.filter(c => c > 0));
    }

    const fallback = getFallbackRates(region, weightKg);
    let recoBase = fallback.base;
    let recoAddon = fallback.addon;
    let confidence = 'Default';

    const recoMode = getShipRecoMode();
    if (recoMode === 'cpost') {
      recoBase = fallback.base;
      recoAddon = fallback.addon;
      confidence = 'Canada Post';
    } else {
      if (N >= 5) {
        recoBase = Math.round(targetBase);
        recoAddon = avgInc !== null ? Math.max(2, Math.round(avgInc)) : Math.round(recoBase * 0.4);
        confidence = 'High';
      } else if (N > 0) {
        const w = N / 5;
        const baseBlend = avgBase * w + fallback.base * (1 - w);
        const addBlend = (avgInc || fallback.addon) * w + fallback.addon * (1 - w);
        recoBase = Math.round(baseBlend);
        recoAddon = Math.round(addBlend);
        confidence = 'Medium';
      }
    }

    recoAddon = Math.max(1, recoAddon);

    results[region] = {
      recoBase,
      recoAddon,
      confidence,
      N,
      avgCost: N > 0 ? getMean(values.map(v => v.cost)) : null,
      p90Cost: N > 0 ? getPercentile(values.map(v => v.cost), 90) : null
    };
  });

  return { results, weightKg, bandName };
}

function updateManualShippingRates(region, type, val) {
  if (!['ON', 'CA', 'US', 'intl'].includes(region) || !['base', 'addon'].includes(type)) return;
  const floatVal = Math.max(0, parseFloat(val) || 0);
  changeBook(activeBook, 'Shipping prices changed', (s) => { (s.shippingRates ||= bookShippingRates(s))[region][type] = floatVal; });
  screens.renderShippingAnalysisHub();
}

/** What a book charges for shipping, by where it goes. */
function bookShippingRates(s) {
  return s?.shippingRates || {
    ON: { base: 16.00, addon: 10.00 },
    CA: { base: 20.00, addon: 10.00 },
    US: { base: 25.00, addon: 10.00 },
    intl: { base: 25.00, addon: 10.00 }
  };
}

function applySmartShippingRates(region, base, addon, bookId = activeBook) {
  if (!['ON', 'CA', 'US', 'intl'].includes(region)) return;
  const { saved } = changeBook(bookId, 'Shipping prices changed', (s) => { Object.assign((s.shippingRates ||= bookShippingRates(s))[region], { base, addon }); });
  screens.renderShippingAnalysisHub();
  showToast(`Applied recommended rates for ${region === 'ON' ? 'Ontario' : region === 'CA' ? 'Rest of Canada' : region === 'US' ? 'United States' : 'International'}`);
  return saved;
}

function buildShippingInsightsHtml(allOrders, shippoExpenses, carrierTableHtml, splitTableHtml, weightTableHtml) {
  // Calculate smart shipping rate recommendations
  const s = getState();
  const recoData = getSmartShippingRecommendations(allOrders, shippoExpenses);
  const targetRates = bookShippingRates(s);

  const regionMeta = {
    ON: { name: 'Ontario', icon: '🍁', key: 'ON' },
    CA: { name: 'Rest of Canada', icon: '🇨🇦', key: 'CA' },
    US: { name: 'United States', icon: '🇺🇸', key: 'US' },
    intl: { name: 'International', icon: '🌐', key: 'intl' }
  };

  // What customers have actually been charged, from the orders themselves,
  // beside the typed-in "current setup" — which can drift from the website.
  const paidByRegion = {};
  try {
    shippingPriceCheck(websiteOrdersForPricing(), { today: today(), minOrders: 3 })
      .forEach(r => { paidByRegion[r.region] = r; });
  } catch (_) { /* a pricing hint must never stop the page drawing */ }

  let columnsHtml = '';
  Object.keys(regionMeta).forEach(key => {
    columnsHtml = regionColumn({ recoData, targetRates, regionMeta, paidByRegion, columnsHtml, key });
  });

  let bookOptionsHtml = '';
  BOOK_LIST.forEach(b => {
    const wStr = b.shipWeight ? `${b.shipWeight} ${b.shipWeightUnit || 'kg'}` : 'unknown';
    bookOptionsHtml += `<option value="${escapeHtml(b.id)}">${escapeHtml(b.title)} (${wStr})</option>`;
  });

  // ── Render complete layout ──
  const activeBookIdForWeight = shipAnalysisBookFilter;
  const filteredBookForWeight = activeBookIdForWeight !== 'all' ? BOOK_LIST.find(b => b.id === activeBookIdForWeight) : null;
  const bookWeightKg = getWeightInKg(1, filteredBookForWeight || BOOK_LIST[0]);

  const weightOverride = getShipWeightOverride();
  const recoMode = getShipRecoMode();
  const recoPercentile = getShipRecoPercentile();
  const isInsightsOpen = storageRead(`lm-ship-insights-open-${shipAnalysisBookFilter}`) !== 'false';

  const explanationText = explainAdvice(recoMode, recoPercentile);

  const sandboxHtml = sandboxHtmlFor(bookOptionsHtml);

  const insightsHtml = `
    <details class="shipping-pnl-insights" ${isInsightsOpen ? 'open' : ''} ${on.toggle('onShipInsightsToggle', now('open'))} style="margin-bottom: 24px !important;">
      <summary>
        <span>
          <span class="shipping-pnl-eyebrow">Insights</span>
          <strong>Smart rate recommendations and live simulation sandbox</strong>
        </span>
        <span class="shipping-pnl-disclosure">Show analysis ▼</span>
      </summary>

      <section class="shipping-reco-container" style="background:var(--os-tile); border:1px solid var(--os-hair); border-radius:var(--os-r-tile); padding:20px; margin:20px; box-shadow:var(--os-modal-shadow);">
        <div style="display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:18px; flex-wrap:wrap; gap:12px;">
          <div>
            <h3 style="font-family:var(--os-font); font-size:20px; color:var(--os-ink); margin:0; display:flex; align-items:center; gap:8px; font-weight:700;">
              <span>🪄</span> Smart Shipping Rate Recommendations
            </h3>
            <p style="font-size:13px; color:var(--os-muted); margin:4px 0 0; line-height:1.5; max-width:650px;">
              ${explanationText}
            </p>
          </div>
          <div style="background:var(--os-inset); padding:8px 12px; border-radius:var(--os-r-field); border:1px solid var(--os-hair); font-size:12.5px; color:var(--os-second); display:flex; align-items:center; gap:12px; font-weight:600; flex-wrap:wrap;">
            <div style="display:flex; align-items:center; gap:4px;">
              <span style="font-size:14px;">⚖️</span> Weight Profile:
              <select id="ship-reco-weight-select" ${on.change('onShipRecoWeightSelectChange', now('value'))} style="padding:4px 8px; font-size:12.5px; border:1px solid var(--os-hair); border-radius:var(--os-r-field); background:var(--os-tile); color:var(--os-ink); outline:none; font-weight:600; cursor:pointer; margin-left:4px;">
                <option value="default" ${weightOverride === 'default' ? 'selected' : ''}>Book Weight (${bookWeightKg.toFixed(2)} kg)</option>
                <option value="under_0.5" ${weightOverride === 'under_0.5' ? 'selected' : ''}>Under 0.5 kg (0.3 kg)</option>
                <option value="0.5_1" ${weightOverride === '0.5_1' ? 'selected' : ''}>0.5 - 1 kg (0.8 kg)</option>
                <option value="1_2" ${weightOverride === '1_2' ? 'selected' : ''}>1 - 2 kg (1.5 kg)</option>
                <option value="over_2" ${weightOverride === 'over_2' ? 'selected' : ''}>Over 2 kg (2.5 kg)</option>
                <option value="custom" ${!['default','under_0.5','0.5_1','1_2','over_2'].includes(weightOverride) ? 'selected' : ''}>Custom Weight...</option>
              </select>
              <input id="ship-reco-custom-weight-input" type="number" inputmode="decimal" step="0.1" min="0.01" value="${!['default','under_0.5','0.5_1','1_2','over_2'].includes(weightOverride) ? parseFloat(weightOverride).toFixed(2) : bookWeightKg.toFixed(2)}"
                ${on.change('onShipRecoCustomWeightChange', now('value'))}
                style="display:${!['default','under_0.5','0.5_1','1_2','over_2'].includes(weightOverride) ? 'inline-block' : 'none'}; width:60px; padding:3px 6px; font-size:12.5px; border:1px solid var(--os-hair); border-radius:var(--os-r-field); text-align:right; font-family:var(--os-font); outline:none; margin-left:4px;" />
              <span style="font-size:12.5px; color:var(--os-muted); font-weight:400; margin-left:4px;">(${recoData.bandName})</span>
            </div>

            <div style="border-left:1px solid var(--os-hair); height:16px;"></div>

            <div style="display:flex; align-items:center; gap:4px;">
              <span style="font-size:14px;">⚙️</span> Methodology:
              <select id="ship-reco-mode-select" ${on.change('onShipRecoModeChange', now('value'))} style="padding:4px 8px; font-size:12.5px; border:1px solid var(--os-hair); border-radius:var(--os-r-field); background:var(--os-tile); color:var(--os-ink); outline:none; font-weight:600; cursor:pointer; margin-left:4px;">
                <option value="blended" ${recoMode === 'blended' ? 'selected' : ''}>Blended (History + CP)</option>
                <option value="cpost" ${recoMode === 'cpost' ? 'selected' : ''}>Canada Post Only</option>
              </select>
            </div>

            <div style="border-left:1px solid var(--os-hair); height:16px;"></div>

            <div style="display:flex; align-items:center; gap:4px; opacity:${recoMode === 'cpost' ? '0.5' : '1'};">
              <span style="font-size:14px;">🎯</span> Risk Profile:
              <select id="ship-reco-percentile-select" ${on.change('onShipRecoPercentileChange', now('value'))} ${recoMode === 'cpost' ? 'disabled' : ''} style="padding:4px 8px; font-size:12.5px; border:1px solid var(--os-hair); border-radius:var(--os-r-field); background:var(--os-tile); color:var(--os-ink); outline:none; font-weight:600; cursor:${recoMode === 'cpost' ? 'not-allowed' : 'pointer'}; margin-left:4px;">
                <option value="90" ${recoPercentile === 90 ? 'selected' : ''}>Conservative (90th %)</option>
                <option value="75" ${recoPercentile === 75 ? 'selected' : ''}>Balanced (75th %)</option>
                <option value="50" ${recoPercentile === 50 ? 'selected' : ''}>Aggressive (50th %)</option>
              </select>
            </div>
          </div>
        </div>
        <div class="shipping-reco-grid" style="display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:16px;">
          ${columnsHtml}
        </div>
      </section>

      ${sandboxHtml}
    </details>
  `;

  const statsHtml = statsHtmlFor(carrierTableHtml, splitTableHtml, weightTableHtml);


  return { insightsHtml, statsHtml };
}

/** Try a price before using it. */
function sandboxHtmlFor(bookOptionsHtml) {
  const sandboxHtml = `
    <section class="shipping-reco-container" style="background:var(--os-inset); border:1px solid var(--os-hair); border-radius:var(--os-r-tile); padding:20px; margin:0 20px 20px 20px; box-shadow:var(--os-menu-shadow);">
      <h3 style="font-family:var(--os-font); font-size:19px; color:var(--os-ink); margin:0 0 6px; font-weight:700;">
        🧪 Live Rate Simulation Sandbox
      </h3>
      <p style="font-size:13px; color:var(--os-muted); margin:0 0 16px; line-height:1.5;">
        Test how your current and recommended shipping rates perform against actual weight calculations and estimated postage costs.
      </p>

      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(280px, 1fr)); gap:20px; align-items:start;">
        <!-- Controls -->
        <div style="display:flex; flex-direction:column; gap:12px;">
          <div class="form-group" style="margin:0;">
            <label style="font-size:12.5px; font-weight:700;  color:var(--os-muted); margin-bottom:4px; display:block;">Select Book</label>
            <select id="sim-book-select" ${on.change('updateShippingSimulation')} style="width:100%; padding:8px 12px; font-size:13px; border:1px solid var(--os-hair); border-radius:var(--os-r-field); background:var(--os-tile); color:var(--os-ink); outline:none; font-weight:600; cursor:pointer;">
              ${bookOptionsHtml}
            </select>
          </div>

          <div style="display:flex; gap:12px;">
            <div class="form-group" style="flex:1; margin:0;">
              <label style="font-size:12.5px; font-weight:700;  color:var(--os-muted); margin-bottom:4px; display:block;">Quantity</label>
              <input type="number" inputmode="numeric" id="sim-qty-input" value="1" min="1" max="100" ${on.input('updateShippingSimulation')} style="width:100%; padding:8px 12px; font-size:13px; border:1px solid var(--os-hair); border-radius:var(--os-r-field); background:var(--os-tile); color:var(--os-ink); outline:none; text-align:right; font-family:var(--os-font);" />
            </div>
            <div class="form-group" style="flex:1; margin:0;">
              <label style="font-size:12.5px; font-weight:700;  color:var(--os-muted); margin-bottom:4px; display:block;">Destination</label>
              <select id="sim-region-select" ${on.change('updateShippingSimulation')} style="width:100%; padding:8px 12px; font-size:13px; border:1px solid var(--os-hair); border-radius:var(--os-r-field); background:var(--os-tile); color:var(--os-ink); outline:none; font-weight:600; cursor:pointer;">
                <option value="ON">Ontario 🍁</option>
                <option value="CA">Rest of Canada 🇨🇦</option>
                <option value="US">United States 🇺🇸</option>
                <option value="intl">International 🌐</option>
              </select>
            </div>
          </div>

          <div style="display:flex; gap:12px;">
            <div class="form-group" style="flex:1; margin:0;">
              <label style="font-size:12.5px; font-weight:700;  color:var(--os-muted); margin-bottom:4px; display:block;">Packaging Tare</label>
              <select id="sim-tare-select" ${on.change('updateShippingSimulation')} style="width:100%; padding:8px 12px; font-size:13px; border:1px solid var(--os-hair); border-radius:var(--os-r-field); background:var(--os-tile); color:var(--os-ink); outline:none; font-weight:600; cursor:pointer;">
                <option value="0">None (0 g)</option>
                <option value="0.05" selected>Bubble Mailer (+50 g)</option>
                <option value="0.15">Cardboard Box (+150 g)</option>
                <option value="0.30">Heavy Box (+300 g)</option>
              </select>
            </div>
            <div class="form-group" style="flex:1; margin:0;">
              <label style="font-size:12.5px; font-weight:700;  color:var(--os-muted); margin-bottom:4px; display:block;">
                Manual Weight <span style="font-weight:400; text-transform:none; color:var(--os-muted);">(kg)</span>
              </label>
              <input type="number" inputmode="decimal" id="sim-weight-override" placeholder="Auto-calculated" step="0.05" min="0" ${on.input('updateShippingSimulation')} style="width:100%; padding:8px 12px; font-size:13px; border:1px solid var(--os-hair); border-radius:var(--os-r-field); background:var(--os-tile); color:var(--os-ink); outline:none; text-align:right; font-family:var(--os-font);" />
            </div>
          </div>

          <div class="form-group" style="margin:0;">
            <label style="font-size:12.5px; font-weight:700;  color:var(--os-muted); margin-bottom:4px; display:block;">
              Custom Postage Override <span style="font-weight:400; text-transform:none; color:var(--os-muted);">(optional)</span>
            </label>
            <input type="number" inputmode="decimal" id="sim-postage-override" placeholder="Use default band fallback" step="0.50" min="0" ${on.input('updateShippingSimulation')} style="width:100%; padding:8px 12px; font-size:13px; border:1px solid var(--os-hair); border-radius:var(--os-r-field); background:var(--os-tile); color:var(--os-ink); outline:none; text-align:right; font-family:var(--os-font);" />
          </div>
        </div>

        <!-- Results -->
        <div id="sim-results-panel" style="background:var(--os-tile); border:1px solid var(--os-hair); border-radius:var(--os-r-field); padding:16px; min-height:190px; display:flex; flex-direction:column; justify-content:space-between; box-shadow:none;">
          <!-- Will be populated dynamically via updateShippingSimulation() -->
        </div>
      </div>
    </section>
  `;
  return sandboxHtml;
}

/** One part of the world: what it costs to send there and what to charge. */
function regionColumn({ recoData, targetRates, regionMeta, paidByRegion, columnsHtml, key }) {
  const meta = regionMeta[key];
  const data = recoData.results[key];
  const paidInfo = paidByRegion[key];
  const current = targetRates[key] || { base: 0, addon: 0 };
  const currentBase = current.base;
  const currentAddon = current.addon;
  const recoBase = data.recoBase;
  const recoAddon = data.recoAddon;

  let statusBadgeHtml = '';
  let borderStyle = 'border:1px solid var(--os-hair);';
  if (data.N === 0) {
    statusBadgeHtml = `<span style="background:rgba(107,102,94,0.08); color:var(--os-muted); font-size:12.5px; font-weight:700; padding:2px 8px; border-radius:var(--os-r-pill); border:1px solid rgba(107,102,94,0.15);">Default</span>`;
  } else if (currentBase < recoBase) {
    statusBadgeHtml = `<span style="background:rgba(201,75,50,0.08); color:var(--os-text-bad); font-size:12.5px; font-weight:700; padding:2px 8px; border-radius:var(--os-r-pill); border:1px solid rgba(201,75,50,0.15);">⚠️ Undercharged</span>`;
    borderStyle = 'border:1px solid rgba(201,75,50,0.3); box-shadow:var(--os-menu-shadow);';
  } else {
    statusBadgeHtml = `<span style="background:rgba(29,122,74,0.08); color:var(--os-text-good); font-size:12.5px; font-weight:700; padding:2px 8px; border-radius:var(--os-r-pill); border:1px solid rgba(29,122,74,0.15);">✓ Optimized</span>`;
  }

  const confidenceColor = data.confidence === 'High' ? 'var(--os-text-good)' : data.confidence === 'Medium' ? 'var(--os-ink)' : 'var(--os-muted)';
  const avgCostStr = data.avgCost !== null ? `$${data.avgCost.toFixed(2)} CAD` : '—';
  const p90CostStr = data.p90Cost !== null ? `$${data.p90Cost.toFixed(2)} CAD` : '—';

  columnsHtml += `
      <div class="shipping-reco-col" style="background:var(--os-inset); border-radius:var(--os-r-field); padding:18px; display:flex; flex-direction:column; justify-content:space-between; position:relative; overflow:hidden; min-height:330px; transition: all 0.2s ease-in-out; ${borderStyle}">
        <div>
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
            <h4 style="font-size:14px; font-weight:700; color:var(--os-ink); margin:0; display:flex; align-items:center; gap:6px;">
              <span style="font-size:16px;">${meta.icon}</span> ${meta.name}
            </h4>
            ${statusBadgeHtml}
          </div>

          <div style="background:var(--os-tile); border:1px solid var(--os-hair); border-radius:var(--os-r-field); padding:10px 12px; margin-bottom:14px; box-shadow:inset 0 1px 3px rgba(0,0,0,0.02);">
            <label style="font-size:12.5px; font-weight:700; color:var(--os-muted); display:block; margin-bottom:4px;">Recommended Rate</label>
            <div style="display:flex; justify-content:space-between; align-items:baseline;">
              <span style="font-size:19px; font-weight:800; color:var(--os-ink);">$${recoBase.toFixed(2)} <span style="font-size:12.5px; font-weight:400; color:var(--os-muted);">base</span></span>
              <span style="font-size:14px; font-weight:600; color:var(--os-second);">+$${recoAddon.toFixed(2)} <span style="font-size:12.5px; font-weight:400; color:var(--os-muted);">add-on</span></span>
            </div>
          </div>

          <div style="font-size:12.5px; color:var(--os-muted); margin-bottom:16px; line-height:1.7;">
            <div style="display:flex; justify-content:space-between; border-bottom:1px solid rgba(0,0,0,0.04); padding-bottom:3px;">
              <span>Confidence:</span>
              <span style="font-weight:700; color:${confidenceColor};">${data.confidence}</span>
            </div>
            <div style="display:flex; justify-content:space-between; border-bottom:1px solid rgba(0,0,0,0.04); padding-bottom:3px; margin-top:3px;">
              <span>Historical labels:</span>
              <strong style="color:var(--os-ink);">${data.N}</strong>
            </div>
            <div style="display:flex; justify-content:space-between; border-bottom:1px solid rgba(0,0,0,0.04); padding-bottom:3px; margin-top:3px;">
              <span>Avg postage cost:</span>
              <strong style="color:var(--os-ink);">${avgCostStr}</strong>
            </div>
            <div style="display:flex; justify-content:space-between; padding-bottom:3px; margin-top:3px;">
              <span>90th percentile cost:</span>
              <strong style="color:var(--os-ink);">${p90CostStr}</strong>
            </div>
            ${paidInfo ? `
            <div class="ship-reco-paid${paidInfo.undercharging ? ' is-short' : ''}">
              <span>Customers actually paid:</span>
              <strong class="tnum">$${paidInfo.typicalPaid.toFixed(2)}</strong>
            </div>
            ${paidInfo.undercharging ? `<p class="ship-reco-paid-note">About $${paidInfo.shortBy.toFixed(2)} less than a typical label to ${escapeHtml(REGION_NAMES[key])} over the last six months.</p>` : ''}` : ''}
          </div>
        </div>

        <div style="border-top:1px solid var(--os-hair); padding-top:12px; margin-top:auto;">
          <label style="font-size:12.5px; font-weight:700; color:var(--os-muted); display:block; margin-bottom:8px;">Current Store Setup</label>
          <div style="display:flex; gap:6px; align-items:center; margin-bottom:10px;">
            <div style="flex:1;">
              <span style="font-size:12.5px; color:var(--os-second); display:block; margin-bottom:2px;">Base ($)</span>
              <input type="number" inputmode="decimal" step="0.50" min="0" value="${currentBase.toFixed(2)}"
                ${on.blur('updateManualShippingRates', String(meta.key), 'base', now('value'))}
                style="width:100%; padding:6px 8px; font-size:13px; border:1px solid var(--os-hair); border-radius:var(--os-r-field); background:var(--os-tile); color:var(--os-ink); text-align:right; font-family:var(--os-font); outline:none;" />
            </div>
            <div style="flex:1;">
              <span style="font-size:12.5px; color:var(--os-second); display:block; margin-bottom:2px;">Add-on ($)</span>
              <input type="number" inputmode="decimal" step="0.50" min="0" value="${currentAddon.toFixed(2)}"
                ${on.blur('updateManualShippingRates', String(meta.key), 'addon', now('value'))}
                style="width:100%; padding:6px 8px; font-size:13px; border:1px solid var(--os-hair); border-radius:var(--os-r-field); background:var(--os-tile); color:var(--os-ink); text-align:right; font-family:var(--os-font); outline:none;" />
            </div>
          </div>
          <button class="btn sm ghost" ${on.click('applySmartShippingRates', String(meta.key), recoBase, recoAddon)}
            style="width:100%; font-size:12.5px; padding:4px; border-radius:var(--os-r-field); text-align:center; font-weight:600; display:flex; align-items:center; justify-content:center; gap:4px; height:28px; border:1px dashed var(--os-hair); cursor:pointer;">
            ⚡ Apply Recommended
          </button>
        </div>
      </div>
    `;
  return columnsHtml;
}

/** Says how the advice was worked out. */
function explainAdvice(recoMode, recoPercentile) {
  let pctLabel = '75th';
  if (recoPercentile === 90) pctLabel = '90th';
  else if (recoPercentile === 50) pctLabel = '50th';

  let explanationText = `Analyzes historical shipping labels and order quantities to calculate optimized rates. Base price targets the ${pctLabel} percentile of actual postage for outlier coverage; add-ons reflect average incremental weight costs.`;
  if (recoMode === 'cpost') {
    explanationText = `Using fixed Canada Post flat-rates. Risk profiles and statistical percentiles are inactive when not using blended history.`;
  }
  return explanationText;
}

/** The figures at the top. */
function statsHtmlFor(carrierTableHtml, splitTableHtml, weightTableHtml) {
  const statsHtml = `
    <div class="shipping-pnl-insights" style="margin-bottom: 24px !important; padding: 0;">
      <div class="shipping-pnl-insights-grid" style="border-top: none;">
        <section class="shipping-pnl-insight-card">
          <h3>Carrier efficiency</h3>
          ${carrierTableHtml}
        </section>
        <section class="shipping-pnl-insight-card">
          <h3>Destination mix</h3>
          ${splitTableHtml}
        </section>
        <section class="shipping-pnl-insight-card">
          <h3>Weight-band cost</h3>
          ${weightTableHtml}
        </section>
      </div>
    </div>
  `;
  return statsHtml;
}

function updateShippingSimulation() {
  const bookSelect = $('sim-book-select');
  const qtyInput = $('sim-qty-input');
  const regionSelect = $('sim-region-select');
  const postageOverride = $('sim-postage-override');
  const simResultsPanel = $('sim-results-panel');

  if (!bookSelect || !qtyInput || !regionSelect || !simResultsPanel) return;

  const bookId = bookSelect.value;
  const qty = Math.max(1, parseInt(qtyInput.value, 10) || 1);
  const region = regionSelect.value;
  const customPostage = postageOverride && postageOverride.value ? parseFloat(postageOverride.value) : null;

  const book = BOOK_LIST.find(b => b.id === bookId);
  if (!book) {
    draw(simResultsPanel, '<div style="color:var(--os-muted); font-style:italic;">Select a valid book to simulate.</div>');
    return;
  }

  const weightOverrideInput = $('sim-weight-override');
  const manualWeightKg = weightOverrideInput && weightOverrideInput.value !== '' ? parseFloat(weightOverrideInput.value) : null;

  const tareSelect = $('sim-tare-select');
  const tareKg = tareSelect ? (parseFloat(tareSelect.value) || 0) : 0;

  const bookWeightKg = getWeightInKg(qty, book);
  const calculatedActualWeightKg = bookWeightKg + tareKg;
  const totalActualWeightKg = (manualWeightKg !== null && !isNaN(manualWeightKg) && manualWeightKg >= 0)
    ? manualWeightKg
    : calculatedActualWeightKg;

  // Canada Post Volumetric Weight formula: (L x W x H in cm) / 5000
  const lengthCm = Number(book.lengthCm || book.length) || 23;
  const widthCm = Number(book.widthCm || book.width) || 15;
  const singleThicknessCm = Number(book.thicknessCm || book.thickness || book.depth) || 2.0;
  const totalHeightCm = singleThicknessCm * qty + (tareKg > 0 ? 1.5 : 0);
  const volumetricWeightKg = (lengthCm * widthCm * totalHeightCm) / 5000;

  // Canada Post charges based on the greater of actual physical weight or volumetric weight
  const billedWeightKg = Math.max(totalActualWeightKg, volumetricWeightKg);
  const billedWeightLbs = billedWeightKg * 2.20462;
  const isVolumetricBilled = volumetricWeightKg > totalActualWeightKg;

  let weightBandLabel = 'Under 0.5 kg';
  if (billedWeightKg >= 2) weightBandLabel = 'Over 2 kg';
  else if (billedWeightKg > 1) weightBandLabel = '1 - 2 kg';
  else if (billedWeightKg >= 0.5) weightBandLabel = '0.5 - 1 kg';

  // The panel shows the estimated postage for the simulated parcel. Two further
  // blocks used to sit here computing the current store charge and a
  // recommended charge, and nothing ever read either one — the comparison they
  // were for was never wired into the markup. The recommended side scanned
  // every book's full sales history and ran getSmartShippingRecommendations()
  // on every keystroke in the simulator to produce a number that was discarded.
  // Estimated Postage Cost
  const fallback = getFallbackRates(region, billedWeightKg);
  const estimatedPostage = fallback.base;
  const postageCost = customPostage !== null && !isNaN(customPostage) ? customPostage : estimatedPostage;


  // Not fmt(): this panel prints "$12.00 CAD" (symbol and code, no grouping).
  const formatCcy = (val) => `$${val.toFixed(2)} CAD`;

  draw(simResultsPanel, `
    <div style="display:flex; flex-direction:column; gap:12px; height:100%; justify-content:space-between;">
      <div>
        <!-- Billed Weight & Band Meta Bar -->
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px; border-bottom:1px solid var(--os-hair); padding-bottom:6px; flex-wrap:wrap; gap:6px;">
          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
            <span style="font-size:12.5px; font-weight:700; color:var(--os-muted);  ">Canada Post Billed Weight</span>
            <span style="background:var(--os-inset); border:1px solid var(--os-hair); border-radius:var(--os-r-pill); padding:2px 8px; font-size:12.5px; font-weight:700; color:var(--os-second);">🏷️ Band: ${weightBandLabel}</span>
            ${isVolumetricBilled
              ? `<span style="background:rgba(232, 64, 42,0.15); border:1px solid var(--os-line); border-radius:var(--os-r-pill); padding:2px 8px; font-size:12.5px; font-weight:700; color:var(--os-ink);" title="Volumetric weight exceeds actual weight (L x W x H / 5000)">📐 Volumetric Billed (${volumetricWeightKg.toFixed(2)} kg)</span>`
              : `<span style="background:rgba(0,120,60,0.08); border:1px solid rgba(0,120,60,0.2); border-radius:var(--os-r-pill); padding:2px 8px; font-size:12.5px; font-weight:700; color:var(--os-text-good);">⚖️ Actual Weight</span>`
            }
          </div>
          <span style="font-family:var(--os-font); font-size:13px; font-weight:700; color:var(--os-ink);">${billedWeightKg.toFixed(3)} kg (${billedWeightLbs.toFixed(2)} lbs)</span>
        </div>

        <!-- HERO CARD: Est. Postage Cost (Primary Focal Point) -->
        <div style="background:linear-gradient(135deg, rgba(26,77,46,0.07), rgba(26,77,46,0.02)); border:1.5px solid var(--os-text-good); border-radius:var(--os-r-field); padding:16px; display:flex; justify-content:space-between; align-items:center; box-shadow:none;">
          <div>
            <div style="display:flex; align-items:center; gap:6px; margin-bottom:2px;">
              <span style="font-size:12.5px; font-weight:800;  color:var(--os-text-good);">Est. Postage Cost (${escapeHtml(region)})</span>
              <span style="background:rgba(26,77,46,0.1); color:var(--os-text-good); font-size:12.5px; font-weight:700; padding:1px 6px; border-radius:var(--os-r-pill);">🚚 Tracked</span>
            </div>
            <div style="font-family:var(--os-font); font-size:24px; font-weight:800; color:var(--os-ink); line-height:1.1;">
              ${formatCcy(postageCost)}
            </div>
            ${billedWeightKg < 0.5 && qty === 1
              ? `<div style="color:var(--os-text-good); font-size:12.5px; font-weight:600; margin-top:6px; display:flex; gap:4px; align-items:center;">
                   <span>💡</span> <span>Canada Post Lettermail eligible (if thickness &lt; 2cm).</span>
                 </div>`
              : ''
            }
          </div>
          <div style="text-align:right;">
            <span style="font-size:12.5px; color:var(--os-muted); display:block;">Carrier</span>
            <strong style="font-size:14px; color:var(--os-ink); font-weight:700;">Canada Post</strong>
          </div>
        </div>
      </div>
    </div>
  `);
}

export {
  applySmartShippingRates,
  bookShippingRates,
  buildShippingInsightsHtml,
  getFallbackRates,
  getMean,
  getPercentile,
  getShipRecoMode,
  getShipRecoPercentile,
  getShipWeightOverride,
  getSmartShippingRecommendations,
  onShipInsightsToggle,
  onShipRecoCustomWeightChange,
  onShipRecoModeChange,
  onShipRecoPercentileChange,
  onShipRecoWeightSelectChange,
  setShipRecoPercentile,
  updateManualShippingRates,
  updateShippingSimulation,
};
