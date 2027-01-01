// Customers: joining, leaving and unsubscribing, and the typing help beside the newsletter list's email box.
import { openCallScreen } from '../core/lazy-screens.js';
import { today } from '../lib/calendar-day.js';
import { $ } from '../lib/dom.js';
import { escapeHtml } from '../lib/html.js';
import { showToast } from '../lib/toast.js';
import { buildCustomerList } from './customers-buyers.js';
import { MAILING_LIST, _mailingMergeBuyers, _mailingUpsert, _persistMailingList, renderMailingList } from './customers-mailing.js';
import { renderCustomers } from './customers-page.js';
import { _custEmailKey, _customerSuppress, _isCustomerSuppressed, _persistCustomerSuppression } from './customers-unsubscribed.js';

// Open Call shows who is suppressed or on the mailing list, so a change here
// repaints it — but only once it has been opened. Until then there is nothing
// on screen to refresh, and no reason to fetch the screen just to skip it.
function refreshOpenCall() { openCallScreen.module()?.renderOpenCall(); }

export async function toggleCustomerSuppress(encEmail) {
  const key = _custEmailKey(decodeURIComponent(encEmail));
  if (!key) return;
  if (_customerSuppress.has(key)) _customerSuppress.delete(key); else _customerSuppress.add(key);
  renderCustomers(); refreshOpenCall();
  await _persistCustomerSuppression();
}

export async function addManualSubscriber() {
  const nameEl = $('ml-add-name'), emailEl = $('ml-add-email');
  const email = (emailEl?.value || '').trim();
  const name = (nameEl?.value || '').trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { showToast('Enter a valid email address', 'warn'); return; }
  if (_isCustomerSuppressed(email)) { showToast('That address has unsubscribed — re-subscribe it first', 'warn'); return; }
  const isNew = _mailingUpsert(email, name, 'Manual');
  if (emailEl) emailEl.value = '';
  if (nameEl) nameEl.value = '';
  await _persistMailingList();
  renderMailingList(); renderCustomers(); refreshOpenCall();
  showToast(isNew ? '✓ Added to your newsletter list' : 'Already on the list — name updated');
}

export async function addBuyerToMailingList(encEmail) {
  const email = decodeURIComponent(encEmail);
  if (_isCustomerSuppressed(email)) { showToast('That buyer has unsubscribed', 'warn'); return; }
  const rec = buildCustomerList().find(r => _custEmailKey(r.email) === _custEmailKey(email));
  const isNew = _mailingUpsert(email, rec?.name || '', 'Buyer');
  if (isNew) await _persistMailingList();
  renderMailingList(); renderCustomers(); refreshOpenCall();
  showToast(isNew ? '✓ Added to your newsletter list' : 'Already on your list');
}

/** Add these people ({ email, name }), each once and never one who unsubscribed. Answers how many are new. */
export async function addSubscribers(people, source = 'Manual') {
  const added = people.filter(p => !_isCustomerSuppressed(p.email) && _mailingUpsert(p.email, p.name, source)).length;
  await _persistMailingList();
  renderMailingList(); renderCustomers(); refreshOpenCall();
  return added;
}

export async function removeFromMailingList(encEmail) {
  const key = _custEmailKey(decodeURIComponent(encEmail));
  if (!MAILING_LIST.subs[key]) return;
  delete MAILING_LIST.subs[key];
  // Remember the removal so auto-add doesn't quietly put them back.
  if (!MAILING_LIST.removed) MAILING_LIST.removed = {};
  MAILING_LIST.removed[key] = today();
  await _persistMailingList();
  renderMailingList(); renderCustomers(); refreshOpenCall();
}

export async function addAllBuyersToMailingList() {
  const added = _mailingMergeBuyers();
  if (added) await _persistMailingList();
  renderMailingList(); renderCustomers(); refreshOpenCall();
  showToast(added ? `✓ Added ${added} buyer${added === 1 ? '' : 's'} to your newsletter list` : 'All buyers are already on your list');
}

export async function toggleMailingAutoAdd(cb) {
  MAILING_LIST.autoAdd = !!(cb && cb.checked);
  let added = 0;
  if (MAILING_LIST.autoAdd) added = _mailingMergeBuyers(null, { respectRemoved: true });
  await _persistMailingList();
  renderMailingList(); renderCustomers(); refreshOpenCall();
  showToast(MAILING_LIST.autoAdd
    ? `Auto-add on — new buyers join automatically${added ? ` (added ${added} now)` : ''}`
    : 'Auto-add off');
}

// ── Email Typo Correction
let _lastMailingCorrection = '';

export function checkMailingEmailTypo(val) {
  const suggestEl = $('ml-add-email-correction');
  if (!suggestEl) return;
  const correction = suggestEmailTypo(val);
  if (correction) {
    _lastMailingCorrection = correction;
    suggestEl.style.display = 'inline-block';
    suggestEl.className = 'email-suggest-correction';
    suggestEl.innerHTML = `Did you mean <strong style="text-decoration:underline;">${escapeHtml(correction)}</strong>?`;
  } else {
    _lastMailingCorrection = '';
    suggestEl.style.display = 'none';
  }
}

export function suggestEmailTypo(email) {
  const m = email.trim().toLowerCase().match(/^([^@]+)@([^@]+)$/);
  if (!m) return null;
  const user = m[1];
  const domain = m[2];
  const common = {
    'gamil.com': 'gmail.com', 'gmail.co': 'gmail.com', 'gmail.con': 'gmail.com', 'gmail.cm': 'gmail.com',
    'yahoo.co': 'yahoo.com', 'yahoo.cm': 'yahoo.com',
    'hotmail.co': 'hotmail.com', 'hotmail.cm': 'hotmail.com',
    'outlook.co': 'outlook.com', 'outlook.cm': 'outlook.com'
  };
  if (common[domain]) return user + '@' + common[domain];
  return null;
}

export function applyMailingEmailCorrection() {
  const emailEl = $('ml-add-email');
  if (emailEl && _lastMailingCorrection) {
    emailEl.value = _lastMailingCorrection;
    _lastMailingCorrection = '';
    const suggestEl = $('ml-add-email-correction');
    if (suggestEl) suggestEl.style.display = 'none';
    showToast('Email corrected!');
  }
}
