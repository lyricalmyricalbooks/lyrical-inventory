// A photo of a receipt, read by the AI into the cost form.
import { switchTab } from '../core/navigation.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { anyAiReady } from '../lib/claude-chat.js';
import { $ } from '../lib/dom.js';
import { showToast } from '../lib/toast.js';
import { receipts } from './receipts-door.js';
import { taxCentre } from './taxcentre-door.js';

// Tax Center receipt scan. `keyId` lets a first-time user scan with the key
// still sitting unsaved in the Config box.
export async function scanReceiptWithAI() {
  return receipts.call('_runReceiptScan', {
    fileId: 'tc-exp-file', btnId: 'tc-ai-scan-btn', keyId: 'tc-api-key',
    descId: 'tc-exp-desc', dateId: 'tc-exp-date', amountId: 'tc-exp-amount',
    curId: 'tc-exp-cur', catId: 'tc-exp-cat',
    gstId: 'tc-exp-gst', resultId: 'tc-exp-scan-read', dest: 'business'
  });
}

// Shippo label URLs can expire, so try to save a permanent copy to the local
// receipts folder. Best-effort: returns a local:// path on success, otherwise
// null so the caller keeps the original URL. May fail on CORS or no folder.

// A receipt snapped with no signal is read the moment the signal returns, as
// long as it is still the photo on the form and nothing has been typed yet —
// the scan never overwrites what the owner filled in by hand.
var _snapPendingFile = null;

function _snapReadWhenOnline(file) {
  const first = !_snapPendingFile;
  _snapPendingFile = file;
  if (!first) return;
  window.addEventListener('online', async function onBack() {
    window.removeEventListener('online', onBack);
    const pending = _snapPendingFile;
    _snapPendingFile = null;
    const attached = $('tc-exp-file')?.files?.[0];
    const untouched = !($('tc-exp-desc')?.value || '').trim() && !($('tc-exp-amount')?.value || '').trim();
    const hasKey = anyAiReady(TAX_CENTER.settings);
    if (!pending || attached !== pending || !untouched || !hasKey) return;
    showToast('📶 Back online — reading your receipt…', 'ok');
    await scanReceiptWithAI();
  });
}

// ── Snap a receipt (phones) ────────────────────────────────────────────────
// One tap from Today: the phone's own camera, then the same AI scan and
// expense form as the Tax Centre, so nothing is saved until you've checked it.
export function snapReceipt() {
  $('snap-receipt-input')?.click();
}

export async function snapReceiptChosen(input) {
  const file = input?.files?.[0];
  if (input) input.value = ''; // the same photo can be picked again
  if (!file) return;
  switchTab('taxcenter');
  taxCentre.call('switchTaxCenterSubTab', 'ledger');
  const fileInput = $('tc-exp-file');
  if (!fileInput) return;
  const dt = new DataTransfer();
  dt.items.add(file);
  fileInput.files = dt.files;
  fileInput.dispatchEvent(new Event('change', { bubbles: true }));
  $('tc-exp-file-group')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  if (navigator.onLine === false) {
    showToast('📷 Photo attached. No signal — it will be read as soon as you\'re back online. Keep the app open.', 'warn', 6000);
    _snapReadWhenOnline(file);
    return;
  }
  const hasKey = anyAiReady(TAX_CENTER.settings);
  if (!hasKey) {
    showToast('📷 Photo attached. To have it read automatically, add an AI key in Settings › AI and receipts.', 'warn', 6000);
    return;
  }
  await scanReceiptWithAI();
  // The scan's own message says what it read and what to check.
  $('tc-exp-desc')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
}
