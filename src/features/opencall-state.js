// The open calls themselves: loading and saving them, the one that is open, and what the screen remembers.
import { screens } from '../core/screens.js';
import { isAuthor } from '../core/session.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { BOOKS } from '../core/store.js';
import { cloud } from '../data/cloud.js';
import { readJson, storageRead, storageSet, writeJson } from '../data/device.js';
import { tellScript } from '../data/sheet-script.js';
import { today } from '../lib/calendar-day.js';
import { callCloud, hasBackend, isCloudRoute } from '../lib/cloud-api.js';
import { $ } from '../lib/dom.js';
import { confirmDialog, promptDialog } from '../lib/modal.js';
import { OC_STAGES, ocPruneQueues } from '../lib/opencall.js';
import { showToast } from '../lib/toast.js';
import { mergeOpenCallData } from '../lib/unread-settings.js';
import { _isCustomerSuppressed } from './customers.js';

/** What the Open Call screen is showing. Every file of the screen reads and changes it here. */
export const call = {
  importOpen: false,
  sortBy: 'dateDesc',
  tmplTab: 'selectionSent',
  // When the bulk sender is opened from ticked rows: only those start checked.
  bulkPreselect: null,
  // ── Screen state ───────────────────────────────────────────────────────────
  // The page is drawn in two layers: renderOpenCall() builds the whole screen
  // (header, to-do strip, queues, settings), renderOcList() redraws only the
  // stage tabs and the contributor list. Search, filters, sorting, selection and
  // expanding a row go through the second, so typing in the search box keeps
  // its focus and an unsaved template draft is never thrown away by a filter.
  addOpen: false,
  // The artist whose details fill the side panel (null = first row shown).
  activeId: null,
  tmplDirty: false,
  data: {
    projects: {},
    activeProjectId: ''
  },
  search: '',
  filterStage: '',
};

export function ocList() {
  const activeProj = call.data.projects[call.data.activeProjectId];
  if (!activeProj) return [];
  if (!Array.isArray(activeProj.contributors)) activeProj.contributors = [];
  return activeProj.contributors;
}

export function ocBlockedForAuthor_() {
  return isAuthor();
}

export function ocEnsureQueues_(proj) {
  if (!proj) return;
  if (!Array.isArray(proj.inbox)) proj.inbox = [];
  if (!proj.inboxDismissed || typeof proj.inboxDismissed !== 'object') proj.inboxDismissed = {};
  if (!Array.isArray(proj.outbox)) proj.outbox = [];
  if (!proj.outboxDismissed || typeof proj.outboxDismissed !== 'object') proj.outboxDismissed = {};
}

export function ocStamp_(c) {
  if (c) c.lastStageAt = new Date().toISOString();
}

export function ocUiOpen_(key, dflt = false) {
  const v = storageRead('lm-oc-ui-' + key);
  return v === null ? dflt : v === 'true';
}

export function ocThreadForStage(c, stageKey) {
  return c.gmailThreadId
    || (stageKey === 'cmykSent' ? c.creditThreadId
      : stageKey === 'preorderSent' ? c.filesThreadId
        : null)
    || null;
}
export const _ocSelected = new Set();
// Unsaved template edits, per template tab, so a full redraw (approving a
// scan result, starring a photo) can't silently discard a half-written email.
export const _ocTmplDrafts = {};

// The email templates the designer edits. The two reminders are replies into
// the artist's thread for when they've gone quiet on a request.
export const OC_TMPL_TABS = [
  { key: 'selectionSent', label: 'Selection' },
  { key: 'cmykSent', label: 'Request files' },
  { key: 'preorderSent', label: 'Pre-order' },
  { key: 'nudgeCredit', label: 'Reminder · credit name' },
  { key: 'nudgeFiles', label: 'Reminder · files' },
];

