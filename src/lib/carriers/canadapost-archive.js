// The labels bought before, kept on this device so they can be printed again.
import { readJson, writeJson } from '../../data/device.js';
import { addLabelToArchive, archiveKeyForPin, findArchivedLabel, listArchivedLabels, pruneLabelArchive } from './label-archive.js';

/**
 * Cache for last purchased shipment context to enable instant high-res label regeneration
 */
export let lastPurchasedShipmentContext = null;

export function setLastPurchasedShipmentContext(ctx) {
  lastPurchasedShipmentContext = ctx;
  try {
    writeJson('lm_last_cp_shipment', ctx);
    // Also keep it alongside every earlier purchase, so a label bought last
    // week can still be reprinted when Canada Post is unreachable. Test-mode
    // shipments are kept too — they stay flagged `isSimulated` wherever they
    // are listed, and a sandbox run that cannot be reprinted cannot rehearse
    // the reprint path, which is most of what a sandbox run is for.
    writeJson(LABEL_ARCHIVE_KEY, addLabelToArchive(readLabelArchive(), ctx));
  } catch (_) { /* the label is bought: remembering it must not fail the purchase */ }
}

const LABEL_ARCHIVE_KEY = 'lm_cp_label_archive';

/** Every purchase still held on this device, newest first. */
export function readLabelArchive() {
  try {
    const kept = readJson(LABEL_ARCHIVE_KEY, null);
    return kept ? pruneLabelArchive(kept) : [];
  } catch (_) {
    return [];
  }
}

/**
 * The shipment behind a tracking PIN, for redrawing its label with no network.
 * Falls back to the most recent purchase when the PIN matches it.
 */
export function getArchivedShipmentContext(pin) {
  const found = findArchivedLabel(readLabelArchive(), pin);
  if (found) return found;

  const last = getLastPurchasedShipmentContext();
  if (last && archiveKeyForPin(last.trackingPin) === archiveKeyForPin(pin)) return last;
  return null;
}

/** Past purchases as a list, for a "reprint an earlier label" picker. */
export function listArchivedShipments() {
  return listArchivedLabels(readLabelArchive());
}

/** Mark archived labels as transmitted after a successful manifest transmit. */
export function markArchivedShipmentsTransmitted() {
  try {
    const archive = readLabelArchive();
    let updated = 0;
    const next = archive.map(entry => {
      if (!entry || entry.isSimulated || (!entry.manifestRequired && entry.shipmentStatus !== 'created')) {
        return entry;
      }
      updated += 1;
      return {
        ...entry,
        manifestRequired: false,
        shipmentStatus: 'transmitted',
        transmittedAt: new Date().toISOString()
      };
    });
    if (updated > 0) {
      writeJson(LABEL_ARCHIVE_KEY, next);
    }
    if (lastPurchasedShipmentContext && !lastPurchasedShipmentContext.isSimulated && lastPurchasedShipmentContext.manifestRequired) {
      lastPurchasedShipmentContext = {
        ...lastPurchasedShipmentContext,
        manifestRequired: false,
        shipmentStatus: 'transmitted'
      };
      writeJson('lm_last_cp_shipment', lastPurchasedShipmentContext);
    }
    return updated;
  } catch (_) {
    return 0;
  }
}

export function getLastPurchasedShipmentContext() {
  return lastPurchasedShipmentContext || readJson('lm_last_cp_shipment', null);
}
