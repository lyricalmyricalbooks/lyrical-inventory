// Bringing in postage bought through Shippo: labels, receipts, refunds and what
// each one really cost, by hand or by the check that runs while the app is open.
import { states } from '../core/store.js';
import { applyConfidentShippingLinks, dropDuplicatePostage, reconciliationBacklog } from './postage-links.js';
import { gmailJson } from './postage-sweeps.js';
import { saveReceiptToLocalFile, uploadReceiptToCloud } from './receipts.js';
import { openReviewInbox } from './review-inbox.js';
import { getShippingReconciliationOrders, renderShippingReconciliationWorklist } from './shipping-orders.js';
import { describeShippoError } from '../lib/address-verification.js';
import { dismissAppAlert, pushAppAlert } from '../lib/app-alert.js';
import { localDay, today } from '../lib/calendar-day.js';
import { refundCredit, refundState, unshipOrderForRefund } from '../lib/carriers/label-refunds.js';
import {
  attachEmailReceipts, attachInvoiceReceipts, describeInvoiceAvailability, invoiceIndexByTransaction,
  isLabelUrlExpired, isSettledRefund, parseInvoiceItem, parseRefund, parseShippoReceiptEmail,
  SHIPPO_RECEIPT_EMAIL_QUERY, shippoInvoicePageUrl, shippoTxIdFromRef,
} from '../lib/carriers/shippo-invoices.js';
import { describeImportedLabels, dueForShippoCheck } from '../lib/carriers/shippo-watch.js';
import { integrationBackoffMs, noteIntegrationFailure, noteIntegrationSuccess } from '../lib/integration-watch.js';
import { confirmDialog } from '../lib/modal.js';
import { roundCents } from '../lib/money.js';
import { postageRowSource, postageTrackingIndex } from '../lib/postage-intake.js';
import { normalizeTrackingNumber } from '../lib/postage-matching.js';
import { isOurCloudReceipt } from '../lib/receipt-storage.js';
import {
  applyShippoExpenseEnrichments, enrichShippoExpense, needsAmountAttention, normalizeShippingOrderNumber,
  stageShippoExpenseEnrichment,
} from '../lib/shipping-reconciliation.js';
import { browserWatchState, effectiveInterval, startWatch } from '../lib/watch-schedule.js';
import { _fxRateCache, fetchHistoricalRate, fetchLiveRate } from '../core/exchange-rates.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { changeOrders } from '../actions/change-orders.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { showToast } from '../lib/toast.js';
import { cpText } from '../lib/shipping-row.js';
import { renderTaxCenter } from './taxcentre-door.js';

const _rateCostCache = new Map();

async function getShippoTxCost(tx, token) {
  if (tx.rate && typeof tx.rate === 'object') {
    return { amount: parseFloat(tx.rate.amount), currency: String(tx.rate.currency || 'USD').toUpperCase() };
  }
  if (tx.rate_amount != null || tx.amount != null) {
    return {
      amount: parseFloat(tx.rate_amount != null ? tx.rate_amount : tx.amount),
      currency: String(tx.rate_currency || tx.currency || 'USD').toUpperCase()
    };
  }
  if (tx.rate && typeof tx.rate === 'string') {
    if (_rateCostCache.has(tx.rate)) return _rateCostCache.get(tx.rate);
    try {
      const r = await fetch(`https://api.goshippo.com/rates/${tx.rate}`, {
        headers: { Authorization: `ShippoToken ${token}`, 'Content-Type': 'application/json' }
      });
      if (r.ok) {
        const rate = await r.json();
        const out = { amount: parseFloat(rate.amount), currency: String(rate.currency || 'USD').toUpperCase() };
        _rateCostCache.set(tx.rate, out);
        return out;
      }
    } catch (_) { /* fall through to NaN */ }
  }
  return { amount: NaN, currency: 'USD' };
}

/**
 * Open a Shippo label by minting a fresh signed link.
 *
 * The stored `label_url` is signed and expires a year after the label was
 * created, so a link kept in the ledger stops working on its own — silently,
 * and long before records stop being needed. The transaction id is on the
 * expense already (`ref: "shippo:<id>"`), so asking Shippo for the transaction
 * again returns a newly signed URL that works today.
 */
async function openShippoLabel(ref) {
  const txId = shippoTxIdFromRef(ref);
  if (!txId) { showToast('⚠ No Shippo reference on this expense', 'warn'); return; }

  const token = (TAX_CENTER.settings?.shippoKey || '').trim();
  if (!token) { showToast('⚠ Add your Shippo API token in Config first', 'err', 5000); return; }

  showToast('Getting a fresh link from Shippo…');
  try {
    const tx = await fetchShippoObject(token, 'transactions', txId);
    const url = tx?.label_url;
    if (!url) {
      showToast('⚠ Shippo has no label for this shipment any more', 'warn', 5000);
      return;
    }
    window.open(url, '_blank', 'noopener');
  } catch (e) {
    console.error('Could not refresh Shippo label', e);
    // describeShippoError takes (status, bodyText). Passing the Error itself as
    // the status produced "Shippo validation failed (Error: Shippo transactions
    // lookup 401: …)" — the raw throw echoed back at the publisher inside a
    // sentence about address validation. Now that the throw carries its status,
    // both arguments can be what the function actually expects.
    showToast(`⚠ Could not get the label from Shippo — ${describeShippoError(e?.status || 0, e?.message || '')}`, 'err', 6000);
  }
}

