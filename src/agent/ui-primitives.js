// The small pieces the assistant's pages share: badges, before-and-after lists, empty pages.
import { escapeHtml } from '../lib/html.js';

const STATUS_MAP = {
  verified: { tone: 'ok', icon: '✓', label: 'Verified' },
  done: { tone: 'ok', icon: '✓', label: 'Done' },
  ready: { tone: 'info', icon: '•', label: 'Ready' },
  open: { tone: 'info', icon: '•', label: 'Open' },
  pending: { tone: 'muted', icon: '◷', label: 'Pending' },
  waiting: { tone: 'muted', icon: '◷', label: 'Waiting' },
  investigating: { tone: 'muted', icon: '◷', label: 'Investigating' },
  draft: { tone: 'muted', icon: '◷', label: 'Draft' },
  unknown: { tone: 'warn', icon: '!', label: 'Unknown — verify first' },
  degraded: { tone: 'warn', icon: '!', label: 'Degraded' },
  offline: { tone: 'warn', icon: '!', label: 'Offline' },
  postponed: { tone: 'warn', icon: '!', label: 'Postponed' },
  blocked: { tone: 'bad', icon: '×', label: 'Blocked' },
  failed: { tone: 'bad', icon: '×', label: 'Failed' },
  cancelled: { tone: 'bad', icon: '×', label: 'Cancelled' },
};

const TIER_MAP = {
  read: { tone: 'info', icon: '○', label: 'Read-only' },
  draft: { tone: 'muted', icon: '◇', label: 'Draft only' },
  'separate-confirm': { tone: 'warn', icon: '△', label: 'Separate confirmation' },
  locked: { tone: 'bad', icon: '■', label: 'Locked period' },
};

const MONEY_KEY_RE =
  /(amount|total|subtotal|price|cost|fee|tax|gst|pst|hst|freight|balance|payout|discount|paid|owed|revenue|expense|profit|postage|duty|duties|credit|refund|deposit|cash|^shipping$)/i;
const NON_MONEY_SUFFIX_RE = /(Days|Count|Qty|Pct|Percent|Rate|Code|Id|Number|Num)$/i;

function isPlainObject(value) {
  return Object.prototype.toString.call(value) === '[object Object]';
}

function isOmitted(value) {
  return value === undefined || value === null || value === '' || typeof value === 'function' || typeof value === 'symbol';
}

