// Asking a carrier for a label's money back, and noting when it arrives.
import { renderExpenses } from './book-expenses.js';
import { voidCanadaPostLabelAction } from './canadapost-labels.js';
import { requestChitChatsRefundHandler } from './chitchats.js';
import { renderShippingAnalysisHub } from './shipping-costs.js';
import { findOrderAcrossBooks } from './shippo-labels.js';
import { renderTaxCenter } from './taxcentre-door.js';
import { readChitChatsState, saveChitChatsState } from '../lib/carriers/chitchats-state.js';
import {
  canRequestRefund, describeRefundRefusal, refundCarrier, refundCredit, refundState, shippoTransactionId,
  unshipOrderForRefund,
} from '../lib/carriers/label-refunds.js';
import { isSettledRefund, parseRefund } from '../lib/carriers/shippo-invoices.js';
import { confirmDialog } from '../lib/modal.js';
import { findPostageByKey, postageExpenseKey } from '../lib/postage-matching.js';
import { on } from '../lib/actions.js';
import { today } from '../lib/calendar-day.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { saveState } from '../core/book-saves.js';
import { showToast } from '../lib/toast.js';
import { renderHist } from './history-page.js';

/** A carrier that never answered may still have done it, so that is never called a no. */
const notRefunded = (error, err) => ({ ok: false, error, unsure: Boolean(err) && noAnswer(err) });
const noAnswer = (err) => !(err?.status >= 400 && err.status < 500) && /network|failed to fetch|load failed|timed? ?out|abort|offline/i.test(`${err?.name} ${err?.message}`);

// ── LABEL REFUNDS ────────────────────────────────────────────────────────
// Asking for money back on an unused label, and keeping the books and the
// order in step with it. The rules live in lib/carriers/label-refunds.js.

/** Records a refund request: marks the expense, frees the order, credits the books if settled. */
async function recordLabelRefundRequest(expense, { status = 'REQUESTED', refundId = '', tracking = '' } = {}) {
  expense.refundRequest = { id: refundId, status, at: new Date().toISOString() };

  const found = findOrderAcrossBooks(expense.shippingOrderNumber);
  if (found && unshipOrderForRefund(found.entry, tracking || expense.trackingNumber || expense.trackingPin || '')) {
    await saveState(found.bookId).catch(() => {});
    renderHist();
  }

  if (isSettledRefund({ status }) && refundId) {
    const credit = refundCredit(expense, { refundId, date: today() });
    if (credit) TAX_CENTER.businessExpenses.unshift(credit);
  }
  await saveTaxCenter().catch(e => console.warn('Refund save failed', e));
  renderTaxCenter();
  renderExpenses();
  renderShippingAnalysisHub();
}

/**
 * "Refund label" from the shipping ledger or the batch window. `asked`: the owner has already said yes, on the
 * assistant's own button. Answers `{ ok }`, or `{ ok: false, error, unsure }`.
 */
