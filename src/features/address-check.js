// Where a parcel is going: checking the address can be delivered to, and
// suggesting streets as one is typed.
import { onShippoDestCountryChange } from './customs.js';
import { on, registerActions, registeredActions } from '../lib/actions.js';
import { buildSuggestUrl, parseSuggestions, shouldSuggest, SUGGEST_DELAY_MS } from '../lib/address-suggest.js';
import {
  ADDRESS_FIELD_LABELS, addressSignature, addressValidationBlocker, AUTO_VERIFY_DELAY_MS, buildAddressValidationQuery,
  buildLegacyValidationPayload, describeShippoError, normalizeAddressVerification, SHIPPO_ADDRESSES_V1_URL,
  SHIPPO_VALIDATE_V2_URL, shouldAutoVerify, verificationVerdict,
} from '../lib/address-verification.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { normalizeCountryCode } from '../lib/countries.js';
import { showToast } from '../lib/toast.js';
import { screens } from '../core/screens.js';

// ─── Destination address verifier ─────────────────────────────────────────
//
// Backed by Shippo's address validation (the `ValidateAddress` operation in
// Shippo's MCP tool catalogue). It answers a graded verdict rather than a
// yes/no, so the UI shows the verdict, the reasons behind it, and the
// standardized address as an *offer* the publisher applies — Shippo's
// recommendation is authoritative about postal formatting, not about which
// apartment the buyer actually lives in, so it is never written silently.
//
// The parsing lives in lib/address-verification.js; what is here is the call,
// the DOM and the freshness rule.

// Last verdict, tied to the exact address text it was produced from. Anything
// that reads it must compare signatures first: a verdict for an address the
// publisher has since edited is worse than no verdict, because it vouches for
// text Shippo never saw.
let _destVerification = null;

// The pending auto-check (see scheduleAutoVerify) and a counter that tags each
// check, so an answer that comes back after a newer check started — or after
// the address was cleared — is dropped instead of overwriting the newer state.
let _autoVerifyTimer = null;
let _verifyRun = 0;

/** Reads the destination form into the field names the verifier speaks. */
function readShippoDestinationAddress() {
  return {
    name: $('st-name')?.value.trim() || '',
    company: $('st-company')?.value.trim() || '',
    street1: $('st-street1')?.value.trim() || '',
    street2: $('st-street2')?.value.trim() || '',
    city: $('st-city')?.value.trim() || '',
    state: $('st-state')?.value.trim() || '',
    zip: $('st-zip')?.value.trim() || '',
    country: normalizeCountryCode($('st-country')?.value || '') || ($('st-country')?.value.trim() || ''),
  };
}

/** The cached verdict, but only while it still describes what is in the form. */
function currentDestinationVerification() {
  if (!_destVerification) return null;
  return _destVerification.signature === addressSignature(readShippoDestinationAddress())
    ? _destVerification
    : null;
}

/**
 * Calls Shippo's v2 validator and falls back to the legacy endpoint.
 *
 * v2 is the richer answer and the one worth having, but not every Shippo token
 * can reach it, and a verifier that simply fails on those accounts is a verifier
 * the publisher stops trusting. The legacy `/addresses/` endpoint with
 * `validate: true` has been answering for this app all along, so it is the
 * fallback rather than the error path — normalizeAddressVerification flattens
 * both into one shape, and the panel reports which one answered.
 */
