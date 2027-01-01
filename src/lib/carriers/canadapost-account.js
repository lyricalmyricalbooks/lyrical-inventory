// The Canada Post account: its keys, the live and the practice set, and what is wrong with a key that was typed.

// The modern Developer Portal serves both environments from ONE host. The old
// ct.soa-gw / soa-gw split is gone, so which environment a request lands in is
// decided by the credentials, not the URL. Nothing in this file can tell a
// development key from a production one, which is why sandbox mode is worded as
// a property of the key rather than a promise that nothing will be charged.
export const CANADAPOST_PRODUCTION_URL = 'https://api.canadapost-postescanada.ca';
export const CANADAPOST_SANDBOX_URL = 'https://api.canadapost-postescanada.ca';

// NOTE ON CREDENTIALS
// These are deliberately empty. This app is served as a static bundle from
// GitHub Pages, so anything written here is readable by anyone who opens the
// page source — a shipping credential in this file is a published credential.
// The publisher's own key, secret and customer number are entered once in the
// Tax Centre and read from saved settings; nothing falls back to a built-in
// account. Code that needs credentials asks for them and fails loudly when
// they are absent, rather than quietly shipping on somebody else's account.
export const DEFAULT_CP_API_KEY = '';
export const DEFAULT_CP_API_SECRET = '';
export const DEFAULT_CP_CUSTOMER_NUMBER = '';

// ── TWO CREDENTIAL SETS ───────────────────────────────────────────────────
//
// Canada Post's Developer Portal issues a separate Client ID and Secret for
// sandbox and for production, and both are used against the SAME gateway — the
// key is the only thing that decides which environment a request lands in.
// One shared pair therefore meant switching environments was a retype: paste
// the sandbox key to rehearse, paste the live key to ship, and hope the toggle
// matched whichever was in the box. Holding both lets the Sandbox toggle
// actually select a set instead of only relabelling the screen.
export const CANADAPOST_CREDENTIAL_FIELDS = {
  live: {
    apiKey: 'cpLiveApiKey',
    apiSecret: 'cpLiveApiSecret',
    customerNumber: 'cpLiveCustomerNumber',
    contractId: 'cpLiveContractId',
  },
  test: {
    apiKey: 'cpTestApiKey',
    apiSecret: 'cpTestApiSecret',
    customerNumber: 'cpTestCustomerNumber',
    contractId: 'cpTestContractId',
  },
};

// The single set that existed before. Still read, so a configuration saved by
// an earlier version keeps working untouched until it is migrated.
const CANADAPOST_LEGACY_FIELDS = {
  apiKey: 'cpApiKey',
  apiSecret: 'cpApiSecret',
  customerNumber: 'cpCustomerNumber',
  contractId: 'cpContractId',
};

const asText = (value) => String(value ?? '').trim();

/** Read one named credential set verbatim, with no fallback to the other. */
export function readCanadaPostCredentialSet(settings = {}, mode = 'live') {
  const fields = CANADAPOST_CREDENTIAL_FIELDS[mode] || CANADAPOST_CREDENTIAL_FIELDS.live;
  return {
    apiKey: asText(settings[fields.apiKey]),
    apiSecret: asText(settings[fields.apiSecret]),
    customerNumber: asText(settings[fields.customerNumber]),
    contractId: asText(settings[fields.contractId]),
  };
}

/** True when a set has both halves of a usable credential. */
export function credentialSetIsConfigured(set = {}) {
  return !!(asText(set.apiKey) && asText(set.apiSecret));
}

/**
 * Which credentials a request will actually be sent with.
 *
 * The Sandbox toggle picks the set. When the chosen set is empty but a
 * pre-split configuration exists, those legacy values stand in — they were
 * saved for whichever mode was active at the time, so they belong to the mode
 * asking for them now, and falling back keeps an existing setup working on the
 * first load after this change rather than silently losing its key.
 */
