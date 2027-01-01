// Parcels leaving the country: who pays the duty, the customs form's figures,
// the Zonos declaration and what the shop still needs before a real label.
import {
  resolveCanadaPostCredentials, validateCanadaPostAccount, validateDeclarationId,
} from '../lib/carriers/canadapost.js';
import { normalizeCountryCode, resolveCountryCode } from '../lib/countries.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { assessLiveShippingReadiness, inspectZonosAccountKey } from '../lib/shipping-readiness.js';
import {
  buildZonosPrepayDeepLink, calculateZonosLandedCost, DEFAULT_ZONOS_API_KEY, estimateOfflineLandedCost,
  formatDeclarationId, resolveDutyPrepaymentRoute,
} from '../lib/zonos.js';
import { on } from '../lib/actions.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { showToast } from '../lib/toast.js';
import { savedShippingOrigin } from './ship-form-values.js';
import { storageRead, storageSet } from '../data/device.js';

function isInternationalShipment(fromCountry, toCountry) {
  return normalizeCountryCode(fromCountry) !== normalizeCountryCode(toCountry);
}

function readShippoCustomsValue(id, fallback) {
  const value = $(id)?.value;
  return String(value || fallback).trim();
}

// Canada Post stopped accepting DDU for US-bound shipments on 2025-08-29: the
// rate call still returns Tracked Packet / Small Packet USA happily, and only
// the label purchase fails with "Service not available to US for DDU
// shipments". So the destination, not the rate list, has to pick the incoterm.
function resolveShippoIncoterm(destCountryCode) {
  const choice = String($('sp-incoterm')?.value || 'auto');
  if (choice !== 'auto') return choice;
  return normalizeCountryCode(destCountryCode) === 'US' ? 'DDP' : 'DDU';
}

const INCOTERM_PREF_PREFIX = 'lm-shippo-incoterm-';

// A deliberate DDU choice for, say, the UK should survive a reload the same way
// the saved origin does — but it is remembered per destination country, so it
// can never silently carry a non-DDP choice over to a US shipment.
function loadShippoIncotermPreference(destCountryCode) {
  const country = normalizeCountryCode(destCountryCode);
  if (!country) return;
  const select = $('sp-incoterm');
  if (!select) return;
  let stored = '';
  stored = storageRead(`${INCOTERM_PREF_PREFIX}${country}`) || '';
  const allowed = Array.from(select.options).map(option => option.value);
  select.value = allowed.includes(stored) ? stored : 'auto';
  renderShippoIncotermHint();
}

function saveShippoIncotermPreference(destCountryCode) {
  const country = normalizeCountryCode(destCountryCode);
  const choice = String($('sp-incoterm')?.value || 'auto');
  if (!country) return;
  storageSet(`${INCOTERM_PREF_PREFIX}${country}`, choice);
}

function onShippoDestCountryChange() {
  loadShippoIncotermPreference($('st-country')?.value || '');
  const sfCountryCode = $('sf-country')?.value || 'CA';
  const stCountryCode = resolveCountryCode($('st-country')?.value || '');

  // No country chosen yet: nothing to prepay or estimate duties for.
  if (!stCountryCode) {
    for (const id of ['us-zonos-duty-card', 'zonos-duty-card']) {
      const el = $(id);
      if (el) el.style.display = 'none';
    }
    return;
  }

  // Toggle US Zonos Duty Prepayment Card
  const usCard = $('us-zonos-duty-card');
  if (usCard) {
    if (stCountryCode === 'US') {
      usCard.style.display = 'block';
    } else {
      usCard.style.display = 'none';
    }
  }

  if (isInternationalShipment(sfCountryCode, stCountryCode)) {
    calculateZonosDutiesHandler().catch(() => {});
  } else {
    const card = $('zonos-duty-card');
    if (card) card.style.display = 'none';
  }
}

