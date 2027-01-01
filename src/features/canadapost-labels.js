// Canada Post labels: buying one, showing, printing and downloading it, the past
// labels list, voiding, and handing the day's labels over. Buying spends real money.
import { orderLines } from '../core/order-lookup.js';
import { _cpRatesQuotedFor, canadaPostQuoteFingerprint, hideCanadaPostRatesCard } from './canadapost-rates.js';
import {
  currentDutyPrepaymentRoute, currentLiveReadiness, getZonosAccountKey, onZonosDeclarationIdInput,
  renderLiveReadinessChecklist,
} from './customs.js';
import { noAnswer, notRefunded, recordLabelRefundRequest } from './label-refunds.js';
import { ensureDestinationVerified } from './address-check.js';
import { nextOrderCardHtml } from './ship-queue.js';
import { checkNewPostageLosses, websiteLedgerRows } from './shipping-followups.js';
import { setLastBoughtLabel } from './shipping-form.js';
import { confirmNoExistingLabel } from './shippo-labels.js';
import { isDeliverable } from '../lib/address-verification.js';
import {
  buyCanadaPostLabel, fetchCanadaPostLabelArtifact, fetchCanadaPostManifestArtifact, generateCanadaPostLabelSvg,
  getArchivedShipmentContext, getLastPurchasedShipmentContext, listArchivedShipments,
  markArchivedShipmentsTransmitted, refundCanadaPostShipment, resolveCanadaPostCredentials,
  transmitCanadaPostShipments, validateCanadaPostAccount, validateDeclarationId, voidCanadaPostShipment,
} from '../lib/carriers/canadapost.js';
import { resolveCountryCode } from '../lib/countries.js';
import { downloadBlob } from '../lib/download.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { confirmDialog } from '../lib/modal.js';
import { roundCents } from '../lib/money.js';
import { normalizeShippingOrderNumber, writeShippingLink } from '../lib/shipping-reconciliation.js';
import { buildZonosPrepayDeepLink, formatDeclarationId } from '../lib/zonos.js';
import { on } from '../lib/actions.js';
import { today } from '../lib/calendar-day.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { isAuthor } from '../core/session.js';
import { changeOrders } from '../actions/change-orders.js';
import { showToast } from '../lib/toast.js';
import { screens } from '../core/screens.js';
import { savedShippingOrigin } from './ship-form-values.js';
import { renderTaxCenter } from './taxcentre-door.js';

/**
 * Open or print Canada Post purchased shipping label PDF / Vector In-App Modal
 */
async function openCanadaPostPurchasedLabel(labelUrl) {
  const context = getLastPurchasedShipmentContext();
  // Prefer the stored shipment, but keep an explicitly-passed artifact address:
  // it is what the official PDF is fetched from.
  return showCanadaPostLabelModal(
    context ? { ...context, labelUrl: labelUrl || context.labelUrl || '' } : null
  );
}

/**
 * Reopen a label bought earlier, redrawn from the stored shipment details.
 * Needs no network and no Canada Post credentials — the postage is already paid.
 */
function reprintArchivedCanadaPostLabel(pin) {
  const context = getArchivedShipmentContext(pin);
  if (!context) {
    showToast('⚠ That label is no longer stored on this device', 'warn');
    return;
  }
  showCanadaPostLabelModal(context);
}

/**
 * List the labels still held on this device so any of them can be reprinted.
 */
function showArchivedCanadaPostLabels() {
  const out = $('cp-account-check-result');
  if (!out) return;

  const labels = listArchivedShipments();
  out.style.display = 'block';

  if (!labels.length) {
    draw(out, `
      <div style="font-size:12.5px;color:var(--os-muted);line-height:1.5;">
        No labels stored on this device yet. Every label you buy from here is kept automatically,
        so you can reprint it later even with no internet.
      </div>`);
    return;
  }

  const rows = labels.map(l => `
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 0;border-top:1px solid var(--os-hair);">
      <span class="tnum" style="font-family:var(--os-font);font-size:12.5px;">${escapeHtml(l.trackingPin || l.pin)}</span>
      ${l.orderNum ? `<span style="font-size:12.5px;color:var(--os-muted);">${escapeHtml(l.orderNum)}</span>` : ''}
      ${l.destinationName ? `<span style="font-size:12.5px;color:var(--os-muted);">→ ${escapeHtml(l.destinationName)}${l.destinationCountry ? ` (${escapeHtml(l.destinationCountry)})` : ''}</span>` : ''}
      <button class="btn sm tag cp-label-action-btn" type="button" style="margin-left:auto;min-height:36px;padding:6px 12px;" ${on.click('reprintArchivedCanadaPostLabel', String(l.pin))} title="Reopen and reprint this label">
        🖨️ Reprint
      </button>
      <button class="btn sm tag cp-label-action-btn" type="button" style="min-height:36px;padding:6px 12px;color:var(--os-text-bad);" ${on.click('voidCanadaPostLabelAction', String(l.pin))} title="Void and refund label">
        ↩️ Void
      </button>
    </div>
  `).join('');

  const unmanifestedCount = labels.filter(l => !l.isSimulated && l.manifestRequired && l.shipmentStatus !== 'transmitted').length;
  const manifestBanner = unmanifestedCount > 0 ? `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin:6px 0 8px;padding:8px 10px;border-radius:var(--os-r-field);border:1px solid var(--os-text-warn);background:rgba(217,119,6,0.08);">
      <span style="font-size:12.5px;color:var(--os-ink);"><strong>${unmanifestedCount}</strong> label${unmanifestedCount === 1 ? '' : 's'} waiting for manifest transmission</span>
      <button class="btn sm gold cp-label-action-btn" type="button" data-action="ship.transmitManifest" title="Transmit pending shipments to Canada Post and print the manifest">
        📑 Transmit Manifest
      </button>
    </div>` : '';

  draw(out, `
    <div style="font-size:12.5px;font-weight:700;color:var(--os-ink);margin-bottom:4px;">
      ${labels.length} label${labels.length === 1 ? '' : 's'} stored on this device
    </div>
    <div style="font-size:12.5px;color:var(--os-muted);margin-bottom:4px;">These reprint without internet — the postage is already paid.</div>
    ${manifestBanner}
    ${rows}
  `);
}

