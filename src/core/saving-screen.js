// What the page shows while books save. The saving code (waiting-changes.js, book-saves.js) only says what happened; the
// screens that show it are plugged in once at start-up by features/sync-status.js, so core/ never reaches up into them.

/**
 * @typedef {object} SavingScreen
 * @property {(status: 'ok' | 'syncing' | 'error', html: string) => void} status  the line that says Live, Saving or Offline
 * @property {() => void} chip                                            the "not uploaded yet" chip
 * @property {(text: string, tone?: 'ok' | 'warn' | 'err', ms?: number) => void} say  a passing message
 * @property {() => void} saved                                           one book just reached the cloud
 * @property {() => void} redraw                                          the book on screen has changed underneath
 * @property {(bookId: string, conflicts?: any[]) => void} merged          another device's changes were joined in
 * @property {(kind: string, message: string, extra?: Record<string, any>) => void} problem  for the error log
 */

/** @type {SavingScreen} */
export const shown = { status() {}, chip() {}, say() {}, saved() {}, redraw() {}, merged() {}, problem() {} };

/** @param {SavingScreen} parts */
export function connectSavingScreen(parts) { Object.assign(shown, parts); }
