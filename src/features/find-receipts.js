// The one way to the receipt finder, from any page that shows a missing receipt.
import { switchTab } from '../core/navigation.js';
import { receipts } from './receipts-door.js';
import { taxCentre } from './taxcentre-door.js';

/** Opens the finder that looks for receipts in Gmail. */
export function findReceiptsInEmail() {
  switchTab('receipts');
  void Promise.resolve(taxCentre.call('switchReceiptsSubTab', 'email-import')).then(() => receipts.call('switchEmailImportTab', 'gmail'));
}
