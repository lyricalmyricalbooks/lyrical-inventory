// The connected services in Settings: which sections are folded, and Check now.
import { BOOKS } from '../core/store.js';
import { exposeToPage } from '../lib/actions.js';
import { storageRead, storageSet } from '../lib/safe-storage.js';
import { refreshBigCartelOrdersIfDue } from '../features/bigcartel.js';
import { receipts } from '../features/receipts-door.js';
import { shippingScreen } from '../features/shipping-door.js';
import { sweepStripeFees } from '../features/stripe-fees.js';
import { sweepStripeInvoicePayments } from '../features/stripe-watch.js';

const INTEGRATION_SECTION_KEYS = ['gemini', 'shippo', 'stripe', 'zonos', 'canadapost'];

function applyIntegrationSectionState(key, collapsed) {
  const body = document.getElementById(`tc-integration-body-${key}`);
  const chevron = document.getElementById(`tc-integration-chevron-${key}`);
  if (!body || !chevron) return;
  // `hidden`, never an inline display value: the body is a CSS flex COLUMN and
  // restoring it with an inline `display:flex` used to relay its blocks as a
  // row, which is what sheared the Shippo panel sideways after one collapse.
  body.hidden = collapsed;
  chevron.textContent = collapsed ? '▸' : '▾';
  const head = chevron.closest('.oc-collapse-head');
  if (head) head.setAttribute('aria-expanded', String(!collapsed));
}

export function toggleIntegrationSection(key) {
  const collapsed = storageRead(`lm-integrations-collapsed-${key}`) === '1';
  const next = !collapsed;
  storageSet(`lm-integrations-collapsed-${key}`, next ? '1' : '0');
  applyIntegrationSectionState(key, next);
}

/**
 * The "Check now" button on a health card: ask that service again immediately
 * rather than waiting out the backoff. Both watches already accept `force`,
 * which is what skips the interval gate.
 */
function recheckIntegration(id) {
  if (id === 'bigcartel') return refreshBigCartelOrdersIfDue({ force: true });
  if (id === 'shippo') return shippingScreen.call('refreshShippoLabelsIfDue', { force: true });
  if (id === 'canadapost') return shippingScreen.call('sweepCanadaPostShipments', { force: true });
  if (id === 'shipping-email') return shippingScreen.call('sweepShippingEmails', { force: true });
  if (id === 'stripe') return sweepStripeInvoicePayments({ force: true });
  if (id === 'stripe-fees') return sweepStripeFees({ force: true });
  if (id === 'receipt-scan') return receipts.call('sweepReceiptEmails', { force: true });
  if (id === 'bank') return import('../lib/bank-watch.js').then(m => m.checkBankHealth({ force: true }));
  if (id === 'website-link') return import('../features/website-link.js').then(m => m.publishWebsiteLinkNow({ books: Object.keys(BOOKS) }));
  return undefined;
}

/** Fold the sections this browser had folded. */
export function startIntegrations() {
  exposeToPage({ recheckIntegration });
  document.addEventListener('DOMContentLoaded', () => {
    INTEGRATION_SECTION_KEYS.forEach((key) => {
      const body = document.getElementById(`tc-integration-body-${key}`);
      if (!body) return;
      applyIntegrationSectionState(key, storageRead(`lm-integrations-collapsed-${key}`) === '1');
    });
  });
}