async function saveShippoLabelLocally(labelUrl, txId, meta = null) {
  if (!labelUrl || typeof saveReceiptToLocalFile !== 'function') return null;
  try {
    const r = await fetch(labelUrl);
    if (!r.ok) return null;
    const blob = await r.blob();
    const ext = (blob.type && blob.type.includes('png')) ? 'png'
      : (/\.png(\?|$)/i.test(labelUrl) ? 'png' : 'pdf');
    const file = new File([blob], `shippo-label_${txId}.${ext}`, { type: blob.type || 'application/pdf' });
    const fileMeta = meta
      ? { ...meta, vendor: meta.vendor || 'Shippo', cat: meta.cat || 'Shipping & Postage', desc: meta.desc || 'Shippo label' }
      : null;
    const localRef = await saveReceiptToLocalFile(file, 'Shippo', fileMeta, { promptOnError: false });
    if (localRef) return localRef;
    if (typeof uploadReceiptToCloud === 'function') {
      try {
        return await uploadReceiptToCloud(file, 'email-imports');
      } catch (cloudErr) {
        console.warn('Cloud fallback for Shippo label failed', cloudErr);
      }
    }
    return null;
  } catch (_) {
    return null;
  }
}

/**
 * Ensure a `shippo:<txId>` expense has its shipping label PDF/PNG physically
 * saved in the local receipts folder (or cloud fallback), minting a fresh
 * signed Shippo link first if the stored one expired.
 */
async function ensureShippoLabelSavedLocally(expense) {
  const txId = shippoTxIdFromRef(expense?.ref);
  if (!txId) return '';
  const files = Array.isArray(expense.receiptFiles) && expense.receiptFiles.length
    ? expense.receiptFiles.filter(r => typeof r === 'string' && r)
    : (expense.receipt ? [expense.receipt] : []);
  const support = Array.isArray(expense.supportingFiles)
    ? expense.supportingFiles.filter(r => typeof r === 'string' && r)
    : [];

  const existingLocal = support.find(r => r.startsWith('local://'))
    || files.find(r => r.startsWith('local://') && /shippo[-_]?label|shippo_[a-f0-9]{16,}/i.test(r));
  if (existingLocal) return existingLocal;

  let labelUrl = [...support, ...files].find(r => /deliver\.goshippo\.com/i.test(String(r || ''))) || '';
  if (!labelUrl || isLabelUrlExpired(labelUrl)) {
    const token = (TAX_CENTER.settings?.shippoKey || '').trim();
    if (token) {
      try {
        const tx = await fetchShippoObject(token, 'transactions', txId);
        if (tx?.label_url) labelUrl = tx.label_url;
      } catch (err) {
        console.warn('Could not refresh Shippo label URL for local save', err);
      }
    }
  }
  if (!labelUrl) return '';
  const saved = await saveShippoLabelLocally(labelUrl, txId, {
    date: expense.date || today(),
    vendor: 'Shippo',
    desc: expense.desc || 'Shippo label',
    cat: expense.cat || 'Shipping & Postage',
    amount: expense.origAmount ?? expense.amount ?? 0,
    currency: expense.origCurrency || expense.currency || 'CAD',
  });
  return saved || '';
}

async function fetchShippoTransactionsPageAPI(token, page) {
  const url = `https://api.goshippo.com/transactions/?page=${page}&results=100&expand[]=rate`;
  const resp = await fetch(url, {
    headers: {
      Authorization: `ShippoToken ${token}`,
      'Content-Type': 'application/json'
    }
  });
  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    // Carried as a property too, so a caller can tell a refused token from an
    // outage without parsing the sentence. `status: 0` is this file's existing
    // convention for "could not reach it" — see fetchShippoInvoiceItems.
    const apiError = new Error(`Shippo API error ${resp.status}${txt ? `: ${txt.slice(0, 140)}` : ''}`);
    apiError.status = resp.status;
    throw apiError;
  }
  return resp.json();
}

/**
 * Read the invoices behind the labels — the documents that actually prove
 * payment. Beta endpoint, so this is best-effort by design: any failure returns
 * an empty index plus a reason, and the caller carries on importing labels.
 */
async function fetchShippoInvoiceItems(token) {
  const items = [];
  let page = 1;
  try {
    while (page <= 50) {
      // Documented path is /invoice-items. The app used to ask for
      // /invoices/items/, which does not exist, so every lookup came back
      // "unavailable" and Find receipt never reached Shippo's own records.
      const resp = await fetch(`https://api.goshippo.com/invoice-items?page=${page}&results=100`, {
        headers: { Authorization: `ShippoToken ${token}`, 'Content-Type': 'application/json' },
      });
      if (!resp.ok) {
        return { index: new Map(), unavailable: describeInvoiceAvailability(resp.status), status: resp.status };
      }
      const json = await resp.json();
      const rows = Array.isArray(json?.results) ? json.results : [];
      rows.forEach(r => { const it = parseInvoiceItem(r); if (it) items.push(it); });
      if (!json?.next || !rows.length) break;
      page++;
    }
  } catch (e) {
    console.warn('Shippo invoice items unavailable', e);
    return { index: new Map(), unavailable: describeInvoiceAvailability(0), status: 0 };
  }
  return { index: invoiceIndexByTransaction(items), unavailable: '', status: 200, count: items.length };
}

/** Every "Your Shippo Invoice Receipt" email from the last ~13 months, parsed. */
async function fetchShippoReceiptEmails() {
  const found = await gmailJson('listReceiptEmails', `limit=100&q=${encodeURIComponent(`${SHIPPO_RECEIPT_EMAIL_QUERY} newer_than:400d`)}`);
  const ids = (found.emails || []).map(e => e?.id).filter(Boolean);
  const receipts = [];
  // The batch reader takes twelve messages per call.
  for (let i = 0; i < ids.length; i += 12) {
    const batch = await gmailJson('getEmailContents', `ids=${encodeURIComponent(ids.slice(i, i + 12).join(','))}`);
    (batch.emails || []).forEach(email => {
      const r = email && parseShippoReceiptEmail({ id: email.id, body: email.body || '', date: email.date || '' });
      if (r) receipts.push(r);
    });
  }
  return receipts;
}

/**
 * When each unreceipted label was bought, read back from Shippo.
 *
 * Emailed receipts are matched to labels by purchase time, and expenses
 * imported before that time was kept only have a day. Returns how many
 * expenses gained a time, so the caller knows there is something to save.
 */