async function requestLabelRefund(expenseKey, { asked = false } = {}) {
  const expenses = TAX_CENTER.businessExpenses || [];
  const expense = findPostageByKey(expenses, expenseKey)
    || expenses.find(e => e && String(e.ref || '') === String(expenseKey));
  if (!expense) { showToast('Couldn’t find that label.', 'err'); return notRefunded('That label is not there any more.'); }
  if (!canRequestRefund(expense, expenses)) {
    showToast(refundState(expense, expenses) === 'none'
      ? 'This label can’t be refunded from here.'
      : 'A refund has already been requested for this label.', 'warn');
    return notRefunded('That label can’t be refunded now.');
  }

  const carrier = refundCarrier(expense);
  if (carrier === 'chitchats') {
    return requestChitChatsRefundHandler(expense, { asked });
  }
  if (carrier === 'canadapost') {
    return voidCanadaPostLabelAction(expense.trackingPin || String(expense.ref).slice('canadapost:'.length), { asked });
  }

  const shippoKey = TAX_CENTER.settings?.shippoKey || '';
  if (!shippoKey) { showToast('⚠️ Please configure your Shippo API Key first', 'warn'); return notRefunded('Shippo is not connected.'); }
  if (!navigator.onLine) { showToast('⚠️ You’re offline — connect to request a refund', 'warn'); return notRefunded('You are offline.'); }

  const details = [
    ['Label', expense.desc || 'Shippo label'],
    ['Cost', `$${(Number(expense.amount) || 0).toFixed(2)} ${expense.currency || 'CAD'}`],
  ];
  if (expense.shippingOrderNumber) details.push(['Order', expense.shippingOrderNumber]);
  const confirmed = asked || await confirmDialog(
    'Only use this for a label that will never be mailed — once you ask, the label stops working. '
      + 'Shippo checks that the carrier never scanned it, then returns the money, usually within a few days to a couple of weeks. '
      + 'The order goes back on your to-ship list.',
    { title: 'Refund this shipping label?', details, okLabel: 'Request refund', cancelLabel: 'Keep label', danger: true },
  );
  if (!confirmed) return notRefunded('');

  showToast('Asking Shippo for a refund…');
  try {
    const resp = await fetch('https://api.goshippo.com/refunds/', {
      method: 'POST',
      headers: { 'Authorization': `ShippoToken ${shippoKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ transaction: shippoTransactionId(expense), async: false }),
    });
    if (!resp.ok) {
      const body = await resp.text().catch(() => '');
      throw new Error(describeRefundRefusal(resp.status, body));
    }
    const refund = parseRefund(await resp.json());
    const status = refund?.status || 'QUEUED';
    if (status === 'ERROR') throw new Error('Shippo couldn’t refund this label — the carrier may have already scanned it.');
    await recordLabelRefundRequest(expense, { status, refundId: refund?.id || '' });
    showToast(isSettledRefund({ status })
      ? '✓ Label refunded — the cost is taken back out of your books and the order is back on your to-ship list.'
      : '✓ Refund requested. The order is back on your to-ship list, and the money comes off your books automatically once Shippo confirms it.', 'ok', 9000);
    return { ok: true };
  } catch (err) {
    console.error('Shippo refund failed', err);
    showToast(`❌ ${err.message}`, 'err', 9000);
    return notRefunded(err.message, err);
  }
}

/** For carriers that don't report back: the owner confirms the money is back. */
async function markLabelRefundArrived(expenseKey, { asked = false } = {}) {
  const expenses = TAX_CENTER.businessExpenses || [];
  const expense = findPostageByKey(expenses, expenseKey);
  if (!expense || refundState(expense, expenses) !== 'requested') return false;
  const ok = asked || await confirmDialog(
    `Take $${(Number(expense.amount) || 0).toFixed(2)} back out of your shipping costs? Only do this once the refund shows up on your account.`,
    { title: 'Refund arrived?', okLabel: 'Yes, it arrived', cancelLabel: 'Not yet' },
  );
  if (!ok) return false;
  const prefix = `${refundCarrier(expense) || 'shippo'}-refund`;
  const credit = refundCredit(expense, { refundId: expense.refundRequest?.id || `manual-${Date.now()}`, date: today(), prefix });
  if (!credit) return false;
  if (refundCarrier(expense) === 'chitchats') {
    const account = { clientId: expense.ccClientId, isTest: expense.ccTestMode };
    const state = readChitChatsState(account);
    (state.credits ||= {})[credit.ref] = credit;
    saveChitChatsState(account, state);
  }
  expense.refundRequest = { ...expense.refundRequest, status: 'SUCCESS' };
  expenses.unshift(credit);
  await saveTaxCenter().catch(() => {});
  renderTaxCenter();
  renderExpenses();
  renderShippingAnalysisHub();
  showToast('✓ Refund recorded');
  return true;
}

/** The refund control for one label in the shipping ledger. */
function labelRefundControlHtml(expense) {
  if (!expense) return '';
  const expenses = TAX_CENTER.businessExpenses || [];
  const state = refundState(expense, expenses);
  if (state === 'refunded') return '<span class="pill gray">✓ Refunded</span>';
  if (state === 'requested') {
    return `<span class="pill amber">● Refund requested</span>
      <button class="btn sm ghost" style="font-size:12.5px; padding:3px 8px;" ${on.click('markLabelRefundArrived', String(postageExpenseKey(expense)))} title="Record the refund once the money is back">Refund arrived</button>`;
  }
  if (!canRequestRefund(expense, expenses)) return '';
  return `<button class="btn sm ghost" style="font-size:12.5px; padding:3px 8px; color:var(--os-muted);" ${on.click('requestLabelRefund', String(postageExpenseKey(expense)))} title="Cancel an unused label and get the postage back">↩ Refund label</button>`;
}

export {
  labelRefundControlHtml,
  markLabelRefundArrived,
  noAnswer,
  notRefunded,
  recordLabelRefundRequest,
  requestLabelRefund,
};