function ocDefaultTemplates_(title) {
  return {
    selectionSent: {
      subject: `[Selected] Lyricalmyrical Collective Open Call`,
      body: `Hi {{name}},\n\nCongratulations! Your work has been selected from our open call to be featured in our upcoming project. We're thrilled to include you!\n\nWe are now entering the layout phase and require one initial piece of info:\n1. The exact name you want to use in the credit index.\n\nPlease reply to this email to let us know.\n\nWarm regards,\nLyricalmyrical Books`
    },
    cmykSent: {
      subject: `[Files Requested] Lyricalmyrical Open Call - ${title}`,
      body: `Hi {{name}},\n\nWe are now preparing the print-ready files and require your high-resolution artwork.\n\nPlease send us your files (CMYK profile, 300 DPI, with 3mm bleed) as soon as possible.\n\nThank you again!\n\nWarm regards,\nLyricalmyrical Books`
    },
    preorderSent: {
      subject: `[Pre-orders Open] Lyricalmyrical Collective Project - ${title}`,
      body: `Hi {{name}},\n\nWe are thrilled to announce that pre-orders for the collective project are now officially open!\n\nAs selected contributor, you receive a special 50% discount on any number of copies. Use code LMBCOLLECTIVE at checkout:\nhttps://www.lyricalmyricalbooks.com/product/collective-photobook\n\nThank you for being part of this project!\n\nWarm regards,\nLyricalmyrical Books`
    },
    nudgeCredit: {
      subject: `Quick reminder — your credit name for {{project}}`,
      body: `Hi {{name}},\n\nJust a gentle reminder — we still need the exact name you'd like printed in the credit index for {{project}}.\n\nCould you reply to this email with it when you have a moment?\n\nThank you!\n\nWarm regards,\nLyricalmyrical Books`
    },
    nudgeFiles: {
      subject: `Quick reminder — your files for {{project}}`,
      body: `Hi {{name}},\n\nA friendly reminder that we're still waiting on your high-resolution files for {{project}} (CMYK profile, 300 DPI, with 3mm bleed).\n\nIf you've already sent them, please ignore this — otherwise just reply to this email with them attached.\n\nThank you!\n\nWarm regards,\nLyricalmyrical Books`
    },
  };
}

// Fill in any template a project doesn't have yet (older projects predate the
// reminder templates) without touching the ones the owner already edited.
export function ocEnsureTemplates_(proj) {
  if (!proj) return;
  if (!proj.templates || typeof proj.templates !== 'object') proj.templates = {};
  const defaults = ocDefaultTemplates_(proj.title);
  Object.keys(defaults).forEach(k => { if (!proj.templates[k]) proj.templates[k] = defaults[k]; });
}

export function ocActiveProject_() {
  return call.data.projects[call.data.activeProjectId] || null;
}

export function ocEnsureActiveProject_() {
  if (call.data.activeProjectId && call.data.projects[call.data.activeProjectId]) return;
  const keys = Object.keys(call.data.projects);
  if (keys.length > 0) {
    call.data.activeProjectId = keys[0];
  } else {
    call.data.projects['default'] = {
      id: 'default',
      title: 'General Open Call',
      createdAt: today(),
      contributors: []
    };
    call.data.activeProjectId = 'default';
  }
}

export function ocMarkTmplDirty() {
  call.tmplDirty = true;
  const flag = $('oc-tmpl-unsaved');
  if (flag) flag.hidden = false;
}

export function _ocScheduleCache() {
  return readJson('lm-oc-schedule-cache', {});
}

export function _ocScheduleCacheSet(data) {
  const cfg = { enabled: !!data.enabled, minutes: parseInt(data.minutes, 10) || 30, digest: !!data.digest };
  storageSet('lm-oc-schedule-cache', JSON.stringify(cfg));
  return cfg;
}

export async function _ocScheduleRequest(op, extra = {}) {
  if (isCloudRoute('gmail')) {
    const data = await callCloud('gmail', 'ocschedule', { op, ...extra });
    if (data?.error) throw new Error(data.error);
    return data;
  }
  const data = await tellScript(sheetsUrl, 'ocschedule', { op, ...extra });
  if (data.error) throw new Error(data.error);
  return data;
}

export function ocSnapshotContributors_() {
  const out = [];
  Object.values(call.data.projects || {}).forEach(proj => {
    (proj && Array.isArray(proj.contributors) ? proj.contributors : []).forEach(c => {
      if (!c.email) return;
      out.push({
        email: c.email,
        name: c.name || '',
        selectionSent: !!c.selectionSent,
        creditReceived: !!c.creditReceived,
        cmykSent: !!c.cmykSent,
        filesReceived: !!c.filesReceived,
        undeliverable: !!c.undeliverable
      });
    });
  });
  return out;
}

export async function ocPushSnapshot_() {
  if (isCloudRoute('gmail')) {
    const data = await callCloud('gmail', 'syncopencallsnapshot', { contributors: ocSnapshotContributors_() });
    if (data?.error) throw new Error(data.error);
    return data;
  }
  const data = await tellScript(sheetsUrl, 'syncopencallsnapshot', { contributors: ocSnapshotContributors_() });
  if (data.error) throw new Error(data.error);
  return data;
}

let _ocSnapshotTimer = null;