function onZonosDeclarationIdInput(val) {
  const input = $('sp-zonos-declaration-id');
  const formatted = formatDeclarationId(val);
  if (input && input.value !== formatted) input.value = formatted;

  const pill = $('us-zonos-status-pill');
  const hint = $('zonos-decl-validation-hint');
  const counter = $('us-zonos-char-counter');
  const isValid = validateDeclarationId(formatted);

  if (counter) {
    counter.textContent = `${formatted.length}/13`;
    counter.classList.toggle('is-valid', isValid);
  }

  if (pill) {
    if (isValid) {
      // "Format OK", not "Ready". Nothing here has spoken to Zonos: this check
      // counts 13 characters, and thirteen characters typed at random pass it
      // exactly as well as a real declaration does. Calling that "Ready" told
      // the owner the duty was sorted when all that was known was the shape of
      // the code, and a mistyped one fails silently at the border weeks later.
      pill.className = 'pill green';
      pill.textContent = '✓ Format OK';
    } else if (formatted.length > 0) {
      pill.className = 'pill amber';
      pill.textContent = `● ${formatted.length}/13 Characters`;
    } else {
      pill.className = 'pill amber';
      pill.textContent = '● Declaration Required';
    }
  }

  if (hint) {
    hint.textContent = isValid
      ? 'Right shape — but only Zonos knows if it is real and paid. Paste it from your Prepay order history rather than typing it.'
      : '13 alphanumeric characters required';
    hint.classList.toggle('is-valid', isValid);
    hint.style.color = isValid ? 'var(--os-text-good)' : 'var(--os-muted)';
  }
}

async function pasteZonosDeclarationId() {
  try {
    const text = await navigator.clipboard.readText();
    if (text) {
      const clean = formatDeclarationId(text);
      const input = $('sp-zonos-declaration-id');
      if (input) {
        input.value = clean;
        onZonosDeclarationIdInput(clean);
        showToast(`Pasted Declaration ID: ${clean}`);
      }
    }
  } catch (_) {
    showToast('Please paste the 13-character ID manually into the input', 'warn');
  }
}

/**
 * The Zonos Verified Account key, as saved by the Tax Centre.
 *
 * This is what makes the whole flow automatic: sent as X-CPC-Zonos-Key on the
 * shipment call, it lets Canada Post issue the Declaration ID and bill the duty.
 * It was previously read here under a name nothing ever wrote
 * (`cpZonosAccountKey`, while the Tax Centre saves `zonosAccountKey`), so the
 * key was always blank and the automated route never once fired. The old name is
 * still read as a fallback in case anything stored one under it.
 */
function getZonosAccountKey() {
  return String(
    TAX_CENTER.settings?.zonosAccountKey
    || TAX_CENTER.settings?.cpZonosAccountKey
    || ''
  ).trim();
}

/**
 * Everything the live-readiness check needs, read from the form and settings.
 *
 * The sender and recipient panels live on the shipping tab and the credentials
 * on the Tax Centre tab, but both are in the same document, so this answers the
 * same way from either screen.
 */
function currentLiveReadiness() {
  const settings = TAX_CENTER.settings || {};
  const credentials = resolveCanadaPostCredentials(settings);
  const accountAudit = validateCanadaPostAccount({ ...credentials, isTest: credentials.isTest });

  // Prefer what is on the form; fall back to what was saved, so the answer is
  // the same whether this runs from the shipping screen or the Tax Centre.
  const saved = savedShippingOrigin();
  const field = (id, fallback) => ($(id)?.value?.trim() || fallback || '');

  return assessLiveShippingReadiness({
    settings,
    credentials,
    accountAudit,
    sender: {
      name: field('sf-name', saved.name),
      phone: field('sf-phone', saved.phone),
      address1: ($('sf-street1')?.value || $('sf-street')?.value || '').trim() || saved.street1,
      city: field('sf-city', saved.city),
      province: field('sf-state', saved.state),
      postalCode: field('sf-zip', saved.zip),
    },
    destination: {
      phone: $('st-phone')?.value?.trim() || '',
      countryCode: normalizeCountryCode($('st-country')?.value) || '',
    },
    dutyRoute: currentDutyPrepaymentRoute(),
  });
}

const READINESS_ICONS = { ok: '✓', warn: '!', blocked: '✕' };

/** The X on the purchased-label summary. The label itself stays in the archive. */
function closePurchasedLabelPanel() {
  const panel = $('cp-purchased-label-panel');
  if (!panel) return;
  panel.innerHTML = '';
  panel.style.display = 'none';
}

/** The X on the go-live checklist; "Check" opens it again. */
function closeLiveReadinessChecklist(hostId = 'cp-live-readiness') {
  const host = $(hostId);
  if (!host) return;
  host.style.display = 'none';
  host.innerHTML = '';
}

/**
 * The go-live checklist: every condition for buying a real label, each with
 * what to do about it. Rendered wherever a host element exists, so the same
 * answer appears on the settings card and on the shipping screen.
 */
