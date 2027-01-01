/** Moving receipts from the cloud to this computer's folder, and the list of uploads still waiting. */
import { BOOKS, states } from '../core/store.js';
import { costIconHtml } from './bento.js';
import { escapeHtml } from '../lib/html.js';
import { fmt } from '../lib/money.js';
import { closeM, confirmDialog, openM } from '../lib/modal.js';
import { renderTaxCenter } from './taxcentre-door.js';
import {
  cloudReceiptRefs, externalLinkRefs, isExternalLink, isOurCloudReceipt, receiptOwners, receiptRefsOf, toLocalRef,
  writeReceiptRefs,
} from '../lib/receipt-storage.js';
import { describeDestination } from '../lib/receipt-naming.js';
import { on } from '../lib/actions.js';
import { saveReceiptToLocalFile } from './receipt-files.js';
import { loadReceiptFolderHandle, setupReceiptFolder } from './receipt-folder.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { saveState } from '../core/book-saves.js';
import { showToast } from '../lib/toast.js';

/**
 * Every expense the reclaim walks, bound to this app's live data.
 *
 * Reads the in-memory `states` rather than re-fetching each book: writing back
 * through saveState() then merges with whatever else is on screen, instead of
 * racing a stale copy over an edit the owner just made somewhere else.
 */
function cloudReceiptOwners() {
  return receiptOwners(TAX_CENTER.businessExpenses, states, BOOKS);
}

/**
 * Fetch one cloud receipt down into the connected folder and drop the cloud
 * copy. Returns the new `local://` reference, or null if anything went wrong.
 *
 * Order matters and is the whole point: the cloud copy is deleted only once the
 * local write has come back clean (and, with keepCloud, once the caller has
 * saved the expense's new link). A failed fetch (offline, expired URL) leaves
 * the receipt exactly where it was, so a reclaim that runs at a bad moment
 * costs nothing but a retry.
 */
async function reclaimOneReceipt(url, meta, problems = null, { keepCloud = false } = {}) {
  // Record why this one failed rather than collapsing every cause into null.
  // A whole batch failing identically is the signature of a systemic problem —
  // an object that no longer exists, revoked access, a blocked request — and
  // "check your connection" actively misdirects when that happens.
  const note = (stage, detail) => {
    if (problems) problems.push({ url, stage, detail, desc: meta && meta.desc });
    console.warn(`Receipt reclaim failed [${stage}]`, detail, url);
    return null;
  };

  let response;
  try {
    response = await fetch(url);
  } catch (e) {
    // A network-layer rejection: offline, DNS, or the request being blocked
    // before a status ever comes back.
    return note('download', `${e.name || 'Error'}: ${e.message || 'request failed'}`);
  }
  if (!response.ok) {
    const hint = response.status === 404
      ? 'the file is no longer in cloud storage'
      : response.status === 403
        ? 'access denied — the link may have been revoked'
        : 'unexpected response from cloud storage';
    return note('download', `HTTP ${response.status} — ${hint}`);
  }

  try {
    const blob = await response.blob();

    // Firebase download URLs encode the object path, so the last %2F segment is
    // the stored filename; the query string carries the access token.
    const raw = url.split('%2F').pop().split('?')[0];
    let filename = 'receipt';
    try { filename = decodeURIComponent(raw) || 'receipt'; } catch (_) { filename = raw || 'receipt'; }

    const file = new File([blob], filename, { type: blob.type || 'application/octet-stream' });
    // Named and filed from the expense, so what lands on disk reads as
    // "2026/Office Supplies/2026-05-10_Staples_CAD-24.99.jpg" rather than
    // whatever the phone or the email attachment happened to call it.
    const localRef = await saveReceiptToLocalFile(file, '', { ...meta, originalName: filename });
    if (!localRef) {
      return note('save', 'downloaded fine, but could not be written to the folder');
    }

    // Safely on disk — now let go of the cloud copy. A batch caller passes
    // keepCloud and deletes it itself, once the new local link is saved.
    if (!keepCloud) await window._fbDeleteReceipt(url);
    return toLocalRef(localRef);
  } catch (e) {
    return note('save', `${e.name || 'Error'}: ${e.message || 'could not save the file'}`);
  }
}

