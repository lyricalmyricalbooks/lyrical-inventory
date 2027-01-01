// The one door to the cloud: signing in, each book's records, the shop-wide settings, receipts, the website, the server.
//
//   await cloud.saveBook(bookId, json);
//   await cloud.loadSettings('taxCenter');
//
// No screen knows what is behind it. src/firebase.js connects the real cloud before anything else starts; the practice
// profile swaps in a copy kept on this device (lib/test-profile.js), and a test swaps in its own (tests/helpers/fake-cloud.js).

/** @typedef {typeof import('./firebase/index.js').firebaseCloud} FirebaseCloud */
/**
 * `finishMerge` is the app's own part of a save: once two devices' changes are put together, it works every figure out
 * again before the result is written. core/book-saves.js gives it.
 * @typedef {FirebaseCloud & { ready: boolean, finishMerge: ((bookId: string, merged: any) => any) | null }} Cloud
 */

export const cloud = /** @type {Cloud} */ ({ ready: false, finishMerge: null });

/** Put this behind the door. Whatever it brings replaces what was there. @param {Partial<Cloud>} parts */
export function connectCloud(parts) {
  Object.assign(cloud, parts);
}
