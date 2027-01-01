// Everything the app can ask of the cloud, as Firebase does it. src/firebase.js puts these behind the one door (../cloud.js).
import { deleteBackupSnapshot, loadBackupSnapshot, saveBackupSnapshot } from './backups.js';
import { baseFor, deleteBook, loadBook, peekCachedBook, saveBook, watchBook } from './books.js';
import { adoptBook, copyOldExtras, moveEverything, readNewBookCopy, readOldBookCopy, readOldExtras } from './moving.js';
import { commitFoundReceipt, deleteInboxItem, deleteReceipt, uploadReceipt, uploadReceiptImport, watchEmailInbox } from './receipts.js';
import { logClientError, pruneClientErrors, readClientErrors } from './reports.js';
import { callServer, readBackendRoutes, readCloudConfig, readOpsState, saveBackendRoutes, saveCloudConfig, sheetsOutboxState, writeSheetsOutbox } from './server.js';
import { loadCatalog, loadSettings, peekCachedCatalog, peekCachedSetting, saveBookOwners, saveCatalog, saveSettings } from './settings.js';
import { connectReceiptGmail, getIdToken, signInWithGoogle, signOutOfCloud, watchSignIn } from './sign-in.js';
import { deleteSubmission, submitActivity, watchSubmissions } from './submissions.js';
import { markLinkSwitchedOn, publishWebsiteLink, readCloudCosts, requestWebsiteLink, setShopBookDismissed, watchWebsiteLinkStatus, watchWebsiteOrders, writeAppTodo } from './website.js';
import { appIsMoved, bookIsMoved, loadStorageFlags, moveApp, moveAppBack, saveStorageFlags, setBookMoved } from './which-storage.js';
import { desk } from './desk.js';
import { auth } from './sdk.js';

export const firebaseCloud = {
  auth,
  desk,
  deleteBackupSnapshot, loadBackupSnapshot, saveBackupSnapshot,
  baseFor, deleteBook, loadBook, peekCachedBook, saveBook, watchBook,
  adoptBook, copyOldExtras, moveEverything, readNewBookCopy, readOldBookCopy, readOldExtras,
  commitFoundReceipt, deleteInboxItem, deleteReceipt, uploadReceipt, uploadReceiptImport, watchEmailInbox,
  logClientError, pruneClientErrors, readClientErrors,
  callServer, readBackendRoutes, readCloudConfig, readOpsState, saveBackendRoutes, saveCloudConfig, sheetsOutboxState, writeSheetsOutbox,
  loadCatalog, loadSettings, peekCachedCatalog, peekCachedSetting, saveBookOwners, saveCatalog, saveSettings,
  connectReceiptGmail, getIdToken, signInWithGoogle, signOutOfCloud, watchSignIn,
  deleteSubmission, submitActivity, watchSubmissions,
  markLinkSwitchedOn, publishWebsiteLink, readCloudCosts, requestWebsiteLink, setShopBookDismissed, watchWebsiteLinkStatus, watchWebsiteOrders, writeAppTodo,
  appIsMoved, bookIsMoved, loadStorageFlags, moveApp, moveAppBack, saveStorageFlags, setBookMoved,
};