function renderLiveReadinessChecklist(hostId = 'cp-live-readiness') {
  const host = $(hostId);
  if (!host) return null;

  const readiness = currentLiveReadiness();
  const blocked = readiness.checks.filter(c => c.status === 'blocked').length;
  const warned = readiness.checks.filter(c => c.status === 'warn').length;

  let headline;
  if (blocked) {
    headline = `<span class="pill red">${blocked} thing${blocked === 1 ? '' : 's'} to fix</span>`
      + '<span class="cp-ready-note">A real label cannot be bought until these are sorted.</span>';
  } else if (readiness.mode === 'test') {
    headline = '<span class="pill gold">Ready, in sandbox</span>'
      + '<span class="cp-ready-note">Everything checks out. Turn off sandbox keys to ship for real.</span>';
  } else {
    headline = '<span class="pill green">Ready to ship live</span>'
      + `<span class="cp-ready-note">Labels bought here are real and charged to your account.${warned ? ` ${warned} thing${warned === 1 ? '' : 's'} worth a look below.` : ''}</span>`;
  }

  draw(host, `
    <div class="cp-ready-head">${headline}
      <button class="card-x" type="button" ${on.click('closeLiveReadinessChecklist', String(hostId))} aria-label="Close checklist">✕</button>
    </div>
    <ul class="cp-ready-list">
      ${readiness.checks.map(c => `
        <li class="cp-ready-item is-${escapeHtml(c.status)}">
          <span class="cp-ready-icon" aria-hidden="true">${READINESS_ICONS[c.status] || '·'}</span>
          <span class="cp-ready-body">
            <strong>${escapeHtml(c.label)}</strong>
            <span class="cp-ready-detail">${escapeHtml(c.detail)}</span>
            ${c.fix ? `<span class="cp-ready-fix">→ ${escapeHtml(c.fix)}</span>` : ''}
          </span>
        </li>
      `).join('')}
    </ul>
  `);
  host.style.display = 'block';
  return readiness;
}

/**
 * Say what the Zonos Account Key in the settings box is, before it is saved.
 *
 * The key is sent as X-CPC-Zonos-Key on every U.S. shipment, so a wrong value
 * pasted here does not fail loudly — Canada Post simply declines to issue the
 * Declaration ID, and the parcel ships with duty unpaid. The commonest mistakes
 * have a recognisable shape (an email address, a Declaration ID in the wrong
 * box), so they are named on the card rather than discovered on a live parcel.
 */
function renderZonosAccountKeyHint() {
  const host = $('tc-zonos-account-key-hint');
  const input = $('tc-zonos-account-key');
  if (!host || !input) return;

  const verdict = inspectZonosAccountKey(input.value);
  if (!verdict.present) {
    host.className = 'tc-form-hint';
    host.textContent = 'Saving a Verified Account key lets Canada Post add the U.S. Declaration ID to every label automatically and bill the duty to Zonos — no per-parcel prepayment.';
    return;
  }
  if (!verdict.plausible) {
    host.className = 'tc-form-hint is-warn';
    host.textContent = `⚠ ${verdict.problem}`;
    return;
  }
  host.className = 'tc-form-hint is-ok';
  host.textContent = '✓ Looks like an Account Key. U.S. parcels will have their duty prepaid automatically once this is saved.';
}

/** Refresh the checklist and say what it found, for the button on the card. */
function checkLiveShippingReadinessHandler() {
  const readiness = renderLiveReadinessChecklist();
  if (!readiness) return;
  if (readiness.blockers.length) {
    showToast(`⚠ ${readiness.blockers.length} thing${readiness.blockers.length === 1 ? '' : 's'} to fix before you can buy a real label`, 'warn');
  } else if (readiness.mode === 'test') {
    showToast('✓ Setup checks out — turn off sandbox keys to ship for real', 'ok');
  } else {
    showToast('✓ Ready to buy real Canada Post labels', 'ok');
  }
}

/** Which duty-prepayment route the shipment in the form will take. */
function currentDutyPrepaymentRoute() {
  return resolveDutyPrepaymentRoute({
    destCountry: normalizeCountryCode($('st-country')?.value) || '',
    accountKey: getZonosAccountKey(),
    declarationId: ($('sp-zonos-declaration-id')?.value || '').trim()
  });
}

