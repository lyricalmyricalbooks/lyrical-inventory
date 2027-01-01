// Customers: bringing in the people who paid by card, from Stripe.
import { getReconStripeKey } from '../core/stripe-memory.js';
import { $ } from '../lib/dom.js';
import { escapeHtml } from '../lib/html.js';
import { showToast } from '../lib/toast.js';
import { _saveCustomerStripeCache } from './customers-buyers.js';
import { renderCustomers } from './customers-page.js';
import { _custEmailKey } from './customers-unsubscribed.js';
import { fetchStripePaymentsForReconcile } from './stripe-payments.js';

let _customerStripeDepth = 5;      // Stripe pull depth, in pages of 100
let _customerStripeMaybeMore = false;

/** Answers `{ buyers, payments, more }`, or `{ problem }`. */
export async function customerPullStripe() {
  const btn = $('cust-stripe-btn');
  const status = $('cust-stripe-status');
  const key = (typeof getReconStripeKey === 'function') ? getReconStripeKey() : '';
  if (!key) {
    if (status) status.innerHTML = '<span style="color:var(--os-text-warn);">No Stripe key saved yet — add one in the Payments or Tax Centre tab, then pull again.</span>';
    showToast('Add your Stripe key in Payments first', 'warn');
    return { problem: 'Stripe is not connected in this app yet.' };
  }
  const moreBtn = $('cust-stripe-more-btn');
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>Pulling…'; }
  if (moreBtn) moreBtn.disabled = true;
  if (status) status.textContent = `Fetching buyers from Stripe (up to ${_customerStripeDepth * 100} most recent payments)…`;
  try {
    const payments = await fetchStripePaymentsForReconcile(_customerStripeDepth);

    // ⚡ Bolt Optimization: Loop Fusion
    // Combined .filter() and .map() into a single pass to eliminate intermediate array allocations
    const slim = [];
    for (const p of payments) {
      if (_custEmailKey(p.email)) {
        slim.push({
          email: p.email, customer: p.customer || '', amount: p.amount,
          currency: p.currency, date: p.date, refunded: !!p.refunded,
        });
      }
    }

    _saveCustomerStripeCache(slim);
    // If we filled the page budget, older payments probably remain.
    _customerStripeMaybeMore = payments.length >= _customerStripeDepth * 100 && _customerStripeDepth < 50;
    const uniq = new Set(slim.map(p => _custEmailKey(p.email))).size;
    if (status) status.innerHTML = `<span style="color:var(--os-text-good);">✓ Pulled ${uniq} buyer${uniq === 1 ? '' : 's'} with an email from ${payments.length} Stripe payment${payments.length === 1 ? '' : 's'}.</span>`
      + (_customerStripeMaybeMore ? ' <span style="color:var(--os-muted);">Older buyers may remain — use “Load older”.</span>' : '');
    renderCustomers();
    return { buyers: uniq, payments: payments.length, more: _customerStripeMaybeMore };
  } catch (e) {
    const msg = String(e.message || e);
    if (status) status.innerHTML = `<span style="color:var(--os-text-bad);">Error: ${escapeHtml(msg)}</span>`;
    showToast('Stripe pull failed: ' + msg, 'err');
    return { problem: msg };
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '↻ Update from Stripe'; }
    if (moreBtn) { moreBtn.disabled = false; moreBtn.style.display = _customerStripeMaybeMore ? '' : 'none'; }
  }
}

// Reach further back through Stripe history, 5 pages (~500 payments) at a time.
export async function customerPullDeeper() {
  _customerStripeDepth = Math.min(50, _customerStripeDepth + 5);
  return customerPullStripe();
}
