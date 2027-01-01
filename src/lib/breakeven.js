// When a book has earned back what it cost to make, and the profit tiers that move with that cost.
import { fmt } from './money.js';

/**
 * Calculates detailed break-even metrics and explicit explanation texts for a book.
 *
 * @param {Object} params
 * @param {number} params.cost - Total production cost of the book.
 * @param {number} params.recognizedRev - Total recognized revenue to date.
 * @param {number} [params.listPrice=0] - Retail list price per copy.
 * @param {number} [params.sold=0] - Total units sold to date.
 * @param {number} [params.stock] - Current on-hand stock.
 * @param {string} [params.currency='CAD'] - Book currency symbol/code.
 * @returns {Object} Break-even analysis metrics, badges, and explanatory text.
 */
export function calculateBreakEven({
  cost = 0,
  recognizedRev = 0,
  listPrice = 0,
  sold = 0,
  stock = undefined,
  currency = 'CAD'
}) {
  const numericCost = Math.max(0, Number(cost) || 0);
  const numericRev = Math.max(0, Number(recognizedRev) || 0);
  const numericListPrice = Math.max(0, Number(listPrice) || 0);
  const numericSold = Math.max(0, Number(sold) || 0);

  const broken = numericCost > 0 && numericRev >= numericCost;
  const pctBe = numericCost > 0 ? Math.min(100, (numericRev / numericCost) * 100) : 0;
  const remaining = Math.max(0, numericCost - numericRev);
  const isClose = pctBe >= 70;
  const hasListPrice = numericListPrice > 0;

  const unitsNeededAtList = (remaining > 0 && hasListPrice)
    ? Math.ceil(remaining / numericListPrice)
    : 0;

  const avgRev = (numericSold > 0 && numericRev > 0)
    ? (numericRev / numericSold)
    : 0;

  const unitsNeededAtAvg = (remaining > 0 && avgRev > 0)
    ? Math.ceil(remaining / avgRev)
    : 0;

  let stockDeficit = 0;
  if (typeof stock === 'number' && hasListPrice && remaining > 0 && stock < unitsNeededAtList) {
    stockDeficit = unitsNeededAtList - stock;
  }

  let unitsBadgeText = '';
  let unitsBadgeTitle = '';
  if (broken) {
    unitsBadgeText = '✓ Fully recovered';
    unitsBadgeTitle = 'Production costs have been fully recovered.';
  } else if (!hasListPrice) {
    unitsBadgeText = '📚 List price not set';
    unitsBadgeTitle = 'Set a list price in book settings to calculate the number of units needed to break even.';
  } else {
    unitsBadgeText = `📚 ~${unitsNeededAtList} unit${unitsNeededAtList !== 1 ? 's' : ''} needed at list price (${fmt(numericListPrice, currency)})`;
    unitsBadgeTitle = `Calculated as ${fmt(remaining, currency)} remaining ÷ ${fmt(numericListPrice, currency)} list price per copy.`;
  }

  let primaryExplanation = '';
  if (broken) {
    primaryExplanation = 'Production costs fully recovered — everything earned from here is profit.';
  } else if (!hasListPrice) {
    primaryExplanation = 'Set a list price in book settings to calculate the units needed to break even.';
  } else {
    primaryExplanation = `Requires selling ~${unitsNeededAtList} more unit${unitsNeededAtList !== 1 ? 's' : ''} at full list price of ${fmt(numericListPrice, currency)} to recover the remaining ${fmt(remaining, currency)}.`;
  }

  let paceNote = '';
  if (!broken && hasListPrice && unitsNeededAtAvg > 0 && Math.abs(avgRev - numericListPrice) >= 0.05) {
    paceNote = `At your historical realized average of ${fmt(avgRev, currency)}/unit (accounting for consignment splits & discounts), break-even will require ~${unitsNeededAtAvg} units.`;
  }

  let stockNote = '';
  if (!broken && stockDeficit > 0) {
    stockNote = `Current on-hand stock: ${stock} unit${stock !== 1 ? 's' : ''} (${stockDeficit} more needed beyond current inventory).`;
  }

  return {
    cost: numericCost,
    recognizedRev: numericRev,
    listPrice: numericListPrice,
    hasListPrice,
    sold: numericSold,
    remaining,
    pctBe,
    broken,
    isClose,
    unitsNeededAtList,
    avgRev,
    unitsNeededAtAvg,
    stockDeficit,
    unitsBadgeText,
    unitsBadgeTitle,
    primaryExplanation,
    paceNote,
    stockNote
  };
}

/**
 * Where the first profit tier's threshold would move for a new production
 * cost, or null when it stays put. It moves only while that tier still stands
 * for recovering the production cost: its threshold equals the old cost, or it
 * is labelled "break-even". A tier the publisher has set to some other figure
 * is left alone, and an open-ended first tier (`revenueUpTo: null`) is never
 * given a threshold.
 *
 * @param {Array|undefined} profitTiers - The book's tiers, first tier first.
 * @param {number} previousCost - Production cost before this edit.
 * @param {number} newCost - Production cost being saved.
 * @returns {{ from: number, to: number } | null}
 */
export function breakEvenTierMove(profitTiers, previousCost, newCost) {
  if (!Array.isArray(profitTiers) || profitTiers.length === 0) return null;
  const firstTier = profitTiers[0];
  const tierLabel = (firstTier?.label || '').toLowerCase();
  const shouldSyncThreshold =
    firstTier?.revenueUpTo !== null &&
    (Math.abs((firstTier.revenueUpTo || 0) - previousCost) < 0.0001 || tierLabel.includes('break-even'));
  if (!shouldSyncThreshold) return null;
  const from = firstTier.revenueUpTo || 0;
  if (Math.abs(from - newCost) < 0.0001 && firstTier.revenueUpTo !== undefined) return null;
  return { from, to: newCost };
}

/**
 * Applies a move from `breakEvenTierMove` once the publisher has agreed to it.
 * Mutates the tier in place, as the catalog objects are saved as-is. A null
 * move, or a book that has since lost its tiers, is left untouched.
 */
export function applyBreakEvenTierMove(profitTiers, move) {
  if (!move || !Array.isArray(profitTiers) || profitTiers.length === 0) return;
  profitTiers[0].revenueUpTo = move.to;
}

/**
 * Reads a typed production cost. A blank or unreadable entry saves as 0, as
 * it always has; `suspicious` flags the case worth a second look —
 * a book that had a cost now being saved with none.
 *
 * @param {string} raw - The input's value.
 * @param {number} previousCost - The cost on record before this save.
 * @returns {{ value: number, suspicious: boolean }}
 */
export function readProductionCostInput(raw, previousCost) {
  const parsed = parseFloat(raw);
  const value = parsed || 0;
  return { value, suspicious: value <= 0 && (Number(previousCost) || 0) > 0 };
}
