// The way in to the Tax Centre (./taxcentre.js), which also draws the Receipts tabs and the keys in Settings. It is its own
// file, fetched once the books are in and the device is idle, or sooner when one of its screens is opened. Nothing that loads
// at start-up may import ./taxcentre.js itself; the bookkeeping other screens do straight away is in ./tax-records.js.
import { lazyFeature } from '../lib/lazy-feature.js';
import { TAX_CENTRE_WINDOW_NAMES, TAX_CENTRE_ACTION_NAMES } from '../lib/lazy-screen-names.js';
import { showToast } from '../lib/toast.js';

/** Someone asked for a redraw before the file was here. It is drawn once, as soon as it is. */
let drawWhenLoaded = false;

const load = () => import('./taxcentre.js').then(m => {
  if (drawWhenLoaded) setTimeout(() => { if (drawWhenLoaded) renderTaxCenter(); }, 0);
  return m;
});

const taxCentre = lazyFeature(load, TAX_CENTRE_WINDOW_NAMES, {
  onError: (e) => {
    console.warn('The Tax Centre failed to load', e);
    showToast('⚠ The Tax Centre couldn’t load. Check your connection and try again, or reload the app.', 'err', 7000);
  },
});

/** Redraw the Tax Centre after a change to its records. Until it has loaded there is nothing on screen to redraw. */
function renderTaxCenter() {
  const m = taxCentre.module();
  drawWhenLoaded = !m;
  if (m) m.renderTaxCenter();
}

/** Its tab was opened: draw it now, or fetch it and then draw it. */
function openTaxCentre() {
  renderTaxCenter();
  return taxCentre.get().catch(() => {});
}

/** Fetch it quietly in the background. With no connection that is no news to anybody, so the next tap simply tries again. */
function loadTaxCentreWhenIdle() {
  const start = () => load().then(() => taxCentre.get()).catch(() => {});
  if (typeof requestIdleCallback === 'function') requestIdleCallback(start, { timeout: 4000 });
  else setTimeout(start, 0);
}

// The named buttons that are in the page from the start, so a tap while the file is on its way still counts.
const taxCentreActions = {
  'tc.testShippoConnection': () => taxCentre.call('testShippoConnectionHandler'),
  ...Object.fromEntries(TAX_CENTRE_ACTION_NAMES.map(name => [
    name, (el, event) => taxCentre.get().then(m => m.claudeSettingsActions[name](el, event), () => undefined),
  ])),
};

export {
  taxCentre,
  taxCentreActions,
  renderTaxCenter,
  openTaxCentre,
  loadTaxCentreWhenIdle,
};