/**
 * Turn a batch of reclaim failures into something the owner can hand back.
 *
 * Groups by the actual reason, because forty receipts failing the same way is a
 * single problem with one fix, not forty problems.
 */
function summarizeReceiptProblems(problems) {
  const groups = new Map();
  (problems || []).forEach(p => {
    const key = `${p.stage}: ${p.detail}`;
    if (!groups.has(key)) groups.set(key, { reason: key, count: 0, examples: [] });
    const g = groups.get(key);
    g.count++;
    if (g.examples.length < 3) g.examples.push(p.desc || p.url);
  });
  return [...groups.values()].sort((a, b) => b.count - a.count);
}

/** Plain-text diagnostic for the clipboard. */
function formatReceiptDiagnostic(problems, context = {}) {
  const groups = summarizeReceiptProblems(problems);
  const lines = [
    'Lyricalmyrical Inventory — receipt move diagnostic',
    `When: ${new Date().toISOString()}`,
    `Attempted: ${problems.length} receipt${problems.length === 1 ? '' : 's'}`,
  ];
  if (context.folder) lines.push(`Folder: ${context.folder}`);
  lines.push('', 'Reasons:');
  groups.forEach(g => {
    lines.push(`  ${g.count}x  ${g.reason}`);
    g.examples.forEach(e => lines.push(`        e.g. ${e}`));
  });
  return lines.join('\n');
}

/**
 * Walk every receipt currently parked in the cloud back down into the connected
 * folder, deleting each cloud copy as it lands.
 *
 * Runs quietly at startup and loudly from the Tax Centre button. Deliberately
 * sequential: these writes share directory handles and a filename-collision
 * check, and a reclaim is a rare batch of a few dozen files at most — ordering
 * them costs nothing measurable and removes any chance of two writes racing for
 * the same name.
 */
