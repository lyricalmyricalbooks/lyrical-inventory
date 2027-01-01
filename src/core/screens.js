// What one screen may ask of another: draw yourself again, or open this record.
//
// A sale on the Sell page changes the dashboard, the history and the to-do list. If each screen imported the next
// they would all need each other before any could run. So a screen asks here by name, and src/app/screens.js
// puts the real functions in when the app starts. Shipping, the Tax Centre and Receipts load later and add theirs then, so
// only files that load with them may ask for those (tests/layers.test.js checks). The names and what they take are in src/types/screens.d.ts.

/** @type {import('../types/screens').Screens} */
export const screens = /** @type {any} */ ({});

/** @param {Partial<import('../types/screens').Screens>} parts */
export function offerScreens(parts) {
  Object.assign(screens, parts);
}