async function fetchShippoAddressVerification(token, address) {
  const headers = { 'Authorization': `ShippoToken ${token}`, 'Content-Type': 'application/json' };
  const query = new URLSearchParams(buildAddressValidationQuery(address)).toString();
  let v2Note = '';
  // Held rather than thrown: a throw here would be caught by this function's
  // own catch and turn an outage into a second request against the same
  // service. It is rethrown below, past the fallback.
  let outage = null;

  try {
    const resp = await fetch(`${SHIPPO_VALIDATE_V2_URL}?${query}`, { headers });
    if (resp.ok) return normalizeAddressVerification(await resp.json(), address);
    const text = await resp.text().catch(() => '');
    // 401/403 = token not entitled to v2, 404/405 = endpoint not on this
    // account's API version, 400/501 = v2 rejected the shape. Each of those is
    // worth a second opinion from v1. Anything else (429, 5xx) is Shippo
    // rate-limiting or down, and v1 is the same service behind the same
    // limiter — retrying it would add load and report the outage twice.
    if ([400, 401, 403, 404, 405, 422, 501].includes(resp.status)) {
      // 422 included: v2's enum validation is stricter than v1's, so an input
      // v2 rejects outright is exactly the case worth a legacy second opinion.
      v2Note = describeShippoError(resp.status, text);
    } else {
      outage = new Error(describeShippoError(resp.status, text));
    }
  } catch (error) {
    v2Note = error.message || 'v2 validator unreachable';
  }
  if (outage) throw outage;

  const legacyResp = await fetch(SHIPPO_ADDRESSES_V1_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify(buildLegacyValidationPayload(address)),
  });
  if (!legacyResp.ok) {
    const text = await legacyResp.text().catch(() => '');
    throw new Error(`${v2Note}; legacy validator also failed — ${describeShippoError(legacyResp.status, text)}`);
  }
  return normalizeAddressVerification(await legacyResp.json(), address);
}

const VERIFY_TONE_CLASS = {
  ok: 'ok',
  warn: 'warn',
  err: 'err',
};

function renderVerificationReasons(reasons) {
  if (!reasons.length) return '';
  const REASON_TONE = { error: 'err', warning: 'warn', correction: 'note' };
  return `<ul class="addr-verify-reasons">${reasons.map(reason => {
    const tone = REASON_TONE[reason.type] || 'info';
    return `<li class="addr-verify-reason ${tone}">
      <span class="addr-verify-reason-tag">${escapeHtml(reason.type || 'info')}</span>
      <span>${escapeHtml(reason.description)}</span>
    </li>`;
  }).join('')}</ul>`;
}

function renderVerificationCorrections(corrections) {
  if (!corrections.length) return '';
  return `<div class="addr-verify-corrections">
    <div class="addr-verify-corrections-head">
      <span>Shippo standardized ${corrections.length} field${corrections.length === 1 ? '' : 's'}</span>
      <button type="button" class="btn gold sm" ${on.click('applyVerifiedAddressCorrections')}>Apply corrections</button>
    </div>
    <ul>${corrections.map(correction => `<li>
      <span class="addr-verify-field">${escapeHtml(correction.label)}</span>
      <span class="addr-verify-from">${escapeHtml(correction.from || '—')}</span>
      <span class="addr-verify-arrow" aria-hidden="true">→</span>
      <span class="addr-verify-to">${escapeHtml(correction.to)}</span>
    </li>`).join('')}</ul>
  </div>`;
}

/**
 * Draws whatever the verifier currently knows. Staleness is recomputed from the
 * live form on every call rather than tracked with a flag, so there is no way
 * for the panel to sit there claiming an edited address is deliverable.
 */
