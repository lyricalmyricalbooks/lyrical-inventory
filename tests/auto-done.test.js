import { describe, expect, it } from 'vitest';
import { autoMode, judgeAuthorPayment, judgeCharge, judgeDeposit, nearUsual, oneEach, possibleDoubles, trialScore, usualAmounts } from '../src/lib/auto-done.js';
import { guessCharge, shopHistory } from '../src/lib/bank-brain.js';

const line = (id, date, amount, description = 'CANADA POST', over = {}) => ({ id, date, amount, description, currency: 'CAD', account: 'Visa', ...over });
const past = (amounts, { cat = 'Shipping & Postage', as = 'business', name = 'CANADA POST' } = {}) => {
  const lines = amounts.map((a, i) => line(`p${i}`, `2026-1${i % 2}-0${i + 1}`, a, name));
  const answers = Object.fromEntries(lines.map((l, i) => [l.id, { as: Array.isArray(as) ? as[i] : as, cat: Array.isArray(cat) ? cat[i] : cat }]));
  return { history: shopHistory({ lines, answers }), usual: usualAmounts(lines.map((l, i) => ({ line: l, as: Array.isArray(as) ? as[i] : as }))) };
};
const judge = (l, ctx, item = {}, o = {}) => judgeCharge({ line: l, suggest: guessCharge(l, ctx), ...item }, { ...ctx, ...o });

describe('a cost filed by itself', () => {
  const ctx = past([18, 20, 16]);
  it('files a shop filed the same way three times for about the usual amount', () => {
    expect(judge(line('n', '2026-12-14', 18.42), ctx)).toEqual({ auto: true, why: 'Same as the last 3' });
    expect(judge(line('n', '2026-12-14', 9), past([9, 9, 9])).why).toBe('Same price every time');
  });
  it.each([
    ['a new shop', line('n', '2026-12-14', 18, 'LOBLAWS'), ctx, {}, {}, 'First time here'],
    ['only two times', line('n', '2026-12-14', 18), past([18, 20]), {}, {}, 'Only filed twice before'],
    ['more than usual', line('n', '2026-12-14', 40), ctx, {}, {}, 'More than usual'],
    ['far less than usual', line('n', '2026-12-14', 2), ctx, {}, {}, 'Not the usual amount'],
    ['another currency', line('n', '2026-12-14', 18, 'CANADA POST', { currency: 'USD' }), ctx, {}, {}, 'Not the usual amount'],
    ['over the limit', line('n', '2026-12-14', 18), ctx, {}, { limit: 10 }, 'Over your limit'],
    ['no readable limit', line('n', '2026-12-14', 18), ctx, {}, { limit: NaN }, 'Over your limit'],
    ['a double on the bank side', line('n', '2026-12-14', 18), ctx, {}, { doubles: new Set(['n']) }, 'May be a double'],
    ['already in the books', line('n', '2026-12-14', 18), ctx, {}, { inBooks: () => ({ expense: {} }) }, 'May be a double'],
    ['a missing receipt', line('n', '2026-12-14', 18), ctx, { noReceipt: true }, {}, 'The usual receipt never came'],
    ['one put back by hand', line('n', '2026-12-14', 18), ctx, { hold: true }, {}, 'You asked to look at this one'],
    ['cash', line('n', '2026-12-14', 18), ctx, { cash: true }, {}, 'May be personal'],
    ['a personal shop', line('n', '2026-12-14', 18), past([18, 20, 16], { as: 'personal' }), {}, {}, 'May be personal'],
    ['a shop filed both ways', line('n', '2026-12-14', 18), past([18, 20, 16, 18, 19], { as: ['business', 'business', 'business', 'business', 'personal'] }), {}, {}, 'Filed more than one way before'],
    ['two categories', line('n', '2026-12-14', 18), past([18, 20, 16, 18], { cat: ['Travel', 'Travel', 'Travel', 'Office Supplies'] }), {}, {}, 'Filed more than one way before'],
  ])('asks about %s', (_, l, c, item, o, why) => expect(judge(l, c, item, o)).toEqual({ auto: false, why }));

  it('reads the usual amount from a range, and needs three', () => {
    expect([nearUsual(1000, [2000, 1500, 1800]), nearUsual(749, [2000, 1500, 1800]), nearUsual(2500, [2000, 1500, 1800]), nearUsual(2501, [2000, 1500, 1800]), nearUsual(1500, [1500, 1500])]).toEqual([true, false, true, false, false]);
  });
  it('spots the same charge twice within three days, not a week apart or for another amount', () => {
    expect([...possibleDoubles([line('a', '2026-12-01', 5), line('b', '2026-12-04', 5), line('c', '2026-12-12', 5), line('d', '2026-12-04', 6)])].sort()).toEqual(['a', 'b']);
  });
});

