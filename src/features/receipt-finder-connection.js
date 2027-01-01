// The connection to Gmail and to the reader: signing in, checking both, and what the page says about them.
import { cloud } from '../data/cloud.js';
import { isCloudRoute } from '../lib/cloud-api.js';
import { draw } from '../lib/draw.js';
import { escapeHtml as esc } from '../lib/html.js';
import { createReceiptFinderClient, describeDailySweep } from '../lib/receipt-finder-client.js';
import { active, activeEndpoint, finder, store, tokenLive, usingCloudGmail } from './receipt-finder-state.js';

export const client = createReceiptFinderClient({
  token: () => finder.accessToken,
  useCloud: usingCloudGmail,
  onExpired: () => {
    if (usingCloudGmail()) { finder.cloudGmailEmail = ''; renderConnection(); return; }
    forgetToken().catch(() => {});
  },
});

export function announce(text) {
  const node = finder.host?.querySelector('[data-finder-status]');
  if (node) node.textContent = text;
}

export async function forgetToken() {
  const owner = finder.uid;
  finder.accessToken = ''; finder.tokenExpiresAt = 0;
  renderConnection();
  if (owner) await store.clearToken?.(owner);
}

function connectionLabel() {
  if (usingCloudGmail()) return 'Cloud settings';
  // The address lives in the note underneath. Spelled out on the button it
  // made a banner-width, all-caps label that read as shouting.
  if (!tokenLive()) return finder.state.account ? 'Reconnect Gmail' : 'Connect Gmail';
  return 'Disconnect Gmail';
}

// The header already says when Gmail was last checked. Weeks without a scan
// while Gmail sat disconnected means receipts are piling up unread, so that
// one case is spelled out, with the click that fixes it.
export function staleScanNote() {
  const when = new Date(finder.state.lastScan);
  if (!Number.isFinite(when.getTime()) || tokenLive()) return '';
  const days = Math.floor((Date.now() - when.getTime()) / 86400000);
  return days >= 7 ? `Gmail was last checked ${days} days ago, so newer receipts haven’t been looked at yet. Reconnect Gmail, then check again.` : '';
}

export function renderConnection() {
  const bar = finder.host?.querySelector('[data-conn-bar]');
  if (bar) {
    bar.dataset.state = tokenLive() ? 'on' : finder.state.account ? 'lapsed' : 'off';
    bar.querySelector('[data-conn-title]').textContent = tokenLive()
      ? `Connected to ${finder.state.account}`
      : finder.state.account ? 'Gmail needs a quick reconnect' : 'Gmail is not connected';
  }
  const pill = document.getElementById('email-account-pill');
  if (pill) {
    // Says the same thing as the connection bar below it, never something else.
    pill.textContent = tokenLive() ? `● ${finder.state.account}` : finder.state.account ? '○ Reconnect Gmail' : '○ Gmail not connected';
    pill.className = `pill ${tokenLive() ? 'green' : 'gray'} email-connected-pill`;
    const actionHint = tokenLive()
      ? 'Connected to Gmail. Click to disconnect on this device.'
      : finder.state.account
        ? 'Gmail needs a reconnect. Click to reconnect.'
        : 'Gmail is not connected. Click to connect.';
    pill.title = actionHint;
    pill.setAttribute('aria-label', actionHint);
  }
  const button = finder.host?.querySelector('[data-action="connect"]');
  if (button) {
    button.textContent = connectionLabel();
    button.disabled = finder.busy;
    button.className = tokenLive() ? 'btn sm ink finder-conn-btn' : 'btn sm gold finder-conn-btn';
  }
  const note = finder.host?.querySelector('[data-conn-note]');
  if (note) {
    note.textContent = usingCloudGmail()
      ? `Connected via Firebase Cloud (${finder.cloudGmailEmail}) — no per-device popup needed.`
      : tokenLive()
        ? `Read-only, until ${new Date(finder.tokenExpiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. The app can never send, delete or change mail.`
        : finder.state.account
          ? `Access for ${finder.state.account} has run out. One click reconnects — Google will not ask you to approve it again.`
          : 'Read-only: the app looks through your mail for receipts and can never send, delete or change anything.';
  }
}

export async function refreshCloudGmailStatus() {
  if (!isCloudRoute('gmail') || typeof cloud.readOpsState !== 'function') {
    finder.cloudGmailEmail = '';
    return;
  }
  try {
    const status = await cloud.readOpsState('googleOAuthStatus');
    finder.cloudGmailEmail = status?.connected && status?.email ? String(status.email).toLowerCase() : '';
    if (finder.cloudGmailEmail) {
      finder.state.account = finder.cloudGmailEmail;
      if (/Gmail/.test(finder.state.lastHalt)) finder.state.lastHalt = '';
    }
  } catch {
    finder.cloudGmailEmail = '';
  }
}

export async function restoreToken() {
  if (!active()) return;
  const owner = finder.uid;
  await refreshCloudGmailStatus();
  if (usingCloudGmail() || finder.uid !== owner) return;
  try {
    const saved = await store.loadToken?.(owner);
    if (!saved || finder.uid !== owner) return;
    if (saved.token && saved.expiresAt > Date.now()) {
      finder.accessToken = saved.token; finder.tokenExpiresAt = saved.expiresAt;
      if (saved.account && !finder.state.account) finder.state.account = saved.account;
    } else {
      if (saved.account && !finder.state.account) finder.state.account = saved.account;
      await store.clearToken?.(owner);
    }
  } catch { /* no saved connection is a normal first run, not a failure */ }
}

