// Reading the Shipping form for a label: both addresses, the parcel, customs, and what is missing.
import { TAX_CENTER } from '../core/tax-book.js';
import { isDeliverable } from '../lib/address-verification.js';
import { resolveCountryCode } from '../lib/countries.js';
import { $ } from '../lib/dom.js';
import { confirmDialog } from '../lib/modal.js';
import { showToast } from '../lib/toast.js';
import { buildZonosPrepayDeepLink } from '../lib/zonos.js';
import { ensureDestinationVerified } from './address-check.js';
import { getZonosAccountKey, renderLiveReadinessChecklist } from './customs.js';
import { savedShippingOrigin } from './ship-form-values.js';

/** Points at what is missing from the address. True when something is. */
export function addressIncomplete({ stAddr, stCity, stZip, stCountryCode }) {
  if (!stCountryCode) {
    showToast('⚠ Choose the recipient’s country before buying a label', 'warn');
    $('st-country')?.focus();
    return true;
  }
  if (!stAddr || !stCity || !stZip) {
    showToast('⚠ Please fill in recipient street address, city, and postal/zip code before buying a label', 'warn');
    if (!stAddr) $('st-street1')?.focus();
    else if (!stCity) $('st-city')?.focus();
    else if (!stZip) $('st-zip')?.focus();
    return true;
  }
  return false;
}

/** What still has to be set up, with a way to get there. */
export async function showWhatIsMissing(readiness) {
  renderLiveReadinessChecklist();
  const goSettings = typeof confirmDialog === 'function' && await confirmDialog(
    readiness.blockers.map((b, i) => `${i + 1}. ${b}`).join('\n'),
    {
      title: 'Complete setup before buying a Canada Post label',
      okLabel: 'Open Settings › Shipping',
      cancelLabel: 'Stay here'
    }
  );
  if (goSettings) window.openSettingsSection?.('shipping', 'tc-cp-key');
  else showToast(`⚠ ${readiness.blockers[0]}`, 'err');
  return;
}

/** Checks the address. True when the owner decides not to go on. */
export async function addressRefused() {
  if (TAX_CENTER.settings?.shippoKey) {
    const { record: verification } = await ensureDestinationVerified();
    if (verification?.result && !isDeliverable(verification.result)) {
      const reason = verification.result.reasons[0]?.description || 'Address check flagged this destination as undeliverable.';
      const overridden = await confirmDialog(
        `${reason}\n\nBuy the Canada Post label anyway?`,
        { title: 'Address check warning', okLabel: 'Buy anyway', cancelLabel: 'Go back', danger: true }
      );
      if (!overridden) return true;
    }
  }
  return false;
}

/** Says what a Declaration ID is for and where to get one. */
export async function askForDeclaration(declarationId) {
  const partial = declarationId.length > 0;
  showToast(partial
    ? `🚫 That Declaration ID is only ${declarationId.length} of 13 characters`
    : '🚫 A U.S. parcel needs a Zonos Declaration ID before you can buy the label', 'err');

  const openPrepay = typeof confirmDialog === 'function' && await confirmDialog(
    (partial
      ? `The Declaration ID box has ${declarationId.length} of the 13 characters it needs, so it is not a complete ID yet.\n\n`
      : 'This parcel is going to the United States, and U.S. customs requires the duty to be paid before it crosses the border.\n\n')
    + 'What to do:\n'
    + '1. Open the Zonos Prepay app and buy the declaration for this parcel.\n'
    + '2. Copy the 13-character Declaration ID it gives you.\n'
    + '3. Paste it into the Declaration ID box on this screen.\n'
    + '4. Then buy the label.\n\n'
    + 'The order matters: the ID has to be on the form BEFORE you buy, because it is sent to '
    + 'Canada Post as part of the label request. Pasting it afterwards links nothing.\n\n'
    + 'Each declaration covers one parcel only — do not reuse one from an earlier order.',
    {
      title: 'Declaration ID required before buying this label',
      okLabel: 'Open Zonos Prepay',
      cancelLabel: 'Close'
    }
  );

  if (openPrepay && typeof window !== 'undefined' && typeof window.open === 'function') {
    try { window.open(buildZonosPrepayDeepLink(), '_blank', 'noopener'); } catch (_) {}
  }

  // Put the cursor where the work is, rather than leaving them to hunt for
  // the box the dialog just described.
  const declInput = $('sp-zonos-declaration-id');
  if (declInput && typeof declInput.focus === 'function') {
    try {
      declInput.scrollIntoView({ block: 'center', behavior: 'smooth' });
      declInput.focus();
    } catch (_) {}
  }
  return;
}

/** What Canada Post is asked for. */
export function labelRequest({ serviceCode, isTest, sfName, sfCompany, sfPhone, sfAddr, sfAddr2, sfCity, sfProv, sfZip, stName, stCompany, stPhone, stAddr, stAddr2, stCity, stState, stZip, stCountryCode, lengthCm, widthCm, heightCm, weightKg, apiKey, apiSecret, customerNumber, contractId, declarationId, customs, orderNum }) {
  return {
    serviceCode,
    sender: {
      name: sfName,
      company: sfCompany,
      phone: sfPhone,
      address1: sfAddr,
      address2: sfAddr2,
      city: sfCity,
      province: sfProv,
      postalCode: sfZip
    },
    destination: {
      name: stName || 'Customer',
      company: stCompany,
      phone: stPhone,
      address1: stAddr,
      address2: stAddr2,
      city: stCity,
      province: stState,
      state: stState,
      countryCode: stCountryCode,
      postalCode: stZip
    },
    parcel: {
      lengthCm,
      widthCm,
      heightCm,
      weightKg
    },
    orderNum,
    customs,
    declarationId,
    apiKey,
    apiSecret,
    customerNumber,
    contractId,
    zonosAccountKey: getZonosAccountKey(),
    isTest
  };
}