async function backfillLabelPurchaseTimes(token, expenses) {
  const missing = (expenses || []).filter(e => shippoTxIdFromRef(e?.ref) && !e.invoiceId && !e.labelCreatedAt);
  let filled = 0;
  for (let i = 0; i < missing.length; i += 5) {
    await Promise.all(missing.slice(i, i + 5).map(async e => {
      try {
        const tx = await fetchShippoObject(token, 'transactions', shippoTxIdFromRef(e.ref));
        if (tx?.object_created) { e.labelCreatedAt = tx.object_created; filled++; }
      } catch (err) {
        console.warn('Could not read when a Shippo label was bought', err);
      }
    }));
  }
  return filled;
}

/**
 * "Find the real receipts" for postage: attach each label's Shippo invoice as
 * the receipt of record, keeping the label behind it. Asks Shippo's invoice
 * records first, then Shippo's receipt emails. Runs from the Receipts card's
 * "Shipping label only" notice and from a single row's "Find receipt" link,
 * which carries that row's ref so the answer can be about that row.
 */
async function findShippoReceipts(btn) {
  const token = (TAX_CENTER.settings?.shippoKey || '').trim();
  if (!token) { showToast('Connect Shippo in Settings first, then try again.', 'warn'); return; }
  if (!navigator.onLine) { showToast('You’re offline — connect to the internet to fetch Shippo receipts.', 'warn'); return; }
  // The row link is an <a>, which `disabled` doesn't stop, so guard a second click here.
  if (btn?.dataset?.busy) return;
  const label = btn?.textContent;
  if (btn) { btn.disabled = true; btn.dataset.busy = '1'; btn.textContent = 'Looking up Shippo receipts…'; }
  const expenses = TAX_CENTER.businessExpenses || [];
  const rowRef = btn?.dataset?.ref || '';
  let found = null;
  const row = rowRef ? expenses.find(e => e?.ref === rowRef) : null;
  try {
    const items = await fetchShippoInvoiceItems(token);
    const unavailable = items.unavailable;
    const { changed, noInvoice } = attachInvoiceReceipts(expenses, items.index);
    let timesFilled = 0;
    // Shippo emails a receipt for every payment, so when its invoice list can't
    // be read (or hasn't caught up), the emails fill the gap.
    if ((unavailable || noInvoice) && sheetsUrl) {
      if (btn) btn.textContent = 'Checking your email for Shippo receipts…';
      try {
        timesFilled = await backfillLabelPurchaseTimes(token, expenses);
        const fromEmail = attachEmailReceipts(expenses, await fetchShippoReceiptEmails());
        changed.push(...fromEmail.changed);
      } catch (e) {
        console.warn('Shippo receipt emails unavailable', e);
      }
    }
    if (changed.length || timesFilled) {
      await saveTaxCenter({ rethrow: true });
      renderTaxCenter();
    }
    found = { attached: changed.length, waiting: noInvoice, problem: unavailable && !changed.length && !sheetsUrl ? unavailable : '' };
    if (row && changed.includes(row)) {
      showToast(changed.length === 1
        ? '✓ Found the Shippo receipt for this label and attached it.'
        : `✓ Found the Shippo receipt for this label, and ${changed.length - 1} other${changed.length === 2 ? '' : 's'}.`);
    } else if (row && !unavailable) {
      showToast(sheetsUrl
        ? 'Couldn’t find Shippo’s receipt for this label yet. Shippo emails one when it charges you — try again once it’s in your inbox.'
        : 'Shippo hasn’t listed a receipt for this label yet. Connect your Google Sheet in Settings so the app can also read the receipt Shippo emails you.', 'warn', 7000);
    } else if (changed.length) {
      showToast(`✓ Attached the Shippo receipt to ${changed.length} postage expense${changed.length === 1 ? '' : 's'}.`);
    } else if (unavailable) {
      showToast(sheetsUrl
        ? 'No matching Shippo receipt emails were found in your Gmail yet. Shippo emails one after each payment — try again once it arrives.'
        : `${unavailable} Connect your Google Sheet in Settings and the app can read Shippo's receipt emails instead.`, 'warn');
    } else {
      showToast(noInvoice
        ? `Shippo hasn’t issued a receipt yet for ${noInvoice} label${noInvoice === 1 ? '' : 's'} — try again once Shippo has charged you for ${noInvoice === 1 ? 'it' : 'them'}.`
        : 'Every postage expense already has its Shippo receipt.');
    }
  } catch (e) {
    console.warn('Finding Shippo receipts failed', e);
    showToast('Couldn’t save the Shippo receipts — nothing was changed. Try again.', 'err');
  } finally {
    // The re-render may already have replaced the link; restoring a detached one is harmless.
    if (btn) { btn.disabled = false; delete btn.dataset.busy; btn.textContent = label; }
  }
  return found;
}

/**
 * Refunds, so a refunded label stops being counted as postage.
 *
 * Nothing read these before, which meant a label refunded after import stayed
 * in the ledger at full price indefinitely.
 */
async function fetchShippoRefunds(token) {
  const refunds = [];
  let page = 1;
  try {
    while (page <= 50) {
      const resp = await fetch(`https://api.goshippo.com/refunds/?page=${page}&results=100`, {
        headers: { Authorization: `ShippoToken ${token}`, 'Content-Type': 'application/json' },
      });
      if (!resp.ok) return { refunds: [], unavailable: `Refunds could not be read (${resp.status}).` };
      const json = await resp.json();
      const rows = Array.isArray(json?.results) ? json.results : [];
      rows.forEach(r => { const rf = parseRefund(r); if (rf && isSettledRefund(rf)) refunds.push(rf); });
      if (!json?.next || !rows.length) break;
      page++;
    }
  } catch (e) {
    console.warn('Shippo refunds unavailable', e);
    return { refunds: [], unavailable: 'Refunds could not be read just now.' };
  }
  return { refunds, unavailable: '' };
}

