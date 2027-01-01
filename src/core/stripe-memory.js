// What the app remembers about Stripe: the key, and which payments were recorded or set aside.
import { storageRead, storageSet } from '../lib/safe-storage.js';
import { STRIPE_DISMISSALS_KEY, mergeDismissedMap, withDismissals } from '../lib/stripe-dismissals.js';
import { TAX_CENTER, saveTaxCenter } from './tax-book.js';
import { isAuthor } from './session.js';
import { getInvoiceSettings } from './invoice-records.js';

const RECON_MEMORY_KEY = 'lm-stripe-reconcile';

// Dismissals are shared with the publisher's other devices through the Tax
// Centre document (lib/stripe-dismissals.js); the rest of this memory is a
// per-device convenience, since recorded sales are found in the ledger itself.
function _sharedStripeDismissals() {
  const list = TAX_CENTER?.[STRIPE_DISMISSALS_KEY];
  return Array.isArray(list) ? list : [];
}

export function getReconMemory() {
  let m;
  try { m = JSON.parse(storageRead(RECON_MEMORY_KEY) || '{}') || {}; } catch (_) { m = {}; }
  m.recorded = m.recorded || {};   // chargeId -> { bookId, num, at }
  // chargeId -> true: its sale was undone from the Payments list, so it is
  // back in the list to record against the right book.
  m.reopened = m.reopened || {};
  m.dismissed = mergeDismissedMap(m.dismissed || {}, _sharedStripeDismissals());  // chargeId -> true
  // What was dismissed when this copy was read, so saving can tell an Undo
  // (gone since) from a payment this device never knew was set aside.
  Object.defineProperty(m, '_dismissedAtRead', { value: new Set(Object.keys(m.dismissed)), enumerable: false });
  return m;
}

export function saveReconMemory(m) {
  storageSet(RECON_MEMORY_KEY, JSON.stringify(m || {}));
  // Authors never see the worklist and can't write the Tax Centre.
  if (!m || isAuthor() || !TAX_CENTER) return;
  const before = m._dismissedAtRead || new Set();
  const now = Object.keys(m.dismissed || {}).filter(id => m.dismissed[id]);
  const changes = [
    // Every dismissal this device holds, including ones made before sharing existed.
    ...now.map(id => ({ id, dismissed: true })),
    ...[...before].filter(id => !m.dismissed?.[id]).map(id => ({ id, dismissed: false })),
  ];
  const list = _sharedStripeDismissals();
  const next = withDismissals(list, changes);
  if (next === list) return;
  TAX_CENTER[STRIPE_DISMISSALS_KEY] = next;
  // Merged with the other devices' copy and kept to send later when offline.
  saveTaxCenter();
}

// Resolve a usable Stripe key: prefer the Tax Center key (where the fees tool
// stores it), then the Invoice Settings key, then whatever is in the field.
export function getReconStripeKey() {
  const field = document.getElementById('recon-key');
  const typed = (field?.value || '').trim();
  if (typed) return typed;
  return (TAX_CENTER?.settings?.stripeKey
    || getInvoiceSettings().stripeKey
    || (field && field.value)
    || '').trim();
}
