import { describe, it, expect } from 'vitest';
import {
  OTHER_INCOME_CATEGORIES,
  isMoneyInLine,
  depositAmount,
  detectProcessorPayout,
  buildDepositMatchPool,
  matchDepositCandidate,
  sortDeposits,
  depositsToFileIncome,
} from '../src/lib/bank-deposits.js';
import { transferPairMap } from '../src/lib/bank-sort.js';

const dep = (id, description, negAmount, extra = {}) => ({
  id,
  date: '2026-11-26',
  description,
  amount: -Math.abs(negAmount),
  currency: 'CAD',
  account: 'TD Chequing',
  source: 'bank:TD',
  ...extra,
});

describe('Money-In / Deposits matching and classification', () => {
  it('detects payment processors and tokenizes shopWords string cleanly', () => {
    expect(detectProcessorPayout(dep('d1', 'STRIPE TRANSFER PAYOUT', 250))?.processor).toBe('stripe');
    expect(detectProcessorPayout(dep('d2', 'INTERAC E-TRANSFER AUTODEPOSIT', 120))?.processor).toBe('interac');
    expect(detectProcessorPayout(dep('d3', 'BIG CARTEL PAYOUT', 45))?.processor).toBe('bigcartel');
    expect(isMoneyInLine(dep('d1', 'STRIPE', 250))).toBe(true);
    expect(isMoneyInLine({ id: 'out', amount: 25 })).toBe(false);
    expect(depositAmount(dep('d1', 'STRIPE', 125.4))).toBe(125.4);
  });

  it('builds deposit match pool from sales, consignment payments, invoices, debts, and expenses, and matches exact + batch payouts', () => {
    const books = {
      hound: { id: 'hound', title: 'The Hound' },
      altrove: { id: 'altrove', title: 'Altrove' },
    };
    const states = {
      hound: {
        hist: [
          { date: '2026-11-23', chan: 'Website', num: 'W101', qty: 2, price: 25, stripeFee: 2.8 }, // net 47.20
          { date: '2026-11-24', chan: 'Website', num: 'W102', qty: 1, price: 32.8 }, // 32.80
          { date: '2026-11-25', chan: 'Direct', num: 'D103', qty: 1, price: 20 }, // 20.00
        ],
        ledger: [
          { type: 'Payment', storeName: 'Type Books', date: '2026-11-25', amountPaid: 140.0, invoiceNum: 'INV-12' },
        ],
        invoices: [
          { id: 'i-open', invoiceNum: 'INV-19', storeName: 'Drawn & Quarterly', date: '2026-11-20', total: 225.5, status: 'sent' },
        ],
      },
      altrove: { hist: [], ledger: [], invoices: [] },
    };
    const debts = [
      { id: 'debt1', bookId: 'altrove', bookTitle: 'Altrove', author: 'Maya Lin', date: '2026-11-22', remaining: 85.0 },
    ];
    const expenses = [
      { id: 'exp1', date: '2026-11-18', vendor: 'Uline Canada', desc: 'Shipping boxes', amount: 64.15 },
    ];

    const pool = buildDepositMatchPool({ books, states, debts, expenses });
    expect(pool.length).toBeGreaterThanOrEqual(6);

    // Interac deposit matching Consignment Invoice
    const consLine = dep('dep-inv', 'E-TRANSFER DRAWN QUARTERLY', 225.5);
    const invMatch = matchDepositCandidate(consLine, pool);
    expect(invMatch.best).not.toBeNull();
    expect(invMatch.best.answer).toBe('consignment');
    expect(invMatch.best.invoiceNum).toBe('INV-19');

    // Stripe payout matching batch of 3 sales (47.20 + 32.80 + 20.00 = 100.00)
    const stripeBatch = dep('dep-batch', 'STRIPE TRANSFER PAYOUT', 100.0);
    const batchMatch = matchDepositCandidate(stripeBatch, pool);
    expect(batchMatch.best).not.toBeNull();
    expect(batchMatch.best.kind).toBe('payout_batch');
    expect(batchMatch.best.items).toHaveLength(3);

    // Author debt repayment
    const debtLine = dep('dep-debt', 'INTERAC E-TRANSFER MAYA LIN', 85.0);
    const debtMatch = matchDepositCandidate(debtLine, pool);
    expect(debtMatch.best?.kind).toBe('debt');
    expect(debtMatch.best?.answer).toBe('debt_repayment');
  });

  it('partitions transfer-in pairs, matched deposits, other income, owner contributions, and files Other Business Income', () => {
    const lines = [
      { id: 't-out', date: '2026-11-20', description: 'TFR TO CHEQUING', amount: 500, currency: 'CAD', accountId: 'visa', account: 'TD Visa' },
      dep('t-in', 'PAYMENT THANK YOU', 500, { date: '2026-11-21', accountId: 'chq', account: 'TD Chequing' }),
      dep('grant', 'CANADA COUNCIL GRANT', 1500),
      dep('owner', 'OWNER CONTRIBUTION', 300),
      dep('dup', 'CANADA COUNCIL GRANT', 1500),
    ];
    const pairs = transferPairMap(lines);
    expect(pairs.inToOut.get('t-in')).toBe('t-out');

    const sorted = sortDeposits(lines, {
      depositAnswers: {
        grant: { value: 'other_income', at: 1 },
        owner: { value: 'owner_contrib', at: 1 },
      },
      copyIds: new Set(['dup']),
      transferInMap: pairs.inToOut,
    });

    expect(sorted.transferIn.map(r => r.line.id)).toEqual(['t-in']);
    expect(sorted.ownerContrib.map(r => r.line.id)).toEqual(['owner']);
    expect(sorted.ready.map(r => r.line.id)).toEqual(['grant']);
    expect(sorted.all.some(r => r.line.id === 'dup')).toBe(false);

    const toFile = depositsToFileIncome(lines, { grant: { value: 'other_income' } }, {
      categories: { grant: { value: OTHER_INCOME_CATEGORIES[0] } },
      memos: { grant: { value: 'Art book grant' } },
      copyIds: new Set(['dup']),
    });
    expect(toFile).toEqual([{
      bankLine: 'grant',
      date: '2026-11-26',
      amount: 1500,
      desc: 'Canada Council Grant — Art book grant',
      cat: 'Grant / Funding',
      account: 'TD Chequing',
    }]);
  });
});
