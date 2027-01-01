// Buying a label. This spends real money, so nothing here runs by itself.
import { missingSenderFields, senderAddressIsPlaceholder } from '../shipping-readiness.js';
import { formatDeclarationId } from '../zonos.js';
import {
  DEFAULT_CP_API_KEY, DEFAULT_CP_API_SECRET, DEFAULT_CP_CUSTOMER_NUMBER, normalizeCustomerNumber,
  validateCanadaPostAccount,
} from './canadapost-account.js';
import { setLastPurchasedShipmentContext } from './canadapost-archive.js';
import { executeCanadaPostProxy } from './canadapost-ask.js';
import { CANADAPOST_SHIPPING_API, resolveCanadaPostProduct, resolveCanadaPostScope, resolveShipmentEndpoint } from './canadapost-endpoints.js';
import { fetchCanadaPostLabelArtifact } from './canadapost-label-file.js';
import { buildNonContractShipmentJson, parseCanadaPostShipmentResponse } from './canadapost-parcel.js';
import { CANADAPOST_SERVICES } from './canadapost-rates.js';
import { describeShipmentRejection } from './canadapost-shipment-diagnosis.js';
import { describeDeclarationStep, describeNextStep, parseShipmentResponse } from './canadapost-shipment.js';

/**
 * Buy a Canada Post shipping label and create the shipment
 */
