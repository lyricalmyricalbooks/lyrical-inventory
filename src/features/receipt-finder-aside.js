// The emails that held no receipt, the senders that are always or never read, and links to open by hand.
import { draw } from '../lib/draw.js';
import { escapeHtml as esc } from '../lib/html.js';
import { senderSuggestions, spotCheckAccuracy } from '../lib/receipt-signals.js';
import { dismissedCount, finder, gmailLink, senderRules, tokenLive } from './receipt-finder-state.js';

// Emails the finder looked at and set aside as not being receipts — either the
// quick check found no amount in them, or the AI read them and found nothing.
// Either judgement can be wrong, and without a way back a real receipt that was
// wrongly set aside stayed missing for good.
export const SET_ASIDE_SHOWN = 30;
const SET_ASIDE_FOLDED = 5;
export const SET_ASIDE_WHY = {
  'no-amount': 'no price found in it',
  notification: 'looked like a shipping or account notice',
  sender: 'from a sender you chose never to read',
};

const senderOnly = from => String(from || '').replace(/\s*<[^>]*>\s*$/, '').replace(/^"|"$/g, '').trim();

export function setAsideEmails() {
  const prefix = finder.state.account + ':';
  return Object.entries(finder.state.scans)
    .filter(([key, scan]) => scan.done && !scan.error && !scan.count && !scan.cleared && key.startsWith(prefix))
    .map(([key, scan]) => ({ key, subject: scan.subject || '', from: senderOnly(scan.from), date: scan.date || '',
      why: SET_ASIDE_WHY[scan.skipped] || 'read, but no receipt found in it' }));
}

export function renderSetAside() {
  const all = setAsideEmails();
  // The sender lists belong to this pile even before any email is set aside.
  if (!all.length) return renderSenderLists();
  const latest = all.slice(-SET_ASIDE_SHOWN).reverse();
  // Folded to a few rows: a long list of emails that are not receipts is
  // rarely what the publisher came for, so it never fills the page.
  const rows = finder.asideAll ? latest : latest.slice(0, SET_ASIDE_FOLDED);
  const canRetry = !finder.busy && tokenLive();
  const dismissed = dismissedCount();
  // The pile's count includes receipts the publisher dismissed, which are
  // listed under this block. Saying only "24 emails" beside a tile reading 26
  // looked like two emails had gone missing.
  const heading = `${all.length} email${all.length === 1 ? '' : 's'} set aside as not receipts`;
  return `<details class="finder-failures finder-setaside" data-aside ${finder.asideOpen ? 'open' : ''}>
    <summary><span class="finder-failures-sum">${heading}</span>
      <span class="finder-failures-hint">${dismissed ? `plus ${dismissed} receipt${dismissed === 1 ? '' : 's'} you dismissed, below` : finder.asideOpen ? 'Missing one? Read it again' : 'Show them'}</span></summary>
    <div class="finder-setaside-bar">
      <p>${tokenLive() ? 'Missing a receipt? Read that email again. Remove the rest to clear the list.' : 'Reconnect Gmail to read any of these again. You can still open them in Gmail, or remove them from this list.'}</p>
      ${tokenLive() ? '' : '<button type="button" class="btn sm gold" data-action="connect">Reconnect Gmail</button>'}
      <button type="button" class="btn sm" data-aside-clear-all>Clear all ${all.length}</button>
    </div>
    <ul class="finder-failures-list">${rows.map(row => {
      const title = row.subject || 'Subject not saved';
      const day = row.date ? new Date(row.date + 'T12:00:00') : null;
      const when = day && Number.isFinite(day.getTime()) ? day.toLocaleDateString([], { month: 'short', day: 'numeric' }) : '';
      const meta = [row.from, when, row.why].filter(Boolean).join(' · ');
      return `
      <li class="finder-failure">
        <p><strong class="${row.subject ? '' : 'finder-setaside-nosubject'}">${esc(title.slice(0, 120))}</strong><br><span class="finder-setaside-why">${esc(meta)}</span></p>
        <a class="btn sm finder-setaside-open" href="${esc(gmailLink(row.key))}" target="_blank" rel="noopener noreferrer" aria-label="Open in Gmail: ${esc(title.slice(0, 80))}">Open in Gmail</a>
        ${canRetry ? `<button type="button" class="btn sm" data-reread="${esc(row.key)}" aria-label="Read this email again: ${esc(title.slice(0, 80))}">Read again</button>` : ''}
        <button type="button" class="btn sm finder-setaside-x" data-aside-clear="${esc(row.key)}" aria-label="Remove from this list: ${esc(title.slice(0, 80))}" title="Remove from this list">✕</button>
      </li>`;
    }).join('')}</ul>
    <p class="finder-failures-foot">${latest.length > rows.length ? `<button type="button" class="btn sm" data-aside-more>Show all ${latest.length}</button> ` : finder.asideAll && latest.length > SET_ASIDE_FOLDED ? '<button type="button" class="btn sm" data-aside-more>Show fewer</button> ' : ''}${all.length > SET_ASIDE_SHOWN && finder.asideAll ? `Showing the latest ${SET_ASIDE_SHOWN}. ` : ''}Removing an email only takes it off this list. It stays in Gmail and is never read again.</p>
  </details>${renderSenderLists()}${dismissed ? `<h4 class="finder-dismissed-head">${dismissed} receipt${dismissed === 1 ? '' : 's'} you dismissed</h4>` : ''}`;
}

