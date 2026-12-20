// Pure disclosure metadata for shipping quote requests that create temporary
// records inside a carrier's account before any label is purchased.

const QUOTE_DISCLOSURES = Object.freeze({
  chitchats: Object.freeze({
    carrier: 'Chit Chats',
    createsTempRecord: true,
    recordType: 'unpaid draft shipment',
    title: 'Creates a temporary Chit Chats draft',
    message:
      'Requesting Chit Chats rates creates a temporary unpaid draft shipment in your Chit Chats account (reused while parcel details stay unchanged, and removed if replaced while unpaid). No postage is charged until you buy a label.',
  }),
  shippo: Object.freeze({
    carrier: 'Shippo',
    createsTempRecord: true,
    recordType: 'shipment and rate quote object',
    title: 'Creates a temporary Shippo shipment record',
    message:
      'Requesting Shippo rates creates a temporary shipment and rate quote record in your Shippo account. No postage is charged until you buy a label.',
  }),
  canadapost: Object.freeze({
    carrier: 'Canada Post',
    createsTempRecord: false,
    recordType: null,
    title: '',
    message: '',
  }),
});

/**
 * Returns whether requesting a quote from `carrier` creates a temporary record
 * in that carrier's account, along with plain-language disclosure copy.
 */
export function carrierQuoteDisclosure(carrier) {
  const key = String(carrier || '').trim().toLowerCase().replace(/[^a-z]/g, '');
  return QUOTE_DISCLOSURES[key] || {
    carrier: String(carrier || 'Carrier'),
    createsTempRecord: false,
    recordType: null,
    title: '',
    message: '',
  };
}