async function openZonosPrepayAppHandler() {
  // Prepay has no documented deep-link format, so the form cannot be pre-filled.
  // The parcel's details are copied to the clipboard instead, to be pasted in.
  const qty = Math.max(1, parseInt($('sp-qty')?.value, 10) || 1);
  const unitVal = Math.max(0.01, parseFloat($('sp-customs-value')?.value) || 25);
  const hsCode = ($('sp-customs-hs')?.value || '490199').trim();
  const desc = $('sp-customs-description')?.value || 'Printed books';
  const stZip = $('st-zip')?.value || '';
  const stState = $('st-state')?.value || '';

  const details = [
    `Description: ${desc}`,
    `HS code: ${hsCode}`,
    `Quantity: ${qty}`,
    `Value: CAD $${(unitVal * qty).toFixed(2)}`,
    `Destination: ${[stState, stZip].filter(Boolean).join(' ')} US`
  ].join('\n');

  let copied = false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(details);
      copied = true;
    }
  } catch (_) {}

  const win = window.open(buildZonosPrepayDeepLink(), '_blank', 'noopener');
  if (!win) {
    showToast(copied ? 'Parcel details copied — allow pop-ups to open Zonos Prepay' : 'Allow pop-ups for this site to open Zonos Prepay', 'warn', 6000);
    return;
  }
  showToast(copied ? 'Opened Zonos Prepay — parcel details copied, ready to paste' : 'Opened Zonos Prepay');
}

function onShippoIncotermChange() {
  saveShippoIncotermPreference($('st-country')?.value || '');
  renderShippoIncotermHint();
}

// The customs value input is per copy, but what Shippo declares is the line
// total. Show that total so the declared amount is visible before purchase
// rather than only discoverable in the API payload.
function updateShippoCustomsTotalHint() {
  const hint = $('sp-customs-total');
  if (!hint) return;
  const qty = Math.max(1, parseInt($('sp-qty')?.value, 10) || 1);
  const unitValue = Math.max(0.01, parseFloat($('sp-customs-value')?.value) || 25);
  hint.textContent = qty === 1
    ? `Declared to customs: ${unitValue.toFixed(2)} CAD`
    : `Declared to customs: ${qty} × ${unitValue.toFixed(2)} = ${(unitValue * qty).toFixed(2)} CAD`;
}

function renderShippoIncotermHint() {
  const hint = $('sp-incoterm-hint');
  if (!hint) return;
  const destCountry = normalizeCountryCode($('st-country')?.value || '');
  const originCountry = normalizeCountryCode($('sf-country')?.value || 'CA');
  if (!destCountry || !isInternationalShipment(originCountry, destCountry)) {
    hint.textContent = '';
    return;
  }
  const incoterm = resolveShippoIncoterm(destCountry);
  if (destCountry === 'US' && incoterm !== 'DDP') {
    draw(hint, '<strong style="color:var(--os-text-bad);">Canada Post rejects DDU labels to the US.</strong> Rates will still be quoted, but the purchase will fail — leave this on Auto or DDP for US destinations.');
  } else if (incoterm === 'DDP') {
    hint.textContent = 'DDP: duties and taxes are billed to you, not collected from the buyer on delivery.';
  } else {
    hint.textContent = `${incoterm}: the recipient pays any duties and taxes on delivery.`;
  }
}