async function fetchShippoObject(token, resource, id) {
  if (!id) return {};
  const resp = await fetch(`https://api.goshippo.com/${resource}/${encodeURIComponent(id)}`, {
    headers: { Authorization: `ShippoToken ${token}`, 'Content-Type': 'application/json' },
  });
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    const lookupError = new Error(`Shippo ${resource} lookup ${resp.status}${text ? `: ${text.slice(0, 140)}` : ''}`);
    lookupError.status = resp.status;
    throw lookupError;
  }
  return resp.json();
}

async function fetchShippoContext(token, tx) {
  let shipment = tx.shipment && typeof tx.shipment === 'object' ? tx.shipment : {};
  const shipmentId = typeof tx.shipment === 'string' ? tx.shipment : shipment.object_id;
  if (shipmentId && !shipment.address_to) {
    shipment = await fetchShippoObject(token, 'shipments', shipmentId);
  }

  // Shippo sometimes returns address_to as a string ID
  if (typeof shipment.address_to === 'string') {
    try {
      shipment.address_to = await fetchShippoObject(token, 'addresses', shipment.address_to);
    } catch (e) {
      console.warn('Failed to fetch shipment.address_to', e);
    }
  }

  let shippoOrder = tx.order && typeof tx.order === 'object' ? tx.order : {};
  const orderId = typeof tx.order === 'string' ? tx.order : (shippoOrder.object_id || shipment.order);
  if (orderId && !shippoOrder.order_number) {
    shippoOrder = await fetchShippoObject(token, 'orders', orderId);
  }

  // Shippo sometimes returns to_address as a string ID
  if (typeof shippoOrder.to_address === 'string') {
    try {
      shippoOrder.to_address = await fetchShippoObject(token, 'addresses', shippoOrder.to_address);
    } catch (e) {
      console.warn('Failed to fetch shippoOrder.to_address', e);
    }
  }

  return { shipment, shippoOrder };
}

function openPostageAmountEditor(ref) {
  const expense = (TAX_CENTER.businessExpenses || []).find(item =>
    String(item.ref) === String(ref) && needsAmountAttention(item));
  if (!expense) {
    renderShippingReconciliationWorklist();
    showToast('This label no longer needs an amount.', 'ok');
    return;
  }
  window.openEditExpense('businessExpense', '', expense.id);
  const amount = $('edit-exp-amount');
  if (amount) {
    amount.value = '';
    amount.focus();
  }
}

async function processShippoTxToExpense(tx, token, txId, ref, importedCount, context, knownOrders, invoiceIndex = null) {
  const { amount, currency } = await getShippoTxCost(tx, token);
  if (!Number.isFinite(amount) || amount <= 0) return null;

  const dateRaw = tx.object_created || tx.object_updated || '';
  const date = localDay(dateRaw) || today();

  let fxRate = currency === 'CAD' ? 1 : 0;
  if (currency !== 'CAD') {
    try { const historical = await fetchHistoricalRate(currency, 'CAD', date); fxRate = historical?.rate || 0; } catch (_) { /* continue */ }
    if (!fxRate) {
      try { const live = await fetchLiveRate(currency, 'CAD'); fxRate = live?.rate || 0; } catch (_) { /* continue */ }
    }
    if (!fxRate) fxRate = _fxRateCache[`${currency}_CAD`] || 0;
  }
  const fxMissing = !fxRate;

  const labelUrl = tx.label_url || '';
  const localReceipt = labelUrl
    ? await saveShippoLabelLocally(labelUrl, txId, {
      date,
      vendor: 'Shippo',
      desc: `Shippo label${tx.tracking_number ? ` #${tx.tracking_number}` : ''}`,
      cat: 'Shipping & Postage',
      amount,
      currency,
    })
    : null;
  const label = localReceipt || labelUrl;

  // The label is supporting evidence, not the receipt of record. The invoice is
  // what proves the money left the account, so when we know which invoice
  // billed this label, that reference goes first and the label follows.
  const invoiceItem = invoiceIndex ? invoiceIndex.get(txId) : null;
  const invoiceUrl = shippoInvoicePageUrl(invoiceItem?.invoiceId);

  const expense = {
    id: Date.now() + importedCount + 1,
    desc: `Shippo shipping label${tx.tracking_number ? ` #${tx.tracking_number}` : ''}`,
    cat: 'Shipping & Postage',
    currency,
    amount,
    origCurrency: currency,
    origAmount: amount,
    fxRate: fxMissing ? null : fxRate,
    baseAmount: fxMissing ? null : roundCents(amount * fxRate),
    fxMissing,
    date,
    ref,
    receipt: invoiceUrl || label,
    ...(invoiceUrl ? { receiptFiles: label ? [invoiceUrl, label] : [invoiceUrl] } : {}),
    // Kept separate so the ledger can show what each document actually is.
    supportingFiles: label ? [label] : [],
    ...(localReceipt && isOurCloudReceipt(localReceipt) ? { receiptCloudAt: new Date().toISOString() } : {}),
    invoiceId: invoiceItem?.invoiceId || '',
    // To the second, so the receipt Shippo emails moments later can be matched to it.
    labelCreatedAt: tx.object_created || '',
    trackingUrl: tx.tracking_url_provider || '',
    // The parcel's identity across every road postage arrives by (emails, the
    // Canada Post sweep): without it the same label was filed twice.
    trackingNumber: normalizeTrackingNumber(tx.tracking_number),
    trip: '',
  };
  return enrichShippoExpense(expense, tx, context.shipment, context.shippoOrder, knownOrders);
}

/**
 * Add a cancelling entry for every refunded label that doesn't already have one.
 *
 * Deliberately additive rather than editing or deleting the original expense:
 * the original charge did happen, and an audit trail that shows the charge and
 * the credit is the honest record. It also makes the operation idempotent —
 * re-running the import cannot double-credit, because each refund carries its
 * own reference.
 */
