// Canada Post labels on the Shipping page: buying one, and cancelling or sending the day’s list. Nothing is bought without the owner saying yes.
import { isAuthor } from '../core/session.js';
import { TAX_CENTER } from '../core/tax-book.js';
import {
  buyCanadaPostLabel, fetchCanadaPostManifestArtifact, getArchivedShipmentContext, markArchivedShipmentsTransmitted,
  refundCanadaPostShipment, resolveCanadaPostCredentials, transmitCanadaPostShipments, validateCanadaPostAccount,
  validateDeclarationId, voidCanadaPostShipment,
} from '../lib/carriers/canadapost.js';
import { $ } from '../lib/dom.js';
import { downloadBlob } from '../lib/download.js';
import { escapeHtml } from '../lib/html.js';
import { confirmDialog } from '../lib/modal.js';
import { showToast } from '../lib/toast.js';
import { formatDeclarationId } from '../lib/zonos.js';
import { afterLabelBought, sayWhyLabelFailed } from './canadapost-labels-after.js';
import {
  addressIncomplete, addressRefused, askForDeclaration, askToBuyLabel, labelRequest, readLabelAddresses, readParcel,
  showWhatIsMissing, whatIsBeingBought,
} from './canadapost-labels-request.js';
import { _cpLabelContext, closeCanadaPostLabelModal, showArchivedCanadaPostLabels } from './canadapost-labels-window.js';
import { _cpRatesQuotedFor, canadaPostQuoteFingerprint, hideCanadaPostRatesCard } from './canadapost-rates.js';
import { currentDutyPrepaymentRoute, currentLiveReadiness } from './customs.js';
import { noAnswer, notRefunded, recordLabelRefundRequest } from './label-refunds.js';
import { savedShippingOrigin } from './ship-form-values.js';
import { confirmNoExistingLabel } from './shippo-labels.js';

export {
  closeCanadaPostLabelModal, copyCanadaPostPin, downloadCanadaPostLabelModal, openCanadaPostPurchasedLabel,
  printCanadaPostLabelModal, reprintArchivedCanadaPostLabel, retryFetchCanadaPostLabelArtifact,
  showArchivedCanadaPostLabels, showCanadaPostLabelModal,
} from './canadapost-labels-window.js';

/**
 * Buy a Canada Post shipping label for the chosen service.
 *
 * Guarded against re-entry: every press of this button is a real charge against
 * a real account, and a slow network is exactly when someone presses it twice.
 * Two presses used to mean two labels and two charges, with only one of them
 * ever reaching the ledger or the order.
 */
let _cpPurchaseInFlight = false;

