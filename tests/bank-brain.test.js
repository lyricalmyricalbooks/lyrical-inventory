import { describe, it, expect } from 'vitest';
import { shopHistory, guessCharge, planReview, splitPersonalFirst, publishingWordCategory, plaidHint, bankAiPrompt, readBankAi, aiExamples, shopKey, SURE_AFTER } from '../src/lib/bank-brain.js';
import { sortCharges } from '../src/lib/bank-sort.js';

const CATS = ['Software & Subscriptions', 'Printing & Production', 'Shipping & Postage', 'Office Supplies', 'Meals & Entertainment', 'Travel', 'Other'];
const line = (id, description, amount, date = '2026-11-10', extra = {}) => ({ id, description, amount, date, currency: 'CAD', source: 'bank:TD', ...extra });

describe('shopHistory', () => {
  it('counts how each shop was answered, reading the category from the ledger row', () => {
    const lines = [line('a', 'MARQUIS PRINT 1234', 400), line('b', 'MARQUIS PRINT 5678', 220), line('c', 'LOBLAWS 22', 80)];
    const answers = { a: { as: 'business', cat: 'Other', at: 1 }, b: { as: 'business', cat: 'Printing & Production', at: 2 }, c: { as: 'personal', at: 3 } };
    // The publisher changed row a's category in the ledger afterwards.
    const expenses = [{ id: 'x1', cat: 'Printing & Production', bankLine: 'a' }];
    const h = shopHistory({ lines, answers, links: { a: 'x1' }, expenses });
    const print = h.get(shopKey(lines[0]));
    expect(print.n).toBe(2);
    expect(print.as.business).toBe(2);
    expect(print.cats['Printing & Production']).toBe(2);
    expect(h.get(shopKey(lines[2])).as.personal).toBe(1);
  });

  it('counts a match to a receipt the publisher filed as a receipt shop', () => {
    const lines = [line('a', 'CANVA', 17), line('b', 'CANVA', 17, '2026-10-10')];
    const expenses = [{ id: 'r1', cat: 'Software & Subscriptions' }, { id: 'r2', cat: 'Software & Subscriptions' }];
    const h = shopHistory({ lines, links: { a: 'r1', b: 'r2' }, expenses });
    expect(h.get('canva').receipts).toBe(2);
  });

  it('leaves out copies of a charge', () => {
    const lines = [line('a', 'CANVA', 17), line('b', 'CANVA', 17)];
    const h = shopHistory({ lines, answers: { a: { as: 'business' }, b: { as: 'business' } }, skip: new Set(['b']) });
    expect(h.get('canva').n).toBe(1);
  });
});

describe('guessCharge', () => {
  const answered = (n, as = 'business', cat = 'Printing & Production') => {
    const lines = [], answers = {};
    for (let i = 0; i < n; i++) { lines.push(line(`p${i}`, `MARQUIS PRINT ${i}`, 100 + i)); answers[`p${i}`] = { as, cat, at: i }; }
    return shopHistory({ lines, answers });
  };

  it('is sure once a shop was answered the same way several times', () => {
    const g = guessCharge(line('n', 'MARQUIS PRINT 99', 300), { history: answered(SURE_AFTER), allowed: CATS });
    expect(g).toMatchObject({ as: 'business', category: 'Printing & Production', level: 'sure', by: 'history' });
    expect(g.why).toMatch(/3 times/);
  });

  it('is only likely after one answer, or when answers disagree', () => {
    expect(guessCharge(line('n', 'MARQUIS PRINT', 1), { history: answered(1) }).level).toBe('likely');
    const lines = [line('a', 'COSTCO', 10), line('b', 'COSTCO', 11), line('c', 'COSTCO', 12)];
    const history = shopHistory({ lines, answers: { a: { as: 'business' }, b: { as: 'business' }, c: { as: 'personal' } } });
    const g = guessCharge(line('n', 'COSTCO', 9), { history });
    expect(g).toMatchObject({ as: 'business', level: 'likely' });
    expect(g.why).toMatch(/2 of 3/);
  });

  it('puts the publisher’s own rule first, with its category', () => {
    const rule = { id: 'r', match: 'Marquis', as: 'business', cat: 'Shipping & Postage', auto: false };
    const g = guessCharge(line('n', 'MARQUIS PRINT', 5), { history: answered(5), rule, allowed: CATS });
    expect(g).toMatchObject({ by: 'rule', level: 'sure', category: 'Shipping & Postage' });
  });

  it('uses the bank’s shop type as a guess, and Personal for groceries', () => {
    const post = line('n', 'CANADA POST 0042', 14, '2026-11-10', { kind: 'GENERAL_SERVICES', kindDetail: 'GENERAL_SERVICES_POSTAGE_AND_SHIPPING' });
    expect(guessCharge(post, { allowed: CATS })).toMatchObject({ as: 'business', category: 'Shipping & Postage', level: 'guess', by: 'bank' });
    const food = line('m', 'METRO 12', 60, '2026-11-10', { kind: 'FOOD_AND_DRINK', kindDetail: 'FOOD_AND_DRINK_GROCERIES' });
    expect(guessCharge(food, {})).toMatchObject({ as: 'personal', level: 'guess' });
  });

  it('becomes likely when two outside hints agree, and keeps the AI’s second choice', () => {
    const post = line('n', 'CANADA POST', 14, '2026-11-10', { kindDetail: 'GENERAL_SERVICES_POSTAGE_AND_SHIPPING', kind: 'GENERAL_SERVICES' });
    const g = guessCharge(post, { ai: { as: 'business', cat: 'Shipping & Postage', alt: 'Office Supplies', why: 'Postage' }, allowed: CATS });
    expect(g).toMatchObject({ level: 'likely', category: 'Shipping & Postage', alt: 'Office Supplies' });
    expect(g.why).toMatch(/AI agrees/);
  });

  it('returns null when nothing points anywhere', () => {
    expect(guessCharge(line('n', 'XQZ 123', 4), { allowed: CATS })).toBeNull();
  });

  it('drops a category the publisher does not have', () => {
    const g = guessCharge(line('n', 'SHOP', 4), { ai: { as: 'business', cat: 'Made Up', why: '' }, allowed: CATS });
    expect(g.category).toBe('');
  });
});

