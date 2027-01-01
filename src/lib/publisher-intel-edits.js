// Changes the AI chat suggests. Each waits for the owner’s yes.
import { prepareFieldValue, WRITE_TARGETS } from './intel-write-registry.js';
import { roundCents } from './money.js';
import { num, selectedBooks, stateFor, str } from './publisher-intel-read.js';
import { expensesRepaidBySettlement } from './receipt-storage.js';

// How many changes may be put up for approval at once.
//
// High enough for a real job — ISBNs for a whole catalogue, a year's expenses
// recategorised — and low enough that the approval card stays something a
// person actually reads rather than scrolls past and waves through. A larger
// job comes back as several batches, which is also how it should be reviewed.
export const MAX_EDITS_PER_BATCH = 50;

// ── PROPOSING CHANGES ────────────────────────────────────────────────────────
//
// This writes NOTHING. It resolves each record, works out what the change would
// actually be, and hands back a description of it. The panel renders that as a
// card the publisher approves, and the write then goes through the app's
// ordinary save path — offline queue, three-way merge and all.
//
// Keeping the write out of here is the whole safety argument. What the model can
// ask for is bounded by intel-write-registry.js: it can change any field listed
// there and nothing else, so a hallucinated property name is a rejected edit
// with a reason rather than a junk key quietly added to a record.
//
// A batch is partially acceptable on purpose. Twelve ISBNs where one has a bad
// check digit should stage the eleven good ones and report the twelfth, because
// the alternative — refusing all twelve — means the publisher does the whole job
// by hand over one typo.

/** Locate the record an edit names, across every family the registry covers. */
function resolveRecord(ctx, target, id, bookId) {
  const wanted = str(id);
  if (!wanted) return null;

  if (target === 'book') {
    const book = (ctx.books || {})[wanted];
    return book ? { record: book, bookId: wanted, label: str(book.title) || wanted } : null;
  }

  if (target === 'businessExpense') {
    const hit = (ctx.taxCenter?.businessExpenses || []).find(e => e && str(e.id) === wanted);
    return hit ? { record: hit, bookId: null, label: str(hit.desc) || `expense ${wanted}` } : null;
  }

  if (target === 'bookExpense' || target === 'store') {
    const list = target === 'store' ? 'stores' : 'expenses';
    for (const [id2, book] of selectedBooks(ctx, bookId)) {
      const hit = (stateFor(ctx, id2)?.[list] || []).find(e => e && str(e.id) === wanted);
      if (hit) {
        return {
          record: hit, bookId: id2,
          label: (target === 'store' ? str(hit.name) : str(hit.desc)) || wanted,
          bookTitle: str(book.title),
        };
      }
    }
    return null;
  }

  if (target === 'tripBudget') {
    // A budget is a value on a map rather than a record, so the trip name is
    // the id and one that has never had a budget is still a valid target.
    const budgets = ctx.taxCenter?.tripBudgets || {};
    const known = Object.prototype.hasOwnProperty.call(budgets, wanted)
      || Object.prototype.hasOwnProperty.call(ctx.tripsSummary || {}, wanted)
      || (ctx.taxCenter?.trips || []).some(t => t && t.name === wanted);
    return known ? { record: budgets, bookId: null, label: wanted, mapKey: wanted } : null;
  }

  return null;
}

/**
 * Changing what an expense cost, or what currency it was in, invalidates the
 * Canadian figure stamped on it when it was written.
 *
 * Leaving a stale one behind is the worst outcome available here: every report
 * reads `baseAmount` in preference to the native amount, so the edit would look
 * applied on the expense screen and change nothing in the totals. Where the rate
 * is still known the figure is recomputed; where the currency itself changed
 * there is no rate to reuse, so it is cleared and flagged, which surfaces the
 * row in findAnomalies until somebody supplies a rate.
 */
function currencySideEffect(record, spec, value) {
  if (spec.key !== 'amount' && spec.key !== 'currency') return null;

  // The expense editor reads origAmount / origCurrency before amount / currency
  // and the ledger shows them as "original", so they have to move with the edit
  // or the next save of that form quietly puts the old figure back.
  const orig = {};
  if (spec.key === 'amount') {
    if (record.origAmount != null) orig.origAmount = value;
    if (record.amountUnknown) orig.amountUnknown = false;
  } else if (record.origCurrency != null) {
    orig.origCurrency = value;
  }
  const hasOrig = Object.keys(orig).length > 0;
  if (record.baseAmount == null) {
    return hasOrig ? { patch: orig, note: 'the original figure shown on the expense form is updated to match' } : null;
  }

  if (spec.key === 'amount') {
    const rate = Number(record.fxRate);
    if (Number.isFinite(rate) && rate > 0) {
      return { patch: { ...orig, baseAmount: roundCents(value * rate) }, note: 'its Canadian figure is recalculated at the rate already recorded' };
    }
    // Book expenses never store a rate, but the rate they were converted at is
    // still implied by the old Canadian and native figures.
    const oldAmount = Number(record.amount);
    const oldBase = Number(record.baseAmount);
    if (oldAmount > 0 && oldBase > 0) {
      return { patch: { ...orig, baseAmount: roundCents(value * (oldBase / oldAmount)) }, note: 'its Canadian figure is recalculated at the same exchange rate as before' };
    }
    const cur = String(record.currency || 'CAD').toUpperCase();
    if (cur === 'CAD') {
      return { patch: { ...orig, baseAmount: roundCents(value) }, note: 'its Canadian figure follows the new amount' };
    }
    return {
      patch: { ...orig, baseAmount: null, fxMissing: true },
      note: 'its Canadian figure is cleared, because no exchange rate is on record — it will show as needing one',
    };
  }
  return {
    patch: { ...orig, baseAmount: null, fxMissing: true },
    note: 'its Canadian figure is cleared, because the old one was for the previous currency — it will show as needing an exchange rate',
  };
}