function renderDestinationVerification() {
  const panel = $('ship-dest-verify-panel');
  if (!panel) return;

  if (!_destVerification) {
    panel.hidden = true;
    panel.innerHTML = '';
    return;
  }

  if (_destVerification.pending) {
    panel.hidden = false;
    panel.className = 'addr-verify pending';
    draw(panel, `<div class="addr-verify-skeleton" role="status" aria-live="polite">
      <span class="sr-only">Checking this address with Shippo…</span>
      <span class="addr-verify-skeleton-bar wide"></span>
      <span class="addr-verify-skeleton-bar"></span>
      <span class="addr-verify-skeleton-bar narrow"></span>
    </div>`);
    return;
  }

  const { result } = _destVerification;
  const verdict = verificationVerdict(result.status);
  const tone = VERIFY_TONE_CLASS[verdict.tone] || 'warn';
  const stale = _destVerification.signature !== addressSignature(readShippoDestinationAddress());

  const meta = [
    result.confidence?.score ? `${result.confidence.score} confidence` : '',
    result.addressType && result.addressType !== 'unknown' ? result.addressType : '',
    // Which validator answered matters when the verdicts differ in detail:
    // the legacy endpoint cannot report confidence or address type at all.
    result.source === 'v2' ? 'Shippo v2' : 'Shippo legacy',
  ].filter(Boolean).join(' · ');

  panel.hidden = false;
  panel.className = `addr-verify ${tone}${stale ? ' stale' : ''}`;
  draw(panel, `
    <div class="addr-verify-head">
      <span class="addr-verify-badge ${tone}">${escapeHtml(verdict.icon)} ${escapeHtml(verdict.label)}</span>
      <span class="addr-verify-meta">${escapeHtml(meta)}</span>
      <button type="button" class="addr-verify-dismiss" ${on.click('dismissAddressVerification')} aria-label="Dismiss address check">×</button>
    </div>
    ${stale ? `<div class="addr-verify-stale-note">${autoVerifyCanRun(readShippoDestinationAddress())
    ? 'Address changed — checking it again in a moment.'
    : 'You have edited the address since this check — verify again before buying a label.'}</div>` : ''}
    <p class="addr-verify-summary">${escapeHtml(verdict.summary)}</p>
    ${renderVerificationReasons(result.reasons)}
    ${stale ? '' : renderVerificationCorrections(result.corrections)}
  `);
}

/** Re-renders so an edit flips the panel to its stale state as it is typed. */
function markDestinationVerificationStale() {
  if (_destVerification) renderDestinationVerification();
}

/** Whether the form's current address would be checked on its own right now. */
function autoVerifyCanRun(address) {
  return shouldAutoVerify({
    address,
    hasKey: Boolean(TAX_CENTER.settings?.shippoKey),
    online: typeof navigator === 'undefined' || navigator.onLine !== false,
    lastSignature: _destVerification?.signature || '',
  });
}

/**
 * Checks the address a moment after the publisher stops typing, so a verdict
 * is waiting by the time they reach the rates — no button to remember. Each
 * edit restarts the wait; an incomplete or already-checked address sends
 * nothing.
 */
function scheduleAutoVerify() {
  clearTimeout(_autoVerifyTimer);
  _autoVerifyTimer = setTimeout(() => {
    _autoVerifyTimer = null;
    const address = readShippoDestinationAddress();
    if (autoVerifyCanRun(address)) {
      runDestinationVerification(address, { quiet: true }).catch(() => {});
    }
  }, AUTO_VERIFY_DELAY_MS);
}

/** An edit to any destination field: retire the old verdict, queue a new one. */
function onDestinationFieldEdited() {
  markDestinationVerificationStale();
  scheduleAutoVerify();
}

/**
 * Watches the destination fields so the panel can never outlive its address.
 * Bound once per element — initShippingTab runs on every visit to the tab.
 */
function bindDestinationVerificationWatchers() {
  ADDRESS_FIELD_LABELS.forEach(([field]) => {
    // The form's ids are the field names verbatim: st-name, st-street1, st-zip…
    const input = $(`st-${field}`);
    if (!input || input.dataset.verifyWatch === 'true') return;
    input.dataset.verifyWatch = 'true';
    input.addEventListener('input', onDestinationFieldEdited);
    input.addEventListener('change', onDestinationFieldEdited);
  });
}

/**
 * For code that writes a whole new address into the form (an order prefill):
 * those writes fire no input event, so the watchers never see them. Retires the
 * old verdict and checks the new address.
 */
function destinationFilledInCode() {
  dismissAddressVerification();
  scheduleAutoVerify();
}