export function ocScheduleSnapshotPush_() {
  if (!hasBackend('gmail', sheetsUrl) || !navigator.onLine || !_ocScheduleCache().enabled) return;
  clearTimeout(_ocSnapshotTimer);
  _ocSnapshotTimer = setTimeout(() => {
    ocPushSnapshot_().catch(e => console.warn('Open call snapshot push failed (next change retries):', e));
  }, 4000);
}

const OPENCALL_KEY = 'lm-opencalls';

// Whether the cloud copy was read this session. Until it has been, a save reads
// it first and merges, so a blank start on a bad connection can't wipe every
// project and contributor saved from another device.
let _ocCloudRead = false;
// True while the data is the blank "General Open Call" made when nothing could
// be read, so an untouched blank project isn't added to the cloud's projects.
let _ocBlankStart = false;

/** Every open call as it stands, for the assistant's steps (agent/steps/open-call-saves.js). */
export function ocNow_() { return call.data; }

/** Keep what was just changed and draw the page again. */
export async function ocKeep_() {
  await _persistOpenCalls();
  screens.renderOpenCall();
}

export async function loadOpenCalls() {
  let data = null;
  try {
    data = await cloud.loadSettings('openCalls', { strict: true });
    _ocCloudRead = true;
  } catch (_) { _ocCloudRead = false; }
  if (!data) { data = readJson(OPENCALL_KEY, null); }
  _ocBlankStart = !(data && typeof data === 'object' && data.projects);
  if (data && typeof data === 'object' && data.projects) {
    call.data = data;
    Object.values(call.data.projects).forEach(proj => {
      if (proj && Array.isArray(proj.contributors)) {
        proj.contributors.forEach(c => {
          if (c.creditName === undefined) c.creditName = '';
          if (c.notes === undefined) c.notes = '';
          // Heal records created by the old CSV-file import, which skipped
          // newContributor(): give them real stage booleans and a photos array
          // so pipeline toggles and photo chips work on them.
          OC_STAGES.forEach(st => { if (typeof c[st.key] !== 'boolean') c[st.key] = !!c[st.key]; });
          if (!Array.isArray(c.photos)) {
            c.photos = c.photo ? String(c.photo).split(/;\s*|,\s*/).map(p => p.trim()).filter(Boolean) : [];
          }
        });
      }
      ocEnsureQueues_(proj);
    });
  } else {
    call.data = {
      projects: {
        'default': {
          id: 'default',
          title: 'General Open Call',
          createdAt: today(),
          contributors: []
        }
      },
      activeProjectId: 'default'
    };
  }
  updateOpenCallBadges();
}

export async function _persistOpenCalls() {
  // Single choke point: whatever changed, queues never keep stale entries
  // (deleted contributors, stages ticked some other way, bounced addresses).
  Object.values(call.data.projects || {}).forEach(proj => {
    if (!proj || !Array.isArray(proj.contributors)) return;
    ocEnsureQueues_(proj);
    const pruned = ocPruneQueues(proj.contributors, proj.inbox, proj.outbox);
    proj.inbox = pruned.inbox;
    proj.outbox = pruned.outbox;
  });
  if (!_ocCloudRead) {
    try {
      const saved = await cloud.loadSettings('openCalls', { strict: true });
      _ocCloudRead = true;
      if (saved && typeof saved === 'object' && saved.projects) {
        const blank = _ocBlankStart && call.data.projects.default;
        if (blank && !(blank.contributors || []).length) {
          delete call.data.projects.default;
          call.data.activeProjectId = '';
        }
        call.data = mergeOpenCallData(saved, call.data);
        screens.renderOpenCall(); // show the projects and contributors the cloud had
      }
      _ocBlankStart = false;
    } catch (_) {
      writeJson(OPENCALL_KEY, call.data);
      showToast('Saved on this device only. Your open calls could not be reached; try again when online.', 'warn', 6000);
      updateOpenCallBadges();
      return;
    }
  }
  await cloud.saveSettings('openCalls', call.data);
  writeJson(OPENCALL_KEY, call.data);
  updateOpenCallBadges();
  ocScheduleSnapshotPush_();
}