export async function buyCanadaPostLabelHandler(serviceCode, serviceName, quotedPrice, buttonEl = null) {
  if (_cpPurchaseInFlight) {
    showToast('A label purchase is already running — give it a moment', 'warn');
    return;
  }
  setCanadaPostPurchaseBusy(true, buttonEl);
  try {
  if (!_cpRatesQuotedFor || _cpRatesQuotedFor !== canadaPostQuoteFingerprint()) {
    hideCanadaPostRatesCard();
    showToast('⚠ The parcel changed. Get fresh Canada Post rates before buying.', 'warn');
    return;
  }
  const isTest = !!TAX_CENTER.settings?.cpTestMode;
  // The same form-then-saved sender the go-live check reads, so what it
  // approved is what gets printed. Stand-in details are for sandbox labels
  // only; a live label never carries an invented return address.
  const { sfName, sfCompany, sfPhone, sfAddr, sfAddr2, sfCity, sfProv, sfZip, stName, stCompany, stPhone, stAddr, stAddr2, stCity, stState, stZip, stCountryCode } = readLabelAddresses(isTest);

  if (addressIncomplete({ stAddr, stCity, stZip, stCountryCode })) return;

  const { lengthCm, widthCm, heightCm, weightKg } = readParcel();

  const { apiKey, apiSecret, customerNumber, contractId } = resolveCanadaPostCredentials(TAX_CENTER.settings || {});
  const isEnabled = TAX_CENTER.settings?.cpEnabled !== false;

  // Pre-flight, before any dialog: the same audit the rates card runs, so what
  // stops a purchase here is the same thing shown on the card rather than a
  // stray error thrown from inside the API client after the confirmation.
  const audit = validateCanadaPostAccount({ apiKey, apiSecret, customerNumber, contractId, isTest });

  if (!isEnabled) {
    showToast('⚠ Direct Canada Post API is switched off — turn it on in Settings › Shipping to buy labels', 'warn');
    return;
  }
  if (!audit.ok) {
    showToast(`⚠ ${audit.errors[0]}`, 'err');
    return;
  }
  const readiness = currentLiveReadiness();
  if (readiness.blockers.length) {
    return await showWhatIsMissing(readiness);
  }
  if (await addressRefused()) return;
  // Prices shown while offline are the app's own estimates, not Canada Post
  // quotes. Buying against one would post a guessed amount to the ledger as if
  // it were the real charge, and the purchase itself needs the network anyway.
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    showToast('⚠ You are offline. Reconnect before buying a label — the prices shown are estimates, not Canada Post quotes.', 'warn');
    return;
  }

  // U.S. duty prepayment, in the order Canada Post documents it.
  //
  // With a Zonos VERIFIED ACCOUNT, the app does NOT create the declaration.
  // Canada Post's own integration guide is explicit about who mints it:
  //
  //   1. You create a shipment as per your normal process.
  //   2. Canada Post generates a Declaration ID.
  //   3. Canada Post links the Declaration ID to your shipment's tracking number.
  //   4. Canada Post issues a shipping label.
  //   5. Zonos pays CBP directly, using the tracking number and the data Canada
  //      Post shares with them.
  //   6. Zonos invoices you for the duty.
  //
  // All the account key does is ride along on the request header
  // (`X-CPC-Zonos-Key`), which buyCanadaPostLabel already sends. That is the
  // whole integration.
  //
  // This used to call Zonos' declarationCreateWorkflow whenever an account key
  // was present, and put whatever came back into the Canada Post request. That
  // was wrong twice over: that mutation belongs to Zonos' Landed Cost/Checkout
  // product rather than to Canada Post's prepayment declaration, and even if it
  // had returned something, sending a self-minted id would override the one
  // Canada Post is supposed to generate and link to the tracking number — the
  // link that is the actual proof of prepayment. So with an account key we send
  // the key and nothing else, and read back the id Canada Post issues.
  let declarationId = ($('sp-zonos-declaration-id')?.value || '').trim();

  const dutyRoute = currentDutyPrepaymentRoute();
  // A U.S. label cannot be bought without a Declaration ID entered by hand.
  //
  // Absolute, by the shop owner's instruction: no Verified Account bypass, no
  // settings toggle, no "carry on anyway". All three escape hatches that used
  // to sit here are gone, and that is the point — each one ended with a parcel
  // crossing the border with the duty unpaid, which the shop only finds out
  // about weeks later when the customer is billed at their door.
  //
  // The check is on the FORMAT, not merely on the field being non-empty. A
  // half-typed code is not a declaration: letting eight characters through
  // would buy a label carrying an id Canada Post can match to nothing, which
  // is the same outcome as sending none, minus the warning.
  declarationId = formatDeclarationId(declarationId);

  if (stCountryCode === 'US' && !validateDeclarationId(declarationId)) {
    return await askForDeclaration(declarationId);
  }

  // Everything that decides whether this is the right thing to spend money on:
  // what is being bought, where it is going, how much, and which account pays.
  const destinationLine = [stCity, stState, stCountryCode].filter(Boolean).join(', ');
  const details = whatIsBeingBought({ serviceName, quotedPrice, stName, stAddr, stAddr2, stZip, stCountryCode, audit, declarationId, dutyRoute, destinationLine });

  const prefilledOrder = $('ship-prefill-dest')?.dataset.orderNumber || $('sp-order-num')?.value;
  if (!isTest && prefilledOrder && !(await confirmNoExistingLabel(prefilledOrder))) return;

  const confirmed = await askToBuyLabel(quotedPrice, isTest, details);

  if (!confirmed) return;
  // Recheck after the dialog: the form can change while it is open.
  if (_cpRatesQuotedFor !== canadaPostQuoteFingerprint()) {
    hideCanadaPostRatesCard();
    showToast('⚠ The parcel changed while confirming. Get fresh Canada Post rates.', 'warn');
    return;
  }

  showToast('⏳ Creating shipment and generating Canada Post label...', 'ok');

  const customsValRaw = String($('sp-customs-value')?.value || '25').replace(/[^0-9.]/g, '');
  const customs = stCountryCode !== 'CA' ? {
    quantity: Math.max(1, parseInt($('sp-qty')?.value, 10) || 1),
    declaredValue: parseFloat(customsValRaw || '25'),
    description: $('sp-customs-description')?.value || 'Printed books',
    hsCode: $('sp-customs-hs')?.value || '4901.99',
    declarationId
  } : null;

  const orderNum = $('sp-order-num')?.value || `ORDER-${Date.now().toString().slice(-6)}`;

  try {
    const result = await buyCanadaPostLabel(labelRequest({ serviceCode, isTest, sfName, sfCompany, sfPhone, sfAddr, sfAddr2, sfCity, sfProv, sfZip, stName, stCompany, stPhone, stAddr, stAddr2, stCity, stState, stZip, stCountryCode, lengthCm, widthCm, heightCm, weightKg, apiKey, apiSecret, customerNumber, contractId, declarationId, customs, orderNum }));

    // A test run walks the same path a real purchase does — order, ledger,
    // archive, label modal — so the sandbox actually rehearses the thing it is
    // meant to rehearse. It used to stop dead here, which left the whole second
    // half of the flow untested. Every record it writes is stamped `simulated`
    // and shown as a test, so nothing it leaves behind can pass for a purchase.
    const isSim = !!result.isSimulated;

    declarationId = await afterLabelBought({ serviceName, quotedPrice, declarationId, orderNum, result, isSim });
  } catch (err) {
    console.error('Canada Post label purchase error:', err);
    sayWhyLabelFailed(audit, err);
  }
  } finally {
    setCanadaPostPurchaseBusy(false, buttonEl);
  }
}

