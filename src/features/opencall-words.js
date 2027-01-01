// The short words the Open Call screen puts on a contributor: where they stand, what is wrong, how long ago.
import { on } from '../lib/actions.js';
import { fmtLongDate } from '../lib/dates.js';
import { escapeHtml, hasHtmlTag } from '../lib/html.js';
import { parseMarkdownToHtml } from '../lib/markdown.js';
import { ocCurrentStage, ocNudgeDue, ocWaitingDays } from '../lib/opencall.js';
import { _isCustomerSuppressed } from './customers.js';

export function ocInitials(name) {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '◦';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

// Template bodies are saved as HTML by the designer, but the built-in defaults
// are plain text — give those line breaks so they don't arrive as one paragraph.
export function ocTemplateBodyHtml_(body) {
  const raw = String(body || '');
  return (hasHtmlTag(raw) || !raw) ? raw : parseMarkdownToHtml(raw);
}

// "3 min ago" / "yesterday" style age for the last-checked line.
export function ocAgo_(iso) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return '';
  const mins = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hour${hrs === 1 ? '' : 's'} ago`;
  const days = Math.round(hrs / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

export function ocPlural_(n, one, many = one + 's') {
  return `${n} ${n === 1 ? one : many}`;
}

// Stage tabs: what each "next step" means in plain words, and whose move it is.
export const OC_TAB_DEFS = [
  { key: '', label: 'Everyone' },
  { key: 'selectionSent', label: 'New', who: 'you', tip: 'Selection email not sent yet' },
  { key: 'creditReceived', label: 'Awaiting credit name', who: 'artist', tip: 'Waiting for the artist to reply with their credit name' },
  { key: 'cmykSent', label: 'Request files', who: 'you', tip: 'Credit name is in — send the files request' },
  { key: 'filesReceived', label: 'Awaiting files', who: 'artist', tip: 'Waiting for the artist to send high-res files' },
  { key: 'preorderSent', label: 'Pre-order email', who: 'you', tip: 'Files are in — send the pre-order email' },
  { key: 'complete', label: 'Done', tip: 'Every stage complete' },
];

export const OC_PROBLEM_LABELS = {
  noEmail: { text: 'No email', tip: 'Add an email address before anything can be sent' },
  bounced: { text: 'Bounced', tip: 'A delivery-failure notice was found for this address. Check it, fix it if needed, then clear the flag.' },
  unsubscribed: { text: 'Unsubscribed', tip: 'This address unsubscribed — the app will not email it until it is re-subscribed' },
  noThread: { text: 'No thread', tip: 'No Gmail conversation is linked — the next email would start a new conversation instead of replying. Import from Gmail or paste the thread id in Edit.' },
};

// What each kind of Gmail finding means, for the review queue and the panel.
export const OC_INBOX_LABELS = { creditReceived: '✍️ Sent their credit name', filesReceived: '📎 Sent high-res files', undeliverable: '⚠ Email bounced (undeliverable)' };

// Which pipeline email this artist is ready for right now (the same gating
// the outbox uses, plus the first selection email).
function ocSendStageFor_(c) {
  if (!c.selectionSent) return 'selectionSent';
  if (c.creditReceived && !c.cmykSent) return 'cmykSent';
  if (c.cmykSent && c.filesReceived && !c.preorderSent) return 'preorderSent';
  return null;
}

// One plain-language line about where this artist is, plus the single most
// useful button for it.
export function ocRowStatus_(c) {
  const stage = ocCurrentStage(c);
  const suppressed = c.email && _isCustomerSuppressed(c.email);
  const waited = ocWaitingDays(c);
  const waitTxt = waited !== null && waited >= 1 ? ` · ${waited} day${waited === 1 ? '' : 's'}` : '';
  const sendLabels = { selectionSent: '✉ Send selection', cmykSent: '✉ Request files', preorderSent: '✉ Send pre-order' };

  if (!c.email) return { text: 'Add an email address to get started', tone: 'alert', cta: `<button type="button" class="btn sm" ${on.click('openOcEditModal', String(c.id))}>✎ Add email</button>` };
  if (c.undeliverable) return { text: 'Last email bounced — check the address', tone: 'alert', cta: `<button type="button" class="btn sm" ${on.click('openOcEditModal', String(c.id))}>✎ Fix email</button>` };
  if (stage === 'complete') return { text: 'All stages complete', tone: 'done', cta: '' };
  if (suppressed) return { text: 'Unsubscribed — emails paused', tone: 'muted', cta: '' };

  const send = ocSendStageFor_(c);
  if (send) {
    const what = { selectionSent: 'Send the selection email', cmykSent: 'Credit name is in — request the files', preorderSent: 'Files are in — send the pre-order email' }[send];
    return { text: `Your move: ${what}${waitTxt}`, tone: 'you', cta: `<button type="button" class="btn sm gold" ${on.click('ocComposeStageEmail', String(c.id), String(send))}>${sendLabels[send]}</button>` };
  }
  const owes = stage === 'creditReceived' ? 'their credit name' : 'their high-res files';
  const nudged = ocDaysAgoLabel_(c.lastNudgedAt);
  if (ocNudgeDue(c)) {
    return { text: `Waiting on ${owes}${waitTxt}${nudged ? ` · reminded ${nudged}` : ''}`, tone: 'warn', cta: `<button type="button" class="btn sm" ${on.click('ocComposeNudge', String(c.id))}>↻ Send reminder</button>` };
  }
  return { text: `Waiting on ${owes}${waitTxt}${nudged ? ` · reminded ${nudged}` : ''}`, tone: 'artist', cta: '' };
}

function ocDaysAgoLabel_(iso) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return '';
  const d = Math.max(0, Math.floor((Date.now() - t) / 86400000));
  return d === 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`;
}

// "Added November 13, 2026". A plain day is read as local, so it never slips to the day before.
export function ocAddedOn_(raw) {
  if (!raw) return '';
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T12:00:00` : raw);
  return `Added ${escapeHtml(isNaN(d.getTime()) ? String(raw) : fmtLongDate(d))}`;
}
