// A parcel as Canada Post wants it described, customs included, and reading its answer.
import { formatDeclarationId, validateDeclarationId } from '../zonos.js';
import { cleanPostalCode, normalizeStateOrProvince } from './canadapost-rates.js';

/**
 * Format HS Tariff Code to match Canada Post's strict OpenAPI regex:
 * ^\d{4}(\.\d{2}(\.\d{2}(\.\d{2})?)?)?$
 * (e.g. 4901.99, 4901.99.00, 4901.99.00.70)
 */
export function formatHsTariffCode(code) {
  if (!code) return '4901.99';
  const clean = String(code).trim();
  if (/^\d{4}(\.\d{2}(\.\d{2}(\.\d{2})?)?)?$/.test(clean)) {
    return clean;
  }
  const digits = clean.replace(/\D/g, '');
  if (digits.length >= 10) return `${digits.slice(0, 4)}.${digits.slice(4, 6)}.${digits.slice(6, 8)}.${digits.slice(8, 10)}`;
  if (digits.length >= 8) return `${digits.slice(0, 4)}.${digits.slice(4, 6)}.${digits.slice(6, 8)}`;
  if (digits.length >= 6) return `${digits.slice(0, 4)}.${digits.slice(4, 6)}`;
  if (digits.length >= 4) return digits.slice(0, 4);
  return '4901.99';
}

/**
 * Build JSON payload for creating a Shipment with Canada Post Developer Portal Shipping v1
 */
export function buildNonContractShipmentJson(/** @type {{ serviceCode?: string, sender?: Record<string, any>, destination?: Record<string, any>, parcel?: Record<string, any>, orderNum?: string, customs?: any, declarationId?: string, customerNumber?: string, contractId?: string, allowPlaceholders?: boolean, transmitShipment?: boolean, groupId?: string, intendedMethodOfPayment?: string, paidByCustomer?: string, outputFormat?: string, encoding?: string, options?: any }} */ {
  serviceCode = 'DOM.EP',
  sender = {},
  destination = {},
  parcel = {},
  orderNum = '',
  customs = null,
  declarationId = '',
  customerNumber = '',
  contractId = '',
  // Stand-in sender details keep the screen usable while rehearsing without an
  // address saved. buyCanadaPostLabel refuses a live purchase before reaching
  // here, so in practice these only ever reach the sandbox.
  allowPlaceholders = true,
  // The spec requires EXACTLY ONE of these two. `transmitShipment: true` sends
  // the shipment for manifesting immediately, which is what produces a label
  // marked MANIFEST NOT REQ and takes the unmanifested surcharge off the table
  // entirely. A groupId instead holds it back for a manifest run later.
  transmitShipment = true,
  groupId = '',
  // settlementInfo.intendedMethodOfPayment is required. 'CreditCard' expects a
  // card saved and defaulted on the Canada Post profile; 'Account' bills an
  // existing contract. Wrong value fails the purchase rather than mischarging.
  intendedMethodOfPayment = 'CreditCard',
  paidByCustomer = '',
  // The real labels this shop prints are letter-size PDFs, so that is the
  // default. '4x6' + 'PDF' or 'ZPL' suit a label printer.
  outputFormat = '8.5x11',
  encoding = 'PDF',
  options = null
}) {
  const weightKg = Number(Math.max(0.001, parseFloat(parcel.weightKg || 0.5)).toFixed(3));
  const lengthCm = Number(Math.max(0.1, parseFloat(parcel.lengthCm || 20)).toFixed(1));
  const widthCm = Number(Math.max(0.1, parseFloat(parcel.widthCm || 15)).toFixed(1));
  const heightCm = Number(Math.max(0.1, parseFloat(parcel.heightCm || 2)).toFixed(1));

  const ph = (value, stand) => (allowPlaceholders ? (value || stand) : (value || ''));
  const cleanOriginZip = ph(cleanPostalCode(sender.postalCode), 'M4B1B3');
  const destCountry = String(destination.countryCode || 'CA').toUpperCase().trim();
  const cleanDestZip = destCountry === 'CA' ? cleanPostalCode(destination.postalCode) : ph(destination.postalCode || destination.zip, '90210');

  const cleanDeclId = formatDeclarationId(declarationId || customs?.declarationId || '');

  const cleanSenderState = normalizeStateOrProvince(sender.province || sender.state || 'ON', 'CA') || 'ON';
  const cleanDestState = normalizeStateOrProvince(destination.province || destination.state || '', destCountry);

  // Canada Post requires a company on the sender. A sole publisher has no
  // separate company name, so their own name stands in rather than the field
  // being dropped and the whole shipment refused for a missing mandatory field.
  const senderName = ph(sender.name, 'Lyricalmyrical Books');

  const deliverySpec = deliverySpecFor({ serviceCode, sender, destination, orderNum, intendedMethodOfPayment, outputFormat, encoding, weightKg, lengthCm, widthCm, heightCm, ph, cleanOriginZip, destCountry, cleanDestZip, cleanSenderState, cleanDestState, senderName });

  if (paidByCustomer) deliverySpec.settlementInfo.paidByCustomer = String(paidByCustomer).trim();
  if (contractId) deliverySpec.settlementInfo.contractId = String(contractId).trim();

  // Canada Post treats an empty clientVoiceNumber as a malformed value rather
  // than an absent one, so the key is only added when there is a number to put
  // in it (or, while rehearsing, the stand-in).
  const destPhone = ph(destination.phone, '5555555555');
  if (destPhone) deliverySpec.destination.clientVoiceNumber = destPhone;

  if (sender.address2) deliverySpec.sender.addressDetails.addressLine2 = sender.address2;
  if (destination.address2) deliverySpec.destination.addressDetails.addressLine2 = destination.address2;

  const custNum = String(customerNumber || '').trim();
  if (custNum) {
    deliverySpec.settlementInfo.paidByCustomer = paidByCustomer ? String(paidByCustomer).trim() : custNum;
    if (contractId && String(contractId).trim()) {
      deliverySpec.settlementInfo.contractId = String(contractId).trim();
      if (!intendedMethodOfPayment || intendedMethodOfPayment === 'CreditCard') {
        deliverySpec.settlementInfo.intendedMethodOfPayment = 'Account';
      }
    }
  }

  if (destination.company && destination.company.trim()) {
    deliverySpec.destination.company = destination.company.trim();
  }

  addCustoms({ customs, weightKg, destCountry, cleanDeclId, cleanSenderState, deliverySpec });

  if (Array.isArray(options) && options.length > 0) {
    deliverySpec.options = options;
  } else if (destCountry !== 'CA') {
    // Canada Post requires a valid Non-Delivery Handling option (Error 8716) for all U.S. and International parcels.
    // 'RASE' (Return at Sender's Expense) for Expedited/Parcel Air, 'RTS' (Return to Sender) for Tracked/Small Packet/Xpresspost.
    const isParcelService = serviceCode === 'USA.EP' || serviceCode === 'INT.IP.AIR' || serviceCode === 'INT.IP.SURF';
    const ndhCode = isParcelService ? 'RASE' : 'RTS';
    deliverySpec.options = [
      {
        optionCode: ndhCode
      }
    ];
  }

  const payload = {
    requestedShippingPoint: cleanOriginZip,
    deliverySpec
  };
  const group = String(groupId || '').trim();
  if (group) payload.groupId = group;
  else if (transmitShipment) payload.transmitShipment = true;

  return JSON.stringify(payload);
}

