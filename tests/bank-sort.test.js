import { describe, it, expect } from 'vitest';
import {
  isEtransferOut, etransferRecipient, recipientLabel, bankSaysTransfer, transferPairs,
  findBankRule, addBankRule, changeBankRule, cleanBankRules, sortCharges, describeSort,
  settledLineIds, mergeStamped, mergeBankData, chargesToFile,
} from '../src/lib/bank-sort.js';
import { plaidLines } from '../src/lib/bank-match.js';

const line = (id, description, amount, extra = {}) => ({ id, date: '2026-11-26', description, amount, currency: 'CAD', source: 'bank:TD Canada Trust', ...extra });

describe('kinds of charge', () => {
  it('spots e-transfers sent to people and who they went to', () => {
    const l = line('a', 'SEND E-TFR ***dMb', 300);
    expect(isEtransferOut(l)).toBe(true);
    expect(etransferRecipient(l)).toBe('etfr:***dMb');
    expect(recipientLabel('etfr:***dMb')).toBe('***dMb');
    expect(etransferRecipient(line('b', 'INTERAC E-TRANSFER SENT JANE DOE', 50))).toBe('etfr:jane doe');
    expect(isEtransferOut(line('c', 'E-TFR RECEIVED', -50))).toBe(false);
    expect(isEtransferOut(line('d', 'Adobe', 37.28))).toBe(false);
  });

  it('knows a transfer from its wording or from Plaid, but not cash or e-transfers', () => {
    expect(bankSaysTransfer(line('a', 'IJ121 TFR-TO C/C', 400))).toBe(true);
    expect(bankSaysTransfer(line('b', 'TD VISA PREAUTH PYMT', 120))).toBe(true);
    expect(bankSaysTransfer(line('c', 'PAYMENT - THANK YOU', -120))).toBe(true);
    expect(bankSaysTransfer(line('d', 'Savings', 50, { kind: 'TRANSFER_OUT', kindDetail: 'TRANSFER_OUT_SAVINGS' }))).toBe(true);
    expect(bankSaysTransfer(line('e', 'Visa', 50, { kind: 'LOAN_PAYMENTS', kindDetail: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT' }))).toBe(true);
    expect(bankSaysTransfer(line('f', 'ATM', 60, { kind: 'TRANSFER_OUT', kindDetail: 'TRANSFER_OUT_WITHDRAWAL' }))).toBe(false);
    expect(bankSaysTransfer(line('g', 'SEND E-TFR ***4cp', 175, { kind: 'TRANSFER_OUT' }))).toBe(false);
    expect(bankSaysTransfer(line('h', 'Chipotle Mexican Grill', 14.46, { kind: 'FOOD_AND_DRINK' }))).toBe(false);
  });

  it('pairs money that left one account and arrived in another', () => {
    const lines = [
      line('out', 'ONLINE BANKING', 400, { accountId: 'chq', date: '2026-11-26' }),
      line('in', 'ONLINE BANKING', -400, { accountId: 'visa', date: '2026-11-27' }),
      line('same', 'REFUND', 25, { accountId: 'chq' }),
      line('refund', 'REFUND', -25, { accountId: 'chq' }),
      line('far', 'BIG', 900, { accountId: 'chq', date: '2026-11-01' }),
      line('far-in', 'BIG', -900, { accountId: 'visa', date: '2026-11-20' }),
    ];
    expect([...transferPairs(lines)]).toEqual(['out']);
  });
});

describe('bank rules', () => {
  it('adds, re-points, finds and removes rules', () => {
    let { rules } = addBankRule([], { match: 'Chipotle', as: 'personal' }, { id: 'r1', now: 1 });
    expect(rules).toEqual([{ id: 'r1', match: 'Chipotle', as: 'personal', auto: true, at: 1 }]);
    ({ rules } = addBankRule(rules, { match: 'chipotle', as: 'business', auto: false }, { now: 2 }));
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ id: 'r1', as: 'business', auto: false, at: 2 });
    expect(findBankRule(rules, line('a', 'Chipotle Mexican Grill', 14))?.id).toBe('r1');
    expect(findBankRule(rules, line('a', 'Chipotlex', 14))).toBe(null);
    rules = changeBankRule(rules, 'r1', { removed: true }, 3);
    expect(cleanBankRules(rules)).toEqual([]);
    expect(addBankRule([], { match: 'a', as: 'personal' }).error).toBeTruthy();
    expect(addBankRule([], { match: 'Presto', as: 'lunch' }).error).toBeTruthy();
  });

  it('prefers the longer rule', () => {
    const rules = [{ id: 1, match: 'post', as: 'business', auto: true }, { id: 2, match: 'canada post', as: 'personal', auto: true }];
    expect(findBankRule(rules, line('a', 'CANADA POST #12', 9))?.id).toBe(2);
  });
});

describe('sorting charges into piles', () => {
  const screenshot = [
    line('etfr1', 'SEND E-TFR ***dMb', 300, { date: '2026-11-30' }),
    line('adobe', 'Adobe', 37.28, { date: '2026-11-27' }),
    line('bagel', 'The Bagel Stop', 2.89, { date: '2026-11-27' }),
    line('chipotle', 'Chipotle Mexican Grill', 14.46, { date: '2026-11-27' }),
    line('etfr2', 'SEND E-TFR ***4cp', 175),
    line('cc', 'IJ121 TFR-TO C/C', 400),
    line('presto', 'Presto', 6.6),
  ];

  it('sets the card payment aside by itself and leaves the rest to review', () => {
    const r = sortCharges({ lines: screenshot });
    expect(r.aside.map(x => [x.line.id, x.as, x.by])).toEqual([['cc', 'transfer', 'bank']]);
    expect(r.review.map(x => x.line.id)).toEqual(['etfr1', 'adobe', 'bagel', 'chipotle', 'etfr2', 'presto']);
    expect(r.review[0].recipient).toBe('etfr:***dMb');
    expect(describeSort(r)).toBe('6 to review, 0 done, 1 set aside.');
  });

  it('files by your answers, remembered recipients and rules; your answer always wins', () => {
    const r = sortCharges({
      lines: [...screenshot, line('etfr3', 'SEND E-TFR ***dMb', 80, { date: '2026-11-01' })],
      answers: { adobe: { as: 'business', at: 5 }, cc: { as: 'review', at: 6 }, bagel: { as: 'business', at: 7 } },
      who: { 'etfr:***dMb': { as: 'personal', at: 1 } },
      rules: [{ id: 'r', match: 'chipotle', as: 'personal', auto: true }, { id: 's', match: 'presto', as: 'personal', auto: false }, { id: 't', match: 'bagel', as: 'personal', auto: true }],
      category: l => (l.description === 'Adobe' ? 'Software' : ''),
    });
    const by = Object.fromEntries([...r.review.map(x => [x.line.id, 'review']), ...r.done.map(x => [x.line.id, `done:${x.by}`]), ...r.aside.map(x => [x.line.id, `${x.as}:${x.by}`])]);
    expect(by).toEqual({
      etfr1: 'personal:recipient', etfr3: 'personal:recipient', adobe: 'done:you', bagel: 'done:you',
      chipotle: 'personal:rule', etfr2: 'review', cc: 'review', presto: 'review',
    });
    expect(r.done.find(x => x.line.id === 'adobe').category).toBe('Software');
    expect(r.review.find(x => x.line.id === 'presto').suggest).toMatchObject({ as: 'personal', by: 'rule' });
  });

  it('lets a matching receipt beat a rule, and keeps old "Not needed" choices set aside', () => {
    const r = sortCharges({
      lines: [line('chipotle', 'Chipotle Mexican Grill', 14.46), line('old', 'Fee', 2)],
      expenses: [{ id: 'e1', date: '2026-11-26', vendor: 'Chipotle', amount: 14.46, currency: 'CAD' }],
      links: { old: 'none' },
      rules: [{ id: 'r', match: 'chipotle', as: 'personal', auto: true }],
    });
    expect(r.done.map(x => [x.line.id, x.as, x.expense.id])).toEqual([['chipotle', 'receipt', 'e1']]);
    expect(r.aside.map(x => [x.line.id, x.as])).toEqual([['old', 'none']]);
  });

  it('suggests the Sorting rule category and keeps turned-down receipts out', () => {
    const r = sortCharges({
      lines: [line('a', 'Adobe', 37.28)],
      expenses: [{ id: 'e1', date: '2026-11-26', vendor: 'Adobe', amount: 37.28, currency: 'CAD' }],
      links: { a: 'nomatch' },
      category: () => 'Software',
    });
    expect(r.review).toEqual([{ line: expect.objectContaining({ id: 'a' }), suggest: { as: 'business', by: 'sorting', category: 'Software' } }]);
  });

  it('sets aside paired transfers and respects the period', () => {
    const r = sortCharges({
      lines: [line('out', 'ONLINE BANKING', 400, { accountId: 'chq' }), line('in', 'ONLINE BANKING', -400, { accountId: 'visa' }), line('old', 'Adobe', 5, { date: '2025-01-01' })],
      from: '2026-01-01',
    });
    expect(r.aside.map(x => [x.line.id, x.by])).toEqual([['out', 'pair']]);
    expect(r.review).toEqual([]);
  });

  it('lists what needs no receipt hunt for the receipt finder', () => {
    const ids = settledLineIds({ lines: screenshot, answers: { bagel: { as: 'personal', at: 1 } }, links: {} });
    expect([...ids].sort()).toEqual(['bagel', 'cc']);
  });
});

describe('business charges and the expense ledger', () => {
  const lines = [line('adobe', 'Adobe', 37.28), line('canva', 'Canva', 16.99), line('paper', 'Paper Co', 37.28)];
  const answers = { adobe: { as: 'business', at: 1 }, canva: { as: 'business', at: 1 } };

  it('lists business charges with no ledger row yet', () => {
    const r = sortCharges({ lines, answers, category: l => (l.id === 'adobe' ? 'Software' : '') });
    expect(chargesToFile(r).map(x => [x.line.id, x.category])).toEqual([['adobe', 'Software'], ['canva', '']]);
  });

  it('shows the filed row, never offers it to another charge, and does not refile a row deleted by hand', () => {
    const expenses = [{ id: 7, date: '2026-11-26', desc: 'Adobe', cat: 'Software', amount: 37.28, currency: 'CAD', bankLine: 'adobe' }];
    const r = sortCharges({ lines, answers, expenses, links: { adobe: '7', canva: '8' } });
    const adobe = r.done.find(x => x.line.id === 'adobe');
    expect(adobe).toMatchObject({ as: 'business', filed: true, category: 'Software' });
    expect(adobe.expense.id).toBe(7);
    expect(r.done.find(x => x.line.id === 'canva')).toMatchObject({ filed: true, expense: undefined });
    expect(chargesToFile(r)).toEqual([]);
    // Paper Co costs the same as Adobe, but Adobe's ledger row is taken.
    expect(r.review.map(x => x.line.id)).toEqual(['paper']);
  });

  it('files charges a rule or a remembered recipient calls business', () => {
    const r = sortCharges({
      lines: [line('a', 'Adobe', 37.28), line('e', 'SEND E-TFR ***dMb', 300)],
      rules: [{ id: 'r', match: 'adobe', as: 'business', auto: true }],
      who: { 'etfr:***dMb': { as: 'business', at: 1 } },
    });
    expect(chargesToFile(r).map(x => [x.line.id, x.by])).toEqual([['a', 'rule'], ['e', 'recipient']]);
  });
});

describe('two devices', () => {
  it('keeps the latest of each answer', () => {
    expect(mergeStamped({ a: { as: 'personal', at: 1 }, b: { as: 'business', at: 5 } }, { a: { as: 'transfer', at: 2 }, b: { as: null, at: 4 }, c: { as: 'personal', at: 1 } }))
      .toEqual({ a: { as: 'transfer', at: 2 }, b: { as: 'business', at: 5 }, c: { as: 'personal', at: 1 } });
  });

  it('keeps an offline choice when the saved copy is older', () => {
    const saved = { lines: [line('a', 'X', 1)], links: { a: 'e1' }, answers: { b: { as: 'personal', at: 1 } }, rules: [{ id: 'r', match: 'xx', as: 'personal', at: 1 }], cursors: { i: 'c2' } };
    const local = {
      lines: [line('b', 'Y', 2)], links: { c: 'none' }, linkTimes: { a: 9, c: 9 },
      answers: { b: { as: 'review', at: 3 }, d: { as: 'transfer', at: 2 } }, rules: [{ id: 'r', match: 'xx', as: 'personal', removed: true, at: 2 }], cursors: { i: 'c1' },
    };
    const m = mergeBankData(saved, local);
    expect(m.lines.map(l => l.id).sort()).toEqual(['a', 'b']);
    expect(m.links).toEqual({ c: 'none' });          // the undo of a's link on this device wins
    expect(m.answers).toEqual({ b: { as: 'review', at: 3 }, d: { as: 'transfer', at: 2 } });
    expect(m.rules[0].removed).toBe(true);
    expect(m.cursors).toEqual({ i: 'c2' });
  });

  it('keeps the saved link when neither side has a time', () => {
    expect(mergeBankData({ links: { a: 'e1' } }, { links: { a: 'e2', b: 'none' } }).links).toEqual({ a: 'e1', b: 'none' });
  });
});

describe('Plaid lines carry the account and kind', () => {
  it('names the account and keeps the bank wording', () => {
    const lines = plaidLines([{ transaction_id: 't', date: '2026-11-26', name: 'SQ *BAGEL STOP', merchant_name: 'The Bagel Stop', amount: 2.89, iso_currency_code: 'CAD', pending: false,
      account_id: 'acc', category: 'FOOD_AND_DRINK', category_detail: 'FOOD_AND_DRINK_COFFEE' }], 'TD', [{ account_id: 'acc', name: 'TD Visa', mask: '1234' }]);
    expect(lines).toEqual([{ id: 'plaid:t', date: '2026-11-26', description: 'The Bagel Stop', bankText: 'SQ *BAGEL STOP', amount: 2.89, currency: 'CAD', source: 'bank:TD',
      accountId: 'acc', account: 'TD Visa ••1234', kind: 'FOOD_AND_DRINK', kindDetail: 'FOOD_AND_DRINK_COFFEE' }]);
  });
});