describe('planReview', () => {
  const sure = { as: 'business', category: 'Travel', level: 'sure' };
  it('gathers sure guesses at or under the always-ask amount', () => {
    const plan = planReview([
      { line: line('a', 'VIA RAIL', 80), suggest: sure },
      { line: line('b', 'VIA RAIL', 400), suggest: sure },
      { line: line('c', 'MYSTERY', 20), suggest: { ...sure, level: 'guess' } },
      { line: line('d', 'VIA RAIL', 50), suggest: sure, hold: true },
    ], { askAbove: 150, today: '2026-11-12' });
    expect(plan.ready.map(i => i.line.id)).toEqual(['a']);
    expect(plan.ask.map(i => i.line.id)).toEqual(['b', 'c', 'd']);
    expect(plan.ask[0].held).toBe('amount');
  });

  it('holds a new charge from a shop that usually sends a receipt, then asks after a week', () => {
    const lines = [line('h1', 'AMAZON', 10, '2026-09-01'), line('h2', 'AMAZON', 12, '2026-10-01')];
    const history = shopHistory({ lines, links: { h1: 'r1', h2: 'r2' }, expenses: [{ id: 'r1', cat: 'Office Supplies' }, { id: 'r2', cat: 'Office Supplies' }] });
    const fresh = { line: line('n', 'AMAZON', 30, '2026-11-10'), suggest: { as: 'business', category: 'Office Supplies', level: 'sure' } };
    const old = { line: line('o', 'AMAZON', 31, '2026-10-20'), suggest: fresh.suggest };
    const plan = planReview([fresh, old], { history, today: '2026-11-12' });
    expect(plan.waiting.map(i => i.line.id)).toEqual(['n']);
    expect(plan.waiting[0].waitDays).toBe(5);
    expect(plan.ask[0]).toMatchObject({ noReceipt: true, held: 'receipt' });
  });

  it('does not hold back sure Personal charges over askAbove', () => {
    const surePersonal = { as: 'personal', category: '', level: 'sure' };
    const sureBiz = { as: 'business', category: 'Travel', level: 'sure' };
    const plan = planReview([
      { line: line('rent', 'LANDLORD RENT', 1800), suggest: surePersonal },
      { line: line('flight', 'AIR CANADA', 600), suggest: sureBiz },
    ], { askAbove: 150, today: '2026-11-12' });
    expect(plan.ready.map(i => i.line.id)).toEqual(['rent']);
    expect(plan.ask.map(i => i.line.id)).toEqual(['flight']);
    expect(plan.ask[0].held).toBe('amount');
  });

  it('restricts keyword guesses to clearly publishing vendors and splits personal-first review', () => {
    expect(publishingWordCategory(line('a', 'AMAZON.CA', 40), CATS)).toBe('');
    expect(publishingWordCategory(line('b', 'COSTCO WHOLESALE', 180), CATS)).toBe('');
    expect(publishingWordCategory(line('c', 'CANADA POST', 22), CATS)).toBe('Shipping & Postage');
    expect(publishingWordCategory(line('d', 'INGRAM SPARK', 310), CATS)).toBe('Printing & Production');

    const { possibleBusiness, likelyPersonal } = splitPersonalFirst([
      { line: line('p1', 'LOBLAWS', 50) },
      { line: line('p2', 'NETFLIX', 17), suggest: { as: 'personal', level: 'guess' } },
      { line: line('b1', 'CANADA POST', 20), suggest: { as: 'business', category: 'Shipping & Postage', level: 'guess' } },
      { line: line('t1', 'CREDIT PAYMENT', 300), suggest: { as: 'transfer', level: 'likely' } },
      { line: line('c1', 'ATM W/D', 60), cash: true },
      { line: line('h1', 'MARQUIS PRINT', 500), held: 'amount' },
    ]);
    expect(possibleBusiness.map(i => i.line.id)).toEqual(['b1', 't1', 'c1', 'h1']);
    expect(likelyPersonal.map(i => i.line.id)).toEqual(['p1', 'p2']);
  });
});