async function calculateZonosDutiesHandler(/** @type {{ shippingAmount?: any, carrierName?: any }} */ { shippingAmount, carrierName } = {}) {
  const sfCountryCode = $('sf-country')?.value || 'CA';
  const stCountryCode = $('st-country')?.value || 'US';
  const stState = $('st-state')?.value || '';
  const stZip = $('st-zip')?.value || '';
  const sfState = $('sf-state')?.value || 'QC';
  const sfZip = $('sf-zip')?.value || 'H2X 1Y4';

  const isInternational = isInternationalShipment(sfCountryCode, stCountryCode);
  const card = $('zonos-duty-card');
  if (!card) return;

  if (!isInternational) {
    card.style.display = 'none';
    card.innerHTML = '';
    return;
  }

  const qty = Math.max(1, parseInt($('sp-qty')?.value, 10) || 1);
  const unitValue = Math.max(0.01, parseFloat($('sp-customs-value')?.value) || 25);
  const hsCode = ($('sp-customs-hs')?.value || '490199').trim();
  const description = $('sp-customs-description')?.value || 'Printed books';
  const length = Math.max(0.1, parseFloat($('sp-length')?.value) || 25);
  const width = Math.max(0.1, parseFloat($('sp-width')?.value) || 20);
  const height = Math.max(0.1, parseFloat($('sp-height')?.value) || 2.5);
  const dimUnit = $('sp-dim-unit')?.value || 'cm';
  const weight = Math.max(0.01, parseFloat($('sp-weight')?.value) || 0.5);
  const weightUnit = $('sp-weight-unit')?.value || 'kg';
  const incoterm = resolveShippoIncoterm(stCountryCode);

  const zonosApiKey = TAX_CENTER.settings?.zonosApiKey || DEFAULT_ZONOS_API_KEY;
  const isEnabled = TAX_CENTER.settings?.zonosEnabled !== false;

  card.style.display = 'block';
  draw(card, `
    <div class="zonos-duty-header">
      <div style="display:flex;align-items:center;gap:8px;">
        <span class="zonos-duty-icon">🌐</span>
        <strong>Zonos Cross-Border Duties &amp; Taxes</strong>
      </div>
      <span class="pill gold" style="animation:pulse-glow 1.5s infinite ease-in-out;">Calculating...</span>
    </div>
    <div style="font-size:13px;color:var(--os-muted);margin-top:8px;">Fetching real-time landed cost quote from Zonos GraphQL API for destination (${escapeHtml(stCountryCode)})...</div>
  `);

  const finalShippingAmount = typeof shippingAmount === 'number' ? shippingAmount : 15.00;

  try {
    let result;
    if (zonosApiKey && isEnabled && navigator.onLine) {
      result = await calculateZonosLandedCost({
        apiKey: zonosApiKey,
        origin: { countryCode: sfCountryCode, stateCode: sfState, postalCode: sfZip },
        destination: { countryCode: stCountryCode, stateCode: stState, postalCode: stZip },
        items: [{
          amount: unitValue,
          currencyCode: 'CAD',
          description,
          hsCode,
          quantity: qty
        }],
        parcel: { length, width, height, dimUnit, weight, weightUnit },
        shippingRate: { amount: finalShippingAmount, displayName: carrierName || 'Estimated Postage' },
        incoterm: incoterm === 'auto' ? (stCountryCode === 'US' ? 'DDP' : 'DAP') : incoterm,
        currency: 'CAD'
      });
    } else {
      result = estimateOfflineLandedCost({
        destCountryCode: stCountryCode,
        declaredValueCad: unitValue * qty,
        shippingCostCad: finalShippingAmount
      });
    }

    renderZonosDutyCard(result, { stCountryCode, qty, unitValue, hsCode });
  } catch (err) {
    console.warn('Zonos API calculation fallback:', err);
    const offlineResult = estimateOfflineLandedCost({
      destCountryCode: stCountryCode,
      declaredValueCad: unitValue * qty,
      shippingCostCad: finalShippingAmount
    });
    renderZonosDutyCard(offlineResult, { stCountryCode, qty, unitValue, hsCode, errorNote: err.message });
  }
}