/** Clears the panel — used by the dismiss button and by destination changes. */
function dismissAddressVerification() {
  clearTimeout(_autoVerifyTimer);
  _autoVerifyTimer = null;
  _verifyRun += 1; // an answer still on its way belongs to the old address
  _destVerification = null;
  renderDestinationVerification();
}

/**
 * Asks Shippo about one address and pins the verdict to it.
 *
 * Shared by the button, the automatic check and the pre-purchase check.
 * `quiet` is for the two the publisher did not click: the panel is the answer,
 * so no toast, and a failure clears the panel instead of shouting. Resolves to
 * the new verdict record, or null when a newer check overtook this one.
 * Rejects when Shippo could not be asked.
 */
async function runDestinationVerification(address, { quiet = false } = {}) {
  const shippoKey = TAX_CENTER.settings?.shippoKey || '';
  const run = ++_verifyRun;
  const signature = addressSignature(address);
  _destVerification = { signature, pending: true, result: null };
  renderDestinationVerification();

  let result;
  try {
    result = await fetchShippoAddressVerification(shippoKey, address);
  } catch (error) {
    if (run === _verifyRun) {
      _destVerification = null;
      renderDestinationVerification();
    }
    throw error;
  }
  if (run !== _verifyRun) return null;

  _destVerification = { signature, pending: false, result, address, at: new Date().toISOString() };
  renderDestinationVerification();

  if (!quiet) {
    const verdict = verificationVerdict(result.status);
    const correctionNote = result.corrections.length
      ? ` — ${result.corrections.length} suggested correction${result.corrections.length === 1 ? '' : 's'}`
      : '';
    showToast(
      `${verdict.icon} ${verdict.label}${correctionNote}`,
      verdict.tone,
      result.status === 'valid' ? 4000 : 7000,
    );
  }
  return _destVerification;
}

async function verifyDestinationAddress() {
  const shippoKey = TAX_CENTER.settings?.shippoKey || '';
  if (!shippoKey) {
    showToast('⚠️ Please configure your Shippo API Key first', 'warn');
    return;
  }

  const address = readShippoDestinationAddress();
  const blocker = addressValidationBlocker(address);
  if (blocker) {
    showToast(`⚠️ ${blocker}`, 'warn');
    return;
  }

  clearTimeout(_autoVerifyTimer);
  _autoVerifyTimer = null;
  const button = $('ship-verify-btn');
  const priorLabel = button?.innerHTML;
  if (button) { button.disabled = true; button.innerHTML = 'Checking…'; }

  try {
    await runDestinationVerification(address);
  } catch (error) {
    console.error('Shippo address verification failed', error);
    showToast(`❌ Could not verify the address: ${error.message}`, 'err', 7000);
  } finally {
    if (button) { button.disabled = false; button.innerHTML = priorLabel ?? '🔍 Verify Address'; }
  }
}

/**
 * The verdict for the address in the form, checking it first if nothing has.
 *
 * Called just before a label is bought, so a label never goes out against an
 * address nobody checked — even if the publisher clicked Buy within a second of
 * typing. Answers `{ record }` with the verdict, `{ error }` when Shippo could
 * not be asked, or `{}` when the address cannot be checked at all (incomplete,
 * or offline — the purchase itself needs the network and will say so).
 */
async function ensureDestinationVerified() {
  const current = currentDestinationVerification();
  if (current?.result) return { record: current };

  const address = readShippoDestinationAddress();
  if (addressValidationBlocker(address)) return {};
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return {};

  clearTimeout(_autoVerifyTimer);
  _autoVerifyTimer = null;
  try {
    const record = await runDestinationVerification(address, { quiet: true });
    return record ? { record } : {};
  } catch (error) {
    console.warn('Pre-purchase address check failed', error);
    return { error };
  }
}

/**
 * Writes Shippo's standardized fields into the destination form.
 *
 * Only the fields Shippo actually changed are touched, and only while the form
 * still holds the address that was verified — between rendering the panel and
 * clicking the button the publisher may have typed something, and overwriting
 * that with a stale recommendation would be a silent data loss.
 */