async function reclaimCloudReceipts({ interactive = false } = {}) {
  if (!window.IS_PUBLISHER) {
    if (interactive) showToast('⚠ Only the publisher account files receipts locally', 'warn');
    return { moved: 0, failed: 0 };
  }

  let dirHandle = await loadReceiptFolderHandle();
  if (!dirHandle) {
    if (!interactive) return { moved: 0, failed: 0 };
    if (!('showDirectoryPicker' in window)) {
      showToast('⚠ This browser can\'t save to a local folder — receipts stay in the cloud', 'warn', 5000);
      return { moved: 0, failed: 0 };
    }
    const connect = await confirmDialog(
      'No receipt folder is connected yet. Choose the folder your receipts should live in, and any waiting in the cloud will be moved into it now.',
      { title: 'Move receipts to your folder', okLabel: 'Choose folder…', cancelLabel: 'Cancel' }
    );
    if (!connect) return { moved: 0, failed: 0 };
    dirHandle = await setupReceiptFolder({ reclaim: false });
    if (!dirHandle) return { moved: 0, failed: 0 };
  }

  // A handle restored from IndexedDB comes back without permission after a
  // browser restart, and the grant prompt needs a user gesture — so ask only on
  // the interactive path and let the startup pass wait for a click.
  try {
    let perm = await dirHandle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') {
      if (!interactive) return { moved: 0, failed: 0 };
      perm = await dirHandle.requestPermission({ mode: 'readwrite' });
      if (perm !== 'granted') {
        showToast('⚠ Folder access denied — receipts stay in the cloud for now', 'warn', 5000);
        return { moved: 0, failed: 0 };
      }
    }
  } catch (e) {
    console.error('Receipt folder permission check failed', e);
    if (interactive) showToast('⚠ Could not reach the receipt folder', 'err');
    return { moved: 0, failed: 0 };
  }

  const owners = cloudReceiptOwners().filter(o => cloudReceiptRefs(o.exp).length);
  if (!owners.length) {
    if (interactive) showToast('✓ Nothing waiting — every receipt is already in your folder', 'ok');
    return { moved: 0, failed: 0 };
  }

  const btn = $('tc-reclaim-btn');
  const btnText = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Moving…'; }

  let moved = 0;
  let failed = 0;
  const problems = [];

  for (const { exp, subfolder, scope, bid } of owners) {
    const refs = receiptRefsOf(exp);
    const next = [];
    let changed = false;
    // Book expenses file under their title; Tax Centre ones don't need the
    // extra level, since 'General' would only ever be one folder.
    const meta = {
      date: exp.date,
      desc: exp.desc,
      cat: exp.cat,
      amount: exp.origAmount ?? exp.amount,
      currency: exp.origCurrency || exp.currency,
      book: scope === 'book' ? subfolder : '',
    };

    const cloudToDelete = [];
    for (const ref of refs) {
      // Only our own stored files can be downloaded. An external link — a
      // Shippo label, a vendor's invoice page — belongs to another site, and a
      // browser cannot read its bytes however many times we ask.
      if (!isOurCloudReceipt(ref)) { next.push(ref); continue; }
      const localRef = await reclaimOneReceipt(ref, { ...meta, index: next.length }, problems, { keepCloud: true });
      if (localRef) {
        next.push(localRef);
        cloudToDelete.push(ref);
        changed = true;
        moved++;
      } else {
        // Keep the cloud reference — a receipt that didn't come down is still
        // reachable where it is, and the next reclaim will try again.
        next.push(ref);
        failed++;
      }
    }

    if (!changed) continue;
    const prevFiles = Array.isArray(exp.receiptFiles) ? exp.receiptFiles.slice() : exp.receiptFiles;
    const prevReceipt = exp.receipt;
    const prevCloudAt = exp.receiptCloudAt;
    writeReceiptRefs(exp, next);
    // Once nothing of this expense is left in the cloud, its wait is over and
    // the age stamp would otherwise keep ageing forever.
    if (!cloudReceiptRefs(exp).length) delete exp.receiptCloudAt;

    // Save the new local links BEFORE any cloud copy is deleted. Closing the tab
    // or a failed save mid-batch must never leave a saved expense pointing at a
    // cloud file that is already gone.
    let saved = true;
    try {
      if (scope === 'tax') saved = (await saveTaxCenter()) !== false;
      else await saveState(bid);
    } catch (e) {
      console.error('Receipt reclaim: could not save new links', e);
      saved = false;
    }
    if (!saved) {
      // Put the expense back as it was: the cloud copies are untouched, so the
      // next reclaim can try again. (The local files stay in the folder.)
      if (prevFiles === undefined) delete exp.receiptFiles; else exp.receiptFiles = prevFiles;
      exp.receipt = prevReceipt;
      if (prevCloudAt === undefined) delete exp.receiptCloudAt; else exp.receiptCloudAt = prevCloudAt;
      moved -= cloudToDelete.length;
      failed += cloudToDelete.length;
      problems.push({ url: cloudToDelete[0], stage: 'save', detail: 'could not save the new receipt link, so the cloud copy was kept', desc: exp.desc });
      continue;
    }
    for (const url of cloudToDelete) {
      try { await window._fbDeleteReceipt(url); }
      catch (e) { console.warn('Receipt reclaim: cloud copy not deleted', e, url); }
    }
  }

  if (btn) { btn.disabled = false; btn.textContent = btnText; }

  // Keep the last batch's failures so the Receipts panel can explain them and
  // hand the owner something to paste back.
  _lastReceiptProblems = problems;
  _lastReceiptProblemContext = { folder: dirHandle.name || '' };

  if (moved > 0) {
    renderTaxCenter();
    const where = dirHandle.name ? ` in ${dirHandle.name}` : '';
    showToast(
      failed > 0
        ? `✓ Moved ${moved} receipt${moved === 1 ? '' : 's'}${where} · ${failed} couldn't be moved yet`
        : `✓ Moved ${moved} receipt${moved === 1 ? '' : 's'} into your folder${where} and cleared the cloud copies`,
      failed > 0 ? 'warn' : 'ok',
      5000
    );
  } else if (interactive) {
    // Say the actual reason. The old message blamed the connection for every
    // cause, which sent the owner chasing a problem they did not have.
    const groups = summarizeReceiptProblems(problems);
    const top = groups[0];
    showToast(
      top
        ? `⚠ Could not move ${failed} receipt${failed === 1 ? '' : 's'} — ${top.reason}`
        : `⚠ Could not move ${failed} receipt${failed === 1 ? '' : 's'}`,
      'err',
      7000
    );
  }
  if (interactive) renderReceiptProblemPanel();

  return { moved, failed, problems };
}

