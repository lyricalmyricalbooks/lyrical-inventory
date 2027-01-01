// How many people have bought, and how many came back: the line on All books.
import { _isCustomerSuppressed, buildCustomerList, mailingSubsArray } from './customers.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';

// Audience snapshot for the Customers tab.
export function renderCustomersStat(allCustomers) {
  const host = $('customer-audience-summary');
  if (!host) return;
  const buyers = allCustomers || buildCustomerList();
  // Use imperative counting to eliminate multiple array allocations and reduce GC pressure
  let repeat = 0;
  let unsubscribed = 0;
  for (const r of buyers) {
    if (r.orders >= 2) repeat++;
    if (_isCustomerSuppressed(r.email)) unsubscribed++;
  }

  let onList = 0;
  for (const s of mailingSubsArray()) {
    if (!_isCustomerSuppressed(s.email)) onList++;
  }
  const mailable = Math.max(0, onList - unsubscribed);
  const conversion = buyers.length ? Math.round((onList / buyers.length) * 100) : 0;
  const stat = (label, val, hint, tone = '') => `<div class="audience-stat ${tone}"><span>${label}</span><strong>${val}</strong><em>${hint}</em></div>`;
  draw(host, `<section class="audience-summary-card" aria-label="Audience snapshot">
    <div class="audience-summary-copy">
      <div class="audience-summary-icon">👥</div>
      <div>
        <h3>Your readers</h3>
        <p>${buyers.length ? `${buyers.length} buyer${buyers.length === 1 ? '' : 's'} found across your sales channels.` : 'No buyers found yet — import sales, log POS orders, or pull Stripe payments to start building this list.'} ${conversion ? `${conversion}% are already on your newsletter list.` : 'Add buyers to your newsletter list when you are ready to send updates.'}</p>
      </div>
    </div>
    <div class="audience-stat-grid">
      ${stat('Buyers on file', buyers.length, 'each person once', 'focus')}
      ${stat('Repeat buyers', repeat, '2 orders or more')}
      ${stat('On newsletter list', onList, `${mailable} can be emailed`)}
      ${stat('Unsubscribed', unsubscribed, 'never emailed')}
    </div>
  </section>`);
}
