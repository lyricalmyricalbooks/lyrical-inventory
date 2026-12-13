// Enterprise priority bank rules engine (pure, dependency-free).
// Supports legacy single-keyword rules ({ id, match, as, cat, auto }) as well
// as multi-condition AND/OR rules with priority ordering, payee/memo overrides,
// default Book assignment, and percentage auto-split templates.

import { toCents, fromCents } from './cents.js';
import { normalizeRuleText, ruleMatches, RULE_MIN_LENGTH } from './expense-rules.js';
import { prettyShop } from './bank-names.js';
import { accountOf } from './bank-combine.js';

export const BANK_RULE_FIELDS = [
  { id: 'description', label: 'Bank text / description' },
  { id: 'shop', label: 'Payee / merchant name' },
  { id: 'amount', label: 'Amount (absolute)' },
  { id: 'account', label: 'Account name / last 4' },
  { id: 'direction', label: 'Money direction' },
  { id: 'plaidCategory', label: 'Bank category hint' },
];

export const BANK_RULE_TEXT_OPS = [
  { id: 'contains', label: 'contains' },
  { id: 'word', label: 'has whole word' },
  { id: 'equals', label: 'equals' },
  { id: 'startsWith', label: 'starts with' },
  { id: 'regex', label: 'matches pattern (regex)' },
];

export const BANK_RULE_AMOUNT_OPS = [
  { id: 'equals', label: 'equals' },
  { id: 'gt', label: 'greater than' },
  { id: 'gte', label: 'at least' },
  { id: 'lt', label: 'less than' },
  { id: 'lte', label: 'at most' },
  { id: 'between', label: 'between' },
];

const VALID_FIELDS = new Set(BANK_RULE_FIELDS.map(f => f.id));
const VALID_OPS = new Set([
  ...BANK_RULE_TEXT_OPS.map(o => o.id),
  ...BANK_RULE_AMOUNT_OPS.map(o => o.id),
  'is',
]);

function normalizeRuleAs(rawAs) {
  const val = String(rawAs || '').trim();
  if (!val || val === 'expense') return 'business';
  return val;
}

/**
 * Determine whether a bank line is money out ('out') or money in ('in').
 * Bank feeds store charges as positive numbers and deposits/refunds as negative.
 * @param {any} line
 * @returns {'in' | 'out'}
 */
export function bankLineDirection(line) {
  if (!line || typeof line !== 'object') return 'out';
  if (line.direction === 'in' || line.kind === 'deposit') return 'in';
  if (line.direction === 'out' || line.kind === 'charge') return 'out';
  return Number(line.amount) < 0 ? 'in' : 'out';
}

/**
 * Build a safe RegExp from user rule text without crashing or ReDoS risk.
 * @param {string} pattern
 * @returns {RegExp | null}
 */
function compileSafeRegex(pattern) {
  const raw = String(pattern || '').trim();
  if (!raw || raw.length > 120) return null;
  if (/(\([^)]*[+*?][^)]*\))[+*{]/.test(raw)) return null;
  try {
    return new RegExp(raw, 'i');
  } catch (_) {
    return null;
  }
}

/**
 * Normalize a single rule condition row. Returns null when invalid/empty.
 * @param {any} cond
 * @returns {{ field: string, op: string, value: string|number, value2?: string|number } | null}
 */
export function normalizeCondition(cond) {
  if (!cond || typeof cond !== 'object') return null;
  const field = VALID_FIELDS.has(String(cond.field)) ? String(cond.field) : 'description';
  const defaultOp = field === 'amount' ? 'equals' : field === 'direction' ? 'is' : 'contains';
  const op = VALID_OPS.has(String(cond.op)) ? String(cond.op) : defaultOp;

  if (field === 'amount') {
    const n1 = Number(cond.value);
    if (!Number.isFinite(n1) || n1 < 0) return null;
    if (op === 'between') {
      const n2 = Number(cond.value2);
      if (!Number.isFinite(n2) || n2 < 0) return null;
      return { field, op, value: n1, value2: n2 };
    }
    return { field, op, value: n1 };
  }

  if (field === 'direction') {
    const dir = String(cond.value || '').toLowerCase() === 'in' ? 'in' : 'out';
    return { field: 'direction', op: 'is', value: dir };
  }

  const text = String(cond.value ?? '').trim();
  if (!text) return null;
  if (op === 'word' && normalizeRuleText(text).length < RULE_MIN_LENGTH) return null;
  if (op === 'regex' && !compileSafeRegex(text)) return null;
  return { field, op, value: text };
}