// The failures from the most recent move, for the diagnostic panel.
let _lastReceiptProblems = [];
let _lastReceiptProblemContext = {};

/**
 * Explain the last batch of failures, grouped by cause, with a button that puts
 * the detail on the clipboard. This is the instrument that answers "why did all
 * forty fail" without asking a non-technical owner to open devtools.
 */
function renderReceiptProblemPanel() {
  const el = $('tc-receipt-problems');
  if (!el) return;
  if (!_lastReceiptProblems.length) {
    el.style.display = 'none';
    el.innerHTML = '';
    return;
  }
  const groups = summarizeReceiptProblems(_lastReceiptProblems);
  el.innerHTML = `<div class="tc-problem-head">`
    + `<span class="tc-problem-icon">⚠️</span>`
    + `<div><strong>${_lastReceiptProblems.length} receipt${_lastReceiptProblems.length === 1 ? '' : 's'} could not be moved:</strong></div>`
    + `</div>`
    + `<ul class="tc-problem-list">${groups.map(g =>
      `<li><strong>${g.count}×</strong> ${escapeHtml(g.reason)}</li>`).join('')}</ul>`
    + `<div class="tc-problem-action">`
    + `<button class="btn sm" type="button" ${on.click('copyReceiptDiagnostic')}>📋 Copy diagnostic report</button>`
    + `</div>`;
  el.style.display = '';
}

async function copyReceiptDiagnostic() {
  const text = formatReceiptDiagnostic(_lastReceiptProblems, _lastReceiptProblemContext);
  try {
    await navigator.clipboard.writeText(text);
    showToast('✓ Details copied — paste them to whoever is helping you', 'ok', 4000);
  } catch (_) {
    // Clipboard can be blocked; fall back to something selectable.
    const win = window.open('', '_blank');
    if (win) win.document.write(`<pre>${escapeHtml(text)}</pre>`);
    else showToast('⚠ Could not copy — check the browser console for details', 'warn');
  }
}

/** Tax Centre button target — the reclaim, with prompts and a spoken result. */
async function reclaimCloudReceiptsNow() {
  return reclaimCloudReceipts({ interactive: true });
}

/**
 * The receipts currently waiting in the cloud, oldest first, with everything the
 * viewer needs to describe each one.
 */
function cloudReceiptQueue(now = new Date()) {
  const rows = [];
  cloudReceiptOwners().forEach(({ exp, subfolder, scope }) => {
    // Both kinds, labelled — the owner needs to see that a Shippo label is a
    // link to someone else's file, not a receipt we hold.
    const ours = cloudReceiptRefs(exp);
    const links = externalLinkRefs(exp);
    const refs = [...ours, ...links];
    if (!refs.length) return;
    rows.push({
      id: String(exp.id || ''),
      desc: exp.desc || 'Expense',
      cat: exp.cat || 'Uncategorised',
      date: exp.date || '',
      amount: exp.origAmount ?? exp.amount ?? 0,
      currency: exp.origCurrency || exp.currency || 'CAD',
      book: scope === 'book' ? subfolder : '',
      urls: refs,
      waitingDays: receiptWaitingDays(exp, now),
      destination: describeDestination({
        date: exp.date,
        cat: exp.cat,
        book: scope === 'book' ? subfolder : '',
      }),
    });
  });
  return rows.sort((a, b) => b.waitingDays - a.waitingDays);
}

