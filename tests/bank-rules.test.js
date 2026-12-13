import { describe, it, expect } from 'vitest';
import {
  cleanEnterpriseRules,
  orderedBankRules,
  matchesBankRule,
  findMatchingBankRule,
  computeRuleSplit,
  previewBankRule,
  addAdvancedBankRule,
  moveBankRule,
  setBankRuleEnabled,
  describeBankRule,
} from '../src/lib/bank-rules.js';
import { sortCharges, chargesToFile, findBankRule, mergeBankData } from '../src/lib/bank-sort.js';

const line = (id, description, amount, extra = {}) => ({
  id,
  date: '2026-11-20',
  description,
  amount,
  currency: 'CAD',
  account: 'TD Visa ••1234',
  source: 'bank:TD',
  ...extra,
});

describe('enterprise priority bank rules', () => {
  it('evaluates ALL (AND) and ANY (OR) multi-condition rules across description, shop, amount, account, and category', () => {
    const aws = line('l1', 'AWS *CLOUD SERVICES', 142.5, { kind: 'GENERAL_SERVICES', account: 'TD Visa ••1234' });
    const smallAws = line('l2', 'AWS *CLOUD SERVICES', 12.0, { kind: 'GENERAL_SERVICES', account: 'TD Visa ••1234' });
    const otherAcc = line('l3', 'AWS *CLOUD SERVICES', 142.5, { kind: 'GENERAL_SERVICES', account: 'RBC Chequing' });

    const rule = {
      id: 'r1',
      name: 'Large AWS on Visa',
      direction: 'out',
      logic: 'all',
      conditions: [
        { field: 'shop', op: 'contains', value: 'AWS' },
        { field: 'amount', op: 'between', value: 100, value2: 200 },
        { field: 'account', op: 'contains', value: 'Visa' },
        { field: 'plaidCategory', op: 'contains', value: 'GENERAL_SERVICES' },
      ],
      as: 'business',
      cat: 'Software & Subscriptions',
      auto: true,
    };

    expect(matchesBankRule(rule, aws)).toBe(true);
    expect(matchesBankRule(rule, smallAws)).toBe(false);
    expect(matchesBankRule(rule, otherAcc)).toBe(false);

    const orRule = { ...rule, id: 'r2', logic: 'any' };
    expect(matchesBankRule(orRule, smallAws)).toBe(true);
    expect(matchesBankRule(orRule, otherAcc)).toBe(true);
  });

  it('respects explicit priority ordering, supports reordering, and skips disabled/removed rules', () => {
    const rLow = {
      id: 'low',
      priority: 2,
      conditions: [{ field: 'description', op: 'contains', value: 'AMZN' }],
      as: 'personal',
      auto: true,
    };
    const rHigh = {
      id: 'high',
      priority: 1,
      conditions: [{ field: 'description', op: 'contains', value: 'AMZN' }],
      as: 'business',
      cat: 'Office Supplies',
      auto: true,
    };
    const amzn = line('a1', 'AMZN MKTP CA*9921', 45);

    expect(findMatchingBankRule([rLow, rHigh], amzn)?.id).toBe('high');
    expect(findBankRule([rLow, rHigh], amzn)?.id).toBe('high');

    const paused = setBankRuleEnabled([rLow, rHigh], 'high', false);
    expect(findMatchingBankRule(paused, amzn)?.id).toBe('low');

    const reordered = moveBankRule([rHigh, rLow], 'low', -1);
    expect(reordered.map(r => r.id)).toEqual(['low', 'high']);
    expect(findMatchingBankRule(reordered, amzn)?.id).toBe('low');

    const cleaned = cleanEnterpriseRules([{ ...rHigh, removed: true }]);
    expect(cleaned).toEqual([]);
  });

  it('computes penny-balanced percentage split templates using integer cents', () => {
    const { rows, totalCents } = computeRuleSplit(100, [
      { pct: 33.33, cat: 'Software & Subscriptions', bookId: 'b1' },
      { pct: 33.33, cat: 'Software & Subscriptions', bookId: 'b2' },
      { pct: 33.34, cat: 'Office Supplies', bookId: '' },
    ]);
    expect(totalCents).toBe(10000);
    expect(rows.map(r => r.cents)).toEqual([3333, 3333, 3334]);
    expect(rows.reduce((s, r) => s + r.cents, 0)).toBe(10000);

    const odd = computeRuleSplit(10.01, [
      { pct: 50, cat: 'Travel' },
      { pct: 50, cat: 'Meals & Entertainment' },
    ]);
    expect(odd.rows.reduce((s, r) => s + r.cents, 0)).toBe(1001);
  });

  it('validates rules, previews matches excluding duplicates, and survives mergeBankData', () => {
    const badSplit = addAdvancedBankRule([], {
      conditions: [{ field: 'description', op: 'contains', value: 'Bell' }],
      as: 'business',
      splitTemplate: [{ pct: 40, cat: 'Other' }, { pct: 40, cat: 'Travel' }],
    });
    expect(badSplit.error).toContain('100%');

    const added = addAdvancedBankRule([], {
      name: 'Studio Internet Split',
      conditions: [{ field: 'description', op: 'contains', value: 'Bell Canada' }],
      as: 'business',
      auto: true,
      payee: 'Bell Canada',
      memo: 'Studio internet 60/40',
      splitTemplate: [
        { pct: 60, cat: 'Software & Subscriptions', bookId: 'hound' },
        { pct: 40, cat: 'Office Supplies', bookId: '' },
      ],
    }, { id: 'rule-bell', at: 100 });
    expect(added.error).toBeUndefined();
    expect(describeBankRule(added.rule)).toContain('Bell Canada');

    const lines = [
      line('b1', 'BELL CANADA', 100),
      line('b2', 'BELL CANADA', 100),
      line('c1', 'COFFEE', 5),
    ];
    const prev = previewBankRule(added.rule, lines, { copyIds: new Set(['b2']) });
    expect(prev.matchCount).toBe(1);
    expect(prev.totalAmount).toBe(100);

    const sorted = sortCharges({ lines: [line('b1', 'BELL CANADA', 100)], rules: added.rules });
    const toFile = chargesToFile(sorted);
    expect(toFile).toHaveLength(1);
    expect(toFile[0].multiSplit).toBe(true);
    expect(toFile[0].splitRows.map(s => s.amount)).toEqual([60, 40]);

    const merged = mergeBankData({ rules: added.rules }, { rules: orderedBankRules(added.rules) });
    expect(merged.rules.find(r => r.id === 'rule-bell')?.conditions).toHaveLength(1);
  });
});
