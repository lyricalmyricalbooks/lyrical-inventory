// What is left in the old storage (the Realtime Database) besides the books'
// own records: shared settings, older backups and entries authors sent in.
//
// The one-time move to Firestore copied five settings; any other setting that
// was not saved since is still read from the old storage when the new one has
// none (data/firebase/settings.js loadSettings), and so is an older backup. Before the old
// storage can ever be switched off, everything still read from it has to be in
// the new one. Settings and backups can't be listed on the server, so they are
// looked up by name. Only looks; data/firebase/moving.js does the reading.

/** Every shared record the app reads through loadSettings / loadCatalog. */
export const OLD_SETTING_KEYS = [
  'catalog',
  'taxCenter',
  'productionCosts',
  'paymentLinks',
  'systemBackups',
  'analyticsConfig',
  'bigCartelConfig',
  'booknetFeed',
  'campaigns',
  'customerSuppress',
  'fairPlans',
  'mailingList',
  'notifyEndpoint',
  'openCalls',
  'receiptSenders',
  'sheetsConnection',
  'websiteKeptDetails',
  'websitePaymentMethods',
  'bankCheck',
  // Its lines, in pieces (bank-store.js). Named here: this file is in the first download, that one isn't.
  ...Array.from({ length: 8 }, (_, i) => `bankCheckLines${i + 1}`),
];

/** The kinds of entry an author can send in. */
export const SUBMISSION_TYPES = ['expenses', 'sales'];

/**
 * What only the old storage has: { settings: [key], backups: [id], entries: [{ bookId, type, id, data }] }.
 * A failed read rejects: "couldn't look" must never read as "nothing left".
 *   oldHas(kind, id)       is it in the old storage? (kind: 'settings' | 'backups')
 *   newHas(kind, id)       is it in the new storage?
 *   backupIds()            the backups on the app's own list
 *   oldEntries(bookId, type) / newEntryIds(bookId, type)   { id: { data } } / [id]
 */
export async function findOldOnly({ bookIds = [], oldHas, newHas, backupIds, oldEntries, newEntryIds }) {
  const onlyOld = async (kind, ids) => {
    const left = await Promise.all(ids.map(async id => (await oldHas(kind, id)) && !(await newHas(kind, id))));
    return ids.filter((_, i) => left[i]);
  };
  const entriesOf = async (bookId, type) => {
    const old = (await oldEntries(bookId, type)) || {};
    const ids = Object.keys(old);
    if (!ids.length) return [];
    const have = new Set(await newEntryIds(bookId, type));
    return ids.filter(id => !have.has(id)).map(id => ({ bookId, type, id, data: (old[id] || {}).data }));
  };
  const [settings, backups, entries] = await Promise.all([
    onlyOld('settings', OLD_SETTING_KEYS),
    backupIds().then(ids => onlyOld('backups', ids)),
    Promise.all(bookIds.flatMap(bookId => SUBMISSION_TYPES.map(type => entriesOf(bookId, type)))),
  ]);
  return { settings, backups, entries: entries.flat() };
}