/**
 * Normalize an auto-split template row.
 * @param {any[]} rows
 * @returns {Array<{ pct: number, cat: string, bookId: string, tripId: string, memo: string }>}
 */
export function cleanSplitTemplate(rows) {
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const pct = Number(r.pct);
    if (!Number.isFinite(pct) || pct <= 0 || pct > 100) continue;
    const cat = typeof r.cat === 'string' ? r.cat.trim() : '';
    const bookId = typeof r.bookId === 'string' ? r.bookId.trim() : '';
    if (!cat && !bookId) continue;
    out.push({
      pct: Math.round(pct * 100) / 100,
      cat,
      bookId,
      tripId: typeof r.tripId === 'string' ? r.tripId.trim() : '',
      memo: typeof r.memo === 'string' ? r.memo.trim() : '',
    });
  }
  return out;
}

/**
 * True when rule uses multi-condition / priority / template enterprise shape.
 * @param {any} rule
 * @returns {boolean}
 */
export function isEnterpriseBankRule(rule) {
  if (!rule || typeof rule !== 'object') return false;
  return (Array.isArray(rule.conditions) && rule.conditions.length > 0)
    || Number.isFinite(Number(rule.priority))
    || (Array.isArray(rule.splitTemplate) && rule.splitTemplate.length > 0)
    || rule.enabled === false
    || Boolean(rule.name || rule.payee || rule.memo || rule.bookId || rule.direction);
}

/**
 * Clean a rules array preserving both legacy single-match rules and enterprise
 * multi-condition rules. Never throws.
 * @param {any} rules
 * @returns {any[]}
 */
export function cleanEnterpriseRules(rules) {
  if (!Array.isArray(rules)) return [];
  return rules
    .map(r => {
      if (!r || typeof r !== 'object' || r.id == null || r.removed) return null;
      const match = typeof r.match === 'string' ? r.match.trim().replace(/\s+/g, ' ') : '';
      const conditions = Array.isArray(r.conditions)
        ? r.conditions.map(normalizeCondition).filter(Boolean)
        : [];
      const hasLegacyMatch = normalizeRuleText(match).length >= RULE_MIN_LENGTH;
      if (!hasLegacyMatch && !conditions.length) return null;

      const splitTemplate = cleanSplitTemplate(r.splitTemplate);
      const rawAs = typeof r.as === 'string' ? r.as.trim() : '';
      if (!rawAs && !splitTemplate.length) return null;

      return {
        ...r,
        id: String(r.id),
        match,
        conditions,
        splitTemplate,
        logic: r.logic === 'any' ? 'any' : 'all',
        enabled: r.enabled !== false,
        as: normalizeRuleAs(rawAs || 'business'),
        cat: typeof r.cat === 'string' ? r.cat.trim() : '',
      };
    })
    .filter(Boolean);
}

/**
 * Sort rules in deterministic execution priority order:
 * explicit ascending numeric `priority` first, preserving array order on ties.
 * @param {any[]} rules
 * @returns {any[]}
 */
export function orderedBankRules(rules) {
  const cleaned = cleanEnterpriseRules(rules);
  return cleaned
    .map((rule, index) => ({
      rule,
      index,
      prio: Number.isFinite(Number(rule.priority)) ? Number(rule.priority) : Number.MAX_SAFE_INTEGER,
    }))
    .sort((a, b) => (a.prio - b.prio) || (a.index - b.index))
    .map(entry => entry.rule);
}

/**
 * Extract the text/field value from a bank line for condition evaluation.
 * @param {any} line
 * @param {string} field
 * @returns {string}
 */
function lineTextField(line, field) {
  if (!line || typeof line !== 'object') return '';
  switch (field) {
    case 'shop':
      return [prettyShop(line.description), line.shop, line.merchant, line.payee, line.description].filter(Boolean).join(' ');
    case 'description':
      return [line.description, line.bankText, line.rawName, line.name, line.shop].filter(Boolean).join(' ');
    case 'account':
      return [accountOf(line).name, line.account, line.accountName, line.institution, line.last4, line.source].filter(Boolean).join(' ');
    case 'plaidCategory': {
      const cats = Array.isArray(line.categories) ? line.categories : [];
      return [line.kind, line.kindDetail, line.plaidCategory, line.categoryHint, ...cats].filter(Boolean).join(' ');
    }
    default:
      return String(line[field] || '');
  }
}

