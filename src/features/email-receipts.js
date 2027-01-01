// Receipts that came by email: the window they are checked in, its tabs, and the bank check that opens from it. The list and the filing are in the email-receipts-*.js files.
import { switchTab } from '../core/navigation.js';
import { screens } from '../core/screens.js';
import { isAuthor } from '../core/session.js';
import { $ } from '../lib/dom.js';
import { closeM, openM } from '../lib/modal.js';
import { filterDismissedReceipts } from '../lib/receipt-dismissals.js';
import { showToast } from '../lib/toast.js';
import { mail } from './email-receipt-state.js';
import { _renderEmailPasteMeta, _renderEmailReceiptFiles, _setEmailReceiptFiles, renderEmailReceiptDrafts } from './email-receipts-drafts.js';
import { loadGmailInboxDrafts } from './email-receipts-inbox.js';
import { switchEmailImportTab } from './email-receipts-tabs.js';
import { mountReceiptFinder, stopReceiptFinder } from './receipt-finder.js';
import { _filterAlreadyImportedDrafts, readPersistedEmailReceiptDrafts, writePersistedEmailReceiptDrafts } from './receipt-waiting.js';
import { taxCentre } from './taxcentre-door.js';

export {
  _attachShippoEmailToMatchedExpenses, _saveDraftReceiptFiles, importEmailReceiptDrafts, _fileReceiptDrafts,
  backfillMissingGmailReceipts,
} from './email-receipts-file.js';
export {
  startEmailInboxWatcher, _emailImportTabVisible, receiptInboxCounts, _inboxItemToDraft, _emailDraftsHaveManualReview,
  loadGmailInboxDrafts, localizeInboxReceiptFiles,
} from './email-receipts-inbox.js';
export { switchEmailImportTab, openBankCheck, doBankForYou, openBankCheckAt } from './email-receipts-tabs.js';
export {
  renderEmailReceiptDrafts, toggleAllEmailDrafts, deselectDuplicateEmailDrafts, applyBulkCategoryToEmailDrafts,
} from './email-receipts-drafts.js';

let _inOpenEmailReceiptModal = false;

export function openEmailReceiptImportModal({ review = false } = {}) {
  if (!window.IS_PUBLISHER || isAuthor()) { showToast('Publisher access required', 'warn'); return; }
  if (_inOpenEmailReceiptModal) return;
  _inOpenEmailReceiptModal = true;
  try {
    closeM('notifications');
    const notifications = $('m-notifications');
    if (notifications) notifications.style.display = 'none';
    switchTab('receipts');
    taxCentre.call('switchReceiptsSubTab', 'email-import');

    openM('email-receipt-import-modal');
    if ($('email-receipt-results')) $('email-receipt-results').innerHTML = '';

    if (!mail.drafts.length) {
      mail.drafts = readPersistedEmailReceiptDrafts();
    }
    mail.drafts = filterDismissedReceipts(_filterAlreadyImportedDrafts(mail.drafts));
    mail.drafts = mail.drafts.filter(d => d._inboxId || d._fromSweep);

    renderEmailReceiptDrafts(mail.drafts);
    writePersistedEmailReceiptDrafts(mail.drafts);
  mail.activeTab = 'gmail';
  mail.selectedIds = new Set();
  mail.archiveSelectedIds = new Set();
  mail.archiveFound = [];
  mail.archiveSearchMeta = null;
  mail.presetIdx = -1;
  mail.archivePresetIdx = -1;
  mail.excludedAttachments = {};
  mail.readCache = {};

  // Connection pill status. A saved Google Sheet address says nothing about
  // whether Gmail itself is connected, so claiming "Gmail Connected" off the
  // back of it was simply wrong. Start neutral; the finder sets the real state
  // from the live Gmail token as soon as it mounts, a few lines below.
  const pill = $('email-account-pill');
  if (pill) {
    pill.textContent = '○ Checking Gmail…';
    pill.className = 'pill gray email-connected-pill';
  }

  // Progressive category strip begins hidden until drafts exist
  const bulkCatBar = $('email-bulk-category-bar');
  if (bulkCatBar) bulkCatBar.style.display = mail.drafts.length ? 'flex' : 'none';

  // A notification opens the actual review rows; ordinary entry opens them
  // whenever saved drafts are waiting, so they do not hide behind Gmail Finder.
  switchEmailImportTab(review || mail.drafts.length ? 'review' : 'gmail');

  // The preset chips, the default query and the results list all render into
  // #email-panel-gmail, which mountReceiptFinder() replaces wholesale a few
  // lines below — so building them here was work done and thrown away on every
  // single open, including a re-render of every previously fetched email. The
  // finder owns that panel now; these render paths stay for the tab's other
  // callers but are no longer run on open.

  _setupEmailPastePanel();
  screens._updateEmailExtractButtonLabel();

  // Surface anything the Gmail add-on has pushed in as ready-to-edit drafts.
    loadGmailInboxDrafts();
    mountReceiptFinder($('email-panel-gmail'), screens.receiptFinderDependencies()).catch(error => {
      console.error('[receipt-finder] Could not open', error);
      showToast('Could not open saved receipts: ' + error.message, 'err');
    });
  } finally {
    _inOpenEmailReceiptModal = false;
  }
}