/** The parcel, who sends it and who gets it, as Canada Post wants it. */
function deliverySpecFor({ serviceCode, sender, destination, orderNum, intendedMethodOfPayment, outputFormat, encoding, weightKg, lengthCm, widthCm, heightCm, ph, cleanOriginZip, destCountry, cleanDestZip, cleanSenderState, cleanDestState, senderName }) {
  const deliverySpec = {
    serviceCode: serviceCode,
    sender: {
      name: senderName,
      company: sender.company || senderName,
      contactPhone: ph(sender.phone, '4165550199'),
      addressDetails: {
        addressLine1: ph(sender.address1, '123 Main St'),
        city: ph(sender.city, 'Toronto'),
        provState: cleanSenderState,
        // Required by the spec, and only ever CA: a shipment is mailed from
        // within Canada whatever its destination.
        countryCode: 'CA',
        postalZipCode: cleanOriginZip
      }
    },
    destination: {
      name: destination.name || 'Customer',
      company: destination.company || '',
      addressDetails: {
        addressLine1: destination.address1 || '',
        city: destination.city || '',
        provState: cleanDestState,
        countryCode: destCountry,
        postalZipCode: cleanDestZip
      }
    },
    parcelCharacteristics: {
      weight: weightKg,
      dimensions: {
        length: lengthCm,
        width: widthCm,
        height: heightCm
      }
    },
    printPreferences: {
      outputFormat,
      encoding
    },
    preferences: {
      showPackingInstructions: true,
      showPostageRate: true
    },
    references: {
      customerRef1: String(orderNum || 'BOOK-ORDER').slice(0, 35)
    },
    settlementInfo: {
      intendedMethodOfPayment
    }
  };
  return deliverySpec;
}