/**
 * Evaluate one condition against a bank line.
 * @param {{ field: string, op: string, value: string|number, value2?: string|number }} cond
 * @param {any} line
 * @returns {boolean}
 */
export function matchRuleCondition(cond, line) {
  if (!cond || !line) return false;

  if (cond.field === 'direction') {
    return bankLineDirection(line) === (cond.value === 'in' ? 'in' : 'out');
  }

  if (cond.field === 'amount') {
    const absCents = Math.abs(toCents(line.amount));
    const v1 = toCents(cond.value);
    if (cond.op === 'equals') return absCents === v1;
    if (cond.op === 'gt') return absCents > v1;
    if (cond.op === 'gte') return absCents >= v1;
    if (cond.op === 'lt') return absCents < v1;
    if (cond.op === 'lte') return absCents <= v1;
    if (cond.op === 'between') {
      const v2 = toCents(cond.value2);
      const lo = Math.min(v1, v2);
      const hi = Math.max(v1, v2);
      return absCents >= lo && absCents <= hi;
    }
    return false;
  }

  const hay = lineTextField(line, cond.field);
  if (!hay) return false;
  const rawNeedle = String(cond.value ?? '').trim();
  if (!rawNeedle) return false;

  if (cond.op === 'word') {
    return ruleMatches({ match: rawNeedle }, hay);
  }
  if (cond.op === 'regex') {
    const rx = compileSafeRegex(rawNeedle);
    return rx ? rx.test(hay) : false;
  }

  const normHay = normalizeRuleText(hay);
  const normNeedle = normalizeRuleText(rawNeedle);
  const lowerHay = hay.toLowerCase();
  const lowerNeedle = rawNeedle.toLowerCase();

  if (cond.op === 'equals') {
    return (normNeedle && normHay === normNeedle) || lowerHay.trim() === lowerNeedle;
  }
  if (cond.op === 'startsWith') {
    return (normNeedle && normHay.startsWith(normNeedle)) || lowerHay.trimStart().startsWith(lowerNeedle);
  }
  return (normNeedle && normHay.includes(normNeedle)) || lowerHay.includes(lowerNeedle);
}

/**
 * Evaluate whether a single rule (legacy OR multi-condition) matches a bank line.
 * @param {any} rule
 * @param {any} line
 * @param {{ direction?: 'in' | 'out' | 'both' }} [opts]
 * @returns {boolean}
 */
export function matchesBankRule(rule, line, opts = {}) {
  if (!rule || rule.enabled === false || rule.removed || !line) return false;

  const lineDir = bankLineDirection(line);
  const ruleDir = rule.direction || opts.direction || 'both';
  if (ruleDir !== 'both' && ruleDir !== lineDir) return false;

  const conditions = Array.isArray(rule.conditions) ? rule.conditions.map(normalizeCondition).filter(Boolean) : [];
  if (conditions.length > 0) {
    if (rule.logic === 'any') {
      return conditions.some(c => matchRuleCondition(c, line));
    }
    return conditions.every(c => matchRuleCondition(c, line));
  }

  if (normalizeRuleText(rule.match).length < RULE_MIN_LENGTH) return false;
  return ruleMatches(rule, lineTextField(line, 'shop'))
    || ruleMatches(rule, lineTextField(line, 'description'));
}

/**
 * Find the highest-priority matching rule for a bank line.
 * @param {any[]} rules
 * @param {any} line
 * @param {{ direction?: 'in' | 'out' | 'both' }} [opts]
 * @returns {any | null}
 */
export function findMatchingBankRule(rules, line, opts = {}) {
  if (!line) return null;
  const lineDir = opts.direction || bankLineDirection(line);
  for (const rule of orderedBankRules(rules)) {
    const rDir = rule.direction || 'both';
    if (rDir !== 'both' && rDir !== lineDir) continue;
    if (matchesBankRule(rule, line, { direction: rDir })) {
      return rule;
    }
  }
  return null;
}

