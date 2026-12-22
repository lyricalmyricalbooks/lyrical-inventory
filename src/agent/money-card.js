// The two cards he checks before money changes: a new invoice, and marking one
// paid. Pure string builders; desk.js does the saving.
const money = (currency, amount) => `${currency}\u00a0${Number(amount).toFixed(2)}`;

const day = (iso) => {
  const d = iso ? new Date(iso + 'T12:00:00') : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '';
};

export const PAY_METHODS = ['E-transfer', 'Cash', 'Cheque', 'Bank transfer', 'PayPal', 'Stripe', 'Other'];
const PAY_CURRENCIES = ['CAD', 'USD', 'EUR', 'GBP', 'MXN'];

const field = (id, label, control) => `<label class="ag-field" for="${id}"><span>${label}</span>${control}</label>`;

const foot = (btn, action, label, extra = '') =>
  `<div class="ag-money-foot">${btn(action, label, '', true)}${btn('money-cancel', 'Cancel')}${extra}</div>`;

export function renderInvoiceCard({ preview, esc, btn }) {
  const lines = preview.lines
    .map(
      (l) => `<li><div><strong>${esc(l.title)}</strong><span>${esc(
        [`${l.qty} ${l.qty === 1 ? 'copy' : 'copies'} × ${money(preview.currency, l.unitPrice)}`, day(l.date) && `sold ${day(l.date)}`]
          .filter(Boolean).join(' · '),
      )}</span></div><b>${esc(money(preview.currency, l.amount))}</b></li>`,
    )
    .join('');
  return `<h2>Check before I save it</h2>
    <div class="ag-card ag-money">
      <p class="ag-money-head"><span class="ag-pill ag-pill-invoice">Invoice</span><strong>${esc(preview.storeName)} · ${esc(money(preview.currency, preview.total))}</strong></p>
      <ul class="ag-money-lines">${lines}</ul>
      <div class="ag-fields">
        ${field('ag-inv-due', 'Due', `<input id="ag-inv-due" type="date" value="${esc(preview.due)}">`)}
        ${field('ag-inv-email', 'Send to', `<input id="ag-inv-email" type="email" autocomplete="off" placeholder="No email on file" value="${esc(preview.email)}">`)}
      </div>
      <p class="ag-money-note">From sales not billed yet. Nothing is emailed when you save.</p>
    </div>
    ${foot(btn, 'save-invoice', 'Save invoice', btn('full-invoice', 'Open full editor'))}`;
}

export function renderPaymentCard({ preview, today, esc, btn }) {
  const currencies = [...new Set([preview.currency, preview.bookCurrency, ...PAY_CURRENCIES])];
  const options = (list, chosen) =>
    list.map((v) => `<option${v === chosen ? ' selected' : ''}>${esc(v)}</option>`).join('');
  const foreign = preview.currency !== preview.bookCurrency;
  const sales = preview.sales
    ? `This also settles the ${preview.sales === 1 ? 'shop sale' : `${preview.sales} shop sales`} on this invoice.`
    : 'No shop sales are linked to this invoice.';
  return `<h2>Check before I mark it paid</h2>
    <div class="ag-card ag-money">
      <p class="ag-money-head"><span class="ag-pill ag-pill-paid">Payment</span><strong>${esc(preview.storeName)} · ${esc(preview.num)}</strong></p>
      <div class="ag-fields">
        ${field('ag-pay-amount', 'Amount received', `<input id="ag-pay-amount" type="number" inputmode="decimal" min="0" step="0.01" value="${Number(preview.total).toFixed(2)}">`)}
        ${field('ag-pay-cur', 'Currency', `<select id="ag-pay-cur">${options(currencies, preview.currency)}</select>`)}
        ${field('ag-pay-date', 'Paid on', `<input id="ag-pay-date" type="date" value="${esc(today)}">`)}
        ${field('ag-pay-method', 'Paid by', `<select id="ag-pay-method">${options(PAY_METHODS, 'E-transfer')}</select>`)}
      </div>
      <div class="ag-pay-rate"${foreign ? '' : ' hidden'}>
        ${field('ag-pay-rate', `<span data-rate-label>1 ${esc(preview.currency)} in ${esc(preview.bookCurrency)}</span>`, '<input id="ag-pay-rate" type="number" inputmode="decimal" min="0" step="0.0001" placeholder="Rate from your bank">')}
      </div>
      <p class="ag-money-note" data-short role="status"></p>
      <p class="ag-money-note">${esc(sales)}</p>
    </div>
    ${foot(btn, 'save-payment', 'Mark paid')}`;
}

/** What to say when less or more than the invoice arrived; '' when it matches. */
export function shortNote({ preview, amount, currency }) {
  if (currency !== preview.currency || !(amount > 0)) return '';
  const gap = Math.round((amount - preview.total) * 100) / 100;
  if (!gap) return '';
  return gap < 0
    ? `${money(currency, -gap)} less than the invoice. It still counts as paid in full.`
    : `${money(currency, gap)} more than the invoice.`;
}