export function proposeEdits(args = {}, ctx = {}) {
  const requested = Array.isArray(args.edits) ? args.edits : [];
  if (!requested.length) {
    return { ok: false, error: 'No changes were given. Each change needs a record, a field and a new value.' };
  }
  if (requested.length > MAX_EDITS_PER_BATCH) {
    return { ok: false, error: `That is ${requested.length} changes at once; ${MAX_EDITS_PER_BATCH} is the most that can be put up for approval in one go.` };
  }

  const items = [];
  const rejected = [];
  const seen = new Set();

  requested.forEach((edit, i) => {
    const at = `change ${i + 1}`;
    const target = str(edit && edit.target);
    if (!WRITE_TARGETS[target]) {
      rejected.push({ at, reason: `"${target}" is not a kind of record this app can change. Use one of: ${Object.keys(WRITE_TARGETS).join(', ')}.` });
      return;
    }
    const found = resolveRecord(ctx, target, edit.id, edit.bookId);
    if (!found) {
      rejected.push({ at, reason: `No ${WRITE_TARGETS[target].label.toLowerCase()} with id "${str(edit.id)}" exists, so nothing can be changed.` });
      return;
    }
    const prepared = prepareFieldValue(target, edit.field, edit.value, ctx);
    if (!prepared.ok) { rejected.push({ at, reason: prepared.error }); return; }

    const { value, spec } = prepared;
    // One field on one record, once per batch. Two edits to the same field
    // would apply in array order and silently discard the first.
    const slot = `${target}|${found.bookId || ''}|${str(edit.id)}|${spec.key || 'value'}`;
    if (seen.has(slot)) {
      rejected.push({ at, reason: `${spec.label} on "${found.label}" is already being changed by an earlier item in this batch.` });
      return;
    }
    seen.add(slot);

    // Paid back by an author settlement: that record is what says so, and
    // marking the row by hand as well would read as a second payment.
    const repaid = target === 'bookExpense' && spec.key === 'received'
      && expensesRepaidBySettlement(stateFor(ctx, found.bookId)?.artistPayouts).get(str(edit.id));
    if (repaid) {
      rejected.push({ at, reason: `"${found.label}" was paid back in the author settlement of ${repaid.date}. Undo that settlement on the book's dashboard to change this.` });
      return;
    }

    const before = spec.key === null ? found.record[found.mapKey] : found.record[spec.key];
    if (String(before ?? '') === String(value ?? '')) {
      rejected.push({ at, reason: `${spec.label} on "${found.label}" is already "${spec.format(value)}", so there is nothing to change.` });
      return;
    }

    const side = (target === 'businessExpense' || target === 'bookExpense')
      ? currencySideEffect(found.record, spec, value)
      : null;

    items.push({
      ref: `e${items.length + 1}`,
      target, id: str(edit.id), bookId: found.bookId, mapKey: found.mapKey || null,
      record: found.label, book: found.bookTitle || null,
      field: spec.key, fieldName: str(edit.field).replace(/^.*\./, ''), fieldLabel: spec.label,
      risk: spec.risk,
      before: before ?? null, beforeText: spec.format(before),
      after: value, afterText: spec.format(value),
      ...(side ? { sideEffect: side.note, sidePatch: side.patch } : {}),
      reason: str(edit.reason),
    });
  });

  if (!items.length) {
    return { ok: false, error: 'None of those changes could be made.', rejected };
  }

  const moneyEdits = items.filter(it => it.risk === 'money');
  const warnings = [];

  // The two shares are what an author is paid out of a sale. Changing one and
  // not the other leaves a split that no longer adds up, and nothing downstream
  // would complain — it would just pay the wrong amount from then on.
  for (const it of items.filter(x => x.target === 'book' && (x.field === 'pubGratuity' || x.field === 'authorGratuity'))) {
    const book = (ctx.books || {})[it.id] || {};
    const other = it.field === 'pubGratuity' ? 'authorGratuity' : 'pubGratuity';
    const pairEdit = items.find(x => x.target === 'book' && x.id === it.id && x.field === other);
    const total = num(it.after) + num(pairEdit ? pairEdit.after : book[other]);
    if (Math.round(total) !== 100) {
      warnings.push(`On "${it.record}" the publisher and author shares would add up to ${Math.round(total)}%, not 100%.`);
    }
  }

  return {
    ok: true,
    batch: {
      summary: str(args.summary),
      items,
      rejected,
      moneyEditCount: moneyEdits.length,
      warnings: [...new Set(warnings)],
    },
    note: 'Nothing has been changed yet. These are shown to the publisher as a list they approve or dismiss, '
      + 'and they can untick any single one before approving.'
      + (rejected.length ? ` ${rejected.length} could not be staged — tell the publisher which and why.` : ''),
  };
}