/**
 * Allocate an amount across percentage split rows using exact integer-cent math.
 * @param {number} totalAmount
 * @param {Array<{ pct: number, cat?: string, bookId?: string, tripId?: string, memo?: string }>} splitTemplate
 * @returns {{ rows: Array<{ cat: string, bookId: string, tripId: string, memo: string, pct: number, amount: number, cents: number }>, totalCents: number, totalPct: number }}
 */
export function computeRuleSplit(totalAmount, splitTemplate) {
  const cleaned = cleanSplitTemplate(splitTemplate);
  const totalCents = Math.abs(toCents(totalAmount));
  if (!cleaned.length || totalCents <= 0) {
    return { rows: [], totalCents, totalPct: 0 };
  }

  const totalPct = Math.round(cleaned.reduce((s, r) => s + r.pct, 0) * 100) / 100;
  const denom = Math.abs(totalPct - 100) <= 0.05 ? 100 : (totalPct > 0 ? totalPct : 100);
  const rows = [];
  let allocated = 0;

  for (let i = 0; i < cleaned.length; i++) {
    const tpl = cleaned[i];
    const isLast = i === cleaned.length - 1;
    const rowCents = isLast
      ? Math.max(0, totalCents - allocated)
      : Math.round((totalCents * tpl.pct) / denom);
    allocated += isLast ? Math.max(0, totalCents - allocated) : rowCents;
    rows.push({
      cat: tpl.cat,
      bookId: tpl.bookId,
      tripId: tpl.tripId,
      memo: tpl.memo,
      pct: tpl.pct,
      cents: rowCents,
      amount: fromCents(rowCents),
    });
  }

  return { rows, totalCents, totalPct };
}

/**
 * Preview which bank lines a draft rule would match ("Test rule").
 * @param {any} ruleInput
 * @param {any[]} lines
 * @param {{ limit?: number, copyIds?: Set<string> | null }} [opts]
 * @returns {{ matchCount: number, totalAmount: number, sampleLines: any[] }}
 */
export function previewBankRule(ruleInput, lines, { limit = 25, copyIds = null } = {}) {
  const cleanedList = cleanEnterpriseRules([{ ...ruleInput, id: ruleInput?.id || '__preview__', removed: false }]);
  const rule = cleanedList[0];
  if (!rule) return { matchCount: 0, totalAmount: 0, sampleLines: [] };

  let matchCount = 0;
  let totalCents = 0;
  const sampleLines = [];

  for (const line of lines || []) {
    if (!line || line.isCopy || (copyIds instanceof Set && copyIds.has(line.id))) continue;
    if (!matchesBankRule({ ...rule, enabled: true }, line)) continue;
    matchCount++;
    totalCents += Math.abs(toCents(line.amount));
    if (sampleLines.length < limit) {
      sampleLines.push(line);
    }
  }

  return {
    matchCount,
    totalAmount: fromCents(totalCents),
    sampleLines,
  };
}

/**
 * Create or update an enterprise rule cleanly.
 * @param {any[]} rules
 * @param {any} input
 * @param {{ id?: string, at?: number }} [opts]
 * @returns {{ rules: any[], rule?: any, error?: string }}
 */
