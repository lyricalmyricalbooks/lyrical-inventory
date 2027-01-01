/**
 * What the email receipt screens share while the app is open: the emails found, the ones ticked, and the
 * receipts read from them that still wait for a look. Kept in one object so every one of those files sees
 * the same thing. Nothing here is saved; see readPersistedEmailReceiptDrafts for what survives a reload.
 */
export const mail = {
  drafts: [],
  activeTab: 'gmail',
  found: [],
  searchMeta: null,
  contents: {},
  // Selection lived only in `:checked` DOM nodes, so re-rendering the list (a
  // fresh search, a preset chip) silently wiped it. This is the source of truth;
  // the checkbox `checked` state is just its rendering.
  selectedIds: new Set(),
  // The restored, no-AI Gmail archive path intentionally keeps its search and
  // selection state separate from the AI finder mounted in the first tab.
  archiveFound: [],
  archiveSearchMeta: null,
  archiveSelectedIds: new Set(),
  // Receipts pushed in by the Gmail add-on (Firestore `emailReceiptInbox`).
  inboxItems: [],
  presetIdx: -1,
  archivePresetIdx: -1,
  // Per-message set of attachment indices the user has explicitly UNticked in
  // the preview drawer. The drawer's DOM is destroyed every time it's closed
  // and reopened, so without this store, unticking a fat irrelevant PDF and
  // reopening the drawer silently re-armed it for the Gemini upload.
  excludedAttachments: {},
  // In-flight extraction, so Cancel and closing the modal can actually stop it.
  readAbort: null,
  // Gemini output keyed by Gmail message id — adjusting the selection and
  // re-running no longer re-pays for emails already extracted this session.
  readCache: {},
  // The receipts the last sweep judged complete enough to file in one tap, by
  // their stable ref. Refs rather than the objects themselves, because the draft
  // list is rebuilt when drafts merge and an old reference would file a stale copy.
  sweepReadyRefs: [],
};
