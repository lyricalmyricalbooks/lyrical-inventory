// Each book's payment link and printing cost, and the ways to pay the website offers, as saved in the shared settings.
import { BOOK_LIST } from './store.js';
import { storageRead, storageSet } from '../lib/safe-storage.js';
import { cloud } from '../data/cloud.js';

export let WEBSITE_PAYMENT_METHODS = ['stripe', 'paypal', 'interac', 'cash_card'];

export function setWebsitePaymentMethods(methods) { WEBSITE_PAYMENT_METHODS = methods; }

// The per-book cost map mirrors the catalog, so both save paths write every
// book — not just the ones on screen — and the device copy never lags the cloud.
export async function persistProductionCosts() {
  const stored = {};
  BOOK_LIST.forEach(b => { stored[b.id] = b.productionCost || 0; });
  await cloud.saveSettings('productionCosts', stored);
  storageSet('lm-production-costs', JSON.stringify(stored));
}

export async function loadProductionCosts() {
  try {
    // Try Firebase first
    const stored = await cloud.loadSettings('productionCosts');
    if (stored) { BOOK_LIST.forEach(b => { if (stored[b.id] != null) b.productionCost = stored[b.id]; }); return; }
  } catch (_) { }
  // Fallback to localStorage
  try {
    const stored = JSON.parse(storageRead('lm-production-costs') || '{}');
    BOOK_LIST.forEach(b => { if (stored[b.id] != null) b.productionCost = stored[b.id]; });
  } catch (_) { }
}

export async function loadPaymentLinks() {
  try {
    // Try Firebase first
    const stored = await cloud.loadSettings('paymentLinks');
    if (stored) { BOOK_LIST.forEach(b => { if (stored[b.id]) b.paymentLink = stored[b.id]; }); return; }
  } catch (_) { }
}

// ── Payment methods ────────────────────────────────────────────────────────
export async function loadWebsitePaymentMethods() {
  try {
    // Strict: a failed read keeps the methods already loaded instead of
    // resetting to all four (which the next save would write to the cloud).
    const stored = await cloud.loadSettings('websitePaymentMethods', { strict: true });
    if (stored && Array.isArray(stored)) {
      WEBSITE_PAYMENT_METHODS = stored;
    } else {
      WEBSITE_PAYMENT_METHODS = ['stripe', 'paypal', 'interac', 'cash_card'];
    }
  } catch (e) {
    console.warn('Failed to load website payment methods', e);
  }
}
