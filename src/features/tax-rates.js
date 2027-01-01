// The Tax Centre's exchange rates on screen: the note while today's arrive, and filling in the ones sales still wait on.
import { healExpenseRates, warmSaleFxHistory } from '../core/missing-rates.js';
import { isAuthor } from '../core/session.js';
import { $ } from '../lib/dom.js';
import { showToast } from '../lib/toast.js';
import { renderTaxCenter } from './taxcentre-door.js';

// "Updating today's exchange rates…" beside the Tax Centre's "Values in CAD",
// while the day's rates are still downloading after the screen has shown.
export function setRatesUpdating(on) {
  const note = $('tc-rates-note');
  if (note) note.hidden = !on;
}

// Exchange rates the Tax Centre's figures are waiting on: each foreign sale's
// own date's rate, and a CAD value for expenses logged offline or booked 1:1.
// Both need a connection, so this runs in the background whenever the Tax
// Centre is opened and redraws it once if anything changed. Throttled, so a
// stretch offline doesn't retry on every visit.
let _tcRatesCheckedAt = 0;

export function refreshTaxCentreRates() {
  if (isAuthor() || Date.now() - _tcRatesCheckedAt < 5 * 60_000) return;
  _tcRatesCheckedAt = Date.now();
  Promise.all([warmSaleFxHistory(), healExpenseRates()])
    .then(([warmed, healed]) => {
      if (healed) {
        showToast(`✓ Filled in the CAD value of ${healed} foreign-currency expense${healed === 1 ? '' : 's'} at the rate for ${healed === 1 ? 'its' : 'each'} date`, 'ok', 6000);
      }
      if ((warmed || healed) && $('tab-taxcenter')?.classList.contains('active')) renderTaxCenter();
    })
    .catch(e => console.warn('[tax centre] could not refresh exchange rates', e));
}