function applyVerifiedAddressCorrections() {
  const record = currentDestinationVerification();
  if (!record?.result?.corrections?.length) {
    showToast('That address check is out of date — verify again', 'warn');
    renderDestinationVerification();
    return;
  }

  const applied = [];
  record.result.corrections.forEach(correction => {
    const input = $(`st-${correction.field}`);
    if (!input) return;
    input.value = correction.to;
    applied.push(correction.label);
  });

  if (!applied.length) {
    showToast('No fields to update on this form', 'warn');
    return;
  }

  // The form now holds Shippo's own text, which is by definition what Shippo
  // recommended — so the verdict is re-pinned to it and the corrections list
  // collapses instead of offering the same changes a second time.
  const updated = readShippoDestinationAddress();
  _destVerification = {
    ...record,
    signature: addressSignature(updated),
    address: updated,
    result: { ...record.result, corrections: [], recommended: null },
  };
  onShippoDestCountryChange();
  renderDestinationVerification();
  screens.renderShippoRateReadiness();
  showToast(`✓ Applied Shippo's standardized ${applied.length === 1 ? 'field' : 'fields'}: ${applied.join(', ')}`);
}

// ─── Street-address suggestions ───────────────────────────────────────────
//
// Shippo checks an address but cannot suggest one, so the street box asks
// Photon, a free OpenStreetMap search with no key (see lib/address-suggest.js).
// Picking a suggestion fills street, city, state, postcode and country in one
// go, then hands over to the Shippo check above, which runs on the filled
// address. Offline, nothing is sent and the box is a plain text field.

let _suggestTimer = null;
let _suggestAbort = null;
let _suggestions = [];
let _suggestActive = -1;

function addressSuggestBox() {
  return $('st-street1-suggest');
}

function closeAddressSuggestions() {
  clearTimeout(_suggestTimer);
  _suggestTimer = null;
  _suggestAbort?.abort();
  _suggestAbort = null;
  _suggestions = [];
  _suggestActive = -1;
  const box = addressSuggestBox();
  if (box) { box.hidden = true; box.innerHTML = ''; }
  const input = $('st-street1');
  if (input) {
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }
}

function renderAddressSuggestions() {
  const box = addressSuggestBox();
  const input = $('st-street1');
  if (!box || !input) return;
  if (!_suggestions.length) { closeAddressSuggestions(); return; }
  draw(box, `${_suggestions.map((item, index) => `
    <div class="addr-suggest-item${index === _suggestActive ? ' is-active' : ''}" role="option" id="st-street1-opt-${index}"
      aria-selected="${index === _suggestActive}" data-action="ship.pickSuggestion" data-index="${index}">
      <span class="addr-suggest-line">${escapeHtml(item.label)}${item.hasNumber ? '' : ' <span class="addr-suggest-hint">add the house number</span>'}</span>
      <span class="addr-suggest-detail">${escapeHtml(item.detail)}</span>
    </div>`).join('')}
    <div class="addr-suggest-credit" aria-hidden="true">Suggestions from OpenStreetMap — check the house number</div>`);
  box.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  if (_suggestActive >= 0) input.setAttribute('aria-activedescendant', `st-street1-opt-${_suggestActive}`);
  else input.removeAttribute('aria-activedescendant');
}

async function fetchAddressSuggestions(text) {
  _suggestAbort?.abort();
  const controller = new AbortController();
  _suggestAbort = controller;
  let resp;
  try {
    resp = await fetch(buildSuggestUrl({ text }), { signal: controller.signal });
  } catch (error) {
    if (error?.name !== 'AbortError') console.warn('Address suggestions unreachable', error);
    return;
  }
  if (controller !== _suggestAbort) return; // a newer keystroke owns the box now
  if (!resp.ok) {
    // Quiet on purpose: suggestions are a convenience, and typing the address
    // by hand still works (and is still checked by Shippo).
    console.warn('Address suggestions unavailable', resp.status);
    closeAddressSuggestions();
    return;
  }
  const payload = await resp.json().catch(() => null);
  if (controller !== _suggestAbort) return;
  // The box may have changed while the answer was on its way.
  if (($('st-street1')?.value || '').trim() !== String(text).trim()) return;
  _suggestions = parseSuggestions(payload);
  _suggestActive = -1;
  renderAddressSuggestions();
}