function applyShippoRefunds(refunds) {
  if (!Array.isArray(refunds) || !refunds.length) return 0;

  const expenses = TAX_CENTER.businessExpenses || [];
  const byRef = new Map(expenses
    .filter(e => String(e?.ref || '').startsWith('shippo:'))
    .map(e => [String(e.ref), e]));
  const alreadyCredited = new Set(expenses
    .map(e => String(e?.ref || ''))
    .filter(r => r.startsWith('shippo-refund:')));

  let added = 0;
  const freed = [];
  refunds.forEach((refund, i) => {
    if (alreadyCredited.has(`shippo-refund:${refund.id}`)) return;
    const original = byRef.get(`shippo:${refund.transactionId}`);
    if (!original) return; // never imported the label, so nothing to reverse
    if (refundState(original, expenses) === 'refunded') {
      original.refundRequest = { ...(original.refundRequest || {}), id: refund.id, status: 'SUCCESS' };
      return;
    }
    const entry = refundCredit(original, { refundId: refund.id, date: refund.date || original.date }, Date.now() + 500000 + i);
    if (!entry) return;
    original.refundRequest = { ...(original.refundRequest || {}), id: refund.id, status: 'SUCCESS' };
    expenses.unshift(entry);
    added++;
    const orderNum = normalizeShippingOrderNumber(original.shippingOrderNumber);
    const tracking = original.trackingNumber || '';
    if (!orderNum) return;
    for (const [bookId, st] of Object.entries(states)) {
      // Tried on a copy first: an order that has since been sent with another label is left alone.
      for (const entry of (st?.hist || [])) if (normalizeShippingOrderNumber(entry?.num) === orderNum && unshipOrderForRefund({ ...entry }, tracking)) freed.push({ bookId, entry, tracking });
    }
  });
  changeOrders(freed, 'Label refunded', (sale, { tracking }) => unshipOrderForRefund(sale, tracking)).catch(e => console.warn('Refund unship save failed', e));
  return added;
}

const SHIPPO_WATCH_INTERVAL_MS = 5 * 60 * 1000;

let _shippoWatchStarted = false;
let _shippoLastCheckAt = 0;
let _shippoChecking = false;

/**
 * Ask Shippo whether anything new has been bought, and file it if so.
 *
 * Reads page one only. Shippo returns transactions newest-first and the
 * ledger's own refs are the dedupe surface, so in the steady state — nothing
 * new since last time — this is a single request that writes nothing.
 */
async function refreshShippoLabelsIfDue({ force = false } = {}) {
  const { online, visible } = browserWatchState();
  const configured = !!TAX_CENTER.settings?.shippoKey;
  const due = force
    ? configured && online && !_shippoChecking
    : dueForShippoCheck({
      lastCheckedAt: _shippoLastCheckAt,
      now: Date.now(),
      // Widened once Shippo has refused twice running, so a dead endpoint is
      // not asked every five minutes for the rest of the day.
      intervalMs: effectiveInterval(SHIPPO_WATCH_INTERVAL_MS, integrationBackoffMs('shippo', SHIPPO_WATCH_INTERVAL_MS)),
      online,
      configured,
      visible,
      busy: _shippoChecking,
    });
  if (!due) return null;

  _shippoChecking = true;
  _shippoLastCheckAt = Date.now();
  try {
    const result = await importShippoShippingFromApi({
      silent: true, maxPages: 1, skipInvoices: true, skipRefunds: true,
    });
    noteIntegrationSuccess('shippo');
    if (result?.imported) showShippoLabelAlert(result);
    return result;
  } catch (error) {
    // The failure is recorded rather than swallowed. This used to end at
    // console.warn on the belief that the sync chip already reported a dead
    // connection — it does not; that chip reports the Firestore write queue,
    // so a refused Shippo token read exactly like a day with no labels.
    console.warn('Shippo label watch failed', error);
    noteIntegrationFailure('shippo', error, {
      online,
      configured,
    });
    return null;
  } finally {
    _shippoChecking = false;
  }
}

/** The card announcing labels that filed themselves. */
function showShippoLabelAlert(result) {
  const said = describeImportedLabels({
    imported: result?.imported || 0,
    linked: result?.autoLinked || 0,
    needsReview: result?.needsReview || 0,
  });
  if (!said.count) return;
  pushAppAlert({
    id: 'shippo-labels',
    icon: '🏷️',
    title: said.title,
    detail: said.detail,
    actionLabel: said.needsReview ? `Review ${said.needsReview} label${said.needsReview === 1 ? '' : 's'}` : '',
    action: said.needsReview ? 'openShippingReconciliationFromAlert(event)' : '',
  });
}

/**
 * The card's Review button: open the review inbox on the labels, wherever the
 * publisher happens to be. The inbox is a window over whatever screen is open,
 * so unlike the Tax Centre worklist it needs no navigation to be seen.
 */
function openShippingReconciliationFromAlert(event, source = '') {
  if (event) event.stopPropagation();
  dismissAppAlert('shippo-labels');
  if (source) dismissAppAlert(`postage-sweep-${source === 'email' ? 'your-email' : 'canada-post'}`);
  openReviewInbox({ filter: 'label' });
}

/**
 * Start watching. Three triggers, because a PWA is used three ways: left open
 * on a desk (the timer), switched back to from another app (visibility), and
 * picked up again once the signal returns (online).
 */
function startShippoLabelWatch() {
  if (_shippoWatchStarted || typeof window === 'undefined') return;
  _shippoWatchStarted = true;
  // Seeded from the last real import rather than from now, so an app opening
  // on a week-old answer checks straight away instead of sitting on it.
  const last = Date.parse(TAX_CENTER.settings?.shippoLastImportAt || '');
  _shippoLastCheckAt = Number.isFinite(last) ? last : 0;

  // Timer, return-to-app and reconnect, from the shared scheduler rather than
  // wired by hand here — the same three triggers the storefront watch and the
  // postage sweep use, so there is one place they can be reasoned about.
  startWatch(() => { refreshShippoLabelsIfDue(); }, { intervalMs: SHIPPO_WATCH_INTERVAL_MS });
}