/**
 * In-app Canada Post label inspector.
 *
 * Shows the OFFICIAL label — the PDF artifact Canada Post returns — whenever it
 * can be fetched, because that is the only thing a post office accepts. The
 * app's own drawn sheet is the fallback, and it is labelled as a reference copy
 * so it cannot be printed and taken to the counter by mistake. The two used to
 * be indistinguishable here: the drawn sheet was all this modal ever showed,
 * for real purchases included.
 */
let _cpLabelObjectUrl = '';
let _cpLabelArtifact = null;
let _cpLabelContext = null;

async function showCanadaPostLabelModal(shipmentContext) {
  const context = shipmentContext || getLastPurchasedShipmentContext();

  closeCanadaPostLabelModal();
  // Held for the footer buttons: reprinting an archived label must download
  // THAT label, not whichever one happens to be the most recent purchase.
  _cpLabelContext = context;

  // No shipment to show. This used to fall back to a worked example with an
  // invented tracking number, which reads exactly like a real purchased label.
  if (!context) {
    showToast('No label to show yet — buy one, or reopen a stored label from “Reprint a Past Label”', 'warn');
    return;
  }

  const cleanPin = String(context.trackingPin || '').replace(/[^0-9A-Z]/gi, '');
  const trackingUrl = `https://www.canadapost-postescanada.ca/track-reperage/en#/resultList?searchFor=${encodeURIComponent(cleanPin)}`;

  document.body.insertAdjacentHTML('beforeend', `
    <div id="cp-label-modal-overlay" class="cp-label-modal-overlay" ${on.click(['$self'], ['closeCanadaPostLabelModal'])}>
      <div class="cp-label-modal-content" role="dialog" aria-modal="true" aria-labelledby="cp-label-modal-title">
        <div class="cp-label-modal-header">
          <div style="display:flex;align-items:center;gap:10px;min-width:0;">
            <span style="font-size:20px;" aria-hidden="true">🇨🇦</span>
            <div style="min-width:0;">
              <strong id="cp-label-modal-title" style="font-size:14px;color:var(--os-ink);">Canada Post Shipping Label</strong>
              <div style="font-size:12.5px;color:var(--os-muted);margin-top:2px;">
                ${cleanPin
                  ? `Tracking PIN: <strong class="tnum" style="color:var(--os-ink);letter-spacing:0.5px;">${escapeHtml(cleanPin)}</strong>`
                  : 'No tracking number on this shipment'}
              </div>
            </div>
          </div>
          <button class="btn sm tag cp-label-action-btn" type="button" ${on.click('closeCanadaPostLabelModal')} style="min-width:44px;min-height:44px;padding:6px 10px;" aria-label="Close label inspector">✕</button>
        </div>
        <div id="cp-label-status" class="cp-label-status" role="status" aria-live="polite">
          <span class="cp-label-status-spinner" aria-hidden="true"></span>
          <span>Fetching your official label from Canada Post…</span>
        </div>
        <div class="cp-label-modal-body">
          <div id="cp-label-preview-container" class="cp-label-preview-container">
            <div class="skeleton-line" style="height:420px;border-radius:var(--os-r-field);"></div>
          </div>
        </div>
        <div class="cp-label-modal-footer">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <button class="btn gold cp-label-action-btn" id="cp-label-print-btn" type="button" ${on.click('printCanadaPostLabelModal')} disabled>
              <span aria-hidden="true">🖨️</span>
              <span>Print Label (4" × 6")</span>
            </button>
            <button class="btn outline cp-label-action-btn" id="cp-label-download-btn" type="button" ${on.click('downloadCanadaPostLabelModal')} disabled>
              <span aria-hidden="true">📥</span>
              <span>Download</span>
            </button>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            ${cleanPin ? `
              <button class="btn sm tag cp-label-action-btn" type="button" ${on.click('copyCanadaPostPin', String(cleanPin))}>
                <span aria-hidden="true">📋</span>
                <span>Copy PIN</span>
              </button>
              <a href="${escapeHtml(trackingUrl)}" target="_blank" rel="noopener noreferrer" class="btn sm tag cp-label-action-btn" style="text-decoration:none;color:var(--os-ink);">
                <span aria-hidden="true">🔍</span>
                <span>Track Parcel</span>
              </a>
              <button class="btn sm tag cp-label-action-btn" type="button" style="color:var(--os-text-bad);" ${on.click('voidCanadaPostLabelAction', String(cleanPin))} title="Cancel and request postage refund">
                <span aria-hidden="true">↩️</span>
                <span>Void & Refund</span>
              </button>
            ` : ''}
          </div>
        </div>
      </div>
    </div>
  `);

  const { apiKey, apiSecret } = resolveCanadaPostCredentials(TAX_CENTER.settings || {});
  _cpLabelEscHandler = (e) => {
    if (e.key === 'Escape') closeCanadaPostLabelModal();
  };
  document.addEventListener('keydown', _cpLabelEscHandler);

  let artifact = null;
  try {
    artifact = await fetchCanadaPostLabelArtifact({
      labelUrl: context.labelUrl || '',
      apiKey,
      apiSecret,
      shipmentContext: context
    });
  } catch (err) {
    console.warn('Canada Post label fetch failed:', err);
  }

  // The dialog may have been closed while the download was in flight.
  if (!document.getElementById('cp-label-modal-overlay')) return;

  renderCanadaPostLabelArtifact(artifact, context);
}