/** The customs form for a parcel leaving Canada. */
function addCustoms({ customs, weightKg, destCountry, cleanDeclId, cleanSenderState, deliverySpec }) {
  if (destCountry !== 'CA') {
    const qty = Math.max(1, parseInt(customs?.quantity || 1, 10));
    const rawVal = String(customs?.value ?? customs?.declaredValue ?? 25).replace(/[^0-9.]/g, '');
    // customs.declaredValue / customs.value is the per-copy figure the form asks
    // for ("Customs value per copy"), so it is used as-is for each unit; the
    // parcel total is that figure times the copy count.
    const unitValue = Math.max(0.01, parseFloat(rawVal || '25'));
    const customsDesc = String(customs?.description || 'Printed books').slice(0, 44);
    const hsCode = formatHsTariffCode(customs?.hsCode || '4901.99');
    const originProv = cleanSenderState || 'ON';

    deliverySpec.customs = {
      currency: 'CAD',
      conversionFromCad: 1.0,
      reasonForExport: 'SOG',
      skuList: [
        {
          customsNumberOfUnits: qty,
          customsDescription: customsDesc,
          unitWeight: Math.max(0.001, Number((weightKg / qty).toFixed(3))),
          customsValuePerUnit: Math.max(0.01, Number(unitValue.toFixed(2))),
          hsTariffCode: hsCode,
          countryOfOrigin: 'CA',
          provinceOfOrigin: originProv
        }
      ]
    };
    // The Zonos Declaration ID goes on under BOTH spellings, deliberately.
    //
    // Canada Post's own OpenAPI spec declares two properties on the same
    // `customs` schema for this one value:
    //
    //   usdeclarationid  (all lowercase) — what the create-shipment request
    //                    table documents, marked "Conditionally Required":
    //                    required for US destinations when no Zonos account
    //                    key rides on the header.
    //   usDeclarationId  (camelCase) — declared further down the same schema,
    //                    described as the number returned when customs data is
    //                    submitted to Zonos directly. That is exactly this
    //                    case: the ID was minted in the Prepay app or via the
    //                    Zonos API, not by Canada Post.
    //
    // Both are declared properties, so sending both is spec-valid — neither is
    // an unknown field the gateway could reject. Sending only one is the gamble,
    // and it is a silent one: an unrecognised name is dropped without an error,
    // the label prints, the parcel ships, and the duty is never prepaid. The
    // shop finds out when the parcel is held at the border or billed back.
    // A duplicated field costs nothing; a dropped one costs a customer.
    if (cleanDeclId) {
      deliverySpec.customs.usdeclarationid = cleanDeclId;
      deliverySpec.customs.usDeclarationId = cleanDeclId;
    }
  }
}

/**
 * Parse Canada Post Shipment creation JSON response
 */