/**
 * Bring labels bought outside this app into the ledger.
 *
 * One body, two callers. The Tax Centre button runs it the way it always has —
 * the full sweep, invoices and refunds included, nothing written until the
 * publisher confirms a summary. The background watch runs the same code with
 * `{ silent: true, maxPages: 1 }`, which is what makes a label bought on
 * Shippo's website turn up here on its own instead of waiting four clicks deep
 * in a screen nobody had a reason to open.
 *
 * Two things had to change for the second caller to be possible at all, and
 * both were latent bugs rather than new requirements: the token was read only
 * from a DOM input, and `btn.disabled` was written unguarded — so any call made
 * before the Tax Centre had ever rendered threw on the first line that touched
 * the page.
 */
async function importShippoShippingFromApi({
  silent = false,
  maxPages = 200,
  skipInvoices = false,
  skipRefunds = false,
  token: tokenOverride = '',
} = {}) {
  const keyEl = $('tc-shippo-key');
  const statusEl = silent ? null : $('tc-shippo-status');
  const btn = silent ? null : $('tc-shippo-btn');
  // The saved key is the fallback, not the input: the watch runs with no Tax
  // Centre on screen and so no input to read.
  const token = String(tokenOverride || keyEl?.value || TAX_CENTER.settings?.shippoKey || '').trim();
  if (!token) {
    if (!silent) showToast('⚠ Enter your Shippo API token first', 'warn');
    return null;
  }

  if (!TAX_CENTER.settings) TAX_CENTER.settings = {};
  if (TAX_CENTER.settings.shippoKey !== token) {
    TAX_CENTER.settings.shippoKey = token;
    saveTaxCenter().catch(e => console.warn('Shippo key save failed', e));
  }

  if (btn) btn.disabled = true;
  if (statusEl) statusEl.textContent = 'Fetching Shippo transactions…';

  if (!TAX_CENTER.businessExpenses) TAX_CENTER.businessExpenses = [];
  const existingExpensesByRef = new Map((TAX_CENTER.businessExpenses || [])
    .filter(expense => String(expense?.ref || '').startsWith('shippo:'))
    .map(expense => [String(expense.ref), expense]));
  const importedIds = new Set(Array.from(existingExpensesByRef.keys())
    .map(ref => ref.replace(/^shippo:/, ''))
    .filter(Boolean));
  const fetchedIds = new Set();
  const pendingExpenses = [];
  const stagedExistingEnrichments = [];
  const knownOrders = getShippingReconciliationOrders();
  // Labels already filed by another road, by tracking number.
  const trackedPostage = postageTrackingIndex(TAX_CENTER.businessExpenses || []);
  let enrichedCount = 0;
  let contextFailureCount = 0;
  let amountsFilled = 0;

  let imported = 0;
  let skipped = 0;
  let alreadyImported = 0; // already in the ledger from a prior run (deduped)
  let totalUsd = 0;
  let page = 1;
  let hasMore = true;

  // Pull the money records first so each label can be tied to the invoice that
  // billed it. Both are best-effort: an unavailable beta endpoint must not stop
  // the postage import that already worked.
  // The background check skips both. They are two extra paged sweeps for
  // reconciliation completeness, not for noticing that a label exists, and
  // running them every few minutes would turn a one-request check into three.
  // The Tax Centre sweep still does the whole job.
  if (statusEl) statusEl.textContent = 'Fetching Shippo invoices…';
  const invoiceResult = skipInvoices
    ? { index: new Map(), count: 0, unavailable: '' }
    : await fetchShippoInvoiceItems(token);
  const invoiceIndex = invoiceResult.index;
  if (statusEl) statusEl.textContent = 'Fetching Shippo refunds…';
  const refundResult = skipRefunds ? { refunds: [] } : await fetchShippoRefunds(token);

  try {
    while (hasMore && page <= maxPages) {
      // Shippo list transactions endpoint:
      //   GET /transactions with optional filters (rate, object_status,
      //   tracking_status, page, results). We intentionally avoid status
      //   query filters here so valid paid labels in non-default states
      //   still appear and can be imported.
      const json = await fetchShippoTransactionsPageAPI(token, page);
      const rows = json.results || [];
      const CHUNK_SIZE = 10;
      ({ enrichedCount, contextFailureCount, amountsFilled, imported, skipped, alreadyImported, totalUsd } = await readLabelPage({ token, existingExpensesByRef, importedIds, fetchedIds, pendingExpenses, stagedExistingEnrichments, knownOrders, trackedPostage, enrichedCount, contextFailureCount, amountsFilled, imported, skipped, alreadyImported, totalUsd, invoiceIndex, rows, CHUNK_SIZE }));
      hasMore = Boolean(json.next);
      page += 1;
      if (statusEl) statusEl.textContent = `Fetched ${imported + skipped} transactions…`;
    }

    // The confirmation is the publisher's gate on writing to their own ledger,
    // and the background check does not get to skip it by pretending to be one.
    // It is skipped because there is nobody at the screen to ask, and what it
    // guards is affordable without asking: only GET requests were made, no money
    // was spent, and the summary card afterwards reports every line that landed.
    if (await askToAdd({ silent, statusEl, importedIds, pendingExpenses, stagedExistingEnrichments, enrichedCount, imported, alreadyImported })) return;

    applyShippoExpenseEnrichments(stagedExistingEnrichments);
    if (pendingExpenses.length > 0) TAX_CENTER.businessExpenses.unshift(...pendingExpenses.reverse());
    // An email or receipt that described one of these labels was filed as its
    // own cost; it gives way to the Shippo record (its order link carried over),
    // which also lets the label below link to its order on its own.
    const duplicatesRemoved = dropDuplicatePostage();

    // Link what is exact enough to link without asking. Runs over the whole
    // ledger rather than just this batch, because the guard that matters —
    // no two labels claiming one order — cannot be judged from a batch alone,
    // and because a label imported last week whose order only arrived today
    // deserves the same treatment as one that arrived a moment ago.
    const autoLinked = applyConfidentShippingLinks();

    // Cancel out anything Shippo refunded. A refunded label that was imported
    // before the refund happened stayed in the ledger at full price, which
    // overstates postage and understates profit for as long as nobody notices.
    const refundsAdded = applyShippoRefunds(refundResult.refunds);

    // A check that changed nothing must not write anything. The background
    // watch runs every few minutes, and the two settings stamps below always
    // differ from last time — so saving unconditionally would push the whole
    // tax document to Firestore roughly a hundred times a working day to record
    // that nothing had happened, costing quota, battery and sync churn for no
    // information. The manual sweep still always stamps, because a publisher who
    // pressed the button is owed a "last synced" time either way.
    const changed = imported > 0 || enrichedCount > 0 || autoLinked > 0 || refundsAdded > 0 || duplicatesRemoved > 0 || amountsFilled > 0;
    if (!silent || changed) {
      TAX_CENTER.settings.shippoImportedObjectIds = Array.from(importedIds).slice(-10000);
      TAX_CENTER.settings.shippoLastImportAt = new Date().toISOString();
      await saveTaxCenter();
      renderTaxCenter();
    }
    sayWhatCameIn({ silent, statusEl, enrichedCount, contextFailureCount, imported, skipped, alreadyImported, totalUsd, invoiceResult, duplicatesRemoved, refundsAdded });
    return { imported, alreadyImported, skipped, enrichedCount, autoLinked, needsReview: reconciliationBacklog() };
  } catch (e) {
    console.error(e);
    if (statusEl) statusEl.textContent = `Error: ${e.message || e}`;
    if (!silent) showToast('⚠ Shippo import failed', 'err');
    // A background check that failed must say so to its caller rather than
    // resolving as though it found nothing — "nothing new" and "could not ask"
    // are different answers and only one of them is reassuring.
    if (silent) throw e;
  } finally {
    if (btn) btn.disabled = false;
  }
}

