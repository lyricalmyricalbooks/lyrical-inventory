// What happens once a label is bought: the order is marked shipped, its cost is filed and the label is shown.
import { changeOrders } from '../actions/change-orders.js';
import { orderLines } from '../core/order-lookup.js';
import { screens } from '../core/screens.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { on } from '../lib/actions.js';
import { today } from '../lib/calendar-day.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { confirmDialog } from '../lib/modal.js';
import { roundCents } from '../lib/money.js';
import { normalizeShippingOrderNumber, writeShippingLink } from '../lib/shipping-reconciliation.js';
import { showToast } from '../lib/toast.js';
import { showCanadaPostLabelModal } from './canadapost-labels-window.js';
import { onZonosDeclarationIdInput } from './customs.js';
import { nextOrderCardHtml } from './ship-queue.js';
import { checkNewPostageLosses, websiteLedgerRows } from './shipping-followups.js';
import { setLastBoughtLabel } from './shipping-form.js';
import { renderTaxCenter } from './taxcentre-door.js';

/** Files the cost, marks the order as shipped and shows the label. */
export async function afterLabelBought({ serviceName, quotedPrice, declarationId, orderNum, result, isSim }) {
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
export function sayWhyLabelFailed(audit, err) {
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