/** The lines that say where the parcel goes, what it is and what it costs. */
export function whatIsBeingBought({ serviceName, quotedPrice, stName, stAddr, stAddr2, stZip, stCountryCode, audit, declarationId, dutyRoute, destinationLine }) {
  const shipTo = [
    stName || 'Customer',
    [stAddr, stAddr2].filter(Boolean).join(', '),
    [destinationLine, stZip].filter(Boolean).join(' ')
  ].filter(Boolean).join('\n');

  const details = [
    ['Service', serviceName],
    ['Ship to', shipTo],
    ['Price', `$${quotedPrice.toFixed(2)} CAD (quoted)`],
    ['Account', `Canada Post ${audit.customerNumber || '—'}`]
  ];
  if (declarationId) details.push(['U.S. duty', `Prepaid · ${declarationId}`]);
  else if (stCountryCode === 'US') {
    details.push(['U.S. duty', dutyRoute.route === 'verified'
      ? 'Prepaid automatically by your Zonos Verified Account'
      : 'NOT prepaid — the customer is billed on delivery']);
  }
  return details;
}

/** Who sends the parcel and who gets it, as typed. */
export function readLabelAddresses(isTest) {
  const saved = savedShippingOrigin();
  const sender = (id, savedValue, standIn) => $(id)?.value?.trim() || savedValue || (isTest ? standIn : '');
  const sfName = sender('sf-name', saved.name, 'Lyricalmyrical Books');
  const sfCompany = sender('sf-company', saved.company, 'Lyricalmyrical Books');
  const sfPhone = sender('sf-phone', saved.phone, '4165550199');
  const sfAddr = ($('sf-street1')?.value || $('sf-street')?.value || '').trim() || saved.street1;
  const sfAddr2 = ($('sf-street2')?.value || '').trim() || saved.street2;
  const sfCity = sender('sf-city', saved.city, 'Toronto');
  const sfProv = sender('sf-state', saved.state, 'ON');
  const sfZip = sender('sf-zip', saved.zip, 'M4B 1B3');

  const stName = $('st-name')?.value?.trim() || '';
  const stCompany = $('st-company')?.value?.trim() || '';
  const stPhone = $('st-phone')?.value?.trim() || '5555555555';
  const stAddr = ($('st-street1')?.value || $('st-street')?.value || '').trim();
  const stAddr2 = ($('st-street2')?.value || '').trim();
  const stCity = $('st-city')?.value?.trim() || '';
  const stState = $('st-state')?.value?.trim() || '';
  const stZip = $('st-zip')?.value?.trim() || '';
  const stCountryCode = resolveCountryCode($('st-country')?.value);
  return { sfName, sfCompany, sfPhone, sfAddr, sfAddr2, sfCity, sfProv, sfZip, stName, stCompany, stPhone, stAddr, stAddr2, stCity, stState, stZip, stCountryCode };
}

/** The parcel's size and weight, in cm and kg. */
export function readParcel() {
  const length = Math.max(0.1, parseFloat($('sp-length')?.value) || 20);
  const width = Math.max(0.1, parseFloat($('sp-width')?.value) || 15);
  const height = Math.max(0.1, parseFloat($('sp-height')?.value) || 2);
  const dimUnit = $('sp-dim-unit')?.value || 'cm';
  const rawWeight = parseFloat($('sp-weight')?.value) || 0.5;
  const weightUnit = $('sp-weight-unit')?.value || 'kg';

  // Normalize dimensions to cm and weight to kg
  const lengthCm = dimUnit === 'in' ? length * 2.54 : length;
  const widthCm = dimUnit === 'in' ? width * 2.54 : width;
  const heightCm = dimUnit === 'in' ? height * 2.54 : height;
  let weightKg = rawWeight;
  if (weightUnit === 'lb') weightKg = rawWeight * 0.45359237;
  else if (weightUnit === 'oz') weightKg = rawWeight * 0.0283495;
  else if (weightUnit === 'g') {
    weightKg = rawWeight < 1.0 ? rawWeight : rawWeight / 1000;
  }
  weightKg = Math.max(0.1, weightKg);
  return { lengthCm, widthCm, heightCm, weightKg };
}

/** Shows what will be bought and waits for a yes. */
export async function askToBuyLabel(quotedPrice, isTest, details) {
  const billingWarning = isTest
    ? 'Sandbox Test Mode is on, but Canada Post serves test and live from the same address. '
      + 'If the key saved in Settings is a production key, this buys a real label and charges your account.'
    : 'This charges your live Canada Post account and cannot be undone from here — '
      + 'a label bought by mistake has to be refunded through Canada Post.';

  const confirmed = await confirmDialog(billingWarning, {
    title: 'Buy this Canada Post label?',
    details,
    okLabel: `Buy Label · $${quotedPrice.toFixed(2)} CAD`,
    cancelLabel: 'Cancel'
  });
  return confirmed;
}