/** Asks before anything is added to the books. True when the answer was no. */
async function askToAdd({ silent, statusEl, importedIds, pendingExpenses, stagedExistingEnrichments, enrichedCount, imported, alreadyImported }) {
  if (imported > 0 && !silent) {
    // Build a cost breakdown so the confirmation reflects what will actually
    // be written: total CAD, original amounts per currency, and date range.
    const totalCad = pendingExpenses.reduce((s, e) => s + (e.baseAmount || 0), 0);
    const byCur = {};
    for (const e of pendingExpenses) byCur[e.currency] = (byCur[e.currency] || 0) + (e.amount || 0);
    const curLines = Object.keys(byCur).sort()
      .map(c => `  • ${byCur[c].toFixed(2)} ${c}`).join('\n');
    let minDate = '', maxDate = '';
    for (let i = 0; i < pendingExpenses.length; i++) {
      const d = pendingExpenses[i].date;
      if (!d) continue;
      if (!minDate || d < minDate) minDate = d;
      if (!maxDate || d > maxDate) maxDate = d;
    }
    const range = minDate ? `${minDate} → ${maxDate}` : '—';

    const accept = await confirmDialog(
      `Add ${imported} new Shippo shipping cost${imported === 1 ? '' : 's'} to your master ledger?\n\n` +
      `Total: ${totalCad.toFixed(2)} CAD\n` +
      `Original amounts:\n${curLines}\n` +
      `Dates: ${range}\n` +
      (alreadyImported ? `Already in ledger (skipped): ${alreadyImported}\n` : '') +
      `\nOnly new labels are listed above — nothing is written until you confirm.`,
      { title: 'Import Shippo shipping costs', okLabel: 'Add to ledger' }
    );
    if (!accept) {
      if (stagedExistingEnrichments.length) {
        applyShippoExpenseEnrichments(stagedExistingEnrichments);
        TAX_CENTER.settings.shippoImportedObjectIds = Array.from(importedIds).slice(-10000);
        TAX_CENTER.settings.shippoLastImportAt = new Date().toISOString();
        await saveTaxCenter();
        renderTaxCenter();
      }
      if (statusEl) statusEl.textContent = `Found ${imported} new Shippo transactions (${totalCad.toFixed(2)} CAD). Import cancelled before ledger insertion.`;
      showToast(
        enrichedCount
          ? `New Shippo expense import cancelled; ${enrichedCount} existing expense${enrichedCount === 1 ? '' : 's'} reconciled`
          : 'Shippo import cancelled before insertion',
        enrichedCount ? 'ok' : 'warn',
      );
      return true;
    }
  }
  return false;
}