/**
 * Void and request a refund for a Canada Post label.
 */
export async function voidCanadaPostLabelAction(pin, { asked = false } = {}) {
  const context = getArchivedShipmentContext(pin) || _cpLabelContext || { trackingPin: pin };
  const targetPin = context.trackingPin || pin;
  const shipmentId = context.shipmentId || targetPin;
  const isSim = !!(context.isSimulated || String(shipmentId).startsWith('CP-SHIP-'));

  const userConfirmed = asked || (typeof confirmDialog === 'function'
    ? await confirmDialog({
        title: 'Void & Refund Canada Post Label?',
        message: isSim
          ? `Mark practice label ${escapeHtml(targetPin)} as voided on this device? (No live Canada Post request will be sent.)`
          : `Are you sure you want to request a refund for Canada Post label ${escapeHtml(targetPin)}? This will send a cancellation/refund request to Canada Post and remove the cached label from this device.`,
        confirmText: isSim ? 'Void Practice Label' : 'Request Refund',
        cancelText: 'Keep Label',
        danger: true
      })
    : window.confirm(`Request refund for Canada Post label ${targetPin}?`));

  if (!userConfirmed) return notRefunded('');

  const { apiKey, apiSecret, customerNumber, isTest } = resolveCanadaPostCredentials(TAX_CENTER.settings || {});
  try {
    if (!isSim) {
      const useVoid = context.shipmentStatus === 'created';
      showToast(useVoid ? 'Voiding un-transmitted Canada Post label…' : 'Submitting refund request to Canada Post…');
      if (useVoid) {
        await voidCanadaPostShipment({
          shipmentId,
          trackingPin: targetPin,
          customerNumber: context.customerNumber || customerNumber,
          apiKey,
          apiSecret,
          isTest
        });
      } else {
        await refundCanadaPostShipment({
          shipmentId,
          trackingPin: targetPin,
          customerNumber: context.customerNumber || customerNumber,
          apiKey,
          apiSecret,
          isTest
        });
      }
    }
    const cpExpense = (TAX_CENTER.businessExpenses || []).find(e => e && e.ref === `canadapost:${targetPin}`);
    if (cpExpense) await recordLabelRefundRequest(cpExpense, { status: isSim ? 'VOIDED' : 'REQUESTED', tracking: targetPin });
    showToast(
      isSim
        ? '✓ Practice label marked voided.'
        : '✓ Refund requested from Canada Post. The order is back on your to-ship list. Once the money shows up on your Canada Post account, press “Refund arrived” in the shipping ledger.',
      'ok',
      9000
    );
    if (!asked) {
      closeCanadaPostLabelModal();
      showArchivedCanadaPostLabels();
    }
    return { ok: true };
  } catch (err) {
    showToast(`⚠ Refund request failed: ${err.message}`, 'err');
    return notRefunded(err.message, err);
  }
}

