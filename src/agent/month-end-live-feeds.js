// Pure read-only adapters normalizing genuinely present in-memory and cached
// shop records into the schema consumed by `runMonthEndReview()`.
//
// Honesty rules:
//   - Absent or malformed feeds stay `null` so missing-evidence markers remain
//     visible instead of pretending zero records were verified.
//   - FX normalization accepts strictly dated keys (`FROM_TO@YYYY-MM-DD` or
//     explicit `{ date, from, to, rate }` rows) and rejects undated spot rates.
//   - Backups only report `verified: true` when backup metadata records it.

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}/;
const DATED_KEY_RE = /^([A-Za-z]{3})_([A-Za-z]{3})@(\d{4}-\d{2}-\d{2})$/;

function safeJsonParse(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function toIsoDate(value) {
  if (typeof value === 'string' && ISO_DATE_RE.test(value.trim())) {
    return value.trim().slice(0, 10);
  }
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  }
  return '';
}

function normCur(value) {
  const code = String(value || '').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : '';
}

/**
 * Converts cached `loadFxHistory()` maps (`USD_CAD@2026-11-12` -> 1.39) or
 * explicit dated row arrays into `{ date, from, to, rate, source }[]`.
 * Undated spot keys, inverted/malformed pairs, and non-positive rates are dropped.
 */