describe('a payment ticked off by itself', () => {
  const sale = (id, storeName = 'Driftwood Books') => ({ id, kind: 'store_sale', storeName });
  const run = { id: 'batch:s1+s2', ids: ['s1', 's2'], kind: 'payout_batch', answer: 'consignment', items: [sale('s1'), sale('s2')], diffCents: 0, score: 98 };
  const invoice = { id: 'inv:harbour:7', kind: 'invoice', answer: 'consignment', storeName: 'Driftwood Books', diffCents: 0, score: 100 };
  const row = (bestMatch, over = {}) => ({ line: line('d', '2026-12-15', -168), store: 'Driftwood Books', bestMatch, candidates: [bestMatch], ...over });
  it('ticks off a shop, an invoice and a Stripe payout that fit to the cent', () => {
    expect(judgeDeposit(row(run)).auto).toBe(true);
    expect(judgeDeposit(row(invoice)).auto).toBe(true);
    expect(judgeDeposit(row({ ...run, answer: 'payout', items: [{ card: true }] }, { store: '', proc: { processor: 'stripe' } })).auto).toBe(true);
    // The invoice for those same sales is not a second thing it could be.
    expect(judgeDeposit(row(run, { candidates: [run, invoice] })).auto).toBe(true);
  });
  it.each([
    ['a cent off', row({ ...run, diffCents: 1 }), {}, 'Not the exact amount'],
    ['two invoices alike', row(invoice, { candidates: [invoice, { ...invoice, id: 'inv:harbour:8' }] }), {}, 'Fits two invoices'],
    ['an invoice billed twice', row({ ...invoice, unsure: 'Has a sale that is on another invoice' }), {}, 'Has a sale that is on another invoice'],
    ['another shop for the same money', row(run, { candidates: [run, { ...invoice, storeName: 'Blue Heron' }] }), {}, 'Fits more than one thing'],
    ['no name on it', row(invoice, { store: '' }), {}, 'No name I recognize'],
    ['the wrong name on it', row(invoice, { store: 'Blue Heron' }), {}, 'No name I recognize'],
    ['guessed Stripe fees', row({ ...run, score: 90, items: [{ card: true }] }, { proc: { processor: 'stripe' } }), {}, 'Not sure which sales'],
    ['a plain sale', row({ id: 's', kind: 'sale', diffCents: 0, score: 100 }), {}, 'Needs a look'],
    ['nothing', row(null), {}, 'Nothing it fits'],
    ['one put back', row(run), { putBack: true }, 'You put this one back'],
  ])('asks about %s', (_, r, o, why) => expect(judgeDeposit(r, o)).toEqual({ auto: false, why }));
  it('never lets two payments tick off one thing', () => {
    const out = oneEach([{ id: 'a', claims: ['inv'], auto: true, why: '' }, { id: 'b', claims: ['inv'], auto: true, why: '' }, { id: 'c', claims: ['x'], auto: true, why: '' }]);
    expect(out.map(v => v.auto)).toEqual([false, false, true]);
  });
});

describe('an author paid by e-transfer', () => {
  const pay = (amount, to = 'RUTH CALDER') => line('e', '2026-12-15', amount, `INTERAC E-TRANSFER TO ${to}`);
  const owed = [{ author: 'Ruth Calder', bookId: 'harbour', cents: 21250 }, { author: 'Jonah Pell', bookId: 'meadow', cents: 21250 }];
  it('records exactly what one author is owed, for one book or all of them', () => {
    expect(judgeAuthorPayment(pay(212.5), owed)).toMatchObject({ auto: true, author: 'Ruth Calder', books: [{ bookId: 'harbour', cents: 21250 }] });
    const two = [owed[0], { author: 'Ruth Calder', bookId: 'tidal', cents: 1000 }];
    expect(judgeAuthorPayment(pay(222.5), two).books.map(b => b.bookId)).toEqual(['harbour', 'tidal']);
  });
  it('knows a masked name once it has been told', () => {
    const masked = line('e', '2026-12-15', 212.5, 'SEND E-TFR ***dMb');
    expect(judgeAuthorPayment(masked, owed).auto).toBe(false);
    expect(judgeAuthorPayment(masked, owed, { people: { 'etfr:***dMb': 'Ruth Calder' } }).auto).toBe(true);
  });
  it('asks about a part payment, a stranger, half a name, a repeat and two books alike', () => {
    expect(judgeAuthorPayment(pay(100), owed).why).toBe('Not exactly what is owed');
    expect(judgeAuthorPayment(pay(212.5, 'DANA KIRK'), owed).why).toBe('May be personal');
    expect(judgeAuthorPayment(pay(212.5, 'RUTH SMITH'), owed).auto).toBe(false);
    expect(judgeAuthorPayment(pay(212.5), owed, { payouts: [{ author: 'Ruth Calder', amount: 212.5, date: '2026-12-14' }] }).why).toBe('May be recorded already');
    expect(judgeAuthorPayment(pay(212.5), [owed[0], { ...owed[0], bookId: 'tidal' }]).why).toBe('Fits more than one book');
  });
});

describe('the two weeks it only shows', () => {
  it('never turns itself on', () => {
    const at = d => new Date(`${d}T12:00:00`).getTime();
    expect(autoMode(undefined).mode).toBe('new');
    expect(autoMode({ startedOn: '2027-01-14' }, at('2027-01-27'))).toEqual({ mode: 'trial', until: '2027-01-28' });
    expect(autoMode({ startedOn: '2027-01-14' }, at('2027-01-28')).mode).toBe('choose');
    expect(autoMode({ startedOn: '2027-01-14' }, at('2028-01-28')).mode).toBe('choose');
    expect(autoMode({ startedOn: '2027-01-14', choice: 'on' }).mode).toBe('on');
  });
  it('scores only lines the owner has answered', () => {
    expect(trialScore({ a: 'business|Travel', b: 'pay|x', c: 'pay|y' }, { a: 'business|Travel', b: 'personal' })).toEqual({ right: 1, total: 2 });
  });
});