function onStreetInputForSuggestions() {
  clearTimeout(_suggestTimer);
  const text = $('st-street1')?.value || '';
  const online = typeof navigator === 'undefined' || navigator.onLine !== false;
  if (!online || !shouldSuggest(text)) {
    closeAddressSuggestions();
    return;
  }
  _suggestTimer = setTimeout(() => {
    _suggestTimer = null;
    fetchAddressSuggestions(text).catch(() => {});
  }, SUGGEST_DELAY_MS);
}

function onStreetKeydownForSuggestions(event) {
  if (!_suggestions.length) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const step = event.key === 'ArrowDown' ? 1 : -1;
    _suggestActive = (_suggestActive + step + _suggestions.length + 1) % (_suggestions.length + 1);
    if (_suggestActive === _suggestions.length) _suggestActive = -1;
    renderAddressSuggestions();
  } else if (event.key === 'Enter' && _suggestActive >= 0) {
    event.preventDefault();
    pickAddressSuggestion(_suggestActive);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    closeAddressSuggestions();
  }
}

/**
 * Fills the destination from one suggestion. Apt/Suite is left alone (the
 * lookup never knows it), and so is the recipient. The country is only set
 * when the dropdown has it, so an odd code never blanks the select.
 */
function pickAddressSuggestion(index) {
  const item = _suggestions[index];
  if (!item) return;
  const { address } = item;
  $('st-street1').value = address.street1;
  if ($('st-city')) $('st-city').value = address.city;
  if ($('st-state')) $('st-state').value = address.state;
  if ($('st-zip')) $('st-zip').value = address.zip;
  const countrySelect = $('st-country');
  if (countrySelect && address.country
    && Array.from(countrySelect.options).some(opt => opt.value === address.country)) {
    countrySelect.value = address.country;
    onShippoDestCountryChange();
  }
  closeAddressSuggestions();
  // Written in code, so no input event: tell the Shippo check and the rates
  // form directly.
  onDestinationFieldEdited();
  screens.renderShippoRateReadiness();
  const input = $('st-street1');
  input?.focus();
  // A street with no house number is a street, not an address: put the caret
  // at the start so the number can go straight in.
  if (input && !item.hasNumber) input.setSelectionRange(0, 0);
}

/** Wires the street box once; initShippingTab runs on every tab visit. */
function bindAddressSuggestions() {
  const input = $('st-street1');
  if (!input || input.dataset.suggestWatch === 'true') return;
  input.dataset.suggestWatch = 'true';
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', 'st-street1-suggest');
  input.setAttribute('aria-expanded', 'false');
  input.addEventListener('input', onStreetInputForSuggestions);
  input.addEventListener('keydown', onStreetKeydownForSuggestions);
  input.addEventListener('blur', () => setTimeout(closeAddressSuggestions, 120));
  // Pressing a row would blur the box (and close the list) before the click
  // lands; keeping focus in the box is what lets the click through.
  addressSuggestBox()?.addEventListener('mousedown', event => event.preventDefault());
  if (!registeredActions().includes('ship.pickSuggestion')) {
    registerActions({ 'ship.pickSuggestion': el => pickAddressSuggestion(Number(el.dataset.index)) });
  }
}

export {
  applyVerifiedAddressCorrections,
  bindAddressSuggestions,
  bindDestinationVerificationWatchers,
  destinationFilledInCode,
  dismissAddressVerification,
  ensureDestinationVerified,
  fetchShippoAddressVerification,
  readShippoDestinationAddress,
  renderDestinationVerification,
  verifyDestinationAddress,
};
