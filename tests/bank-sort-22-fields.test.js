import { describe, it, expect } from 'vitest';
import { cleanBankData, mergeBankData } from '../src/lib/bank-sort.js';

const ALL_FIELDS = [
  'lines',
  'links',
  'linkTimes',
  'answers',
  'who',
  'rules',
  'cursors',
  'gone',
  'ai',
  'combos',
  'parts',
  'refunds',
  'recon',
  'prefs',
  'splits',
  'memos',
  'depositAnswers',
  'depositLinks',
  'depositCats',
  'shopPaid',
  'noReceipt',
  'reconciliations',
  'accountMeta',
  'auditLog',
  'auto',
];

function fullBankFixture() {
  return {
    lines: [{ id: 'l1', date: '2026-11-10', description: 'PAPER CO', amount: 50, account: 'TD Chequing' }],
    links: { l1: { type: 'expense', id: 'e1' } },
    linkTimes: { l1: 100 },
    answers: { l1: { v: 'business', at: 100 } },
    who: { 'etfr:***abc': { v: 'business', at: 100 } },
    rules: [
      {
        id: 'r1',
        match: 'paper co',
        action: 'business',
        cat: 'Supplies',
        conditions: [{ field: 'desc', op: 'contains', value: 'paper' }],
        splitTemplate: [{ cat: 'Supplies', pct: 100 }],
        priority: 10,
        at: 100,
      },
    ],
    cursors: { plaid_td: 'cur-1' },
    gone: { old1: { at: 50 } },
    ai: { l1: { cat: 'Supplies', at: 100 } },
    combos: { c1: { ids: ['l1'], at: 100 } },
    parts: { l1: { of: 'parent1', at: 100 } },
    refunds: { ref1: { of: 'l1', at: 100 } },
    recon: { '2026-11': { checked: true, at: 100 } },
    prefs: { alwaysAskAbove: { v: 250, at: 100 } },
    splits: { l1: { rows: [{ cat: 'Supplies', amount: 30 }, { cat: 'Other', amount: 20 }], at: 100 } },
    memos: { l1: { text: 'Stock for fair', at: 100 } },
    depositAnswers: { d1: { v: 'sale', at: 100 } },
    depositLinks: { d1: { v: 'inv-1', at: 100 } },
    depositCats: { d1: { v: 'Book Sales', at: 100 } },
    shopPaid: { d1: { key: 'consale:b:1', rows: [{ id: 'consale:b:1', owed: 48 }], at: 100 } },
    noReceipt: { l1: { none: true, at: 100 } },
    reconciliations: {
      rec1: { id: 'rec1', account: 'TD Chequing', statementDate: '2026-11-30', status: 'locked', clearedIds: ['l1'], at: 100 },
    },
    accountMeta: { 'TD Chequing': { openingBalance: 1000, kind: 'checking', at: 100 } },
    auditLog: [{ id: 'aud1', at: 100, action: 'lock', summary: 'Locked Nov 2026' }],
    auto: { l1: { at: 100, how: 'cost' } },
  };
}

describe('Bank Check every-field cleaner regression', () => {
  it('preserves every single one of the canonical fields through cleanBankData', () => {
    const raw = fullBankFixture();
    const cleaned = cleanBankData(raw);
    expect(Object.keys(cleaned).sort()).toEqual([...ALL_FIELDS].sort());
    for (const key of ALL_FIELDS) {
      expect(cleaned[key]).toEqual(raw[key]);
    }
  });

  it('merges concurrent device updates across all fields without dropping locked reconciliations or Enterprise fields', () => {
    const saved = fullBankFixture();
    const local = {
      ...fullBankFixture(),
      answers: { l1: { v: 'business', at: 100 }, l2: { v: 'personal', at: 200 } },
      memos: { l1: { text: 'Updated memo', at: 200 } },
      depositCats: { d1: { v: 'Book Sales', at: 100 }, d2: { v: 'Wholesale', at: 200 } },
      splits: { l1: { rows: [{ cat: 'Supplies', amount: 30 }, { cat: 'Other', amount: 20 }], at: 100 }, l2: { rows: [{ cat: 'Travel', amount: 15 }], at: 200 } },
      reconciliations: {
        rec1: { id: 'rec1', account: 'TD Chequing', statementDate: '2026-11-30', status: 'locked', clearedIds: ['l1'], at: 100 },
        rec2: { id: 'rec2', account: 'TD Visa', statementDate: '2026-11-30', status: 'open', clearedIds: [], at: 200 },
      },
      accountMeta: { 'TD Visa': { openingBalance: 0, kind: 'credit', at: 200 } },
      auditLog: [{ id: 'aud2', at: 200, action: 'edit', summary: 'Edited memo' }],
    };

    const merged = cleanBankData(mergeBankData(cleanBankData(saved), cleanBankData(local)));
    expect(Object.keys(merged).sort()).toEqual([...ALL_FIELDS].sort());
    expect(merged.memos.l1.text).toBe('Updated memo');
    expect(merged.answers.l2.v).toBe('personal');
    expect(merged.depositCats.d2.v).toBe('Wholesale');
    expect(merged.splits.l2.rows[0].cat).toBe('Travel');
    expect(merged.reconciliations.rec1.status).toBe('locked');
    expect(merged.reconciliations.rec2.account).toBe('TD Visa');
    expect(merged.accountMeta['TD Chequing'].openingBalance).toBe(1000);
    expect(merged.accountMeta['TD Visa'].kind).toBe('credit');
    expect(merged.rules[0].conditions).toHaveLength(1);
    expect(merged.auditLog.map(a => a.id)).toEqual(['aud2', 'aud1']);
  });
});