function _setupEmailPastePanel() {
  const fileInput = $('email-receipt-files');
  const list = $('email-receipt-files-list');
  const dropzone = $('email-receipt-dropzone');
  const sourceInput = $('email-receipt-source');
  if (fileInput) {
    fileInput.value = '';
    // The picker replaces its own selection; fold what was already chosen back in.
    let before = [];
    fileInput.onclick = () => { before = Array.from(fileInput.files || []); };
    fileInput.onchange = () => {
      const picked = Array.from(fileInput.files || []);
      _setEmailReceiptFiles([...before, ...picked]);
      before = [];
    };
    // Some browsers empty the input when the picker is cancelled.
    fileInput.oncancel = () => {
      if (before.length && !(fileInput.files || []).length) _setEmailReceiptFiles(before);
      before = [];
    };
    _renderEmailReceiptFiles();
  }
  if (list) {
    list.onclick = event => {
      const button = event.target.closest('[data-remove-file]');
      if (!button || !fileInput) return;
      const files = Array.from(fileInput.files || []);
      files.splice(Number(button.dataset.removeFile), 1);
      _setEmailReceiptFiles(files);
      (list.querySelector('[data-remove-file]') || dropzone)?.focus();
    };
  }
  if (dropzone && fileInput) {
    dropzone.ondragover = e => { e.preventDefault(); dropzone.classList.add('is-dragover'); };
    dropzone.ondragleave = () => dropzone.classList.remove('is-dragover');
    dropzone.ondrop = e => {
      e.preventDefault();
      dropzone.classList.remove('is-dragover');
      const dropped = Array.from(e.dataTransfer?.files || []);
      if (dropped.length) _setEmailReceiptFiles([...Array.from(fileInput.files || []), ...dropped]);
    };
  }
  if (sourceInput) {
    sourceInput.oninput = () => { _renderEmailPasteMeta(); screens._updateEmailExtractButtonLabel(); };
    // A screenshot pasted into the text box becomes a receipt file rather than
    // being dropped on the floor.
    sourceInput.onpaste = e => {
      const images = Array.from(e.clipboardData?.files || []).filter(file => /^image\//.test(file.type));
      if (!images.length || !fileInput) return;
      e.preventDefault();
      const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
      const named = images.map((file, i) => new File([file], `pasted-receipt-${stamp}${images.length > 1 ? `-${i + 1}` : ''}.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`, { type: file.type }));
      _setEmailReceiptFiles([...Array.from(fileInput.files || []), ...named]);
      showToast(images.length === 1 ? 'Screenshot added as a receipt file' : `${images.length} screenshots added as receipt files`, 'ok');
    };
  }
  const clear = $('email-receipt-source-clear');
  if (clear && sourceInput) {
    clear.onclick = () => {
      sourceInput.value = '';
      _renderEmailPasteMeta();
      screens._updateEmailExtractButtonLabel();
      sourceInput.focus();
    };
  }
  _renderEmailPasteMeta();
}

export function closeEmailReceiptImportModal() {
  // Closing the modal must actually stop an in-flight extraction — otherwise
  // it keeps hitting Apps Script and Gemini against a hidden, orphaned UI.
  if (mail.readAbort) mail.readAbort.abort();
  stopReceiptFinder();
  const bulkCatBar = $('email-bulk-category-bar');
  if (bulkCatBar) bulkCatBar.style.display = 'none';
  closeM('email-receipt-import-modal');
}