export function resolveCanadaPostCredentials(settings = {}) {
  const isTest = !!settings.cpTestMode;
  const mode = isTest ? 'test' : 'live';
  const chosen = readCanadaPostCredentialSet(settings, mode);
  const legacy = {
    apiKey: asText(settings[CANADAPOST_LEGACY_FIELDS.apiKey]),
    apiSecret: asText(settings[CANADAPOST_LEGACY_FIELDS.apiSecret]),
    customerNumber: asText(settings[CANADAPOST_LEGACY_FIELDS.customerNumber]),
    contractId: asText(settings[CANADAPOST_LEGACY_FIELDS.contractId]),
  };

  const usingLegacy = !credentialSetIsConfigured(chosen) && credentialSetIsConfigured(legacy);
  const active = usingLegacy ? legacy : chosen;

  return {
    ...active,
    mode,
    isTest,
    usingLegacy,
    // Whether the OTHER set is ready, so the screen can say what switching the
    // toggle would do before the toggle is switched.
    liveConfigured: credentialSetIsConfigured(readCanadaPostCredentialSet(settings, 'live')) || (!isTest && usingLegacy),
    testConfigured: credentialSetIsConfigured(readCanadaPostCredentialSet(settings, 'test')) || (isTest && usingLegacy),
  };
}

/**
 * Move a pre-split configuration into the set it belongs to.
 *
 * The old fields were used for whichever mode was active when they were saved,
 * so that is the set they go into — putting a production key in the sandbox
 * boxes would make "sandbox" purchases real, and the reverse would make live
 * shipping fail. Returns which set was written so the card can say so; a
 * publisher who had the toggle wrong can then move it themselves.
 *
 * Mutates `settings` in place and does NOT persist — the next save writes it.
 *
 * @returns {{migrated: boolean, mode: string}}
 */
export function migrateCanadaPostCredentials(settings) {
  if (!settings || typeof settings !== 'object') return { migrated: false, mode: '' };

  const legacyKey = asText(settings[CANADAPOST_LEGACY_FIELDS.apiKey]);
  const legacySecret = asText(settings[CANADAPOST_LEGACY_FIELDS.apiSecret]);
  if (!legacyKey && !legacySecret) return { migrated: false, mode: '' };

  const mode = settings.cpTestMode ? 'test' : 'live';
  const fields = CANADAPOST_CREDENTIAL_FIELDS[mode];

  // Never overwrite a set the publisher has already filled in themselves.
  if (credentialSetIsConfigured(readCanadaPostCredentialSet(settings, mode))) {
    return { migrated: false, mode };
  }

  settings[fields.apiKey] = legacyKey;
  settings[fields.apiSecret] = legacySecret;
  settings[fields.customerNumber] = asText(settings[CANADAPOST_LEGACY_FIELDS.customerNumber]);
  settings[fields.contractId] = asText(settings[CANADAPOST_LEGACY_FIELDS.contractId]);

  // Clear the old fields so there is exactly one place each credential lives.
  for (const legacyField of Object.values(CANADAPOST_LEGACY_FIELDS)) {
    settings[legacyField] = '';
  }

  return { migrated: true, mode };
}

/**
 * Resolve which Canada Post environment a set of settings will actually hit.
 *
 * Both modes now address the same gateway (see the URL constants above), so
 * this deliberately does NOT claim a sandbox shipment is free. It used to, and
 * that was the most expensive sentence in the app: with Sandbox Test Mode on
 * and a production key pasted in, "Nothing is charged and no label is valid for
 * mailing" sat directly above a Buy Label button that charged a real account.
 */
export function resolveCanadaPostEnvironment({ isTest = false } = {}) {
  const sandbox = !!isTest;
  return {
    isTest: sandbox,
    mode: sandbox ? 'sandbox' : 'live',
    baseUrl: sandbox ? CANADAPOST_SANDBOX_URL : CANADAPOST_PRODUCTION_URL,
    hostname: 'api.canadapost-postescanada.ca',
    sharedGateway: true,
    label: sandbox ? 'Sandbox Test Mode' : 'Live Production Mode',
    description: sandbox
      ? 'Canada Post serves test and live from the same address, so your credentials decide which one you get. '
        + 'With a Developer Portal development key nothing is charged; with a production key this buys a real, billable label.'
      : 'Shipments are created against your live Canada Post account, charged to your card on file, and appear in the Online Business Centre.'
  };
}

/**
 * Canada Post customer numbers are 7 to 10 digits (commonly zero-padded to 10).
 */
export function isValidCustomerNumber(customerNumber) {
  const digits = String(customerNumber || '').replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 10;
}

