// Reading the replies, and the inbox of changes they suggest.
import { screens } from '../core/screens.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { storageRead } from '../data/device.js';
import { hasBackend } from '../lib/cloud-api.js';
import { $ } from '../lib/dom.js';
import { confirmDialog } from '../lib/modal.js';
import { ocApplyProposal, ocProposalKey, ocProposalsFromScan, ocProposalSummary } from '../lib/opencall.js';
import { showToast } from '../lib/toast.js';
import { ocGmailJob_ } from './opencall-import.js';
import { ocQueueNextStep_ } from './opencall-send.js';
import { _persistOpenCalls, call, ocBlockedForAuthor_, ocEnsureQueues_, ocStamp_ } from './opencall-state.js';

export function ocReadProposalCreditEdit_(p) {
  if (p.type !== 'creditReceived') return;
  const edited = $(`oc-inbox-credit-${p.id}`)?.value;
  if (edited !== undefined) p.creditName = edited.trim();
}

export function ocFlashCard_(cId) {
  const cardEl = $(`oc-card-${cId}`);
  if (cardEl) {
    cardEl.classList.add('flash-green');
    setTimeout(() => cardEl.classList.remove('flash-green'), 2000);
  }
}

export async function ocApproveProposal(pid) {
  if (ocBlockedForAuthor_()) return;
  const proj = call.data.projects[call.data.activeProjectId];
  if (!proj) return;
  ocEnsureQueues_(proj);
  const p = proj.inbox.find(x => x.id === pid);
  if (!p) return;
  const c = proj.contributors.find(x => x.id === p.contributorId);
  proj.inbox = proj.inbox.filter(x => x.id !== pid);
  if (!c) { await _persistOpenCalls(); screens.renderOpenCall(); return; }
  ocReadProposalCreditEdit_(p);
  const summary = ocApplyProposal(c, p);
  ocStamp_(c);
  const queued = ocQueueNextStep_(proj, c);
  await _persistOpenCalls();
  screens.renderOpenCall();
  ocFlashCard_(c.id);
  showToast(`✓ ${c.name || c.email}: ${summary}${queued ? ' · next email queued in “Ready to send”' : ''}`);
}

export async function ocDismissProposal(pid) {
  if (ocBlockedForAuthor_()) return;
  const proj = call.data.projects[call.data.activeProjectId];
  if (!proj) return;
  ocEnsureQueues_(proj);
  const p = proj.inbox.find(x => x.id === pid);
  if (!p) return;
  // Remember the dismissal so the same detection is never re-proposed.
  proj.inboxDismissed[ocProposalKey(p)] = new Date().toISOString();
  proj.inbox = proj.inbox.filter(x => x.id !== pid);
  await _persistOpenCalls();
  screens.renderOpenCall();
  showToast('Dismissed — this detection won’t be proposed again', 'warn');
}

export async function ocApproveAllProposals() {
  if (ocBlockedForAuthor_()) return;
  const proj = call.data.projects[call.data.activeProjectId];
  if (!proj) return;
  ocEnsureQueues_(proj);
  if (!proj.inbox.length) return;
  let applied = 0;
  let queued = 0;
  proj.inbox.forEach(p => {
    const c = proj.contributors.find(x => x.id === p.contributorId);
    if (!c) return;
    ocReadProposalCreditEdit_(p);
    ocApplyProposal(c, p);
    ocStamp_(c);
    applied++;
    queued += ocQueueNextStep_(proj, c);
  });
  proj.inbox = [];
  await _persistOpenCalls();
  screens.renderOpenCall();
  showToast(`✓ Approved ${applied} update${applied === 1 ? '' : 's'}${queued ? ` · ${queued} email${queued === 1 ? '' : 's'} queued in “Ready to send”` : ''}`);
}

/**
 * Look in Gmail for what these contributors answered. What is new goes in the
 * project's Review inbox, never straight onto a contributor: a stage only flips
 * when the owner approves it. Answers the new findings; the caller saves.
 */