function receiptWaitingDays(exp, now = new Date()) {
  const raw = exp.receiptCloudAt || exp.date || '';
  if (!raw) return 0;
  const d = new Date(raw);
  if (isNaN(d.getTime())) return 0;
  return Math.max(0, Math.floor((now.getTime() - d.getTime()) / 86400000));
}

/**
 * Show every receipt held outside the local folder, and say plainly which kind
 * each one is.
 *
 * The distinction is the point. A file in our own storage can be downloaded and
 * filed. A link to a Shippo label is somebody else's file: openable in a tab,
 * never downloadable, and not proof of payment in any case.
 */
function openCloudReceiptsModal() {
  const rows = cloudReceiptQueue();
  const modal = $('m-cloud-receipts');
  const body = $('cloud-receipts-body');
  const countEl = $('cloud-receipts-count');
  if (!modal || !body) return;

  let ourFiles = 0;
  for (const r of rows) {
    if (!r.urls) continue;
    for (const u of r.urls) {
      if (isOurCloudReceipt(u)) ourFiles++;
    }
  }
  let linked = 0;
  for (const r of rows) {
    if (!r.urls) continue;
    for (const u of r.urls) {
      if (isExternalLink(u)) linked++;
    }
  }

  if (countEl) {
    const bits = [];
    if (ourFiles) bits.push(`${ourFiles} stored file${ourFiles === 1 ? '' : 's'}`);
    if (linked) bits.push(`${linked} link${linked === 1 ? '' : 's'} to files on other websites`);
    countEl.textContent = bits.length ? bits.join(' · ') : 'Nothing stored outside your folder';
  }

  body.innerHTML = rows.length
    ? rows.map(r => {
      const links = r.urls.map((u, i) => {
        const external = isExternalLink(u);
        const label = r.urls.length > 1 ? `Open ${i + 1}` : 'Open';
        return `<a href="${escapeHtml(u)}" target="_blank" rel="noopener" class="cloud-receipt-open">${label}${external ? ' ↗' : ''}</a>`;
      }).join('');

      const allExternal = r.urls.every(isExternalLink);
      const note = allExternal
        ? '<span class="cloud-receipt-external">On another website. You can open it, but it can\'t be moved to your folder.</span>'
        : `Goes into <strong>${escapeHtml(r.destination)}</strong>`;

      return `<div class="cloud-receipt-row${allExternal ? ' is-external' : ''}">
        ${costIconHtml(r.cat)}
        <div class="cloud-receipt-main">
          <div class="cloud-receipt-desc">${escapeHtml(r.desc)}</div>
          <div class="cloud-receipt-meta">${escapeHtml(r.date || 'No date')} · ${escapeHtml(r.cat)}${r.book ? ` · ${escapeHtml(r.book)}` : ''}</div>
          <div class="cloud-receipt-dest">${note}</div>
        </div>
        <strong class="cloud-receipt-amount mono-num">${escapeHtml(fmt(r.amount, r.currency))}</strong>
        <div class="cloud-receipt-side">${links}</div>
      </div>`;
    }).join('')
    : '<div class="cloud-receipt-empty">Every receipt is already filed in your folder.</div>';

  openM('cloud-receipts');
}

function closeCloudReceiptsModal() {
  closeM('cloud-receipts');
}

export {
  closeCloudReceiptsModal, cloudReceiptOwners, cloudReceiptQueue, copyReceiptDiagnostic, formatReceiptDiagnostic,
  openCloudReceiptsModal, receiptWaitingDays, reclaimCloudReceipts, reclaimCloudReceiptsNow, reclaimOneReceipt,
  renderReceiptProblemPanel, summarizeReceiptProblems,
};