// Senders whose receipts keep being dismissed are offered as "never read",
// and the senders already on that list can be read again.
export function renderSenderLists() {
  const rules = senderRules();
  const offers = senderSuggestions(finder.state.drafts, rules).slice(0, 3);
  const never = rules.never.slice(0, 20);
  if (!offers.length && !never.length) return '';
  return `<div class="finder-senders">
    ${offers.map(row => `<div class="finder-sender-offer"><p>You dismissed ${row.dismissed} receipts from <strong>${esc(row.domain)}</strong> and filed none. Stop reading their emails?</p>
      <button type="button" class="btn sm" data-never="${esc(row.domain)}">Stop reading ${esc(row.domain)}</button></div>`).join('')}
    ${never.length ? `<p class="finder-senders-head">Never read for receipts:</p><ul class="finder-sender-list">${never.map(domain => `<li>${esc(domain)}
      <button type="button" class="btn sm" data-forget-sender="${esc(domain)}" aria-label="Read emails from ${esc(domain)} again">Read again</button></li>`).join('')}</ul>` : ''}
  </div>`;
}

// Emails whose receipt is only a "view your receipt" link, from this device's
// scans and from the hourly check, until marked done.
function linkOnlyRows() {
  const done = new Set(finder.state.linksDone || []);
  const prefix = finder.state.account + ':';
  const rows = Object.entries(finder.state.scans)
    .filter(([key, scan]) => scan.done && scan.receiptLink && key.startsWith(prefix))
    .map(([key, scan]) => ({ id: key.slice(key.lastIndexOf(':') + 1), key, subject: scan.subject || '', from: senderOnly(scan.from), day: scan.date || '', link: scan.receiptLink }));
  for (const row of finder.dailySweep?.linkOnly || []) {
    if (!row?.id || rows.some(r => r.id === row.id) || !/^https:\/\//.test(String(row.link || ''))) continue;
    rows.push({ id: String(row.id), key: `${finder.state.account}:${row.id}`, subject: String(row.subject || ''), from: senderOnly(row.from), day: String(row.day || ''), link: String(row.link) });
  }
  return rows.filter(row => !done.has(row.id)).slice(0, 15);
}

export function renderLinkOnly() {
  const slot = finder.host.querySelector('[data-finder-links]');
  if (!slot) return;
  const rows = finder.state.account ? linkOnlyRows() : [];
  if (!rows.length) { slot.replaceChildren(); return; }
  draw(slot, `<details class="finder-failures finder-links" open>
    <summary><span class="finder-failures-sum">${rows.length === 1 ? 'One receipt needs downloading' : `${rows.length} receipts need downloading`}</span>
      <span class="finder-failures-hint">The link needs you to sign in, so it could not be downloaded for you</span></summary>
    <ul class="finder-failures-list">${rows.map(row => `<li class="finder-failure">
      <p><strong>${esc((row.subject || 'Subject not saved').slice(0, 120))}</strong><br><span class="finder-setaside-why">${esc([row.from, row.day].filter(Boolean).join(' · '))}</span></p>
      <a class="btn sm gold" href="${esc(row.link)}" target="_blank" rel="noopener noreferrer">Open the receipt</a>
      <a class="btn sm" href="${esc(gmailLink(row.key))}" target="_blank" rel="noopener noreferrer">Open email</a>
      <button type="button" class="btn sm" data-link-done="${esc(row.id)}">Done</button></li>`).join('')}</ul>
    <p class="finder-failures-foot">Save the receipt, then add it on the Scan a receipt screen. Press Done to clear it from this list.</p>
  </details>`);
}

export function renderAccuracy() {
  const slot = finder.host.querySelector('[data-health-accuracy]');
  if (!slot) return;
  const score = spotCheckAccuracy(finder.state.drafts);
  slot.hidden = !score.checked;
  slot.textContent = score.checked ? `Reader accuracy: ${score.percent}% right on ${score.checked} spot check${score.checked === 1 ? '' : 's'}` : '';
}