/** Turns one page of Shippo labels into costs. */
async function readLabelPage({ token, existingExpensesByRef, importedIds, fetchedIds, pendingExpenses, stagedExistingEnrichments, knownOrders, trackedPostage, enrichedCount, contextFailureCount, amountsFilled, imported, skipped, alreadyImported, totalUsd, invoiceIndex, rows, CHUNK_SIZE }) {
  for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
    const chunk = rows.slice(i, i + CHUNK_SIZE);

    const chunkResults = await Promise.all(chunk.map(async (tx, chunkIdx) => {
      const result = { skipped: false, alreadyImported: false, staged: null, expense: null, txId: null, contextFailure: false, ref: null };
      const status = String(tx?.status || '').toUpperCase();
      if (!tx || status === 'REFUNDED' || status === 'ERROR' || status === 'INVALID') { result.skipped = true; return result; }
      const txId = String(tx.object_id || '').trim();
      if (!txId) { result.skipped = true; return result; }
      const ref = `shippo:${txId}`;
      result.txId = txId;
      result.ref = ref;

      if (fetchedIds.has(txId)) { result.alreadyImported = true; return result; }
      fetchedIds.add(txId);

      const existingExpense = existingExpensesByRef.get(ref);
      // The Canada Post sweep already filed this parcel from the carrier's own
      // record: that is the cost of record, so Shippo's copy isn't a second one.
      // (A copy read off an email gives way to this label instead, below.)
      const sameLabel = !existingExpense && trackedPostage.get(normalizeTrackingNumber(tx.tracking_number));
      if (sameLabel && postageRowSource(sameLabel) === 'canadapost') {
        // Canada Post gave no price for it: Shippo's is the figure we have.
        if (sameLabel.amountUnknown) {
          const cost = await getShippoTxCost(tx, token).catch(() => null);
          if (cost && cost.currency === 'CAD' && Number.isFinite(cost.amount) && cost.amount > 0) {
            Object.assign(sameLabel, {
              amount: cost.amount, origAmount: cost.amount, baseAmount: roundCents(cost.amount),
              currency: 'CAD', origCurrency: 'CAD', amountUnknown: false,
            });
            if (!cpText(sameLabel.receipt) && tx.label_url) sameLabel.receipt = tx.label_url;
            result.filledAmount = true;
          }
        }
        result.alreadyImported = true;
        return result;
      }
      // A dismissed label was set aside on purpose (hand sale, personal parcel):
      // re-enriching it would wipe that and could auto-link it to an order.
      if (existingExpense && (existingExpense.shippingMatchStatus === 'matched' || existingExpense.shippingMatchStatus === 'dismissed')) {
        result.alreadyImported = true;
        return result;
      }

      let context = { shipment: {}, shippoOrder: {} };
      let contextLoaded = true;
      try {
        context = await fetchShippoContext(token, tx);
      } catch (error) {
        console.warn(`Shippo context lookup failed for ${txId}`, error);
        result.contextFailure = true;
        contextLoaded = false;
      }

      if (existingExpense) {
        const staged = stageShippoExpenseEnrichment(
          existingExpense, tx, context.shipment, context.shippoOrder, knownOrders, contextLoaded,
        );
        if (staged) result.staged = staged;
        result.alreadyImported = true;
        return result;
      }

      const expense = await processShippoTxToExpense(
        tx, token, txId, ref, imported + i + chunkIdx, context, knownOrders, invoiceIndex,
      );

      if (!expense) {
        result.skipped = true;
        return result;
      }

      result.expense = expense;
      return result;
    }));

    for (const res of chunkResults) {
      if (res.contextFailure) contextFailureCount++;
      if (res.filledAmount) amountsFilled++;
      if (res.skipped) { skipped++; continue; }
      if (res.alreadyImported) {
        alreadyImported++;
        if (res.staged) {
          const staged = res.staged;
          stagedExistingEnrichments.push(staged);
          enrichedCount++;
        }
        continue;
      }
      if (res.expense) {
        pendingExpenses.push(res.expense);
        existingExpensesByRef.set(res.ref, res.expense);
        importedIds.add(res.txId);
        imported++;
        if (res.expense.currency === 'USD') totalUsd += res.expense.amount;
      }
    }
  }
  return { enrichedCount, contextFailureCount, amountsFilled, imported, skipped, alreadyImported, totalUsd };
}

/** Says what was added, in one line. */
function sayWhatCameIn({ silent, statusEl, enrichedCount, contextFailureCount, imported, skipped, alreadyImported, totalUsd, invoiceResult, duplicatesRemoved, refundsAdded }) {
  const dupNote = alreadyImported ? ` ${alreadyImported} already imported.` : '';
  const enrichNote = enrichedCount ? ` ${enrichedCount} existing expense${enrichedCount === 1 ? '' : 's'} reconciled.` : '';
  const contextNote = contextFailureCount ? ` ${contextFailureCount} label${contextFailureCount === 1 ? '' : 's'} still need review because Shippo details could not load.` : '';
  const refundNote = refundsAdded ? ` ${refundsAdded} refund${refundsAdded === 1 ? '' : 's'} credited back.` : '';
  // Say plainly when the money receipts could not be read, rather than
  // leaving the owner to assume the labels are proof of payment.
  const invoiceNote = invoiceResult.unavailable
    ? ` ${invoiceResult.unavailable}`
    : (invoiceResult.count ? ` Matched ${invoiceResult.count} invoice line${invoiceResult.count === 1 ? '' : 's'}.` : '');
  const duplicateNote = duplicatesRemoved ? ` ${duplicatesRemoved} label${duplicatesRemoved === 1 ? ' was' : 's were'} counted twice (also filed from an email) — the extra cost${duplicatesRemoved === 1 ? '' : 's'} removed.` : '';
  const reconciliationNote = `${enrichNote}${contextNote}${refundNote}${duplicateNote}${invoiceNote}`;
  if (statusEl) statusEl.textContent = imported
    ? `Imported ${imported} new Shippo transactions.${dupNote}${skipped ? ` ${skipped} skipped.` : ''}${totalUsd ? ` USD imported: ${totalUsd.toFixed(2)}.` : ''}${reconciliationNote}`
    : `No new Shippo transactions to import.${dupNote}${skipped ? ` ${skipped} skipped.` : ''}${reconciliationNote}`;
  if (!silent) {
    showToast(
      (imported
        ? `Imported ${imported} new Shippo expense${imported === 1 ? '' : 's'}`
        : (alreadyImported ? `No new Shippo expenses (${alreadyImported} already imported)` : 'No new Shippo expenses to import')) + reconciliationNote,
      imported || enrichedCount ? 'ok' : 'warn',
    );
  }
}

export {
  ensureShippoLabelSavedLocally,
  fetchShippoContext,
  fetchShippoObject,
  fetchShippoTransactionsPageAPI,
  findShippoReceipts,
  getShippoTxCost,
  importShippoShippingFromApi,
  openPostageAmountEditor,
  openShippingReconciliationFromAlert,
  openShippoLabel,
  processShippoTxToExpense,
  refreshShippoLabelsIfDue,
  saveShippoLabelLocally,
  startShippoLabelWatch,
};