export function addAdvancedBankRule(rules, input, { id, at } = {}) {
  const removedTombstones = (Array.isArray(rules) ? rules : []).filter(r => r && r.removed);
  const base = orderedBankRules(rules);
  const existingIdx = input?.id ? base.findIndex(r => r.id === String(input.id)) : -1;

  const conditions = Array.isArray(input?.conditions)
    ? input.conditions.map(normalizeCondition).filter(Boolean)
    : [];
  const match = String(input?.match ?? '').trim().replace(/\s+/g, ' ');
  const hasMatch = normalizeRuleText(match).length >= RULE_MIN_LENGTH;

  if (!conditions.length && !hasMatch) {
    return { rules: [...base, ...removedTombstones], error: 'Add at least one rule condition or a shop keyword (2+ letters).' };
  }

  const splitTemplate = cleanSplitTemplate(input?.splitTemplate);
  if (Array.isArray(input?.splitTemplate) && input.splitTemplate.length > 0) {
    if (!splitTemplate.length) {
      return { rules: [...base, ...removedTombstones], error: 'Add valid percentages and categories or books for the split.' };
    }
    const pctSum = splitTemplate.reduce((s, r) => s + r.pct, 0);
    if (Math.abs(pctSum - 100) > 0.05) {
      return { rules: [...base, ...removedTombstones], error: `Split percentages must add up to 100% (currently ${pctSum.toFixed(1)}%).` };
    }
  }

  const as = normalizeRuleAs(input?.as || 'business');
  if (!as) {
    return { rules: [...base, ...removedTombstones], error: 'Choose what matching transactions should do.' };
  }

  const nowTs = Number.isFinite(Number(at)) ? Number(at) : Date.now();
  const ruleId = String(input?.id || id || `r${nowTs.toString(36)}`);
  const maxPrio = base.reduce((m, r, idx) => Math.max(m, Number.isFinite(Number(r.priority)) ? Number(r.priority) : idx + 1), 0);

  const rule = {
    id: ruleId,
    name: String(input?.name || '').trim() || (hasMatch ? match : conditions.map(c => `${c.field} ${c.op} ${c.value}`).join(' + ')),
    match: hasMatch ? match : (conditions.find(c => c.field === 'shop' || c.field === 'description')?.value ? String(conditions.find(c => c.field === 'shop' || c.field === 'description').value) : ''),
    conditions,
    logic: input?.logic === 'any' ? 'any' : 'all',
    direction: input?.direction === 'in' || input?.direction === 'out' || input?.direction === 'both' ? input.direction : 'out',
    as,
    cat: String(input?.cat || '').trim(),
    bookId: String(input?.bookId || '').trim(),
    payee: String(input?.payee || '').trim(),
    memo: String(input?.memo || '').trim(),
    auto: Boolean(input?.auto),
    enabled: input?.enabled !== false,
    removed: false,
    splitTemplate,
    priority: Number.isFinite(Number(input?.priority))
      ? Number(input.priority)
      : (existingIdx >= 0 && Number.isFinite(Number(base[existingIdx].priority))
        ? Number(base[existingIdx].priority)
        : maxPrio + 1),
    at: nowTs,
  };

  const next = existingIdx >= 0
    ? base.map((r, i) => (i === existingIdx ? rule : r))
    : [...base, rule];

  return { rules: [...renumberPriorities(next), ...removedTombstones.filter(t => String(t.id) !== ruleId)], rule };
}

/**
 * Reorder a rule by moving it up (-1) or down (+1) in priority.
 * @param {any[]} rules
 * @param {string} id
 * @param {number} delta
 * @returns {any[]}
 */
export function moveBankRule(rules, id, delta) {
  const ordered = orderedBankRules(rules);
  const idx = ordered.findIndex(r => r.id === String(id));
  if (idx < 0) return ordered;
  const target = idx + (delta < 0 ? -1 : 1);
  if (target < 0 || target >= ordered.length) return ordered;
  const next = ordered.slice();
  const [item] = next.splice(idx, 1);
  next.splice(target, 0, item);
  return renumberPriorities(next);
}

/**
 * Toggle a rule enabled/disabled without losing its position.
 * @param {any[]} rules
 * @param {string} id
 * @param {boolean} [enabled]
 * @returns {any[]}
 */
export function setBankRuleEnabled(rules, id, enabled) {
  const ordered = orderedBankRules(rules);
  return ordered.map(r => (r.id === String(id)
    ? { ...r, enabled: typeof enabled === 'boolean' ? enabled : r.enabled === false, at: Date.now() }
    : r));
}

/**
 * Assign sequential 1..N priorities while keeping any timestamps untouched unless moved.
 * @param {any[]} rules
 * @returns {any[]}
 */
function renumberPriorities(rules) {
  return rules.map((r, idx) => ({ ...r, priority: idx + 1 }));
}

/**
 * Build a plain-English summary of a rule's conditions for display.
 * @param {any} rule
 * @returns {string}
 */
export function describeBankRule(rule) {
  if (!rule) return '';
  const conditions = Array.isArray(rule.conditions) ? rule.conditions.map(normalizeCondition).filter(Boolean) : [];
  if (!conditions.length) {
    return rule.match ? `Text matches "${rule.match}"` : 'Custom rule';
  }
  const joiner = rule.logic === 'any' ? ' OR ' : ' AND ';
  return conditions.map(c => {
    if (c.field === 'direction') return c.value === 'in' ? 'Money in (Deposit)' : 'Money out (Expense)';
    if (c.op === 'between') return `${c.field} between ${c.value}–${c.value2}`;
    return `${c.field} ${c.op} "${c.value}"`;
  }).join(joiner);
}
