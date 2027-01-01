// What looks wrong or is missing in the records, for the AI chat.
import { findDeductionGaps as scanDeductionGaps } from './deduction-gaps.js';
import { capRows, collectExpenses, inDateRange, lower, str } from './publisher-intel-read.js';

// ── ANOMALIES ────────────────────────────────────────────────────────────────
//
// Deliberately NOT a classifier. Everything here is a rule that can be checked
// and shown to be true, so an answer can always point at the row that triggered
// it. The model's job is to explain what turned up, never to decide what counts
// as wrong — a language model guessing at which expenses look miscategorised is
// exactly the failure mode this design is trying to avoid in a financial ledger.

/** Above this, an expense with no receipt attached is worth mentioning. */
const RECEIPT_EXPECTED_ABOVE = 25;

export function findAnomalies(args = {}, ctx = {}) {
  const rows = collectExpenses(ctx, { scope: args.scope || 'all' })
    .map(m => m.row)
    .filter(r => !r.voided && inDateRange(r.date, args.dateFrom, args.dateTo));

  const findings = [];
  const add = (kind, severity, row, detail, fix) => findings.push({
    kind, severity, detail,
    expenseId: row.id, scope: row.scope, bookId: row.bookId,
    date: row.date, description: row.description,
    amount: row.amount, currency: row.currency,
    ...(fix ? { suggestedFix: fix } : {}),
  });

  const seen = new Map();
  for (const r of rows) {
    if (r.storedCategory) {
      add('category-alias', 'medium', r,
        `Filed as "${r.storedCategory}", which is another spelling of "${r.category}". `
        + 'Reports fold it correctly, but the stored value is inconsistent.',
        { target: r.scope === 'business' ? 'businessExpense' : 'bookExpense', field: 'category', value: r.category });
    }
    if (r.rateMissing) {
      add('missing-exchange-rate', 'high', r,
        'No exchange rate was recorded, so this row\'s CAD figure cannot be trusted in any total.');
    }
    if (r.amountUnknown) {
      add('amount-unknown', 'high', r, 'The amount was never filled in, so this cost is missing from every total.');
    }
    if (!r.hasReceipt && r.amount > RECEIPT_EXPECTED_ABOVE) {
      add('missing-receipt', 'low', r, `No receipt is attached to a ${r.currency} ${r.amount.toFixed(2)} expense.`);
    }
    // Same day, same money, same words: two entries of one cost is the single
    // most common way a ledger drifts, and it is cheap to spot exactly.
    const key = [r.scope, r.bookId, r.date, r.amount, r.currency, lower(r.description)].join('|');
    if (seen.has(key)) {
      add('possible-duplicate', 'medium', r,
        `Same date, amount and description as another entry (${seen.get(key)}).`);
    } else {
      seen.set(key, r.id || r.description);
    }
  }

  const order = { high: 0, medium: 1, low: 2 };
  findings.sort((a, b) => (order[a.severity] - order[b.severity]) || str(b.date).localeCompare(str(a.date)));

  // Whatever the app's own to-do list already knows, folded in unchanged so the
  // panel and the To-do tab cannot disagree about what needs attention.
  const signals = (ctx.attentionSignals?.signals || []).map(sig => ({
    group: str(sig.group), status: str(sig.status),
    label: str(sig.label), detail: str(sig.detail),
  }));

  return {
    scanned: rows.length,
    byKind: findings.reduce((acc, f) => { acc[f.kind] = (acc[f.kind] || 0) + 1; return acc; }, {}),
    ...capRows(findings),
    appAttentionSignals: signals.slice(0, 40),
    note: 'Every finding is a checked rule, not a judgement. Where a finding carries a suggestedFix you can '
      + 'stage it with proposeEdits, using the expenseId as the id; the publisher still approves it before '
      + 'anything is written.',
  };
}

// ── COSTS WITH NO RECORD ─────────────────────────────────────────────────────

/**
 * Wrap the deduction-gap scan so the panel can be asked "what am I missing?".
 *
 * Same arrangement as findAnomalies: the finding is a checked rule and the
 * model only explains it. The difference is what is being checked — findAnomalies
 * looks at rows that exist and asks whether they are right, this looks at
 * activity that costs money and asks whether the cost is there at all.
 */
export function findMissingCosts(args = {}, ctx = {}) {
  const out = scanDeductionGaps({ ...ctx, today: str(args.today) || undefined });
  const rows = out.gaps.map(g => ({
    id: g.id, kind: g.kind, category: g.category,
    title: g.title, detail: g.detail,
    likelyAmount: g.estimate, amountBasis: g.estimateBasis,
    evidence: g.evidence, suggestion: g.prompt,
  }));
  return {
    ...capRows(rows),
    totalLikelyAmount: out.totalEstimate,
    snoozedOrDismissed: out.hidden,
    note: out.note + ' Report these as gaps in the records, never as tax advice, and never say a cost is claimable.',
  };
}