export async function buyCanadaPostLabel(/** @type {{ serviceCode?: string, sender?: Record<string, any>, destination?: Record<string, any>, parcel?: Record<string, any>, orderNum?: string, customs?: any, declarationId?: string, apiKey?: string, apiSecret?: any, customerNumber?: any, contractId?: string, zonosAccountKey?: string, isTest?: boolean, options?: any, mobo?: string }} */ {
  serviceCode = 'DOM.EP',
  sender = {},
  destination = {},
  parcel = {},
  orderNum = '',
  customs = null,
  declarationId = '',
  apiKey = DEFAULT_CP_API_KEY,
  apiSecret = DEFAULT_CP_API_SECRET,
  customerNumber = DEFAULT_CP_CUSTOMER_NUMBER,
  contractId = '',
  zonosAccountKey = '',
  isTest = false,
  options = null,
  // "Mailed on behalf of" — only set when Canada Post has given you a separate
  // number for it. One publisher mailing their own books leaves it blank and it
  // defaults to the billing customer number.
  mobo = ''
}) {
  const jsonPayload = buildNonContractShipmentJson({
    serviceCode,
    sender,
    destination,
    parcel,
    orderNum,
    customs,
    declarationId,
    customerNumber,
    contractId,
    options,
    allowPlaceholders: !!isTest
  });

  // Confirm the shipment will be billed to a real, correctly-formatted account before spending money.
  const audit = validateCanadaPostAccount({ apiKey, apiSecret, customerNumber, isTest });
  if (!audit.ok) {
    throw new Error(audit.errors.join(' '));
  }

  // The sender fields fall back to a worked example ("123 Main St, Toronto"),
  // which is fine while rehearsing the screen and quietly destructive once the
  // postage is real: an undeliverable parcel is returned to an address that does
  // not exist. So the substitution is confined to test mode, and a live purchase
  // is refused here — before the network call — rather than printed and posted.
  needSenderAddress(sender, isTest);

  const customerId = audit.customerNumber || normalizeCustomerNumber(DEFAULT_CP_CUSTOMER_NUMBER);
  const targetEndpoint = resolveShipmentEndpoint({
    baseUrl: audit.environment.baseUrl,
    customerNumber: customerId,
    mobo
  }) || `${audit.environment.baseUrl}/prod/devportal-portaildesdeveloppeurs/shipping/v1/${encodeURIComponent(customerId)}/${encodeURIComponent(customerId)}/shipments`;

  if (!targetEndpoint) {
    throw new Error(
      'Canada Post needs your customer number before it can create a shipment. No label was bought.'
    );
  }

  const result = await executeCanadaPostProxy({
    targetEndpoint,
    jsonPayload,
    apiKey,
    apiSecret,
    customerNumber,
    zonosAccountKey,
    isTest,
    scope: resolveCanadaPostScope(CANADAPOST_SHIPPING_API),
    product: resolveCanadaPostProduct(CANADAPOST_SHIPPING_API),
    isShipment: true
  });

  let responseData;
  responseData = labelAnswer(result, responseData);

  const isSimulated = !!(result.isSimulated || responseData.isSimulated);

  // A Verified Account shipment comes back with the Declaration ID Canada Post
  // issued; otherwise the one we supplied (bought in the Prepay app) stands.
  const sentDeclarationId = formatDeclarationId(declarationId || customs?.declarationId || '');
  const issuedDeclarationId = formatDeclarationId(responseData.declarationId || '');
  const finalDeclarationId = issuedDeclarationId || sentDeclarationId;

  // Three states, not a boolean — the same reasoning as the manifest signal.
  //
  // The documented Create Shipment response is FLAT: shipmentId, shipmentStatus,
  // trackingPin, links. It does NOT promise to echo the customs block back. So
  // "Canada Post did not return a Declaration ID" is the ORDINARY outcome for a
  // correctly prepaid parcel, and flagging it as a failure would fire a warning
  // on every US label the shop ever buys — which trains the owner to ignore the
  // warning by the time it is real.
  //
  //   'issued'  — Canada Post minted it and returned it.
  //   'sent'    — we supplied it and Canada Post accepted the shipment. Normal.
  //   'account' — a Zonos Verified Account key rode on the header, so Zonos
  //               bills the duty against the account and no per-parcel ID is
  //               owed by the shop. Canada Post does not always return one in
  //               this case, and treating that silence as a failure would put a
  //               red warning on every label of the shop's normal setup.
  //   'missing' — a US parcel with no declaration and no account key. This one
  //               is real: the duty is unpaid and the parcel can be held or
  //               billed back at the border.
  //   'n/a'     — not a US destination, so no declaration is owed.
  const destCountryCode = String(destination?.countryCode || destination?.country || '').toUpperCase().trim();
  const hasZonosAccount = !!String(zonosAccountKey || '').trim();
  let declarationSignal;
  if (destCountryCode !== 'US') declarationSignal = 'n/a';
  else if (issuedDeclarationId) declarationSignal = 'issued';
  else if (sentDeclarationId) declarationSignal = 'sent';
  else if (hasZonosAccount) declarationSignal = 'account';
  else declarationSignal = 'missing';

  // Cache shipment context for instant high-res label reproduction
  rememberLabel({ serviceCode, sender, destination, parcel, orderNum, customs, apiKey, apiSecret, audit, customerId, responseData, isSimulated, finalDeclarationId, declarationSignal });

  return {
    ...responseData,
    declarationId: finalDeclarationId,
    declarationIssuedByCarrier: !!issuedDeclarationId,
    declarationSignal,
    declarationNextStep: describeDeclarationStep(declarationSignal, finalDeclarationId),
    manifestRequired: !!responseData.manifestRequired,
    manifestSignal: responseData.manifestSignal || '',
    // The single sentence the screen shows about what to do next. Built here so
    // the manifest step cannot be dropped by a caller that forgets to check a
    // boolean — the surcharge for skipping it is real money.
    nextStep: describeNextStep({
      created: !!(responseData.trackingPin || responseData.shipmentId),
      manifestRequired: !!responseData.manifestRequired,
      manifestSignal: responseData.manifestSignal
    }),
    isSimulated,
    simulationReason: result.simulationReason || '',
    mode: audit.environment.mode,
    environment: audit.environment,
    customerNumber: customerId,
    warnings: audit.warnings
  };
}