export function normalizeFxHistoryToRates(fxCache) {
  if (!fxCache || typeof fxCache !== 'object') return [];
  const out = [];
  const seen = new Set();

  const pushRate = (date, from, to, rate, source = 'fx-history-cache') => {
    const d = toIsoDate(date);
    const f = normCur(from);
    const t = normCur(to);
    const r = Number(rate);
    if (!d || !f || !t || f === t || !Number.isFinite(r) || r <= 0) return;
    const key = `${d}:${f}->${t}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ date: d, from: f, to: t, rate: r, source });
  };

  if (Array.isArray(fxCache)) {
    for (const row of fxCache) {
      if (!row || typeof row !== 'object') continue;
      if (row.pair && typeof row.pair === 'string' && row.pair.includes('->')) {
        const [f, t] = row.pair.split('->');
        pushRate(row.date, f, t, row.rate, row.source || 'fx-history-cache');
      } else {
        pushRate(row.date, row.from, row.to, row.rate, row.source || 'fx-history-cache');
      }
    }
    return out;
  }

  for (const [k, v] of Object.entries(fxCache)) {
    const m = DATED_KEY_RE.exec(String(k));
    if (!m) continue;
    pushRate(m[3], m[1], m[2], v, 'fx-history-cache');
  }
  return out;
}

/**
 * Picks the newest backup manifest entry by `createdAt` (or `dayKey`).
 * Never marks a backup verified unless metadata explicitly says so.
 */
export function normalizeLatestBackup(systemBackups) {
  if (!Array.isArray(systemBackups) || !systemBackups.length) return null;
  const valid = systemBackups.filter((b) => b && typeof b === 'object' && (b.id || b.createdAt || b.dayKey));
  if (!valid.length) return null;
  const sorted = [...valid].sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
  const latest = sorted[0];
  const date = toIsoDate(latest.dayKey) || toIsoDate(latest.date) || toIsoDate(latest.createdAt);
  if (!date) return null;
  return {
    latest: {
      id: String(latest.id || `backup-${date}`),
      date,
      verified: Boolean(latest.verified === true || latest.integrityOk === true),
    },
  };
}

/**
 * Normalizes cached Big Cartel orders (`lm-bigcartel-orders-cache`).
 * Returns `null` when absent or malformed so missing-evidence stays honest.
 */
export function normalizeCachedBigCartel(raw) {
  const parsed = typeof raw === 'string' ? safeJsonParse(raw) : raw;
  const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.orders) ? parsed.orders : null;
  if (!list) return null;
  const orders = [];
  for (const o of list) {
    if (!o || typeof o !== 'object') continue;
    const attrs = o.attributes && typeof o.attributes === 'object' ? o.attributes : o;
    const id = String(o.id ?? attrs.number ?? attrs.num ?? '');
    const num = String(attrs.number ?? attrs.num ?? o.num ?? id);
    const date = toIsoDate(attrs.completed_at ?? attrs.created_at ?? attrs.date ?? o.date);
    if (!date || (!id && !num)) continue;
    const currency = normCur(attrs.currency_code ?? attrs.currency ?? o.currency) || 'CAD';
    const totalRaw = attrs.total_price ?? attrs.total ?? o.total;
    const total = totalRaw !== null && totalRaw !== undefined && totalRaw !== '' && Number.isFinite(Number(totalRaw))
      ? Number(totalRaw)
      : null;
    const postageRaw = attrs.postage ?? o.postage;
    const postage =
      postageRaw === null
        ? null
        : postageRaw !== undefined && postageRaw !== '' && Number.isFinite(Number(postageRaw))
          ? Number(postageRaw)
          : undefined;
    orders.push({ id, num, date, currency, total, ...(postage !== undefined ? { postage } : {}) });
  }
  return { orders };
}

/**
 * Normalizes cached Stripe data into `runMonthEndReview`'s itemized shape only
 * when real itemized `charges`/`refunds`/`payouts` exist. Fee-year summary
 * reports alone do not contain monthly charge lines, so this returns `null`
 * rather than faking `charges: []`.
 */
export function normalizeCachedStripe(rawStripe, rawReport = null) {
  const stripeObj = typeof rawStripe === 'string' ? safeJsonParse(rawStripe) : rawStripe;
  if (
    stripeObj &&
    typeof stripeObj === 'object' &&
    !Array.isArray(stripeObj) &&
    (Array.isArray(stripeObj.charges) || Array.isArray(stripeObj.refunds) || Array.isArray(stripeObj.payouts))
  ) {
    return {
      charges: Array.isArray(stripeObj.charges) ? stripeObj.charges : [],
      refunds: Array.isArray(stripeObj.refunds) ? stripeObj.refunds : [],
      payouts: Array.isArray(stripeObj.payouts) ? stripeObj.payouts : [],
    };
  }
  // Report-only caches cannot reconcile monthly itemized Stripe rows.
  void rawReport;
  return null;
}

/**
 * Normalizes cached customer follow-ups only when explicit follow-up records
 * are present. Mailing-list caches without `followUpStatus` stay `null`.
 */
export function normalizeCachedCustomers(rawCustomers) {
  const parsed = typeof rawCustomers === 'string' ? safeJsonParse(rawCustomers) : rawCustomers;
  if (!Array.isArray(parsed)) return null;
  const hasFollowUpSchema = parsed.some(
    (c) => c && typeof c === 'object' && Object.prototype.hasOwnProperty.call(c, 'followUpStatus'),
  );
  if (!hasFollowUpSchema) return null;
  return parsed
    .filter((c) => c && typeof c === 'object')
    .map((c) => ({
      id: String(c.id || c.email || ''),
      email: String(c.email || ''),
      followUpStatus: String(c.followUpStatus || ''),
      note: String(c.note || ''),
    }));
}

/** Counts pending author-submitted sales & expenses separately from manuscript submissions. */
export function countAuthorSubmissionsPending(authorSubmissions) {
  if (!authorSubmissions || typeof authorSubmissions !== 'object') return 0;
  let total = 0;
  for (const subs of Object.values(authorSubmissions)) {
    if (!subs || typeof subs !== 'object') continue;
    total += Object.keys(subs.sales || {}).length;
    total += Object.keys(subs.expenses || {}).length;
  }
  return total;
}

/**
 * Builds the live/cached feeds payload for `loadAndRenderMonthEndPanel()`.
 * Keeps manuscript `submissions` strictly `null` so it never conflates with
 * `window.authorSubmissions` (reported separately as `authorSubmissionsPending`).
 */
export function buildLiveMonthEndFeeds(sources = {}) {
  const backups = normalizeLatestBackup(sources.systemBackups);
  const fxRates = normalizeFxHistoryToRates(sources.fxHistory);
  const bigCartel = normalizeCachedBigCartel(sources.bigCartelOrdersCache);
  const stripe = normalizeCachedStripe(sources.stripeFeed, sources.stripeFeesReport);
  const website =
    sources.websiteFeed && Array.isArray(sources.websiteFeed.orders) ? sources.websiteFeed : null;
  const subscriptions = Array.isArray(sources.subscriptions) ? sources.subscriptions : null;
  const customers = normalizeCachedCustomers(sources.customers);
  const authorSubmissionsPending = countAuthorSubmissionsPending(sources.authorSubmissions);
  const syncConflictCount = Number(sources.syncConflictCount) || 0;

  const bcRaw = typeof sources.bigCartelOrdersCache === 'string'
    ? safeJsonParse(sources.bigCartelOrdersCache)
    : sources.bigCartelOrdersCache;
  const stripeReportParsed = typeof sources.stripeFeesReport === 'string'
    ? safeJsonParse(sources.stripeFeesReport)
    : sources.stripeFeesReport;

  const feedCoverage = [
    {
      feed: 'Backups',
      status: backups?.latest ? (backups.latest.verified ? 'live' : 'cached') : 'unavailable',
      asOf: backups?.latest?.date || '',
      note: backups?.latest && !backups.latest.verified ? 'unverified' : '',
    },
    {
      feed: 'FX history',
      status: fxRates.length ? 'cached' : 'unavailable',
      asOf: fxRates.length ? fxRates.map((r) => r.date).sort().slice(-1)[0] : '',
      note: fxRates.length ? `${fxRates.length} rate${fxRates.length === 1 ? '' : 's'}` : '',
    },
    {
      feed: 'Big Cartel',
      status: bigCartel ? 'cached' : 'unavailable',
      asOf: toIsoDate(bcRaw?.fetchedAt || bcRaw?.updatedAt || ''),
      note: bigCartel ? `${bigCartel.orders.length} order${bigCartel.orders.length === 1 ? '' : 's'}` : '',
    },
    {
      feed: 'Stripe',
      status: stripe ? 'cached' : 'unavailable',
      asOf: '',
      note: !stripe && stripeReportParsed?.years?.length ? 'annual fee report only' : '',
    },
    {
      feed: 'Website',
      status: website ? 'cached' : 'unavailable',
      asOf: '',
      note: '',
    },
    {
      feed: 'Subscriptions',
      status: subscriptions ? 'cached' : 'unavailable',
      asOf: '',
      note: '',
    },
    {
      feed: 'Customers',
      status: customers ? 'cached' : 'unavailable',
      asOf: '',
      note: '',
    },
    {
      feed: 'Manuscript submissions',
      status: 'unavailable',
      asOf: '',
      note: '',
    },
  ];

  return {
    backups,
    fxRates,
    bigCartel,
    stripe,
    website,
    subscriptions,
    customers,
    submissions: null,
    authorSubmissionsPending,
    syncConflictCount,
    feedCoverage,
  };
}
