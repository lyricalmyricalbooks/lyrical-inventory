// What the label form holds: the address parcels are sent from, and whether anything has changed since prices were asked for.
import { normalizeCountryCode } from '../lib/countries.js';
import { storageSet } from '../lib/safe-storage.js';
import { $ } from '../lib/dom.js';

/**
 * The return address as last saved on the shipping form.
 *
 * Read from storage rather than the DOM because the go-live checklist can be
 * run from the Tax Centre, where the shipping form has not been populated yet —
 * and an empty input there is "this tab has not been opened", not "this
 * publisher has no address". Reporting the latter would send someone off to fix
 * an address that is already saved.
 */
export function savedShippingOrigin() {
  const read = (key) => {
    try { return localStorage.getItem(key) || ''; } catch (_) { return ''; }
  };
  return {
    name: read('lm-shippo-origin-name'),
    company: read('lm-shippo-origin-company'),
    phone: read('lm-shippo-origin-phone'),
    street1: read('lm-shippo-origin-street1'),
    street2: read('lm-shippo-origin-street2'),
    city: read('lm-shippo-origin-city'),
    state: read('lm-shippo-origin-state'),
    zip: read('lm-shippo-origin-zip'),
    country: read('lm-shippo-origin-country') || 'CA'
  };
}

export function persistShippingOriginFromForm() {
  if (!$('ship-save-origin')?.checked) return;
  const sfCountryCode = normalizeCountryCode($('sf-country')?.value || 'CA') || 'CA';
  storageSet('lm-shippo-origin-name', ($('sf-name')?.value || '').trim());
  storageSet('lm-shippo-origin-company', ($('sf-company')?.value || '').trim());
  storageSet('lm-shippo-origin-phone', ($('sf-phone')?.value || '').trim());
  storageSet('lm-shippo-origin-street1', ($('sf-street1')?.value || '').trim());
  storageSet('lm-shippo-origin-street2', ($('sf-street2')?.value || '').trim());
  storageSet('lm-shippo-origin-city', ($('sf-city')?.value || '').trim());
  storageSet('lm-shippo-origin-state', ($('sf-state')?.value || '').trim());
  storageSet('lm-shippo-origin-zip', ($('sf-zip')?.value || '').trim());
  storageSet('lm-shippo-origin-country', sfCountryCode);
}

// The carrier tiles under "Get rates": whether each carrier is connected, the
// cheapest price its last quote found, and the duties group only for parcels
// leaving the sender's country. A price is kept with a snapshot of the form it
// was quoted for, so it disappears as soon as the address or parcel changes.
export const _carrierTilePrices = {};

export function shippingFormFingerprint() {
  const fields = document.querySelectorAll('#tab-shipping :is(input, select, textarea)[id]');
  return JSON.stringify([...fields]
    .filter(el => /^(sf|st|sp|cc)-/.test(el.id))
    .map(el => [el.id, el.type === 'checkbox' ? el.checked : el.value]));
}
