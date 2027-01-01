// What the buttons about tax do: each is the Tax Centre's own step (features/taxcentre.js, ledger-checks.js, tax-dates.js), or
// its own form, which opens over the phone's screen.
import { screens } from '../../core/screens.js';
import { checkSteps } from '../../features/ledger-checks.js';
import { markTaxDone } from '../../features/tax-dates.js';
import { taxCentre } from '../../features/taxcentre-door.js';
import { quietly } from './frame.js';
import { S } from './kit.js';
import { closeSheet, go, hashOf, top } from './nav.js';
import { redraw, saved, say } from './shell.js';
import { ledgerRows } from './tax.js';

const TRIES = 50, EVERY_MS = 100;
/** Wait for a part of an older page to be there, then press it. @param {() => boolean} press */
export function once(press) {
  let left = TRIES;
  const t = setInterval(() => { if (press() || --left < 0) clearInterval(t); }, EVERY_MS);
}
/** One of the Tax Centre's own pages, in the frame. @param {string} part @param {() => boolean} [then] */
function taxPage(part, then) {
  go(hashOf('page', 'taxcenter'));
  once(() => {
    const m = taxCentre.module();
    if (!m || !document.getElementById('tab-taxcenter')?.classList.contains('active')) return false;
    m.switchTaxCenterSubTab(part);
    if (then) once(then);
    return true;
  });
}
const click = (/** @type {string} */ sel) => { const b = /** @type {HTMLElement | null} */ (document.querySelector(sel)); b?.click(); return !!b; };
/** A form of the Tax Centre's. @param {string} name @param {any[]} args */
const form = (name, ...args) => quietly(() => { void Promise.resolve(taxCentre.call(/** @type {any} */ (name), ...args)).then(redraw); });

/** @type {Record<string, (...args: any[]) => void>} */
export const TAX_TOOLS = {
  'tax-ready': () => form('openTaxSeasonPreflightModal'),
  // The lines on this phone: the year picked here, and on the Ledger what is searched for there too.
  'tax-csv': () => {
    const fit = top()?.place.screen === 'ledger';
    void taxCentre.get().then((m) => { window._tcLedgerExport = { rows: ledgerRows(m, fit), baseCurrency: 'CAD' }; return taxCentre.call('downloadTaxLedgerCSV'); }).then(redraw);
  },
  'change-cost': (scope, bookId, id) => quietly(() => screens.openEditExpense(scope === 'book' ? 'bookExpense' : 'businessExpense', bookId, id)),
  'coming-new': (trip) => form('openPendingExpense', null, trip || ''),
  'coming-change': (id) => form('openPendingExpense', id),
  'coming-log': (id) => taxPage('ledger', () => { taxCentre.call('confirmPendingExpense', id); return true; }),
  'repeat-new': () => form('openRecurringEditor'),
  'repeat-change': (id) => form('openRecurringEditor', id),
  'repeat-page': () => taxPage('ledger', () => { const el = document.getElementById('tc-recurring-body'); el?.closest('.card, details, section')?.scrollIntoView(); return !!el; }),
  'trip-new': () => form('openNewTrip'),
  'trip-change': (name) => form('openEditTripDetails', name),
  'trip-cost': (name) => taxPage('ledger', () => { taxCentre.call('logExpenseForTrip', name); return true; }),
  'trip-report': (name) => { const m = taxCentre.module(); if (m) { window._tcTripDetail = { baseCurrency: 'CAD', byName: m.tripsOf('all') }; form('exportTripPDF', name); } },
  'year-page': (page) => taxPage('yearend', () => click(`#ye-nav [data-page="${page}"]`)),
};

/** An answer to one of the checks. Each has the app's own way back. @param {string} what @param {string} id */
export async function phoneCheck(what, id) {
  const was = checkSteps.lastUndo();
  const run = { later: checkSteps.later, leave: checkSteps.leave, never: checkSteps.quietShop, again: checkSteps.unquietShop, all: checkSteps.showAll }[what];
  closeSheet(async () => {
    // Some of them ask first, and the answer there may be no.
    await (run ? run(id) : checkSteps.press(what, id));
    delete S.pick['check-at'];
    redraw();
    const now = checkSteps.lastUndo();
    if (now && now !== was) saved(now, () => { void checkSteps.undoLast().then(redraw); });
  });
}
/** @param {string} id */
export function phoneCostLater(id) { closeSheet(async () => { await taxCentre.call('snoozePendingExpense', id, 7); redraw(); }); }
/** @param {string} id */
export function phoneDropComing(id) { closeSheet(async () => { await taxCentre.call('deletePendingExpense', id); redraw(); }); }
/** @param {string} id */
export function phonePauseCost(id) { closeSheet(async () => { await taxCentre.call('toggleRecurringPause', id); redraw(); }); }
/** @param {string} id */
export function phoneDropRepeating(id) { closeSheet(async () => { await taxCentre.call('removeRecurring', id); redraw(); }); }
/** @param {string} id @param {string} done */
export async function phoneTaxDone(id, done) {
  const save = markTaxDone(id, !!done);
  redraw();
  await save;
  redraw();
  if (done) say('Ticked off');
}