/** Paint whichever label came back, and say plainly which one it is. */
function renderCanadaPostLabelArtifact(artifact, context) {
  const container = $('cp-label-preview-container');
  const status = $('cp-label-status');
  const printBtn = $('cp-label-print-btn');
  const downloadBtn = $('cp-label-download-btn');
  if (!container || !status) return;

  _cpLabelArtifact = artifact;
  if (_cpLabelObjectUrl) { URL.revokeObjectURL(_cpLabelObjectUrl); _cpLabelObjectUrl = ''; }

  if (artifact && artifact.kind === 'pdf') {
    _cpLabelObjectUrl = URL.createObjectURL(artifact.blob);
    container.classList.add('is-pdf');
    draw(container, `<iframe id="cp-label-frame" class="cp-label-frame" src="${_cpLabelObjectUrl}" title="Official Canada Post shipping label"></iframe>`);
    status.className = 'cp-label-status is-official';
    draw(status, `<span aria-hidden="true">✓</span><span><strong>Official Canada Post label.</strong> Print at 100% scale on 4&quot; × 6&quot; stock or plain paper, and tape it flat over the whole parcel face.</span>`);
    if (printBtn) printBtn.disabled = false;
    if (downloadBtn) downloadBtn.disabled = false;
    return;
  }

  container.classList.remove('is-pdf');

  if (!artifact) {
    status.className = 'cp-label-status is-warn';
    draw(status, `<span aria-hidden="true">⚠</span><span>There is nothing stored for this shipment to show.</span>`);
    draw(container, `
      <div class="cp-label-empty">
        <div class="cp-label-empty-icon" aria-hidden="true">🏷️</div>
        <strong>No label to display</strong>
        <p>This shipment has no stored label details. If you bought it on another device, download it from your Canada Post account.</p>
      </div>`);
    if (printBtn) printBtn.disabled = true;
    if (downloadBtn) downloadBtn.disabled = true;
    return;
  }

  // The drawn copy. Say so before anyone reaches for the printer.
  draw(container, generateCanadaPostLabelSvg(context));
  status.className = 'cp-label-status is-warn';
  draw(status, `
    <span aria-hidden="true">⚠</span>
    <span style="flex:1;">
      <strong>This is a reference copy — Canada Post will not accept it at the counter.</strong>
      The official label could not be downloaded${artifact.reason ? ` (${escapeHtml(artifact.reason)})` : ''}.
      The postage is still paid: sign in to your Canada Post account to print the real label, or retry downloading below.
    </span>
    ${context.labelUrl ? `
      <button class="btn sm gold cp-label-action-btn" type="button" ${on.click('retryFetchCanadaPostLabelArtifact')} style="margin-left:auto;white-space:nowrap;display:inline-flex;align-items:center;gap:6px;">
        <span aria-hidden="true">🔄</span>
        <span>Retry PDF Download</span>
      </button>
    ` : ''}`);
  if (printBtn) {
    printBtn.disabled = true;
    printBtn.textContent = 'Preview only (not mailable)';
  }
  if (downloadBtn) downloadBtn.disabled = false;
}

async function retryFetchCanadaPostLabelArtifact() {
  const context = _cpLabelContext || getLastPurchasedShipmentContext();
  if (!context || !context.labelUrl) {
    showToast('No label URL stored to retry download', 'warn');
    return;
  }
  const status = $('cp-label-status');
  if (status) {
    status.className = 'cp-label-status';
    status.innerHTML = `<span class="cp-label-status-spinner" aria-hidden="true"></span><span>Re-fetching official PDF label from Canada Post…</span>`;
  }
  const { apiKey, apiSecret } = resolveCanadaPostCredentials(TAX_CENTER.settings || {});
  _cpLabelEscHandler = (e) => {
    if (e.key === 'Escape') closeCanadaPostLabelModal();
  };
  document.addEventListener('keydown', _cpLabelEscHandler);
  let artifact = null;
  try {
    artifact = await fetchCanadaPostLabelArtifact({
      labelUrl: context.labelUrl,
      apiKey,
      apiSecret,
      shipmentContext: context,
      forceRefresh: true
    });
  } catch (e) {
    console.warn('Retry fetch artifact failed:', e);
  }
  if (!document.getElementById('cp-label-modal-overlay')) return;
  renderCanadaPostLabelArtifact(artifact, context);
}

let _cpLabelEscHandler = null;
function closeCanadaPostLabelModal() {
  if (_cpLabelEscHandler) {
    document.removeEventListener('keydown', _cpLabelEscHandler);
    _cpLabelEscHandler = null;
  }
  const modal = document.getElementById('cp-label-modal-overlay');
  if (modal) modal.remove();
  if (_cpLabelObjectUrl) { URL.revokeObjectURL(_cpLabelObjectUrl); _cpLabelObjectUrl = ''; }
  _cpLabelArtifact = null;
  _cpLabelContext = null;
}

function copyCanadaPostPin(pin) {
  try {
    navigator.clipboard?.writeText(String(pin || ''));
    showToast('✓ Tracking PIN copied to clipboard');
  } catch (_) {
    showToast('⚠ Could not copy — select the number and copy it by hand', 'warn');
  }
}

/**
 * Print what is on screen. A PDF prints from its own frame so Canada Post's
 * exact page geometry is preserved; the drawn copy prints through the page's
 * print stylesheet, which crops it to 4x6.
 */
function printCanadaPostLabelModal() {
  const frame = document.getElementById('cp-label-frame');
  if (frame && _cpLabelArtifact?.kind === 'pdf') {
    try {
      frame.contentWindow.focus();
      frame.contentWindow.print();
      return;
    } catch (err) {
      // Cross-origin-ish blob quirks in some browsers: fall back to opening the
      // PDF in a tab rather than silently printing the wrong thing.
      console.warn('Frame print unavailable, opening label in a new tab:', err);
      if (_cpLabelObjectUrl) {
        window.open(_cpLabelObjectUrl, '_blank', 'noopener');
        showToast('Opened the label in a new tab — print it from there', 'ok');
        return;
      }
    }
  }
  window.print();
}