// Older builds kept a book's open-call contributors on the book itself. Move
// any still there into their own project. Runs on the books the app has just
// loaded (loadAllBooks), so it costs no reads of its own: it used to re-read
// every book from Firestore on every start, before the books themselves loaded.
export async function migrateLegacyOpenCalls(bookStates = {}, saveBook = async (/** @type {string} */ _bookId) => {}) {
  let migrated = false;
  const promises = Object.keys(BOOKS).map(async (bid) => {
    const book = BOOKS[bid];
    try {
      const stateObj = bookStates[bid];
      if (stateObj && !stateObj._loadFailed && Array.isArray(stateObj.openCall) && stateObj.openCall.length > 0) {
        const projId = 'oc-migrated-' + bid;
        let localMigrated = false;
        if (!call.data.projects[projId]) {
          call.data.projects[projId] = {
            id: projId,
            title: (book.title || bid) + ' Open Call',
            createdAt: today(),
            contributors: stateObj.openCall
          };
          if (call.data.activeProjectId === 'default' && call.data.projects['default'].contributors.length === 0) {
            call.data.activeProjectId = projId;
          }
          localMigrated = true;
        }
        stateObj.openCall = [];
        await saveBook(bid);
        return localMigrated;
      }
    } catch (_) { }
    return false;
  });

  const results = await Promise.allSettled(promises);
  for (const res of results) {
    if (res.status === 'fulfilled' && res.value) {
      migrated = true;
    }
  }

  if (migrated) {
    if (call.data.projects['default'] && call.data.projects['default'].contributors.length === 0 && Object.keys(call.data.projects).length > 1) {
      delete call.data.projects['default'];
    }
    await _persistOpenCalls();
  }
}

export async function ocCreateProject() {
  const title = await promptDialog('What is this open call called?', '', { title: 'New open call', okLabel: 'Create' });
  if (!title || !title.trim()) return;
  const id = 'oc-proj-' + Date.now().toString(36);
  call.data.projects[id] = {
    id: id,
    title: title.trim(),
    createdAt: today(),
    contributors: []
  };
  call.data.activeProjectId = id;
  await _persistOpenCalls();
  screens.renderOpenCall();
  showToast('✓ Project created!');
}

export async function ocRenameProject() {
  const current = call.data.projects[call.data.activeProjectId];
  if (!current) return;
  const title = await promptDialog('What should this open call be called?', current.title, { title: 'Rename open call', okLabel: 'Rename' });
  if (!title || !title.trim() || title.trim() === current.title) return;
  current.title = title.trim();
  await _persistOpenCalls();
  screens.renderOpenCall();
  showToast('✓ Project renamed!');
}

export async function ocDeleteProject() {
  const currentId = call.data.activeProjectId;
  const current = call.data.projects[currentId];
  if (!current) return;
  const ok = await confirmDialog(`Are you sure you want to delete project "${current.title}" and all its contributors?`, { danger: true, okLabel: 'Delete' });
  if (!ok) return;

  delete call.data.projects[currentId];

  const remaining = Object.keys(call.data.projects);
  if (remaining.length === 0) {
    call.data.projects['default'] = {
      id: 'default',
      title: 'General Open Call',
      createdAt: today(),
      contributors: []
    };
    call.data.activeProjectId = 'default';
  } else {
    call.data.activeProjectId = remaining[0];
  }
  await _persistOpenCalls();
  screens.renderOpenCall();
  showToast('Project deleted');
}

export function ocSwitchProject(id) {
  if (!call.data.projects[id]) return;
  call.data.activeProjectId = id;
  // Ticks, the open panel and template drafts all belong to the old project.
  _ocSelected.clear();
  call.activeId = null;
  Object.keys(_ocTmplDrafts).forEach(k => delete _ocTmplDrafts[k]);
  call.tmplDirty = false;
  screens.renderOpenCall();
}

export function updateOpenCallBadges() {
  let count = 0;
  if (call.data && call.data.projects) {
    Object.values(call.data.projects).forEach(proj => {
      if (proj && Array.isArray(proj.contributors)) {
        proj.contributors.forEach(c => {
          if (c.email && !_isCustomerSuppressed(c.email)) {
            if (c.creditReceived && !c.cmykSent) count++;
            else if (c.filesReceived && !c.preorderSent) count++;
          }
        });
      }
      // Scan findings waiting for approval are also "waiting on you".
      if (proj && Array.isArray(proj.inbox)) count += proj.inbox.length;
    });
  }

  const badgeEl = $('oc-nav-badge');
  if (badgeEl) {
    if (count > 0) {
      badgeEl.textContent = count;
      badgeEl.style.display = 'inline-flex';
    } else {
      badgeEl.style.display = 'none';
    }
  }

  const hdrBadgeEl = $('oc-hdr-badge');
  if (hdrBadgeEl) {
    if (count > 0) {
      hdrBadgeEl.textContent = count;
      hdrBadgeEl.style.display = 'inline-flex';
    } else {
      hdrBadgeEl.style.display = 'none';
    }
  }
}