/** A real label needs the shop's own address, never the worked example. */
function needSenderAddress(sender, isTest) {
  if (!isTest) {
    const missing = missingSenderFields(sender);
    if (missing.length) {
      throw new Error(
        `Your own ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} missing from the Sender panel. ` +
        'A live label needs a real return address, so no label was bought.'
      );
    }
    if (senderAddressIsPlaceholder(sender)) {
      throw new Error(
        'The return address is still the example one (123 Main St, Toronto). ' +
        'Put your real address in the Sender panel before buying a live label — nothing was bought.'
      );
    }
    // Canada Post requires a sender contact number. Without the stand-in this
    // would go out empty and come back as a schema error that reads like an
    // address fault, so name the real cause here instead.
    if (!String(sender.phone ?? '').trim()) {
      throw new Error(
        'Your phone number is missing from the Sender panel, and Canada Post needs a sender contact number ' +
        'on every shipment. No label was bought.'
      );
    }
  }
}

/** What Canada Post sent back, in one shape. */
function labelAnswer(result, responseData) {
  if (result.trackingPin && result.labelUrl) {
    responseData = result;
  } else if (result.json) {
    // Read through the v8-tolerant parser first: it accepts the several
    // envelope and link shapes Canada Post has used, and reports a Canada Post
    // error as data rather than throwing, so the code can be classified.
    const shipment = parseShipmentResponse(result.json);
    if (!shipment.created) {
      // Canada Post refused it. Say which of the two failures this is — a field
      // the owner can fix, or the app wording the parcel in a way Canada Post
      // does not recognise — because the raw description reads like the former
      // even when it is the latter, and sends them hunting through an address
      // book for a mistake that is not there.
      throw new Error(describeShipmentRejection({
        status: Number(result.status) || 0,
        body: result.json
      }));
    } else {
      let extraFields = {};
      try {
        extraFields = parseCanadaPostShipmentResponse(result.json);
      } catch (msgErr) {
        extraFields = { nonFatalWarning: msgErr.message };
      }
      responseData = {
        ...extraFields,
        ...shipment
      };
    }
  } else {
    throw new Error('Empty response from Canada Post Shipment API');
  }
  return responseData;
}

/** Keeps what is needed to print the label again. */
function rememberLabel({ serviceCode, sender, destination, parcel, orderNum, customs, apiKey, apiSecret, audit, customerId, responseData, isSimulated, finalDeclarationId, declarationSignal }) {
  const shipmentCtx = {
    serviceCode,
    serviceName: CANADAPOST_SERVICES[serviceCode]?.name || 'Expedited Parcel',
    trackingPin: responseData.trackingPin,
    shipmentId: responseData.shipmentId,
    shipmentStatus: responseData.shipmentStatus || '',
    // Kept so a reprint days later can re-fetch the official Canada Post PDF
    // instead of falling straight through to the redrawn preview.
    labelUrl: responseData.labelUrl || '',
    receiptUrl: responseData.receiptUrl || '',
    postageCharged: responseData.postageCharged ?? null,
    orderNum,
    sender,
    destination,
    parcel,
    customs,
    declarationId: finalDeclarationId,
    declarationSignal,
    customerNumber: customerId,
    // Kept on the archived shipment so a reprint days later still shows whether
    // this parcel was ever transmitted — the surcharge for an unmanifested
    // shipment lands long after the label is printed.
    manifestRequired: !!responseData.manifestRequired,
    manifestSignal: responseData.manifestSignal || '',
    isSimulated,
    mode: audit.environment.mode,
    purchasedAt: new Date().toISOString()
  };
  setLastPurchasedShipmentContext(shipmentCtx);

  // Background pre-fetch: Store the official Canada Post PDF artifact in IndexedDB
  // immediately upon purchase so future reprints are instant and 100% offline resilient.
  if (responseData.labelUrl && !isSimulated && typeof window !== 'undefined') {
    fetchCanadaPostLabelArtifact({
      labelUrl: responseData.labelUrl,
      apiKey,
      apiSecret,
      shipmentContext: shipmentCtx
    }).catch(() => {});
  }
}