function renderZonosDutyCard(calc = undefined, /** @type {{ stCountryCode?: any, qty?: number, unitValue?: any, hsCode?: any, errorNote?: any }} */ { stCountryCode, qty, unitValue, hsCode, errorNote } = {}) {
  const card = $('zonos-duty-card');
  if (!card) return;
  card.style.display = 'block';

  const isOffline = !!calc.isOfflineEstimate;
  const cur = calc.currencyCode || calc.currency || 'CAD';
  const duty = (calc.dutiesAmount || 0).toFixed(2);
  const tax = (calc.taxesAmount || 0).toFixed(2);
  const fee = (calc.feesAmount || 0).toFixed(2);
  const total = (calc.totalLandedCost || 0).toFixed(2);

  const deMinimisNotes = [];
  if (Array.isArray(calc.deMinimis) && calc.deMinimis.length > 0) {
    calc.deMinimis.forEach(dm => {
      if (dm.note) deMinimisNotes.push(`${dm.type || 'Rule'}: ${dm.note} (${dm.threshold || ''})`);
    });
  } else if (calc.deMinimisNote) {
    deMinimisNotes.push(calc.deMinimisNote);
  }

  const isFree = parseFloat(total) === 0;
  const statusBadge = isOffline
    ? '<span class="pill gray">Offline Estimate</span>'
    : (isFree ? '<span class="pill green">Duty &amp; Tax Free</span>' : '<span class="pill gold">Landed Cost Quoted</span>');

  // ⚡ Bolt Optimization: Replace chained .filter().map().join() passes with a single imperative loop to eliminate intermediate array allocations
  let dutyItemRows = '';
  for (const d of (calc.dutiesBreakdown || [])) {
    if (d.amount > 0) {
      dutyItemRows += `
    <div class="zonos-detail-row">
      <span>${escapeHtml(d.description || 'Duty')} ${d.note ? `<small style="color:var(--os-muted);">(${escapeHtml(d.note)})</small>` : ''}</span>
      <strong class="tnum">${d.amount.toFixed(2)} ${cur}</strong>
    </div>
  `;
    }
  }

  let feeItemRows = '';
  for (const f of (calc.feesBreakdown || [])) {
    if (f.amount > 0) {
      feeItemRows += `
    <div class="zonos-detail-row">
      <span>${escapeHtml(f.description || 'Clearance Fee')}</span>
      <strong class="tnum">${f.amount.toFixed(2)} ${cur}</strong>
    </div>
  `;
    }
  }

  let taxItemRows = '';
  for (const t of (calc.taxesBreakdown || [])) {
    if (t.amount > 0) {
      taxItemRows += `
    <div class="zonos-detail-row">
      <span>${escapeHtml(t.description || 'Import Tax')}</span>
      <strong class="tnum">${t.amount.toFixed(2)} ${cur}</strong>
    </div>
  `;
    }
  }

  draw(card, `
    <div class="zonos-duty-header">
      <div>
        <div class="zonos-duty-title">
          <span class="zonos-duty-icon">🌐</span>
          <strong>Zonos Landed Cost &amp; Duties</strong>
        </div>
        <div style="font-size:12.5px;color:var(--os-muted);margin-top:2px;">
          ${escapeHtml(stCountryCode || 'International')} · HS Code <span class="tnum">${escapeHtml(hsCode || '490199')}</span> · Declared <span class="tnum">${(qty * unitValue).toFixed(2)} ${cur}</span>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:6px;">
        ${statusBadge}
        <button class="btn sm tag" type="button" ${on.click('calculateZonosDutiesHandler')} style="font-size:12.5px;padding:3px 8px;" title="Refresh calculation">↻ Refresh</button>
      </div>
    </div>

    <div class="zonos-duty-metrics">
      <div class="zonos-metric-box">
        <label>Customs Duty</label>
        <span class="zonos-metric-val tnum">${duty} ${cur}</span>
      </div>
      <div class="zonos-metric-box">
        <label>Import VAT / Tax</label>
        <span class="zonos-metric-val tnum">${tax} ${cur}</span>
      </div>
      <div class="zonos-metric-box">
        <label>Clearance / Brokerage</label>
        <span class="zonos-metric-val tnum">${fee} ${cur}</span>
      </div>
      <div class="zonos-metric-box highlighted">
        <label>Total Landed Cost</label>
        <span class="zonos-metric-val grand tnum">${total} ${cur}</span>
      </div>
    </div>

    ${(dutyItemRows || taxItemRows || feeItemRows) ? `
      <div class="zonos-breakdown-details">
        ${dutyItemRows}
        ${taxItemRows}
        ${feeItemRows}
      </div>
    ` : ''}

    ${deMinimisNotes.length > 0 ? `
      <div class="zonos-duty-note">
        ${deMinimisNotes.map(n => `<div>${escapeHtml(n)}</div>`).join('')}
      </div>
    ` : ''}

    ${errorNote ? `<div style="font-size:12.5px;color:var(--os-muted);margin-top:6px;font-style:italic;">Note: Using verified offline table (${escapeHtml(errorNote)})</div>` : ''}
  `);
}

export {
  calculateZonosDutiesHandler,
  checkLiveShippingReadinessHandler,
  closeLiveReadinessChecklist,
  closePurchasedLabelPanel,
  currentDutyPrepaymentRoute,
  currentLiveReadiness,
  getZonosAccountKey,
  isInternationalShipment,
  loadShippoIncotermPreference,
  onShippoDestCountryChange,
  onShippoIncotermChange,
  onZonosDeclarationIdInput,
  openZonosPrepayAppHandler,
  pasteZonosDeclarationId,
  readShippoCustomsValue,
  renderLiveReadinessChecklist,
  renderShippoIncotermHint,
  renderZonosAccountKeyHint,
  renderZonosDutyCard,
  resolveShippoIncoterm,
  saveShippoIncotermPreference,
  updateShippoCustomsTotalHint,
};
