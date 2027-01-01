// What goes on every invoice: who it is from, and how it can be paid.
import { getInvoiceSettings, saveInvoiceSettingsObj } from '../core/invoice-records.js';
import { screens } from '../core/screens.js';
import { registerActions, registeredActions } from '../lib/actions.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { closeM, confirmDialog, openM } from '../lib/modal.js';
import { describeReminderArming, reminderSettings } from '../lib/payment-reminders.js';
import { showToast } from '../lib/toast.js';
import { downloadInvoiceHTML } from './invoices-pdf.js';

export function openInvoiceTemplateSettings() {
  const s = getInvoiceSettings();
  $('ivs-name').value = s.name || 'Lyricalmyrical Books';
  $('ivs-email').value = s.email || '';
  if ($('ivs-phone')) $('ivs-phone').value = s.phone || '';
  $('ivs-addr').value = s.addr || '';
  $('ivs-vat').value = s.vat || '';
  $('ivs-web').value = s.web || '';
  $('ivs-terms').value = s.terms || 'Net 30. Payment via Stripe, PayPal, or bank transfer.';
  $('ivs-footer').value = s.footer || 'Thank you for stocking our books.';
  $('ivs-bank').value = s.bank || '';
  if ($('ivs-stripe-key')) $('ivs-stripe-key').value = s.stripeKey || '';
  if ($('ivs-stripe-auto')) $('ivs-stripe-auto').checked = s.stripeAuto !== false; // default ON
  if ($('ivs-stripe-test')) $('ivs-stripe-test').checked = !!s.stripeTest;
  // Reminders are off until the publisher deliberately arms them — this one
  // sends email to customers, so it must never arrive switched on.
  const rem = reminderSettings(s);
  if ($('ivs-remind-auto')) $('ivs-remind-auto').checked = rem.auto;
  if ($('ivs-remind-days')) $('ivs-remind-days').value = String(rem.days);
  if ($('ivs-remind-msg')) $('ivs-remind-msg').value = rem.message;
  openM('invoice-settings');
}

export async function saveInvoiceSettings() {
  const prev = reminderSettings(getInvoiceSettings());
  const wantsAuto = $('ivs-remind-auto') ? !!$('ivs-remind-auto').checked : false;
  const next = reminderSettings({
    remindAuto: wantsAuto,
    remindDays: $('ivs-remind-days') ? $('ivs-remind-days').value : '',
    remindMsg: $('ivs-remind-msg') ? $('ivs-remind-msg').value : '',
  });

  // Switching this on is the one setting here that reaches other people. Say
  // how many customers hear from you as a result BEFORE saving it, because the
  // answer on a shop with a year of unpaid invoices on file is not "none".
  if (next.auto && !prev.auto) {
    const pending = screens.invoicesAwaitingReminder(next.days).length;
    const ok = await confirmDialog(
      describeReminderArming({ count: pending, days: next.days }),
      { okLabel: pending ? `Yes, chase ${pending}` : 'Turn on', title: 'Automatic reminders' },
    );
    if (!ok) { if ($('ivs-remind-auto')) $('ivs-remind-auto').checked = false; return; }
  }

  const kept = saveInvoiceSettingsObj({
    name: $('ivs-name').value.trim(),
    email: $('ivs-email').value.trim(),
    phone: $('ivs-phone') ? $('ivs-phone').value.trim() : '',
    addr: $('ivs-addr').value.trim(),
    vat: $('ivs-vat').value.trim(),
    web: $('ivs-web').value.trim(),
    terms: $('ivs-terms').value.trim(),
    footer: $('ivs-footer').value.trim(),
    bank: $('ivs-bank').value.trim(),
    stripeKey: $('ivs-stripe-key') ? $('ivs-stripe-key').value.trim() : '',
    stripeAuto: $('ivs-stripe-auto') ? !!$('ivs-stripe-auto').checked : true,
    stripeTest: $('ivs-stripe-test') ? !!$('ivs-stripe-test').checked : false,
    remindAuto: next.auto,
    remindDays: next.days,
    remindMsg: next.message,
  });
  if (!kept) {
    // Private browsing or a full phone: say so instead of claiming it saved.
    showToast('⚠ This device couldn\'t keep your invoice settings (private browsing or full storage).', 'err', 7000);
    return;
  }
  closeM('invoice-settings');
  showToast('✓ Invoice settings saved');
  // The New invoice form may be open underneath, showing these details.
  renderInvoiceFromCard();
  // Don't make the publisher wait an hour to see the thing they just switched
  // on do something. Nothing is sent outside the weekday daytime window either
  // way — the sweep decides that, not this call.
  if (next.auto && !prev.auto) screens.sweepPaymentReminders();
}

// ── "FROM" CARD + PAY-BOX SWITCH on the New invoice form ─────────────────
// The business details printed under the name at the top of every invoice,
// shown where the invoice is written so a missing address is noticed before
// the invoice goes out rather than after.
export function invoiceFromLines(settings) {
  const s = settings || {};
  const vat = s.vat ? `VAT/Tax ID: ${s.vat}` : '';
  return [s.addr, s.email, s.phone, s.web, vat]
    .flatMap(v => String(v || '').split('\n'))
    .map(v => v.trim())
    .filter(Boolean);
}

// Registered the first time the form opens, not on import: this module runs
// nothing at load.
export function ensureInvoiceFormActions() {
  if (registeredActions().includes('invoice.editBusinessDetails')) return;
  registerActions({
    'invoice.webpage': () => downloadInvoiceHTML(),
    'invoice.editBusinessDetails': () => openInvoiceTemplateSettings(),
    'invoice.togglePayBox': () => onInvoiceShowPayChange(),
  });
}

export function renderInvoiceFromCard() {
  ensureInvoiceFormActions();
  const el = $('inv-from');
  if (!el) return;
  const settings = getInvoiceSettings();
  const name = settings.name || 'Lyricalmyrical Books';
  const lines = invoiceFromLines(settings);
  const details = lines.length
    ? `<div class="inv-from-lines">${lines.map(escapeHtml).join('<br>')}</div>`
    : `<div class="inv-from-empty">No address or contact details yet — only the name prints at the top of your invoices.</div>`;
  draw(el, `<div class="inv-from-body">
      <div class="inv-from-label">From</div>
      <div class="inv-from-name">${escapeHtml(name)}</div>
      ${details}
    </div>
    <button type="button" class="btn sm" data-action="invoice.editBusinessDetails">${lines.length ? 'Edit details' : 'Add your details'}</button>`);
}

export function setInvoiceShowPay(on) {
  const box = $('inv-show-pay');
  if (box) box.checked = !!on;
  onInvoiceShowPayChange();
}

function onInvoiceShowPayChange() {
  const on = !$('inv-show-pay') || $('inv-show-pay').checked;
  const group = $('inv-paylink-group');
  if (group) group.hidden = !on;
}