export function parseCanadaPostShipmentResponse(jsonText) {
  if (!jsonText || (typeof jsonText !== 'string' && typeof jsonText !== 'object')) {
    throw new Error('Empty response from Canada Post Shipment API');
  }

  let data;
  if (typeof jsonText === 'object' && jsonText !== null) {
    data = jsonText;
  } else {
    try {
      data = JSON.parse(jsonText);
    } catch (err) {
      throw new Error('Invalid JSON response from Canada Post Shipment API');
    }
  }

  // Error check (both Developer Portal flat messages[] and legacy messages.message)
  if (Array.isArray(data.messages) && data.messages.length > 0) {
    const msg = data.messages[0];
    throw new Error(`Canada Post [${msg.code || 'ERROR'}]: ${msg.description || 'Shipment creation failed'}`);
  }
  if (data.messages && data.messages.message) {
    const msg = Array.isArray(data.messages.message) ? data.messages.message[0] : data.messages.message;
    throw new Error(`Canada Post [${msg.code || 'ERROR'}]: ${msg.description || 'Shipment creation failed'}`);
  }
  if (data.code && data.description) {
    throw new Error(`Canada Post [${data.code}]: ${data.description}`);
  }
  if (data.fault && data.fault.faultstring) {
    throw new Error(`Canada Post [ERROR]: ${data.fault.faultstring}`);
  }
  if (data.error || data.error_description) {
    throw new Error(`Canada Post: ${data.error_description || data.error}`);
  }

  const shipmentInfo = data.nonContractShipmentInfo || data['non-contract-shipment-info'] || data.shipmentInfo || data['shipment-info'] || data;
  const shipmentId = shipmentInfo.shipmentId || shipmentInfo['shipment-id'] || data.shipmentId || '';
  const trackingPin = shipmentInfo.trackingPin || shipmentInfo['tracking-pin'] || data.trackingPin || '';
  
  // Extract links for label artifact
  let labelLink = '';
  let receiptLink = '';
  
  const rawLinks = shipmentInfo.links || data.links || [];
  const links = Array.isArray(rawLinks) ? rawLinks : (rawLinks.link ? (Array.isArray(rawLinks.link) ? rawLinks.link : [rawLinks.link]) : [rawLinks]);
  for (const link of links) {
    if (!link) continue;
    const rel = link['@rel'] || link.rel || '';
    const href = link['@href'] || link.href || link.url || '';
    if (rel === 'label') labelLink = href;
    if (rel === 'receipt') receiptLink = href;
  }

  // When a Zonos Verified Account key is sent on the request, Canada Post issues
  // the Declaration ID itself and returns it here rather than expecting one in.
  //
  // Read every shape the ID has been seen under, including the echoed customs
  // block in both of the spellings the spec declares. The old version looked
  // only at the top level, so an ID returned inside `customs` was invisible:
  // the label was genuinely prepaid and the app still showed nothing, which is
  // indistinguishable on screen from the declaration having been dropped.
  // Every place a customs block has been seen, checked in order. Collected into
  // a list rather than chained with `||` on purpose: an empty `customs: {}` is
  // truthy, so a chain would stop at it and never look at the populated one
  // further down — the exact silent miss this is meant to close.
  const customsEchoes = [
    shipmentInfo.customs,
    shipmentInfo.deliverySpec?.customs,
    data.customs,
    data.deliverySpec?.customs
  ].filter(block => block && typeof block === 'object');

  const echoedDeclaration = customsEchoes
    .map(block => block.usdeclarationid || block.usDeclarationId || '')
    .find(Boolean) || '';

  const rawDeclaration = shipmentInfo.declarationId
    || shipmentInfo.zonosDeclarationId
    || shipmentInfo.dutyDeclarationId
    || data.declarationId
    || echoedDeclaration
    || '';
  const declarationId = validateDeclarationId(rawDeclaration) ? formatDeclarationId(rawDeclaration) : '';

  return {
    ok: true,
    shipmentId,
    trackingPin,
    labelUrl: labelLink,
    receiptUrl: receiptLink,
    declarationId,
    ...parseShipmentPrice(shipmentInfo)
  };
}

/**
 * Read what Canada Post actually charged for a shipment.
 *
 * The request asks for showPostageRate, so the response carries the real price;
 * without reading it the ledger records the *quote* shown next to the button,
 * which drifts from the invoice whenever a surcharge, fuel adjustment or tax
 * difference applies. Returns an empty object when the block is absent, so the
 * caller can fall back to the quote knowingly rather than by accident.
 */
export function parseShipmentPrice(shipmentInfo = {}) {
  const price = shipmentInfo.shipmentPrice || shipmentInfo['shipment-price'] || shipmentInfo.priceDetails || shipmentInfo['price-details'] || (shipmentInfo.dueAmount ? shipmentInfo : null);
  if (!price || typeof price !== 'object') return {};

  const num = (...keys) => {
    for (const k of keys) {
      const raw = price[k];
      if (raw === undefined || raw === null || raw === '') continue;
      const parsed = parseFloat(raw);
      if (Number.isFinite(parsed)) return parsed;
    }
    return null;
  };

  const due = num('dueAmount', 'due-amount', 'total', 'due');
  const base = num('baseAmount', 'base-amount', 'base');
  // Only a positive charge is worth overriding the quote with; a zero or
  // missing due amount means Canada Post did not price this shipment here.
  if (!(due > 0)) return base > 0 ? { postageBase: base } : {};

  const taxes = ['gstAmount', 'gst-amount', 'pstAmount', 'pst-amount', 'hstAmount', 'hst-amount']
    .reduce((sum, k) => {
      const parsed = parseFloat(price[k]);
      return Number.isFinite(parsed) ? sum + parsed : sum;
    }, 0);

  return {
    postageCharged: Number(due.toFixed(2)),
    postageBase: base > 0 ? Number(base.toFixed(2)) : null,
    postageTaxes: Number(taxes.toFixed(2))
  };
}