function humanizeKey(key) {
  const spaced = String(key ?? '')
    .replace(/[_.\-/]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
  if (!spaced) return '';
  const lower = spaced.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

function isMoneyKey(rawKey) {
  const leaf = String(rawKey ?? '').split('.').pop() || '';
  return MONEY_KEY_RE.test(leaf) && !NON_MONEY_SUFFIX_RE.test(leaf);
}

function formatNumber(num, rawKey, currency, moneyKeySet = null) {
  if (!Number.isFinite(num)) return '—';
  const leaf = String(rawKey ?? '').split('.').pop() || '';
  const treatAsMoney = moneyKeySet
    ? moneyKeySet.has(rawKey) || moneyKeySet.has(leaf)
    : isMoneyKey(rawKey);
  if (currency && treatAsMoney) {
    const abs = Math.abs(num).toLocaleString('en-CA', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    const sign = num < 0 ? '-' : '';
    const isSymbol = /[$€£¥]$/.test(currency);
    return isSymbol ? `${sign}${currency}${abs}` : `${currency} ${sign}${abs}`;
  }
  return Number.isInteger(num)
    ? num.toLocaleString('en-CA')
    : num.toLocaleString('en-CA', { maximumFractionDigits: 4 });
}

function formatValue(value, rawKey = '', currency = '', moneyKeySet = null) {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return formatNumber(value, rawKey, currency, moneyKeySet);
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value.toISOString().slice(0, 10);
  }
  if (Array.isArray(value)) {
    const parts = value
      .filter((item) => !isOmitted(item))
      .map((item) => formatValue(item, rawKey, currency, moneyKeySet))
      .filter(Boolean);
    return parts.join(', ');
  }
  if (isPlainObject(value)) {
    const pairs = [];
    for (const [k, v] of Object.entries(value)) {
      if (k.startsWith('_') || isOmitted(v)) continue;
      const formatted = formatValue(v, k, currency, moneyKeySet);
      if (!formatted) continue;
      pairs.push(`${humanizeKey(k)}: ${formatted}`);
    }
    return pairs.join(', ');
  }
  return String(value);
}

function flattenFields(obj, { currency = '', moneyKeySet = null } = {}) {
  if (!isPlainObject(obj)) return [];
  const entries = [];

  for (const [key, value] of Object.entries(obj)) {
    if (key.startsWith('_') || isOmitted(value)) continue;
    const label = humanizeKey(key);
    if (!label) continue;

    if (isPlainObject(value)) {
      for (const [subKey, subValue] of Object.entries(value)) {
        if (subKey.startsWith('_') || isOmitted(subValue)) continue;
        const subLabel = humanizeKey(subKey);
        if (!subLabel) continue;
        const fullKey = `${key}.${subKey}`;
        const formatted = formatValue(subValue, fullKey, currency, moneyKeySet);
        if (!formatted) continue;
        entries.push({
          key: fullKey,
          label: `${label} · ${subLabel.toLowerCase()}`,
          value: formatted,
        });
      }
      continue;
    }

    const formatted = formatValue(value, key, currency, moneyKeySet);
    if (!formatted) continue;
    entries.push({ key, label, value: formatted });
  }

  return entries;
}

function formatDuration(durationMs) {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) {
    return '';
  }
  return durationMs < 1000
    ? `${Math.round(durationMs)} ms`
    : `${(durationMs / 1000).toFixed(1)} s`;
}

export function statusBadge(kind, customLabel) {
  const raw = String(kind ?? '').trim();
  const key = raw.toLowerCase();
  const matched = Object.prototype.hasOwnProperty.call(STATUS_MAP, key) ? STATUS_MAP[key] : null;
  const entry = matched || {
    tone: 'warn',
    icon: '!',
    label: raw || 'Unknown — verify first',
  };
  const hasCustom = customLabel !== undefined && customLabel !== null && String(customLabel).trim() !== '';
  const label = hasCustom ? String(customLabel) : entry.label;
  return `<span class="ag-badge ag-badge-${entry.tone}"><span class="ag-badge-icon" aria-hidden="true">${entry.icon}</span><span class="ag-badge-label">${escapeHtml(label)}</span></span>`;
}

export function permissionTierBadge(tier) {
  const raw = String(tier ?? '').trim();
  const key = raw.toLowerCase();
  const matched = Object.prototype.hasOwnProperty.call(TIER_MAP, key) ? TIER_MAP[key] : null;
  const entry = matched || {
    tone: 'warn',
    icon: '!',
    label: raw || 'Unknown tier',
  };
  const tierKey = matched ? key : 'unknown';
  return `<span class="ag-badge ag-badge-${entry.tone} ag-tier ag-tier-${tierKey}" data-tier="${escapeHtml(raw || 'unknown')}"><span class="ag-badge-icon" aria-hidden="true">${entry.icon}</span><span class="ag-badge-label">${escapeHtml(entry.label)}</span></span>`;
}

export function humanizeFields(obj) {
  return flattenFields(obj).map(({ label, value }) => ({ label, value }));
}

export function diffBlockHtml(/** @type {{ before?: any, after?: any, labelMap?: Record<string, any>, currency?: string, moneyKeys?: any }} */ { before, after, labelMap = {}, currency = '', moneyKeys = null } = {}) {
  const safeCurrency = String(currency ?? '').trim();
  const moneyKeySet =
    moneyKeys instanceof Set
      ? moneyKeys
      : Array.isArray(moneyKeys)
        ? new Set(moneyKeys)
        : null;
  const beforeEntries = flattenFields(before, { currency: safeCurrency, moneyKeySet });
  const afterEntries = flattenFields(after, { currency: safeCurrency, moneyKeySet });
  const beforeMap = new Map(beforeEntries.map((item) => [item.key, item]));
  const afterMap = new Map(afterEntries.map((item) => [item.key, item]));

  const keys = [];
  const seen = new Set();
  for (const item of beforeEntries) {
    if (!seen.has(item.key)) {
      seen.add(item.key);
      keys.push(item.key);
    }
  }
  for (const item of afterEntries) {
    if (!seen.has(item.key)) {
      seen.add(item.key);
      keys.push(item.key);
    }
  }

  const rows = [];
  for (const key of keys) {
    const prev = beforeMap.get(key);
    const next = afterMap.get(key);
    if (prev && next && prev.value === next.value) continue;

    const customLabel =
      labelMap && Object.prototype.hasOwnProperty.call(labelMap, key)
        ? labelMap[key]
        : null;
    const label = customLabel || next?.label || prev?.label || humanizeKey(key);

    if (prev && next) {
      rows.push(
        `<div class="ag-diff-row"><span class="ag-diff-label">${escapeHtml(label)}</span><span class="ag-diff-values"><del class="ag-diff-before">${escapeHtml(prev.value)}</del><span class="ag-diff-arrow" aria-hidden="true">→</span><strong class="ag-diff-after">${escapeHtml(next.value)}</strong></span></div>`,
      );
    } else if (next) {
      rows.push(
        `<div class="ag-diff-row is-added"><span class="ag-diff-label">${escapeHtml(label)}</span><span class="ag-diff-values"><strong class="ag-diff-after">${escapeHtml(next.value)}</strong></span></div>`,
      );
    } else if (prev) {
      rows.push(
        `<div class="ag-diff-row is-removed"><span class="ag-diff-label">${escapeHtml(label)}</span><span class="ag-diff-values"><del class="ag-diff-before">${escapeHtml(prev.value)}</del></span></div>`,
      );
    }
  }

  if (!rows.length) {
    return '<div class="ag-diff ag-diff-empty">No field changes</div>';
  }
  return `<div class="ag-diff">${rows.join('')}</div>`;
}

export function stepLedgerHtml(steps = []) {
  const list = Array.isArray(steps) ? steps : [];
  const countLabel = list.length === 1 ? '1 step' : `${list.length} steps`;
  if (!list.length) {
    return `<details class="ag-ledger"><summary>${countLabel}</summary><div class="ag-ledger-empty">No steps recorded yet.</div></details>`;
  }
  const rows = list.map((step) => {
    const dur = formatDuration(step?.durationMs);
    const name = step?.name ? String(step.name) : 'Step';
    const note = step?.note ? String(step.note) : '';
    return `<div class="ag-ledger-row">${statusBadge(step?.status)}<span class="ag-ledger-name">${escapeHtml(name)}</span>${dur ? `<span class="ag-ledger-dur">${escapeHtml(dur)}</span>` : ''}${note ? `<span class="ag-ledger-note">${escapeHtml(note)}</span>` : ''}</div>`;
  });
  return `<details class="ag-ledger"><summary>${countLabel}</summary>${rows.join('')}</details>`;
}

export function emptyStateHtml(title, body, actionHtml = '') {
  const bodyText = body === undefined || body === null ? '' : String(body);
  const actions = actionHtml === undefined || actionHtml === null ? '' : String(actionHtml);
  return `<div class="ag-empty"><strong class="ag-empty-title">${escapeHtml(title)}</strong>${bodyText ? `<p class="ag-empty-body">${escapeHtml(bodyText)}</p>` : ''}${actions ? `<div class="ag-empty-actions">${actions}</div>` : ''}</div>`;
}
