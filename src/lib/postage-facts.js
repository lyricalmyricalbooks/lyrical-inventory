// What a postage record and a book's weight say: the courier, the tracking number and the parcel's weight.
import { carrierFromTracking } from './postage-matching.js';

export function parseCarrierInfo(desc) {
  if (!desc || !desc.startsWith('Shipping Label:')) {
    if (desc && desc.startsWith('Shippo shipping label')) {
      return { provider: 'Shippo', service: 'Postage' };
    }
    // A carrier the owner typed into a counter-receipt description. Checked
    // before the "Unknown" bail-out so hand-entered postage reaches the
    // scorecard under its real carrier instead of being lumped in with
    // everything unrecognised. Kept inline rather than in a shared helper
    // because tests/shipping-analysis-hub.test.js extracts this function's
    // source and evaluates it on its own.
    const haystack = ` ${String(desc).toLowerCase()} `;
    const named = [
      ['canada post', 'Canada Post'], ['postes canada', 'Canada Post'], ['canadapost', 'Canada Post'],
      ['purolator', 'Purolator'], ['fedex', 'FedEx'], ['usps', 'USPS'], ['dhl', 'DHL'],
      ['ups ', 'UPS'], ['stallion', 'Stallion Express'], ['chit chats', 'Chit Chats'],
    ].find(([needle]) => haystack.includes(needle));
    if (named) return { provider: named[1], service: 'Postage' };
    return { provider: 'Unknown', service: 'Unknown' };
  }
  const content = desc.replace('Shipping Label:', '').trim();
  const lastParen = content.lastIndexOf('(');
  const providerService = lastParen !== -1 ? content.slice(0, lastParen).trim() : content;
  const spaceIdx = providerService.indexOf(' ');
  if (spaceIdx === -1) return { provider: providerService, service: 'Standard' };
  const provider = providerService.slice(0, spaceIdx).trim();
  const service = providerService.slice(spaceIdx).trim();
  return { provider, service };
}

export function parseTrackingNumber(desc) {
  if (!desc) return '';
  const match = desc.match(/#([A-Za-z0-9\-_]+)/);
  return match ? match[1] : '';
}

export function guessCarrier(trackingNumber, trackingUrl, parsedCarrier) {
  if (parsedCarrier && parsedCarrier !== 'Unknown' && parsedCarrier !== 'Shippo') {
    return parsedCarrier;
  }
  try {
    const host = new URL(String(trackingUrl || '')).hostname.toLowerCase();
    const matchesHost = (domain) => host === domain || host.endsWith('.' + domain);
    if (matchesHost('canadapost-postescanada.ca') || matchesHost('canadapost.ca')) return 'Canada Post';
    if (matchesHost('ups.com')) return 'UPS';
    if (matchesHost('fedex.com')) return 'FedEx';
    if (matchesHost('usps.com')) return 'USPS';
    if (matchesHost('dhl.com')) return 'DHL';
  } catch { /* ignore non-URL values */ }

  // The number's own shape, via the shared detector, so a Canada Post
  // "LE 055 214 725 CA" is not reported as Shippo just because it arrived
  // through a counter receipt rather than the API.
  const byShape = carrierFromTracking(trackingNumber);
  if (byShape) return byShape;

  return parsedCarrier || 'Shippo';
}

export function getWeightInLbs(qty, book) {
  if (!book || !book.shipWeight) return 1.2 * qty;
  const w = parseFloat(book.shipWeight) || 0;
  const unit = (book.shipWeightUnit || 'kg').toLowerCase();
  let weightInLbs = w * qty;
  if (unit === 'oz') weightInLbs = weightInLbs / 16;
  else if (unit === 'kg') weightInLbs = weightInLbs * 2.20462;
  else if (unit === 'g') weightInLbs = weightInLbs / 453.592;
  return weightInLbs;
}

export function getWeightInKg(qty, book) {
  const lbs = getWeightInLbs(qty, book);
  return lbs * 0.45359237;
}