export function report(error) {
  if (error.name === 'AbortError') return;
  console.error('[receipt-finder]', error);
  announce(error.message || 'Receipt finder failed. Try again.');
  finder.deps.toast(error.message || 'Receipt finder failed', 'err');
}

// What still stands between the publisher and a scan, in the order they have to
// do it. Shown as a numbered card rather than hidden inside a disclosure —
// burying the one required setting is what made the finder look broken.
function gateSteps() {
  const steps = [];
  // A lapsed connection is already explained, with its one-click fix, in the
  // connection bar directly above. Repeating it here as a numbered step made
  // three separate notices say "reconnect" on one screen.
  if (!tokenLive() && !finder.state.account) {
    steps.push({ title: 'Connect Gmail',
      body: 'It looks for receipts and never sends, deletes or changes your mail.', action: 'connect', cta: 'Connect Gmail' });
  }
  if (!activeEndpoint()) {
    steps.push({
      title: isCloudRoute('gmail') ? 'Connect Google in Cloud services' : 'Connect your Google Sheet',
      body: isCloudRoute('gmail')
        ? 'Do this once in Settings › Cloud services.'
        : 'Do this once in Settings › Google Sheet.',
    });
  } else if (finder.serviceProblem && finder.serviceProblem.level !== 'warn') {
    // A saved address that the app cannot read blocks every scan. Telling the
    // publisher to "clear this address" while the field itself sits inside a
    // collapsed disclosure is not an instruction anyone can act on — so the
    // problem, and the button that fixes it, belong here at the top.
    const canFallBack = finder.serviceProblem.fix === 'use-sheets' && finder.state.endpoint && !!finder.deps?.service?.();
    steps.push({ title: finder.serviceProblem.headline,
      body: canFallBack
        ? 'You no longer need a separate script for this. Switch to the Google Sheet script you have already connected and this goes away.'
        : (finder.serviceProblem.steps[0] || 'Try scanning again once this is fixed.'),
      action: canFallBack ? 'use-sheets' : '', cta: 'Use my Google Sheet script' });
  }
  return steps;
}

export function renderGate() {
  const gate = finder.host.querySelector('[data-finder-gate]');
  const steps = gateSteps();
  gate.hidden = steps.length === 0;
  if (!steps.length) { gate.replaceChildren(); return; }
  // gateSteps() never pushes more than two entries, so this never has to
  // spell out a bigger number.
  const count = steps.length === 1 ? 'One quick thing' : 'Two quick things';
  const heading = `${count} before ${finder.state.lastScan ? 'you scan again' : 'your first scan'}`;
  gate.classList.toggle('is-start', steps[0].action === 'connect');
  draw(gate, `<span class="finder-next-num" aria-hidden="true">${steps.length}</span><div class="finder-next-body"><h4 class="finder-gate-hed">${esc(heading)}</h4><ol class="finder-gate-steps">${steps.map(step => `
    <li><strong>${esc(step.title)}</strong><span>${esc(step.body)}</span>
      ${step.action ? `<button type="button" class="btn gold sm" data-action="${esc(step.action)}">${esc(step.cta)}</button>` : ''}</li>`).join('')}</ol></div>`);
}

export function renderDailySweep() {
  const toggle = finder.host.querySelector('[data-daily-toggle]');
  const note = finder.host.querySelector('[data-daily-note]');
  if (!toggle || !note) return;
  const wrap = toggle.closest('.finder-auto');
  // Only offered where the deployment can actually run it — an older script has
  // no trigger to arm, and a dead switch is worse than no switch.
  if (!finder.dailySweep) { if (wrap) wrap.hidden = true; return; }
  if (wrap) wrap.hidden = false;
  toggle.checked = !!finder.dailySweep.enabled;
  toggle.disabled = finder.busy;
  note.textContent = describeDailySweep(finder.dailySweep);
}

// One line on whether the reader is set up, with a coloured dot. A problem the
// app is already working around (a spent script key while the app's own key
// covers it) belongs here, not in a numbered card that blocks the screen.
export function renderHealth() {
  const item = finder.host.querySelector('[data-health-reader]');
  if (!item) return;
  const warn = finder.serviceProblem?.level === 'warn';
  const blocked = finder.serviceProblem && !warn;
  const tone = blocked ? 'bad' : warn ? 'warn' : 'ok';
  const text = blocked ? 'Receipt reader needs setting up — see above'
    : warn ? 'Your Sheet script’s AI key has a problem — the app’s own key is covering it'
      : 'Receipt reader ready';
  draw(item, `<i class="finder-dot is-${tone}" aria-hidden="true"></i><span>${esc(text)}</span>${warn && finder.serviceProblem.steps?.[0] ? `<details class="finder-health-more"><summary>How to fix</summary><p>${esc(finder.serviceProblem.steps[0])}</p></details>` : ''}`);
}
