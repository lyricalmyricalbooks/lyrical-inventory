// Runs one screen-drawing step so that, if it throws, the person hears about
// it once and the steps after it still run (see screen-guard.js).
import { reportClientError } from './client-errors.js';
import { makeScreenGuard, SCREEN_FAILED_MSG } from './screen-guard.js';
import { showToast } from './toast.js';

export const guardScreen = makeScreenGuard({
  report: (label, err) => {
    console.error(`[screen] ${label} failed`, err);
    const e = /** @type {any} */ (err);
    reportClientError('render', `${label}: ${(e && e.message) || e}`, { stack: e && e.stack });
  },
  notify: () => showToast(SCREEN_FAILED_MSG, 'warn', 7000),
});