export function normalizeCustomerNumber(customerNumber) {
  return String(customerNumber || '').replace(/\D/g, '').slice(0, 10);
}

/**
 * True when a usable Canada Post key and secret have been configured.
 */
export function hasCanadaPostCredentials({ apiKey = '', apiSecret = '' } = {}) {
  return !!String(apiKey || '').trim() && !!String(apiSecret || '').trim();
}

// Simulation exists to let the shipping screen be laid out and rehearsed without
// a live account. Sandbox mode is the only place it is allowed: outside it, an
// unreachable gateway is reported as the failure it is.
export function isSimulationAllowed({ isTest }) {
  return !!isTest;
}

/**
 * Audit a Canada Post configuration before any money is spent.
 * Returns the resolved environment plus blocking errors and non-blocking warnings,
 * so the publisher can see exactly which account a label will be billed to.
 */
export function validateCanadaPostAccount({
  apiKey = '',
  apiSecret = '',
  customerNumber = '',
  contractId = '',
  isTest = false
} = {}) {
  const env = resolveCanadaPostEnvironment({ isTest });
  const errors = [];
  const warnings = [];

  const key = String(apiKey || '').trim();
  const secret = String(apiSecret || '').trim();
  const custDigits = normalizeCustomerNumber(customerNumber);
  const configured = hasCanadaPostCredentials({ apiKey: key, apiSecret: secret });

  if (!key) errors.push('Canada Post API key is missing. Add it in Tax Centre → Canada Post Direct API.');
  if (!secret) errors.push('Canada Post API secret / password is missing. Add it in Tax Centre → Canada Post Direct API.');
  if (!custDigits) {
    errors.push('Canada Post customer number is missing — labels cannot be attached to your account without it.');
  } else if (!isValidCustomerNumber(custDigits)) {
    errors.push(`Canada Post customer number "${custDigits}" is ${custDigits.length} digits; it must be 7 to 10 digits.`);
  }

  if (env.isTest) {
    warnings.push('Sandbox Test Mode is on, but Canada Post serves test and live from the same address. '
      + 'This is only a test if the key above is a Developer Portal development key — a production key still buys a real label and charges your account.');
  }
  if (contractId && !env.isTest && !custDigits) {
    warnings.push('A contract ID is set without a customer number; contract rates will not be applied.');
  }

  return {
    ok: errors.length === 0,
    environment: env,
    mode: env.mode,
    configured,
    customerNumber: custDigits,
    errors,
    warnings
  };
}

export const CANADAPOST_OAUTH_HOSTS = ['api.canadapost-postescanada.ca'];

export function resolveCanadaPostAuthStrategy(endpoint, { authType = '' } = {}) {
  const explicit = String(authType || '').toLowerCase().trim();
  if (explicit === 'oauth' || explicit === 'basic') return explicit;

  let host = '';
  try {
    host = new URL(String(endpoint || '')).hostname.toLowerCase();
  } catch (_) {
    host = '';
  }
  return CANADAPOST_OAUTH_HOSTS.some(h => host === h || host.endsWith('.' + h)) ? 'oauth' : 'basic';
}

/**
 * Characters that survive .trim() but corrupt a credential.
 *
 * Canada Post keys and passwords are plain ASCII. Copying one out of a PDF,
 * an email or the Developer Program portal can carry along a zero-width
 * space, a soft hyphen or a directional mark — invisible on screen, and
 * sitting inside the string rather than at its edges, so trimming does not
 * touch them. The gateway then sees a password that is not the one shown on
 * screen and answers E002, which reads exactly like a wrong password.
 */