export async function ocScanFor_(proj, contributors, daysBack) {
  const data = await ocGmailJob_('scanopencallreplies', {
    daysBack,
    contributors: contributors.map(c => ({
      email: c.email,
      selectionSent: !!c.selectionSent,
      creditReceived: !!c.creditReceived,
      cmykSent: !!c.cmykSent,
      filesReceived: !!c.filesReceived,
      undeliverable: !!c.undeliverable
    }))
  });
  ocEnsureQueues_(proj);
  const proposals = ocProposalsFromScan(data.updates || [], contributors, proj.inbox, proj.inboxDismissed);
  proj.inbox.push(...proposals);
  return proposals;
}

export async function ocScanReplies(options = {}) {
  if (!hasBackend('gmail', sheetsUrl)) {
    if (!options.background) showToast('Connect your Google Sheet first to scan replies', 'warn');
    return;
  }

  const proj = call.data.projects[call.data.activeProjectId];
  if (!proj || !proj.contributors.length) {
    if (!options.background) showToast('No contributors in this project to scan', 'warn');
    return;
  }

  const btn = $('oc-scan-btn');
  const prevText = btn ? btn.textContent : '';
  if (!options.background && btn) {
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>Scanning…';
  }

  const daysBack = parseInt($('oc-scan-days')?.value || storageRead('lm-oc-scan-days') || 120, 10);

  try {
    const proposals = await ocScanFor_(proj, proj.contributors, daysBack);

    // Always update lastScanned timestamp on successful scan
    proj.lastScanned = new Date().toISOString();
    await _persistOpenCalls();
    screens.renderOpenCall();

    if (proposals.length > 0) {
      const n = proposals.length;
      if (options.background) {
        showToast(`📥 Scan found ${n} update${n === 1 ? '' : 's'} — review & approve in Open Call`);
      } else {
        const summaryDetails = proposals.map(p => {
          const c = proj.contributors.find(x => x.id === p.contributorId);
          return `• ${c ? (c.name || c.email) : '?'}: ${ocProposalSummary(p)}`;
        });
        await confirmDialog(
          `Gmail scan found ${n} update${n === 1 ? '' : 's'}.\n\nNothing has been applied yet — approve ${n === 1 ? 'it' : 'them'} in “Review scan results”:\n` +
          summaryDetails.join('\n'),
          { title: 'Scan finished', okLabel: 'Got it', notice: true }
        );
      }
    } else {
      if (!options.background) {
        showToast('Scan complete: no new replies found');
      }
    }
  } catch (e) {
    console.error('Failed to scan open call replies:', e);
    if (!options.background) showToast(`⚠ Scan failed: ${e.message}`, 'err');
  } finally {
    if (!options.background && btn) {
      btn.disabled = false;
      btn.textContent = prevText;
    }
  }
}

export async function ocScanRepliesSingle(cId) {
  if (!hasBackend('gmail', sheetsUrl)) {
    showToast('Connect your Google Sheet first to scan replies', 'warn');
    return;
  }

  const proj = call.data.projects[call.data.activeProjectId];
  if (!proj) return;
  const c = proj.contributors.find(x => x.id === cId);
  if (!c || !c.email) {
    showToast('Contributor email not found', 'warn');
    return;
  }

  const btn = $(`oc-scan-single-${cId}`);
  const prevText = btn ? btn.textContent : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>';
  }

  const daysBack = parseInt($('oc-scan-days')?.value || storageRead('lm-oc-scan-days') || 120, 10);

  try {
    const proposals = await ocScanFor_(proj, [c], daysBack);
    if (proposals.length > 0) {
      await _persistOpenCalls();
      screens.renderOpenCall();
      showToast(`📥 ${c.name || c.email}: ${proposals.map(ocProposalSummary).join(' & ')} — approve in “Review scan results”`);
    } else {
      showToast(`No new replies found for ${c.name || c.email}`);
    }
  } catch (e) {
    console.error('Failed to scan single open call reply:', e);
    showToast(`⚠ Scan failed: ${e.message}`, 'err');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = prevText;
    }
  }
}
