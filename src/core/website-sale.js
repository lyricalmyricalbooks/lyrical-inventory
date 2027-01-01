// Whether the shop's own website sends its orders here, and what a sale from it may not do.
// What the owner is told when they try to void or delete a website sale.

import { storageRead } from '../data/device.js';
export const WEBSITE_SALE_LOCKED = 'This sale follows your website — refund it there and it updates here by itself.';

export const SEEN_KEY = 'lm-website-link-seen';

/** The website link has been seen working on this device (it then stays on). */
export function websiteLinkActive() {
  return !!storageRead(SEEN_KEY);
}
