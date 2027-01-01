// What the AI chat may look up in the records: runs the tool it asked for. Nothing here changes a record.
//
// The read API the Intelligence panel hands to the model.
//
// Every tool here is a THIN WRAPPER over an aggregation the app already trusts
// — inventoryBreakdown, expenseLedgerTotals, canonicalExpenseCategory, the tax
// centre's own cross-book ledger. None of them recompute the business's money.
// That is deliberate and it is the whole safety argument for this feature: if
// the panel disagreed with the Tax Centre about a figure, the panel would be
// wrong, and nobody would know which. Wrapping the same functions the screens
// use means an answer here and the screen it came from cannot drift apart.
//
// This module is a leaf: it imports only from src/lib, never from a
// feature. Anything it needs from up there (the cross-book ledger builder, the
// trips rollup, recognised revenue) arrives on `ctx`, injected by
// src/features/intel.js. That is what makes the whole tool surface testable
// against fixtures with no DOM and no Firebase.
//
// Nothing in here writes. proposeCorrection is the closest it comes, and all it
// does is validate that a change is possible and describe it — the publisher
// approves it in the panel, and the panel writes through the app's ordinary
// save path.
import { findAnomalies, findMissingCosts } from './publisher-intel-checks.js';
import { proposeEdits } from './publisher-intel-edits.js';
import { queryCatalog, queryEvents, queryExpenses, queryLedger, querySales, str } from './publisher-intel-read.js';

export { MAX_TOOL_ROWS } from './publisher-intel-read.js';
export { MAX_EDITS_PER_BATCH } from './publisher-intel-edits.js';
export { MONEY_FIELDS, INTEL_TOOL_SCHEMAS } from './publisher-intel-schemas.js';
export { IN_PERSON_CHANNELS } from './channel-mix.js';

// Re-exported so the assistant's event tools keep naming what they count as in person.

const HANDLERS = {
  queryLedger, querySales, queryExpenses, queryEvents, queryCatalog, findAnomalies, findMissingCosts,
  proposeEdits,
};

export const INTEL_TOOL_NAMES = Object.keys(HANDLERS);

/**
 * Run one tool by name.
 *
 * A model naming a tool that does not exist, or handing a tool something it
 * cannot use, is an ordinary event rather than a crash: the error comes back as
 * a normal result so the loop can feed it in and let the model correct itself.
 * Throwing here would end the turn with nothing to show for it.
 */
export function runIntelTool(name, args = {}, ctx = {}) {
  const fn = HANDLERS[name];
  if (!fn) {
    return { error: `There is no tool called "${str(name)}". Available: ${INTEL_TOOL_NAMES.join(', ')}.` };
  }
  try {
    return fn(args && typeof args === 'object' ? args : {}, ctx);
  } catch (e) {
    return { error: `${name} could not be answered: ${str(e && e.message) || 'unknown error'}` };
  }
}
