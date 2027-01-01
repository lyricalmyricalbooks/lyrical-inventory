// The tabs of the receipts window: found in Gmail, pasted in, and the bank check.
import { switchTab } from '../core/navigation.js';
import { screens } from '../core/screens.js';
import { $ } from '../lib/dom.js';
import { confirmDialog } from '../lib/modal.js';
import { showToast } from '../lib/toast.js';
import { mail } from './email-receipt-state.js';
import { taxCentre } from './taxcentre-door.js';

export function switchEmailImportTab(tab) {
  mail.activeTab = tab;
  const tabReview = $('email-tab-review');
  const tabGmail = $('email-tab-gmail');
  const tabManual = $('email-tab-manual');
  const tabDirect = $('email-tab-direct');
  const panelGmail = $('email-panel-gmail');
  const panelReview = $('email-panel-review');
  const panelManual = $('email-panel-manual');
  const panelDirect = $('email-panel-direct');
  tabReview?.setAttribute('aria-selected', String(tab === 'review'));
  tabGmail?.setAttribute('aria-selected', String(tab === 'gmail'));
  tabManual?.setAttribute('aria-selected', String(tab === 'manual'));
  tabDirect?.setAttribute('aria-selected', String(tab === 'direct'));
  if ($('email-receipt-results')) $('email-receipt-results').hidden = tab !== 'manual' && tab !== 'review';
  if ($('email-bulk-category-bar')) $('email-bulk-category-bar').hidden = tab !== 'manual' && tab !== 'review';
  if ($('email-receipt-scan-btn')) $('email-receipt-scan-btn').hidden = tab !== 'manual' && tab !== 'direct';
  tabReview?.classList.toggle('active', tab === 'review');
  tabGmail?.classList.toggle('active', tab === 'gmail');
  tabManual?.classList.toggle('active', tab === 'manual');
  tabDirect?.classList.toggle('active', tab === 'direct');
  if (panelReview) panelReview.style.display = tab === 'review' ? 'block' : 'none';
  if (panelGmail) panelGmail.style.display = tab === 'gmail' ? 'block' : 'none';
  if (panelManual) panelManual.style.display = tab === 'manual' ? 'block' : 'none';
  if (panelDirect) panelDirect.style.display = tab === 'direct' ? 'block' : 'none';
  if (tab === 'direct' && !$('email-direct-chips')?.childElementCount) screens.renderDirectGmailChips();
  screens._updateEmailExtractButtonLabel();
}

/** Receipts › Bank check. Loaded on first use: most visits never open it. */
// A charge another page asked to open (a trail link). Picked out once the
// bank screen has loaded, then forgotten.
let _bankFocus = '';

export function openBankCheck() {
  const host = $('bank-check-host');
  if (!host) return;
  import('./bank-check.js').then(({ mountBankCheck, focusBankLine, focusBankMonth }) => mountBankCheck(host, {
    ...screens.receiptFinderDependencies(), confirm: confirmDialog,
  }).then(() => {
    if (!_bankFocus) return;
    const id = _bankFocus;
    _bankFocus = '';
    if (/^\d{4}-\d{2}$/.test(id)) { focusBankMonth(id); return; }
    const done = focusBankLine(id);
    if (!done) showToast('That bank charge is no longer on the Bank check.', 'warn');
  })).catch(error => {
    console.error('[bank-check] Could not open', error);
    showToast('Could not open the bank check: ' + error.message, 'err');
  });
}

/** New bank lines came in while another page is open: does what the owner lets the app do. */
export function doBankForYou() {
  import('./bank-check.js').then(m => m.doForYouQuietly({ ...screens.receiptFinderDependencies(), confirm: confirmDialog }))
    .catch(error => console.warn('[bank-check] by itself', error));
}

/** Receipts › Bank check on one charge, from a link on another page. */
export function openBankCheckAt(id, month = '') {
  _bankFocus = String(id || month || '');
  switchTab('receipts');
  taxCentre.call('switchReceiptsSubTab', 'bank');
  return true;
}
