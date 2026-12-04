// Whether a linked bank needs the publisher.
//
// A bank link through Plaid doesn't break with a bang. The bank asks for the
// login again (a changed password, a new security step), or its consent runs
// out after a set time, and from then on "Get new charges" just fails with a
// code like ITEM_LOGIN_REQUIRED. Nothing said so in plain words, and nothing
// offered the one fix: logging in to the bank again through Plaid.
//
// The Sheet script (v63) now reports, per bank, `needsLogin`, `problem` (any
// other Plaid error code) and `consentExpires`. This turns that into what to
// tell the owner. Pure: no network, no DOM.

/** How far ahead to warn that a bank's consent is running out. */
export const CONSENT_WARN_DAYS = 14;

/** How often the background check asks the script about the banks. */
export const BANK_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;
const LOGIN_CODES = /ITEM_LOGIN_REQUIRED|PENDING_EXPIRATION|PENDING_DISCONNECT|OAUTH_CONSENT_EXPIRED|OAUTH_INVALID_TOKEN/;

/** True when an error from the bank link means "log in to the bank again". */
export function bankWantsLogin(error) {
  return LOGIN_CODES.test(String((error && error.message) || error || ''));
}

/**
 * The banks that need the publisher, best first: a bank that wants its login
 * now, then a consent about to run out, then any other problem.
 * Each: { itemId, institution, kind: 'login' | 'expiring' | 'problem', days, code }.
 */
export function banksNeedingYou(items, now = Date.now()) {
  const out = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || !item.itemId) continue;
    const institution = String(item.institution || '').trim() || 'Your bank';
    if (item.needsLogin) { out.push({ itemId: item.itemId, institution, kind: 'login', days: 0, code: '' }); continue; }
    const expires = Date.parse(item.consentExpires || '');
    if (Number.isFinite(expires) && expires - now <= CONSENT_WARN_DAYS * DAY_MS) {
      out.push({ itemId: item.itemId, institution, kind: 'expiring', days: Math.max(0, Math.ceil((expires - now) / DAY_MS)), code: '' });
      continue;
    }
    if (item.problem) out.push({ itemId: item.itemId, institution, kind: 'problem', days: 0, code: String(item.problem) });
  }
  const rank = { login: 0, expiring: 1, problem: 2 };
  return out.sort((a, b) => rank[a.kind] - rank[b.kind] || a.days - b.days);
}

/** One plain sentence about a bank that needs the publisher. */
export function bankNeedText(need) {
  if (!need) return '';
  if (need.kind === 'login') return `${need.institution} wants you to log in again before it sends new charges.`;
  if (need.kind === 'expiring') {
    const when = need.days === 0 ? 'today' : need.days === 1 ? 'tomorrow' : `in ${need.days} days`;
    return `${need.institution}’s permission to share charges runs out ${when}. Renew it so they keep coming in.`;
  }
  return `${need.institution} reported a problem (${need.code}). Try reconnecting it.`;
}

/**
 * The app-wide card for these banks, or null when none needs the publisher.
 * One card for all of them, keyed so the next check updates it.
 */
export function bankHealthAlert(needs) {
  const list = Array.isArray(needs) ? needs : [];
  if (!list.length) return null;
  const first = list[0];
  const more = list.length - 1;
  return {
    id: 'bank-health',
    icon: '⚠',
    tone: first.kind === 'login' ? 'failed' : 'offline',
    title: first.kind === 'expiring' ? `Renew ${first.institution}’s bank link` : `${first.institution} needs you to log in again`,
    detail: `${bankNeedText(first)}${more ? ` ${more} other bank${more === 1 ? '' : 's'} also need${more === 1 ? 's' : ''} a look.` : ''}`,
    actionLabel: 'Open bank check',
    action: 'openBankCheck()',
  };
}
