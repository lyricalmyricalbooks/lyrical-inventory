import { describe, it, expect } from 'vitest';
import {
  summarizeAccounts,
  reconcilableLines,
  autoSelectStatementLines,
  computeReconciliation,
  diagnoseReconDifference,
  lockReconciliation,
  reopenReconciliation,
  isLineReconciled,
  lockedBankPeriodFor,
  appendAuditEntry,
  mergeAuditLog,
} from '../src/lib/bank-reconcile.js';
import {
  buildRegisterCsv,
  buildReconciliationCsv,
  buildReconciliationPrintHtml,
} from '../src/lib/bank-export.js';

describe('Statement-Cycle Reconciliation, Period Lock, and Exports', () => {
  const chqLines = [
    { id: 'c1', date: '2026-11-05', description: 'STRIPE PAYOUT', amount: -500.0, account: 'TD Chequing', currency: 'CAD' },
    { id: 'c2', date: '2026-11-12', description: 'CANADA POST', amount: 42.15, account: 'TD Chequing', currency: 'CAD' },
    { id: 'c3', date: '2026-11-28', description: 'ADOBE SYSTEMS', amount: 37.28, account: 'TD Chequing', currency: 'CAD' },
    { id: 'c4', date: '2026-12-03', description: 'PAPER CO', amount: 100.0, account: 'TD Chequing', currency: 'CAD' },
  ];

  const visaLines = [
    { id: 'v1', date: '2026-11-10', description: 'ULINE', amount: 80.0, account: 'TD Visa ••1234', currency: 'CAD' },
    { id: 'v2', date: '2026-11-20', description: 'PAYMENT THANK YOU', amount: -50.0, account: 'TD Visa ••1234', currency: 'CAD' },
  ];

  it('computes integer-cent reconciliation balances and locks strictly at $0.00 difference', () => {
    const rows = reconcilableLines(chqLines, 'TD Chequing', '2026-11-30');
    expect(rows.map(r => r.line.id)).toEqual(['c1', 'c2', 'c3']); // c4 is Dec 3, excluded

    // Beginning = 1000.00, Cleared = +500 - 42.15 - 37.28 = 1420.57
    const partial = computeReconciliation({
      rows,
      clearedIds: ['c1', 'c2'],
      openingBalance: 1000,
      endingBalance: 1420.57,
      accountKind: 'checking',
    });
    expect(partial.isBalanced).toBe(false);
    expect(partial.difference).toBe(-37.28);

    // Diagnostic spots missing exact uncleared transaction c3 ($37.28)
    const hints = diagnoseReconDifference(partial.differenceCents, rows, ['c1', 'c2']);
    expect(hints[0].kind).toBe('uncleared_exact');
    expect(hints[0].lineId).toBe('c3');

    // Lock refuses unbalanced reconciliation
    const refused = lockReconciliation({ account: 'TD Chequing', statementDate: '2026-11-30' }, partial);
    expect(refused.error).toContain('$0.00');

    // Check off all lines through closing date -> $0.00 difference
    const allIds = autoSelectStatementLines(rows);
    const balanced = computeReconciliation({
      rows,
      clearedIds: allIds,
      openingBalance: 1000,
      endingBalance: 1420.57,
      accountKind: 'checking',
    });
    expect(balanced.isBalanced).toBe(true);
    expect(balanced.differenceCents).toBe(0);

    const locked = lockReconciliation({ account: 'TD Chequing', statementDate: '2026-11-30' }, balanced, { now: 5000 });
    expect(locked.error).toBeUndefined();
    expect(locked.recon.status).toBe('locked');

    const recs = { [locked.recon.id]: locked.recon };
    expect(isLineReconciled('c2', recs)).toBe(true);
    expect(isLineReconciled('c4', recs)).toBe(false);

    // Subsequent statement hides already-locked lines
    const decRows = reconcilableLines(chqLines, 'TD Chequing', '2026-12-31', recs);
    expect(decRows.map(r => r.line.id)).toEqual(['c4']);

    // Reopening unlocks lines
    const reopened = reopenReconciliation(locked.recon, 'Need adjustment');
    expect(isLineReconciled('c2', { [reopened.id]: reopened })).toBe(false);

    // Locked period helper checks both explicit line lock and account + statementDate
    expect(lockedBankPeriodFor({ bankLine: 'c2', date: '2026-12-10' }, { reconciliations: recs })?.reason).toContain('TD Chequing · 2026-11-30');
    expect(lockedBankPeriodFor({ bankAccount: 'TD Chequing', date: '2026-11-20' }, { reconciliations: recs })?.reason).toContain('2026-11-20');
    expect(lockedBankPeriodFor({ bankAccount: 'TD Chequing', date: '2026-12-01' }, { reconciliations: recs })).toBeNull();
    expect(lockedBankPeriodFor({ bankAccount: 'TD Visa', date: '2026-11-20' }, { reconciliations: recs })).toBeNull();
    expect(lockedBankPeriodFor({ bankLine: 'c2', date: '2026-11-20' }, { reconciliations: { [reopened.id]: reopened } })).toBeNull();
  });

  it('computes checking vs credit card Register Balances anchored by locked reconciliations', () => {
    const recs = {
      rec1: {
        id: 'rec1',
        account: 'TD Chequing',
        statementDate: '2026-11-30',
        status: 'locked',
        endingBalance: 1420.57,
        clearedIds: ['c1', 'c2', 'c3'],
      },
    };
    const meta = {
      'TD Visa ••1234': { openingBalance: 200, openingDate: '2026-11-01', kind: 'credit' },
    };
    const summaries = summarizeAccounts([...chqLines, ...visaLines], recs, meta);
    const chq = summaries.find(s => s.account === 'TD Chequing');
    const visa = summaries.find(s => s.account === 'TD Visa ••1234');

    // Chq: 1420.57 locked - 100.00 (Dec 3 c4) = 1320.57
    expect(chq.registerBalance).toBe(1320.57);
    expect(chq.reconciledCount).toBe(3);

    // Visa (credit): 200 + 80 charge - 50 payment = 230.00 owed
    expect(visa.registerBalance).toBe(230);
    expect(visa.accountKind).toBe('credit');
  });

  it('diagnoses sign flips and transposition errors, manages capped audit log, and escapes CSV formula injection', () => {
    const signRows = [{ line: { id: 'x', date: '2026-11-01', description: 'TEST', amount: 25 } }];
    expect(diagnoseReconDifference(5000, signRows, ['x'])[0].kind).toBe('sign_flip');
    expect(diagnoseReconDifference(900, [], [])[0].kind).toBe('transposition');

    let log = [];
    for (let i = 0; i < 520; i++) log = appendAuditEntry(log, { id: `a${i}`, at: i, action: 'edit', summary: `s${i}` });
    expect(log).toHaveLength(500);
    expect(log[0].id).toBe('a519');
    expect(mergeAuditLog(log.slice(0, 5), [{ id: 'new', at: 9999, action: 'lock', summary: 'Locked' }])[0].id).toBe('new');

    const regCsv = buildRegisterCsv([{
      date: '2026-11-26',
      account: 'TD',
      direction: 'Out',
      payee: '=CMD|calc',
      description: '+1+1',
      amount: 12.34,
      status: 'Business',
      category: 'Other',
      reconciled: true,
      id: 'l1',
    }]);
    expect(regCsv).toContain("'=CMD|calc");
    expect(regCsv).toContain("'+1+1");

    const reconCsv = buildReconciliationCsv({ account: 'TD', statementDate: '2026-11-30', status: 'locked' }, {
      openingBalance: 100, endingBalance: 150, clearedBalance: 150, clearedInflows: 50, clearedOutflows: 0, difference: 0,
      clearedLines: [{ id: '1', date: '2026-11-10', description: '@SUM(A1)', amount: -50 }],
      unclearedLines: [],
    });
    expect(reconCsv).toContain("'@SUM(A1)");

    const html = buildReconciliationPrintHtml({ account: 'TD <Main>', statementDate: '2026-11-30', status: 'locked' }, {
      openingBalance: 100, endingBalance: 150, clearedBalance: 150, clearedInflows: 50, clearedOutflows: 0, difference: 0,
      clearedLines: [{ id: '1', date: '2026-11-10', description: '<script>xss</script>', amount: -50 }],
      unclearedLines: [],
    });
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('will not lock a statement before anything is typed in or ticked', () => {
    const empty = computeReconciliation({ rows: [{ id: 'a', amount: 5 }], clearedIds: [] });
    expect(empty.isBalanced).toBe(true);
    expect(lockReconciliation({ account: 'TD', statementDate: '2026-11-30' }, empty).error).toMatch(/balances/);
    const quiet = computeReconciliation({ rows: [], clearedIds: [], openingBalance: 40, endingBalance: 40 });
    expect(lockReconciliation({ account: 'TD', statementDate: '2026-11-30' }, quiet).recon.status).toBe('locked');
  });
});