/**
 * Save the label. A real PDF is saved as a PDF; the drawn copy is saved as an
 * SVG named so the difference survives the download folder.
 */
function downloadCanadaPostLabelModal() {
  const artifact = _cpLabelArtifact;
  if (!artifact) {
    showToast('⚠ Nothing to download for this shipment', 'warn');
    return;
  }

  const pin = String(_cpLabelContext?.trackingPin || '').replace(/[^0-9A-Z]/gi, '') || 'package';
  const isPdf = artifact.kind === 'pdf';
  const filename = isPdf
    ? `canadapost-label-${pin}.pdf`
    : `canadapost-REFERENCE-COPY-${pin}.svg`;

  downloadBlob(artifact.blob, filename);
  showToast(isPdf ? '✓ Official label downloaded' : '✓ Reference copy downloaded — not valid for mailing', isPdf ? 'ok' : 'warn');
}


/**
 * Buy a Canada Post shipping label for the chosen service.
 *
 * Guarded against re-entry: every press of this button is a real charge against
 * a real account, and a slow network is exactly when someone presses it twice.
 * Two presses used to mean two labels and two charges, with only one of them
 * ever reaching the ledger or the order.
 */
let _cpPurchaseInFlight = false;

async function buyCanadaPostLabelHandler(serviceCode, serviceName, quotedPrice, buttonEl = null) {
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

/** Points at what is missing from the address. True when something is. */
function addressIncomplete({ stAddr, stCity, stZip, stCountryCode }) {
  if (!stCountryCode) {
    showToast('⚠ Choose the recipient’s country before buying a label', 'warn');
    $('st-country')?.focus();
    return true;
  }
  if (!stAddr || !stCity || !stZip) {
    showToast('⚠ Please fill in recipient street address, city, and postal/zip code before buying a label', 'warn');
    if (!stAddr) $('st-street1')?.focus();
    else if (!stCity) $('st-city')?.focus();
    else if (!stZip) $('st-zip')?.focus();
    return true;
  }
  return false;
}

/** What still has to be set up, with a way to get there. */
async function showWhatIsMissing(readiness) {
  renderLiveReadinessChecklist();
  const goSettings = typeof confirmDialog === 'function' && await confirmDialog(
    readiness.blockers.map((b, i) => `${i + 1}. ${b}`).join('\n'),
    {
      title: 'Complete setup before buying a Canada Post label',
      okLabel: 'Open Settings › Shipping',
      cancelLabel: 'Stay here'
    }
  );
  if (goSettings) window.openSettingsSection?.('shipping', 'tc-cp-key');
  else showToast(`⚠ ${readiness.blockers[0]}`, 'err');
  return;
}

/** Checks the address. True when the owner decides not to go on. */
async function addressRefused() {
  if (TAX_CENTER.settings?.shippoKey) {
    const { record: verification } = await ensureDestinationVerified();
    if (verification?.result && !isDeliverable(verification.result)) {
      const reason = verification.result.reasons[0]?.description || 'Address check flagged this destination as undeliverable.';
      const overridden = await confirmDialog(
        `${reason}\n\nBuy the Canada Post label anyway?`,
        { title: 'Address check warning', okLabel: 'Buy anyway', cancelLabel: 'Go back', danger: true }
      );
      if (!overridden) return true;
    }
  }
  return false;
}

/** Says what a Declaration ID is for and where to get one. */
async function askForDeclaration(declarationId) {
  const partial = declarationId.length > 0;
  showToast(partial
    ? `🚫 That Declaration ID is only ${declarationId.length} of 13 characters`
    : '🚫 A U.S. parcel needs a Zonos Declaration ID before you can buy the label', 'err');

  const openPrepay = typeof confirmDialog === 'function' && await confirmDialog(
    (partial
      ? `The Declaration ID box has ${declarationId.length} of the 13 characters it needs, so it is not a complete ID yet.\n\n`
      : 'This parcel is going to the United States, and U.S. customs requires the duty to be paid before it crosses the border.\n\n')
    + 'What to do:\n'
    + '1. Open the Zonos Prepay app and buy the declaration for this parcel.\n'
    + '2. Copy the 13-character Declaration ID it gives you.\n'
    + '3. Paste it into the Declaration ID box on this screen.\n'
    + '4. Then buy the label.\n\n'
    + 'The order matters: the ID has to be on the form BEFORE you buy, because it is sent to '
    + 'Canada Post as part of the label request. Pasting it afterwards links nothing.\n\n'
    + 'Each declaration covers one parcel only — do not reuse one from an earlier order.',
    {
      title: 'Declaration ID required before buying this label',
      okLabel: 'Open Zonos Prepay',
      cancelLabel: 'Close'
    }
  );

  if (openPrepay && typeof window !== 'undefined' && typeof window.open === 'function') {
    try { window.open(buildZonosPrepayDeepLink(), '_blank', 'noopener'); } catch (_) {}
  }

  // Put the cursor where the work is, rather than leaving them to hunt for
  // the box the dialog just described.
  const declInput = $('sp-zonos-declaration-id');
  if (declInput && typeof declInput.focus === 'function') {
    try {
      declInput.scrollIntoView({ block: 'center', behavior: 'smooth' });
      declInput.focus();
    } catch (_) {}
  }
  return;
}

/** What Canada Post is asked for. */
function labelRequest({ serviceCode, isTest, sfName, sfCompany, sfPhone, sfAddr, sfAddr2, sfCity, sfProv, sfZip, stName, stCompany, stPhone, stAddr, stAddr2, stCity, stState, stZip, stCountryCode, lengthCm, widthCm, heightCm, weightKg, apiKey, apiSecret, customerNumber, contractId, declarationId, customs, orderNum }) {
  return {
    serviceCode,
    sender: {
      name: sfName,
      company: sfCompany,
      phone: sfPhone,
      address1: sfAddr,
      address2: sfAddr2,
      city: sfCity,
      province: sfProv,
      postalCode: sfZip
    },
    destination: {
      name: stName || 'Customer',
      company: stCompany,
      phone: stPhone,
      address1: stAddr,
      address2: stAddr2,
      city: stCity,
      province: stState,
      state: stState,
      countryCode: stCountryCode,
      postalCode: stZip
    },
    parcel: {
      lengthCm,
      widthCm,
      heightCm,
      weightKg
    },
    orderNum,
    customs,
    declarationId,
    apiKey,
    apiSecret,
    customerNumber,
    contractId,
    zonosAccountKey: getZonosAccountKey(),
    isTest
  };
}

/** The lines that say where the parcel goes, what it is and what it costs. */
function whatIsBeingBought({ serviceName, quotedPrice, stName, stAddr, stAddr2, stZip, stCountryCode, audit, declarationId, dutyRoute, destinationLine }) {
  const shipTo = [
    stName || 'Customer',
    [stAddr, stAddr2].filter(Boolean).join(', '),
    [destinationLine, stZip].filter(Boolean).join(' ')
  ].filter(Boolean).join('\n');

  const details = [
    ['Service', serviceName],
    ['Ship to', shipTo],
    ['Price', `$${quotedPrice.toFixed(2)} CAD (quoted)`],
    ['Account', `Canada Post ${audit.customerNumber || '—'}`]
  ];
  if (declarationId) details.push(['U.S. duty', `Prepaid · ${declarationId}`]);
  else if (stCountryCode === 'US') {
    details.push(['U.S. duty', dutyRoute.route === 'verified'
      ? 'Prepaid automatically by your Zonos Verified Account'
      : 'NOT prepaid — the customer is billed on delivery']);
  }
  return details;
}

/** Files the cost, marks the order as shipped and shows the label. */
async function afterLabelBought({ serviceName, quotedPrice, declarationId, orderNum, result, isSim }) {
  if (result.trackingPin || result.labelUrl) {
    // The request asks Canada Post to return the postage rate, so when it
    // does, that is what the account was billed. The quote next to the button
    // is only a fallback: it drifts from the invoice on surcharges and tax.
    const chargedPrice = Number.isFinite(result.postageCharged) && result.postageCharged > 0
      ? result.postageCharged
      : quotedPrice;
    const priceIsConfirmed = chargedPrice !== quotedPrice || Number.isFinite(result.postageCharged);

    showToast(
      isSim
        ? `✓ Test run complete — practice label created (not mailable). Reference: ${result.trackingPin}`
        : `✓ Canada Post label purchased! Tracking PIN: ${result.trackingPin}`,
      isSim ? 'warn' : 'ok'
    );

    // Auto-mark prefilled order as Shipped in Order History
    // A Verified Account purchase returns the Declaration ID Canada Post issued;
    // prefer it over anything typed in, and show it on the form.
    if (result.declarationId && result.declarationId !== declarationId) {
      declarationId = result.declarationId;
      const declInput = $('sp-zonos-declaration-id');
      if (declInput) {
        declInput.value = declarationId;
        onZonosDeclarationIdInput(declarationId);
      }
    }

    const selectedOrderNumber = markOrderShipped({ declarationId, orderNum, result, isSim, chargedPrice });

    // Record business expense into TAX_CENTER ledger
    await recordLabelCost({ serviceName, quotedPrice, declarationId, orderNum, result, isSim, chargedPrice, priceIsConfirmed });

    // Display purchased label panel in card
    showPurchasedLabel({ declarationId, result, isSim, chargedPrice, priceIsConfirmed, selectedOrderNumber });

    setLastBoughtLabel({ carrier: 'canadapost', trackingNumber: result.trackingPin || '', orderNumber: selectedOrderNumber || '' });
    screens.renderShippingWalkthroughSteps();

    // Open the label straight away — the next thing anyone does after buying
    // postage is print it. Awaited so a failure to fetch the official PDF is
    // reported here rather than escaping as an unhandled rejection.
    await showCanadaPostLabelModal();
  }
  return declarationId;
}

/** Says what went wrong, in words that help. */
function sayWhyLabelFailed(audit, err) {
  const msg = String(err?.message || '');
  if (msg.includes('9174') || /payment card|payment method/i.test(msg)) {
    if (typeof confirmDialog === 'function') {
      confirmDialog(
        `Canada Post could not bill this label because no default payment card is saved on your Canada Post online profile (Account #${audit.customerNumber || 'your account'}).\n\n`
        + 'How to fix:\n'
        + '1. Log into your Canada Post account at canadapost.ca\n'
        + '2. Go to Profile / Business Profile → Manage Payment Methods\n'
        + '3. Add or select your active credit card and check "Make this my default payment card"\n\n'
        + 'Alternatively, if you hold a commercial contract with Canada Post, enter your Contract ID in Settings › Shipping to bill by account.',
        {
          title: '💳 Default Payment Card Required by Canada Post',
          okLabel: 'Open Canada Post Profile',
          cancelLabel: 'Close'
        }
      ).then(openProfile => {
        if (openProfile) {
          window.open('https://www.canadapost-postescanada.ca/cpc/en/personal/profile.page', '_blank');
        }
      }).catch(() => {});
    }
  }
  showToast(`⚠ Label purchase failed: ${err.message}`, 'err');
}

/** Who sends the parcel and who gets it, as typed. */
function readLabelAddresses(isTest) {
  const saved = savedShippingOrigin();
  const sender = (id, savedValue, standIn) => $(id)?.value?.trim() || savedValue || (isTest ? standIn : '');
  const sfName = sender('sf-name', saved.name, 'Lyricalmyrical Books');
  const sfCompany = sender('sf-company', saved.company, 'Lyricalmyrical Books');
  const sfPhone = sender('sf-phone', saved.phone, '4165550199');
  const sfAddr = ($('sf-street1')?.value || $('sf-street')?.value || '').trim() || saved.street1;
  const sfAddr2 = ($('sf-street2')?.value || '').trim() || saved.street2;
  const sfCity = sender('sf-city', saved.city, 'Toronto');
  const sfProv = sender('sf-state', saved.state, 'ON');
  const sfZip = sender('sf-zip', saved.zip, 'M4B 1B3');

  const stName = $('st-name')?.value?.trim() || '';
  const stCompany = $('st-company')?.value?.trim() || '';
  const stPhone = $('st-phone')?.value?.trim() || '5555555555';
  const stAddr = ($('st-street1')?.value || $('st-street')?.value || '').trim();
  const stAddr2 = ($('st-street2')?.value || '').trim();
  const stCity = $('st-city')?.value?.trim() || '';
  const stState = $('st-state')?.value?.trim() || '';
  const stZip = $('st-zip')?.value?.trim() || '';
  const stCountryCode = resolveCountryCode($('st-country')?.value);
  return { sfName, sfCompany, sfPhone, sfAddr, sfAddr2, sfCity, sfProv, sfZip, stName, stCompany, stPhone, stAddr, stAddr2, stCity, stState, stZip, stCountryCode };
}

/** The parcel's size and weight, in cm and kg. */
function readParcel() {
  const length = Math.max(0.1, parseFloat($('sp-length')?.value) || 20);
  const width = Math.max(0.1, parseFloat($('sp-width')?.value) || 15);
  const height = Math.max(0.1, parseFloat($('sp-height')?.value) || 2);
  const dimUnit = $('sp-dim-unit')?.value || 'cm';
  const rawWeight = parseFloat($('sp-weight')?.value) || 0.5;
  const weightUnit = $('sp-weight-unit')?.value || 'kg';

  // Normalize dimensions to cm and weight to kg
  const lengthCm = dimUnit === 'in' ? length * 2.54 : length;
  const widthCm = dimUnit === 'in' ? width * 2.54 : width;
  const heightCm = dimUnit === 'in' ? height * 2.54 : height;
  let weightKg = rawWeight;
  if (weightUnit === 'lb') weightKg = rawWeight * 0.45359237;
  else if (weightUnit === 'oz') weightKg = rawWeight * 0.0283495;
  else if (weightUnit === 'g') {
    weightKg = rawWeight < 1.0 ? rawWeight : rawWeight / 1000;
  }
  weightKg = Math.max(0.1, weightKg);
  return { lengthCm, widthCm, heightCm, weightKg };
}

/** Shows what will be bought and waits for a yes. */
async function askToBuyLabel(quotedPrice, isTest, details) {
  const billingWarning = isTest
    ? 'Sandbox Test Mode is on, but Canada Post serves test and live from the same address. '
      + 'If the key saved in Settings is a production key, this buys a real label and charges your account.'
    : 'This charges your live Canada Post account and cannot be undone from here — '
      + 'a label bought by mistake has to be refunded through Canada Post.';

  const confirmed = await confirmDialog(billingWarning, {
    title: 'Buy this Canada Post label?',
    details,
    okLabel: `Buy Label · $${quotedPrice.toFixed(2)} CAD`,
    cancelLabel: 'Cancel'
  });
  return confirmed;
}

/** Marks the order this label is for as shipped. */
function markOrderShipped({ declarationId, orderNum, result, isSim, chargedPrice }) {
  const selectedOrderNumber = normalizeShippingOrderNumber($('ship-prefill-dest')?.dataset.orderNumber || orderNum);
  if (selectedOrderNumber) {
    try {
      // Every book, not just the open one or first match: a multi-book order
      // has a hist row in each book.
      const lines = orderLines(selectedOrderNumber);
      if (lines.length) {
        changeOrders(lines, 'Order sent with Canada Post', (sale) => Object.assign(sale, {
          shipped: true, shippedDate: today(), trackingNumber: result.trackingPin || '', carrier: 'canadapost',
          declarationId: declarationId || '', declarationSignal: result.declarationSignal || '',
          postagePaid: chargedPrice, simulated: isSim, trackingSimulated: isSim,
        }));
        screens.renderHist();
        if (!isSim) checkNewPostageLosses({ justBought: { num: selectedOrderNumber, postage: chargedPrice } });
      }
    } catch (e) {
      console.warn('Auto-mark order shipped note:', e);
    }
  }
  return selectedOrderNumber;
}

/** Files the label's price as a cost. */
async function recordLabelCost({ serviceName, quotedPrice, declarationId, orderNum, result, isSim, chargedPrice, priceIsConfirmed }) {
  try {
    if (!TAX_CENTER.businessExpenses) TAX_CENTER.businessExpenses = [];
    const cpRef = `canadapost:${result.trackingPin || result.shipmentId}`;
    const alreadyLogged = TAX_CENTER.businessExpenses.some(e => e && e.ref === cpRef);
    if (!alreadyLogged) {
      TAX_CENTER.businessExpenses.unshift({
        id: `exp_cp_${Date.now()}`,
        date: today(),
        // Canada Post postage is billed natively in CAD; stored verbatim with no FX conversion.
        amount: chargedPrice,
        // `cat` is the field every postage reader checks. This row used to
        // carry only `category`, which nothing reads, so a label bought
        // here never reached the shipping profit figures or the Tax Centre's
        // postage total. `category` stays for anything that read it.
        cat: 'Shipping & Postage',
        category: 'Shipping & Postage',
        baseAmount: roundCents(chargedPrice),
        fxRate: 1,
        fxMissing: false,
        vendor: 'Canada Post',
        desc: `${isSim ? '[SANDBOX TEST — not a real charge] ' : ''}Canada Post ${serviceName} (PIN: ${result.trackingPin || result.shipmentId})${declarationId ? ` · Zonos: ${declarationId}` : ''}`,
        // Marked on the row itself as well as in its description, so a test
        // run can be filtered out of the books rather than only spotted by
        // reading the wording.
        simulated: isSim,
        // Distinguishes a figure Canada Post confirmed from the quote we
        // fell back to, so a later reconciliation knows which to trust.
        amountConfirmed: priceIsConfirmed,
        quotedAmount: quotedPrice,
        ref: cpRef,
        currency: 'CAD',
        trackingPin: result.trackingPin || '',
        declarationId: declarationId || '',
        // This label was generated in-app, so its amount is already exact.
        // These flags keep the receipt organizer from spending an AI scan re-reading it.
        source: 'canadapost-label',
        autoLogged: true,
        receiptRequired: false,
        ocrSkip: true
      });
      // Bought for a known order, so it belongs to that order now rather
      // than waiting in the match-a-receipt list.
      const orderForLabel = normalizeShippingOrderNumber($('ship-prefill-dest')?.dataset.orderNumber || orderNum);
      // Only an order that is really in the ledger: a blank order box
      // gets a made-up number, and a link to it would hide the postage.
      const orderExists = orderForLabel && websiteLedgerRows()
        .some(({ entry }) => normalizeShippingOrderNumber(entry.num) === orderForLabel);
      if (orderExists && !isSim) writeShippingLink(TAX_CENTER.businessExpenses[0], orderForLabel, 'label');
    }
    await saveTaxCenter().catch(() => {});
    renderTaxCenter();
    screens.renderShippingAnalysisHub();
  } catch (e) {
    console.error('Failed to auto-log Canada Post expense:', e);
  }
}

/** Shows the label that was just bought. */
function showPurchasedLabel({ declarationId, result, isSim, chargedPrice, priceIsConfirmed, selectedOrderNumber }) {
  const labelPanel = $('cp-purchased-label-panel');
  if (labelPanel) {
    labelPanel.style.display = 'block';

    draw(labelPanel, `
          <div class="cp-purchased-panel"${isSim ? ' style="border-color:var(--os-text-warn);"' : ''}>
            ${isSim ? `
              <div style="display:flex;align-items:flex-start;gap:10px;margin-bottom:12px;padding:10px 14px;background:var(--os-tile);border:1px solid var(--os-text-warn);border-radius:var(--os-r-field);">
                <span style="font-size:19px;line-height:1.1;" aria-hidden="true">🧪</span>
                <div style="font-size:12.5px;color:var(--os-muted);line-height:1.5;">
                  <strong style="font-size:13px;color:var(--os-ink);">This was a test run — nothing was bought and nothing was charged.</strong><br>
                  ${escapeHtml(result.simulationReason || 'Canada Post could not be reached.')}
                  The number below will not scan, and the label is a practice copy that Canada Post will not accept at the counter.
                  The order and the postage entry it created are both marked as a test so you can find and clear them.
                </div>
              </div>
            ` : ''}
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
              <div style="display:flex;align-items:center;gap:10px;">
                <span style="font-size:24px;color:${isSim ? 'var(--os-text-warn)' : 'var(--os-text-good)'};">${isSim ? '🧪' : '✓'}</span>
                <div>
                  <strong style="color:${isSim ? 'var(--os-text-warn)' : 'var(--os-text-good)'};font-size:14px;">${isSim ? 'Test label created' : 'Label purchased'}</strong>
                  <div style="font-size:12.5px;color:var(--os-muted);margin-top:2px;">
                    ${isSim ? 'Reference' : 'Tracking PIN'}: <strong class="tnum" style="color:var(--os-ink);font-size:13px;">${escapeHtml(result.trackingPin || '—')}</strong>
                    · ${isSim ? 'Would cost' : 'Charged'} <strong class="tnum">$${chargedPrice.toFixed(2)} CAD</strong>${priceIsConfirmed ? '' : ' (quoted)'}
                  </div>
                </div>
              </div>
              <div class="cp-label-actions">
                <button class="btn gold cp-label-action-btn" type="button" ${on.click('showCanadaPostLabelModal')} title="Open the label to print it">
                  <span aria-hidden="true">🖨️</span>
                  <span>Open &amp; Print Label</span>
                </button>
                <button class="btn sm tag cp-label-action-btn" type="button" ${on.click('copyCanadaPostPin', String(result.trackingPin || ''))} title="Copy tracking number">
                  <span aria-hidden="true">📋</span>
                  <span>Copy PIN</span>
                </button>
                <button class="card-x" type="button" ${on.click('closePurchasedLabelPanel')} aria-label="Close label summary" title="Close — the label stays under “Reprint a Past Label”">✕</button>
              </div>
            </div>
            ${nextOrderCardHtml(selectedOrderNumber)}
            ${result.manifestRequired && !isSim ? `
              <div style="margin-top:12px;padding:12px 14px;background:var(--os-tile);border:1px solid var(--os-text-warn);border-radius:var(--os-r-field);display:flex;align-items:flex-start;gap:10px;">
                <span style="font-size:19px;line-height:1.1;" aria-hidden="true">📋</span>
                <div style="font-size:12.5px;color:var(--os-muted);line-height:1.5;">
                  ${result.manifestSignal === 'unknown' ? `
                    <strong style="font-size:13px;color:var(--os-ink);">Canada Post did not say whether this parcel needs a manifest.</strong><br>
                    A manifest is one summary sheet that goes with a batch of parcels. Sending one when it
                    is not needed costs nothing, so send it to be safe.
                  ` : `
                    <strong style="font-size:13px;color:var(--os-ink);">This parcel needs a manifest before you drop it off.</strong><br>
                    A manifest is one summary sheet Canada Post wants alongside parcels like this one.
                    If the parcel is handed over without it, Canada Post adds an extra charge to it later.
                  `}
                  <div style="margin-top:8px;">
                    <button class="btn sm gold cp-label-action-btn" type="button" data-action="ship.transmitManifest" title="Transmit pending shipments to Canada Post and print the manifest">
                      <span aria-hidden="true">📄</span>
                      <span>Transmit Manifest &amp; Print Proof</span>
                    </button>
                  </div>
                </div>
              </div>
            ` : ''}
            ${declarationId && isSim ? `
              <div style="margin-top:12px;padding:10px 14px;background:var(--os-tile);border:1px solid var(--os-hair);border-radius:var(--os-r-field);font-size:12.5px;color:var(--os-muted);line-height:1.5;">
                <strong style="font-size:13px;color:var(--os-ink);">Practice run — nothing was linked.</strong><br>
                Declaration <span class="tnum" style="font-weight:700;">${escapeHtml(declarationId)}</span> was not
                spent and no real parcel exists. Do not take this to the counter.
              </div>
            ` : ''}
            ${declarationId && !isSim ? `
              <div style="margin-top:12px;padding:14px;background:var(--os-tile);border:1px solid var(--os-text-good);border-radius:var(--os-r-field);">
                <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;">
                  <span style="font-size:19px;" aria-hidden="true">🇺🇸</span>
                  <strong style="font-size:14px;color:var(--os-text-good);">U.S. duty is prepaid and attached to this parcel</strong>
                </div>

                <div style="display:grid;grid-template-columns:auto 1fr;gap:4px 12px;font-size:12.5px;margin-bottom:10px;">
                  <span style="color:var(--os-muted);">Declaration ID</span>
                  <span class="tnum" style="font-weight:700;color:var(--os-ink);letter-spacing:1px;">${escapeHtml(declarationId)}</span>
                  <span style="color:var(--os-muted);">Tracking number</span>
                  <span class="tnum" style="font-weight:700;color:var(--os-ink);letter-spacing:1px;">${escapeHtml(result.trackingPin || '—')}</span>
                </div>

                <div style="font-size:12.5px;color:var(--os-muted);line-height:1.6;">
                  ${result.declarationSignal === 'issued' ? `
                    Canada Post returned this Declaration ID with the label, which means it has recorded
                    the duty against this parcel.
                  ` : `
                    This Declaration ID was sent with the label request and Canada Post accepted the
                    shipment and issued the tracking number above. Canada Post requires a valid
                    declaration on U.S. parcels, so an accepted shipment is one it could match.
                  `}
                </div>

                <div style="margin-top:10px;padding-top:10px;border-top:1px solid var(--os-hair);font-size:12.5px;color:var(--os-muted);line-height:1.6;">
                  <strong style="color:var(--os-ink);font-size:13px;">Before the counter:</strong>
                  <div style="margin-top:4px;">1. Print this label and tape it to the parcel.</div>
                  ${result.manifestRequired ? `
                    <div style="margin-top:2px;">2. Send the manifest — see the note above. Handing the parcel over without it earns a surcharge.</div>
                    <div style="margin-top:2px;">3. Hand it in. The duty is already paid, so nothing is owed at the counter.</div>
                  ` : `
                    <div style="margin-top:2px;">2. Hand it in. No manifest is needed, and the duty is already paid, so nothing is owed at the counter.</div>
                  `}
                </div>

                <div style="margin-top:10px;padding-top:10px;border-top:1px solid var(--os-hair);font-size:12.5px;color:var(--os-muted);line-height:1.6;">
                  <strong style="color:var(--os-ink);font-size:13px;">Want it confirmed by Zonos?</strong>
                  Open your Prepay order history — <span class="tnum" style="font-weight:700;">${escapeHtml(result.trackingPin || 'the tracking number')}</span>
                  should now be showing beside declaration <span class="tnum" style="font-weight:700;">${escapeHtml(declarationId)}</span>.
                  That pairing is Zonos confirming it too, and it is the only check that does not rely on this app.
                </div>

                <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;">
                  <button class="btn sm tag cp-label-action-btn" type="button" data-action="ship.copyDeclaration" data-declaration="${escapeHtml(declarationId)}" style="min-height:36px;padding:6px 12px;">
                    📋 Copy Declaration ID
                  </button>
                  <button class="btn sm tag cp-label-action-btn" type="button" ${on.click('openZonosPrepayAppHandler')} style="min-height:36px;padding:6px 12px;">
                    🔎 Check it in Zonos Prepay
                  </button>
                </div>
              </div>
            ` : ''}
            ${result.declarationSignal === 'missing' && !isSim ? `
              <div style="margin-top:12px;padding:12px 14px;background:var(--os-tile);border:1px solid var(--os-text-bad);border-radius:var(--os-r-field);display:flex;align-items:flex-start;gap:10px;">
                <span style="font-size:19px;line-height:1.1;" aria-hidden="true">🇺🇸</span>
                <div style="font-size:12.5px;color:var(--os-muted);line-height:1.5;">
                  <strong style="font-size:13px;color:var(--os-ink);">This U.S. parcel has no duty declaration, so the duty is not paid.</strong><br>
                  U.S. customs can hold the parcel or bill your customer for the duty on delivery.
                  Buy a declaration in the Zonos Prepay app and add its ID before you drop this parcel
                  off, or save your Zonos account key in Settings so every future U.S. label gets one
                  automatically.
                </div>
              </div>
            ` : ''}
          </div>
        `);
  }
}

/**
 * Void and request a refund for a Canada Post label.
 */
async function voidCanadaPostLabelAction(pin, { asked = false } = {}) {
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

async function transmitCanadaPostManifestHandler() {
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

export {
  buyCanadaPostLabelHandler,
  closeCanadaPostLabelModal,
  copyCanadaPostPin,
  downloadCanadaPostLabelModal,
  openCanadaPostPurchasedLabel,
  printCanadaPostLabelModal,
  reprintArchivedCanadaPostLabel,
  retryFetchCanadaPostLabelArtifact,
  showArchivedCanadaPostLabels,
  showCanadaPostLabelModal,
  transmitCanadaPostManifestHandler,
  voidCanadaPostLabelAction,
};