describe('plaidHint', () => {
  it('maps a detailed type and skips a category not in the list', () => {
    expect(plaidHint({ kind: 'TRAVEL', kindDetail: 'TRAVEL_FLIGHTS' }, CATS)).toMatchObject({ as: 'business', category: 'Travel', words: 'flights' });
    expect(plaidHint({ kind: 'TRAVEL', kindDetail: 'TRAVEL_FLIGHTS' }, ['Other'])).toBeNull();
    expect(plaidHint({})).toBeNull();
  });
});

describe('AI question and answer', () => {
  it('sends only the shop wording, amount and bank type', () => {
    const text = bankAiPrompt([line('a', 'ADOBE *CREATIVE', 29.99, '2026-11-10', { account: 'TD Visa ••1234', kindDetail: 'GENERAL_SERVICES_OTHER_GENERAL_SERVICES', kind: 'GENERAL_SERVICES' })], { categories: CATS, examples: [{ shop: 'canva', as: 'business', cat: 'Software & Subscriptions' }] });
    expect(text).toContain('"ADOBE *CREATIVE"');
    expect(text).toContain('29.99 CAD');
    expect(text).toContain('canva');
    expect(text).toContain('PERSONAL');
    expect(text).not.toContain('1234');
    expect(text).not.toContain('2026-11-10');
  });

  it('reads only known answers and categories, by number', () => {
    const lines = [line('a', 'ADOBE', 30), line('b', 'METRO', 50)];
    const out = readBankAi('```json\n{"guesses":[{"n":1,"as":"business","category":"Software & Subscriptions","alt":"Other","why":"Design software"},{"n":2,"as":"personal","category":"Travel"},{"n":7,"as":"business"},{"n":1,"as":"maybe"}]}\n```', lines, CATS);
    expect(out.a).toEqual({ as: 'business', cat: 'Software & Subscriptions', alt: 'Other', why: 'Design software' });
    expect(out.b).toEqual({ as: 'personal', cat: '', alt: '', why: '' });
    expect(Object.keys(out)).toEqual(['a', 'b']);
    expect(readBankAi('not json', lines, CATS)).toEqual({});
  });

  it('picks steady past answers as examples', () => {
    const lines = [line('a', 'CANVA', 1), line('b', 'CANVA', 2), line('c', 'UBER', 3)];
    const ex = aiExamples(shopHistory({ lines, answers: { a: { as: 'business', cat: 'Software & Subscriptions' }, b: { as: 'business', cat: 'Software & Subscriptions' }, c: { as: 'personal' } } }));
    expect(ex).toEqual([{ shop: 'canva', as: 'business', cat: 'Software & Subscriptions', n: 2 }]);
  });
});

describe('sortCharges with the brain', () => {
  it('puts the guess on charges in review and files the picked category', () => {
    const lines = [line('a', 'MARQUIS PRINT', 100), line('b', 'NEW SHOP', 20)];
    const guess = l => (l.id === 'a' ? { as: 'business', category: 'Printing & Production', level: 'sure', by: 'history', why: 'x' } : null);
    const out = sortCharges({ lines, guess });
    expect(out.review.find(i => i.line.id === 'a').suggest.level).toBe('sure');
    expect(out.review.find(i => i.line.id === 'b').suggest).toBeUndefined();
    const filed = sortCharges({ lines, guess, answers: { a: { as: 'business', cat: 'Travel', at: 1 } } });
    expect(filed.done[0]).toMatchObject({ as: 'business', category: 'Travel' });
  });

  it('marks a charge the publisher moved back so it is never filed in a batch', () => {
    const out = sortCharges({ lines: [line('a', 'SHOP', 5)], answers: { a: { as: 'review', at: 1 } }, guess: () => ({ as: 'personal', level: 'sure' }) });
    expect(out.review[0].hold).toBe(true);
  });
});
