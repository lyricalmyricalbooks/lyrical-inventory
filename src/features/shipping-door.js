// The way in to Shipping (./shipping.js), the app's largest screen. It is its own file, fetched when the Shipping tab, one of
// its buttons or its background checks first need it, so it doesn't hold up opening the app. Nothing that loads at start-up
// may import ./shipping.js itself; what other screens need straight away is in ./shipping-orders.js.
import { lazyFeature } from '../lib/lazy-feature.js';
import { SHIPPING_WINDOW_NAMES } from '../lib/lazy-screen-names.js';
import { showToast } from '../lib/toast.js';

const load = () => import('./shipping.js');

const shippingScreen = lazyFeature(load, SHIPPING_WINDOW_NAMES, {
  onError: (e) => {
    console.warn('Shipping failed to load', e);
    showToast('⚠ Shipping couldn’t load. Check your connection and try again, or reload the app.', 'err', 7000);
  },
});

// The named buttons that are in the page from the start, so a tap while the file is on its way still counts.
const shippingActions = {
  'ship.openArchive': () => shippingScreen.call('showArchivedCanadaPostLabels'),
  'ship.getAllRates': () => shippingScreen.call('calculateAllShippingRates'),
};

/**
 * The checks that run while the app is open: labels bought on Shippo's or Canada Post's own site, other couriers' label
 * emails, where each parcel is, and paid orders still to send. They start once the books are in and the phone is idle.
 * No connection is no reason for a message (nobody asked for this), so they simply start when it comes back.
 */
function startShippingWatches() {
  const start = () => load().then(() => shippingScreen.get()).then(m => {
    m.startShippoLabelWatch();
    m.startCanadaPostSweep();
    m.startShippingEmailSweep();
    m.startDeliveryWatch();
    m.startOrderFollowups();
  }, () => window.addEventListener('online', start, { once: true }));
  if (typeof requestIdleCallback === 'function') requestIdleCallback(start, { timeout: 4000 });
  else setTimeout(start, 0);
}

export {
  shippingScreen,
  shippingActions,
  startShippingWatches,
};