/**
 * Lock every Buy Label button on the card while one purchase is in flight —
 * not just the one that was pressed, since they all spend from the same
 * account and only one label is wanted.
 */
function setCanadaPostPurchaseBusy(busy, buttonEl) {
  _cpPurchaseInFlight = busy;
  document.querySelectorAll('.cp-buy-btn').forEach(btn => {
    if (busy) {
      // Remember the pre-lock state: a button the card disabled for its own
      // reason (offline estimates, incomplete account) must stay disabled when
      // this unlocks, not be quietly switched on.
      btn.dataset.cpWasDisabled = btn.disabled ? '1' : '';
      if (!btn.dataset.cpIdleLabel) btn.dataset.cpIdleLabel = btn.innerHTML;
      btn.disabled = true;
      btn.setAttribute('aria-disabled', 'true');
      if (btn === buttonEl) btn.innerHTML = '<span aria-hidden="true">⏳</span><span>Buying…</span>';
    } else {
      if (btn.dataset.cpIdleLabel) { btn.innerHTML = btn.dataset.cpIdleLabel; delete btn.dataset.cpIdleLabel; }
      const wasDisabled = btn.dataset.cpWasDisabled === '1';
      delete btn.dataset.cpWasDisabled;
      btn.disabled = wasDisabled;
      if (wasDisabled) btn.setAttribute('aria-disabled', 'true');
      else btn.removeAttribute('aria-disabled');
    }
  });
  if (busy && buttonEl) buttonEl.setAttribute('aria-busy', 'true');
  else if (buttonEl) buttonEl.removeAttribute('aria-busy');
}

export async function transmitCanadaPostManifestHandler() {
  if (isAuthor()) return { ok: false, error: 'Only the publisher can do this.' };
  let sent = false;
  const { apiKey, apiSecret, customerNumber, isTest } = resolveCanadaPostCredentials(TAX_CENTER.settings || {});
  const originZip = $('sf-zip')?.value?.trim() || savedShippingOrigin().zip || '';
  showToast('Transmitting shipments to Canada Post for manifest…');
  try {
    const manifest = await transmitCanadaPostShipments({
      customerNumber,
      requestedShippingPoint: originZip,
      apiKey,
      apiSecret,
      isTest
    });
    sent = true;
    markArchivedShipmentsTransmitted();
    if ($('cp-account-check-result')?.style.display === 'block') showArchivedCanadaPostLabels();
    showToast('✓ Manifest transmitted — opening proof of payment…', 'ok', 6000);
    if (manifest.artifactUrl) {
      const artifact = await fetchCanadaPostManifestArtifact({ artifactUrl: manifest.artifactUrl, apiKey, apiSecret });
      if (artifact?.blob) {
        const url = URL.createObjectURL(artifact.blob);
        const win = window.open(url, '_blank', 'noopener');
        if (!win) {
          downloadBlob(artifact.blob, `canadapost-manifest-${manifest.manifestId || Date.now()}.pdf`);
          showToast('Manifest downloaded (pop-up was blocked)', 'warn', 6000);
        }
      }
    }
    return { ok: true };
  } catch (err) {
    showToast(`⚠ ${sent ? 'The proof of payment could not be opened' : 'Manifest transmit failed'}: ${err.message}`, 'err', 7000);
    return sent ? { ok: true } : { ok: false, error: err.message, unsure: noAnswer(err) };
  }
}