const CP_INVISIBLE_CHARS = /[\u00AD\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g;
const CP_CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/g;

/**
 * Clean one credential and report what had to be removed, so a paste that
 * looked fine but was not can be named instead of guessed at.
 */
export function sanitizeCanadaPostCredential(value) {
  const raw = String(value == null ? '' : value);
  const stripped = raw.replace(CP_INVISIBLE_CHARS, '').replace(CP_CONTROL_CHARS, '');
  const clean = stripped.trim();

  const issues = [];
  if (stripped !== raw) issues.push('invisible');
  if (raw !== raw.trim()) issues.push('padded');
  if (/\s/.test(clean)) issues.push('internal-space');
  if (/[^\x20-\x7E]/.test(clean)) issues.push('non-ascii');

  return { value: clean, raw, issues, changed: clean !== raw };
}

/**
 * Canada Post runs two credential systems, and only one of them works here.
 *
 *  - Developer Program ("Web Services", what this app speaks): the key is
 *    issued as a single string of the form USERNAME:PASSWORD. The half before
 *    the colon is the username, the half after it is the password, and they
 *    are sent as HTTP Basic to soa-gw.canadapost.ca (or ct.soa-gw for the
 *    development key).
 *  - Developer Portal (newer): issues an OAuth 2.0 client ID and client
 *    secret — a single 32-character hex string with no colon — which are
 *    exchanged for a Bearer token and used against
 *    api.canadapost-postescanada.ca. They are NOT accepted by soa-gw under
 *    any authentication scheme.
 *
 * A portal client ID pasted into this card therefore fails with E002 forever,
 * and no toggle on the card can change that. Telling the two apart by shape is
 * the difference between "check your password again" (useless) and "you have
 * the wrong kind of key, here is how to get the right one".
 */
export function classifyCanadaPostKeyKind(apiKey = '') {
  const key = sanitizeCanadaPostCredential(apiKey).value;
  if (!key) return 'unknown';
  if (key.includes(':')) return 'legacy-combined';
  if (/^[0-9a-f]{32}$/i.test(key)) return 'portal-client-id';
  return 'legacy';
}

/**
 * Canada Post shows the Developer Program key as one "USERNAME:PASSWORD"
 * string, so pasting the whole thing into the key box is the natural mistake.
 * Split it rather than failing on it.
 */
export function splitCanadaPostApiKey(apiKey = '', apiSecret = '') {
  const key = sanitizeCanadaPostCredential(apiKey).value;
  const secret = sanitizeCanadaPostCredential(apiSecret).value;
  const idx = key.indexOf(':');
  if (idx <= 0) return { apiKey: key, apiSecret: secret, split: false };
  return {
    apiKey: key.slice(0, idx),
    apiSecret: key.slice(idx + 1) || secret,
    split: true
  };
}

/**
 * Look at a key and password before spending a network round trip on them.
 * Everything here is a shape problem the publisher can see and fix; none of
 * it can tell whether the account itself is valid.
 */
export function inspectCanadaPostCredentials({ apiKey = '', apiSecret = '', customerNumber = '' } = {}) {
  const key = sanitizeCanadaPostCredential(apiKey);
  const secret = sanitizeCanadaPostCredential(apiSecret);
  const findings = [];

  const describe = (label, result) => {
    if (result.issues.includes('invisible')) {
      findings.push(`Your ${label} contains hidden characters that do not show on screen — usually picked up when copying from a PDF or a web page. Retype it by hand, or copy it through a plain text editor.`);
    }
    if (result.issues.includes('internal-space')) {
      findings.push(`Your ${label} has a space inside it. Canada Post keys never contain spaces.`);
    }
    if (result.issues.includes('non-ascii')) {
      findings.push(`Your ${label} contains an unusual character, such as a curly quote or an accented letter. Canada Post keys are plain letters and numbers only.`);
    }
  };
  describe('API key', key);
  describe('API password', secret);

  const kind = classifyCanadaPostKeyKind(key.value);
  if (kind === 'legacy-combined') {
    findings.push('Your API key still has the password joined onto it. Canada Post shows the pair as "key:password" — the part before the colon goes in the key box, the part after it in the password box. (The Diagnose button splits it for you automatically.)');
  }
  if (key.value && secret.value && key.value === secret.value) {
    findings.push('The API key and the API password are identical. They are two different values from the Canada Post Developer Program.');
  }

  const custDigits = normalizeCustomerNumber(customerNumber);
  if (customerNumber && !isValidCustomerNumber(custDigits)) {
    findings.push(`The customer number should be 7 to 10 digits; this one is ${custDigits.length}.`);
  }

  return { apiKey: key, apiSecret: secret, customerNumber: custDigits, keyKind: kind, findings, ok: findings.length === 0 };
}

/** Canada Post's own wording for "these credentials were refused". */
export function isCanadaPostAuthFailure(message) {
  return /E002|AAA Authentication|Authentication Failure|HTTP 401|rejected these credentials/i.test(String(message || ''));
}
